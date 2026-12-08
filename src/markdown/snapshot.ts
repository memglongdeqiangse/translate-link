/**
 * 译文快照组装(纯函数,不依赖 vscode,便于单测)。
 *
 * 给定段序列与各可翻译块的译文,组装虚拟译文文档的全文快照:
 * - 结构保护段原样保留;
 * - 可翻译块有译文时回填译文(纯译文形态),无译文(未翻/失败)时保留原文占位;
 * - 行内保护片段(行内代码、图片、链接 URL、粗/斜体标记等)在回填时
 *   原样插回译文中,只有可翻片段的位置被译文替换。
 */
import type { InlinePart, LinePart, MdSegment } from './segments.js';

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

/** 未翻/失败块:逐行前缀 + 行内片段原样拼回。 */
function joinOriginal(lines: readonly LinePart[]): string {
  return lines.map(joinLine).join('\n');
}

/** 已翻块:译文回填。 */
function joinTranslated(lines: readonly LinePart[], translated: string): string {
  const translatedLines = translated.split('\n');
  if (!hasInlineProtection(lines)) {
    // 无行内保护:每行恰好一个可翻片段(= 整行内容),按行回填
    if (translatedLines.length === lines.length) {
      // 常规路径:译文行数与块内行数一致,逐行回填各自的结构前缀
      return translatedLines.map((t, i) => lines[i].prefix + t).join('\n');
    }
    // LLM 译文行数不守恒:按块内首个非空前缀重建,保持列表/引用等块级结构可读
    const dominant = lines.find((l) => l.prefix.trim().length > 0)?.prefix ?? '';
    return translatedLines.map((t) => dominant + t).join('\n');
  }
  // 行内保护:译文行按序分配给可翻片段;不守恒时贪心分配(见 allocateTranslations)
  const flat = lines.flatMap((l) => l.parts);
  const count = flat.filter((p) => p.translatable).length;
  const assigned = allocateTranslations(translatedLines, count);
  let cursor = 0;
  return lines
    .map((line) => {
      const text = line.parts
        .map((p) => {
          if (!p.translatable) {
            return p.text;
          }
          const t = assigned[cursor];
          cursor += 1;
          return t === undefined ? p.text : fitSpacing(p.text, t);
        })
        .join('');
      return line.prefix + text;
    })
    .join('\n');
}

/**
 * 译文片段的排版保真:LLM 译文行通常不带原文片段的首尾空白,直接回填会与
 * 相邻的保护片段粘连(如 `使用`code`命令`)。原片段以空白开头/结尾而译文
 * 没有时补回该空白;只增不减,不破坏译文自带的空白。
 */
function fitSpacing(original: string, translated: string): string {
  let out = translated;
  const lead = /^\s*/.exec(original)?.[0] ?? '';
  if (lead !== '' && !/^\s/.test(out)) {
    out = lead + out;
  }
  const trail = /\s*$/.exec(original)?.[0] ?? '';
  if (trail !== '' && !/\s$/.test(out)) {
    out += trail;
  }
  return out;
}

/** 行内是否存在非空白的结构保护片段。 */
function hasInlineProtection(lines: readonly LinePart[]): boolean {
  return lines.some((l) => l.parts.some(isProtectedPart));
}

function isProtectedPart(part: InlinePart): boolean {
  return !part.translatable && part.text.trim().length > 0;
}

/**
 * 译文行分配给块内 count 个可翻片段:
 * - 行数相等:逐片段精确对应;
 * - 行数更多:前 count-1 片段各一行,末片段吸收余下全部行(不丢译文);
 * - 行数更少:前面的片段依次得译文,耗尽后保留原文(不丢已翻内容)。
 */
function allocateTranslations(translatedLines: readonly string[], count: number): Array<string | undefined> {
  if (count === 0) {
    return [];
  }
  if (translatedLines.length === count) {
    return [...translatedLines];
  }
  if (translatedLines.length > count) {
    const head = translatedLines.slice(0, count - 1);
    const tail = translatedLines.slice(count - 1).join('\n');
    return [...head, tail];
  }
  return [...translatedLines, ...new Array<undefined>(count - translatedLines.length).fill(undefined)];
}

/** 拼一行:前缀 + 片段文本。 */
function joinLine(line: LinePart): string {
  return line.prefix + line.parts.map((p) => p.text).join('');
}
