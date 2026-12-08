/**
 * Markdown 文档解析(纯函数,不依赖 vscode,便于单测)。
 *
 * 把源文按「可翻译块」与「结构保护」边界切成段序列:
 * - **可翻译块**(translatable):空行与结构保护边界之间的连续可翻译行合并为一块
 *   (相邻列表项合并、软换行句子不拆),每行拆成结构前缀(## / > / - / 1. 等,原样保留)
 *   与送翻内容,只翻内容;
 * - **结构保护**(protected):不送翻、原样保留进译文的整行/整段元素
 *   (YAML front matter、围栏代码块、$$ 数学块、表格分隔行、空行、HTML 标签行)。
 *
 * 段与段之间以 \n 连接可无损还原原文(见快照组装)。
 */

/** 可翻译块内的一行:结构前缀(保留) + 送翻内容。 */
export interface LinePart {
  /** 结构前缀:标题/引用/列表标记与前导空白,原样保留不送翻 */
  readonly prefix: string;
  /** 送翻的行内容 */
  readonly content: string;
}

/** 结构保护段:整段文本原样保留进译文。 */
export interface ProtectedSegment {
  readonly kind: 'protected';
  readonly text: string;
}

/** 可翻译块:连续可翻译行合并,是 Markdown 翻译预览中翻译与缓存的最小单位。 */
export interface TranslatableSegment {
  readonly kind: 'translatable';
  readonly lines: readonly LinePart[];
}

export type MdSegment = ProtectedSegment | TranslatableSegment;

/**
 * 结构前缀:行首缩进 + 标题(#{1,6})/引用(>+)/无序列表([-*+])/有序列表(\d+[.)])标记。
 * 前缀原样保留进译文,只有后面的内容送翻。
 * 普通段落行没有结构标记,仅前导空白算前缀(空白翻译无意义,保留不送)。
 */
const STRUCTURE_PREFIX = /^(\s*(?:#{1,6}|>+|[-*+]|\d{1,9}[.)])\s+)/;

/** HTML 纯标签行:去掉行内所有 <...> 标签后只剩空白(如 <p align="center">、</p>)。 */
export function isHtmlTagLine(line: string): boolean {
  const stripped = line.replace(/<[^>]*>/g, '');
  return stripped.trim().length === 0 && line.includes('<');
}

/** 表格分隔行:整行仅由 |、空白、--- 与对齐冒号构成(如 | --- |:---:| ---:|)。 */
export function isTableDelimiterLine(line: string): boolean {
  if (!line.includes('|')) {
    return false;
  }
  return line.split('|').every((cell) => {
    const t = cell.trim();
    return t.length === 0 || /^:?-+:?$/.test(t);
  });
}

/** 拆一行:结构前缀(保留) + 送翻内容。 */
export function splitLinePrefix(line: string): LinePart {
  const matched = STRUCTURE_PREFIX.exec(line);
  if (matched === null) {
    const indent = /^\s*/.exec(line)?.[0] ?? '';
    return { prefix: indent, content: line.slice(indent.length) };
  }
  return { prefix: matched[1], content: line.slice(matched[1].length) };
}

/** 解析 Markdown 源文为段序列。 */
export function parseMarkdownSegments(source: string): MdSegment[] {
  const lines = source.split('\n');
  const segments: MdSegment[] = [];
  let pending: LinePart[] = [];
  const flush = (): void => {
    if (pending.length > 0) {
      segments.push({ kind: 'translatable', lines: pending });
      pending = [];
    }
  };

  let i = 0;
  // YAML front matter:仅文档首行 --- 开启,到下一个 --- 行(含)整段保护。
  // 未闭合不算 front matter(front matter 语法必须成对),首行落回普通行处理。
  if (lines.length > 0 && lines[0].trim() === '---') {
    const close = lines.findIndex((line, idx) => idx > 0 && line.trim() === '---');
    if (close !== -1) {
      segments.push({ kind: 'protected', text: lines.slice(0, close + 1).join('\n') });
      i = close + 1;
    }
  }

  for (; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim().length === 0) {
      // 空行:结构保护 + 可翻译块边界
      flush();
      segments.push({ kind: 'protected', text: line });
      continue;
    }
    // 围栏代码块:``` 或 ~~~ 开启,同字符、不短于开启长度的围栏行闭合。
    // 更长围栏(如 ````)内可嵌套展示 ```(长度不足不闭合)。
    const openFence = /^(`{3,}|~{3,})/.exec(line.trim());
    if (openFence !== null) {
      flush();
      const marker = openFence[1];
      const blockLines = [line];
      let j = i + 1;
      for (; j < lines.length; j += 1) {
        blockLines.push(lines[j]);
        const close = /^(`{3,}|~{3,})/.exec(lines[j].trim());
        if (close !== null && close[1][0] === marker[0] && close[1].length >= marker.length) {
          j += 1;
          break;
        }
      }
      // 未闭合则保护到文档末尾
      segments.push({ kind: 'protected', text: blockLines.join('\n') });
      i = j - 1;
      continue;
    }
    // $$ 数学块:$$ 开头且 $$ 结尾的单行自闭合;否则到下一个 $$ 开头的行(含)闭合
    const trimmed = line.trim();
    if (trimmed.startsWith('$$')) {
      flush();
      const blockLines = [line];
      const selfClosed = trimmed.length > 4 && trimmed.endsWith('$$');
      let j = i + 1;
      if (!selfClosed) {
        for (; j < lines.length; j += 1) {
          blockLines.push(lines[j]);
          if (lines[j].trim().startsWith('$$')) {
            j += 1;
            break;
          }
        }
      }
      segments.push({ kind: 'protected', text: blockLines.join('\n') });
      i = j - 1;
      continue;
    }
    // 表格分隔行:整行保护,同时是可翻译块边界
    if (isTableDelimiterLine(line)) {
      flush();
      segments.push({ kind: 'protected', text: line });
      continue;
    }
    // HTML 纯标签行:整行保护;带文本的行(如 Hello <b>world</b>)照常翻译
    if (isHtmlTagLine(line)) {
      flush();
      segments.push({ kind: 'protected', text: line });
      continue;
    }
    pending.push(splitLinePrefix(line));
  }
  flush();
  return segments;
}
