import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseMarkdownSegments } from '../out/markdown/segments.js';
import { buildSnapshot } from '../out/markdown/snapshot.js';
import { translateSegments, createConcurrencyGate } from '../out/markdown/translate.js';

/**
 * 块翻译调度(纯逻辑,翻译函数注入)单测:
 * 断言并发约束、失败容错与完成回调等可见行为,不碰真实网络。
 */

/** 假翻译函数:记录并发峰值,译文 = 原文加前缀。delay 控制时序。 */
function makeFakeTranslate({ delayMs = 1, failTexts = [] } = {}) {
  const calls = [];
  let inFlight = 0;
  let peak = 0;
  const translate = async (text) => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    calls.push(text);
    await new Promise((r) => setTimeout(r, delayMs));
    inFlight -= 1;
    if (failTexts.includes(text)) {
      throw new Error('模拟翻译失败');
    }
    return `[译]${text}`;
  };
  return { translate, calls, getPeak: () => peak };
}

test('并发约束:6 块 concurrency 2 时峰值不超 2,全部完成', async () => {
  const source = ['one', 'two', 'three', 'four', 'five', 'six'].map((n) => `${n} para`).join('\n\n');
  const segments = parseMarkdownSegments(source);
  const fake = makeFakeTranslate();
  const results = await translateSegments(segments, { translate: fake.translate, concurrency: 2 });
  assert.equal(fake.getPeak(), 2, `并发峰值应为 2(实际 ${fake.getPeak()})`);
  assert.equal(results.size, 6);
  assert.equal(results.get(0), '[译]one para');
});

test('送翻文本:块内各行的内容以 \\n 拼接,前缀不送翻', async () => {
  const segments = parseMarkdownSegments('- first item\n- second item');
  const fake = makeFakeTranslate();
  await translateSegments(segments, { translate: fake.translate, concurrency: 1 });
  assert.deepEqual(fake.calls, ['first item\nsecond item']);
});

test('送翻文本:行内代码不送翻,两侧文本以 \\n 拼接', async () => {
  const segments = parseMarkdownSegments('Use the `foo` command here');
  const fake = makeFakeTranslate();
  await translateSegments(segments, { translate: fake.translate, concurrency: 1 });
  assert.deepEqual(fake.calls, ['Use the \n command here']);
});

test('送翻文本:链接 URL 与 title 不送翻,显示文本照送(保持半角)', async () => {
  const segments = parseMarkdownSegments('See [the docs](https://example.com/a?b=1 "Docs") now');
  const fake = makeFakeTranslate();
  await translateSegments(segments, { translate: fake.translate, concurrency: 1 });
  const sent = fake.calls[0];
  assert.equal(sent, 'See \nthe docs\n now');
  assert.ok(!sent.includes('https://example.com'), 'URL 不得出现在送翻文本');
  assert.ok(!sent.includes('Docs"'), '链接 title 不得出现在送翻文本');
});

test('送翻文本:粗体/斜体标记不送翻,只送内文', async () => {
  const segments = parseMarkdownSegments('This is **very important** stuff');
  const fake = makeFakeTranslate();
  await translateSegments(segments, { translate: fake.translate, concurrency: 1 });
  const sent = fake.calls[0];
  assert.equal(sent, 'This is \nvery important\n stuff');
  assert.ok(!sent.includes('**'), '粗体标记不得送翻');
});

test('送翻文本:整行图片的块无送翻内容,不发起翻译请求', async () => {
  const segments = parseMarkdownSegments('![logo](images/logo.png)\n\nreal text');
  const fake = makeFakeTranslate();
  const results = await translateSegments(segments, { translate: fake.translate, concurrency: 2 });
  assert.deepEqual(fake.calls, ['real text']);
  // 段索引 2(图片行所在块)无译文
  assert.equal(results.size, 1);
  assert.ok(!results.has(0));
});

test('送翻文本:无行内保护片段的行仍整行送翻(不退化为逐 token 拆分)', async () => {
  const segments = parseMarkdownSegments('Plain sentence without any inline structure.');
  const fake = makeFakeTranslate();
  await translateSegments(segments, { translate: fake.translate, concurrency: 1 });
  assert.deepEqual(fake.calls, ['Plain sentence without any inline structure.']);
});

test('结构保护段不送翻:只有可翻译块产生翻译调用', async () => {
  const source = '---\ntitle: x\n---\n\n```js\ncode\n```\n\ntext para';
  const segments = parseMarkdownSegments(source);
  const fake = makeFakeTranslate();
  const results = await translateSegments(segments, { translate: fake.translate, concurrency: 4 });
  assert.deepEqual(fake.calls, ['text para']);
  assert.equal(results.size, 1);
});

test('失败块不中断其他块:失败块不进结果表(保留原文),其余照常完成', async () => {
  const source = 'first para\n\nsecond para\n\nthird para';
  const segments = parseMarkdownSegments(source);
  const fake = makeFakeTranslate({ failTexts: ['second para'] });
  const results = await translateSegments(segments, { translate: fake.translate, concurrency: 3 });
  assert.equal(results.size, 2);
  // 段索引:0=first, 1=空行, 2=second(失败), 3=空行, 4=third
  assert.ok(!results.has(2), '失败块(段索引 2)不应出现在结果表');
  assert.equal(results.get(0), '[译]first para');
  assert.equal(results.get(4), '[译]third para');
});

