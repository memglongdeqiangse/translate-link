/**
 * Hover 翻译的目标判定（回退链），纯逻辑、不依赖 vscode，便于单测。
 *
 * 回退链（命中即短路）：
 * 1. 非空选区且包含悬停位置 → 翻选区文本（选区门控的唯一出口）；
 * 2. 仅当 selectionOnly = false → 悬停位置所在词（getWordRangeAtPosition）。
 *
 * selectionOnly = true（默认，选区门控）时只有第一环生效：
 * 双击选词/拖选后悬停才触发，鼠标扫过代码不会发起 LLM 调用。
 */

export interface HoverPosition {
  readonly line: number;
  readonly character: number;
}

export interface HoverRange {
  readonly start: HoverPosition;
  readonly end: HoverPosition;
}

export interface HoverTarget {
  readonly range: HoverRange;
  readonly text: string;
}

/** 选区形状。vscode.Selection 结构兼容（只用 start/end）。 */
export interface HoverSelection {
  readonly start: HoverPosition;
  readonly end: HoverPosition;
}

/**
 * 最小文档接口。vscode.TextDocument 结构兼容：
 * getText(range) / getWordRangeAtPosition(position)。
 */
export interface HoverDocument {
  getText(range: HoverRange): string;
  getWordRangeAtPosition(position: HoverPosition): HoverRange | undefined;
}

function posEqual(a: HoverPosition, b: HoverPosition): boolean {
  return a.line === b.line && a.character === b.character;
}

function posBefore(a: HoverPosition, b: HoverPosition): boolean {
  return a.line < b.line || (a.line === b.line && a.character < b.character);
}

function contains(range: HoverRange, pos: HoverPosition): boolean {
  return (
    (posBefore(range.start, pos) || posEqual(range.start, pos)) &&
    (posBefore(pos, range.end) || posEqual(pos, range.end))
  );
}

/** 回退链判定：返回本次悬停要翻译的文本与范围，不可翻译返回 null。 */
export function getHoverTarget(
  doc: HoverDocument,
  position: HoverPosition,
  selections: readonly HoverSelection[],
  opts: { readonly selectionOnly: boolean },
): HoverTarget | null {
  // 第一环：非空选区且包含悬停位置
  for (const sel of selections) {
    if (posEqual(sel.start, sel.end)) {
      continue; // 空选区（单击光标）不算
    }
    if (!contains(sel, position)) {
      continue; // 有选区，但鼠标不在选区内：门控不通过，也轮不到下一环
    }
    const text = doc.getText(sel).trim();
    if (text.length === 0) {
      continue; // 纯空白选区，尝试下一个选区（多光标场景）
    }
    return { range: sel, text };
  }
  if (opts.selectionOnly) {
    return null; // 选区门控：无可用选区不翻译
  }
  // 第二环：悬停位置所在词
  const word = doc.getWordRangeAtPosition(position);
  if (word === undefined) {
    return null;
  }
  const text = doc.getText(word).trim();
  return text.length > 0 ? { range: word, text } : null;
}
