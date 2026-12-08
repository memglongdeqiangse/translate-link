/**
 * 编辑跟随调度(纯逻辑,不依赖 vscode,计时函数注入便于单测)。
 *
 * Markdown 翻译预览的重翻调度零件(#7):
 * - **防抖器**:源文档编辑后 500ms 窗口内多次编辑只触发一次重翻;
 * - **代次守卫**:每次重翻递增代次,旧代次任务的回调直接整体丢弃
 *   (防翻译进行中编辑导致的段索引漂移与幽灵刷新);
 * - **重翻计划**:对比新旧段序列,未变块(相同送翻文本)直接回填旧译文
 *   (零请求、无 loading 闪烁),变化块产生送翻任务;
 * - **预览会话**:把以上零件与翻译调度组装成单个译文 URI 的完整调度
 *   (防抖合并、增量复用、语言失效、过期丢弃均由其公共接口观察)。
 */
import { collectFailedJobs } from './lifecycle.js';
import type { BlockState } from './snapshot.js';
import { parseMarkdownSegments, type MdSegment } from './segments.js';
import { collectJobs, segmentRequestText, translateJobs, type TranslateJob } from './translate.js';

/** 计时排程:安排 fn 于 delayMs 后执行,返回取消函数。真实实现包装 setTimeout,测试注入手动时钟。 */
export type Schedule = (fn: () => void, delayMs: number) => () => void;

const defaultSchedule: Schedule = (fn, delayMs) => {
  const timer = setTimeout(fn, delayMs);
  return () => clearTimeout(timer);
};

/** 防抖器:trigger 后等窗口计满执行;窗口内再次 trigger 会重置窗口。 */
export interface Debouncer {
  /** 触发一次事件:窗口内多次调用只会在窗口结束时执行最后一次的回调。 */
  trigger(fn: () => void): void;
  /** 取消挂起的触发(到点不再执行)。 */
  cancel(): void;
}

/** 构造防抖器。delayMs 为防抖窗口;schedule 注入计时实现(测试用手动时钟)。 */
export function createDebouncer(delayMs: number, schedule: Schedule = defaultSchedule): Debouncer {
  let cancelScheduled: (() => void) | undefined;
  return {
    trigger(fn: () => void): void {
      cancelScheduled?.();
      cancelScheduled = schedule(() => {
        cancelScheduled = undefined;
        fn();
      }, delayMs);
    },
    cancel(): void {
      cancelScheduled?.();
      cancelScheduled = undefined;
    },
  };
}

/** 代次守卫:重翻每开一轮递增一次代次,旧代次任务的回调据此整体丢弃。 */
export interface GenerationGuard {
  /** 取下一个(递增后的)代次,同时使之前所有代次过期。 */
  next(): number;
  /** 该代次是否仍是当前代次(否 = 该轮任务的回调应直接丢弃)。 */
  isCurrent(generation: number): boolean;
}

export function createGenerationGuard(): GenerationGuard {
  let current = 0;
  return {
    next(): number {
      current += 1;
      return current;
    },
    isCurrent(generation: number): boolean {
      return generation === current;
    },
  };
}

/** 上一轮快照:段序列 + 各可翻译块状态(键为段索引,与段序列对齐)。 */
export interface PreviousRound {
  readonly segments: readonly MdSegment[];
  readonly blocks: ReadonlyMap<number, BlockState>;
}

/** 重翻计划:新段序列对应的状态表 + 需要送翻的任务。 */
export interface RetranslationPlan {
  /** 新段索引 → 回填/重排后的块状态(未变块直接终态,快照无 loading 闪烁) */
  readonly blocks: Map<number, BlockState>;
  /** 需要送翻的任务(变化块、新增块、待重发的 pending 块) */
  readonly jobs: TranslateJob[];
}

/**
 * 计算重翻计划(纯函数)。
 *
 * **按送翻文本(而非段索引)匹配未变块**——编辑造成段索引漂移后,
 * 旧译文仍能回填到语义相同的块上。语义:
 * - keepTranslated = true(编辑跟随):
 *   - 未变块旧状态 translated → 直接回填旧译文,不产生任务(零请求);
 *   - 未变块旧状态 failed → 保持 failed 不重翻(补翻是重新执行命令的职责);
 *   - 未变块旧状态 pending(旧任务已被更新代次作废)→ 重新产生任务;
 *   - 变化块/新增块 → 产生任务;
 * - keepTranslated = false(语言切换/首开):旧译文整体作废(旧语言的译文
 *   不能出现在新语言预览里),全部可翻译块重新送翻——翻译入口的单飞缓存
 *   key 含 from/to,切回旧语言时这些请求全部命中缓存,零真实请求。
 */
