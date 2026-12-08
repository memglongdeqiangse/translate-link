/**
 * 块翻译调度(纯逻辑,不依赖 vscode,翻译函数注入便于单测)。
 *
 * 可翻译块逐块独立送翻(结构保护保证送翻的是纯文本,译文行数不守恒
 * 由快照组装容错)。并发用 worker pool 约束在同一时刻进行中的翻译数;
 * 失败块自动重试恰好 1 次,重试仍失败给 failed 事件(含失败原因)。
 */
import type { MdSegment } from './segments.js';

/** 块翻译终态:translated(含重试后成功)或 failed(重试仍失败,带失败原因与送翻文本)。 */
export type BlockResult =
  | { readonly kind: 'translated'; readonly translated: string }
  | { readonly kind: 'failed'; readonly error: unknown; readonly text: string };

export interface TranslateBlocksDeps {
  /** 带缓存的翻译入口:text → 译文;reject 表示该块翻译失败 */
  translate(text: string): Promise<string>;
  /** 并发上限:同时进行中的翻译块数(全局共享由适配层注入同一入口约束) */
  readonly concurrency: number;
  /** 每块终态(重试后)回调:成功给译文,失败给原因。供适配层渐进刷新快照 */
  readonly onBlockResult?: (index: number, result: BlockResult) => void;
  /**
   * 取号前检查:返回 false 时 worker 立即退出,不再发起新的块请求
   * (预览关闭停任务用;在途请求不中断,由调用侧代次检查丢弃其回调)。
   */
  readonly shouldContinue?: () => boolean;
}

/** 送翻文本:块内各行的可翻行内片段以 \n 拼接(结构前缀与保护片段不送)。 */
export function segmentRequestText(
  lines: ReadonlyArray<{ parts: ReadonlyArray<{ translatable: boolean; text: string }> }>,
): string {
  return lines
    .flatMap((l) => [...l.parts])
    .filter((p) => p.translatable)
    .map((p) => p.text)
    .join('\n');
}

/** 送翻任务:段索引 + 送翻文本。 */
export interface TranslateJob {
  readonly index: number;
  readonly text: string;
}

/**
 * 收集送翻任务:可翻译块中送翻文本非全空白的块(全空白送翻无意义,原样保留)。
 * 适配层据此初始化「待翻块」状态(快照中的 loading 标记),与调度层共用同一判定。
 */
export function collectJobs(segments: readonly MdSegment[]): TranslateJob[] {
  const jobs: TranslateJob[] = [];
  segments.forEach((segment, index) => {
    if (segment.kind !== 'translatable') {
      return; // 结构保护段不送翻
    }
    const text = segmentRequestText(segment.lines);
    if (text.trim().length === 0) {
      return; // 全空白块送翻无意义,快照中保留原样
    }
    jobs.push({ index, text });
  });
  return jobs;
}

/**
 * 翻译给定的任务集(translateSegments 的通用底座)。任务集由调用方给定:
 * 全量(首开/语言失效)、增量(编辑跟随只传变化块,见 markdown/follow.ts)、
 * 补翻(聚焦时只传此前失败块)。返回段索引 → 译文的成功表(最终失败块缺席)。
 * worker pool:始终 min(concurrency, 任务数) 路并行,取号推进,无任务可取时
 * worker 退出。失败块自动重试恰好 1 次(单飞缓存失败不缓存,重试是真发起);
 * 重试仍失败才终态失败。
 * shouldContinue 返回 false 时 worker 立即退出:不再发起新的块请求
 * (预览关闭停任务),失败重试(同为新请求)也不发起;在途请求不中断
 * (LLM 超时自然结束,结果进缓存无害),其回调由调用侧代次检查丢弃。
 */
export async function translateJobs(
  jobs: readonly TranslateJob[],
  deps: TranslateBlocksDeps,
): Promise<Map<number, string>> {
  const results = new Map<number, string>();
  const workers = Math.max(1, Math.min(deps.concurrency, jobs.length));
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      if (deps.shouldContinue !== undefined && !deps.shouldContinue()) {
        return; // 任务已停止(预览关闭):不再取号发起新的块请求
      }
      const no = next;
      next += 1;
      if (no >= jobs.length) {
        return;
      }
      const job = jobs[no];
      let result: BlockResult;
      try {
        result = { kind: 'translated', translated: await deps.translate(job.text) };
      } catch (firstError) {
        // 首次失败:自动重试恰好 1 次(单飞缓存失败不缓存,重试是真发起)。
        // 重试仍失败才终态失败;每次失败原因都由注入的 translate 入口写入输出通道。
        // 预览已关:重试也是新的请求,不再发起,直接退出。
        if (deps.shouldContinue !== undefined && !deps.shouldContinue()) {
          return;
        }
        try {
          result = { kind: 'translated', translated: await deps.translate(job.text) };
        } catch (retryError) {
          result = { kind: 'failed', error: retryError ?? firstError, text: job.text };
        }
      }
      if (result.kind === 'translated') {
        results.set(job.index, result.translated);
      }
      deps.onBlockResult?.(job.index, result);
    }
  };
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return results;
}

/**
 * 翻译全部可翻译块(收集任务后走 translateJobs)。
 * 返回段索引 → 译文的成功表(最终失败块缺席)。
 */
export async function translateSegments(
  segments: readonly MdSegment[],
  deps: TranslateBlocksDeps,
): Promise<Map<number, string>> {
  return translateJobs(collectJobs(segments), deps);
}

/**
 * 全局并发闸门:同时进行中的翻译请求数上限,跨文档/跨调用方共享
 * (多文档同时开翻译预览时,总并发仍受 translateLink.markdown.concurrency 约束)。
 * limit 每次取号时重读,配置即时生效;失败也释放槽位。
 */
export function createConcurrencyGate(getLimit: () => number): {
  run<T>(task: () => Promise<T>): Promise<T>;
} {
  let active = 0;
  const waiting: Array<() => void> = [];
  const release = (): void => {
    active -= 1;
    const next = waiting.shift();
    if (next !== undefined) {
      next();
    }
  };
  return {
    async run<T>(task: () => Promise<T>): Promise<T> {
      const limit = Math.max(1, getLimit());
      while (active >= limit) {
        await new Promise<void>((resolve) => {
          waiting.push(resolve);
        });
      }
      active += 1;
      try {
        return await task();
      } finally {
        release();
      }
    },
  };
}
