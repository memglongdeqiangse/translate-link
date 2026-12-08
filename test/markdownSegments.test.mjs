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
    { kind: 'translatable', lines: [{ prefix: '', parts: [{ translatable: true, text: 'Intro text' }] }] },
  ]);
});

test('front matter 只在文档首行生效:正文中的 --- 不开保护段', () => {
  const segs = parseMarkdownSegments('Intro\n\n---\ntitle: x\n---\n\nOutro');
  assert.deepEqual(segs, [
    { kind: 'translatable', lines: [{ prefix: '', parts: [{ translatable: true, text: 'Intro' }] }] },
    { kind: 'protected', text: '' },
    { kind: 'translatable', lines: [
      { prefix: '', parts: [{ translatable: true, text: '---' }] },
      { prefix: '', parts: [{ translatable: true, text: 'title: x' }] },
      { prefix: '', parts: [{ translatable: true, text: '---' }] },
    ]},
    { kind: 'protected', text: '' },
    { kind: 'translatable', lines: [{ prefix: '', parts: [{ translatable: true, text: 'Outro' }] }] },
  ]);
});

test('围栏代码块:``` 开启到闭合整段保护,不送翻', () => {
  const source = 'Intro\n\n```js\nconst a = 1;\nconsole.log(a);\n```\n\nOutro';
  const segs = parseMarkdownSegments(source);
  assert.deepEqual(segs, [
    { kind: 'translatable', lines: [{ prefix: '', parts: [{ translatable: true, text: 'Intro' }] }] },
    { kind: 'protected', text: '' },
    { kind: 'protected', text: '```js\nconst a = 1;\nconsole.log(a);\n```' },
    { kind: 'protected', text: '' },
    { kind: 'translatable', lines: [{ prefix: '', parts: [{ translatable: true, text: 'Outro' }] }] },
  ]);
});

test('围栏代码块:~~~ 围栏同样保护,且更长围栏 ```` 才能闭合 ``` 内部代码', () => {
  const source = '~~~python\nprint(1)\n~~~\n\ntext\n\n````\n```\ninner fence\n```\n````';
  const segs = parseMarkdownSegments(source);
  assert.deepEqual(segs, [
    { kind: 'protected', text: '~~~python\nprint(1)\n~~~' },
    { kind: 'protected', text: '' },
    { kind: 'translatable', lines: [{ prefix: '', parts: [{ translatable: true, text: 'text' }] }] },
    { kind: 'protected', text: '' },
    { kind: 'protected', text: '````\n```\ninner fence\n```\n````' },
  ]);
});

test('$$ 数学块:单行自闭合与多行块都整段保护', () => {
  const single = parseMarkdownSegments('text\n\n$$E=mc^2$$\n\nmore');
  assert.deepEqual(single, [
    { kind: 'translatable', lines: [{ prefix: '', parts: [{ translatable: true, text: 'text' }] }] },
    { kind: 'protected', text: '' },
    { kind: 'protected', text: '$$E=mc^2$$' },
    { kind: 'protected', text: '' },
    { kind: 'translatable', lines: [{ prefix: '', parts: [{ translatable: true, text: 'more' }] }] },
  ]);

  const multi = parseMarkdownSegments('text\n\n$$\nx = 1\ny = 2\n$$\n\nmore');
  assert.deepEqual(multi, [
    { kind: 'translatable', lines: [{ prefix: '', parts: [{ translatable: true, text: 'text' }] }] },
    { kind: 'protected', text: '' },
    { kind: 'protected', text: '$$\nx = 1\ny = 2\n$$' },
    { kind: 'protected', text: '' },
    { kind: 'translatable', lines: [{ prefix: '', parts: [{ translatable: true, text: 'more' }] }] },
  ]);
});

