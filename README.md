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

- **悬停翻译**：选中（双击选词或拖选）后鼠标停在选区上，直接弹出翻译卡片，无需右键或命令面板。扩展在 VSCode 启动后自动激活（`onStartupFinished`），安装即可用：
  - 卡片头部带 **复制**、**替换** 按钮（替换 = 用译文改写编辑器里的选区原文）；
  - 默认开启**选区门控**（`translateLink.hover.selectionOnly`）：只有选区在鼠标下方时才触发，鼠标扫过代码不会发起 LLM 调用；关闭后悬停任意词也翻译，token 消耗显著增加；
  - 译文带 LRU 缓存 + 并发合并（同一段文本并发只请求一次），重复悬停不重复计费；
  - 悬停等待期间鼠标微动会让 VSCode 取消重发请求——此时**不掐断进行中的 LLM 请求**（否则秒级延迟永远等不完），而是让它后台完成并进缓存，鼠标停稳后立刻命中；
  - 请求 30 秒超时：服务挂死时弹出错误卡片，而不是无限转圈；
  - 默认关闭推理模型的思考（翻译用不到推理，请求带 `enable_thinking: false` 与 `reasoning_effort: "none"`，延迟约减半）。严格网关（如 OpenAI 官方）对未知字段报 400 时会自动去掉这些参数重试一次。
- 命令 `翻译选中文本`（命令面板或编辑器右键菜单均可触发）：
  - 优先翻译编辑器中选中的文本；
  - 没有选中时，取光标所在的词；
  - 都没有时提示「没有可翻译的文本」。
- 翻译成功后弹出通知显示译文，带两个按钮：
  - **复制**：把译文写入剪贴板；
  - **替换**：用译文替换编辑器中的选中内容（或光标词）。
- **Markdown 翻译预览**：在 Markdown 文件上执行命令 `Translate Link: 打开 Markdown 翻译预览`（命令面板，或编辑器标题栏的入口按钮——仅 Markdown 文件可见），侧边以**锁定模式**打开 VSCode 内置 Markdown 预览渲染整篇译文，排版（代码高亮、表格、列表）与看原文一致：
  - 可翻译块逐块送翻（并发默认 4，见 `translateLink.markdown.concurrency`），相邻列表项合并、软换行句子不拆；
  - **成本确认**：可翻译块数超过 `translateLink.markdown.confirmThreshold`（默认 300）时，先弹通知显示块数与预计请求数，确认「翻译」后才开翻；取消则本次不打开预览、不发起任何请求。设为 `0` 关闭确认（本地服务零成本场景不被打断）。确认只在**打开新预览**时弹——语言切换、编辑跟随与聚焦补翻触发的重翻都不重新确认（编辑与补翻只翻变化/失败的块，成本自然受限；大文档切全新语言的成本见下方 Token 成本提醒）；
  - **结构保护**：YAML front matter、围栏代码块（``` 与 ~~~）、`$$` 数学块、表格分隔行、空行、HTML 标签行原样保留不送翻；标题/引用/列表前缀（`## ` / `> ` / `- ` / `1.`）保留，只翻内容；**行内同样保护**——行内代码、图片、链接 URL 与 title、粗/斜体标记（剥标记只翻内文）、行内 HTML 标签原样保留，链接的显示文本仍翻；
  - 预览先显示整篇原文（秒开不白屏），翻译中的块行尾带主题色转圈标记；每块译完即刷新为译文、标记消失，其余块不受扰；
  - 失败的块自动重试 1 次，仍失败则保留原文并在行尾显示 ⚠️ 警告标记（与「还没翻到」的转圈标记区分），失败原因写入 "Translate Link" 输出通道；
  - 文中的相对路径图片等资源正常显示（映射回本地磁盘读取）；
  - 翻译走悬停/命令同一个带缓存入口（同文本重复翻译不重复计费）；
  - **编辑跟随**：编辑源文件后约 500ms（防抖合并窗口）预览自动重翻——未变化的块直接回填旧译文（零请求、无转圈闪烁），只有变化的块重新翻译；
  - **语言联动**：点击状态栏切换目标语言（或修改源语言设置）后，已打开的预览自动整体重翻成新语言；切回原语言时未变化的块命中缓存，不重复计费；
  - **命令幂等**：预览已开时重复执行命令会聚焦已有预览标签（不开第二个），并自动补翻此前失败的块（成功块与翻译中块不动，不重新弹成本确认）；
  - **关标签即停**：关闭预览标签立即停止该文档的后台翻译任务（在途请求不中断、自然结束后结果进缓存），不再为看不见的内容花费；
  - **重启恢复**：VSCode 重启后恢复的预览标签自动重翻（先整篇原文带转圈标记，随后渐进出译文），无需手动刷新；
  - 源编辑器滚动时预览同步滚动；预览以锁定模式打开，切到别的文件不会被劫持；
  - **Token 成本提醒**：整篇预览按可翻译块逐块送翻，请求数与 token 消耗随文档规模线性增长。首开超过 `confirmThreshold` 会先弹确认，但**语言切换触发的重翻不再弹确认**——把大文档切换到全新目标语言是全量真请求（缓存键含语言，新语言全 miss），按 token 计费的用户请留意；本地 Ollama 等零成本服务可把 `confirmThreshold` 设为 `0`。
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
6. 悬停翻译：双击选词或拖选后，鼠标停在选区上即弹出翻译卡片
7. Markdown 翻译预览：打开一个 Markdown 文件，命令面板执行 **Translate Link: 打开 Markdown 翻译预览**（或点编辑器标题栏的入口按钮），侧边即开整篇译文的渐进式预览

