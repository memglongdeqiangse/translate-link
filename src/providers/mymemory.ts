import type { TranslateRequest, TranslateResult, TranslationProvider } from '../types.js';

const API_URL = 'https://api.mymemory.translated.net/get';
const PROVIDER_NAME = 'MyMemory';

/** MyMemory 免费接口单次请求的文本上限（UTF-8 字节数）。 */
export const MAX_BYTES = 500;

/** 请求前检查文本长度：超限直接抛错提示分段翻译，不发请求。 */
export function checkTextLimit(text: string): void {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > MAX_BYTES) {
    throw new Error(`文本 ${bytes} 字节，超过 MyMemory 单次 ${MAX_BYTES} 字节上限，请分段翻译`);
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

/**
 * 解析 MyMemory 响应 JSON（已是 JSON.parse 的结果）。
 * 纯函数，便于单测。在边界处校验外部数据，出错抛带具体原因的 Error。
 */
export function parseMyMemoryResponse(raw: unknown): TranslateResult {
  if (!isRecord(raw)) {
    throw new Error('MyMemory 响应格式异常');
  }
  if (raw.quotaFinished === true) {
    throw new Error('MyMemory 当日免费配额已用完，请明日再试');
  }
  // responseStatus 正常是数字，个别情况会返回字符串数字
  const status = typeof raw.responseStatus === 'number'
    ? raw.responseStatus
    : Number(raw.responseStatus);
  if (status !== 200) {
    throw new Error(`MyMemory 返回错误状态 ${String(raw.responseStatus)}`);
  }
  const data = raw.responseData;
  if (!isRecord(data)) {
    throw new Error('MyMemory 响应缺少 responseData');
  }
  const translated = data.translatedText;
  if (typeof translated !== 'string' || translated.length === 0) {
    throw new Error('MyMemory 未返回译文');
  }
  const detected = data.detectedLanguage;
  return {
    translated,
    detectedFrom: typeof detected === 'string' && detected.length > 0 ? detected : undefined,
    provider: PROVIDER_NAME,
  };
}

/** MyMemory 翻译引擎：免费、无需 key，原生 fetch 实现。 */
export const mymemory: TranslationProvider = {
  name: PROVIDER_NAME,
  async translate(req: TranslateRequest): Promise<TranslateResult> {
    checkTextLimit(req.text);

    // MyMemory 用 'Autodetect' 表示自动检测源语言
    const from = req.from === 'auto' ? 'Autodetect' : req.from;
    const url =
      `${API_URL}?q=${encodeURIComponent(req.text)}` +
      `&langpair=${encodeURIComponent(`${from}|${req.to}`)}`;

    let res: Response;
    try {
      res = await fetch(url);
    } catch (err) {
      throw new Error(`网络请求失败：${err instanceof Error ? err.message : String(err)}`);
    }
    if (!res.ok) {
      throw new Error(`MyMemory HTTP 错误 ${res.status}`);
    }
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw new Error('MyMemory 返回了无法解析的内容');
    }
    return parseMyMemoryResponse(json);
  },
};
