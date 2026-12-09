import * as assert from 'node:assert/strict';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { buildPreviewUri, MARKDOWN_PREVIEW_SCHEME } from '../../markdownPreview.js';

/**
 * 在真实扩展宿主内验证用户可观察行为：扩展激活、命令注册、配置默认值。
 * 由 @vscode/test-electron 加载，导出 run()。
 */
export async function run(): Promise<void> {
  // ==== 回归测试：用户真实场景「选中后悬停」应出现翻译卡片 ====
  // 模拟刚安装扩展、从未执行过任何命令的用户：不显式 activate()，
  // 直接选中文本并悬停在选区内。若扩展未激活，hover provider 未注册，
  // 悬停无任何卡片 —— 即用户症状「选择后鼠标悬停了，但没有翻译」。
  // fixture workspace 的 settings.json 已把 baseUrl 指向 127.0.0.1:1，
  // provider 已注册时应快速返回「翻译失败」错误卡片（hovers 非空）。
  {
    const doc = await vscode.workspace.openTextDocument({
      content: 'hello world',
      language: 'plaintext',
    });
    const editor = await vscode.window.showTextDocument(doc);
    editor.selection = new vscode.Selection(0, 0, 0, 5); // 选中 "hello"
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
      'vscode.executeHoverProvider',
      doc.uri,
      new vscode.Position(0, 2), // 悬停在选区内
    );
    assert.ok(hovers.length > 0, '选中后悬停应有翻译卡片（实际为空：扩展未激活或 hover 未注册）');
    assert.ok(hovers[0].contents.length > 0, 'hover 卡片应有内容');
  }

  // 扩展不会自动激活：本扩展没有显式 activationEvents，靠 VSCode 1.74+ 的
  // 命令隐式激活，而测试环境里无人打开命令面板。必须先显式 activate()，
  // 否则命令尚未 registerCommand，断言必失败。
  const ext = vscode.extensions.getExtension('menglongdeqiangse.translate-link');
  assert.ok(ext !== undefined, '扩展未被宿主加载');
  await ext.activate();

  // ==== 对照实验：激活后同样的悬停应出现卡片（区分「未激活」与「hover 代码坏了」）====
  // baseUrl 指向 127.0.0.1:1（连接立即拒绝），预期返回「翻译失败」错误卡片
  {
    const doc = await vscode.workspace.openTextDocument({
      content: 'hello world',
      language: 'plaintext',
    });
    const editor = await vscode.window.showTextDocument(doc);
    editor.selection = new vscode.Selection(0, 0, 0, 5); // 选中 "hello"
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
      'vscode.executeHoverProvider',
      doc.uri,
      new vscode.Position(0, 2),
    );
    assert.ok(hovers.length > 0, '激活后选中悬停应有卡片');
    const md = hovers[0].contents[0] as vscode.MarkdownString;
    assert.match(md.value, /翻译失败|无法连接/, `卡片内容应为连接错误：${md.value}`);
  }

  const commands = await vscode.commands.getCommands(true);
  for (const id of [
    'translateLink.translateSelection',
    'translateLink.selectTargetLanguage',
    'translateLink.setApiKey',
    // hover 卡片上的内部命令（command URI 按钮调用）
    'translateLink._copyText',
    'translateLink._replaceRange',
  ]) {
    assert.ok(commands.includes(id), `命令未注册：${id}`);
  }

  // 配置默认值（用户可观察：设置界面与状态栏初始显示）。
  // 用 inspect().defaultValue 断言默认值本身，不受 fixture workspace 的覆盖值干扰
  const cfg = vscode.workspace.getConfiguration('translateLink');
  const def = <T>(key: string): T | undefined => cfg.inspect<T>(key)?.defaultValue;
  assert.equal(def('targetLanguage'), 'en');
  assert.equal(def('sourceLanguage'), 'auto');
  assert.equal(def('llm.baseUrl'), 'https://api.openai.com/v1');
  assert.equal(def('llm.model'), 'gpt-4o-mini');
  assert.equal(def('llm.apiKey'), '');
  assert.equal(def('hover.enabled'), true);
  assert.equal(def('hover.selectionOnly'), true);

  // 悬停选区门控（默认开）：无选区时悬停不触发翻译、不发任何 LLM 请求
  const doc = await vscode.workspace.openTextDocument({
    content: 'hello world',
    language: 'plaintext',
  });
  const editor = await vscode.window.showTextDocument(doc);
  // 光标（空选区）放在词上，模拟鼠标扫过：门控应挡住，返回空 hover
  editor.selection = new vscode.Selection(0, 1, 0, 1);
  const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
    'vscode.executeHoverProvider',
    doc.uri,
    new vscode.Position(0, 1),
  );
  assert.deepStrictEqual(hovers, []);

  // ==== Markdown 翻译预览 T1：命令注册、配置默认值、虚拟译文文档可打开 ====
  {
    assert.ok(
      commands.includes('translateLink.openMarkdownPreview'),
      '命令未注册：translateLink.openMarkdownPreview',
    );
    assert.equal(
      cfg.inspect<number>('markdown.concurrency')?.defaultValue,
      4,
      'markdown.concurrency 默认值应为 4',
    );
    // 成本确认阈值(T7):默认 300;0 = 关闭确认由 manifest description 与纯函数单测保证
    assert.equal(
      cfg.inspect<number>('markdown.confirmThreshold')?.defaultValue,
      300,
      'markdown.confirmThreshold 默认值应为 300',
    );

    // 临时 Markdown 源文件：结构保护元素(代码块/front matter)+ 可翻译文本
    // + 行内元素（行内代码/链接，验证 T2 行内结构保护在预览快照中完好）
    const tmpDir = path.join(os.tmpdir(), `translate-link-t2-${Date.now()}`);
    const mdUri = vscode.Uri.file(path.join(tmpDir, 'sample.md'));
    await vscode.workspace.fs.createDirectory(vscode.Uri.file(tmpDir));
    await vscode.workspace.fs.writeFile(
      mdUri,
      Buffer.from(
        [
          '---',
          'title: Sample',
          '---',
          '',
          '# Hello',
          '',
          'Use the `foo --bar` command, see [the docs](https://example.com/docs) for details.',
          '',
          '```js',
          'const a = 1;',
          '```',
          '',
        ].join('\n'),
        'utf8',
      ),
    );

    // 译文 URI 的虚拟文档可打开且非空（path 与源一致，源 URI 在 query）
    const previewUri = buildPreviewUri(mdUri);
    assert.equal(previewUri.scheme, MARKDOWN_PREVIEW_SCHEME);
    const previewDoc = await vscode.workspace.openTextDocument(previewUri);
    const previewText = previewDoc.getText();
    assert.ok(previewText.length > 0, '虚拟译文文档应非空');
    // 首开快照为全文原文（预览秒开不白屏）；fixture baseUrl 指向 127.0.0.1:1，
    // 翻译确定性失败（连接拒绝），失败块保留原文。
    // 首开断言的时序确定性：fetch 的连接拒绝至少要一个 IO 宏任务，
    // openTextDocument 的 resolve 走微任务链先于此，故首开内容稳定可断言。
    assert.ok(previewText.includes('title: Sample'), 'front matter 应原样保留');
    assert.ok(previewText.includes('const a = 1;'), '围栏代码块应原样保留');
    assert.ok(previewText.includes('# Hello'), '未翻译块保留原文占位');
    // 行内元素完好：行内代码与链接 URL 原样出现在预览快照中
    assert.ok(previewText.includes('`foo --bar`'), '行内代码应原样保留');
    assert.ok(
      previewText.includes('https://example.com/docs'),
      '链接 URL 应原样保留（半角）',
    );
    // 预览打开瞬间即显示全文：可翻译块行尾带 loading 转圈标记，样式随快照注入
    assert.ok(
      previewText.includes('# Hello<span class="tl-loading"></span>'),
      `首开快照的可翻译块行尾应有 loading 标记：\n${previewText}`,
    );
    assert.ok(
      previewText.includes('for details.<span class="tl-loading"></span>'),
      `含行内保护片段的段落块行尾也应有 loading 标记：\n${previewText}`,
    );
    assert.ok(previewText.includes('<style>'), '标记样式应随快照注入');
    // 结构保护元素（代码块）与行内保护片段不加标记：用户能区分「还没翻到」与「不翻」
    assert.ok(!previewText.includes('const a = 1;<span'), '代码块行尾不应有标记');
    assert.ok(
      !previewText.includes('--bar`<span') && !previewText.includes('docs)<span'),
      '行内保护片段尾不应有标记（标记只在行尾）',
    );

    // 等待后台翻译完成（失败 → 重试 1 次 → 仍失败）并刷新快照：轮询 + 超时兜底
    const deadline = Date.now() + 15_000;
    let finalText = previewText;
    while (
      !finalText.includes('for details.<span class="tl-warning">') &&
      Date.now() < deadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      finalText = previewDoc.getText();
    }
    // 重试仍失败的块：原文保留 + 行尾 ⚠️ 警告标记；行内保护元素不受扰
    assert.ok(
      finalText.includes('for details.<span class="tl-warning">⚠️</span>'),
      `重试后仍失败的块应显示原文+警告标记：\n${finalText}`,
    );
    assert.ok(finalText.includes('# Hello'), '失败块原文应保留');
    assert.ok(finalText.includes('`foo --bar`'), '失败块行内代码应不受扰');
    assert.ok(finalText.includes('https://example.com/docs'), '失败块链接 URL 应不受扰');
    // 成功块（此处无：全部失败）与结构保护段不受扰
    assert.ok(finalText.includes('const a = 1;'), '代码块应不受扰');
    assert.ok(!finalText.includes('const a = 1;<span'), '代码块行尾最终也不应有标记');

    // 端到端：执行命令应打开锁定预览（markdown.showLockedPreviewToSide）且不抛错
    await vscode.commands.executeCommand('translateLink.openMarkdownPreview', mdUri);

    // ==== Markdown 翻译预览 T4：编辑跟随与语言联动 ====
    // 前置：虚拟文档已打开，全部可翻译块已到失败终态（原文+行尾 ⚠️；
    // fixture baseUrl 指向 127.0.0.1:1，翻译确定性失败）。
    // 编辑跟随只监听「已打开的源文档」的变更事件（onDidChangeTextDocument），
    // 所以先把源文档显示到编辑器再 applyEdit
    const sourceDoc = await vscode.workspace.openTextDocument(mdUri);
    await vscode.window.showTextDocument(sourceDoc);

    // 防抖合并：同一 500ms 防抖窗口内的三次连续编辑，最终只按最新文档重翻一轮
    // （强断言「只触发一次」在单测；集成断言三次编辑的内容都被最新一轮覆盖、不丢）
    for (const text of ['Added three.\n\n', 'Added two.\n\n', 'Added one.\n\n']) {
      const edit = new vscode.WorkspaceEdit();
      // 行 6 = 首个可翻译段落（'Use the `foo --bar` command...'），在其前插入新段
      edit.insert(mdUri, new vscode.Position(6, 0), text);
      await vscode.workspace.applyEdit(edit);
    }

    // 编辑后约 500ms 防抖重翻：新段落（确定性翻译失败）以原文+行尾警告标记出现。
    // 轮询期间同时监视未变的失败块（# Hello）是否闪回 loading（不应发生：
    // 未变块直接回填旧状态，零请求、无 loading 闪烁；单测有强断言，此处为
    // 采样加强信号——只有实现真的重翻了未变失败块才会出现 loading）
    let sawUnchangedFlicker = false;
    const editDeadline = Date.now() + 15_000;
    let afterEditText = previewDoc.getText();
    while (!afterEditText.includes('Added one.<span class="tl-warning">') && Date.now() < editDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      afterEditText = previewDoc.getText();
      if (afterEditText.includes('# Hello<span class="tl-loading"')) {
        sawUnchangedFlicker = true;
      }
    }
    assert.ok(
      afterEditText.includes('Added one.<span class="tl-warning">⚠️</span>'),
      `编辑后 500ms 防抖重翻：新段落应出现（原文+警告标记）：\n${afterEditText}`,
    );
    assert.ok(afterEditText.includes('Added two.'), '防抖合并：第二次编辑内容应在重翻结果中');
    assert.ok(afterEditText.includes('Added three.'), '防抖合并：第三次编辑内容应在重翻结果中');
    assert.ok(
      !sawUnchangedFlicker,
      '未变的失败块在编辑重翻过程中不应回到 loading（增量复用，无闪烁）',
    );
    // 未变块保持失败终态（未被重翻），结构保护段不受扰
    assert.ok(
      afterEditText.includes('# Hello<span class="tl-warning">⚠️</span>'),
      '未变的失败块应保持原文+警告标记',
    );
    assert.ok(afterEditText.includes('const a = 1;'), '代码块应不受编辑重翻影响');

    // 语言联动：切换目标语言 → 已打开的预览整体作废重翻。
    // 观察信号：译文虚拟文档收到变更事件（fire 证明重翻已启动；失败环境下
    // 终态内容与切换前一致，只能靠事件断言「重翻被触发」）
    let previewChanges = 0;
    const previewWatcher = vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.uri.toString() === previewUri.toString()) {
        previewChanges += 1;
      }
    });
    try {
      await vscode.workspace
        .getConfiguration('translateLink')
        .update('targetLanguage', 'zh-CN', vscode.ConfigurationTarget.Global);
      const langDeadline = Date.now() + 10_000;
      while (previewChanges === 0 && Date.now() < langDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.ok(previewChanges > 0, '切换目标语言后，已打开的预览应收到刷新（整体重翻）');

      // 等语言重翻到达失败终态（原文+警告）后内容结构完好
      const stableDeadline = Date.now() + 15_000;
      let stableText = previewDoc.getText();
      while (!stableText.includes('# Hello<span class="tl-warning">') && Date.now() < stableDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        stableText = previewDoc.getText();
      }
      assert.ok(
        stableText.includes('# Hello<span class="tl-warning">⚠️</span>'),
        `语言重翻后内容应恢复「原文+警告」终态：\n${stableText}`,
      );
      assert.ok(stableText.includes('Added one.'), '语言重翻不丢编辑后的内容');

      // 切回原目标语言：再次触发重翻（未变块命中缓存的行为由单测覆盖）
      const changesBeforeSwitchBack = previewChanges;
      await vscode.workspace
        .getConfiguration('translateLink')
        .update('targetLanguage', 'en', vscode.ConfigurationTarget.Global);
      const backDeadline = Date.now() + 10_000;
      while (previewChanges === changesBeforeSwitchBack && Date.now() < backDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.ok(
        previewChanges > changesBeforeSwitchBack,
        '切回原目标语言也应触发预览重翻（未变块命中缓存，不发请求）',
      );
    } finally {
      previewWatcher.dispose();
    }
  }

  // ==== Markdown 翻译预览 T5：相对资源映射（只读 FileSystemProvider + 锁定预览不被劫持）====
  {
    // fixture：带相对路径图片的 md、本地图片字节、另一个 md（预览劫持对照用）
    const tmpDir = path.join(os.tmpdir(), `translate-link-t5-${Date.now()}`);
    const imgBytes = Buffer.from('89504e470d0a1a0a0000000d4948445200', 'hex'); // PNG 魔数，非文本资源
    const mdUri = vscode.Uri.file(path.join(tmpDir, 'doc.md'));
    const imgUri = vscode.Uri.file(path.join(tmpDir, 'pic.png'));
    const otherMdUri = vscode.Uri.file(path.join(tmpDir, 'other.md'));
    await vscode.workspace.fs.createDirectory(vscode.Uri.file(tmpDir));
    await vscode.workspace.fs.writeFile(imgUri, imgBytes);
    await vscode.workspace.fs.writeFile(
      mdUri,
      Buffer.from('# Title\n\n![pic](pic.png)\n', 'utf8'),
    );
    await vscode.workspace.fs.writeFile(otherMdUri, Buffer.from('# Other\n', 'utf8'));

    const previewUri = buildPreviewUri(mdUri);
    // 预览里解析出的相对路径图片 URI：同一 scheme、无 query、path 为资源绝对路径
    const resourceUri = vscode.Uri.from({
      scheme: MARKDOWN_PREVIEW_SCHEME,
      path: path.join(tmpDir, 'pic.png'),
    });

    // 资源 URI 读取映射到对应本地文件（预览不裂图的机制前提，AC：相对路径图片）
    // 比较 Buffer 内容：assert.deepEqual 严格区分 Buffer 与 Uint8Array 原型
    const mapped = Buffer.from(await vscode.workspace.fs.readFile(resourceUri));
    assert.ok(mapped.equals(imgBytes), '译文 scheme 下的资源 URI 读取应映射到对应本地文件');

    // 译文文档本身（带 query）：fs.readFile 委托内容提供方，与虚拟文档文本一致
    const doc = await vscode.workspace.openTextDocument(previewUri);
    const viaFs = Buffer.from(await vscode.workspace.fs.readFile(previewUri)).toString('utf8');
    assert.equal(viaFs, doc.getText(), 'readFile(译文 URI) 应返回译文快照（委托内容提供方）');

    // stat：译文 URI 为普通文件且 size 为快照字节数；资源 URI 的 stat 映射本地文件
    const previewStat = await vscode.workspace.fs.stat(previewUri);
    assert.equal(previewStat.type, vscode.FileType.File, '译文 URI 的 stat 应为 File');
    assert.equal(previewStat.size, Buffer.byteLength(doc.getText(), 'utf8'), '译文 URI size 应匹配快照');
    const imgStat = await vscode.workspace.fs.stat(resourceUri);
    assert.equal(imgStat.size, imgBytes.length, '资源 URI 的 stat 应映射本地文件');

    // 写操作被拒绝（只读）：对译文 URI 与资源 URI 均不可写/删/建目录/改名
    const isNoPermissions = (err: unknown): boolean => {
      const e = err as { name?: string; message?: string };
      return /NoPermissions/i.test(`${e.name ?? ''} ${e.message ?? ''}`);
    };
    // vscode API 返回 Thenable，包 Promise 供 assert.rejects 消费
    const rejectsNoPermissions = (op: () => Thenable<unknown>, msg: string): Promise<void> =>
      assert.rejects(() => Promise.resolve(op()), isNoPermissions, msg);
    await rejectsNoPermissions(
      () => vscode.workspace.fs.writeFile(resourceUri, new Uint8Array([0])),
      '写资源 URI 应被拒绝（NoPermissions）',
    );
    await rejectsNoPermissions(
      () => vscode.workspace.fs.writeFile(previewUri, new Uint8Array([0])),
      '写译文 URI 应被拒绝（NoPermissions）',
    );
    await rejectsNoPermissions(
      () => vscode.workspace.fs.delete(resourceUri),
      '删除资源应被拒绝（NoPermissions）',
    );
    await rejectsNoPermissions(
      () =>
        vscode.workspace.fs.createDirectory(
          vscode.Uri.from({ scheme: MARKDOWN_PREVIEW_SCHEME, path: path.join(tmpDir, 'newdir') }),
        ),
      '创建目录应被拒绝（NoPermissions）',
    );
    await rejectsNoPermissions(
      () =>
        vscode.workspace.fs.rename(
          resourceUri,
          vscode.Uri.from({ scheme: MARKDOWN_PREVIEW_SCHEME, path: path.join(tmpDir, 'renamed.png') }),
        ),
      '重命名应被拒绝（NoPermissions）',
    );

    // readFile(译文 URI) 后约 300ms 延迟 fire 一次变更：预览 tab 从隐藏恢复可见时 webview 重读的兜底刷新。
    // VSCode 对内容未变的文档不发 change 事件，故先用编辑器改源文档（文档池即时更新，
    // fs.writeFile 走 file watcher 有延迟）使快照真实变化，再观察虚拟文档的变更事件
    {
      await vscode.workspace.openTextDocument(previewUri); // 装载虚拟文档（快照 = 修改前内容）
      const sourceDoc = await vscode.workspace.openTextDocument(mdUri);
      await vscode.window.showTextDocument(sourceDoc);
      const edit = new vscode.WorkspaceEdit();
      edit.insert(mdUri, new vscode.Position(sourceDoc.lineCount, 0), '\nNew tail.\n');
      await vscode.workspace.applyEdit(edit);
      let refired = false;
      const sub = vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.document.uri.toString() === previewUri.toString()) {
          refired = true;
        }
      });
      await vscode.workspace.fs.readFile(previewUri);
      await new Promise((resolve) => setTimeout(resolve, 700));
      sub.dispose();
      assert.ok(refired, 'readFile(译文 URI) 后应延迟 fire 一次变更事件（约 300ms）');
    }

    // 锁定预览打开（源编辑器可见），切换到另一个 markdown 编辑器后预览不被劫持
    {
      const sourceDoc = await vscode.workspace.openTextDocument(mdUri);
      await vscode.window.showTextDocument(sourceDoc);
      await vscode.commands.executeCommand('translateLink.openMarkdownPreview', mdUri);
      await new Promise((resolve) => setTimeout(resolve, 800)); // 等预览 webview tab 建立

      // 同步滚动的绑定前提：译文 URI 的 path 与源文件绝对路径一致（内置预览按 fsPath 匹配联动）
      assert.equal(previewUri.path, mdUri.path, '译文 URI path 应与源文件一致');

      // tab.input 是 RPC 传来的纯数据对象（TabInputWebview 形态），viewType 形如
      // 'mainThreadWebview-markdown.preview'，不能按 instanceof / 全等匹配
      const previewTabs = (): vscode.Tab[] =>
        vscode.window.tabGroups.all
          .flatMap((g) => g.tabs)
          .filter(
            (t) => (t.input as { viewType?: string } | undefined)?.viewType?.endsWith('markdown.preview'),
          );
      const tabs = previewTabs();
      assert.ok(tabs.length > 0, '执行命令后应存在 markdown 预览 tab（锁定模式打开）');
      assert.ok(
        tabs.some((t) => t.label.includes('doc.md')),
        `预览 tab 应绑定 doc.md：实际 label=[${tabs.map((t) => t.label).join(', ')}]`,
      );

      // 锁定模式验证：切换到另一个 markdown 编辑器，预览 tab 不消失且仍绑定 doc.md（非锁定预览会被劫持换内容）
      const otherDoc = await vscode.workspace.openTextDocument(otherMdUri);
      await vscode.window.showTextDocument(otherDoc);
      await new Promise((resolve) => setTimeout(resolve, 500));
      const tabsAfter = previewTabs();
      assert.ok(tabsAfter.length > 0, '切换编辑器后预览 tab 不应消失');
      assert.ok(
        tabsAfter.some((t) => t.label.includes('doc.md')),
        `锁定预览不随编辑器切换被劫持：实际 label=[${tabsAfter.map((t) => t.label).join(', ')}]`,
      );
    }
  }

  // ==== Markdown 翻译预览 T6：预览生命周期 ====
  // 命令幂等聚焦+补翻失败块、关预览标签停后台任务、状态丢失后被动重翻、多文档隔离。
  // 观测设施：自建「慢而必败」LLM server（接受连接、300ms 后掐断、永不响应）——
  // 连接计数即 LLM 请求发起数的精确观测点（输出通道没有读取 API，连接事件与
  // 「[发起]」日志同源）；300ms 延迟制造「在途」窗口，供停任务断言。
  {
    let connections = 0;
    let active = 0;
    let peak = 0;
    const resetPeak = (): void => {
      peak = 0;
    };
    const server = net.createServer((socket) => {
      connections += 1;
      active += 1;
      peak = Math.max(peak, active);
      socket.on('close', () => {
        active -= 1;
      });
      setTimeout(() => socket.destroy(), 300);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const slowBaseUrl = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}/v1`;

    const cfg2 = vscode.workspace.getConfiguration('translateLink');
    // 记录 workspace 级显式配置，finally 恢复（避免弄脏 fixture 的 settings.json）
    const inspectWorkspace = <T>(key: string): T | undefined =>
      cfg2.inspect<T>(key)?.workspaceValue;
    const originalBaseUrl = inspectWorkspace<string>('llm.baseUrl');

    await cfg2.update('llm.baseUrl', slowBaseUrl, vscode.ConfigurationTarget.Workspace);
    await cfg2.update('markdown.concurrency', 1, vscode.ConfigurationTarget.Workspace);

    // 轮询等待直到 probe 返回非 undefined（超时抛错，附诊断上下文）
    const waitFor = async <T>(
      what: string,
      probe: () => T | undefined,
      timeoutMs = 15_000,
    ): Promise<T> => {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const value = probe();
        if (value !== undefined) {
          return value;
        }
        if (Date.now() > deadline) {
          throw new Error(`等待超时：${what}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    };

    // 枚举当前打开的 Markdown 预览标签（内置预览是 webview tab，viewType
    // 在 tabs API 中呈现为 "mainThreadWebview-markdown.preview"）
    const previewTabs = (): vscode.Tab[] =>
      vscode.window.tabGroups.all
        .flatMap((g) => g.tabs)
        .filter((t) => {
          const input = t.input as { viewType?: string } | undefined;
          return input?.viewType !== undefined && input.viewType.includes('markdown.preview');
        });

    const closeAllPreviewTabs = async (): Promise<void> => {
      const tabs = previewTabs();
      if (tabs.length > 0) {
        await vscode.window.tabGroups.close(tabs);
      }
      await waitFor(
        '预览标签全部关闭',
        () => (previewTabs().length === 0 ? true : undefined),
        10_000,
      );
    };

    // 命令超时保护：若错误地弹了成本确认（测试环境无人点按钮），命令会悬挂
    const withTimeout = (what: string, ms: number, run: () => Thenable<unknown>): Promise<void> => {
      return Promise.race([
        Promise.resolve(run()).then(() => undefined),
        new Promise<void>((_, reject) =>
          setTimeout(() => reject(new Error(`超时：${what}`)), ms),
        ),
      ]);
    };

    const tmpDir = path.join(os.tmpdir(), `translate-link-t6-${Date.now()}`);
    const writeMd = async (name: string, content: string): Promise<vscode.Uri> => {
      const uri = vscode.Uri.file(path.join(tmpDir, name));
      await vscode.workspace.fs.createDirectory(vscode.Uri.file(tmpDir));
      await vscode.workspace.fs.writeFile(uri, Buffer.from(content, 'utf8'));
      return uri;
    };

    try {
      // T1 段落留下的预览标签先关掉，保证本段落标签计数干净
      await closeAllPreviewTabs();

      // -- 1. 命令幂等：同一文档重复执行 → 聚焦已有预览，不开第二个；聚焦时补翻失败块 --
      const docA = await writeMd(
        'alpha.md',
        '# Alpha title\n\nalpha one\n\nalpha two\n\nalpha three\n',
      );
      await withTimeout('首开命令', 10_000, () =>
        vscode.commands.executeCommand('translateLink.openMarkdownPreview', docA).then(() => undefined),
      );
      const previewA = await vscode.workspace.openTextDocument(buildPreviewUri(docA));
      await waitFor('预览标签出现', () => (previewTabs().length === 1 ? true : undefined));
      // 第一轮：4 块全部失败（慢 server 必败，每块 300ms×2 次请求，串行 ≈ 2.4s）
      await waitFor(
        '第一轮失败标记出现',
        () => (previewA.getText().includes('alpha one<span class="tl-warning">') ? true : undefined),
        20_000,
      );

      // 第二次执行命令：把成本确认阈值压到块数以下——若聚焦路径错误地重新弹
      // 确认，命令会悬挂等待用户点击（测试环境无人点）；命令能按时返回本身就
      // 是「预览已开不重新弹成本确认」的断言
      await cfg2.update('markdown.confirmThreshold', 2, vscode.ConfigurationTarget.Workspace);
      await withTimeout('第二次命令应聚焦完成而不弹成本确认', 10_000, () =>
        vscode.commands
          .executeCommand('translateLink.openMarkdownPreview', docA)
          .then(() => undefined),
      );
      assert.equal(previewTabs().length, 1, '重复执行命令不应开出第二个预览标签');
      // 聚焦时补翻失败块：failed 重置回 pending（行尾 loading 标记重现）
      await waitFor(
        '补翻重置 loading 标记',
        () => (previewA.getText().includes('alpha one<span class="tl-loading">') ? true : undefined),
      );
      // 补翻终态：慢 server 仍必败，再次出现失败警告标记
      await waitFor(
        '补翻后再次失败标记',
        () => (previewA.getText().includes('alpha one<span class="tl-warning">') ? true : undefined),
        20_000,
      );
      // 低阈值只为验证聚焦路径不弹确认，用完恢复（后续段落的首开不弹确认）
      await cfg2.update('markdown.confirmThreshold', undefined, vscode.ConfigurationTarget.Workspace);

      // -- 2. 关预览标签 → 后台翻译任务停止：不再发起新的 LLM 请求 --
      await closeAllPreviewTabs();

      const docB = await writeMd(
        'beta.md',
        'beta one\n\nbeta two\n\nbeta three\n\nbeta four\n',
      );
      await withTimeout('beta 预览首开命令', 10_000, () =>
        vscode.commands.executeCommand('translateLink.openMarkdownPreview', docB).then(() => undefined),
      );
      await waitFor('beta 预览标签出现', () => (previewTabs().length === 1 ? true : undefined));
      // 任务正在后台跑（块 1 在途、其余在闸门排队）：此刻关闭预览标签。
      // 停任务由 onDidChangeTabs 的 closed 事件驱动（异步广播）：测试监听同一
      // 事件，等它到达（扩展的 watcher 同事件源，收到即已同步停止）再取基线
      const betaTabLabel = previewTabs()[0]?.label;
      const betaClosed = new Set<string>();
      const betaClosedSub = vscode.window.tabGroups.onDidChangeTabs((e) => {
        for (const tab of e.closed) {
          const input = tab.input as { viewType?: string } | undefined;
          if (input?.viewType !== undefined && input.viewType.includes('markdown.preview')) {
            betaClosed.add(tab.label);
          }
        }
      });
      try {
        await closeAllPreviewTabs();
        await waitFor('beta 预览关闭事件广播', () =>
          betaTabLabel !== undefined && betaClosed.has(betaTabLabel) ? true : undefined,
        );
      } finally {
        betaClosedSub.dispose();
      }
      // 等待远超单块完整失败周期（在途 300ms × 首次+重试共 2 次请求）的时长：
      // 任务若未停，排队的块会继续发起，连接计数必然增长
      const stoppedAt = connections;
      await new Promise((resolve) => setTimeout(resolve, 2500));
      assert.equal(
        connections,
        stoppedAt,
        `关闭预览标签后不应再发起新的 LLM 请求（关闭时 ${stoppedAt}，现在 ${connections}）`,
      );

      // -- 3. 状态丢失后被动重翻（模拟重启后恢复的预览标签）--
      // 重启后：扩展状态（登记与翻译进度）全部丢失，恢复的预览标签重新向
      // provider 请求内容。机制等价于对一个从未登记过的译文 URI 直接发起
      // 内容请求（provider 被动响应、无命令上下文）：重新走翻译流程——
      // 先出全文原文+loading 快照，再发起 LLM 请求渐进翻
      const docE = await writeMd('recover.md', 'recover one\n\nrecover two\n');
      const beforeRecover = connections;
      const previewE = await vscode.workspace.openTextDocument(buildPreviewUri(docE));
      const recoveredText = previewE.getText();
      assert.ok(
        recoveredText.includes('recover one<span class="tl-loading">'),
        `恢复的内容请求应重置为原文+loading 标记（重新走翻译流程）：\n${recoveredText}`,
      );
      // 状态丢失后重新请求内容即重新发起 LLM 翻译（重译出现）
      await waitFor('恢复后重新发起翻译', () => (connections > beforeRecover ? true : undefined));

      // -- 4. 多文档：各开预览互不干扰，翻译并发共享全局上限 --
      await closeAllPreviewTabs();
      await cfg2.update('markdown.concurrency', 2, vscode.ConfigurationTarget.Workspace);
      resetPeak();
      const docC = await writeMd('gamma.md', 'gamma one\n\ngamma two\n\ngamma three\n');
      const docD = await writeMd('delta.md', 'delta one\n\ndelta two\n\ndelta three\n');
      await withTimeout('gamma 预览命令', 10_000, () =>
        vscode.commands.executeCommand('translateLink.openMarkdownPreview', docC).then(() => undefined),
      );
      await withTimeout('delta 预览命令', 10_000, () =>
        vscode.commands.executeCommand('translateLink.openMarkdownPreview', docD).then(() => undefined),
      );
      await waitFor('两个文档各开一个预览标签', () => (previewTabs().length === 2 ? true : undefined));
      const previewC = await vscode.workspace.openTextDocument(buildPreviewUri(docC));
      const previewD = await vscode.workspace.openTextDocument(buildPreviewUri(docD));
      // 互不干扰：两文档的翻译各自推进到终态（一文档不阻塞/不清除另一文档）
      await waitFor(
        'gamma 失败标记',
        () => (previewC.getText().includes('gamma one<span class="tl-warning">') ? true : undefined),
        20_000,
      );
      await waitFor(
        'delta 失败标记',
        () => (previewD.getText().includes('delta one<span class="tl-warning">') ? true : undefined),
        20_000,
      );
      // 快照按文档隔离：各含各的原文，不串文档
      assert.ok(previewC.getText().includes('gamma two'), 'gamma 快照应含 gamma 原文');
      assert.ok(!previewC.getText().includes('delta'), 'gamma 快照不应串入 delta 内容');
      assert.ok(previewD.getText().includes('delta two'), 'delta 快照应含 delta 原文');
      assert.ok(!previewD.getText().includes('gamma'), 'delta 快照不应串入 gamma 内容');
      // 全局并发上限：两文档任务并跑，server 并发峰值不超过 concurrency（2）
      assert.ok(
        peak <= 2,
        `多文档共享全局并发上限，峰值应 ≤ 2（实际 ${peak}）`,
      );

      // -- 5. 成本确认取消：块数超阈值、用户取消 → 不开预览、零 LLM 请求 --
      // 命令弹「翻译/取消」通知后挂起等待用户；notifications.clearAll 清掉这枚
      // 通知 = 用户直接关掉（代码语义等同点「取消」，挂起的 promise resolve
      // undefined）。命令应就此返回，且慢 server 连接计数不变（零翻译调用）、
      // 预览标签为零（无预览打开）
      await closeAllPreviewTabs();
      // 前一轮(-- 4)收尾:预览关闭后不再取新号,但已进全局闸门排队的请求
      // 仍会发出(server 计数随后增长)。等活跃连接清零再留 1 秒给队列残余
      // 落地,基线才干净——否则「取消零请求」会把收尾残余误判为取消路径发的
      await waitFor('前一轮在途请求清零', () => (active === 0 ? true : undefined), 10_000);
      await new Promise((resolve) => setTimeout(resolve, 1000));
      assert.equal(active, 0, '取消路径基线时刻不应有在途请求');
      await cfg2.update('markdown.confirmThreshold', 2, vscode.ConfigurationTarget.Workspace);
      const docCancel = await writeMd(
        'cancel.md',
        'cancel one\n\ncancel two\n\ncancel three\n',
      );
      const connectionsBeforeCancel = connections;
      const cancelCmd = vscode.commands
        .executeCommand('translateLink.openMarkdownPreview', docCancel)
        .then(() => undefined);
      // 等通知弹出（命令进入挂起等待用户）：解析与弹通知均为快操作，
      // 给足余量再关，确保关的是这枚确认通知
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await vscode.commands.executeCommand('notifications.clearAll');
      await withTimeout('成本确认取消（关通知）后命令应返回', 10_000, () => cancelCmd);
      // 等一个超过防抖/异步余量的窗口：误开的预览或误发的请求都会在此显现
      await new Promise((resolve) => setTimeout(resolve, 1500));
      assert.equal(
        connections,
        connectionsBeforeCancel,
        `成本确认取消后不应发起任何 LLM 请求（取消前 ${connectionsBeforeCancel}，现在 ${connections}）`,
      );
      assert.equal(previewTabs().length, 0, '成本确认取消后不应打开预览标签');
      // 低阈值只为覆盖取消路径，用完恢复
      await cfg2.update('markdown.confirmThreshold', undefined, vscode.ConfigurationTarget.Workspace);
    } finally {
      // 恢复 workspace 配置：显式值写回、未设置项删除 override（不弄脏 fixture）
      await cfg2.update('llm.baseUrl', originalBaseUrl, vscode.ConfigurationTarget.Workspace);
      await cfg2.update('markdown.concurrency', undefined, vscode.ConfigurationTarget.Workspace);
      await cfg2.update('markdown.confirmThreshold', undefined, vscode.ConfigurationTarget.Workspace);
      await closeAllPreviewTabs().catch(() => undefined);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
}
