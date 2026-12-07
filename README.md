# Translate Link

选中即译的 VSCode 扩展。选中文本（或光标所在词）交给 LLM 翻译，译文可直接复制或替换原文。

## 为什么用 OpenAI 兼容接口

翻译引擎走 **OpenAI 兼容的 Chat Completions 接口**（`POST {baseUrl}/chat/completions`）。只改 `baseUrl` 和 `model` 两个配置，就能接入任何兼容服务，无需改代码：

| 服务 | baseUrl | model 示例 |
| --- | --- | --- |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` |
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` |
| Kimi（月之暗面） | `https://api.moonshot.cn/v1` | `moonshot-v1-8k` |
| 智谱 | `https://open.bigmodel.cn/api/paas/v4` | `glm-4-flash` |
| Ollama（本地） | `http://localhost:11434/v1` | `qwen2.5:7b` |

> **注意**：默认的 `https://api.openai.com/v1` 和 `gpt-4o-mini` 只是示例占位，请改成自己有额度的服务与模型。

## 功能

- 命令 `翻译选中文本`（命令面板或编辑器右键菜单均可触发）：
  - 优先翻译编辑器中选中的文本；
  - 没有选中时，取光标所在的词；
  - 都没有时提示「没有可翻译的文本」。
- 翻译成功后弹出通知显示译文，带两个按钮：
  - **复制**：把译文写入剪贴板；
  - **替换**：用译文替换编辑器中的选中内容（或光标词）。
- 状态栏左侧显示 `$(languages) 译 → <目标语言>`，点击弹出语言列表，即可切换目标语言。
- 源语言默认自动检测（由 LLM 判断），也可在设置中固定。
- 对文本长度无限制（受所选服务的上下文窗口约束）。

## API Key 的两种配置方式

| 方式 | 怎么配 | 适合 |
| --- | --- | --- |
| **settings.json**（优先） | 在设置中填 `translateLink.llm.apiKey` | 图省事、个人机器 |
| **SecretStorage**（兜底） | 命令面板执行 `Translate Link: 设置 LLM API Key`，密码框粘贴密钥 | 不想落明文 |

两者都配置时 settings.json 优先。**安全提醒**：settings.json 里的 Key 是明文，只放用户级 settings（`~/Library/Application Support/Code/User/settings.json` 等），**千万不要放工作区级 `.vscode/settings.json`**——那个文件会随代码提交进 git。

SecretStorage 走操作系统级凭据存储，不落盘明文；输入空串则清除已保存的 Key。

使用 Ollama 等本地无需鉴权的服务时，两项都不配即可直接用（不发 Authorization 头）。

## 用法（本地调试）

1. `npm install`
2. `npm run compile`（或 `npm run watch` 开启增量编译）
3. 在 VSCode 中打开本目录，按 **F5** 启动 Extension Development Host（会自动先执行构建任务）
4. 在用户级 settings.json 里配好 `translateLink.llm.baseUrl` / `model` / `apiKey`（或用命令 `设置 LLM API Key` 存入 SecretStorage）
5. 打开任意文件，选中一段文本，右键选择 **翻译选中文本**（或命令面板执行 `Translate Link: 翻译选中文本`）

## 配置

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `translateLink.llm.baseUrl` | `https://api.openai.com/v1` | OpenAI 兼容服务基地址（示例值，请改成自己的服务） |
| `translateLink.llm.model` | `gpt-4o-mini` | 模型名（示例值，请与所选服务匹配） |
| `translateLink.llm.apiKey` | `""` | API Key（明文，见上方安全提醒；留空则用 SecretStorage 里存的） |
| `translateLink.targetLanguage` | `en` | 目标语言代码，如 `en`、`zh-CN`、`ja`，也可点击状态栏切换 |
| `translateLink.sourceLanguage` | `auto` | 源语言代码，`auto` 为自动检测 |

## 错误提示

- HTTP 401/403 → Key 无效或无权限
- HTTP 401/403 → Key 无效或无权限
- HTTP 429 → 请求过于频繁或额度不足
- 其他 HTTP 错误 → 带具体状态码
- 响应缺 `choices` 或 `content` 为空 → 提示模型未返回译文
- 连不上服务 → 提示无法连接 baseUrl

## 开发

- `npm run compile`：TypeScript 编译（strict 模式）
- `npm test`：编译后运行 `node --test` 单元测试（纯逻辑，不打真实网络）
