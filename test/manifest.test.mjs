import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';

/**
 * package.json 公开贡献点回归锁定(用户可观察):
 * 命令声明与标题、editor/title 菜单可见性门控(仅 Markdown 文件显示入口)、
 * 新配置项声明与默认值。
 */

const manifest = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, '../package.json'), 'utf8'),
);

test('命令「打开 Markdown 翻译预览」已声明且归类 Translate Link', () => {
  const cmd = manifest.contributes.commands.find(
    (c) => c.command === 'translateLink.openMarkdownPreview',
  );
  assert.ok(cmd !== undefined, 'contributes.commands 应包含 translateLink.openMarkdownPreview');
  assert.equal(cmd.title, '打开 Markdown 翻译预览');
  assert.equal(cmd.category, 'Translate Link');
});

test('编辑器标题栏入口仅 Markdown 文件可见(resourceLangId 门控)', () => {
  const entry = manifest.contributes.menus['editor/title']?.find(
    (m) => m.command === 'translateLink.openMarkdownPreview',
  );
  assert.ok(entry !== undefined, 'editor/title 菜单应包含预览命令');
  assert.equal(entry.when, 'resourceLangId == markdown');
});

test('配置 translateLink.markdown.concurrency 已声明,默认 4,带中文说明', () => {
  const prop = manifest.contributes.configuration.properties['translateLink.markdown.concurrency'];
  assert.ok(prop !== undefined, 'configuration 应包含 translateLink.markdown.concurrency');
  assert.equal(prop.type, 'number');
  assert.equal(prop.default, 4);
  assert.match(prop.description, /并发/);
});

test('配置 translateLink.markdown.confirmThreshold 已声明,默认 300,说明 0 = 关闭确认', () => {
  const prop =
    manifest.contributes.configuration.properties['translateLink.markdown.confirmThreshold'];
  assert.ok(prop !== undefined, 'configuration 应包含 translateLink.markdown.confirmThreshold');
  assert.equal(prop.type, 'number');
  assert.equal(prop.default, 300);
  assert.match(prop.description, /确认/);
  assert.match(prop.description, /0/);
});

// 发布链路回归锁定：以下三项任一缺失都会让 Marketplace 发布失败或产出装不上的包。
// 完整 ID 见 menglongdeqiangse.translate-link（Marketplace 上的真实 publisher）。

test('publisher 为 Marketplace 已注册的 menglongdeqiangse', () => {
  assert.equal(manifest.publisher, 'menglongdeqiangse');
});

test('repository 已声明：缺它 vsce 会警告且 README 相对链接失效', () => {
  assert.ok(manifest.repository?.url, 'package.json 应有 repository.url');
  assert.match(manifest.repository.url, /github\.com\/menglongdeqiangse\/translate-link/);
});

test('vscode:prepublish 存在：否则全新 checkout 打出的 vsix 不含 out/', () => {
  // out/ 在 .gitignore 里，CI 上靠 prepublish 现编；缺了它发布出来的是空包。
  assert.ok(manifest.scripts?.['vscode:prepublish'], '应有 vscode:prepublish 脚本');
  assert.match(manifest.scripts['vscode:prepublish'], /compile/);
});
