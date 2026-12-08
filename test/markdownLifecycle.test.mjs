import test from 'node:test';
import assert from 'node:assert/strict';
import { PreviewLifecycles, collectFailedJobs } from '../out/markdown/lifecycle.js';

/**
 * 预览生命周期状态机(纯逻辑)单测:命令幂等判断、预览标签关闭归属判定、
 * 失败块补翻收集。断言外部可见行为,不依赖 vscode。
 * (关 tab 后任务的停发与在途回调丢弃由调度会话实现,见 markdownFollow.test.mjs。)
 */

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
