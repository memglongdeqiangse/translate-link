/**
 * 译文快照组装(纯函数,不依赖 vscode,便于单测)。
 *
 * 给定段序列与各可翻译块的状态,组装虚拟译文文档的全文快照:
 * - 结构保护段原样保留;
 * - 可翻译块有译文时回填译文(纯译文形态);
 * - 翻译中(pending)块保留原文,每行行尾加 loading 转圈标记(样式随快照注入);
 * - 失败(重试后仍失败)块保留原文,每行行尾加 ⚠️ 警告标记。
 * 标记只加在可翻译块行尾——结构保护元素(代码块等)不加,用户才能区分
 * 「还没翻到」与「不翻」。
 */
import type { LinePart, MdSegment } from './segments.js';

/**
 * 可翻译块在快照中的呈现状态。
 * - pending:翻译中(含未发起、重试中),原文 + 行尾 loading 标记;
 * - translated:已译,回填译文;
 * - failed:自动重试后仍失败,原文 + 行尾警告标记;保留送翻文本供聚焦补翻重发。
 */
export type BlockState =
  | { readonly state: 'pending' }
  | { readonly state: 'translated'; readonly translated: string }
  | { readonly state: 'failed'; readonly text: string };

/** loading 转圈标记:空 span,样式由快照顶部注入的 <style> 画出。 */
export const LOADING_MARK = '<span class="tl-loading"></span>';

/** 失败警告标记:⚠️ + 主题色着色(结构保护段不加,与 loading 同理)。 */
export const WARNING_MARK = '<span class="tl-warning">⚠️</span>';

/**
 * 标记样式:随快照注入文档顶部。spinner 用主题色变量
 * --vscode-progressBar-background 画 CSS 边框(透明底 + 两条边着色 + 圆角 + 旋转)。
 */
const MARK_STYLE = `<style>
.tl-loading {
  display: inline-block;
  width: 0.75em;
  height: 0.75em;
  box-sizing: border-box;
  border: 0.1em solid transparent;
  border-top-color: var(--vscode-progressBar-background, #3794ff);
  border-left-color: var(--vscode-progressBar-background, #3794ff);
  border-radius: 50%;
  animation: tl-spin 0.8s linear infinite;
  vertical-align: -0.05em;
  margin-left: 0.35em;
}
@keyframes tl-spin {
  to {
    transform: rotate(360deg);
  }
}
.tl-warning {
  margin-left: 0.35em;
  color: var(--vscode-editorWarning-foreground, #f7c14c);
}
</style>`;

/** 组装快照。blocks 键为段在 segments 中的索引;无记录的可翻译块(如全空白,不送翻)原样保留。 */
export function buildSnapshot(
  segments: readonly MdSegment[],
  blocks: ReadonlyMap<number, BlockState>,
): string {
  const parts: string[] = [];
  let hasMarkedBlock = false;
  segments.forEach((segment, index) => {
    if (segment.kind === 'protected') {
      parts.push(segment.text);
      return;
    }
    const block = blocks.get(index);
    if (block === undefined) {
      // 无状态(不送翻的块):原文,无标记
      parts.push(joinOriginal(segment.lines));
    } else if (block.state === 'translated') {
      parts.push(joinTranslated(segment.lines, block.translated));
    } else {
      // pending:原文 + 行尾 loading;failed:原文 + 行尾警告。均为逐行行尾
      hasMarkedBlock = true;
      parts.push(joinOriginal(segment.lines, block.state === 'pending' ? LOADING_MARK : WARNING_MARK));
    }
  });
  // 样式随快照注入;全部块无标记时快照保持纯净(纯译文无杂质)
  if (hasMarkedBlock) {
    parts.unshift(MARK_STYLE);
  }
  return parts.join('\n');
}

/** 未翻/失败块:逐行前缀 + 内容(可选行尾标记)原样拼回。 */
function joinOriginal(lines: readonly LinePart[], mark = ''): string {
  return lines.map((l) => l.prefix + l.content + mark).join('\n');
}

/** 已翻块:译文回填(行数守恒时逐行回填前缀,否则按主导前缀重建)。 */
function joinTranslated(lines: readonly LinePart[], translated: string): string {
  const translatedLines = translated.split('\n');
  if (translatedLines.length === lines.length) {
    // 常规路径:译文行数与块内行数一致,逐行回填各自的结构前缀
    return translatedLines.map((t, i) => lines[i].prefix + t).join('\n');
  }
  // LLM 译文行数不守恒:按块内首个非空前缀重建,保持列表/引用等块级结构可读
  const dominant = lines.find((l) => l.prefix.trim().length > 0)?.prefix ?? '';
  return translatedLines.map((t) => dominant + t).join('\n');
}
