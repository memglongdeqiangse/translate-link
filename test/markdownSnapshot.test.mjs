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

test('未翻译:含行内保护元素的行也无损还原(行内代码/链接/图片/粗体标记)', () => {
  const source = [
    'Use the `foo` command in [the docs](https://example.com) now.',
    '',
    'This line has **bold** and *italic* and ![img](pic.png).',
  ].join('\n');
  const segments = parseMarkdownSegments(source);
  assert.equal(buildSnapshot(segments, new Map()), source);
});

test('链接回填:显示文本替换为译文,URL 原样保留(半角不变全角)', () => {
  const segments = parseMarkdownSegments('See [the docs](https://example.com/a?b=1) now');
  // 3 个可翻片段:See / the docs / now → 译文 3 行逐片段回填,
  // 原片段首尾空白按排版补回,URL 原样保留在保护片段里
  const translations = new Map([[0, '参见\n文档\n现在']]);
  assert.equal(buildSnapshot(segments, translations), '参见 [文档](https://example.com/a?b=1) 现在');
});

test('行内代码回填:代码原样出现在译文中,两侧译文填充', () => {
  const segments = parseMarkdownSegments('Use the `foo --bar` command here');
  const translations = new Map([[0, '使用\n命令']]);
  assert.equal(buildSnapshot(segments, translations), '使用 `foo --bar` 命令');
});

test('粗体回填:标记与译文紧贴,标记内不被插空格(**原因:** 不会变 ** 原因:**)', () => {
  const segments = parseMarkdownSegments('**Reason:** something went wrong');
  // 片段:Reason: / something went wrong → 译文行首尾不加空格
  const translations = new Map([[0, '原因:\n某处出错了']]);
  assert.equal(buildSnapshot(segments, translations), '**原因:** 某处出错了');
});

test('行内保护块的译文行数少于片段数:前面的片段得译文,耗尽后保留原文', () => {
  const segments = parseMarkdownSegments('See [the docs](https://example.com) now');
  // 3 个可翻片段,译文只有 2 行:第三个片段( now)无译文,保留原文
  const translations = new Map([[0, '参见\n文档']]);
  assert.equal(buildSnapshot(segments, translations), '参见 [文档](https://example.com) now');
});

test('行内保护块的译文行数多于片段数:末片段吸收余下全部行,不丢译文', () => {
  const segments = parseMarkdownSegments('Use the `foo` command here');
  // 2 个可翻片段,译文 3 行:前 1 片段 1 行,末片段吸收余下 2 行
  const translations = new Map([[0, '使用\n命令\n这里']]);
  assert.equal(buildSnapshot(segments, translations), '使用 `foo` 命令\n这里');
});

test('混合块:结构前缀与行内保护并存,逐片段回填,片段间空白保真', () => {
  const source = '- item with `code` inside\n- [link text](https://a.com) item';
  const segments = parseMarkdownSegments(source);
  // 可翻片段(扁平序):item with / inside / link text / item → 译文 4 行逐片段回填
  // 译文不带空格时,按原片段首尾空白补回,保护片段不与译文粘连
  const translations = new Map([[0, '项\n内部\n链接文本\n项']]);
  assert.equal(
    buildSnapshot(segments, translations),
    '- 项 `code` 内部\n- [链接文本](https://a.com) 项',
  );
});
