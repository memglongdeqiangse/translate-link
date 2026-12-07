import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';

/**
 * 在真实扩展宿主内验证用户可观察行为：扩展激活、命令注册、配置默认值。
 * 由 @vscode/test-electron 加载，导出 run()。
 */
export async function run(): Promise<void> {
  // 扩展不会自动激活：本扩展没有显式 activationEvents，靠 VSCode 1.74+ 的
  // 命令隐式激活，而测试环境里无人打开命令面板。必须先显式 activate()，
  // 否则命令尚未 registerCommand，断言必失败。
  const ext = vscode.extensions.getExtension('zhanglei35.translate-link');
  assert.ok(ext !== undefined, '扩展未被宿主加载');
  await ext.activate();

  const commands = await vscode.commands.getCommands(true);
  for (const id of [
    'translateLink.translateSelection',
    'translateLink.selectTargetLanguage',
    'translateLink.setApiKey',
  ]) {
    assert.ok(commands.includes(id), `命令未注册：${id}`);
  }

  // 配置默认值（用户可观察：设置界面与状态栏初始显示）
  const cfg = vscode.workspace.getConfiguration('translateLink');
  assert.equal(cfg.get('targetLanguage'), 'en');
  assert.equal(cfg.get('sourceLanguage'), 'auto');
  assert.equal(cfg.get('llm.baseUrl'), 'https://api.openai.com/v1');
  assert.equal(cfg.get('llm.model'), 'gpt-4o-mini');
  assert.equal(cfg.get('llm.apiKey'), '');
}
