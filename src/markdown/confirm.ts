/**
 * Markdown 翻译预览的成本确认(纯函数,不依赖 vscode,便于单测)。
 *
 * 大文档逐块送翻会带来可观 token 花费:打开预览命令执行时先纯解析统计
 * 可翻译块数(不发任何请求),超过阈值(translateLink.markdown.confirmThreshold)
 * 时弹信息通知让用户确认;阈值 0 或以下视为关闭确认,直接开翻。
 */
import type { MdSegment } from './segments.js';
import { segmentRequestText } from './translate.js';

/**
 * 确认判断:可翻译块数超过阈值时需要先确认。
 * - 块数不超过阈值(含恰好等于):直接开翻,不询问;
 * - 阈值 0 或以下:关闭确认(Ollama 等本地零成本场景不打断),任何块数都不询问。
 */
export function shouldConfirmBlockCount(blockCount: number, threshold: number): boolean {
  return threshold > 0 && blockCount > threshold;
}

/**
 * 统计可翻译块数:实际会送翻的块(与块翻译调度同一口径,因此块数即
 * 预计 LLM 请求数;内容全空白的块送翻无意义,不计入)。
 */
export function countRequestableBlocks(segments: readonly MdSegment[]): number {
  return segments.filter(
    (segment) =>
      segment.kind === 'translatable' && segmentRequestText(segment.lines).trim().length > 0,
  ).length;
}
