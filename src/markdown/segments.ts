/**
 * Markdown 文档解析(纯函数,不依赖 vscode,便于单测)。
 *
 * 把源文按「可翻译块」与「结构保护」边界切成段序列:
 * - **可翻译块**(translatable):空行与结构保护边界之间的连续可翻译行合并为一块
 *   (相邻列表项合并、软换行句子不拆),每行拆成结构前缀(## / > / - / 1. 等,原样保留)
 *   与行内片段序列;行内用 marked 的 lexer token 化(仅 token 化,不渲染),
 *   **只翻可翻片段**:行内代码、图片、链接 URL 与 title、粗/斜体标记、行内
 *   HTML 标签是结构保护片段,原样保留进译文;嵌套(链接文本内的图片、粗体内的
 *   行内代码等)按 token 树自然处理;
 * - **结构保护**(protected):不送翻、原样保留进译文的整行/整段元素
 *   (YAML front matter、围栏代码块、$$ 数学块、表格分隔行、空行、HTML 标签行)。
 *
 * 段与段之间以 \n 连接可无损还原原文(见快照组装)。
 */
import { marked, type Token, type Tokens } from 'marked';

/**
 * 行内容的一段行内片段:可翻片段送翻,保护片段(行内代码、图片、
 * 链接 URL、粗/斜体标记、行内 HTML 标签等)原样保留进译文。
 * 片段序列首尾相接即为完整行内容,不引入第二份原文副本。
 */
export interface InlinePart {
  /** 是否送翻:false 为结构保护片段 */
  readonly translatable: boolean;
  readonly text: string;
}

