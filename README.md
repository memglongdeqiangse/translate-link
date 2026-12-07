# Translate Link

选中即译的 VSCode 扩展。选中文本（或光标所在词）一键翻译，译文可直接复制或替换原文。当前使用 [MyMemory](https://mymemory.translated.net/) 免费翻译接口，无需 API key。

## 功能

- 命令 `翻译选中文本`（命令面板或编辑器右键菜单均可触发）：
  - 优先翻译编辑器中选中的文本；
  - 没有选中时，取光标所在的词；
  - 都没有时提示「没有可翻译的文本」。
- 翻译成功后弹出通知显示译文，带两个按钮：
  - **复制**：把译文写入剪贴板；
  - **替换**：用译文替换编辑器中的选中内容（或光标词）。
- 状态栏左侧显示 `$(languages) 译 → <目标语言>`，点击弹出语言列表，即可切换目标语言。
- 源语言默认自动检测，也可在设置中固定。

## 用法（本地调试）

1. `npm install`
2. `npm run compile`（或 `npm run watch` 开启增量编译）
3. 在 VSCode 中打开本目录，按 **F5** 启动 Extension Development Host（会自动先执行构建任务）
4. 在新窗口里打开任意文件，选中一段文本，右键选择 **翻译选中文本**（或命令面板执行 `Translate Link: 翻译选中文本`）

## 配置

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `translateLink.targetLanguage` | `en` | 目标语言代码，如 `en`、`zh-CN`、`ja`，也可点击状态栏切换 |
| `translateLink.sourceLanguage` | `auto` | 源语言代码，`auto` 为自动检测 |

## 已知限制

- MyMemory 免费接口单次请求最多 500 字节（UTF-8），超长文本会提示分段翻译；
- 免费接口有每日配额，用尽时会给出明确提示；
- 无网络时提示网络错误。

## 开发

- `npm run compile`：TypeScript 编译（strict 模式）
- `npm test`：编译后运行 `node --test` 单元测试（纯逻辑，不打真实网络）
