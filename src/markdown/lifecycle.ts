/**
 * Markdown 翻译预览的生命周期状态机(纯逻辑,不依赖 vscode,便于离线单测)。
 *
 * 管理每个译文 URI(键)的预览生命周期,收口四件事:
 * - **命令幂等**:同一文档重复执行「打开 Markdown 翻译预览」→ 判定 already-open,
 *   适配层聚焦已有预览标签(不开第二个)并补翻此前失败的块;
 * - **关 tab 停任务**:预览关闭 → 任务句柄失效:不再发起新的块请求(含失败重试),
 *   在途请求无法中断(LLM 超时自然结束,结果进缓存无害),其终态回调整体丢弃;
 * - **重启恢复**:provider 被动收到内容请求时状态丢失 → 重新走翻译流程
 *   (适配层发现未登记即重开,不主动轮询);
 * - **关 tab 归属判定**:VSCode 的预览标签(webview tab)不携带资源 URI,
 *   自定义 scheme 文档的关闭也不广播 onDidCloseTextDocument,归属只能靠
 *   标签标题配对:打开预览时登记该预览标签的标题(内置 Markdown 扩展按
 *   源文件名命名),关闭事件按标题与数量配对到登记文档;全部预览标签关光
 *   时未配对上的登记一并停止(单文档场景由此精确覆盖)。
 *
 * 失效判定用**代次**(每 key 一个递增号):任务句柄发起时捕获当前代次,
 * 每次取号/回调前核对;预览关闭删除登记,关闭后重开分配新代次——旧句柄
 * 即使撞上「同名 key 再次打开」也不会复活(参考实现的 generationId 思路)。
 */
import type { BlockState } from './snapshot.js';
import type { TranslateBlocksDeps, TranslateJob } from './translate.js';

/** open 结果:首开(走完整流程)/ 已开(聚焦已有预览)。 */
export type OpenResult = 'first-open' | 'already-open';

interface PreviewEntry {
  /** 该预览的代次号(失效判定的基准)。 */
  readonly generation: number;
  /** 预览标签的标题(打开后异步抓取;抓不到则靠「全部关光」兜底停止)。 */
  tabLabel?: string;
}

export class PreviewLifecycles {
  /** key → 登记信息;存在即「该文档的预览已开」。 */
  private readonly entries = new Map<string, PreviewEntry>();
  private counter = 0;

  /** 预览是否已开(命令据此决定弹成本确认还是聚焦补翻)。 */
  isOpen(key: string): boolean {
    return this.entries.has(key);
  }

  /**
   * 登记预览打开:首次 first-open,重复 already-open(幂等,不换代次——
   * 聚焦补翻与原任务同代次,预览关闭时一并停止)。
   */
  open(key: string): OpenResult {
    if (this.entries.has(key)) {
      return 'already-open';
    }
    this.counter += 1;
    this.entries.set(key, { generation: this.counter });
    return 'first-open';
  }

  /**
   * 预览关闭:登记删除,该 key 的所有任务句柄失效。返回是否确有关闭
   * (未登记的文档不误停)。
   */
  close(key: string): boolean {
    return this.entries.delete(key);
  }

  /** 登记该预览的标签标题(打开后标签异步出现时补记;同名按数量配对)。 */
  noteTabLabel(key: string, tabLabel: string): void {
    const entry = this.entries.get(key);
    if (entry !== undefined) {
      entry.tabLabel = tabLabel;
    }
  }

  /**
   * 预览标签关闭事件的归属判定与执行:撤销被关预览的登记(任务句柄随之
   * 失效——停发新块请求、丢弃在途回调),返回被停止的 keys(适配层据此
   * 清除翻译状态)。
   * - 标题配对:被关预览标签的标题与登记一致(同名按关闭数量配对,多开
   *   同名文档时数量守恒,剩谁由配对顺序决定);
   * - 计数兜底:全部 Markdown 预览标签关光(用户自己的普通预览也关光)
   *   时,未配对上的登记一并停止——单文档场景没有别的预览标签混入,
   *   由此精确覆盖「没抓到标题」的登记。
   * 关掉别人家的 markdown 预览(标题不匹配且仍有预览标签存在)不误伤。
   */
  onPreviewTabsClosed(
    closedTabLabels: readonly string[],
    currentPreviewTabCount: number,
  ): string[] {
    const wanted = new Map<string, number>(); // 标题 → 被关数量
    for (const label of closedTabLabels) {
      wanted.set(label, (wanted.get(label) ?? 0) + 1);
    }
    const doomed: string[] = [];
    for (const [key, entry] of this.entries) {
      const remaining = entry.tabLabel === undefined ? 0 : wanted.get(entry.tabLabel) ?? 0;
      if (remaining > 0) {
        wanted.set(entry.tabLabel as string, remaining - 1);
        doomed.push(key);
      }
    }
    if (currentPreviewTabCount === 0) {
      for (const key of this.entries.keys()) {
        if (!doomed.includes(key)) {
          doomed.push(key);
        }
      }
    }
    for (const key of doomed) {
      this.entries.delete(key);
    }
    return doomed;
  }

  /**
   * 包装块翻译依赖,注入代次检查(关 tab 停任务的实现核心):
   * - shouldContinue:预览关闭后为 false——worker 不再取号发起新块请求,
   *   失败重试(也是新请求)同样不发起;
   * - onBlockResult:预览关闭后整体丢弃(过期回调不更新状态、不 fire)。
   */
  guardTask(key: string, deps: TranslateBlocksDeps): TranslateBlocksDeps {
    const generation = this.entries.get(key)?.generation;
    const isCurrent = (): boolean => this.entries.get(key)?.generation === generation;
    const userShouldContinue = deps.shouldContinue;
    return {
      ...deps,
      shouldContinue: userShouldContinue === undefined ? isCurrent : () => userShouldContinue() && isCurrent(),
      onBlockResult:
        deps.onBlockResult === undefined
          ? undefined
          : (index, result) => {
              if (isCurrent()) {
                deps.onBlockResult?.(index, result);
              }
            },
    };
  }
}

/**
 * 收集需补翻的失败块(段索引 → 送翻文本):聚焦已有预览时只补 failed,
 * 成功块与翻译中块不动(补翻译不改它们的显示)。
 */
export function collectFailedJobs(blocks: ReadonlyMap<number, BlockState>): TranslateJob[] {
  const jobs: TranslateJob[] = [];
  blocks.forEach((block, index) => {
    if (block.state === 'failed') {
      jobs.push({ index, text: block.text });
    }
  });
  return jobs;
}