export function planRetranslation(
  segments: readonly MdSegment[],
  previous: PreviousRound | null,
  keepTranslated: boolean,
): RetranslationPlan {
  const blocks = new Map<number, BlockState>();
  const jobs: TranslateJob[] = [];
  // 上一轮的「送翻文本 → 块状态」索引(按文本匹配,索引漂移不影响)
  const previousByText = new Map<string, BlockState>();
  if (previous !== null) {
    previous.segments.forEach((segment, index) => {
      if (segment.kind !== 'translatable') {
        return;
      }
      const state = previous.blocks.get(index);
      if (state !== undefined) {
        previousByText.set(segmentRequestText(segment.lines), state);
      }
    });
  }

  // 与 collectJobs 同口径:可翻译块且送翻文本非全空白才参与
  for (const job of collectJobs(segments)) {
    const old = keepTranslated ? previousByText.get(job.text) : undefined;
    if (old !== undefined && old.state === 'translated') {
      blocks.set(job.index, old);
      continue;
    }
    if (old !== undefined && old.state === 'failed') {
      blocks.set(job.index, old);
      continue;
    }
    blocks.set(job.index, { state: 'pending' });
    jobs.push(job);
  }
  return { blocks, jobs };
}

/** 编辑跟随的防抖窗口:源文档变更后静默多久再重翻(毫秒)。 */
export const EDIT_DEBOUNCE_MS = 500;

/** 预览会话的外部依赖(由 vscode 适配层注入;测试注入假实现)。 */
export interface MarkdownPreviewSessionDeps {
  /** 读当前源文档全文(适配层从 VSCode 文档池取,编辑后内容即时可读) */
  readSource(): Promise<string>;
  /** 翻译入口:text → 译文;reject 表示该块翻译失败 */
  translate(text: string): Promise<string>;
  /** 状态表变化时通知(适配层据此 fire 预览刷新;频率 = 建轮 1 次 + 每块终态 1 次) */
  onStateChanged(): void;
  /** 并发上限(translateLink.markdown.concurrency,每次开轮重读) */
  getConcurrency(): number;
  /** 防抖窗口(毫秒),默认 500 */
  readonly debounceMs?: number;
  /** 计时排程注入(测试用手动时钟) */
  readonly schedule?: Schedule;
}

/** 单个译文 URI 的重翻调度会话(一个源文档的预览对应一个会话)。 */
export interface MarkdownPreviewSession {
  /** 首次装载虚拟文档时调用:无轮则开全量轮;有轮则不动(渐进刷新重入安全)。 */
  ensureStarted(): Promise<void>;
  /** 源文档编辑事件(适配层已过滤非 file/markdown 文档):防抖窗口后增量重翻。 */
  notifySourceEdited(): void;
  /** 目标/源语言变化:译文整体作废,立即全量重翻(不防抖)。 */
  invalidateTranslations(): void;
  /**
   * 停止会话(预览标签关闭):不再发起新的块请求(含失败重试),在途请求
   * 不中断(自然结束,结果进缓存无害)但其回调整体丢弃,当前轮清空——
   * 会话就此作废,下次打开/恢复由适配层重建会话重走全流程。
   */
  stop(): void;
  /**
   * 聚焦补翻:重发当前轮里此前失败的块(failed→pending 后只发失败块,
   * 成功块与翻译中块不动),返回的 Promise 在补翻全部终态后 resolve
   * (调用方可不等待,渐进刷新由 onStateChanged 通知)。无失败块时不发
   * 任何请求、不通知。
   */
  retryFailed(): Promise<void>;
  /** 当前轮(段序列 + 状态表,与段索引严格对齐),组装快照用。无轮(未开/已停)时为 null。 */
  currentRound(): { segments: readonly MdSegment[]; blocks: ReadonlyMap<number, BlockState> } | null;
}

interface ActiveRound {
  readonly segments: readonly MdSegment[];
  readonly blocks: Map<number, BlockState>;
}

/**
 * 构造预览会话。调度规则:
 * - 建轮(ensureStarted / 防抖 / 语言失效)总是「读最新源文 → 重解析 → 重翻计划 →
 *   替换当前轮 → fire → 后台翻任务」;快照组装永远用当前轮(段序列与状态表
 *   严格对齐),防翻译进行中编辑造成的段索引漂移;
 * - 每次建轮递增代次,旧轮任务的回调(轮已被替换)直接丢弃——迟到译文不写入、
 *   不 fire,防幽灵刷新;
 * - 建轮前若已有更新代次排队(并发建轮竞态),本代次作废退出;
 * - stop()(预览标签关闭)后会话作废:停发新块请求、丢弃在途回调、清空轮,
 *   后续任何事件(编辑/语言失效/重新装载)不再建轮(重建会话是适配层的职责)。
 */
