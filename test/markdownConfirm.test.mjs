import test from 'node:test';
import assert from 'node:assert/strict';

/**
 * Markdown 翻译预览成本确认(纯函数)单测:
 * 可翻译块数超过阈值时,打开预览前先弹确认(T7)。
 * 断言「块数/阈值 → 是否询问」的边界语义与确认门「翻译/取消」的放行语义
 * (询问入口注入,不测 vscode 交互;交互接线由集成测试覆盖)。
 */
import {
  confirmProceed,
  countRequestableBlocks,
  shouldConfirmBlockCount,
} from '../out/markdown/confirm.js';
import { parseMarkdownSegments } from '../out/markdown/segments.js';

test('块数不超过阈值:直接开翻,不询问', () => {
  assert.equal(shouldConfirmBlockCount(300, 300), false);
  assert.equal(shouldConfirmBlockCount(299, 300), false);
  assert.equal(shouldConfirmBlockCount(0, 300), false);
});

test('块数超过阈值:需要确认', () => {
  assert.equal(shouldConfirmBlockCount(301, 300), true);
  assert.equal(shouldConfirmBlockCount(2, 1), true);
});

test('阈值为 0:关闭确认,任何块数都不询问', () => {
  assert.equal(shouldConfirmBlockCount(0, 0), false);
  assert.equal(shouldConfirmBlockCount(1, 0), false);
  assert.equal(shouldConfirmBlockCount(100000, 0), false);
});

test('阈值为负:同 0 处理,不询问', () => {
  assert.equal(shouldConfirmBlockCount(5, -1), false);
});

test('块数统计:可翻译块逐块计数,结构保护段(代码块/front matter/空行)不计', () => {
  const source = [
    '---',
    'title: Sample',
    '---',
    '',
    '# Hello',
    '',
    'Some intro text.',
    '',
    '```js',
    'const a = 1;',
    '```',
    '',
    'Outro text.',
  ].join('\n');
  // 可翻译块:# Hello / Some intro text. / Outro text.
  assert.equal(countRequestableBlocks(parseMarkdownSegments(source)), 3);
});

test('块数统计:相邻列表项合并为一块只计一次(送翻单位是块不是行)', () => {
  const source = '- first item\n- second item\n- third item\n\nfourth para';
  assert.equal(countRequestableBlocks(parseMarkdownSegments(source)), 2);
});

test('块数统计:内容全空白的块(空标题/空列表项)不送翻,不计入', () => {
  // 注意 `#`(无尾随空格)按 CommonMark 不是标题,解析器视作普通可翻译行
  const source = '# \n\n- \n\nreal text';
  assert.equal(countRequestableBlocks(parseMarkdownSegments(source)), 1);
});

test('块数统计:纯结构保护文档计 0(不询问)', () => {
  const source = '```js\nconst a = 1;\n```';
  assert.equal(countRequestableBlocks(parseMarkdownSegments(source)), 0);
});

// ==== 确认门(取消路径):询问 → 翻译/取消的放行语义 ====

/** 假询问入口:记录每次询问的消息与按钮,按脚本返回所点文案。 */
function makeFakeAsk(script) {
  const asks = [];
  const ask = async (message, items) => {
    asks.push({ message, items: [...items] });
    return script.returns;
  };
  return { ask, asks };
}

test('确认门(取消):点「取消」返回 false,调用方据此不开预览、不发请求', async () => {
  const fake = makeFakeAsk({ returns: '取消' });
  const proceed = await confirmProceed(301, 300, fake.ask);
  assert.equal(proceed, false, '点「取消」应不放行');
  assert.equal(fake.asks.length, 1, '超阈值应恰好询问一次');
});

test('确认门(关通知):直接关掉通知(undefined)等同取消,不放行', async () => {
  const fake = makeFakeAsk({ returns: undefined });
  const proceed = await confirmProceed(5, 2, fake.ask);
  assert.equal(proceed, false, '关闭通知应不放行');
});

test('确认门(确认):点「翻译」返回 true 放行开翻', async () => {
  const fake = makeFakeAsk({ returns: '翻译' });
  const proceed = await confirmProceed(301, 300, fake.ask);
  assert.equal(proceed, true);
});

test('确认门(不超阈值):不询问直接放行(零打断)', async () => {
  const fake = makeFakeAsk({ returns: '取消' });
  const proceed = await confirmProceed(300, 300, fake.ask);
  assert.equal(proceed, true, '块数恰好等于阈值不询问');
  assert.equal(fake.asks.length, 0, '不应弹出任何询问');
});

test('确认门(阈值关闭):阈值为 0 时任何块数都不询问直接放行', async () => {
  const fake = makeFakeAsk({ returns: '取消' });
  const proceed = await confirmProceed(100000, 0, fake.ask);
  assert.equal(proceed, true);
  assert.equal(fake.asks.length, 0, '关闭确认时不应询问');
});

test('确认门(询问文案):消息含块数与预计请求数,按钮为「翻译/取消」', async () => {
  const fake = makeFakeAsk({ returns: '翻译' });
  await confirmProceed(7, 2, fake.ask);
  const { message, items } = fake.asks[0];
  assert.match(message, /7 个可翻译块/, '消息应包含块数');
  assert.match(message, /7 次 LLM 请求/, '消息应包含预计请求数');
  assert.deepEqual(items, ['翻译', '取消'], '按钮应为「翻译/取消」');
});
