import * as vscode from 'vscode';

/** 从编辑器提取的待翻译文本：范围 + 文本（翻译与替换共用同一范围）。 */
export interface TranslatableSelection {
  readonly range: vscode.Range;
  readonly text: string;
}

/**
 * 取要翻译的文本：
 * 1. 优先选中文本（非空选区）；
 * 2. 无选中时取光标所在词（wordRangeAtPosition）；
 * 3. 都没有、或范围内容 trim 后为空，返回 null。
 */
export function getTranslatableSelection(editor: vscode.TextEditor): TranslatableSelection | null {
  const sel = editor.selection;
  const range = sel.isEmpty
    ? (editor.document.getWordRangeAtPosition(sel.active) ?? null)
    : new vscode.Range(sel.start, sel.end);
  if (range === null) {
    return null;
  }
  const text = editor.document.getText(range).trim();
  return text.length > 0 ? { range, text } : null;
}