test('每块 settle 都回调段索引与结果:成功给译文、失败给 undefined,供适配层渐进刷新快照', async () => {
  const source = 'first para\n\nsecond para\n\nthird para';
  const segments = parseMarkdownSegments(source);
  const fake = makeFakeTranslate({ failTexts: ['second para'] });
  const settled = [];
  await translateSegments(segments, {
    translate: fake.translate,
    concurrency: 3,
    onBlockSettled: (index, translated) => {
      settled.push([index, translated]);
    },
  });
  // 段索引:0=first(成功), 2=second(失败), 4=third(成功)
  assert.equal(settled.length, 3);
  const byIndex = new Map(settled);
  assert.equal(byIndex.get(0), '[译]first para');
  assert.equal(byIndex.get(2), undefined);
  assert.equal(byIndex.get(4), '[译]third para');
});

test('concurrency 不小于 1:配置 0 时退化为串行而不是死等', async () => {
  const segments = parseMarkdownSegments('only para');
  const fake = makeFakeTranslate();
  const results = await translateSegments(segments, { translate: fake.translate, concurrency: 0 });
  assert.equal(results.size, 1);
});

test('全局并发闸门:跨调用方共享,峰值不超上限,完成后放行后续', async () => {
  const gate = createConcurrencyGate(() => 2);
  let inFlight = 0;
  let peak = 0;
  const task = async (label) => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await new Promise((r) => setTimeout(r, 5));
    inFlight -= 1;
    return `done ${label}`;
  };
  // 5 路来自「不同调用方」(模拟多文档)同时过闸
  const results = await Promise.all(['a', 'b', 'c', 'd', 'e'].map((l) => gate.run(() => task(l))));
  assert.equal(peak, 2, `全局峰值应为 2(实际 ${peak})`);
  assert.deepEqual(results, ['done a', 'done b', 'done c', 'done d', 'done e']);
});

test('全局并发闸门:任务失败也要释放槽位,不堵死后续翻译', async () => {
  const gate = createConcurrencyGate(() => 1);
  const failing = () => Promise.reject(new Error('模拟失败'));
  await assert.rejects(() => gate.run(failing), /模拟失败/);
  // 槽位已释放:第二个任务能正常通过
  assert.equal(await gate.run(() => Promise.resolve('ok')), 'ok');
});

// ── 真实 README 端到端(解析 → 逐块送翻 → 快照组装) ──────────────────────

/** 逐行加前缀的确定性假翻译(行数守恒),模拟 LLM 逐行翻译行为。 */
function prefixEachLine(prefix) {
  return async (text) => text.split('\n').map((line) => `${prefix}${line}`).join('\n');
}

const readmePath = fileURLToPath(new URL('./fixtures/sample-readme.md', import.meta.url));
const readmeSource = readFileSync(readmePath, 'utf8');

test('真实 README:未翻译时快照无损还原原文', () => {
  const segments = parseMarkdownSegments(readmeSource);
  assert.equal(buildSnapshot(segments, new Map()), readmeSource);
});

test('真实 README:端到端翻译后行内元素完好(代码/URL/图片/标记/表格结构)', async () => {
  const segments = parseMarkdownSegments(readmeSource);
  const results = await translateSegments(segments, {
    translate: prefixEachLine('[译]'),
    concurrency: 4,
  });
  const snapshot = buildSnapshot(segments, results);
  // 行数不变:同步滚动与结构稳定的前提
  assert.equal(snapshot.split('\n').length, readmeSource.split('\n').length);
  // 行内代码原样
  assert.ok(snapshot.includes('`npm install sample-project`'));
  assert.ok(snapshot.includes('`sample`'));
  assert.ok(snapshot.includes('`--watch`'));
  assert.ok(snapshot.includes('`package.json`'));
  // 链接 URL 与 title 原样(半角,不被翻译)
  assert.ok(snapshot.includes('https://docs.example.com/sample "Official docs"'));
  assert.ok(snapshot.includes('https://example.com/faq'));
  // 图片(含 badge)整体原样
  assert.ok(snapshot.includes('![Build Status](https://img.shields.io/badge/build-passing-brightgreen)'));
  assert.ok(snapshot.includes('[![Build Status](https://img.shields.io/badge/build-passing-brightgreen)](https://ci.example.com/sample)'));
  // 粗/斜体标记回填且与译文紧贴(标记内不插空格)
  assert.ok(snapshot.includes('**[译]Note:**'));
  assert.ok(snapshot.includes('**[译]sample project**'));
  assert.ok(snapshot.includes('*[译]useful things*'));
  // 链接显示文本被翻译
  assert.ok(snapshot.includes('[译]the documentation'));
  assert.ok(snapshot.includes('[译]the FAQ'));
  // 围栏代码块与表格分隔行原样
  assert.ok(snapshot.includes('sample --watch src/'));
  assert.ok(snapshot.includes('| --- | --- | --- | --- |'));
  // 块级结构:front matter 与围栏不进送翻文本
  assert.ok(snapshot.includes('title: Sample Project'));
});
