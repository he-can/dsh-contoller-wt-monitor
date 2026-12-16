![会话面板中的只读监控分区，显示 Antigravity 与 Codex 运行的步骤、工具调用和 token 统计](preview.svg)

Run cards also show context usage (used / window / percent, or used with an unknown window; hidden when no context data is available). Plugin-launched runs apply native auto-compaction through `autoCompactThresholdTokens` (default 320000; Codex `-c model_auto_compact_token_limit=<n>`, Antigravity `AGY_CLI_AUTO_COMPACT_OVERRIDE=<n>`). See the README for data sources and limits.
