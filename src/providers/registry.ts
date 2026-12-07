import type { TranslationProvider } from '../types.js';
import { createLlmProvider, type LlmDeps } from './llm.js';

/**
 * 构造默认翻译引擎。LLM 引擎需要外部依赖（API key、服务配置），
 * 由 UI 层注入；未来新增引擎时在此登记，不写 if/else 分支选择。
 */
export function getDefaultProvider(deps: LlmDeps): TranslationProvider {
  return createLlmProvider(deps);
}
