![会话面板中的只读监控分区，显示 Antigravity 与 Codex 运行的步骤、工具调用和 token 统计](preview.svg)

运行卡片还会在 token 行下方显示上下文占用（已用 / 窗口 / 百分比，窗口未知时显示已用，无数据时不显示）。插件启动的外部运行通过 `autoCompactThresholdTokens`（默认 320000）启用原生 auto-compaction：Codex 传入 `-c model_auto_compact_token_limit=<n>`，Antigravity 传入环境变量 `AGY_CLI_AUTO_COMPACT_OVERRIDE=<n>`。数据来源与限制见 README。
