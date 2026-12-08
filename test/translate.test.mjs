import test from 'node:test';
import assert from 'node:assert/strict';
import { createLlmProvider } from '../out/providers/llm.js';

// 用可替换的 mock fetch 驱动 translate() 全链路，断言用户可观察行为：
// 请求形状（URL/头/body）与返回的译文，不打真网络。
const OK_BODY = {
  choices: [{ index: 0, message: { role: 'assistant', content: '你好，世界' }, finish_reason: 'stop' }],
};

function stubFetch(calls, body = OK_BODY, status = 200) {
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  return () => {
    globalThis.fetch = original;
  };
}

const BASE_DEPS = {
  getBaseUrl: () => 'https://api.example.com/v1',
  getModel: () => 'test-model',
};

test('无 key 时也能发请求（Ollama 等本地服务），且不带 Authorization 头', async () => {
  const calls = [];
  const restore = stubFetch(calls);
  try {
    const provider = createLlmProvider({ ...BASE_DEPS, getApiKey: () => Promise.resolve(undefined) });
    const r = await provider.translate({ text: 'hello', from: 'auto', to: 'zh-CN' });
    assert.equal(r.translated, '你好，世界');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.example.com/v1/chat/completions');
    assert.equal('Authorization' in calls[0].init.headers, false);
  } finally {
    restore();
  }
});

test('有 key 时请求带 Bearer 头', async () => {
  const calls = [];
  const restore = stubFetch(calls);
  try {
    const provider = createLlmProvider({ ...BASE_DEPS, getApiKey: () => Promise.resolve('sk-test') });
    await provider.translate({ text: 'hello', from: 'auto', to: 'zh-CN' });
    assert.equal(calls[0].init.headers.Authorization, 'Bearer sk-test');
  } finally {
    restore();
  }
});

test('请求体形状：model、system+user 两条消息、temperature 0', async () => {
  const calls = [];
  const restore = stubFetch(calls);
  try {
    const provider = createLlmProvider({ ...BASE_DEPS, getApiKey: () => Promise.resolve('sk-test') });
    await provider.translate({ text: 'hello world', from: 'auto', to: 'zh-CN' });
    const body = JSON.parse(calls[0].init.body);
    assert.equal(body.model, 'test-model');
    assert.equal(body.temperature, 0);
    assert.deepEqual(
      body.messages.map((m) => m.role),
      ['system', 'user'],
    );
    assert.equal(body.messages[1].content, 'hello world');
    assert.match(body.messages[0].content, /自动检测源语言/);
  } finally {
    restore();
  }
});

test('默认带禁思考参数：enable_thinking false + reasoning_effort none（推理模型关思考降延迟）', async () => {
  const calls = [];
  const restore = stubFetch(calls);
  try {
    const provider = createLlmProvider({ ...BASE_DEPS, getApiKey: () => Promise.resolve('sk-test') });
    await provider.translate({ text: 'hello', from: 'auto', to: 'zh-CN' });
    const body = JSON.parse(calls[0].init.body);
    assert.equal(body.enable_thinking, false);
    assert.equal(body.reasoning_effort, 'none');
  } finally {
    restore();
  }
});

/** 按序返回多个响应的 fetch stub（模拟「先 400 后 200」的降级重试）。 */
function stubFetchSeq(calls, responses) {
  const original = globalThis.fetch;
  let i = 0;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    const r = responses[Math.min(i, responses.length - 1)];
    i += 1;
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body };
  };
  return () => {
    globalThis.fetch = original;
  };
}

