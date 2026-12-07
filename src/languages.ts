import type { LangCode } from './types.js';

/** 语言表条目：代码 ↔ 显示名。label 用于 QuickPick，short 用于状态栏。 */
export interface Language {
  readonly code: LangCode;
  /** 中文全名，语言选择列表用 */
  readonly label: string;
  /** 状态栏短名 */
  readonly short: string;
}

/** 支持的语言表。code 同时是 MyMemory 的 langpair 语言代码。 */
export const languages: readonly Language[] = [
  { code: 'en', label: '英语', short: 'EN' },
  { code: 'zh-CN', label: '简体中文', short: '中' },
  { code: 'zh-TW', label: '繁体中文', short: '繁' },
  { code: 'ja', label: '日语', short: '日' },
  { code: 'ko', label: '韩语', short: '韩' },
  { code: 'fr', label: '法语', short: 'FR' },
  { code: 'de', label: '德语', short: 'DE' },
  { code: 'es', label: '西班牙语', short: 'ES' },
  { code: 'ru', label: '俄语', short: 'RU' },
  { code: 'pt', label: '葡萄牙语', short: 'PT' },
  { code: 'it', label: '意大利语', short: 'IT' },
  { code: 'ar', label: '阿拉伯语', short: 'AR' },
  { code: 'th', label: '泰语', short: '泰' },
  { code: 'vi', label: '越南语', short: '越' },
];

/** 查语言显示名；'auto' 显示「自动检测」，未知代码原样返回。 */
export function languageLabel(code: LangCode): string {
  if (code === 'auto') {
    return '自动检测';
  }
  return languages.find((l) => l.code === code)?.label ?? code;
}

/** 查语言短名（状态栏用）；未知代码返回大写形式。 */
export function languageShort(code: LangCode): string {
  return languages.find((l) => l.code === code)?.short ?? code.toUpperCase();
}
