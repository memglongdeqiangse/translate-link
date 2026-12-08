import * as vscode from 'vscode';
import { countRequestableBlocks, shouldConfirmBlockCount } from './markdown/confirm.js';
import {
  createMarkdownPreviewSession,
  type MarkdownPreviewSession,
} from './markdown/follow.js';
import { parseMarkdownSegments } from './markdown/segments.js';
import { buildSnapshot } from './markdown/snapshot.js';
import { createConcurrencyGate } from './markdown/translate.js';
import type { TranslateResult } from './types.js';

/**
 * Markdown 翻译预览(vscode 适配层):虚拟译文文档 + 内置预览容器。
 *
 * - 自定义 scheme `translate-link-md` 的 `TextDocumentContentProvider`
 *   提供译文快照:首次调用返回全文**原文+行尾 loading 标记**(预览秒开不白屏),
 *   同时后台逐块送翻;每块终态即 fire 变更事件渐进刷新——成功块回填译文,
 *   失败块(自动重试 1 次后仍失败)保留原文+行尾 ⚠️ 警告标记,失败原因由
 *   注入的 translate 入口(translateCached)写入 "Translate Link" 输出通道。
 * - **编辑跟随(#7)**:监听源 Markdown 文件的 `onDidChangeTextDocument`
 *   (译文 scheme 自身的变更不算),500ms 防抖窗口内多次编辑只触发一次重翻;
 *   重翻按最新文档重解析,未变块(相同送翻文本)直接回填旧译文——零请求、
 *   无 loading 闪烁,变化块走正常翻译(渐进、可失败重试)。
 * - **语言联动(#7)**:监听 `translateLink.targetLanguage` / `sourceLanguage`
 *   配置变化,已打开的预览译文整体作废并立即重翻(单飞缓存 key 已含 from/to,
 *   切回旧语言时未变块命中缓存、零真实请求)。此监听与 extension.ts 里刷新
 *   状态栏的 onDidChangeConfiguration 各司其职,互不重复。
 * - **过期任务丢弃(#7)**:每次重翻建新轮并递增代次,旧轮任务的迟到回调
 *   直接丢弃——翻译进行中编辑源文档不会发生段索引漂移污染与幽灵刷新
 *   (调度细节见 markdown/follow.ts)。
 * - 同一 scheme 上另注册**只读 `FileSystemProvider`**(双 provider 各司其职):
 *   带 query 的 URI(译文文档本身)`readFile`/`stat` 走译文快照(与内容提供方同源);
 *   无 query 的资源 URI(预览里解析出的相对路径图片等)映射回本地磁盘读取
 *   ——译文 URI 的 path 与源文件一致,相对资源因此落在同 scheme 下且路径可直映射,
 *   预览图片不裂。写操作一律抛 `FileSystemError.NoPermissions`。
 * - 译文 URI 的 path 与源文件绝对路径一致(内置预览据此同步滚动),
 *   源 URI 放 query(URL 编码)。
 * - 打开方式:`openTextDocument(译文URI)` 装载虚拟文档,再执行内置 Markdown
 *   扩展的 `markdown.showLockedPreviewToSide`(锁定预览,不跟随编辑器切换)。
 *   该命令非公开 API,但被多个流行扩展使用,是本方案的已知约定。
 * - 成本确认(#6):命令执行时先纯解析统计可翻译块数(不发请求),超过
 *   `markdown.confirmThreshold`(默认 300)时弹「翻译/取消」确认,取消则
 *   本次不开预览、不发任何请求;阈值 0 关闭确认。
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
  // 每个译文 URI 一个重翻调度会话(编辑跟随防抖、增量复用、语言失效、
  // 过期丢弃都在会话内,见 markdown/follow.ts)。会话不清理:预览标签关闭
  // 停任务是 #8 的生命周期范围
  const sessions = new Map<string, MarkdownPreviewSession>();
  // 全局并发闸门:多文档同时预览时总并发仍受配置约束
  const gate = createConcurrencyGate(deps.getConcurrency);
  const change = new vscode.EventEmitter<vscode.Uri>();
  // FileSystemProvider 的文件变更事件:从不 fire(见 fsProvider.onDidChangeFile 注释)
  const fileChange = new vscode.EventEmitter<vscode.FileChangeEvent[]>();

  /**
   * readFile(译文文档)后延迟重发变更事件的等待时长:预览 tab 从隐藏恢复
   * 可见时 webview 会重读资源,补 fire 一次确保快照刷新(参考
   * vscode-comment-translate 的手法,时长亦取其经验值)。
   */
  const REFIRE_DELAY_MS = 300;
  // 每个译文 URI 至多一个待触发的延迟 fire(重复 readFile 合并,不叠加事件)
  const refireTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const scheduleRefire = (uri: vscode.Uri): void => {
    const key = uri.toString();
    const prev = refireTimers.get(key);
    if (prev !== undefined) {
      clearTimeout(prev);
    }
    const timer = setTimeout(() => {
      refireTimers.delete(key);
      change.fire(uri);
    }, REFIRE_DELAY_MS);
    refireTimers.set(key, timer);
  };

  /** 惰性建会话:译文 URI →(读源文 + 翻译 + 状态通知)依赖全部注入。 */
  const getSession = (previewUri: vscode.Uri): MarkdownPreviewSession => {
    const key = previewUri.toString();
    let session = sessions.get(key);
    if (session !== undefined) {
      return session;
    }
    const sourceUri = vscode.Uri.parse(decodeURIComponent(previewUri.query));
    session = createMarkdownPreviewSession({
      // 源文档经 VSCode 文档池缓存,会话内源文件不重读盘,编辑后内容即时可读
      readSource: async () => (await vscode.workspace.openTextDocument(sourceUri)).getText(),
      translate: (text) =>
        gate
          .run(() => deps.translate(text))
          .then((result) => result.translated),
      getConcurrency: deps.getConcurrency,
      // 每次状态表变化(建轮 1 次 + 每块终态 1 次)fire 预览刷新
      onStateChanged: () => change.fire(previewUri),
    });
    sessions.set(key, session);
    return session;
  };

  /**
   * 取译文快照:TextDocumentContentProvider 与只读 FileSystemProvider 共用的
   * 单一实现。无轮(首开/重启恢复)则建全量轮(全部块标 pending,快照秒出
   * 全文原文+行尾 loading 标记,无白屏等待;不送翻的块不标,用户能区分
   * 「还没翻到」与「不翻」);快照永远用当前轮组装——段序列与状态表严格对齐,
   * 翻译进行中编辑不会造成段索引漂移。
   */
  const provideSnapshot = async (uri: vscode.Uri): Promise<string> => {
    const session = getSession(uri);
    // 有轮(渐进刷新重入)时不动,防重复开轮
    await session.ensureStarted();
    const round = session.currentRound();
    return round === null ? '' : buildSnapshot(round.segments, round.blocks);
  };

  const provider: vscode.TextDocumentContentProvider = {
    onDidChange: change.event,
    provideTextDocumentContent: (uri) => provideSnapshot(uri),
  };

  /**
   * 只读 FileSystemProvider:让预览里的相对资源可读。URI 判定:
   * - 带 query → 译文文档本身,走译文快照(与内容提供方同源);
   * - 无 query → 预览解析出的相对资源(scheme 保留、path 即本地绝对路径),
   *   仅换 scheme 映射回磁盘(不做字符串重编码,path 编码原样保留)。
   * 写操作一律拒绝:{ isReadonly: true } 让 VSCode 在 API 层拦截一次,
   * provider 内再抛一次作双保险。
   */
  const fsProvider: vscode.FileSystemProvider = {
    // 资源文件的磁盘变更不监听:预览刷新由内容提供方的 change 事件驱动
    onDidChangeFile: fileChange.event,
    async readFile(uri: vscode.Uri): Promise<Uint8Array> {
      if (uri.query.length > 0) {
        const snapshot = await provideSnapshot(uri);
        scheduleRefire(uri);
        return new Uint8Array(Buffer.from(snapshot, 'utf8'));
      }
      return vscode.workspace.fs.readFile(uri.with({ scheme: 'file', query: '' }));
    },
    async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
      if (uri.query.length > 0) {
        const snapshot = await provideSnapshot(uri);
        return {
          type: vscode.FileType.File,
          ctime: 0,
          mtime: Date.now(),
          size: Buffer.byteLength(snapshot, 'utf8'),
        };
      }
      return vscode.workspace.fs.stat(uri.with({ scheme: 'file', query: '' }));
    },
    async readDirectory(): Promise<[string, vscode.FileType][]> {
      // 该 scheme 下没有目录语义(预览只按文件路径取资源)
      return [];
    },
    writeFile(): Promise<void> {
      throw vscode.FileSystemError.NoPermissions('虚拟译文文档及映射资源只读');
    },
    delete(): Promise<void> {
      throw vscode.FileSystemError.NoPermissions('虚拟译文文档及映射资源只读');
    },
    rename(): Promise<void> {
      throw vscode.FileSystemError.NoPermissions('虚拟译文文档及映射资源只读');
    },
    createDirectory(): Promise<void> {
      throw vscode.FileSystemError.NoPermissions('虚拟译文文档及映射资源只读');
    },
    watch(): vscode.Disposable {
      return new vscode.Disposable(() => {});
    },
  };

  // 编辑跟随:只监听磁盘上的 Markdown 源文档(译文 scheme 自身的变更不算,
  // 否则自己的 fire 会重新触发重翻形成回环);500ms 防抖在会话内
  const docWatcher = vscode.workspace.onDidChangeTextDocument((event) => {
    if (event.document.uri.scheme !== 'file') {
      return;
    }
    if (event.document.languageId !== 'markdown') {
      return;
    }
    const session = sessions.get(buildPreviewUri(event.document.uri).toString());
    if (session !== undefined) {
      session.notifySourceEdited();
    }
  });

  // 语言联动:目标/源语言变化 → 已打开的预览(已建会话)译文整体作废重翻。
  // 只检查具体配置键,与 extension.ts 刷新状态栏的监听职责互不重叠
  const languageWatcher = vscode.workspace.onDidChangeConfiguration((event) => {
    if (
      event.affectsConfiguration('translateLink.targetLanguage') ||
      event.affectsConfiguration('translateLink.sourceLanguage')
    ) {
      for (const session of sessions.values()) {
        session.invalidateTranslations();
      }
    }
  });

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
      // 成本确认:先纯解析统计可翻译块数(不发任何请求),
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
      const previewUri = buildPreviewUri(source);
      // 先装载虚拟文档(触发 provider 首开与后台翻译),再开锁定预览
      await vscode.workspace.openTextDocument(previewUri);
      await vscode.commands.executeCommand('markdown.showLockedPreviewToSide', previewUri);
    },
  );

  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(MARKDOWN_PREVIEW_SCHEME, provider),
    // 只读注册:VSCode 在 workspace.fs 层先拦截写操作,provider 内抛错双保险
    vscode.workspace.registerFileSystemProvider(MARKDOWN_PREVIEW_SCHEME, fsProvider, {
      isReadonly: true,
    }),
    change,
    docWatcher,
    languageWatcher,
    fileChange,
    // 卸载时清空待触发的延迟 fire 定时器
    new vscode.Disposable(() => {
      for (const timer of refireTimers.values()) {
        clearTimeout(timer);
      }
      refireTimers.clear();
    }),
    openPreviewCmd,
  );
}