## 配置

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `translateLink.llm.baseUrl` | `https://api.openai.com/v1` | OpenAI 兼容服务基地址（示例值，请改成自己的服务） |
| `translateLink.llm.model` | `gpt-4o-mini` | 模型名（示例值，请与所选服务匹配） |
| `translateLink.llm.apiKey` | `""` | API Key（明文，见上方安全提醒；留空则用 SecretStorage 里存的） |
| `translateLink.hover.enabled` | `true` | 悬停翻译开关 |
| `translateLink.hover.selectionOnly` | `true` | 选区门控：仅当选区包含鼠标位置时才触发悬停翻译（关掉后悬停任意词都翻译，token 消耗大增） |
| `translateLink.markdown.concurrency` | `4` | Markdown 翻译预览的翻译并发数（同时进行中的 LLM 请求上限，多个预览共享） |
| `translateLink.markdown.confirmThreshold` | `300` | Markdown 翻译预览的成本确认阈值：可翻译块数超过时先弹确认（显示块数与预计请求数）；`0` 关闭确认 |
| `translateLink.targetLanguage` | `en` | 目标语言代码，如 `en`、`zh-CN`、`ja`，也可点击状态栏切换 |
| `translateLink.sourceLanguage` | `auto` | 源语言代码，`auto` 为自动检测 |

## 错误提示

- HTTP 400 → baseUrl 与 model 可能不匹配（若是网关不认识禁思考参数导致的 400，会自动去参重试一次）
- HTTP 401/403 → Key 无效或无权限
- HTTP 429 → 请求过于频繁或额度不足
- 30 秒无响应 → 超时提示，检查网络或服务状态
- 其他 HTTP 错误 → 带具体状态码
- 响应缺 `choices` 或 `content` 为空 → 提示模型未返回译文
- 连不上服务 → 提示无法连接 baseUrl

排查「卡在哪」可看输出面板的 **Translate Link** 频道：每次翻译的发起、耗时与失败原因都有日志。

## 开发

- `npm run compile`：TypeScript 编译（strict 模式）
- `npm test`：编译后运行 `node --test` 单元测试（纯逻辑，不打真实网络）
- `npm run test:extension`：扩展宿主内集成测试（`@vscode/test-electron` 拉起独立 VSCode 实例，验证命令注册、配置默认值与悬停行为；fixture workspace 把 baseUrl 指向 `127.0.0.1:1`，不依赖外网即可确定性走完错误分支）

### 手动验证：重启后的预览恢复

跨进程重启的预览恢复（T6）无法用集成测试覆盖——测试宿主内只能验证同一份代码路径，真正的「重开 VSCode 后恢复的标签自动重翻」需人工走一遍：

1. **F5** 启动 Extension Development Host，打开一个 Markdown 文件，执行「打开 Markdown 翻译预览」，确认预览正常渐进翻译（块逐个出译文）；
2. 完全退出该 VSCode 实例（macOS ⌘Q），再重新打开同一工作区（预览标签依赖窗口会话恢复，若未恢复请检查 `window.restoreWindows` 设置不为 `none`）；
3. 预期：恢复的预览标签**自动重翻**——先整篇原文（行尾转圈标记），随后逐块渐进出译文，全程无需手动刷新或重新执行命令；
4. 顺带可验证：重开后再次执行「打开 Markdown 翻译预览」命令，应聚焦已有预览标签并补翻此前失败的块，而不是新开一个预览。
