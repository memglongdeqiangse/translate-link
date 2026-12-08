/**
 * 译文快照组装(纯函数,不依赖 vscode,便于单测)。
 *
 * 给定段序列与各可翻译块的译文,组装虚拟译文文档的全文快照:
 * - 结构保护段原样保留;
 * - 可翻译块有译文时回填译文(纯译文形态),无译文(未翻/失败)时保留原文占位。
 */
import type { LinePart, MdSegment } from './segments.js';

/** 组装快照。translations 键为段在 segments 中的索引,值为该块译文。 */
export function buildSnapshot(
  segments: readonly MdSegment[],
  translations: ReadonlyMap<number, string>,
): string {
  const parts: string[] = [];
  segments.forEach((segment, index) => {
    if (segment.kind === 'protected') {
      parts.push(segment.text);
      return;
    }
    const translated = translations.get(index);
    parts.push(translated === undefined ? joinOriginal(segment.lines) : joinTranslated(segment.lines, translated));
  });
  return parts.join('\n');
}

/** 未翻/失败块:逐行前缀 + 内容原样拼回。 */
function joinOriginal(lines: readonly LinePart[]): string {
  return lines.map((l) => l.prefix + l.content).join('\n');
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
