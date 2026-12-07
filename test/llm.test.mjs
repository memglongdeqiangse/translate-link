import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSystemPrompt, parseChatCompletion } from '../out/providers/llm.js';

// OpenAI 兼容 Chat Completions 正常响应的完整字段形状（fixture，不打真网络）
const OK_JSON =
  '{"id":"chatcmpl-abc123","object":"chat.completion","created":1733500000,"model":"gpt-4o-mini",' +
  '"choices":[{"index":0,"message":{"role":"assistant","content":"Hello World"},"finish_reason":"stop"}],' +
  '"usage":{"prompt_tokens":12,"completion_tokens":4,"total_tokens":16}}';

function okBody() {
  return JSON.parse(OK_JSON);
}

test('解析正常响应：content 译文、不填检测语言、provider 名', () => {
  const r = parseChatCompletion(okBody());
  assert.equal(r.translated, 'Hello World');
  assert.equal(r.detectedFrom, undefined);
  assert.equal(r.provider, 'llm');
});

test('译文取 content.trim()，去掉首尾空白', () => {
  const raw = okBody();
  raw.choices[0].message.content = '\n  Hello World \n';
  assert.equal(parseChatCompletion(raw).translated, 'Hello World');
});

test('content 为空字符串时报模型未返回译文', () => {
  const raw = okBody();
  raw.choices[0].message.content = '';
  assert.throws(() => parseChatCompletion(raw), /未返回译文/);
});

test('content 为纯空白时报模型未返回译文', () => {
  const raw = okBody();
  raw.choices[0].message.content = ' \n\t';
  assert.throws(() => parseChatCompletion(raw), /未返回译文/);
});

test('缺少 choices 报模型未返回译文', () => {
  const raw = okBody();
  delete raw.choices;
  assert.throws(() => parseChatCompletion(raw), /缺少 choices/);
});

test('choices 为空数组报模型未返回译文', () => {
  const raw = okBody();
  raw.choices = [];
  assert.throws(() => parseChatCompletion(raw), /缺少 choices/);
});

test('choices[0] 缺 message 报模型未返回译文', () => {
  const raw = okBody();
  delete raw.choices[0].message;
  assert.throws(() => parseChatCompletion(raw), /缺少 message/);
});

test('顶层不是对象报格式异常', () => {
  assert.throws(() => parseChatCompletion('ok'), /格式异常/);
  assert.throws(() => parseChatCompletion(null), /格式异常/);
});

test('系统提示：from 为 auto 时写自动检测源语言', () => {
  const p = buildSystemPrompt('auto', 'en');
  assert.match(p, /自动检测源语言/);
  assert.match(p, /翻译成 en/);
  assert.match(p, /只输出译文本身/);
});

test('系统提示：指定 from 时写入源语言代码', () => {
  const p = buildSystemPrompt('zh-CN', 'en');
  assert.match(p, /从 zh-CN 翻译成 en/);
  assert.doesNotMatch(p, /auto/);
});
