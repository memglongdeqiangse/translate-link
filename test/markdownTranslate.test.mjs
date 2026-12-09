import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseMarkdownSegments } from '../out/markdown/segments.js';
import { buildSnapshot } from '../out/markdown/snapshot.js';
import { collectJobs, translateJobs, createConcurrencyGate } from '../out/markdown/translate.js';

/**
 * 块翻译调度(纯逻辑,翻译函数注入)单测:
 * 断言并发约束、失败容错与完成回调等可见行为,不碰真实网络。
 */

/** 假翻译函数:记录并发峰值,译文 = 原文加前缀。delay 控制时序。 */
function makeFakeTranslate({ delayMs = 1, failTexts = [], failOnceTexts = [] } = {}) {
  const calls = [];
  let inFlight = 0;
  let peak = 0;
  const seen = new Map(); // text → 已调用次数:支持「首次失败,重试成功」
  const translate = async (text) => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    calls.push(text);
    const nth = (seen.get(text) ?? 0) + 1;
    seen.set(text, nth);
    await new Promise((r) => setTimeout(r, delayMs));
    inFlight -= 1;
    if (failTexts.includes(text)) {
      throw new Error('模拟翻译失败');
    }
    if (failOnceTexts.includes(text) && nth === 1) {
      throw new Error('模拟首次失败(重试应成功)');
    }
    return `[译]${text}`;
  };
  return { translate, calls, getPeak: () => peak };
}

test('并发约束:6 块 concurrency 2 时峰值不超 2,全部完成', async () => {
  const source = ['one', 'two', 'three', 'four', 'five', 'six'].map((n) => `${n} para`).join('\n\n');
  const segments = parseMarkdownSegments(source);
  const fake = makeFakeTranslate();
  const results = await translateJobs(collectJobs(segments), { translate: fake.translate, concurrency: 2 });
  assert.equal(fake.getPeak(), 2, `并发峰值应为 2(实际 ${fake.getPeak()})`);
  assert.equal(results.size, 6);
  assert.equal(results.get(0), '[译]one para');
});

test('送翻文本:块内各行的内容以 \\n 拼接,前缀不送翻', async () => {
  const segments = parseMarkdownSegments('- first item\n- second item');
  const fake = makeFakeTranslate();
  await translateJobs(collectJobs(segments), { translate: fake.translate, concurrency: 1 });
  assert.deepEqual(fake.calls, ['first item\nsecond item']);
});

test('送翻文本:行内代码不送翻,两侧文本以 \\n 拼接', async () => {
  const segments = parseMarkdownSegments('Use the `foo` command here');
  const fake = makeFakeTranslate();
  await translateJobs(collectJobs(segments), { translate: fake.translate, concurrency: 1 });
  assert.deepEqual(fake.calls, ['Use the \n command here']);
});

test('送翻文本:链接 URL 与 title 不送翻,显示文本照送(保持半角)', async () => {
  const segments = parseMarkdownSegments('See [the docs](https://example.com/a?b=1 "Docs") now');
  const fake = makeFakeTranslate();
  await translateJobs(collectJobs(segments), { translate: fake.translate, concurrency: 1 });
  const sent = fake.calls[0];
  assert.equal(sent, 'See \nthe docs\n now');
  assert.ok(!sent.includes('https://example.com'), 'URL 不得出现在送翻文本');
  assert.ok(!sent.includes('Docs"'), '链接 title 不得出现在送翻文本');
});

test('送翻文本:粗体/斜体标记不送翻,只送内文', async () => {
  const segments = parseMarkdownSegments('This is **very important** stuff');
  const fake = makeFakeTranslate();
  await translateJobs(collectJobs(segments), { translate: fake.translate, concurrency: 1 });
  const sent = fake.calls[0];
  assert.equal(sent, 'This is \nvery important\n stuff');
  assert.ok(!sent.includes('**'), '粗体标记不得送翻');
});