test('表格分隔行:|---|---| 整行保护且是块边界,表头与数据行照常送翻', () => {
  const source = '| Name | Age |\n| --- | --- |\n| Alice | 30 |';
  const segs = parseMarkdownSegments(source);
  assert.deepEqual(segs, [
    { kind: 'translatable', lines: [{ prefix: '', parts: [{ translatable: true, text: '| Name | Age |' }] }] },
    { kind: 'protected', text: '| --- | --- |' },
    { kind: 'translatable', lines: [{ prefix: '', parts: [{ translatable: true, text: '| Alice | 30 |' }] }] },
  ]);
});

test('表格分隔行变体:无外框、对齐冒号都识别;普通 --- 行不是分隔行', () => {
  assert.deepEqual(parseMarkdownSegments('--- | ---'), [{ kind: 'protected', text: '--- | ---' }]);
  assert.deepEqual(parseMarkdownSegments('|:---|:-:|---:|'), [{ kind: 'protected', text: '|:---|:-:|---:|' }]);
  // 普通分隔线(无竖线)是可翻译行
  assert.deepEqual(parseMarkdownSegments('---'), [{ kind: 'translatable', lines: [{ prefix: '', parts: [{ translatable: true, text: '---' }] }] }]);
});

test('HTML 标签行:纯标签行整行保护,HTML 块内文本行照常翻译,行内 HTML 标签不送翻', () => {
  const source = '<p align="center">\n  Hello <b>world</b>\n</p>\n\n<img src="logo.png" alt="logo">\n\ntext';
  const segs = parseMarkdownSegments(source);
  assert.deepEqual(segs, [
    { kind: 'protected', text: '<p align="center">' },
    {
      kind: 'translatable',
      lines: [
        {
          prefix: '  ',
          parts: [
            { translatable: true, text: 'Hello ' },
            { translatable: false, text: '<b>' },
            { translatable: true, text: 'world' },
            { translatable: false, text: '</b>' },
          ],
        },
      ],
    },
    { kind: 'protected', text: '</p>' },
    { kind: 'protected', text: '' },
    { kind: 'protected', text: '<img src="logo.png" alt="logo">' },
    { kind: 'protected', text: '' },
    { kind: 'translatable', lines: [{ prefix: '', parts: [{ translatable: true, text: 'text' }] }] },
  ]);
});

test('块合并:相邻列表项(无空行)合并为一块,空行隔开的列表分为两块', () => {
  const source = '- first item\n- second item\n\n- third item';
  const segs = parseMarkdownSegments(source);
  assert.deepEqual(segs, [
    {
      kind: 'translatable',
      lines: [
        { prefix: '- ', parts: [{ translatable: true, text: 'first item' }] },
        { prefix: '- ', parts: [{ translatable: true, text: 'second item' }] },
      ],
    },
    { kind: 'protected', text: '' },
    { kind: 'translatable', lines: [{ prefix: '- ', parts: [{ translatable: true, text: 'third item' }] }] },
  ]);
});

test('块合并:软换行句子(无空行的连续段落行)不拆,整块送翻', () => {
  const segs = parseMarkdownSegments('This sentence continues\non the next line\nwithout a blank line.');
  assert.deepEqual(segs, [
    {
      kind: 'translatable',
      lines: [
        { prefix: '', parts: [{ translatable: true, text: 'This sentence continues' }] },
        { prefix: '', parts: [{ translatable: true, text: 'on the next line' }] },
        { prefix: '', parts: [{ translatable: true, text: 'without a blank line.' }] },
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
        { prefix: '## ', parts: [{ translatable: true, text: 'Hello world' }] },
        { prefix: '> ', parts: [{ translatable: true, text: 'quoted text' }] },
        { prefix: '- ', parts: [{ translatable: true, text: 'list item' }] },
        { prefix: '42. ', parts: [{ translatable: true, text: 'ordered item' }] },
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
        { prefix: '* ', parts: [{ translatable: true, text: 'star item' }] },
        { prefix: '+ ', parts: [{ translatable: true, text: 'plus item' }] },
        { prefix: '1) ', parts: [{ translatable: true, text: 'paren item' }] },
        { prefix: '>> ', parts: [{ translatable: true, text: 'nested quote' }] },
        { prefix: '  - ', parts: [{ translatable: true, text: 'indented item' }] },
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
        { prefix: '', parts: [{ translatable: true, text: 'first para' }] },
        { prefix: '', parts: [{ translatable: true, text: 'second line' }] },
      ],
    },
    { kind: 'protected', text: '' },
    { kind: 'translatable', lines: [{ prefix: '', parts: [{ translatable: true, text: 'second para' }] }] },
  ]);
});