export function createMarkdownPreviewSession(deps: MarkdownPreviewSessionDeps): MarkdownPreviewSession {
  const guard = createGenerationGuard();
  const debouncer = createDebouncer(deps.debounceMs ?? EDIT_DEBOUNCE_MS, deps.schedule);
  let round: ActiveRound | null = null;
  let starting: Promise<void> | null = null;
  let stopped = false;

  /** 建轮:读最新源文 → 重解析 → 计划(未变块回填)→ 替换当前轮 → fire → 后台跑任务。 */
  const startRound = async (keepTranslated: boolean): Promise<void> => {
    const generation = guard.next();
    const source = await deps.readSource();
    // 读源期间可能有更新的事件(再编辑/再切语言)排了新代次:本轮作废,让最新者建轮
    if (!guard.isCurrent(generation) || stopped) {
      return;
    }
    const segments = parseMarkdownSegments(source);
    const plan = planRetranslation(
      segments,
      round === null ? null : { segments: round.segments, blocks: round.blocks },
      keepTranslated,
    );
    const target: ActiveRound = { segments, blocks: plan.blocks };
    round = target;
    deps.onStateChanged();
    void translateJobs(plan.jobs, {
      concurrency: Math.max(1, deps.getConcurrency()),
      translate: deps.translate,
      // 预览已关(停止):不再取号发起新的块请求,失败重试也不发起
      shouldContinue: () => !stopped,
      onBlockResult: (index, result) => {
        // 轮已被替换(更新代次的编辑/语言重翻)或会话已停 = 旧任务迟到回调:
        // 整体丢弃,不写入(防段索引漂移污染)、不 fire(防幽灵刷新)
        if (stopped || round !== target) {
          return;
        }
        if (result.kind === 'translated') {
          target.blocks.set(index, { state: 'translated', translated: result.translated });
        } else {
          target.blocks.set(index, { state: 'failed', text: result.text });
        }
        deps.onStateChanged();
      },
    });
  };

  return {
    async ensureStarted(): Promise<void> {
      if (stopped || round !== null) {
        return; // 已停(作废会话)或已有轮(渐进刷新重入):不动
      }
      // 并发装载合并:同一虚拟文档的并发 ensureStarted 只建一轮
      starting ??= startRound(true).finally(() => {
        starting = null;
      });
      await starting;
    },
    notifySourceEdited(): void {
      if (stopped) {
        return; // 已停会话不再响应编辑
      }
      // 无轮(虚拟文档未装载)时编辑事件无意义,防抖触发时再读最新源文建轮
      debouncer.trigger(() => {
        void startRound(true);
      });
    },
    invalidateTranslations(): void {
      if (stopped) {
        return; // 已停会话不再响应语言变化
      }
      // 语言已变:悬置的编辑触发作废(全量重翻会读到含编辑的最新源文,内容无损)
      debouncer.cancel();
      void startRound(false);
    },
    stop(): void {
      stopped = true;
      debouncer.cancel(); // 悬置的编辑重翻不再触发
      guard.next(); // 在途建轮的读源回调就此作废
      round = null; // 迟到的块终态回调据此丢弃,状态清空
    },
    async retryFailed(): Promise<void> {
      if (stopped || round === null) {
        return; // 无轮(未开/已停)没有可补的失败块
      }
      const target = round;
      const jobs = collectFailedJobs(target.blocks);
      if (jobs.length === 0) {
        return; // 无失败块:纯聚焦,不发请求、不通知
      }
      for (const job of jobs) {
        target.blocks.set(job.index, { state: 'pending' });
      }
      deps.onStateChanged();
      await translateJobs(jobs, {
        concurrency: Math.max(1, deps.getConcurrency()),
        translate: deps.translate,
        shouldContinue: () => !stopped,
        onBlockResult: (index, result) => {
          // 补翻进行中轮被替换(编辑/语言重翻)或会话已停:迟到回调丢弃
          if (stopped || round !== target) {
            return;
          }
          if (result.kind === 'translated') {
            target.blocks.set(index, { state: 'translated', translated: result.translated });
          } else {
            target.blocks.set(index, { state: 'failed', text: result.text });
          }
          deps.onStateChanged();
        },
      });
    },
    currentRound() {
      return round === null ? null : { segments: round.segments, blocks: round.blocks };
    },
  };
}
