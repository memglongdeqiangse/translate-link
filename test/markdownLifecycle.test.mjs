import test from 'node:test';
import assert from 'node:assert/strict';
import { PreviewLifecycles, collectFailedJobs } from '../out/markdown/lifecycle.js';
import { translateJobs } from '../out/markdown/translate.js';

/**
 * 预览生命周期状态机(纯逻辑)单测:命令幂等判断、关 tab 停任务(代次失效)、
 * 失败块补翻收集。断言外部可见行为,不依赖 vscode。
 */

test('关 tab 停任务:guardTask 包装的 shouldContinue 在 close 后为 false,重开后也不复活', () => {
  const lc = new PreviewLifecycles();
  const key = 'translate-link-md:///a.md?src';
  lc.open(key);
  const guarded = lc.guardTask(key, { translate: (t) => Promise.resolve(t), concurrency: 1 });
  assert.equal(guarded.shouldContinue?.(), true, '预览开着时应放行');

  lc.close(key);
  assert.equal(guarded.shouldContinue?.(), false, '关 tab 后应停止发起新块请求');

  // 用户重开同一文档的预览:分配新代次,旧任务句柄不得复活(在途旧任务继续作废)
  lc.open(key);
  assert.equal(guarded.shouldContinue?.(), false, '关闭后重开,旧句柄仍应失效');
});

test('关 tab 停任务:预览关闭后的块终态回调整体丢弃(不更新状态、不 fire)', () => {
  const lc = new PreviewLifecycles();
  const key = 'translate-link-md:///a.md?src';
  lc.open(key);
  const results = [];
  const guarded = lc.guardTask(key, {
    translate: (t) => Promise.resolve(t),
    concurrency: 1,
    onBlockResult: (index, result) => {
      results.push([index, result]);
    },
  });

  lc.close(key); // 在途请求尚未 settle 时预览已关:结果到达即丢弃
  guarded.onBlockResult?.(0, { kind: 'translated', translated: 'x' });
  assert.deepEqual(results, [], '过期回调整体丢弃');

  // 关闭后重开(新代次):旧句柄仍失效,新任务的句柄才透传
  lc.open(key);
  guarded.onBlockResult?.(1, { kind: 'failed', error: new Error('x'), text: 'y' });
  assert.deepEqual(results, [], '重开后旧句柄的回调仍应丢弃');
  const fresh = lc.guardTask(key, {
    translate: (t) => Promise.resolve(t),
    concurrency: 1,
    onBlockResult: (index, result) => {
      results.push([index, result]);
    },
  });
  fresh.onBlockResult?.(2, { kind: 'failed', error: new Error('x'), text: 'y' });
  assert.equal(results.length, 1, '当前代次的新任务回调应透传');
});

test('collectFailedJobs:只收集 failed 块的段索引与送翻文本,成功/翻译中块不动', () => {
  const blocks = new Map([
    [0, { state: 'translated', translated: '已译' }],
    [2, { state: 'failed', text: 'second para' }],
    [4, { state: 'failed', text: 'third para' }],
    [5, { state: 'pending' }],
  ]);
  assert.deepEqual(collectFailedJobs(blocks), [
    { index: 2, text: 'second para' },
    { index: 4, text: 'third para' },
  ]);
  assert.deepEqual(collectFailedJobs(new Map()), []);
});

test('关 tab 停任务全链路:guardTask 包装的 translateJobs 停发新块、丢弃在途回调', async () => {
  const lc = new PreviewLifecycles();
  const key = 'translate-link-md:///a.md?src';
  lc.open(key);
  const jobs = [0, 1, 2, 3].map((i) => ({ index: i, text: `para ${i}` }));
  const calls = [];
  const events = [];
  const translate = async (text) => {
    calls.push(text);
    await new Promise((r) => setTimeout(r, 5));
    if (calls.length === 1) {
      lc.close(key); // 第一块在途时用户关闭预览标签
    }
    return `[译]${text}`;
  };
  const results = await translateJobs(
    jobs,
    lc.guardTask(key, {
      translate,
      concurrency: 1,
      onBlockResult: (index, result) => {
        events.push([index, result]);
      },
    }),
  );
  assert.deepEqual(calls, ['para 0'], '只有已在途的第一块发起,其余块停发');
  assert.deepEqual(events, [], '在途块 settle 后的回调整体丢弃(不更新状态、不 fire)');
  assert.equal(results.get(0), '[译]para 0', '在途请求不被中断,结果照常返回(进缓存无害)');
});

