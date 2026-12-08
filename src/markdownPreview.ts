import * as vscode from 'vscode';
import { countRequestableBlocks, shouldConfirmBlockCount } from './markdown/confirm.js';
import { PreviewLifecycles, collectFailedJobs } from './markdown/lifecycle.js';
import { parseMarkdownSegments } from './markdown/segments.js';
import { buildSnapshot, type BlockState } from './markdown/snapshot.js';
import { collectJobs, createConcurrencyGate, translateJobs, type TranslateJob } from './markdown/translate.js';
import type { TranslateResult } from './types.js';

/**
 * Markdown 翻译预览(vscode 适配层):虚拟译文文档 + 内置预览容器。
 *
 * - 自定义 scheme `translate-link-md` 的 `TextDocumentContentProvider`
 *   提供译文快照:首次调用返回全文**原文+行尾 loading 标记**(预览秒开不白屏),
 *   同时后台逐块送翻;每块终态即 fire 变更事件渐进刷新——成功块回填译文,
 *   失败块(自动重试 1 次后仍失败)保留原文+行尾 ⚠️ 警告标记,失败原因由
 *   注入的 translate 入口(translateCached)写入 "Translate Link" 输出通道。
 * - 译文 URI 的 path 与源文件绝对路径一致(内置预览据此同步滚动),
 *   源 URI 放 query(URL 编码)。
 * - 打开方式:`openTextDocument(译文URI)` 装载虚拟文档,再执行内置 Markdown
 *   扩展的 `markdown.showLockedPreviewToSide`(锁定预览,不跟随编辑器切换)。
 *   该命令非公开 API,但被多个流行扩展使用,是本方案的已知约定。
 * - 成本确认(#6):**打开新预览前**先纯解析统计可翻译块数(不发请求),超过
 *   `markdown.confirmThreshold`(默认 300)时弹「翻译/取消」确认,取消则
 *   本次不开预览、不发任何请求;阈值 0 关闭确认。
 * - 生命周期(#8):命令幂等——预览已开则聚焦已有预览标签(不开第二个)并
 *   补翻此前失败的块,**不重新弹成本确认**(确认是「打开新预览」的门,聚焦
 *   不重新收费);预览标签关闭即停止该文档的后台翻译任务:不再发起新的块
 *   请求,在途请求不中断(结果进缓存无害),过期回调整体丢弃(代次失效);
 *   关闭归属靠预览标签标题配对(虚拟文档关闭不广播事件、webview 标签不带
 *   资源 URI);VSCode 重启后恢复的预览标签由 provider **被动**响应:收到
 *   内容请求时发现状态丢失,重新走翻译流程(先原文快照,渐进翻),不做
 *   主动轮询刷新。多文档状态按译文 URI 隔离,翻译并发共享全局闸门(#1)。
 *
 * 不做:编辑跟随(#7)、不注册 FileSystemProvider(资源映射是 #5,图片裂可接受)。
 */

/** 虚拟译文文档的 URI scheme。 */
export const MARKDOWN_PREVIEW_SCHEME = 'translate-link-md';

/**
 * 构造译文 URI:path 与源文件绝对路径完全一致,源 URI 放 query(URL 编码)。
 */
export function buildPreviewUri(source: vscode.Uri): vscode.Uri {
  return vscode.Uri.from({
    scheme: MARKDOWN_PREVIEW_SCHEME,
    path: source.path,
    query: encodeURIComponent(source.toString()),
  });
}

/** Markdown 翻译预览的外部依赖,由 extension.ts 注入(配置读取 + 带缓存的翻译)。 */
export interface MarkdownPreviewDeps {
  /** 带缓存的翻译入口(与悬停/选区命令共用 translateCached,from/to 在注入处读取) */
  translate(text: string): Promise<TranslateResult>;
  /** 全局并发上限(translateLink.markdown.concurrency) */
  getConcurrency(): number;
  /** 成本确认阈值(translateLink.markdown.confirmThreshold,0 = 关闭确认) */
  getConfirmThreshold(): number;
}

