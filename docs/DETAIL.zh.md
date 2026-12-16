![会话面板中的只读监控分区，显示 Antigravity 与 Codex 运行的步骤、工具调用和 token 统计](preview.svg)

运行卡片还会在 token 行下方显示上下文占用（已用 / 窗口 / 百分比，窗口未知时显示已用，无数据时不显示）。插件启动的外部运行通过 `autoCompactThresholdTokens`（默认 320000）配置原生 auto-compaction 阈值：面板「默认模型」设置区可配置并保存到插件自己的 `defaults.json` 顶层字段（优先级：面板保存值 > 插件 Config，`0` 表示禁用，保存后对新启动的运行生效，非法值返回 `invalidAutoCompactThreshold`）；但目前仅对 Codex 生效（传入 `-c model_auto_compact_token_limit=<n>`）；Antigravity 仍会传入 `AGY_CLI_AUTO_COMPACT_OVERRIDE=<n>`，但 `agy` 1.5.31 的 ACP 模式不读取该环境变量（只在 TUI 与 `--print` 模式生效，ACP 无对应参数），因此 Antigravity 使用默认压缩阈值，仅显示上下文占用。数据来源与限制见 README。
