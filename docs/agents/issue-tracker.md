# Issue tracker: GitHub

本仓库的 issue 与 spec 都存为 GitHub issue。所有操作用 `gh` CLI。

## 约定

- **创建 issue**:`gh issue create --title "..." --body "..."`。多行 body 用 heredoc。
- **读取 issue**:`gh issue view <number> --json number,title,body,labels,comments`。
- **列出 issue**:`gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'`,按需加 `--label` 与 `--state` 过滤。
- **设为父 issue 的子 issue**:`gh issue create --parent <parent> ...`,或事后 `gh issue edit <parent> --add-sub-issue <child>`(gh 2.94+)。旧版 gh:`gh api --method POST repos/<owner>/<repo>/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>`(数据库 id,见下文「阻塞关系」)。无子 issue 功能时,在子 issue body 顶部写 `Part of #<parent>`。
- **阻塞关系**:用 GitHub 原生 issue 依赖(UI 可见的权威表示)。加边:`gh issue create --blocked-by <n>,<n> ...` 或 `gh issue edit <child> --add-blocked-by <blocker>`(gh 2.94+)。旧版 gh:`gh api --method POST repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`,其中 `<blocker-db-id>` 是 blocker 的数字**数据库 id**(`gh api repos/<owner>/<repo>/issues/<n> --jq .id`),不是 `#number` 也不是 `node_id`。依赖不可用时,回退到子 issue body 顶部的 `Blocked by: #<n>, #<n>` 一行。所有 blocker 关闭后 ticket 才算解除阻塞。
- **统计未关闭的 blocker**:`gh api repos/<owner>/<repo>/issues/<n> --jq .issue_dependencies_summary.blocked_by`(只算未关闭;0 即可开工)。`gh issue view <n> --json blockedBy` 会连已关闭的 blocker 一起列出,需过滤:`--jq '[.blockedBy.nodes[] | select(.state == "OPEN")] | length'`。
- **评论**:`gh issue comment <number> --body "..."`
- **打 / 移除标签**:`gh issue edit <number> --add-label "..."` / `--remove-label "..."`
- **关闭**:先 `gh issue comment <number> --body "..."` 发说明,再 `gh issue close <number>`。对已关闭的 issue,`gh issue close --comment` 会丢掉评论但仍以退出码 0 结束。

仓库从 `git remote -v` 推断;在 clone 内运行时 `gh` 自动识别。

只向用户自己的仓库提 issue。除非用户本人拥有,绝不提交到 `mattpocock/skills`(这些 skill 的来源仓库)。fork 中 `gh` 可能默认指向上游父仓库,所以会话内第一次 `gh issue create` 之前,用 `gh repo view --json nameWithOwner` 核对目标,不是用户的仓库时先与用户确认。

## Pull requests as a triage surface

**PR 作为请求入口:否。** _(若本仓库把外部 PR 当功能请求处理,改为 `yes`,`/triage` 读这个开关)_

设为 `yes` 时,PR 与 issue 走相同的标签与状态,用对应的 `gh pr` 命令:

- **读 PR**:`gh pr view <number>`,再 `gh pr view <number> --comments`(无 TTY 时 `--comments` 只打评论不打 body),`gh pr diff <number>` 看差异。
- **列出待 triage 的外部 PR**:`gh api --paginate 'repos/{owner}/{repo}/pulls?state=open' --jq '.[] | select(.author_association | IN("OWNER","MEMBER","COLLABORATOR") | not) | {number, title, author: .user.login, author_association, labels: [.labels[].name]}'`。
- **评论 / 标签 / 关闭**:`gh pr comment`、`gh pr edit --add-label` / `--remove-label`、`gh pr close`。

GitHub 的 issue 与 PR 共用一个编号空间,裸 `#42` 可能是任意一种:用 `gh pr view 42` 解析,失败再 `gh issue view 42`。

## skill 说「发布到 issue tracker」时

创建一个 GitHub issue。

## skill 说「取相关 ticket」时

按上文「读取 issue」操作。

## Wayfinding 操作

供 `/wayfinder` 使用。**map** 是一个 issue,**子** issue 是 ticket。

- **Map**:单个 issue,打 `wayfinder:map` 标签,body 装 Notes / Decisions-so-far / Fog。`gh issue create --label wayfinder:map`。
- **子 ticket**:作为 map 的 GitHub 子 issue 关联(见「设为父 issue 的子 issue」)。子 issue 功能不可用时,把子项加进 map body 的任务清单,并在子 ticket body 顶部写 `Part of #<map>`。标签:`wayfinder:<type>`(`research` / `prototype` / `grilling` / `task`)。被认领后 assignee 为驱动的开发。
- **阻塞**:见「约定」里的「阻塞关系」。
- **Frontier 查询**:按 map 顺序列出无 assignee、无未关闭 blocker 的开放子 issue,第一个胜出。`gh api --paginate repos/{owner}/{repo}/issues/<map>/sub_issues --jq '.[] | select(.state == "open" and (.assignees | length) == 0 and .issue_dependencies_summary.blocked_by == 0) | "#\(.number) \(.title)"'`。无子 issue 功能时,从 map 的任务清单读子项,剔除有 assignee 或 `Blocked by` 行含未关闭 issue 的。
- **认领**:`gh issue edit <n> --add-assignee @me`,会话的第一个写操作。
- **解决**:`gh issue comment <n> --body "<answer>"`,然后 `gh issue close <n>`,再把上下文指针(gist + 链接)追加到 map 的 Decisions-so-far。