test('送翻文本:整行图片的块无送翻内容,不发起翻译请求', async () => {
  const segments = parseMarkdownSegments('![logo](images/logo.png)\n\nreal text');
  const fake = makeFakeTranslate();
  const results = await translateJobs(collectJobs(segments), { translate: fake.translate, concurrency: 2 });
  assert.deepEqual(fake.calls, ['real text']);
  // 段索引 2(图片行所在块)无译文
  assert.equal(results.size, 1);
  assert.ok(!results.has(0));
});

test('送翻文本:无行内保护片段的行仍整行送翻(不退化为逐 token 拆分)', async () => {
  const segments = parseMarkdownSegments('Plain sentence without any inline structure.');
  const fake = makeFakeTranslate();
  await translateJobs(collectJobs(segments), { translate: fake.translate, concurrency: 1 });
  assert.deepEqual(fake.calls, ['Plain sentence without any inline structure.']);
});

test('结构保护段不送翻:只有可翻译块产生翻译调用', async () => {
  const source = '---\ntitle: x\n---\n\n```js\ncode\n```\n\ntext para';
  const segments = parseMarkdownSegments(source);
  const fake = makeFakeTranslate();
  const results = await translateJobs(collectJobs(segments), { translate: fake.translate, concurrency: 4 });
  assert.deepEqual(fake.calls, ['text para']);
  assert.equal(results.size, 1);
});

test('失败块不中断其他块:失败块不进结果表(保留原文),其余照常完成', async () => {
  const source = 'first para\n\nsecond para\n\nthird para';
  const segments = parseMarkdownSegments(source);
  const fake = makeFakeTranslate({ failTexts: ['second para'] });
  const results = await translateJobs(collectJobs(segments), { translate: fake.translate, concurrency: 3 });
  assert.equal(results.size, 2);
  // 段索引:0=first, 1=空行, 2=second(失败), 3=空行, 4=third
  assert.ok(!results.has(2), '失败块(段索引 2)不应出现在结果表');
  assert.equal(results.get(0), '[译]first para');
  assert.equal(results.get(4), '[译]third para');
});

test('失败块自动重试恰好 1 次:该块共发起 2 次,其余块只发起 1 次', async () => {
  const source = 'first para\n\nsecond para\n\nthird para';
  const segments = parseMarkdownSegments(source);
  const fake = makeFakeTranslate({ failTexts: ['second para'] });
  const results = await translateJobs(collectJobs(segments), { translate: fake.translate, concurrency: 3 });
  const count = (text) => fake.calls.filter((c) => c === text).length;
  assert.equal(count('first para'), 1, '成功块只发起 1 次');
  assert.equal(count('second para'), 2, '失败块应重试恰好 1 次(共 2 次发起)');
  assert.equal(count('third para'), 1, '成功块只发起 1 次');
  assert.equal(results.size, 2, '重试仍失败,不进结果表');
});

test('渐进事件:每块终态回调带索引与结果,重试仍失败给 failed(含失败原因),供适配层刷新快照', async () => {
  const source = 'first para\n\nsecond para\n\nthird para';
  const segments = parseMarkdownSegments(source);
  const fake = makeFakeTranslate({ failTexts: ['second para'] });
  const events = [];
  await translateJobs(collectJobs(segments), {
    translate: fake.translate,
    concurrency: 3,
    onBlockResult: (index, result) => {
      events.push([index, result]);
    },
  });
  // 段索引:0=first(成功), 2=second(重试仍失败), 4=third(成功)
  assert.equal(events.length, 3);
  const byIndex = new Map(events);
  assert.deepEqual(byIndex.get(0), { kind: 'translated', translated: '[译]first para' });
  assert.equal(byIndex.get(2).kind, 'failed', '重试仍失败的块应给 failed 事件');
  assert.match(String(byIndex.get(2).error), /模拟翻译失败/, 'failed 事件应带失败原因');
  assert.deepEqual(byIndex.get(4), { kind: 'translated', translated: '[译]third para' });
});

