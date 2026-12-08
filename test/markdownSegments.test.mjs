import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMarkdownSegments } from '../out/markdown/segments.js';

/**
 * Markdown 解析器(纯函数)单测:可翻译块划分与结构保护。
 * 断言块序列(段间以 \n 连接可还原原文),不测内部实现。
 */

test('YAML front matter:首行 --- 到闭合 --- 整段保护,后续正文照常分块', () => {
  const source = '---\ntitle: Hello\nlang: en\n---\n\nIntro text';
  const segs = parseMarkdownSegments(source);
  assert.deepEqual(segs, [
    { kind: 'protected', text: '---\ntitle: Hello\nlang: en\n---' },
    { kind: 'protected', text: '' },
    { kind: 'translatable', lines: [{ prefix: '', content: 'Intro text' }] },
  ]);
});

test('front matter 只在文档首行生效:正文中的 --- 不开保护段', () => {
  const segs = parseMarkdownSegments('Intro\n\n---\ntitle: x\n---\n\nOutro');
  assert.deepEqual(segs, [
    { kind: 'translatable', lines: [{ prefix: '', content: 'Intro' }] },
    { kind: 'protected', text: '' },
    { kind: 'translatable', lines: [
      { prefix: '', content: '---' },
      { prefix: '', content: 'title: x' },
      { prefix: '', content: '---' },
    ]},
    { kind: 'protected', text: '' },
    { kind: 'translatable', lines: [{ prefix: '', content: 'Outro' }] },
  ]);
});

test('围栏代码块:``` 开启到闭合整段保护,不送翻', () => {
  const source = 'Intro\n\n```js\nconst a = 1;\nconsole.log(a);\n```\n\nOutro';
  const segs = parseMarkdownSegments(source);
  assert.deepEqual(segs, [
    { kind: 'translatable', lines: [{ prefix: '', content: 'Intro' }] },
    { kind: 'protected', text: '' },
    { kind: 'protected', text: '```js\nconst a = 1;\nconsole.log(a);\n```' },
    { kind: 'protected', text: '' },
    { kind: 'translatable', lines: [{ prefix: '', content: 'Outro' }] },
  ]);
});

test('围栏代码块:~~~ 围栏同样保护,且更长围栏 ```` 才能闭合 ``` 内部代码', () => {
  const source = '~~~python\nprint(1)\n~~~\n\ntext\n\n````\n```\ninner fence\n```\n````';
  const segs = parseMarkdownSegments(source);
  assert.deepEqual(segs, [
    { kind: 'protected', text: '~~~python\nprint(1)\n~~~' },
    { kind: 'protected', text: '' },
    { kind: 'translatable', lines: [{ prefix: '', content: 'text' }] },
    { kind: 'protected', text: '' },
    { kind: 'protected', text: '````\n```\ninner fence\n```\n````' },
  ]);
});

test('$$ 数学块:单行自闭合与多行块都整段保护', () => {
  const single = parseMarkdownSegments('text\n\n$$E=mc^2$$\n\nmore');
  assert.deepEqual(single, [
    { kind: 'translatable', lines: [{ prefix: '', content: 'text' }] },
    { kind: 'protected', text: '' },
    { kind: 'protected', text: '$$E=mc^2$$' },
    { kind: 'protected', text: '' },
    { kind: 'translatable', lines: [{ prefix: '', content: 'more' }] },
  ]);

  const multi = parseMarkdownSegments('text\n\n$$\nx = 1\ny = 2\n$$\n\nmore');
  assert.deepEqual(multi, [
    { kind: 'translatable', lines: [{ prefix: '', content: 'text' }] },
    { kind: 'protected', text: '' },
    { kind: 'protected', text: '$$\nx = 1\ny = 2\n$$' },
    { kind: 'protected', text: '' },
    { kind: 'translatable', lines: [{ prefix: '', content: 'more' }] },
  ]);
});

test('表格分隔行:|---|---| 整行保护且是块边界,表头与数据行照常送翻', () => {
  const source = '| Name | Age |\n| --- | --- |\n| Alice | 30 |';
  const segs = parseMarkdownSegments(source);
  assert.deepEqual(segs, [
    { kind: 'translatable', lines: [{ prefix: '', content: '| Name | Age |' }] },
    { kind: 'protected', text: '| --- | --- |' },
    { kind: 'translatable', lines: [{ prefix: '', content: '| Alice | 30 |' }] },
  ]);
});

