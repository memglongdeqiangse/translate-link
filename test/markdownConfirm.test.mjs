import test from 'node:test';
import assert from 'node:assert/strict';

/**
 * Markdown 翻译预览成本确认(纯函数)单测:
 * 可翻译块数超过阈值时,打开预览前先弹确认(T7)。
 * 断言「块数/阈值 → 是否询问」的边界语义,不测 vscode 交互。
 */
import { shouldConfirmBlockCount, countRequestableBlocks } from '../out/markdown/confirm.js';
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
