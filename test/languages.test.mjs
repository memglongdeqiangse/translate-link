import test from 'node:test';
import assert from 'node:assert/strict';
import { languageLabel, languageShort, languages } from '../out/languages.js';

test('语言表至少 12 种，代码不重复', () => {
  assert.ok(languages.length >= 12);
  const codes = new Set(languages.map((l) => l.code));
  assert.equal(codes.size, languages.length);
});

test('每个条目的代码、显示名、短名都非空', () => {
  for (const l of languages) {
    assert.match(l.code, /^[a-z]{2}(-[A-Za-z]{2})?$/, `代码格式不对: ${l.code}`);
    assert.ok(l.label.length > 0, `label 为空: ${l.code}`);
    assert.ok(l.short.length > 0, `short 为空: ${l.code}`);
  }
});

test('规格要求的语言都在表内', () => {
  for (const code of ['en', 'zh-CN', 'zh-TW', 'ja', 'ko', 'fr', 'de', 'es', 'ru', 'pt', 'it', 'ar']) {
    assert.ok(languages.some((l) => l.code === code), `缺少语言: ${code}`);
  }
});

test('languageLabel：已知查表，auto 显示自动检测，未知原样返回', () => {
  assert.equal(languageLabel('en'), '英语');
  assert.equal(languageLabel('zh-CN'), '简体中文');
  assert.equal(languageLabel('auto'), '自动检测');
  assert.equal(languageLabel('xx'), 'xx');
});

test('languageShort：已知查表，未知返回大写代码', () => {
  assert.equal(languageShort('en'), 'EN');
  assert.equal(languageShort('zh-CN'), '中');
  assert.equal(languageShort('xx'), 'XX');
});
