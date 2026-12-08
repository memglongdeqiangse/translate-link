import * as vscode from 'vscode';
import { countRequestableBlocks, shouldConfirmBlockCount } from './markdown/confirm.js';
import { parseMarkdownSegments, type MdSegment } from './markdown/segments.js';
import { buildSnapshot, type BlockState } from './markdown/snapshot.js';
import { collectJobs, createConcurrencyGate, translateSegments } from './markdown/translate.js';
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
 * - 成本确认(#6):命令执行时先纯解析统计可翻译块数(不发请求),超过
 *   `markdown.confirmThreshold`(默认 300)时弹「翻译/取消」确认,取消则
 *   本次不开预览、不发任何请求;阈值 0 关闭确认。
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
  // 每个译文 URI 的翻译进度:段索引 → 块状态(pending/translated/failed)
  const translations = new Map<string, Map<number, BlockState>>();
  // 已发起后台翻译的译文 URI(同一预览只发一轮,编辑跟随重翻是 #7)
  const started = new Set<string>();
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
      const done = translations.get(key) ?? new Map<number, BlockState>();
      translations.set(key, done);
      // 首开即把全部送翻块标为 pending:快照秒出全文(原文+行尾 loading 标记),
      // 无白屏等待;不送翻的块(结构保护、全空白)不标,用户能区分「还没翻到」与「不翻」
      for (const job of collectJobs(segments)) {
        if (!done.has(job.index)) {
          done.set(job.index, { state: 'pending' });
        }
      }
      void startTranslation(key, uri, segments);
      // 首开(或翻译尚未推进)时快照即全文原文+loading 标记,预览立即有内容
      return buildSnapshot(segments, done);
    },
  };

  /** 后台翻译:同一译文 URI 只发起一轮;每块成功后更新进度并 fire 刷新快照。 */
  const startTranslation = async (
    key: string,
    uri: vscode.Uri,
    segments: MdSegment[],
  ): Promise<void> => {
    if (started.has(key)) {
      return;
    }
    started.add(key);
    const done = translations.get(key);
    if (done === undefined) {
      return;
    }
    await translateSegments(segments, {
      concurrency: Math.max(1, deps.getConcurrency()),
      translate: (text) =>
        gate
          .run(() => deps.translate(text))
          .then((result) => result.translated),
      onBlockResult: (index, result) => {
        // 每块终态(成功或重试后失败)即更新快照并 fire:逐块渐进刷新,
        // 单块刷新只改自己的状态,其他块的显示不受扰(状态表按段索引隔离)
        if (result.kind === 'translated') {
          done.set(index, { state: 'translated', translated: result.translated });
        } else {
          done.set(index, { state: 'failed' });
        }
        change.fire(uri);
      },
    });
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
    change,
    openPreviewCmd,
  );
}
