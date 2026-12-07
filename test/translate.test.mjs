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
