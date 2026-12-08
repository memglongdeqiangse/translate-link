import test from 'node:test';
import assert from 'node:assert/strict';
import { SingleFlightCache } from '../out/cache.js';

/** 手动控制 resolve 时机的 deferred，用于制造并发窗口。 */
function deferred() {
  let resolve;
  let reject;
  const p = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { p, resolve, reject };
}

test('单飞：并发同 key 只 load 一次，共享结果', async () => {
  const gate = deferred();
  let loads = 0;
  const cache = new SingleFlightCache(8);
  const load = () => {
    loads += 1;
    return gate.p;
  };
  const p1 = cache.getOrLoad('k', load);
  const p2 = cache.getOrLoad('k', load);
  gate.resolve(42);
  assert.equal(await p1, 42);
  assert.equal(await p2, 42);
  assert.equal(loads, 1);
});

test('命中缓存：第二次同 key 不再 load', async () => {
  let loads = 0;
  const cache = new SingleFlightCache(8);
  const load = () => {
    loads += 1;
    return Promise.resolve('译文');
  };
  assert.equal(await cache.getOrLoad('k', load), '译文');
  assert.equal(await cache.getOrLoad('k', load), '译文');
  assert.equal(loads, 1);
});

test('失败不缓存：reject 后下次触发重新 load', async () => {
  const gate = deferred();
  let loads = 0;
  const cache = new SingleFlightCache(8);
  const fail = () => {
    loads += 1;
    return gate.p;
  };
  const p = cache.getOrLoad('k', fail);
  gate.reject(new Error('网络错误'));
  await assert.rejects(p, /网络错误/);
  await cache.getOrLoad('k', () => {
    loads += 1;
    return Promise.resolve('重试成功');
  });
  assert.equal(loads, 2);
});

test('LRU：容量满时淘汰最久未使用的条目', async () => {
  const cache = new SingleFlightCache(2);
  const loader = (v) => () => Promise.resolve(v);
  await cache.getOrLoad('a', loader('A'));
  await cache.getOrLoad('b', loader('B'));
  await cache.getOrLoad('c', loader('C')); // a 最旧，被淘汰
  let reloaded = false;
  const a = await cache.getOrLoad('a', () => {
    reloaded = true;
    return Promise.resolve('A');
  });
  assert.equal(a, 'A');
  assert.equal(reloaded, true); // a 已被淘汰，需重新 load
  // b 在上次操作中变为最旧，c 仍新鲜
  const c = await cache.getOrLoad('c', () => Promise.resolve('不应触发'));
  assert.equal(c, 'C');
});

test('LRU：命中会刷新热度，避免被淘汰', async () => {
  const cache = new SingleFlightCache(2);
  const loader = (v) => () => Promise.resolve(v);
  await cache.getOrLoad('a', loader('A'));
  await cache.getOrLoad('b', loader('B'));
  await cache.getOrLoad('a', () => Promise.resolve('不应触发')); // 命中刷新 a
  await cache.getOrLoad('c', loader('C')); // b 变为最旧，被淘汰
  const a = await cache.getOrLoad('a', () => Promise.resolve('不应触发'));
  assert.equal(a, 'A');
});

test('共享失败后：in-flight 清理干净，下一轮请求正常重新发起', async () => {
  const gate = deferred();
  let loads = 0;
  const cache = new SingleFlightCache(8);
  const load = () => {
    loads += 1;
    return gate.p;
  };
  const p1 = cache.getOrLoad('k', load);
  const p2 = cache.getOrLoad('k', load); // 共享同一次失败
  gate.reject(new Error('boom'));
  await assert.rejects(p1, /boom/);
  await assert.rejects(p2, /boom/);
  assert.equal(loads, 1);
  // 失败不进缓存，且 in-flight 已清理：第三次正常重新 load
  const p3 = await cache.getOrLoad('k', () => {
    loads += 1;
    return Promise.resolve('ok');
  });
  assert.equal(p3, 'ok');
  assert.equal(loads, 2);
});
