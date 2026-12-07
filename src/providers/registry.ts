import type { TranslationProvider } from '../types.js';
import { mymemory } from './mymemory.js';

/** 已注册的翻译引擎表，key 为引擎名。新增引擎在此登记即可。 */
export const providers: Record<string, TranslationProvider> = {
  [mymemory.name]: mymemory,
};

/** 默认引擎。 */
export function getDefaultProvider(): TranslationProvider {
  return mymemory;
}
