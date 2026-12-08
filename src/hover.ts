import * as vscode from 'vscode';
import { getHoverTarget, type HoverRange } from './hoverTarget.js';
import type { LangCode, TranslateResult } from './types.js';

/** Hover 翻译的外部依赖，由 extension.ts 注入（配置读取 + 带缓存的翻译）。 */
export interface HoverFeatureDeps {
  /** 悬停翻译总开关（translateLink.hover.enabled） */
  isEnabled(): boolean;
  /** 选区门控（translateLink.hover.selectionOnly）：仅选区包含鼠标位置时触发 */
  isSelectionOnly(): boolean;
  getSourceLanguage(): LangCode;
  getTargetLanguage(): LangCode;
  /** 带缓存的翻译调用 */
  translate(text: string): Promise<TranslateResult>;
}

/** hover 卡片「替换」命令的参数（经 command URI JSON 传递）。 */
interface ReplaceArgs {
  uri: string;
  range: HoverRange;
  text: string;
}

/**
 * 注册悬停翻译 + 卡片上的复制/替换内部命令。
 * 内部命令带下划线前缀、不进 contributes.commands，不出现在命令面板。
 */
export function registerHoverFeature(context: vscode.ExtensionContext, deps: HoverFeatureDeps): void {
  const provider: vscode.HoverProvider = {
    async provideHover(document, position, token) {
      if (!deps.isEnabled() || token.isCancellationRequested) {
        return null;
      }
      // 选区只看活动编辑器：分屏时悬停非活动文档没有选区语义。
      // 用 uri 字符串比较而非对象同一性：VSCode 不保证 document 引用稳定。
      const editor = vscode.window.activeTextEditor;
      const selections =
        editor !== undefined &&
        editor.document.uri.toString() === document.uri.toString()
          ? editor.selections
          : [];
      // 薄适配层：纯逻辑判定函数不依赖 vscode，边界处做形状转换
      const target = getHoverTarget(
        {
          getText: (r) => document.getText(toVscodeRange(r)),
          getWordRangeAtPosition: (p) =>
            document.getWordRangeAtPosition(new vscode.Position(p.line, p.character)),
        },
        position,
        selections,
        { selectionOnly: deps.isSelectionOnly() },
      );
      if (target === null) {
        return null;
      }

      // 注意：这里不监听 token 取消去 abort 网络请求。
      // VSCode 的 hover 在等待期间会因鼠标微动频繁 cancel 并重新调用 provideHover，
      // 若每次取消都掐断进行中的 LLM 请求（秒级延迟），翻译永远等不完 → 无限 loading。
      // 正确策略：取消时让请求在后台完成并进缓存，鼠标停稳后的下一次悬停直接命中。
      let result: TranslateResult;
      try {
        result = await deps.translate(target.text);
      } catch (err) {
        return new vscode.Hover(errorMarkdown(err));
      }

      // 展示范围用 vscode.Range；替换命令参数用纯形状 range
      // （JSON.stringify(vscode.Range) 会退化成数组，故显式只传 start/end 形状）
      return new vscode.Hover(resultMarkdown(result, document.uri, target.range, document.languageId), toVscodeRange(target.range));
    },
  };

  const copyCmd = vscode.commands.registerCommand(
    'translateLink._copyText',
    async (args: { text: string }) => {
      await vscode.env.clipboard.writeText(args.text);
    },
  );

  const replaceCmd = vscode.commands.registerCommand(
    'translateLink._replaceRange',
    async (args: ReplaceArgs) => {
      const edit = new vscode.WorkspaceEdit();
      edit.replace(vscode.Uri.parse(args.uri), toVscodeRange(args.range), args.text);
      await vscode.workspace.applyEdit(edit);
    },
  );

  context.subscriptions.push(
    vscode.languages.registerHoverProvider('*', provider),
    copyCmd,
    replaceCmd,
  );
}

function toVscodeRange(r: HoverRange): vscode.Range {
  return new vscode.Range(
    new vscode.Position(r.start.line, r.start.character),
    new vscode.Position(r.end.line, r.end.character),
  );
}

/** 译文卡片：头部命令链接（复制/替换）+ 代码块译文（原样显示、便于整块复制）。 */
function resultMarkdown(
  result: TranslateResult,
  uri: vscode.Uri,
  range: HoverRange,
  languageId: string,
): vscode.MarkdownString[] {
  const copyArgs = encodeURIComponent(JSON.stringify({ text: result.translated }));
  const replaceArgs = encodeURIComponent(
    JSON.stringify({ uri: uri.toString(), range, text: result.translated } satisfies ReplaceArgs),
  );
  const header = new vscode.MarkdownString(
    `[$(copy) 复制](command:translateLink._copyText?${copyArgs}) &nbsp;|&nbsp; ` +
      `[$(replace) 替换](command:translateLink._replaceRange?${replaceArgs})`,
    true,
  );
  header.isTrusted = true; // command URI 需要受信 markdown 才可点击
  const body = new vscode.MarkdownString(`\`\`\`${languageId}\n${result.translated}\n\`\`\``);
  return [header, body];
}

function errorMarkdown(err: unknown): vscode.MarkdownString {
  const msg = err instanceof Error ? err.message : String(err);
  return new vscode.MarkdownString(`**翻译失败**：${msg}`);
}
