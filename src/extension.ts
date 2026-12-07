import * as vscode from 'vscode';
import { languageLabel, languageShort, languages } from './languages.js';
import { getDefaultProvider } from './providers/registry.js';
import { getTranslatableSelection } from './selection.js';
import type { LangCode, TranslateResult } from './types.js';

function readConfig<T>(key: string, fallback: T): T {
  return vscode.workspace.getConfiguration('translateLink').get<T>(key, fallback);
}

/** SecretStorage 中的 API key 存储名。 */
export const API_KEY_SECRET = 'translateLink.llm.apiKey';

export function activate(context: vscode.ExtensionContext): void {
  const provider = getDefaultProvider({
    getBaseUrl: () => readConfig<string>('llm.baseUrl', 'https://api.openai.com/v1'),
    getModel: () => readConfig<string>('llm.model', 'gpt-4o-mini'),
    // key 读取链：settings.json 显式配置优先（明文、改完即生效），
    // SecretStorage 兜底（不落明文，用「设置 LLM API Key」命令写入）。
    getApiKey: async () => {
      const fromSettings = readConfig<string>('llm.apiKey', '');
      if (fromSettings.length > 0) {
        return fromSettings;
      }
      return context.secrets.get(API_KEY_SECRET);
    },
  });

  // 状态栏（左侧对齐）：图标 + 目标语言短名，点击切换目标语言
  const statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusItem.name = 'Translate Link 目标语言';
  statusItem.command = 'translateLink.selectTargetLanguage';
  const refreshStatusBar = (): void => {
    const target = readConfig<LangCode>('targetLanguage', 'en');
    statusItem.text = `$(languages) 译 → ${languageShort(target)}`;
    statusItem.tooltip = `目标语言：${languageLabel(target)}（点击切换）`;
  };
  refreshStatusBar();
  statusItem.show();

  // 唯一的额外监听：语言配置变化时刷新状态栏
  const configWatcher = vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration('translateLink')) {
      refreshStatusBar();
    }
  });

  // 主命令：翻译选中文本（无选中时取光标词）
  const translateCmd = vscode.commands.registerCommand('translateLink.translateSelection', async () => {
    const editor = vscode.window.activeTextEditor;
    const selection = editor !== undefined ? getTranslatableSelection(editor) : null;
    if (editor === undefined || selection === null) {
      vscode.window.showInformationMessage('没有可翻译的文本');
      return;
    }
    const from = readConfig<LangCode>('sourceLanguage', 'auto');
    const to = readConfig<LangCode>('targetLanguage', 'en');

    let result: TranslateResult;
    try {
      result = await provider.translate({ text: selection.text, from, to });
    } catch (err) {
      // provider 边界已给出具体原因（网络错误 / 非 200 状态 / 配额用尽 / 超长文本）
      vscode.window.showErrorMessage(err instanceof Error ? err.message : `翻译失败：${String(err)}`);
      return;
    }

    const choice = await vscode.window.showInformationMessage(`译文：${result.translated}`, '复制', '替换');
    if (choice === '复制') {
      await vscode.env.clipboard.writeText(result.translated);
    } else if (choice === '替换') {
      const edit = new vscode.WorkspaceEdit();
      edit.replace(editor.document.uri, selection.range, result.translated);
      await vscode.workspace.applyEdit(edit);
    }
  });

  // 状态栏点击：QuickPick 列出语言表，切换目标语言并写回配置
  const pickCmd = vscode.commands.registerCommand('translateLink.selectTargetLanguage', async () => {
    const items = languages.map((l) => ({ label: l.label, description: l.code, code: l.code }));
    const chosen = await vscode.window.showQuickPick(items, { placeHolder: '选择目标语言' });
    if (chosen !== undefined) {
      await vscode.workspace
        .getConfiguration('translateLink')
        .update('targetLanguage', chosen.code, vscode.ConfigurationTarget.Global);
    }
  });

  // API key 只存 SecretStorage，不落盘明文；输入空串视为清除
  const setKeyCmd = vscode.commands.registerCommand('translateLink.setApiKey', async () => {
    const key = await vscode.window.showInputBox({
      prompt: '输入 LLM 服务的 API Key（保存在系统 SecretStorage 中，不会写入 settings.json）',
      password: true,
      ignoreFocusOut: true,
    });
    if (key === undefined) {
      return; // 用户取消
    }
    if (key.length === 0) {
      await context.secrets.delete(API_KEY_SECRET);
      vscode.window.showInformationMessage('已清除 LLM API Key');
    } else {
      await context.secrets.store(API_KEY_SECRET, key);
      vscode.window.showInformationMessage('已保存 LLM API Key');
    }
  });

  context.subscriptions.push(statusItem, configWatcher, translateCmd, pickCmd, setKeyCmd);
}

export function deactivate(): void {}