test('重试成功:首次失败的块重试后算成功,进结果表且事件为 translated', async () => {
  const source = 'flaky para\n\nnormal para';
  const segments = parseMarkdownSegments(source);
  // flaky 首次失败,重试(第 2 次发起)成功
  const fake = makeFakeTranslate({ failOnceTexts: ['flaky para'] });
  const events = [];
  const results = await translateJobs(collectJobs(segments), {
    translate: fake.translate,
    concurrency: 2,
    onBlockResult: (index, result) => {
      events.push([index, result]);
    },
  });
  // 段索引:0=flaky(重试成功), 2=normal(直接成功)
  assert.equal(results.get(0), '[译]flaky para', '重试成功的块应进结果表');
  const byIndex = new Map(events);
  assert.deepEqual(byIndex.get(0), { kind: 'translated', translated: '[译]flaky para' });
  assert.deepEqual(byIndex.get(2), { kind: 'translated', translated: '[译]normal para' });
  assert.equal(fake.calls.filter((c) => c === 'flaky para').length, 2, '重试是第二次发起');
});

test('渐进回调顺序:串行时事件按块顺序到达,适配层可据此逐块刷新', async () => {
  const source = 'one para\n\ntwo para\n\nthree para';
  const segments = parseMarkdownSegments(source);
  const fake = makeFakeTranslate();
  const order = [];
  await translateJobs(collectJobs(segments), {
    translate: fake.translate,
    concurrency: 1,
    onBlockResult: (index) => {
      order.push(index);
    },
  });
  // 段索引:0=one, 2=two, 4=three;串行下按序终态
  assert.deepEqual(order, [0, 2, 4]);
});

test('concurrency 不小于 1:配置 0 时退化为串行而不是死等', async () => {
  const segments = parseMarkdownSegments('only para');
  const fake = makeFakeTranslate();
  const results = await translateJobs(collectJobs(segments), { translate: fake.translate, concurrency: 0 });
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

test('任务停止后不再发起新块请求:在途请求不中断,其结果照常返回(结果进缓存无害)', async () => {
  const jobs = [0, 1, 2, 3].map((i) => ({ index: i, text: `para ${i}` }));
  let stopped = false;
  const calls = [];
  const translate = async (text) => {
    calls.push(text);
    if (calls.length === 1) {
      stopped = true; // 第一块发起即停止(预览关闭)
      await new Promise((r) => setTimeout(r, 10)); // 模拟在途(无法中断)
    }
    return `[译]${text}`;
  };
  const results = await translateJobs(jobs, {
    translate,
    concurrency: 1,
    shouldContinue: () => !stopped,
  });
  assert.deepEqual(calls, ['para 0'], '停止后其余块不应再发起');
  assert.equal(results.get(0), '[译]para 0', '在途请求自然结束,结果照常进返回表');
});

test('任务停止后失败重试也不发起:该块只发起 1 次,直接退出', async () => {
  let stopped = false;
  const calls = [];
  const translate = async (text) => {
    calls.push(text);
    await new Promise((r) => setTimeout(r, 5));
    stopped = true; // 在途请求失败瞬间,预览已关
    throw new Error('模拟失败');
  };
  const results = await translateJobs([{ index: 0, text: 'flaky para' }], {
    translate,
    concurrency: 1,
    shouldContinue: () => !stopped,
  });
  assert.equal(calls.length, 1, '停止后重试(也是新请求)不应再发起');
  assert.equal(results.size, 0, '未终态完成的块不进结果表');
});

test('translateJobs 只翻传入的任务集:补翻场景只发起失败块的文本', async () => {
  const jobs = [
    { index: 2, text: 'second para' },
    { index: 4, text: 'third para' },
  ];
  const fake = makeFakeTranslate();
  const results = await translateJobs(jobs, { translate: fake.translate, concurrency: 2 });
  assert.deepEqual(fake.calls, ['second para', 'third para'], '只发起传入的失败块');
  assert.equal(results.get(2), '[译]second para');
  assert.equal(results.get(4), '[译]third para');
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
  const results = await translateJobs(collectJobs(segments), {
    translate: prefixEachLine('[译]'),
    concurrency: 4,
  });
  // translateJobs 返回成功译文表,适配层以 BlockState 三态表组装快照(与 T3 口径一致)
  const blocks = new Map(
    [...results].map(([index, translated]) => [index, { state: 'translated', translated }]),
  );
  const snapshot = buildSnapshot(segments, blocks);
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