/** 可翻译块内的一行:结构前缀(保留) + 行内片段序列。 */
export interface LinePart {
  /** 结构前缀:标题/引用/列表标记与前导空白,原样保留不送翻 */
  readonly prefix: string;
  /** 行内容的行内片段序列;无结构保护片段时为单个可翻片段(整行) */
  readonly parts: readonly InlinePart[];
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

/** 拆一行:结构前缀(保留) + 行内片段序列。 */
export function splitLinePrefix(line: string): LinePart {
  const matched = STRUCTURE_PREFIX.exec(line);
  if (matched === null) {
    const indent = /^\s*/.exec(line)?.[0] ?? '';
    return splitLineParts(indent, line.slice(indent.length));
  }
  return splitLineParts(matched[1], line.slice(matched[1].length));
}

/**
 * 拆一行的行内片段(纯函数):前缀之后的行内容按行内结构保护规则
 * 切成可翻/保护片段序列。片段序列首尾相接等于完整行内容。
 */
function splitLineParts(prefix: string, content: string): LinePart {
  return { prefix, parts: splitInlineSegments(content) };
}

/**
 * 行内结构保护拆分:用 marked 的 lexer 把行内容 token 化,产出可翻/保护片段。
 *
 * 规则(spec「结构保护」的行内集):
 * - `text` 可翻;`codespan` / `image` / 行内 `html` 标签不翻;
 * - 链接拆成 `[`(保护)+ 显示文本(翻,递归)+ `](URL "title")`(保护,URL 与
 *   title 不送翻,保持半角);autolink 与裸 URL 整体保护;
 * - 粗/斜体剥掉 `**` / `*` 等标记只翻内文(标记不送翻,引擎无法在标记内插空格);
 * - 一行没有任何不可翻片段时,整行折叠为单个可翻片段(整行一个翻译单元);
 * - 嵌套结构(链接文本内的图片、粗体内的行内代码等)按 token 树递归处理。
 *
 * 兜底:token 树拼接不守恒(与原行内容不一致)时退回整行单片段,宁可少拆
 * 也不翻坏。
 */
export function splitInlineSegments(content: string): InlinePart[] {
  const single = (translatable: boolean): InlinePart[] => [{ translatable, text: content }];
  if (content.trim().length === 0) {
    // 纯空白:保持一个送翻行(T1 的行数守恒语义),不引入拆分
    return single(true);
  }
  let tokens: Token[];
  try {
    tokens = marked.lexer(content, { gfm: true });
  } catch {
    return single(true);
  }
  const parts: InlinePart[] = [];
  walkBlockTokens(tokens, parts);
  if (parts.length === 0) {
    return single(true);
  }
  if (!parts.some((p) => !p.translatable && p.text.trim() !== '')) {
    // 没有任何不可翻片段:整行仍作为一个翻译单元送翻(不退化为逐 token 拆分)
    return single(true);
  }
  if (parts.map((p) => p.text).join('') !== content) {
    // token 树与原文不守恒(理论兜底):退回整行,保证无损
    return single(true);
  }
  return parts;
}

/**
 * 顶层(块级)token 遍历:行内容通常被 lexer 包成单个 paragraph;
 * 其余块级形态(块级 HTML、hr、缩进代码等)整段随行送翻,与块级行为一致。
 */
function walkBlockTokens(tokens: readonly Token[], parts: InlinePart[]): void {
  for (const token of tokens) {
    const inline =
      token.type === 'paragraph' || token.type === 'text'
        ? (token as Tokens.Paragraph | Tokens.Text).tokens
        : undefined;
    if (inline !== undefined && inline.length > 0) {
      walkInlineTokens(inline, parts);
      continue;
    }
    parts.push({ translatable: true, text: token.raw });
  }
}

/** 行内 token 遍历:按行内结构保护规则产出片段。 */
function walkInlineTokens(tokens: readonly Token[], parts: InlinePart[]): void {
  for (const token of tokens) {
    switch (token.type) {
      case 'text': {
        const text = token as Tokens.Text;
        if (text.raw.trim() === '') {
          // 纯空白文本不送翻(吸收进保护片段)
          parts.push({ translatable: false, text: text.raw });
        } else if (text.tokens !== undefined && text.tokens.length > 0) {
          walkInlineTokens(text.tokens, parts);
        } else {
          parts.push({ translatable: true, text: text.raw });
        }
        break;
      }
      case 'codespan':
      case 'image':
      case 'br': {
        parts.push({ translatable: false, text: token.raw });
        break;
      }
      case 'html': {
        // 行内 HTML 标签(block:false)不翻;块级 HTML 走顶层整段送翻
        const html = token as Tokens.HTML;
        parts.push({ translatable: html.block === true, text: token.raw });
        break;
      }
      case 'link': {
        const link = token as Tokens.Link;
        const inner = childTokensRaw(link.tokens);
        if (
          inner !== undefined &&
          link.raw.startsWith('[' + inner) &&
          link.raw.length > inner.length + 1
        ) {
          // [显示文本](URL "title"):拆成 [ + 显示文本(递归)+ ](...) 尾部
          parts.push({ translatable: false, text: '[' });
          walkInlineTokens(link.tokens, parts);
          parts.push({ translatable: false, text: link.raw.slice(1 + inner.length) });
        } else {
          // autolink(<URL> 与裸 URL)或空显示文本等:整体保护,URL 不送翻
          parts.push({ translatable: false, text: link.raw });
        }
        break;
      }
      case 'strong':
      case 'em': {
        const inner = childTokensRaw((token as Tokens.Strong | Tokens.Em).tokens);
        const diff = inner === undefined ? -1 : token.raw.length - inner.length;
        if (diff > 0 && diff % 2 === 0) {
          const markerLen = diff / 2;
          const head = token.raw.slice(0, markerLen);
          const tail = token.raw.slice(token.raw.length - markerLen);
          if (head + inner + tail === token.raw) {
            // 剥掉两侧标记(保护)只翻内文,嵌套 token 递归
            parts.push({ translatable: false, text: head });
            walkInlineTokens((token as Tokens.Strong | Tokens.Em).tokens, parts);
            parts.push({ translatable: false, text: tail });
            break;
          }
        }
        // 标记结构不认识:整段随行送翻(保持无拆分时的行为)
        parts.push({ translatable: true, text: token.raw });
        break;
      }
      default: {
        // escape/del 等:有可见文本则整段送翻,否则保护
        const text = (token as { text?: unknown }).text;
        if (typeof text === 'string' && text.trim() !== '') {
          parts.push({ translatable: true, text: token.raw });
        } else {
          parts.push({ translatable: false, text: token.raw });
        }
      }
    }
  }
}

/** 子 token 的 raw 拼接(无子 token 时 undefined)。 */
function childTokensRaw(tokens: readonly Token[] | undefined): string | undefined {
  return tokens === undefined ? undefined : tokens.map((t) => t.raw).join('');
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
