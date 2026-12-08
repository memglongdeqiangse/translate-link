import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMarkdownSegments } from '../out/markdown/segments.js';
import { buildSnapshot } from '../out/markdown/snapshot.js';

/**
 * 快照组装器(纯函数)单测:给定段序列与各块译文,断言快照文本。
 * 译文形态 = 纯译文形态:完成块用译文,未完成/失败块保留原文占位。
 */

test('译文回填:行数守恒时逐行回填,结构前缀保留', () => {
  const segments = parseMarkdownSegments('- first item\n- second item\n\n## Title\n\nplain paragraph');
  // 段索引:0 = 列表块, 1 = 空行, 2 = 标题块, 3 = 空行, 4 = 段落块
  const translations = new Map([
    [0, '第一项\n第二项'],
    [2, '标题'],
    [4, '普通段落'],
  ]);
  assert.equal(buildSnapshot(segments, translations), '- 第一项\n- 第二项\n\n## 标题\n\n普通段落');
});

test('译文回填:行数不守恒时按块内主导前缀重建,列表结构仍可读', () => {
  // 2 个列表项,LLM 译文合并成 1 行
  const segments = parseMarkdownSegments('- first item\n- second item');
  const translations = new Map([[0, '第一项与第二项']]);
  assert.equal(buildSnapshot(segments, translations), '- 第一项与第二项');

  // 2 个列表项,LLM 译文拆成 3 行:每行都带列表前缀
  const translations2 = new Map([[0, '第一项\n第二项\n第三项']]);
  assert.equal(buildSnapshot(segments, translations2), '- 第一项\n- 第二项\n- 第三项');
});

test('译文回填:多前缀块的守恒回填各行用各自前缀(混合引用与列表)', () => {
  const segments = parseMarkdownSegments('> quoted intro\nfollow up\n- list item');
  const translations = new Map([[0, '引用的开场\n后续补充\n列表项']]);
  assert.equal(buildSnapshot(segments, translations), '> 引用的开场\n后续补充\n- 列表项');
});

test('纯译文形态:部分完成时未翻块保留原文占位,已完成块用译文', () => {
  const segments = parseMarkdownSegments('first para\n\nsecond para');
  const translations = new Map([[0, '第一段']]);
  assert.equal(buildSnapshot(segments, translations), '第一段\n\nsecond para');
});

test('未翻译:空译文表时快照无损还原原文(含结构保护与前缀)', () => {
  const source = [
    '---',
    'title: Hello',
    '---',
    '',
    '## Heading',
    '',
    'Paragraph line one',
    'line two.',
    '',
    '```js',
    'const a = 1;',
    '```',
    '',
    '- item one',
    '- item two',
  ].join('\n');
  const segments = parseMarkdownSegments(source);
  const snapshot = buildSnapshot(segments, new Map());
  assert.equal(snapshot, source);
});
