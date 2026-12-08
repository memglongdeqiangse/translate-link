import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMarkdownSegments } from '../out/markdown/segments.js';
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
