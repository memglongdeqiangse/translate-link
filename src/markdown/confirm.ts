/**
 * Markdown 翻译预览的成本确认(纯函数,不依赖 vscode,便于单测)。
 *
 * 大文档逐块送翻会带来可观 token 花费:打开预览命令执行时先纯解析统计
 * 可翻译块数(不发任何请求),超过阈值(translateLink.markdown.confirmThreshold)
 * 时弹信息通知让用户确认;阈值 0 或以下视为关闭确认,直接开翻。
 */
import type { MdSegment } from './segments.js';
import { collectJobs } from './translate.js';

/**
 * 确认判断:可翻译块数超过阈值时需要先确认。
 * - 块数不超过阈值(含恰好等于):直接开翻,不询问;
 * - 阈值 0 或以下:关闭确认(Ollama 等本地零成本场景不打断),任何块数都不询问。
 */
export function shouldConfirmBlockCount(blockCount: number, threshold: number): boolean {
  return threshold > 0 && blockCount > threshold;
}

/**
 * 统计可翻译块数:实际会送翻的块(与块翻译调度 collectJobs 同一口径,
 * 因此块数即预计 LLM 请求数;内容全空白的块送翻无意义,不计入)。
 */
export function countRequestableBlocks(segments: readonly MdSegment[]): number {
  return collectJobs(segments).length;
}

/**
 * 成本确认的询问入口(注入便于单测):展示确认消息与「翻译/取消」按钮,
 * 返回所点按钮文案;用户直接关掉通知时 resolve undefined。
 * 真实实现是 vscode.window.showInformationMessage(适配层接线)。
 */
export type AskProceed = (
  message: string,
  items: readonly string[],
) => PromiseLike<string | undefined>;

/** 确认门按钮:点「翻译」继续开翻,点「取消」(或关通知)中止。 */
const CONFIRM_ITEMS = ['翻译', '取消'] as const;

/** 确认门消息:块数即预计 LLM 请求数(逐块独立送翻)。 */
function confirmMessage(blockCount: number): string {
  return `此文档约 ${blockCount} 个可翻译块,将发起 ${blockCount} 次 LLM 请求,是否继续?`;
}

/**
 * 成本确认门(纯逻辑,询问入口注入):不超阈值(含阈值关闭)直接放行、
 * 零询问;超阈值弹「翻译/取消」确认,点「翻译」放行,点「取消」或直接
 * 关掉通知返回 false——调用方据此中止:本次不开预览、不发任何请求,
 * 下次执行命令重新询问。
 */
export async function confirmProceed(
  blockCount: number,
  threshold: number,
  ask: AskProceed,
): Promise<boolean> {
  if (!shouldConfirmBlockCount(blockCount, threshold)) {
    return true; // 不超阈值(或阈值关闭):直接开翻,不打断用户
  }
  const proceed = await ask(confirmMessage(blockCount), [...CONFIRM_ITEMS]);
  return proceed === '翻译';
}
