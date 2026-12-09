# ADR-0001:Markdown 翻译预览用内置锁定预览命令而非自建 webview

## 状态

已采纳(实现于 Markdown 翻译预览 T1)

## 背景

Markdown 翻译预览需要把整篇译文以 Markdown 原生排版(代码高亮、表格、列表)渲染在侧边。
可选方案:自建 webview(引 markdown-it/highlight 渲染栈)、复用 VSCode 内置 Markdown 扩展的预览。

## 决策

注册自定义 scheme `translate-link-md` 的 `TextDocumentContentProvider` 提供译文快照,
打开方式为 `workspace.openTextDocument(译文URI)` 后执行内置 Markdown 扩展的命令
`markdown.showLockedPreviewToSide`。不自建 webview。译文 URI 的 path 与源文件绝对路径
完全一致(源 URI 放 query),以获得预览与源编辑器的同步滚动。

## 后果

- **优点**:渲染、滚动同步、主题适配全部免费;预览锁定模式不跟随编辑器切换,符合用户预期。
- **风险**:`markdown.showLockedPreviewToSide` 不是公开 API(是内置 Markdown 扩展的命令),
  存在极小概率的未来不兼容。该命令被多个流行扩展使用(参考 intellism/vscode-comment-translate),
  风险可控;若真移除,可退化为普通 `vscode.previewHtml` 类通道或自建 webview,容器层
  独立在 `markdownPreview.ts` 适配层,替换面小。
- **后续演进(均与原决策互补,无矛盾)**:
  - 资源映射(T5)在同一 scheme 上**另注册只读 `FileSystemProvider`**(与内容提供方
    各司其职):带 query 的 URI 走译文快照,无 query 的资源 URI 映射回本地磁盘——
    译文 URI 的 path 与源文件一致,相对路径资源因此落在同 scheme 下且路径可直映射,
    预览图片不裂;
  - 行内结构保护(T2)用 `marked` lexer 在送翻前拆行内片段(行内代码、图片、链接
    URL 等不送翻),初版「行内代码可能被翻坏」的 T1 已知限制已消除。
- **已知残余限制**(详见 ADR-0003):预览标签(webview tab)不携带资源 URI,关闭
  归属只能靠标签标题配对判定。