test('行内代码:codespan 是结构保护片段,两侧文本照翻', () => {
  const segs = parseMarkdownSegments('Use the `foo` command here');
  assert.deepEqual(segs, [
    {
      kind: 'translatable',
      lines: [
        {
          prefix: '',
          parts: [
            { translatable: true, text: 'Use the ' },
            { translatable: false, text: '`foo`' },
            { translatable: true, text: ' command here' },
          ],
        },
      ],
    },
  ]);
});

test('无行内保护片段的行折叠为单个可翻片段(整行一个翻译单元)', () => {
  const segs = parseMarkdownSegments('Just a plain sentence, nothing special.');
  assert.deepEqual(segs, [
    {
      kind: 'translatable',
      lines: [
        { prefix: '', parts: [{ translatable: true, text: 'Just a plain sentence, nothing special.' }] },
      ],
    },
  ]);
});

test('链接:拆成 [ + 显示文本(翻)+ ](URL),URL 不送翻', () => {
  const segs = parseMarkdownSegments('See [the docs](https://example.com/a?b=1) now');
  assert.deepEqual(segs, [
    {
      kind: 'translatable',
      lines: [
        {
          prefix: '',
          parts: [
            { translatable: true, text: 'See ' },
            { translatable: false, text: '[' },
            { translatable: true, text: 'the docs' },
            { translatable: false, text: '](https://example.com/a?b=1)' },
            { translatable: true, text: ' now' },
          ],
        },
      ],
    },
  ]);
});

test('链接 title 不送翻:尾部片段含 ](URL "title") 原文', () => {
  const segs = parseMarkdownSegments('A [link](https://a.com "the title") here');
  assert.deepEqual(segs, [
    {
      kind: 'translatable',
      lines: [
        {
          prefix: '',
          parts: [
            { translatable: true, text: 'A ' },
            { translatable: false, text: '[' },
            { translatable: true, text: 'link' },
            { translatable: false, text: '](https://a.com "the title")' },
            { translatable: true, text: ' here' },
          ],
        },
      ],
    },
  ]);
});

test('autolink 整体保护:URL 不送翻', () => {
  const segs = parseMarkdownSegments('Go <https://example.com> now');
  assert.deepEqual(segs, [
    {
      kind: 'translatable',
      lines: [
        {
          prefix: '',
          parts: [
            { translatable: true, text: 'Go ' },
            { translatable: false, text: '<https://example.com>' },
            { translatable: true, text: ' now' },
          ],
        },
      ],
    },
  ]);
});

test('图片:整体是结构保护片段(alt 与 URL 都不送翻)', () => {
  const segs = parseMarkdownSegments('An ![alt text](img.png) here');
  assert.deepEqual(segs, [
    {
      kind: 'translatable',
      lines: [
        {
          prefix: '',
          parts: [
            { translatable: true, text: 'An ' },
            { translatable: false, text: '![alt text](img.png)' },
            { translatable: true, text: ' here' },
          ],
        },
      ],
    },
  ]);
});

test('整行图片:无可翻片段,行内容原样保留', () => {
  const segs = parseMarkdownSegments('![logo](images/logo.png "Logo")');
  assert.deepEqual(segs, [
    {
      kind: 'translatable',
      lines: [{ prefix: '', parts: [{ translatable: false, text: '![logo](images/logo.png "Logo")' }] }],
    },
  ]);
});

