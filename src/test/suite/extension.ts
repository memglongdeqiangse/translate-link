import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';

/**
 * 在真实扩展宿主内验证用户可观察行为：扩展激活、命令注册、配置默认值。
 * 由 @vscode/test-electron 加载，导出 run()。
 */
export async function run(): Promise<void> {
  // 扩展在本测试模块加载前已被宿主激活（extensionTestsPath 机制）。
  // 激活失败时宿主会先在报错通知里给出原因，这里断言命令真的注册成功。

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
