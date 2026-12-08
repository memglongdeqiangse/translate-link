import * as assert from 'node:assert/strict';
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
  const ext = vscode.extensions.getExtension('memglongdeqiangse.translate-link');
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
    const tmpDir = path.join(os.tmpdir(), `translate-link-t2-${Date.now()}`);
    const mdUri = vscode.Uri.file(path.join(tmpDir, 'sample.md'));
    await vscode.workspace.fs.createDirectory(vscode.Uri.file(tmpDir));
    await vscode.workspace.fs.writeFile(
      mdUri,
      Buffer.from(
        '---\ntitle: Sample\n---\n\n# Hello\n\nSome intro text.\n\n```js\nconst a = 1;\n```\n',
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
    // 预览打开瞬间即显示全文：可翻译块行尾带 loading 转圈标记，样式随快照注入
    assert.ok(
      previewText.includes('# Hello<span class="tl-loading"></span>'),
      `首开快照的可翻译块行尾应有 loading 标记：\n${previewText}`,
    );
    assert.ok(
      previewText.includes('Some intro text.<span class="tl-loading"></span>'),
      `段落块行尾应有 loading 标记：\n${previewText}`,
    );
    assert.ok(previewText.includes('<style>'), '标记样式应随快照注入');
    // 结构保护元素（代码块）不加标记：用户能区分「还没翻到」与「不翻」
    assert.ok(!previewText.includes('const a = 1;<span'), '代码块行尾不应有标记');

    // 等待后台翻译完成（失败 → 重试 1 次 → 仍失败）并刷新快照：轮询 + 超时兜底
    const deadline = Date.now() + 15_000;
    let finalText = previewText;
    while (
      !finalText.includes('Some intro text.<span class="tl-warning">') &&
      Date.now() < deadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      finalText = previewDoc.getText();
    }
    // 重试仍失败的块：原文保留 + 行尾 ⚠️ 警告标记
    assert.ok(
      finalText.includes('Some intro text.<span class="tl-warning">⚠️</span>'),
      `重试后仍失败的块应显示原文+警告标记：\n${finalText}`,
    );
    assert.ok(finalText.includes('# Hello'), '失败块原文应保留');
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
      // 行 6 = 'Some intro text.'，在其前插入新段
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
}
