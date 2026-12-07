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
}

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
export function createLlmProvider(deps: LlmDeps): TranslationProvider {
  return {
    name: PROVIDER_NAME,
    async translate(req: TranslateRequest): Promise<TranslateResult> {
      // 去掉末尾斜杠，保证 baseUrl 拼接一次成形
      const baseUrl = deps.getBaseUrl().replace(/\/+$/, '');
      // key 可选：OpenAI 等云服务要求，Ollama 等本地服务不需要。
      // 无 key 时不发 Authorization 头，由服务端裁决（云服务返回 401 引导用户配置）。
      const apiKey = await deps.getApiKey();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiKey !== undefined && apiKey.length > 0) {
        headers.Authorization = `Bearer ${apiKey}`;
      }

      let res: Response;
      try {
        res = await fetch(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: deps.getModel(),
            messages: [
              { role: 'system', content: buildSystemPrompt(req.from, req.to) },
              { role: 'user', content: req.text },
            ],
            temperature: 0,
          }),
        });
      } catch (err) {
        throw new Error(`无法连接 ${baseUrl}：${err instanceof Error ? err.message : String(err)}`);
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
    },
  };
}
