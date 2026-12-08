import type { LangCode, TranslateRequest, TranslateResult, TranslationProvider } from '../types.js';

const PROVIDER_NAME = 'llm';

/** LLM 引擎的外部依赖：服务配置与 API key，均由 UI 层注入，provider 不依赖 vscode。 */
export interface LlmDeps {
  /** OpenAI 兼容服务基地址，如 https://api.openai.com/v1 */
  readonly getBaseUrl: () => string;
  /** 模型名，如 gpt-4o-mini、deepseek-chat */
  readonly getModel: () => string;
  /** 从 SecretStorage 等来源取 API key；未配置时返回 undefined */
  readonly getApiKey: () => Promise<string | undefined>;
  /** 请求超时毫秒数；未注入时用 DEFAULT_REQUEST_TIMEOUT_MS。测试注入小值。 */
  readonly getTimeoutMs?: () => number;
}

/** 请求超时默认 30 秒：网络挂死时快速失败给出错误卡片，而不是无限 loading。 */
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

/** 生成系统提示。from 为 'auto' 时写「自动检测源语言」。 */
export function buildSystemPrompt(from: LangCode, to: LangCode): string {
  const fromDesc = from === 'auto' ? '自动检测源语言' : from;
  return `你是专业翻译引擎，把用户提供的文本从 ${fromDesc} 翻译成 ${to}。只输出译文本身，不加解释、引号或其他内容。`;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

/**
 * 解析 OpenAI 兼容 Chat Completions 响应（已是 JSON.parse 的结果）。
 * 纯函数，便于单测。边界处校验外部数据，出错抛带具体原因的 Error。
 * LLM 引擎不承诺检测源语言，detectedFrom 不填。
 */
export function parseChatCompletion(raw: unknown): TranslateResult {
  if (!isRecord(raw)) {
    throw new Error('LLM 响应格式异常');
  }
  const choices = raw.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new Error('模型未返回译文（响应缺少 choices）');
  }
  const first = choices[0];
  if (!isRecord(first) || !isRecord(first.message)) {
    throw new Error('模型未返回译文（choices 中缺少 message）');
  }
  const content = first.message.content;
  if (typeof content !== 'string' || content.trim().length === 0) {
    throw new Error('模型未返回译文（content 为空）');
  }
  return { translated: content.trim(), provider: PROVIDER_NAME };
}

/** 构造 OpenAI 兼容的 LLM 翻译引擎（通吃 OpenAI / DeepSeek / Kimi / 智谱 / Ollama 等 /v1 服务）。 */
/** 400 请求被拒：可能是严格网关不认识禁思考参数；带标志供降级重试。 */
class BadRequestError extends Error {
  constructor(message: string, readonly withThinkingParams: boolean) {
    super(message);
  }
}

export function createLlmProvider(deps: LlmDeps): TranslationProvider {
  const requestOnce = async (
    req: TranslateRequest,
    withThinkingParams: boolean,
  ): Promise<TranslateResult> => {
    // 去掉末尾斜杠，保证 baseUrl 拼接一次成形
    const baseUrl = deps.getBaseUrl().replace(/\/+$/, '');
    // key 可选：OpenAI 等云服务要求，Ollama 等本地服务不需要。
    // 无 key 时不发 Authorization 头，由服务端裁决（云服务返回 401 引导用户配置）。
    const apiKey = await deps.getApiKey();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey !== undefined && apiKey.length > 0) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const body: Record<string, unknown> = {
      model: deps.getModel(),
      messages: [
        { role: 'system', content: buildSystemPrompt(req.from, req.to) },
        { role: 'user', content: req.text },
      ],
      temperature: 0,
    };
    if (withThinkingParams) {
      // 翻译不需要推理：推理模型开思考会显著拉长延迟（实测 2.5s → 1.2s）。
      // 两种字段名各覆盖一类网关，宽容网关忽略未知字段、只认其中一个也能生效。
      body.enable_thinking = false; // vLLM / Qwen / DeepSeek 系部署常用
      body.reasoning_effort = 'none'; // OpenRouter 等网关风格
    }

    // 请求超时：fetch 原生无超时，挂死的服务会让 hover 无限转圈
    const timeoutMs = deps.getTimeoutMs?.() ?? DEFAULT_REQUEST_TIMEOUT_MS;
    let timedOut = false;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, timeoutMs);

    let res: Response;
    try {
      res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
    } catch (err) {
      if (timedOut) {
        throw new Error(`LLM 服务 ${Math.round(timeoutMs / 1000)} 秒内无响应（超时），请检查网络或服务状态`);
      }
      throw new Error(`无法连接 ${baseUrl}：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 400) {
      throw new BadRequestError(
        'LLM 服务拒绝请求（HTTP 400），请检查 baseUrl 与 model 是否匹配所选服务',
        withThinkingParams,
      );
    }
    if (res.status === 401 || res.status === 403) {
      throw new Error('API Key 无效或无权限（HTTP 401/403），请重新运行「设置 LLM API Key」检查密钥');
    }
    if (res.status === 429) {
      throw new Error('请求过于频繁或额度不足（HTTP 429），请稍后再试');
    }
    if (!res.ok) {
      throw new Error(`LLM 服务返回 HTTP ${res.status}`);
    }
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw new Error('LLM 服务返回了无法解析的内容');
    }
    return parseChatCompletion(json);
  };

  return {
    name: PROVIDER_NAME,
    async translate(req: TranslateRequest): Promise<TranslateResult> {
      try {
        return await requestOnce(req, true);
      } catch (err) {
        // 严格网关（如 OpenAI 官方）对未知参数直接 400：去掉禁思考参数重试一次
        if (err instanceof BadRequestError && err.withThinkingParams) {
          return await requestOnce(req, false);
        }
        throw err;
      }
    },
  };
}
