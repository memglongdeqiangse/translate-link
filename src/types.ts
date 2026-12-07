/** 翻译领域核心类型。数据形状先于逻辑，所有模块围绕这三个类型协作。 */

/** ISO 语言代码，如 'en'、'zh-CN'；'auto' 表示自动检测。 */
export type LangCode = string;

/** 一次翻译请求。 */
export interface TranslateRequest {
  readonly text: string;
  /** 源语言，'auto' = 自动检测 */
  readonly from: LangCode;
  readonly to: LangCode;
}

/** 一次翻译结果。 */
export interface TranslateResult {
  readonly translated: string;
  /** provider 检测到的实际源语言（自动检测时有值） */
  readonly detectedFrom?: LangCode;
  /** 返回结果的引擎名 */
  readonly provider: string;
}

/** 翻译引擎接口。 */
export interface TranslationProvider {
  readonly name: string;
  translate(req: TranslateRequest): Promise<TranslateResult>;
}