test('表格分隔行变体:无外框、对齐冒号都识别;普通 --- 行不是分隔行', () => {
  assert.deepEqual(parseMarkdownSegments('--- | ---'), [{ kind: 'protected', text: '--- | ---' }]);
  assert.deepEqual(parseMarkdownSegments('|:---|:-:|---:|'), [{ kind: 'protected', text: '|:---|:-:|---:|' }]);
  // 普通分隔线(无竖线)是可翻译行
  assert.deepEqual(parseMarkdownSegments('---'), [{ kind: 'translatable', lines: [{ prefix: '', content: '---' }] }]);
});

test('HTML 标签行:纯标签行整行保护,HTML 块内文本行照常翻译', () => {
  const source = '<p align="center">\n  Hello <b>world</b>\n</p>\n\n<img src="logo.png" alt="logo">\n\ntext';
  const segs = parseMarkdownSegments(source);
  assert.deepEqual(segs, [
    { kind: 'protected', text: '<p align="center">' },
    { kind: 'translatable', lines: [{ prefix: '  ', content: 'Hello <b>world</b>' }] },
    { kind: 'protected', text: '</p>' },
    { kind: 'protected', text: '' },
    { kind: 'protected', text: '<img src="logo.png" alt="logo">' },
    { kind: 'protected', text: '' },
    { kind: 'translatable', lines: [{ prefix: '', content: 'text' }] },
  ]);
});

test('块合并:相邻列表项(无空行)合并为一块,空行隔开的列表分为两块', () => {
  const source = '- first item\n- second item\n\n- third item';
  const segs = parseMarkdownSegments(source);
  assert.deepEqual(segs, [
    {
      kind: 'translatable',
      lines: [
        { prefix: '- ', content: 'first item' },
        { prefix: '- ', content: 'second item' },
      ],
    },
    { kind: 'protected', text: '' },
    { kind: 'translatable', lines: [{ prefix: '- ', content: 'third item' }] },
  ]);
});

test('块合并:软换行句子(无空行的连续段落行)不拆,整块送翻', () => {
  const segs = parseMarkdownSegments('This sentence continues\non the next line\nwithout a blank line.');
  assert.deepEqual(segs, [
    {
      kind: 'translatable',
      lines: [
        { prefix: '', content: 'This sentence continues' },
        { prefix: '', content: 'on the next line' },
        { prefix: '', content: 'without a blank line.' },
      ],
    },
  ]);
});

test('结构前缀剥离:标题/引用/无序/有序列表前缀保留,只翻内容', () => {
  const segs = parseMarkdownSegments('## Hello world\n> quoted text\n- list item\n42. ordered item');
  assert.deepEqual(segs, [
    {
      kind: 'translatable',
      lines: [
        { prefix: '## ', content: 'Hello world' },
        { prefix: '> ', content: 'quoted text' },
        { prefix: '- ', content: 'list item' },
        { prefix: '42. ', content: 'ordered item' },
      ],
    },
  ]);
});

test('前缀变体:* 与 + 无序标记、) 有序结尾、嵌套引用与缩进保留', () => {
  const segs = parseMarkdownSegments('* star item\n+ plus item\n1) paren item\n>> nested quote\n  - indented item');
  assert.deepEqual(segs, [
    {
      kind: 'translatable',
      lines: [
        { prefix: '* ', content: 'star item' },
        { prefix: '+ ', content: 'plus item' },
        { prefix: '1) ', content: 'paren item' },
        { prefix: '>> ', content: 'nested quote' },
        { prefix: '  - ', content: 'indented item' },
      ],
    },
  ]);
});

test('普通段落:连续行合并为一块,空行是块边界', () => {
  const segs = parseMarkdownSegments('first para\nsecond line\n\nsecond para');
  assert.deepEqual(segs, [
    {
      kind: 'translatable',
      lines: [
        { prefix: '', content: 'first para' },
        { prefix: '', content: 'second line' },
      ],
    },
    { kind: 'protected', text: '' },
    { kind: 'translatable', lines: [{ prefix: '', content: 'second para' }] },
  ]);
});