export function registerMarkdownPreviewFeature(
  context: vscode.ExtensionContext,
  deps: MarkdownPreviewDeps,
): void {
  // 每个译文 URI 的翻译进度:段索引 → 块状态(pending/translated/failed)。
  // 该 Map 的存在同时是「该文档的全量翻译任务已发起」标记:provider 每次被
  // 请求都按最新状态重出快照,但任务只在 Map 缺席时发起一次(幂等);
  // 预览关闭时随登记一并清除。
  const translations = new Map<string, Map<number, BlockState>>();
  // 预览生命周期登记(文档维度,按译文 URI 键):「哪个文档的预览已打开」。
  // 命令据 isOpen 判定幂等(已开 → 聚焦补翻,不重新弹成本确认);
  // provider 收到内容请求时发现未登记(重启恢复的 tab)→ 被动登记并重走
  // 翻译流程;预览标签关闭 → 虚拟文档关闭事件中撤销登记并停任务。
  const lifecycles = new PreviewLifecycles();
  // 全局并发闸门:多文档同时预览时总并发仍受配置约束
  const gate = createConcurrencyGate(deps.getConcurrency);
  const change = new vscode.EventEmitter<vscode.Uri>();

  const provider: vscode.TextDocumentContentProvider = {
    onDidChange: change.event,
    async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
      const key = uri.toString();
      const sourceUri = vscode.Uri.parse(decodeURIComponent(uri.query));
      // 源文档经 VSCode 文档池缓存,T1 会话内源文件不重读盘
      const sourceDoc = await vscode.workspace.openTextDocument(sourceUri);
      const segments = parseMarkdownSegments(sourceDoc.getText());
      if (!lifecycles.isOpen(key)) {
        // 首开(命令装载触发)或重启恢复的预览标签被动请求内容:登记未开,
        // 走完整流程(首译状态缺失,下面补齐后发起);重复请求(fire 刷新等)
        // 时已登记,不重发任务。
        lifecycles.open(key);
      }
      let done = translations.get(key);
      if (done === undefined) {
        // 首译:全部送翻块标 pending,快照秒出全文(原文+行尾 loading 标记),
        // 无白屏等待;不送翻的块(结构保护、全空白)不标,用户能区分
        // 「还没翻到」与「不翻」。Map 缺席才发起——fire 触发的重复请求不重发。
        done = new Map<number, BlockState>();
        translations.set(key, done);
        for (const job of collectJobs(segments)) {
          done.set(job.index, { state: 'pending' });
        }
        void runJobs(key, collectJobs(segments));
      }
      // 翻译尚未推进时快照即全文原文+loading 标记,预览立即有内容
      return buildSnapshot(segments, done);
    },
  };

  /**
   * 发起一轮块翻译(全量或补翻):经并发闸门送翻,每块终态更新进度并 fire 刷新。
   * 生命周期注入(代次):预览关闭后不再发起新的块请求(含失败重试),
   * 在途请求自然结束(结果进缓存无害),过期回调整体丢弃。
   */
  const runJobs = (key: string, jobs: readonly TranslateJob[]): Promise<void> => {
    return translateJobs(
      jobs,
      lifecycles.guardTask(key, {
        concurrency: Math.max(1, deps.getConcurrency()),
        translate: (text) =>
          gate
            .run(() => deps.translate(text))
            .then((result) => result.translated),
        onBlockResult: (index, result) => {
          // 每块终态(成功或重试后失败)即更新快照并 fire:逐块渐进刷新,
          // 单块刷新只改自己的状态,其他块的显示不受扰(状态表按段索引隔离)
          const done = translations.get(key);
          if (done === undefined) {
            return; // 预览已关(状态清除):双保险丢弃
          }
          if (result.kind === 'translated') {
            done.set(index, { state: 'translated', translated: result.translated });
          } else {
            done.set(index, { state: 'failed', text: result.text });
          }
          // 用 key 反解析 fire:与 provider 收到的 URI 字符串严格一致,
          // 预览 tab 才能对上号(渐进刷新链路)
          change.fire(vscode.Uri.parse(key));
        },
      }),
    ).then(() => undefined);
  };

  /**
   * 聚焦已有预览时补翻此前失败的块:重置回 pending(行尾 loading 标记重现)
   * 并只重发失败块;成功块与翻译中块不动。无失败块时纯聚焦,不发请求。
   */
  const retryFailedBlocks = async (key: string): Promise<void> => {
    // 先把虚拟文档装回池:预览开着但文档可能已被池回收(静置无引用时 VSCode
    // 会回收自定义 scheme 文档),fire 变更事件只对池中文档生效——不装载则
    // 补翻的渐进刷新到不了预览
    await vscode.workspace.openTextDocument(vscode.Uri.parse(key));
    const done = translations.get(key);
    if (done === undefined) {
      return; // 状态与登记错位(防御):没有可补的失败块
    }
    const jobs = collectFailedJobs(done);
    if (jobs.length === 0) {
      return;
    }
    for (const job of jobs) {
      done.set(job.index, { state: 'pending' });
    }
    change.fire(vscode.Uri.parse(key));
    void runJobs(key, jobs);
  };

  // ==== 预览标签关闭的检测 ====
  // 虚拟译文文档(自定义 scheme)被 VSCode 关闭时不广播 onDidCloseTextDocument,
  // 预览标签(webview tab)也不携带资源 URI——归属只能靠标签标题配对:
  // 内置 Markdown 扩展按源文件名命名预览标签(「[Preview] 文件名」,文案随
  // 本地化变化,故只做标题差集与等值比对,不解析格式)。打开预览时抓取
  // 新增标签的标题登记,关闭事件按标题与数量配对到登记文档;全部预览标签
  // 关光时未配对上的登记一并停止(单文档场景由此精确覆盖)。
  const markdownPreviewTabLabels = (): string[] =>
    vscode.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .filter((tab) => {
        const input = tab.input as { viewType?: string } | undefined;
        return input?.viewType !== undefined && input.viewType.includes('markdown.preview');
      })
      .map((tab) => tab.label);

  /** after 相对 before 多出的第一个标题(多重集合差集)。 */
  const firstAddedLabel = (
    after: readonly string[],
    before: readonly string[],
  ): string | undefined => {
    const pool = [...before];
    for (const label of after) {
      const i = pool.indexOf(label);
      if (i === -1) {
        return label;
      }
      pool.splice(i, 1);
    }
    return undefined;
  };

  /** 撤销被关预览的登记并清除翻译状态(任务句柄随登记失效,停发新块请求)。 */
  const stopClosedPreviews = (closedTabLabels: readonly string[]): void => {
    const doomed = lifecycles.onPreviewTabsClosed(
      closedTabLabels,
      markdownPreviewTabLabels().length,
    );
    for (const key of doomed) {
      translations.delete(key);
    }
  };

  const tabsWatcher = vscode.window.tabGroups.onDidChangeTabs((e) => {
    const closedPreviewLabels = e.closed
      .filter((tab) => {
        const input = tab.input as { viewType?: string } | undefined;
        return input?.viewType !== undefined && input.viewType.includes('markdown.preview');
      })
      .map((tab) => tab.label);
    if (closedPreviewLabels.length === 0) {
      return;
    }
    stopClosedPreviews(closedPreviewLabels);
  });

  // 兜底:标签组被关闭(如整组关闭)时,若所有 Markdown 预览标签已关光,
  // 残留登记(标题没抓到或配对失败)一并停止。注意只在组关闭(closed)时核对——
  // 打开预览会创建侧边标签组(opened),此刻新标签尚未注册,若凭「预览标签数
  // 为 0」就清登记,会误停刚发起的翻译
  const tabGroupsWatcher = vscode.window.tabGroups.onDidChangeTabGroups((e) => {
    if (e.closed.length === 0) {
      return;
    }
    if (markdownPreviewTabLabels().length === 0) {
      stopClosedPreviews([]);
    }
  });

  /**
   * 打开预览标签并登记其标题(归属配对用):先装载虚拟文档(触发 provider
   * 首开与后台翻译),再执行内置锁定预览命令;预览标签建立是异步的,等它
   * 出现后取标题差集登记到生命周期。
   */
  const openPreviewTab = async (key: string, previewUri: vscode.Uri): Promise<void> => {
    const labelsBefore = markdownPreviewTabLabels();
    await vscode.workspace.openTextDocument(previewUri);
    await vscode.commands.executeCommand('markdown.showLockedPreviewToSide', previewUri);
    const deadline = Date.now() + 5000;
    for (;;) {
      const labelsNow = markdownPreviewTabLabels();
      if (labelsNow.length > labelsBefore.length || Date.now() > deadline) {
        const added = firstAddedLabel(labelsNow, labelsBefore);
        if (added !== undefined) {
          lifecycles.noteTabLabel(key, added);
        }
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };

  const openPreviewCmd = vscode.commands.registerCommand(
    'translateLink.openMarkdownPreview',
    async (uri?: vscode.Uri): Promise<void> => {
      let source: vscode.Uri | undefined =
        uri !== undefined && uri.scheme === 'file' ? uri : undefined;
      if (source === undefined) {
        // 命令面板入口:取活动编辑器,仅 Markdown 文件可见入口的兜底判定
        const editor = vscode.window.activeTextEditor;
        source =
          editor !== undefined &&
          editor.document.languageId === 'markdown' &&
          editor.document.uri.scheme === 'file'
            ? editor.document.uri
            : undefined;
      }
      if (source === undefined) {
        vscode.window.showInformationMessage('Markdown 翻译预览:请先打开一个 Markdown 文件');
        return;
      }
      const previewUri = buildPreviewUri(source);
      const key = previewUri.toString();
      if (lifecycles.isOpen(key)) {
        // 预览已开(命令幂等):聚焦已有预览标签(内置命令对同资源复用
        // 已有锁定预览),顺带补翻此前失败的块;不重新弹成本确认——
        // 确认是「打开新预览」的门,聚焦不重新收费。
        await vscode.commands.executeCommand('markdown.showLockedPreviewToSide', previewUri);
        await retryFailedBlocks(key);
        return;
      }
      // 成本确认(仅首开路径):先纯解析统计可翻译块数(不发任何请求),
      // 超过阈值时弹确认;块数即预计请求数(逐块独立送翻)
      const sourceDoc = await vscode.workspace.openTextDocument(source);
      const blockCount = countRequestableBlocks(parseMarkdownSegments(sourceDoc.getText()));
      if (shouldConfirmBlockCount(blockCount, deps.getConfirmThreshold())) {
        const proceed = await vscode.window.showInformationMessage(
          `此文档约 ${blockCount} 个可翻译块,将发起 ${blockCount} 次 LLM 请求,是否继续?`,
          '翻译',
          '取消',
        );
        if (proceed !== '翻译') {
          // 取消(或直接关掉通知):本次不开预览、不发任何请求;下次执行命令重新询问
          return;
        }
      }
      await openPreviewTab(key, previewUri);
    },
  );

  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(MARKDOWN_PREVIEW_SCHEME, provider),
    change,
    tabsWatcher,
    tabGroupsWatcher,
    openPreviewCmd,
  );
}