test('严格网关 400：自动去掉禁思考参数重试一次并成功', async () => {
  const calls = [];
  const restore = stubFetchSeq(calls, [
    { status: 400, body: { error: { message: "Unrecognized request argument: 'enable_thinking'" } } },
    { status: 200, body: OK_BODY },
  ]);
  try {
    const provider = createLlmProvider({ ...BASE_DEPS, getApiKey: () => Promise.resolve('sk-test') });
    const r = await provider.translate({ text: 'hello', from: 'auto', to: 'zh-CN' });
    assert.equal(r.translated, '你好，世界');
    assert.equal(calls.length, 2); // 重试恰好一次
    const first = JSON.parse(calls[0].init.body);
    const second = JSON.parse(calls[1].init.body);
    assert.equal(first.enable_thinking, false); // 首次带禁思考参数
    assert.equal('enable_thinking' in second, false); // 重试去掉
    assert.equal('reasoning_effort' in second, false);
  } finally {
    restore();
  }
});

test('重试仍 400：抛 HTTP 400 错误，不再循环', async () => {
  const calls = [];
  const restore = stubFetchSeq(calls, [
    { status: 400, body: { error: { message: 'bad request' } } },
    { status: 400, body: { error: { message: 'bad request' } } },
  ]);
  try {
    const provider = createLlmProvider({ ...BASE_DEPS, getApiKey: () => Promise.resolve('sk-test') });
    await assert.rejects(
      () => provider.translate({ text: 'hello', from: 'auto', to: 'zh-CN' }),
      /HTTP 400/,
    );
    assert.equal(calls.length, 2);
  } finally {
    restore();
  }
});

test('baseUrl 末尾斜杠容错：只拼一个 /chat/completions', async () => {
  const calls = [];
  const restore = stubFetch(calls);
  try {
    const provider = createLlmProvider({
      getBaseUrl: () => 'https://api.example.com/v1///',
      getModel: () => 'test-model',
      getApiKey: () => Promise.resolve('sk-test'),
    });
    await provider.translate({ text: 'hello', from: 'en', to: 'zh-CN' });
    assert.equal(calls[0].url, 'https://api.example.com/v1/chat/completions');
  } finally {
    restore();
  }
});

test('HTTP 401 时抛带引导的具体错误', async () => {
  const restore = stubFetch([], { error: { message: 'bad key' } }, 401);
  try {
    const provider = createLlmProvider({ ...BASE_DEPS, getApiKey: () => Promise.resolve('sk-bad') });
    await assert.rejects(
      () => provider.translate({ text: 'hello', from: 'auto', to: 'zh-CN' }),
      /API Key 无效或无权限/,
    );
  } finally {
    restore();
  }
});

test('HTTP 429 时抛频率/额度错误', async () => {
  const restore = stubFetch([], { error: { message: 'rate limited' } }, 429);
  try {
    const provider = createLlmProvider({ ...BASE_DEPS, getApiKey: () => Promise.resolve('sk-test') });
    await assert.rejects(
      () => provider.translate({ text: 'hello', from: 'auto', to: 'zh-CN' }),
      /过于频繁或额度不足/,
    );
  } finally {
    restore();
  }
});

test('请求超时：服务挂死时按超时毫秒报错，而不是无限等待', async () => {
  const original = globalThis.fetch;
  // 模拟挂死的服务：永不 resolve，仅在 abort 时 reject（贴近真实 fetch 行为）
  globalThis.fetch = (url, init) =>
    new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('This operation was aborted')));
    });
  try {
    const provider = createLlmProvider({
      ...BASE_DEPS,
      getApiKey: () => Promise.resolve('sk-test'),
      getTimeoutMs: () => 20,
    });
    await assert.rejects(
      () => provider.translate({ text: 'hello', from: 'auto', to: 'zh-CN' }),
      /秒内无响应（超时）/,
    );
  } finally {
    globalThis.fetch = original;
  }
});

test('正常请求不受超时机制影响：headers 超时定时器不泄漏误报', async () => {
  const calls = [];
  const restore = stubFetch(calls);
  try {
    const provider = createLlmProvider({
      ...BASE_DEPS,
      getApiKey: () => Promise.resolve('sk-test'),
      getTimeoutMs: () => 20,
    });
    const r = await provider.translate({ text: 'hello', from: 'auto', to: 'zh-CN' });
    assert.equal(r.translated, '你好，世界');
  } finally {
    restore();
  }
});
