/**
 * 块翻译调度(纯逻辑,不依赖 vscode,翻译函数注入便于单测)。
 *
 * 可翻译块逐块独立送翻(结构保护保证送翻的是纯文本,译文行数不守恒
 * 由快照组装容错)。并发用 worker pool 约束在同一时刻进行中的翻译数;
 * 失败块不进结果表(快照中保留原文占位),详细失败处理见后续 ticket。
 */
import type { MdSegment } from './segments.js';

export interface TranslateBlocksDeps {
  /** 带缓存的翻译入口:text → 译文;reject 表示该块翻译失败 */
  translate(text: string): Promise<string>;
  /** 并发上限:同时进行中的翻译块数(全局共享由适配层注入同一入口约束) */
  readonly concurrency: number;
  /** 每块 settle(不论成败)后回调:成功给译文,失败给 undefined。供适配层渐进刷新快照 */
  readonly onBlockSettled?: (index: number, translated: string | undefined) => void;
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

/**
 * 翻译全部可翻译块。返回段索引 → 译文的成功表(failed 块缺席)。
 * worker pool:始终 min(concurrency, 块数) 路并行,取号推进,无块可取时 worker 退出。
 */
export async function translateSegments(
  segments: readonly MdSegment[],
  deps: TranslateBlocksDeps,
): Promise<Map<number, string>> {
  const jobs: Array<{ index: number; text: string }> = [];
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

  const results = new Map<number, string>();
  const workers = Math.max(1, Math.min(deps.concurrency, jobs.length));
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const no = next;
      next += 1;
      if (no >= jobs.length) {
        return;
      }
      const job = jobs[no];
      let translated: string | undefined;
      try {
        translated = await deps.translate(job.text);
        results.set(job.index, translated);
      } catch {
        // 失败块:不进结果表,快照中保留原文;错误日志由注入的 translate 入口记录
      }
      deps.onBlockSettled?.(job.index, translated);
    }
  };
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return results;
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