test('粗体:剥掉 ** 标记只翻内文,嵌套行内代码按 token 树自然处理', () => {
  const segs = parseMarkdownSegments('Try **use `foo` now** ok');
  assert.deepEqual(segs, [
    {
      kind: 'translatable',
      lines: [
        {
          prefix: '',
          parts: [
            { translatable: true, text: 'Try ' },
            { translatable: false, text: '**' },
            { translatable: true, text: 'use ' },
            { translatable: false, text: '`foo`' },
            { translatable: true, text: ' now' },
            { translatable: false, text: '**' },
            { translatable: true, text: ' ok' },
          ],
        },
      ],
    },
  ]);
});

test('斜体嵌套粗体:外层标记逐层剥离(***foo*** = * + **foo** + *)', () => {
  const segs = parseMarkdownSegments('x ***foo*** y');
  assert.deepEqual(segs, [
    {
      kind: 'translatable',
      lines: [
        {
          prefix: '',
          parts: [
            { translatable: true, text: 'x ' },
            { translatable: false, text: '*' },
            { translatable: false, text: '**' },
            { translatable: true, text: 'foo' },
            { translatable: false, text: '**' },
            { translatable: false, text: '*' },
            { translatable: true, text: ' y' },
          ],
        },
      ],
    },
  ]);
});

test('链接文本内的图片不翻:嵌套按 token 树自然处理', () => {
  const segs = parseMarkdownSegments('[![alt](img.png)](https://a.com)');
  assert.deepEqual(segs, [
    {
      kind: 'translatable',
      lines: [
        {
          prefix: '',
          parts: [
            { translatable: false, text: '[' },
            { translatable: false, text: '![alt](img.png)' },
            { translatable: false, text: '](https://a.com)' },
          ],
        },
      ],
    },
  ]);
});

test('链接显示文本内的粗体照翻(标记剥离,链接结构保留)', () => {
  const segs = parseMarkdownSegments('[**bold** link](https://a.com)');
  assert.deepEqual(segs, [
    {
      kind: 'translatable',
      lines: [
        {
          prefix: '',
          parts: [
            { translatable: false, text: '[' },
            { translatable: false, text: '**' },
            { translatable: true, text: 'bold' },
            { translatable: false, text: '**' },
            { translatable: true, text: ' link' },
            { translatable: false, text: '](https://a.com)' },
          ],
        },
      ],
    },
  ]);
});

test('行内 HTML 标签不送翻', () => {
  const segs = parseMarkdownSegments('Hello <b>world</b> end');
  assert.deepEqual(segs, [
    {
      kind: 'translatable',
      lines: [
        {
          prefix: '',
          parts: [
            { translatable: true, text: 'Hello ' },
            { translatable: false, text: '<b>' },
            { translatable: true, text: 'world' },
            { translatable: false, text: '</b>' },
            { translatable: true, text: ' end' },
          ],
        },
      ],
    },
  ]);
});

test('转义与删除线等未列举 token:整段作为可翻片段(不因引入新 token 而丢翻)', () => {
  // escape 与 del 没有列为保护规则:整行无保护片段时折叠为整行单片段
  const escapeSegs = parseMarkdownSegments('a \\* b');
  assert.deepEqual(escapeSegs, [
    { kind: 'translatable', lines: [{ prefix: '', parts: [{ translatable: true, text: 'a \\* b' }] }] },
  ]);
  const delSegs = parseMarkdownSegments('a ~~strike~~ b');
  assert.deepEqual(delSegs, [
    { kind: 'translatable', lines: [{ prefix: '', parts: [{ translatable: true, text: 'a ~~strike~~ b' }] }] },
  ]);
});

test('表格数据行:竖线结构不拆,整行一个翻译单元(逐格分析不在本期范围)', () => {
  const segs = parseMarkdownSegments('| Alice | 30 |');
  assert.deepEqual(segs, [
    { kind: 'translatable', lines: [{ prefix: '', parts: [{ translatable: true, text: '| Alice | 30 |' }] }] },
  ]);
});
