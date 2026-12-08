import test from 'node:test';
import assert from 'node:assert/strict';
import { getHoverTarget } from '../out/hoverTarget.js';

/**
 * 假文档：行数组 + 简易分词（连续 \w 字符为一个词），
 * 结构与 vscode.TextDocument 的 getText / getWordRangeAtPosition 兼容。
 */
function makeDoc(lines) {
  return {
    getText: (r) => {
      if (r.start.line === r.end.line) {
        return (lines[r.start.line] ?? '').slice(r.start.character, r.end.character);
      }
      const parts = [(lines[r.start.line] ?? '').slice(r.start.character)];
      for (let l = r.start.line + 1; l < r.end.line; l += 1) {
        parts.push(lines[l] ?? '');
      }
      parts.push((lines[r.end.line] ?? '').slice(0, r.end.character));
      return parts.join('\n');
    },
    getWordRangeAtPosition: (pos) => {
      const line = lines[pos.line] ?? '';
      let s = pos.character;
      let e = pos.character;
      while (s > 0 && /\w/.test(line[s - 1])) s -= 1;
      while (e < line.length && /\w/.test(line[e])) e += 1;
      return s === e
        ? undefined
        : { start: { line: pos.line, character: s }, end: { line: pos.line, character: e } };
    },
  };
}

const pos = (line, character) => ({ line, character });
const range = (sl, sc, el, ec) => ({ start: pos(sl, sc), end: pos(el, ec) });

test('选区包含悬停位置：翻选区文本（门控第一环）', () => {
  const doc = makeDoc(['hello world']);
  const sel = range(0, 0, 0, 5);
  const t = getHoverTarget(doc, pos(0, 2), [sel], { selectionOnly: true });
  assert.deepEqual(t, { range: sel, text: 'hello' });
});

test('多行选区：取整段文本', () => {
  const doc = makeDoc(['first', 'second']);
  const sel = range(0, 0, 1, 6);
  const t = getHoverTarget(doc, pos(1, 0), [sel], { selectionOnly: true });
  assert.equal(t.text, 'first\nsecond');
});

test('选区不含悬停位置 + selectionOnly：返回 null（门控挡住）', () => {
  const doc = makeDoc(['hello world']);
  const sel = range(0, 0, 0, 5);
  // 鼠标悬停在选区之外（word 'world' 上）
  assert.equal(getHoverTarget(doc, pos(0, 8), [sel], { selectionOnly: true }), null);
});

test('无选区 + selectionOnly：返回 null（鼠标扫过不触发）', () => {
  const doc = makeDoc(['hello world']);
  assert.equal(getHoverTarget(doc, pos(0, 2), [], { selectionOnly: true }), null);
});

test('空选区（单击光标）不算选区，门控挡住', () => {
  const doc = makeDoc(['hello world']);
  const caret = range(0, 2, 0, 2);
  assert.equal(getHoverTarget(doc, pos(0, 2), [caret], { selectionOnly: true }), null);
});

test('selectionOnly 关闭：回退第二环，翻悬停位置的词', () => {
  const doc = makeDoc(['hello world']);
  const t = getHoverTarget(doc, pos(0, 8), [], { selectionOnly: false });
  assert.deepEqual(t, { range: range(0, 6, 0, 11), text: 'world' });
});

test('selectionOnly 关闭 + 悬停在空白处：无词返回 null', () => {
  const doc = makeDoc(['hello   world']);
  // 位置 6 是空格
  assert.equal(getHoverTarget(doc, pos(0, 6), [], { selectionOnly: false }), null);
});

test('选区不在悬停位置：即使关闭门控也用光标词（选区不抢道）', () => {
  const doc = makeDoc(['hello world']);
  const sel = range(0, 0, 0, 5);
  const t = getHoverTarget(doc, pos(0, 8), [sel], { selectionOnly: false });
  assert.deepEqual(t, { range: range(0, 6, 0, 11), text: 'world' });
});

test('纯空白选区跳过：多选区时取下一个包含悬停位置的', () => {
  const doc = makeDoc(['aaa', '   ', 'ccc']);
  const blank = range(1, 0, 1, 3); // 纯空白
  const good = range(2, 0, 2, 3);
  const t = getHoverTarget(doc, pos(2, 1), [blank, good], { selectionOnly: true });
  assert.deepEqual(t, { range: good, text: 'ccc' });
});