test('预览 tab 关闭决策:登记过 label 的文档按 label 配对停止,label 未匹配的登记不动', () => {
  const lc = new PreviewLifecycles();
  const keyA = 'translate-link-md:///a/one.md?src';
  const keyB = 'translate-link-md:///b/two.md?src';
  lc.open(keyA);
  lc.noteTabLabel(keyA, '[Preview] one.md');
  lc.open(keyB);
  lc.noteTabLabel(keyB, '[Preview] two.md');

  // 用户关掉 one.md 的预览(还有别的 markdown 预览开着,计数非 0)
  const doomed = lc.onPreviewTabsClosed(['[Preview] one.md'], 1);
  assert.deepEqual(doomed, [keyA], '只有 label 匹配的登记应停止');
  assert.equal(lc.isOpen(keyA), false, '关闭的登记应撤销');
  assert.equal(lc.isOpen(keyB), true, '无关登记不受扰');
});

test('预览 tab 关闭决策:同名 label 按数量配对,只停被关的那个', () => {
  const lc = new PreviewLifecycles();
  const keyA = 'translate-link-md:///a/same.md?src';
  const keyB = 'translate-link-md:///b/same.md?src';
  lc.open(keyA);
  lc.noteTabLabel(keyA, '[Preview] same.md');
  lc.open(keyB);
  lc.noteTabLabel(keyB, '[Preview] same.md');

  // 关掉一个 same.md 预览(还剩一个):只停一个登记,剩谁由配对顺序决定,数量守恒
  const doomed = lc.onPreviewTabsClosed(['[Preview] same.md'], 1);
  assert.equal(doomed.length, 1, '只应停止一个登记');
  assert.equal(lc.isOpen(doomed[0]), false);
  const survivor = doomed[0] === keyA ? keyB : keyA;
  assert.equal(lc.isOpen(survivor), true, '另一个登记应保留');
});

test('预览 tab 关闭决策:全部预览 tab 关光时,label 未登记的也一并停止(兜底)', () => {
  const lc = new PreviewLifecycles();
  const keyA = 'translate-link-md:///a/one.md?src'; // 登记了 label
  const keyB = 'translate-link-md:///b/two.md?src'; // 没抓到 label(打开后 tab 异步未现)
  lc.open(keyA);
  lc.noteTabLabel(keyA, '[Preview] one.md');
  lc.open(keyB);

  // 关光所有 markdown 预览(计数 0):one 按配对停,two 走兜底也停
  const doomed = lc.onPreviewTabsClosed(['[Preview] one.md'], 0);
  assert.deepEqual([...doomed].sort(), [keyA, keyB].sort(), '预览全部关光时登记应全停');
  assert.equal(lc.isOpen(keyA), false);
  assert.equal(lc.isOpen(keyB), false);
});

test('预览 tab 关闭决策:关的是别人家的 markdown 预览,我们的登记不受扰', () => {
  const lc = new PreviewLifecycles();
  const keyA = 'translate-link-md:///a/one.md?src';
  lc.open(keyA);
  lc.noteTabLabel(keyA, '[Preview] one.md');

  // 用户自己打开的普通 markdown 预览被关(label 与登记的不一致,且仍有预览 tab 存在)
  const doomed = lc.onPreviewTabsClosed(['[Preview] readme.md'], 3);
  assert.deepEqual(doomed, [], '无关预览关闭不应停我们的任务');
  assert.equal(lc.isOpen(keyA), true);
});

test('命令幂等判断:首开 first-open,重复执行 already-open,关闭后再开又 first-open', () => {
  const lc = new PreviewLifecycles();
  const key = 'translate-link-md:///a.md?src';
  assert.equal(lc.open(key), 'first-open');
  assert.equal(lc.open(key), 'already-open');
  assert.equal(lc.open(key), 'already-open');
  assert.equal(lc.close(key), true);
  assert.equal(lc.open(key), 'first-open');
  assert.equal(lc.open(key), 'already-open');
});
