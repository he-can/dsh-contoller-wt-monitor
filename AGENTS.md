# dsh-contoller 项目指令

- 本仓库是 DSH Desktop 插件 @local/antigravity-monitor（desktop profile 以 link 指向主工作区安装）。在 DSH 会话内开发本插件以 DSH 子 agent + 独立 worktree 为主，不用本插件的外部 agent 处理核心开发（曾因自循环失控）；Codex 仅可用于细节补充或前端美化等低风险小改动。上游直派或 headless 模式按全局例外直接执行。
- 改 Host 代码（index.js、lib/*.js）并合回主工作区后，须提醒用户重启 DSH Desktop 生效，再做实机端到端验证；client.js 走客户端 HMR。
- 自动化测试在 worktree 根运行 `& "$env:USERPROFILE\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe" --test`，只用 test-fixtures/ 假子进程或本地 Mock，不启动真实外部 agent；仅用户要求或重启后的实机端到端验证允许启动真实外部运行。
- 改 UI 文案或外部行为时同步更新 client.js 内置中英文字典、locale/en.json、locale/zh.json、docs/DETAIL.md、docs/DETAIL.zh.md 与 README.md；client.js 改动需跑前端测试。
- 不改 ~/.dsh 用户配置；临时验证脚本与产物仅放 verification/（.gitignore 忽略，用完清理）；主会话可在此执行实机验证与留存产物（编写临时脚本仍交子 agent）。
