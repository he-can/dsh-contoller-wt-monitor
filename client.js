window.__ModuleLoader__.load({
  id: '@local/antigravity-monitor',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'antigravityMonitor'
    const TAB_KIND = 'antigravity-monitor'
    const TAB_ID = '@local/antigravity-monitor/sidebar'
    const zh = {
      'section.title': '外部运行',
      'tab.title': '外部运行',
      'tab.description': '在右侧边栏标签页中监控本会话的 Antigravity 与 Codex 运行',
      'sidebar.open': '在侧边栏打开',
      'sidebar.openHint': '在右侧边栏以标签页打开「外部运行」',
      'meta.updated': '更新于 {time}',
      'meta.count': '本会话 {count} 个运行',
      'meta.polling': '轮询 #{count}',
      'meta.sessionMissing': '未找到本会话日志，无法确认外部 agent 运行的归属',
      'meta.noDispatch': '本会话还没有发起外部 agent 调用',
      'meta.sessionMatched': '本会话 {prompts} 次外部 agent 调用，匹配到 {matched} 个运行',
      'meta.sessionBound': '本会话已绑定 {matched} 个运行',
      'empty.title': '本会话还没有外部 agent 运行',
      'empty.hint': 'AI 在本会话调用 run_external_agent（或 subagent_antigravity / subagent_codex）后会出现在这里。',
      'status.running': '运行中',
      'status.done': '已完成',
      'status.failed': '失败',
      'summary': '总结',
      'lastStep': '最后一步',
      'tokens.input': '输入 {n}',
      'tokens.cache': '缓存 {n}',
      'tokens.output': '输出 {n}',
      'tokens.total': '合计 {n}',
      'context.known': '上下文 {used} / {window} ({percent}%)',
      'context.noWindow': '上下文 {used}（窗口未知）',
      'step.user': '用户',
      'step.assistant': '助手',
      'step.thinking': '思考',
      'step.toolCall': '工具调用',
      'step.toolResult': '工具结果',
      'step.system': '系统',
      'step.event': '事件',
      'step.showing': '仅显示最后 {shown} 步（共 {total} 步）',
      'tool.running': '进行中',
      'tool.done': '完成',
      'tool.failed': '失败',
      'error.title': '刷新失败：{message}',
      'refresh.loading': '加载中…',
      'untitled': '（无标题）',
      'step.tokenLine': '输入 {input} · 缓存 {cache} · 输出 {output}',
      'defaults.title': '默认模型',
      'defaults.hint': 'AI 调用 run_external_agent 时默认使用这里的模型、思考强度、权限与子代理限制；权限和子代理限制是用户级设置，AI 不能通过工具参数更改；对话中也可以让 AI 指定其他模型。',
      'defaults.model': '默认模型',
      'defaults.effort': '默认思考强度',
      'defaults.permission': '权限',
      'defaults.permission.readonly': '只读',
      'defaults.permission.allow': '允许',
      'defaults.permissionNote': '「允许」允许外部 agent 修改文件、执行命令；这是用户级设置，AI 不能通过工具参数更改。',
      'defaults.save': '保存',
      'defaults.saving': '保存中…',
      'defaults.saved': '默认模型已保存',
      'defaults.loading': '正在探测模型选项…',
      'defaults.loadFailed': '模型选项加载失败。',
      'defaults.retry': '重试',
      'defaults.fallbackNote': '模型探测失败，当前显示内置回退列表；保存时不做模型校验。',
      'defaults.autoCompactNote': '自动压缩阈值：0 表示禁用；目前仅对 Codex 生效，Antigravity（agy acp 1.5.31）忽略该阈值，只显示上下文占用并使用默认压缩阈值。保存后对新启动的运行生效。',
      'defaults.autoCompactThreshold': '自动压缩阈值（token）',
      'defaults.error.invalidBody': '请求无效。',
      'defaults.error.invalidDefaults': '没有可保存的默认模型。',
      'defaults.error.invalidHarness': '外部 agent 无效。',
      'defaults.error.invalidModel': '模型无效，请重新选择。',
      'defaults.error.invalidEffort': '思考强度无效，请重新选择。',
      'defaults.error.invalidPermission': '权限取值无效。',
      'defaults.error.invalidAutoCompactThreshold': '自动压缩阈值必须是 0 或 10000–10000000 之间的正整数。',
      'defaults.error.invalidAllowSubagents': '「允许执行子代理」的取值无效。',
      'defaults.error.invalidMaxDepth': '嵌套层数上限必须是 0–8 的整数。',
      'defaults.error.invalidMaxConcurrent': '同时运行的子代理上限必须是 1–16 的整数。',
      'defaults.error.invalidJson': '请求格式无效。',
      'defaults.error.bodyTooLarge': '请求过大。',
      'defaults.error.forbidden': '没有权限。',
      'defaults.error.saveFailed': '保存失败。',
      'defaults.error.unavailable': '插件正在关闭，请稍后重试。',
      'defaults.error.network': '网络错误。',
      'defaults.error.generic': '保存失败（HTTP {status}）。',
      'defaults.subagents.allow': '允许执行子代理',
      'defaults.subagents.maxDepth': '嵌套层数上限（0–8）',
      'defaults.subagents.maxConcurrent': '同时运行上限（1–16）',
      'defaults.subagents.antigravityNote': 'Antigravity 通过指令约束（软限制），不是硬性拦截。0 层 = 不能再启动子代理；1 层 = 子代理不能再启动子代理。',
      'defaults.subagents.codexNote': 'Codex 通过启动配置硬性限制（agents.max_depth / max_concurrent_threads_per_session）。0 层 = 不能再启动子代理。',
      'run.model': '模型 {model}',
      'run.effort': '思考强度 {effort}',
      'run.modelEffort': '模型 {model} · 思考强度 {effort}',
      'run.error.spawn': '外部 agent 启动失败。',
      'run.error.protocol': '与外部 agent 的协议握手失败。',
      'run.error.timeout': '外部 agent 运行超时。',
      'run.error.stopped': '外部 agent 未正常完成即停止。',
      'run.error.turnFailed': '外部 agent 返回失败。',
      'run.error.options': '无法应用所选模型或思考强度。',
      'run.error.cancelled': '运行已取消。',
      'run.error.warningTimeout': '告警提醒后用户超时未响应，运行已自动停止。',
      'run.error.unknown': '外部 agent 运行失败。',
      'run.stop': '停止',
      'run.stopping': '停止中…',
      'run.stopRequested': '已请求停止，等待运行结束…',
      'run.warning.stalled': '疑似卡住：已 {duration} 无进展',
      'run.warning.possibleLoop': '疑似死循环：{tool} 已重复 {count} 次',
      'cancel.error.invalidBody': '停止请求无效。',
      'cancel.error.invalidSession': '会话无效。',
      'cancel.error.invalidLaunch': '运行标识无效。',
      'cancel.error.notFound': '找不到该运行，或它不属于当前会话。',
      'cancel.error.notRunning': '该运行已结束。',
      'cancel.error.forbidden': '没有权限。',
      'cancel.error.invalidJson': '请求格式无效。',
      'cancel.error.bodyTooLarge': '请求过大。',
      'cancel.error.network': '网络错误。',
      'cancel.error.generic': '停止失败（HTTP {status}）。',
    }
    const en = {
      'section.title': 'External runs',
      'tab.title': 'External runs',
      'tab.description': 'Monitor this session\'s Antigravity and Codex runs in a right sidebar tab',
      'sidebar.open': 'Open in sidebar',
      'sidebar.openHint': 'Open External runs as a right sidebar tab',
      'meta.updated': 'Updated {time}',
      'meta.count': '{count} runs in this session',
      'meta.polling': 'Poll #{count}',
      'meta.sessionMissing': 'Session log not found; external agent runs cannot be attributed to this session',
      'meta.noDispatch': 'No external agent calls from this session yet',
      'meta.sessionMatched': '{prompts} external agent calls in this session, {matched} runs matched',
      'meta.sessionBound': '{matched} runs bound to this session',
      'empty.title': 'No external agent runs in this session yet',
      'empty.hint': 'Runs appear here after the AI calls run_external_agent (or subagent_antigravity / subagent_codex) in this session.',
      'status.running': 'Running',
      'status.done': 'Done',
      'status.failed': 'Failed',
      'summary': 'Summary',
      'lastStep': 'Last step',
      'tokens.input': 'in {n}',
      'tokens.cache': 'cache {n}',
      'tokens.output': 'out {n}',
      'tokens.total': 'total {n}',
      'context.known': 'Context {used} / {window} ({percent}%)',
      'context.noWindow': 'Context {used} (window unknown)',
      'step.user': 'User',
      'step.assistant': 'Assistant',
      'step.thinking': 'Thinking',
      'step.toolCall': 'Tool call',
      'step.toolResult': 'Tool result',
      'step.system': 'System',
      'step.event': 'Event',
      'step.showing': 'Showing the last {shown} of {total} steps',
      'tool.running': 'running',
      'tool.done': 'done',
      'tool.failed': 'failed',
      'error.title': 'Refresh failed: {message}',
      'refresh.loading': 'Loading…',
      'untitled': '(untitled)',
      'step.tokenLine': 'in {input} · cache {cache} · out {output}',
      'defaults.title': 'Default models',
      'defaults.hint': 'These models, reasoning efforts, permissions and subagent limits are used by default when the AI calls run_external_agent. Permissions and subagent limits are user settings the AI cannot change through tool arguments. The AI can also be asked to use another model.',
      'defaults.model': 'Default model',
      'defaults.effort': 'Default reasoning effort',
      'defaults.permission': 'Permission',
      'defaults.permission.readonly': 'Read-only',
      'defaults.permission.allow': 'Allow',
      'defaults.permissionNote': 'Allow lets the external agent modify files and run commands. This is a user setting; the AI cannot change it through tool arguments.',
      'defaults.save': 'Save',
      'defaults.saving': 'Saving…',
      'defaults.saved': 'Default models saved',
      'defaults.loading': 'Detecting available models…',
      'defaults.loadFailed': 'Could not load model choices.',
      'defaults.retry': 'Retry',
      'defaults.fallbackNote': 'Model detection failed; showing the built-in fallback list and saving without model validation.',
      'defaults.autoCompactNote': 'Auto-compaction threshold: 0 disables it; it currently applies only to Codex, while Antigravity (agy acp 1.5.31) ignores this threshold and only displays context usage using its default compaction threshold. Changes take effect for newly started runs.',
      'defaults.autoCompactThreshold': 'Auto-compaction threshold (tokens)',
      'defaults.error.invalidBody': 'Invalid request.',
      'defaults.error.invalidDefaults': 'Nothing to save.',
      'defaults.error.invalidHarness': 'Invalid external agent.',
      'defaults.error.invalidModel': 'Invalid model. Choose another.',
      'defaults.error.invalidEffort': 'Invalid effort. Choose another.',
      'defaults.error.invalidPermission': 'Invalid permission value.',
      'defaults.error.invalidAutoCompactThreshold': 'Auto-compaction threshold must be 0 or a positive integer between 10000 and 10000000.',
      'defaults.error.invalidAllowSubagents': 'Invalid allow-subagents value.',
      'defaults.error.invalidMaxDepth': 'Subagent nesting depth must be an integer from 0 to 8.',
      'defaults.error.invalidMaxConcurrent': 'Concurrent subagent limit must be an integer from 1 to 16.',
      'defaults.error.invalidJson': 'Malformed request.',
      'defaults.error.bodyTooLarge': 'Request is too large.',
      'defaults.error.forbidden': 'Permission denied.',
      'defaults.error.saveFailed': 'Could not save.',
      'defaults.error.unavailable': 'The plugin is unloading. Try again shortly.',
      'defaults.error.network': 'Network error.',
      'defaults.error.generic': 'Could not save (HTTP {status}).',
      'defaults.subagents.allow': 'Allow subagents',
      'defaults.subagents.maxDepth': 'Max nesting depth (0–8)',
      'defaults.subagents.maxConcurrent': 'Max concurrent subagents (1–16)',
      'defaults.subagents.antigravityNote': 'Antigravity enforces this through prompt instructions (advisory, not a hard block). Depth 0 = no subagents; depth 1 = subagents cannot start further subagents.',
      'defaults.subagents.codexNote': 'Codex enforces this with launch config (agents.max_depth / max_concurrent_threads_per_session). Depth 0 = no subagents.',
      'run.model': 'Model {model}',
      'run.effort': 'Effort {effort}',
      'run.modelEffort': 'Model {model} · Effort {effort}',
      'run.error.spawn': 'The external agent failed to start.',
      'run.error.protocol': 'The external agent handshake failed.',
      'run.error.timeout': 'The external agent run timed out.',
      'run.error.stopped': 'The external agent stopped before finishing.',
      'run.error.turnFailed': 'The external agent reported a failed turn.',
      'run.error.options': 'The selected model or effort could not be applied.',
      'run.error.cancelled': 'The run was cancelled.',
      'run.error.warningTimeout': 'The run was stopped automatically because no user response arrived after a warning.',
      'run.error.unknown': 'The external agent run failed.',
      'run.stop': 'Stop',
      'run.stopping': 'Stopping…',
      'run.stopRequested': 'Stop requested; waiting for the run to end…',
      'run.warning.stalled': 'Possible stall: no progress for {duration}',
      'run.warning.possibleLoop': 'Possible loop: {tool} repeated {count} times',
      'cancel.error.invalidBody': 'Invalid stop request.',
      'cancel.error.invalidSession': 'Invalid session.',
      'cancel.error.invalidLaunch': 'Invalid run identifier.',
      'cancel.error.notFound': 'Run not found, or it does not belong to this session.',
      'cancel.error.notRunning': 'The run has already ended.',
      'cancel.error.forbidden': 'Permission denied.',
      'cancel.error.invalidJson': 'Malformed request.',
      'cancel.error.bodyTooLarge': 'Request is too large.',
      'cancel.error.network': 'Network error.',
      'cancel.error.generic': 'Could not stop the run (HTTP {status}).',
    }
    const CSS = `
@keyframes agm-pulse { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.45; transform: scale(0.82); } }
.agm-section { display: flex; flex-direction: column; gap: 10px; padding: 4px 2px 12px; color: var(--dsw-alias-label-primary); font-family: var(--dsw-font-family, inherit); font-size: 12px; line-height: 1.45; min-width: 0; }
.agm-section *, .agm-section *::before, .agm-section *::after { box-sizing: border-box; }
.agm-topbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; min-width: 0; }
.agm-meta { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 10px; flex: 1 1 auto; min-width: 0; padding: 4px 8px; border-radius: var(--dsw-radius-sm, 7px); background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1)); border: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-tertiary); font-size: 11px; font-variant-numeric: tabular-nums; }
.agm-error { padding: 6px 9px; border-radius: var(--dsw-radius-sm, 7px); border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 35%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); color: var(--dsw-alias-state-error-primary); font-size: 11px; line-height: 1.45; overflow-wrap: anywhere; }
.agm-note { color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 1.45; }
.agm-session-note { padding: 0 2px; color: var(--dsw-alias-label-tertiary); font-size: 11px; }
.agm-runs-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.agm-card { position: relative; display: flex; flex-direction: column; gap: 7px; padding: 10px 11px 10px 13px; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md, 10px); background: var(--dsw-alias-bg-layer-1); min-width: 0; contain: layout style; transition: border-color 150ms ease, background-color 150ms ease; }
.agm-card::before { content: ''; position: absolute; left: 0; top: 8px; bottom: 8px; width: 3px; border-radius: 0 3px 3px 0; background: transparent; transition: background-color 150ms ease; }
.agm-card:hover { border-color: var(--dsw-alias-border-l3, var(--dsw-alias-border-l2)); }
.agm-card[data-status='running'] { border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 55%, var(--dsw-alias-border-l2)); }
.agm-card[data-status='running']::before { background: var(--dsw-alias-state-business-primary); }
.agm-card[data-status='done']::before { background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 60%, transparent); }
.agm-card[data-status='failed'] { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, var(--dsw-alias-border-l2)); }
.agm-card[data-status='failed']::before { background: var(--dsw-alias-state-error-primary); }
.agm-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
.agm-card-head { display: flex; flex-direction: column; gap: 5px; width: 100%; padding: 0; border: 0; background: transparent; color: inherit; text-align: left; font: inherit; cursor: pointer; }
.agm-card-head:focus-visible { outline: 2px solid var(--dsw-alias-state-focus-ring, var(--dsw-alias-brand-primary)); outline-offset: 3px; border-radius: 6px; }
.agm-head-top { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; width: 100%; }
.agm-caret { display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; border-radius: 4px; color: var(--dsw-alias-label-tertiary); font-size: 10px; transition: transform 160ms ease, background-color 150ms ease, color 150ms ease; flex-shrink: 0; }
.agm-card-head:hover .agm-caret { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-3)); color: var(--dsw-alias-label-primary); }
.agm-card-head[aria-expanded='true'] .agm-caret { transform: rotate(90deg); }
.agm-harness { display: inline-flex; align-items: center; padding: 1px 7px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-3); color: var(--dsw-alias-label-secondary); font-size: 10px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; line-height: 1.5; }
.agm-card[data-harness='antigravity'] .agm-harness { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 28%, transparent); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 13%, transparent); color: var(--dsw-alias-brand-primary); }
.agm-card[data-harness='codex'] .agm-harness { border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 28%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 12%, transparent); color: var(--dsw-alias-state-success-primary); }
.agm-id { font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-size: 11px; color: var(--dsw-alias-label-tertiary); font-variant-numeric: tabular-nums; }
.agm-status { display: inline-flex; align-items: center; gap: 5px; margin-left: auto; padding: 1px 7px; border-radius: 999px; font-size: 10.5px; font-weight: 600; line-height: 1.5; }
.agm-status::before { content: ''; width: 6px; height: 6px; border-radius: 999px; background: currentColor; flex-shrink: 0; }
.agm-status[data-status='running'] { background: var(--dsw-alias-state-business-tertiary, color-mix(in srgb, var(--dsw-alias-state-business-primary) 14%, transparent)); color: var(--dsw-alias-state-business-primary); }
.agm-status[data-status='running']::before { animation: agm-pulse 1.5s ease-in-out infinite; }
.agm-status[data-status='done'] { background: var(--dsw-alias-state-success-tertiary, color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, transparent)); color: var(--dsw-alias-state-success-primary); }
.agm-status[data-status='failed'] { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 14%, transparent); color: var(--dsw-alias-state-error-primary); }
.agm-run-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; padding-top: 2px; }
.agm-stop { display: inline-flex; align-items: center; gap: 4px; padding: 3px 10px; border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, transparent); border-radius: 6px; background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent); color: var(--dsw-alias-state-error-primary); font: inherit; font-size: 11px; font-weight: 600; cursor: pointer; transition: background-color 150ms ease, border-color 150ms ease; }
.agm-stop:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover-danger, color-mix(in srgb, var(--dsw-alias-state-error-primary) 18%, transparent)); border-color: var(--dsw-alias-state-error-primary); }
.agm-stop:disabled { opacity: 0.5; cursor: default; }
.agm-stop:focus-visible { outline: 2px solid var(--dsw-alias-state-focus-ring, var(--dsw-alias-brand-primary)); outline-offset: 2px; }
.agm-warnings { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.agm-warning { padding: 5px 9px; border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary)) 35%, transparent); border-left: 3px solid var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary)); border-radius: 7px; background: var(--dsw-alias-state-warn-tertiary, color-mix(in srgb, var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary)) 12%, transparent)); color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary))); font-size: 11px; font-weight: 600; overflow-wrap: anywhere; }
.agm-model { color: var(--dsw-alias-label-secondary); font-size: 11px; overflow-wrap: anywhere; }
.agm-head-summary { color: var(--dsw-alias-label-tertiary); font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
.agm-head-summary[data-kind='summary'] { padding: 4px 8px; border-left: 2px solid var(--dsw-alias-border-l3, var(--dsw-alias-border-l2)); border-radius: 0 6px 6px 0; background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-3)); color: var(--dsw-alias-label-secondary); white-space: pre-wrap; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; }
.agm-body { display: flex; flex-direction: column; gap: 7px; padding-top: 6px; border-top: 1px solid var(--dsw-alias-border-l1); min-width: 0; }
.agm-body[hidden] { display: none; }
.agm-summary { display: flex; flex-direction: column; gap: 3px; min-width: 0; padding: 7px 9px; border: 1px solid var(--dsw-alias-border-l1); border-left: 2px solid var(--dsw-alias-brand-primary); border-radius: 8px; background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-3)); }
.agm-summary .agm-label { font-size: 10.5px; font-weight: 600; letter-spacing: 0.03em; color: var(--dsw-alias-label-tertiary); }
.agm-summary-text { color: var(--dsw-alias-label-primary); white-space: pre-wrap; overflow-wrap: anywhere; max-height: 200px; overflow-y: auto; scrollbar-width: thin; }
.agm-title { color: var(--dsw-alias-label-primary); font-weight: 500; line-height: 1.45; overflow-wrap: anywhere; }
.agm-line { color: var(--dsw-alias-label-secondary); font-size: 11.5px; overflow-wrap: anywhere; }
.agm-label { color: var(--dsw-alias-label-tertiary); }
.agm-usage { color: var(--dsw-alias-label-tertiary); font-size: 11px; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.agm-metrics { display: flex; flex-direction: column; gap: 5px; padding: 6px 8px; border-radius: 7px; background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-3)); border: 1px solid var(--dsw-alias-border-l1); }
.agm-context { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.agm-context-bar { width: 100%; height: 4px; border-radius: 999px; background: var(--dsw-alias-border-l1); overflow: hidden; }
.agm-context-fill { height: 100%; border-radius: 999px; background: var(--dsw-alias-brand-primary); transition: width 240ms ease, background-color 240ms ease; }
.agm-context-fill[data-level='warn'] { background: var(--dsw-alias-state-warn-primary, var(--dsw-alias-brand-primary)); }
.agm-context-fill[data-level='high'] { background: var(--dsw-alias-state-error-primary); }
.agm-steps { display: flex; flex-direction: column; gap: 6px; max-height: 260px; overflow-y: auto; margin: 0; padding: 8px 2px 2px 10px; border-top: 1px solid var(--dsw-alias-border-l1); list-style: none; scrollbar-width: thin; }
.agm-steps-hint { color: var(--dsw-alias-label-tertiary); font-size: 10.5px; padding-bottom: 2px; }
.agm-step { position: relative; display: flex; flex-direction: column; gap: 3px; padding: 0 0 6px 10px; border-left: 1px solid var(--dsw-alias-border-l2); min-width: 0; }
.agm-step:last-child { padding-bottom: 0; border-left-color: transparent; }
.agm-step::before { content: ''; position: absolute; left: -3.5px; top: 5px; width: 6px; height: 6px; border-radius: 999px; background: var(--dsw-alias-border-l3, var(--dsw-alias-label-tertiary)); }
.agm-step[data-status='failed']::before { background: var(--dsw-alias-state-error-primary); }
.agm-step-head { display: flex; align-items: baseline; gap: 6px; color: var(--dsw-alias-label-secondary); }
.agm-step-kind { font-size: 11.5px; font-weight: 600; color: var(--dsw-alias-label-primary); }
.agm-step[data-status='failed'] .agm-step-kind { color: var(--dsw-alias-state-error-primary); }
.agm-step-meta { margin-left: auto; color: var(--dsw-alias-label-tertiary); font-size: 10.5px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.agm-text, .agm-think, .agm-tool, .agm-step-error { overflow-wrap: anywhere; }
.agm-text { color: var(--dsw-alias-label-primary); font-size: 11.5px; line-height: 1.45; }
.agm-think { padding-left: 7px; border-left: 2px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-tertiary); font-size: 11px; font-style: italic; line-height: 1.4; }
.agm-step-error { color: var(--dsw-alias-state-error-primary); font-size: 11px; }
.agm-tool { display: flex; flex-wrap: wrap; align-items: center; gap: 3px 6px; padding: 3px 6px; border-radius: 6px; background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-3)); border: 1px solid var(--dsw-alias-border-l1); }
.agm-tool-name { font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-size: 11px; font-weight: 600; color: var(--dsw-alias-label-primary); }
.agm-tool-args { font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-size: 10.5px; color: var(--dsw-alias-label-secondary); }
.agm-tool-status { padding: 0 5px; border-radius: 999px; background: var(--dsw-alias-bg-layer-3); color: var(--dsw-alias-label-tertiary); font-size: 10px; font-weight: 500; line-height: 1.6; }
.agm-tool-status[data-status='running'] { background: var(--dsw-alias-state-business-tertiary, color-mix(in srgb, var(--dsw-alias-state-business-primary) 14%, transparent)); color: var(--dsw-alias-state-business-primary); }
.agm-tool-status[data-status='done'] { background: var(--dsw-alias-state-success-tertiary, color-mix(in srgb, var(--dsw-alias-state-success-primary) 12%, transparent)); color: var(--dsw-alias-state-success-primary); }
.agm-tool-status[data-status='failed'] { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 14%, transparent); color: var(--dsw-alias-state-error-primary); }
.agm-empty { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 6px; padding: 20px 14px; border: 1px dashed var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md, 10px); background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1)); }
.agm-empty-icon { display: inline-flex; align-items: center; justify-content: center; width: 30px; height: 30px; border-radius: 8px; background: var(--dsw-alias-bg-layer-3); color: var(--dsw-alias-label-tertiary); }
.agm-empty-title { color: var(--dsw-alias-label-primary); font-weight: 500; font-size: 12px; }
.agm-defaults { display: flex; flex-direction: column; gap: 6px; }
.agm-defaults-toggle { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 10px; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md, 10px); background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1)); color: var(--dsw-alias-label-primary); font: inherit; font-weight: 600; cursor: pointer; text-align: left; transition: background-color 150ms ease, border-color 150ms ease; }
.agm-defaults-toggle:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-3)); border-color: var(--dsw-alias-border-l3, var(--dsw-alias-border-l2)); }
.agm-defaults-toggle[aria-expanded='true'] { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 45%, var(--dsw-alias-border-l2)); background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1)); }
.agm-defaults-toggle:focus-visible { outline: 2px solid var(--dsw-alias-state-focus-ring, var(--dsw-alias-brand-primary)); outline-offset: 2px; }
.agm-defaults-toggle-title { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
.agm-defaults-toggle-icon { color: var(--dsw-alias-label-secondary); flex-shrink: 0; }
.agm-defaults-toggle-caret { display: inline-flex; align-items: center; justify-content: center; color: var(--dsw-alias-label-tertiary); transition: transform 160ms ease; flex-shrink: 0; }
.agm-defaults-toggle[aria-expanded='true'] .agm-defaults-toggle-caret { transform: rotate(180deg); }
.agm-defaults-form { display: flex; flex-direction: column; gap: 10px; padding: 10px 11px; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md, 10px); background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1)); }
.agm-defaults-row { display: flex; flex-direction: column; gap: 7px; min-width: 0; padding: 9px 10px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-sm, 8px); background: var(--dsw-alias-bg-layer-1); }
.agm-defaults-harness { display: inline-flex; align-items: center; gap: 6px; color: var(--dsw-alias-label-primary); font-size: 12px; font-weight: 600; letter-spacing: 0.01em; }
.agm-defaults-harness::before { content: ''; width: 7px; height: 7px; border-radius: 999px; background: var(--dsw-alias-label-tertiary); flex-shrink: 0; }
.agm-defaults-row[data-harness='antigravity'] .agm-defaults-harness::before { background: var(--dsw-alias-brand-primary); }
.agm-defaults-row[data-harness='codex'] .agm-defaults-harness::before { background: var(--dsw-alias-state-success-primary); }
.agm-defaults-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: end; gap: 7px; }
.agm-defaults-grid[data-layout='harness'] > .agm-field:first-child { grid-column: 1 / -1; }
.agm-defaults-threshold { display: flex; flex-direction: column; gap: 5px; min-width: 0; padding: 9px 10px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-sm, 8px); background: var(--dsw-alias-bg-layer-1); }
.agm-subagent { display: flex; flex-direction: column; gap: 6px; min-width: 0; padding-top: 8px; border-top: 1px solid var(--dsw-alias-border-l1); }
.agm-subagent .agm-field-label { font-size: 10.5px; line-height: 1.3; }
.agm-checkbox { display: inline-flex; align-items: center; gap: 7px; color: var(--dsw-alias-label-primary); font-size: 11.5px; font-weight: 500; cursor: pointer; user-select: none; }
.agm-checkbox input { width: 14px; height: 14px; margin: 0; accent-color: var(--dsw-alias-brand-primary); cursor: pointer; }
.agm-defaults-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding-top: 2px; }
.agm-defaults-actions .agm-note { color: var(--dsw-alias-state-success-primary); font-weight: 500; }
.agm-defaults-save { padding: 5px 14px; border: 1px solid var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary)); border-radius: 7px; background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary)); color: var(--dsw-alias-label-primary-foreground, #ffffff); font: inherit; font-size: 11.5px; font-weight: 600; cursor: pointer; transition: background-color 150ms ease, border-color 150ms ease, opacity 150ms ease; }
.agm-defaults-save:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover, var(--dsw-alias-brand-primary)); border-color: var(--dsw-alias-button-primary-hover, var(--dsw-alias-brand-primary)); }
.agm-defaults-save:disabled { opacity: 0.5; cursor: default; }
.agm-defaults-save:focus-visible { outline: 2px solid var(--dsw-alias-state-focus-ring, var(--dsw-alias-brand-primary)); outline-offset: 2px; }
.agm-field { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.agm-field-label { color: var(--dsw-alias-label-secondary); font-size: 11px; font-weight: 500; }
.agm-select, .agm-number { width: 100%; height: 29px; padding: 4px 8px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 7px; background-color: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1)); color: var(--dsw-alias-label-primary); font: inherit; font-size: 11.5px; transition: border-color 150ms ease, background-color 150ms ease, box-shadow 150ms ease; }
.agm-select { appearance: none; -webkit-appearance: none; padding-right: 24px; background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12' fill='none'%3E%3Cpath d='M3 4.5L6 7.5L9 4.5' stroke='%238c939d' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E"); background-repeat: no-repeat; background-position: right 7px center; cursor: pointer; text-overflow: ellipsis; }
.agm-number { font-variant-numeric: tabular-nums; }
.agm-select:hover:not(:disabled), .agm-number:hover:not(:disabled) { border-color: var(--dsw-alias-border-l3, var(--dsw-alias-border-l2)); }
.agm-select:disabled, .agm-number:disabled { opacity: 0.48; cursor: default; }
.agm-select:focus-visible, .agm-number:focus-visible { outline: none; border-color: var(--dsw-alias-brand-primary); box-shadow: 0 0 0 2px var(--dsw-alias-state-focus-ring, color-mix(in srgb, var(--dsw-alias-brand-primary) 28%, transparent)); }
.agm-link-button { padding: 0; border: 0; background: transparent; color: var(--dsw-alias-link, var(--dsw-alias-brand-primary)); font: inherit; font-weight: 600; cursor: pointer; text-decoration: underline; }
.agm-section-actions { display: flex; justify-content: flex-end; margin-left: auto; flex-shrink: 0; }
.agm-sidebar-open { display: inline-flex; align-items: center; gap: 5px; padding: 4px 9px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 7px; background: var(--dsw-alias-button-floating-fill, var(--dsw-alias-bg-layer-2, transparent)); color: var(--dsw-alias-label-secondary); font: inherit; font-size: 11px; font-weight: 500; cursor: pointer; transition: background-color 150ms ease, border-color 150ms ease, color 150ms ease; }
.agm-sidebar-open:hover { background: var(--dsw-alias-button-floating-hover, var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-3))); color: var(--dsw-alias-label-primary); border-color: var(--dsw-alias-border-l3, var(--dsw-alias-border-l2)); }
.agm-sidebar-open:focus-visible { outline: 2px solid var(--dsw-alias-state-focus-ring, var(--dsw-alias-brand-primary)); outline-offset: 2px; }
.agm-section[data-agm-surface='sidebar'] { height: 100%; min-height: 0; box-sizing: border-box; overflow-y: auto; overflow-x: hidden; padding: 12px 14px 20px; gap: 10px; scrollbar-width: thin; }
.agm-section[data-agm-surface='sidebar']::-webkit-scrollbar, .agm-steps::-webkit-scrollbar, .agm-summary-text::-webkit-scrollbar { width: 6px; height: 6px; }
.agm-section[data-agm-surface='sidebar']::-webkit-scrollbar-thumb, .agm-steps::-webkit-scrollbar-thumb, .agm-summary-text::-webkit-scrollbar-thumb { border-radius: 999px; background: var(--dsw-alias-border-l2); }
.agm-section[data-agm-surface='sidebar']::-webkit-scrollbar-thumb:hover, .agm-steps::-webkit-scrollbar-thumb:hover, .agm-summary-text::-webkit-scrollbar-thumb:hover { background: var(--dsw-alias-border-l3, var(--dsw-alias-label-tertiary)); }
@media (prefers-reduced-motion: reduce) { .agm-status[data-status='running']::before { animation: none; } .agm-card, .agm-caret, .agm-context-fill, .agm-defaults-toggle, .agm-defaults-toggle-caret, .agm-defaults-save, .agm-select, .agm-number, .agm-sidebar-open, .agm-stop { transition: none; } }
`
    const DEFAULTS_ERROR_CODES = [
      'invalidBody', 'invalidDefaults', 'invalidHarness', 'invalidModel', 'invalidEffort', 'invalidPermission',
      'invalidAutoCompactThreshold', 'invalidAllowSubagents', 'invalidMaxDepth', 'invalidMaxConcurrent',
      'invalidJson', 'bodyTooLarge', 'forbidden', 'saveFailed', 'unavailable', 'network',
    ]
    const RUN_ERROR_CODES = ['spawn', 'protocol', 'timeout', 'stopped', 'turnFailed', 'options', 'cancelled', 'warningTimeout', 'unknown']
    const SUBAGENT_FALLBACK = { allowSubagents: true, maxDepth: 1, maxConcurrent: 4 }
    const SUBAGENT_DEPTH_RANGE = [0, 8]
    const SUBAGENT_CONCURRENT_RANGE = [1, 16]
    function pad(value) { return String(value).padStart(2, '0') }
    function clock(ms, withDate) {
      if (!ms) return ''
      const date = new Date(ms)
      const time = pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds())
      return withDate ? pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + time : time
    }
    function duration(ms) {
      if (ms === null || ms === undefined) return ''
      if (ms < 1000) return ms + ' ms'
      if (ms < 60000) return (ms / 1000).toFixed(1) + 's'
      return Math.floor(ms / 60000) + 'm ' + Math.round((ms % 60000) / 1000) + 's'
    }
    function number(value) { return Number(value || 0).toLocaleString() }
    function toolStatusLabel(t, status) {
      if (status === 'failed') return t('tool.failed')
      if (status === 'running') return t('tool.running')
      return t('tool.done')
    }
    function stepKindLabel(t, step) {
      switch (step.kind) {
        case 'user': return t('step.user')
        case 'assistant': return t('step.assistant')
        case 'thinking': return t('step.thinking')
        case 'tool_call': return t('step.toolCall')
        case 'tool_result': return t('step.toolResult')
        case 'system': return t('step.system')
        default: return step.rawType || t('step.event')
      }
    }
    function harnessName(harness) { return harness === 'antigravity' ? 'Antigravity' : 'Codex' }
    function harnessOf(options, harness) {
      return options && options.harnesses && options.harnesses[harness] ? options.harnesses[harness] : null
    }
    function pickSelection(harnessOptions, modelId, effortId) {
      const models = harnessOptions && Array.isArray(harnessOptions.models) ? harnessOptions.models : []
      if (!models.length) return { model: '', effort: '' }
      const chosen = models.find(model => model.id === modelId)
        || models.find(model => model.id === harnessOptions.defaultModel)
        || models[0]
      const efforts = Array.isArray(chosen.efforts) ? chosen.efforts : []
      const preferred = [effortId, chosen.defaultEffort, harnessOptions.defaultEffort]
        .find(item => item && efforts.some(option => option.id === item))
      const effort = preferred || (efforts[0] ? efforts[0].id : '')
      return { model: chosen.id, effort }
    }
    function normalizePermission(value) {
      return value === 'readonly' || value === 'allow' ? value : ''
    }
    function pickSavedSelection(harnessOptions, saved, fallbackPermission) {
      const subagents = subagentState(saved)
      const permission = normalizePermission(saved && saved.permission)
        || normalizePermission(fallbackPermission) || 'readonly'
      if (!saved || !saved.model) return { ...pickSelection(harnessOptions, '', ''), ...subagents, permission }
      const models = harnessOptions && Array.isArray(harnessOptions.models) ? harnessOptions.models : []
      if (models.some(model => model.id === saved.model)) {
        return { ...pickSelection(harnessOptions, saved.model, saved.effort), ...subagents, permission }
      }
      return { model: saved.model, effort: saved.effort || '', ...subagents, permission }
    }
    function subagentState(source) {
      const value = source && typeof source === 'object' ? source : {}
      return {
        allowSubagents: typeof value.allowSubagents === 'boolean' ? value.allowSubagents : SUBAGENT_FALLBACK.allowSubagents,
        maxDepth: String(Number.isInteger(value.maxDepth) ? value.maxDepth : SUBAGENT_FALLBACK.maxDepth),
        maxConcurrent: String(Number.isInteger(value.maxConcurrent) ? value.maxConcurrent : SUBAGENT_FALLBACK.maxConcurrent),
      }
    }
    function parseSubagentNumber(raw, range) {
      const text = String(raw === null || raw === undefined ? '' : raw).trim()
      if (!/^\d+$/.test(text)) return null
      const value = Number(text)
      return Number.isInteger(value) && value >= range[0] && value <= range[1] ? value : null
    }
    function defaultsErrorText(t, failure) {
      if (!failure) return ''
      if (failure.code && DEFAULTS_ERROR_CODES.includes(failure.code)) {
        return t('defaults.error.' + failure.code)
      }
      return t('defaults.error.generic', { status: failure.status || '' })
    }
    function runModelText(t, run) {
      const model = run.modelFamily || run.model
      const effort = run.effort
      if (model && effort) return t('run.modelEffort', { model, effort })
      if (model) return t('run.model', { model })
      if (effort) return t('run.effort', { effort })
      return ''
    }
    function runErrorText(t, run) {
      if (run.errorCode && RUN_ERROR_CODES.includes(run.errorCode)) return t('run.error.' + run.errorCode)
      return run.error || ''
    }
    function warningText(t, warning) {
      if (!warning || typeof warning !== 'object') return ''
      if (warning.code === 'stalled') return t('run.warning.stalled', { duration: duration(warning.inactiveMs) })
      if (warning.code === 'possibleLoop') {
        return t('run.warning.possibleLoop', { tool: warning.tool || '', count: warning.count || 0 })
      }
      return ''
    }
    const CANCEL_ERROR_CODES = [
      'invalidBody', 'invalidSession', 'invalidLaunch', 'notFound', 'notRunning', 'forbidden', 'invalidJson', 'bodyTooLarge', 'network',
    ]
    function cancelErrorText(t, failure) {
      if (!failure) return ''
      if (failure.code && CANCEL_ERROR_CODES.includes(failure.code)) {
        return t('cancel.error.' + failure.code)
      }
      return t('cancel.error.generic', { status: failure.status || '' })
    }
    function ToolLine({ tool, t }) {
      return h('div', { className: 'agm-tool' }, [
        h('span', { className: 'agm-tool-name' }, tool.name),
        tool.args ? h('span', { className: 'agm-tool-args' }, tool.args) : null,
        h('span', { className: 'agm-tool-status', 'data-status': tool.status }, toolStatusLabel(t, tool.status)),
      ])
    }
    function StepItem({ step, t }) {
      const meta = [clock(step.at), duration(step.durationMs)].filter(Boolean).join(' · ')
      const tokens = step.tokens && step.tokens.input + step.tokens.cacheRead + step.tokens.output > 0
        ? t('step.tokenLine', {
          input: number(step.tokens.input), cache: number(step.tokens.cacheRead), output: number(step.tokens.output),
        })
        : ''
      return h('li', { className: 'agm-step', 'data-status': step.status }, [
        h('div', { className: 'agm-step-head' }, [
          h('span', { className: 'agm-step-kind' }, stepKindLabel(t, step)),
          h('span', { className: 'agm-step-meta' }, meta),
        ]),
        step.think ? h('div', { className: 'agm-think' }, step.think) : null,
        (step.tools || []).map((tool, index) => h(ToolLine, { key: index, tool, t })),
        step.text ? h('div', { className: 'agm-text' }, step.text) : null,
        step.error ? h('div', { className: 'agm-step-error' }, step.error) : null,
        tokens ? h('div', { className: 'agm-usage' }, tokens) : null,
      ])
    }
    function lastStepText(t, run) {
      const last = run.lastStep
      if (!last) return ''
      const parts = [stepKindLabel(t, last)]
      if (last.tools && last.tools.length) parts.push(last.tools.join(', '))
      if (last.text) parts.push(last.text)
      return parts.join(' · ')
    }
    function RunCard({ run, t, monitorSessionId }) {
      const tokens = run.tokens || { input: 0, cacheRead: 0, output: 0, total: 0 }
      const steps = run.steps || []
      const status = run.status || 'done'
      const [open, setOpen] = React.useState(status === 'running')
      const touched = React.useRef(false)
      const previousStatus = React.useRef(status)
      const [stopping, setStopping] = React.useState(false)
      const [stopRequested, setStopRequested] = React.useState(false)
      const [stopFailure, setStopFailure] = React.useState(null)
      const bodyId = 'agm-run-' + String(run.key || '').replace(/[^A-Za-z0-9_-]/g, '-')
      React.useEffect(() => {
        if (previousStatus.current === 'running' && status !== 'running' && !touched.current) setOpen(false)
        previousStatus.current = status
      }, [status])
      React.useEffect(() => {
        if (status !== 'running') setStopRequested(false)
      }, [status])
      const toggle = () => {
        touched.current = true
        setOpen(!open)
      }
      const stop = async (event) => {
        if (event && typeof event.preventDefault === 'function') event.preventDefault()
        if (event && typeof event.stopPropagation === 'function') event.stopPropagation()
        if (stopping) return
        setStopping(true)
        setStopFailure(null)
        try {
          const response = await fetch('/antigravity-monitor/cancel', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId: monitorSessionId, launchId: run.launchId }),
          })
          let data = null
          try { data = await response.json() } catch (error) { data = null }
          if (!response.ok) {
            setStopFailure({ code: data && typeof data.error === 'string' ? data.error : '', status: response.status })
            return
          }
          setStopRequested(true)
        } catch (error) {
          setStopFailure({ code: 'network', status: 0 })
        } finally {
          setStopping(false)
        }
      }
      const canCancel = status === 'running' && run.cancellable === true && typeof run.launchId === 'string' && run.launchId.length > 0
      const context = run.context
      const hasContextUsed = Boolean(context && typeof context === 'object' && Number.isFinite(context.used) && context.used >= 0)
      const hasContextWindow = Boolean(hasContextUsed && Number.isFinite(context.window) && context.window > 0)
      const contextPercent = hasContextWindow
        ? (Number.isFinite(context.percent) ? context.percent : Math.round((context.used / context.window) * 100))
        : null
      const contextPercentClamped = contextPercent === null ? null : Math.max(0, Math.min(100, contextPercent))
      const contextLevel = contextPercent === null ? '' : (contextPercent >= 85 ? 'high' : (contextPercent >= 70 ? 'warn' : 'normal'))
      const contextText = hasContextUsed
        ? (hasContextWindow
          ? t('context.known', {
            used: number(context.used),
            window: number(context.window),
            percent: contextPercent,
          })
          : t('context.noWindow', { used: number(context.used) }))
        : ''
      const modelText = runModelText(t, run)
      const summary = lastStepText(t, run)
      const runSummary = typeof run.summary === 'string' ? run.summary.trim() : ''
      const errorText = runErrorText(t, run)
      const last = run.lastStep
      const warnings = Array.isArray(run.warnings) ? run.warnings : []
      const warningItems = warnings.map((warning, index) => {
        const text = warningText(t, warning)
        if (!text) return null
        return h('div', {
          className: 'agm-warning',
          key: 'warning-' + index,
          'data-code': warning.code || '',
          title: warning.code === 'possibleLoop' && warning.args ? String(warning.args) : undefined,
        }, text)
      })
      const warningList = warningItems.some(Boolean)
        ? h('div', { className: 'agm-warnings', key: 'warnings', role: 'status' }, warningItems)
        : null
      return h('li', { className: 'agm-card', 'data-status': status, 'data-harness': run.harness }, [
        h('button', {
          key: 'head',
          type: 'button',
          className: 'agm-card-head',
          'aria-expanded': open,
          'aria-controls': bodyId,
          onClick: toggle,
        }, [
          h('span', { className: 'agm-head-top', key: 'top' }, [
            h('span', { className: 'agm-harness' }, harnessName(run.harness)),
            h('span', { className: 'agm-id' }, run.shortId),
            h('span', { className: 'agm-status', 'data-status': status }, t('status.' + status)),
            h('span', { className: 'agm-caret', 'aria-hidden': 'true' }, [
              h('svg', { width: 12, height: 12, viewBox: '0 0 12 12', fill: 'none' }, [
                h('path', { d: 'M4.5 3L7.5 6L4.5 9', stroke: 'currentColor', strokeWidth: '1.4', strokeLinecap: 'round', strokeLinejoin: 'round' }),
              ]),
            ]),
          ]),
          modelText ? h('span', { className: 'agm-model', key: 'model', title: run.model || '' }, modelText) : null,
          !open && (runSummary || summary)
            ? h('span', { className: 'agm-head-summary', 'data-kind': runSummary ? 'summary' : 'last', key: 'summary' }, runSummary || summary)
            : null,
        ]),
        warningList,
        canCancel ? h('div', { className: 'agm-run-actions', key: 'actions' }, [
          stopRequested
            ? h('span', { className: 'agm-note', key: 'requested' }, t('run.stopRequested'))
            : h('button', {
              type: 'button',
              className: 'agm-stop',
              onClick: stop,
              disabled: stopping,
            }, stopping ? t('run.stopping') : t('run.stop')),
          stopFailure ? h('span', { className: 'agm-error', key: 'failure' }, cancelErrorText(t, stopFailure)) : null,
        ]) : null,
        h('div', { className: 'agm-body', key: 'body', id: bodyId, hidden: !open }, [
          runSummary ? h('div', { className: 'agm-summary', key: 'summary' }, [
            h('div', { className: 'agm-label', key: 'label' }, t('summary')),
            h('div', { className: 'agm-summary-text', key: 'text' }, runSummary),
          ]) : null,
          h('div', { className: 'agm-title', key: 'title' }, run.title || t('untitled')),
          last ? h('div', { className: 'agm-line', key: 'last' }, [
            h('span', { className: 'agm-label' }, t('lastStep') + ': '),
            summary,
          ]) : null,
          h('div', { className: 'agm-metrics', key: 'metrics' }, [
            h('div', { className: 'agm-usage', key: 'usage' }, [
              t('tokens.input', { n: number(tokens.input) }), ' · ',
              t('tokens.cache', { n: number(tokens.cacheRead) }), ' · ',
              t('tokens.output', { n: number(tokens.output) }), ' · ',
              t('tokens.total', { n: number(tokens.total) }),
              ' · ', clock(run.updatedAt, true),
            ].join('')),
            contextText ? h('div', { className: 'agm-context', key: 'context-wrap' }, [
              h('div', { className: 'agm-usage', 'data-field': 'context', key: 'context' }, contextText),
              contextPercentClamped !== null ? h('div', { className: 'agm-context-bar', key: 'bar', 'aria-hidden': 'true' }, [
                h('div', { className: 'agm-context-fill', 'data-level': contextLevel, style: { width: contextPercentClamped + '%' } }),
              ]) : null,
            ]) : null,
          ]),
          errorText ? h('div', { className: 'agm-error', key: 'error' }, errorText) : null,
          steps.length > 0 ? h('ol', { className: 'agm-steps', key: 'steps' }, [
            run.stepCount > steps.length
              ? h('li', { className: 'agm-steps-hint', key: 'hint' }, t('step.showing', { shown: steps.length, total: run.stepCount }))
              : null,
            ...steps.map((step, index) => h(StepItem, { key: step.index + '-' + index, step, t })),
          ]) : null,
        ]),
      ])
    }
    function DefaultsForm({ monitorSessionId, t }) {
      const formId = 'agm-defaults-form'
      const [open, setOpen] = React.useState(false)
      const [options, setOptions] = React.useState(null)
      const [rows, setRows] = React.useState({
        antigravity: { model: '', effort: '', permission: 'readonly', ...subagentState(null) },
        codex: { model: '', effort: '', permission: 'readonly', ...subagentState(null) },
      })
      const [loading, setLoading] = React.useState(false)
      const [loadFailed, setLoadFailed] = React.useState(false)
      const [saving, setSaving] = React.useState(false)
      const [notice, setNotice] = React.useState('')
      const [failure, setFailure] = React.useState(null)
      const [threshold, setThreshold] = React.useState('')
      const loadingRef = React.useRef(false)
      const requestRef = React.useRef(0)
      const harnesses = ['antigravity', 'codex']
      const loadOptions = async () => {
        if (loadingRef.current) return
        const request = ++requestRef.current
        loadingRef.current = true
        setLoading(true)
        setLoadFailed(false)
        try {
          const query = monitorSessionId ? '?sessionId=' + encodeURIComponent(String(monitorSessionId)) : ''
          const response = await fetch('/antigravity-monitor/options' + query, { credentials: 'same-origin', cache: 'no-store' })
          if (!response.ok) throw new Error('HTTP ' + response.status)
          const data = await response.json()
          if (request !== requestRef.current) return
          const fallbackPermission = normalizePermission(data && data.defaultPermission) || 'readonly'
          const next = {}
          for (const name of harnesses) {
            const harnessOptions = harnessOf(data, name)
            const saved = data && data.defaults && data.defaults[name] ? data.defaults[name] : null
            next[name] = pickSavedSelection(harnessOptions, saved, fallbackPermission)
          }
          setOptions(data)
          setRows(next)
          setThreshold(data && data.autoCompactThresholdTokens !== undefined ? String(data.autoCompactThresholdTokens) : '')
          setNotice('')
          setFailure(null)
        } catch (error) {
          if (request === requestRef.current) setLoadFailed(true)
        } finally {
          if (request === requestRef.current) {
            loadingRef.current = false
            setLoading(false)
          }
        }
      }
      React.useEffect(() => {
        if (!open) return
        requestRef.current++
        loadingRef.current = false
        loadOptions()
      }, [monitorSessionId])
      const toggle = () => {
        const next = !open
        setOpen(next)
        if (next && !loadingRef.current) loadOptions()
      }
      const changeModel = (harness) => (event) => {
        const nextModel = event.target.value
        const previous = rows[harness] ? rows[harness].effort : ''
        const picked = pickSelection(harnessOf(options, harness), nextModel, previous)
        setRows({ ...rows, [harness]: picked })
        setNotice('')
        setFailure(null)
      }
      const changeEffort = (harness) => (event) => {
        setRows({ ...rows, [harness]: { ...(rows[harness] || {}), effort: event.target.value } })
        setNotice('')
        setFailure(null)
      }
      const changePermission = (harness) => (event) => {
        const permission = normalizePermission(event.target.value) || 'readonly'
        setRows({ ...rows, [harness]: { ...(rows[harness] || {}), permission } })
        setNotice('')
        setFailure(null)
      }
      const changeThreshold = (event) => {
        setThreshold(event.target.value)
        setNotice('')
        setFailure(null)
      }
      const changeSubagentToggle = (harness) => (event) => {
        setRows({ ...rows, [harness]: { ...(rows[harness] || {}), allowSubagents: Boolean(event.target.checked) } })
        setNotice('')
        setFailure(null)
      }
      const changeSubagentNumber = (harness, field) => (event) => {
        setRows({ ...rows, [harness]: { ...(rows[harness] || {}), [field]: event.target.value } })
        setNotice('')
        setFailure(null)
      }
      const blurSubagentNumber = (harness, field) => () => {
        const row = rows[harness] || {}
        const parsed = parseSubagentNumber(row[field], field === 'maxDepth' ? SUBAGENT_DEPTH_RANGE : SUBAGENT_CONCURRENT_RANGE)
        const code = field === 'maxDepth' ? 'invalidMaxDepth' : 'invalidMaxConcurrent'
        if (parsed === null) {
          setNotice('')
          setFailure({ code, status: 0 })
          return
        }
        setRows({ ...rows, [harness]: { ...row, [field]: String(parsed) } })
        if (failure && failure.code === code) setFailure(null)
      }
      const submit = async (event) => {
        event.preventDefault()
        if (saving) return
        const rawThreshold = String(threshold === null || threshold === undefined ? '' : threshold).trim()
        const thresholdNumber = rawThreshold === '' ? NaN : Number(rawThreshold)
        if (!Number.isFinite(thresholdNumber) || thresholdNumber < 0) {
          setNotice('')
          setFailure({ code: 'invalidAutoCompactThreshold', status: 0 })
          return
        }
        const harnessesToSave = {}
        let problem = null
        for (const name of harnesses) {
          const selection = rows[name]
          if (selection && selection.model) {
            const maxDepth = parseSubagentNumber(selection.maxDepth, SUBAGENT_DEPTH_RANGE)
            if (maxDepth === null) {
              problem = { code: 'invalidMaxDepth', status: 0 }
              break
            }
            const maxConcurrent = parseSubagentNumber(selection.maxConcurrent, SUBAGENT_CONCURRENT_RANGE)
            if (maxConcurrent === null) {
              problem = { code: 'invalidMaxConcurrent', status: 0 }
              break
            }
            harnessesToSave[name] = {
              model: selection.model,
              effort: selection.effort || '',
              permission: normalizePermission(selection.permission) || 'readonly',
              allowSubagents: selection.allowSubagents !== false,
              maxDepth,
              maxConcurrent,
            }
          }
        }
        if (problem) {
          setNotice('')
          setFailure(problem)
          return
        }
        setSaving(true)
        setNotice('')
        setFailure(null)
        try {
          const query = monitorSessionId ? '?sessionId=' + encodeURIComponent(String(monitorSessionId)) : ''
          const response = await fetch('/antigravity-monitor/defaults' + query, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ autoCompactThresholdTokens: thresholdNumber, harnesses: harnessesToSave }),
          })
          let data = null
          try { data = await response.json() } catch (error) { data = null }
          if (!response.ok) {
            setFailure({ code: data && typeof data.error === 'string' ? data.error : '', status: response.status })
            return
          }
          if (data && data.defaults) {
            setOptions(previous => (previous ? { ...previous, defaults: data.defaults } : previous))
          }
          if (data && data.autoCompactThresholdTokens !== undefined) {
            setThreshold(String(data.autoCompactThresholdTokens))
          }
          setNotice(t('defaults.saved'))
        } catch (error) {
          setFailure({ code: 'network', status: 0 })
        } finally {
          setSaving(false)
        }
      }
      const busy = loading || saving
      const anyFallback = Boolean(options && harnesses.some(name => {
        const harnessOptions = harnessOf(options, name)
        return harnessOptions && harnessOptions.source === 'fallback'
      }))
      const body = []
      if (loading) body.push(h('div', { className: 'agm-note', key: 'loading' }, t('defaults.loading')))
      if (loadFailed) body.push(h('div', { className: 'agm-error', key: 'load-failed' }, [
        t('defaults.loadFailed'), ' ',
        h('button', { type: 'button', className: 'agm-link-button', onClick: loadOptions, disabled: loading }, t('defaults.retry')),
      ]))
      if (options) {
        body.push(h('div', { className: 'agm-note', key: 'hint' }, t('defaults.hint')))
        if (anyFallback) body.push(h('div', { className: 'agm-note', key: 'fallback' }, t('defaults.fallbackNote')))
        body.push(h('div', { className: 'agm-defaults-threshold', key: 'threshold' }, [
          h('label', { className: 'agm-field', key: 'field' }, [
            h('span', { className: 'agm-field-label' }, t('defaults.autoCompactThreshold')),
            h('input', {
              type: 'number',
              className: 'agm-number agm-threshold',
              step: 'any',
              value: threshold,
              onChange: changeThreshold,
              disabled: busy,
            }),
          ]),
          h('div', { className: 'agm-note', key: 'auto-compact-note' }, t('defaults.autoCompactNote')),
        ]))
        for (const name of harnesses) {
          const harnessOptions = harnessOf(options, name)
          const models = harnessOptions && Array.isArray(harnessOptions.models) ? harnessOptions.models : []
          const selection = rows[name] || { model: '', effort: '', permission: 'readonly', ...subagentState(null) }
          const chosen = models.find(item => item.id === selection.model) || null
          const efforts = chosen && Array.isArray(chosen.efforts) ? chosen.efforts : []
          const modelItems = models.map(item => h('option', { key: item.id, value: item.id }, item.name || item.id))
          if (selection.model && !models.some(item => item.id === selection.model)) {
            modelItems.unshift(h('option', { key: selection.model, value: selection.model }, selection.model))
          }
          const effortItems = efforts.map(item => h('option', { key: item.id, value: item.id }, item.name && item.name !== item.id ? item.name + ' (' + item.id + ')' : item.id))
          if (selection.effort && !efforts.some(item => item.id === selection.effort)) {
            effortItems.unshift(h('option', { key: selection.effort, value: selection.effort }, selection.effort))
          }
          body.push(h('div', { className: 'agm-defaults-row', 'data-harness': name, key: name }, [
            h('div', { className: 'agm-defaults-harness' }, harnessName(name)),
            h('div', { className: 'agm-defaults-grid', 'data-layout': 'harness' }, [
              h('label', { className: 'agm-field', key: 'model' }, [
                h('span', { className: 'agm-field-label' }, t('defaults.model')),
                h('select', {
                  className: 'agm-select',
                  value: selection.model,
                  onChange: changeModel(name),
                  disabled: busy || !models.length,
                }, modelItems),
              ]),
              h('label', { className: 'agm-field', key: 'effort' }, [
                h('span', { className: 'agm-field-label' }, t('defaults.effort')),
                h('select', {
                  className: 'agm-select',
                  value: selection.effort,
                  onChange: changeEffort(name),
                  disabled: busy || !efforts.length,
                }, effortItems),
              ]),
              h('label', { className: 'agm-field', key: 'permission' }, [
                h('span', { className: 'agm-field-label' }, t('defaults.permission')),
                h('select', {
                  className: 'agm-select',
                  value: selection.permission === 'allow' ? 'allow' : 'readonly',
                  onChange: changePermission(name),
                  disabled: busy,
                }, [
                  h('option', { key: 'readonly', value: 'readonly' }, t('defaults.permission.readonly')),
                  h('option', { key: 'allow', value: 'allow' }, t('defaults.permission.allow')),
                ]),
              ]),
            ]),
            h('div', { className: 'agm-note', key: 'permission-note' }, t('defaults.permissionNote')),
            h('div', { className: 'agm-subagent', key: 'subagent' }, [
              h('label', { className: 'agm-checkbox', key: 'allow' }, [
                h('input', {
                  type: 'checkbox',
                  checked: selection.allowSubagents !== false,
                  onChange: changeSubagentToggle(name),
                  disabled: busy,
                }),
                h('span', null, t('defaults.subagents.allow')),
              ]),
              h('div', { className: 'agm-defaults-grid', key: 'limits' }, [
                h('label', { className: 'agm-field', key: 'depth' }, [
                  h('span', { className: 'agm-field-label' }, t('defaults.subagents.maxDepth')),
                  h('input', {
                    type: 'number',
                    className: 'agm-number',
                    min: SUBAGENT_DEPTH_RANGE[0],
                    max: SUBAGENT_DEPTH_RANGE[1],
                    step: 1,
                    value: selection.maxDepth === undefined ? '' : selection.maxDepth,
                    onChange: changeSubagentNumber(name, 'maxDepth'),
                    onBlur: blurSubagentNumber(name, 'maxDepth'),
                    disabled: busy || selection.allowSubagents === false,
                  }),
                ]),
                h('label', { className: 'agm-field', key: 'concurrent' }, [
                  h('span', { className: 'agm-field-label' }, t('defaults.subagents.maxConcurrent')),
                  h('input', {
                    type: 'number',
                    className: 'agm-number',
                    min: SUBAGENT_CONCURRENT_RANGE[0],
                    max: SUBAGENT_CONCURRENT_RANGE[1],
                    step: 1,
                    value: selection.maxConcurrent === undefined ? '' : selection.maxConcurrent,
                    onChange: changeSubagentNumber(name, 'maxConcurrent'),
                    onBlur: blurSubagentNumber(name, 'maxConcurrent'),
                    disabled: busy || selection.allowSubagents === false,
                  }),
                ]),
              ]),
              h('div', { className: 'agm-note', key: 'note' }, t(name === 'antigravity' ? 'defaults.subagents.antigravityNote' : 'defaults.subagents.codexNote')),
            ]),
          ]))
        }
        body.push(h('div', { className: 'agm-defaults-actions', key: 'actions' }, [
          h('button', { type: 'submit', className: 'agm-defaults-save', disabled: busy },
            saving ? t('defaults.saving') : t('defaults.save')),
          notice ? h('div', { className: 'agm-note', key: 'notice' }, notice) : null,
        ]))
        if (failure) body.push(h('div', { className: 'agm-error', key: 'failure' }, defaultsErrorText(t, failure)))
      }
      return h('div', { className: 'agm-defaults' }, [
        h('button', {
          key: 'toggle',
          type: 'button',
          className: 'agm-defaults-toggle',
          'aria-expanded': open,
          'aria-controls': formId,
          onClick: toggle,
        }, [
          h('span', { key: 'label', className: 'agm-defaults-toggle-title' }, [
            h('svg', {
              key: 'icon',
              className: 'agm-defaults-toggle-icon',
              width: 13,
              height: 13,
              viewBox: '0 0 16 16',
              fill: 'none',
              'aria-hidden': 'true',
            }, [
              h('path', { d: 'M2.5 4.5H13.5M2.5 8H13.5M2.5 11.5H13.5', stroke: 'currentColor', strokeWidth: '1.3', strokeLinecap: 'round' }),
              h('circle', { cx: '5.5', cy: '4.5', r: '1.5', fill: 'var(--dsw-alias-bg-layer-2, #1f2329)', stroke: 'currentColor', strokeWidth: '1.3' }),
              h('circle', { cx: '10.5', cy: '8', r: '1.5', fill: 'var(--dsw-alias-bg-layer-2, #1f2329)', stroke: 'currentColor', strokeWidth: '1.3' }),
              h('circle', { cx: '6.5', cy: '11.5', r: '1.5', fill: 'var(--dsw-alias-bg-layer-2, #1f2329)', stroke: 'currentColor', strokeWidth: '1.3' }),
            ]),
            h('span', { key: 'text' }, t('defaults.title')),
          ]),
          h('span', { key: 'caret', className: 'agm-defaults-toggle-caret', 'aria-hidden': 'true' }, [
            h('svg', { width: 12, height: 12, viewBox: '0 0 12 12', fill: 'none' }, [
              h('path', { d: 'M3 4.5L6 7.5L9 4.5', stroke: 'currentColor', strokeWidth: '1.4', strokeLinecap: 'round', strokeLinejoin: 'round' }),
            ]),
          ]),
        ]),
        !open ? null : h('form', { key: 'form', className: 'agm-defaults-form', id: formId, onSubmit: submit }, body),
      ])
    }

    function MonitorSection({ monitorSessionId, t, surface, openInSidebar, canOpenInSidebar }) {
      const [snapshot, setSnapshot] = React.useState(null)
      const [failure, setFailure] = React.useState('')
      React.useEffect(() => {
        let stopped = false
        let timer = null
        let delay = 1000
        let loading = false
        let etag = ''
        const isHidden = () => typeof document !== 'undefined' && document.hidden === true
        const schedule = () => {
          if (stopped) return
          if (timer) clearTimeout(timer)
          timer = setTimeout(load, isHidden() ? Math.max(delay, 5000) : delay)
        }
        const load = async () => {
          if (stopped || loading) return
          loading = true
          try {
            const query = monitorSessionId ? '?sessionId=' + encodeURIComponent(String(monitorSessionId)) : ''
            const fetchInit = { credentials: 'same-origin', cache: 'no-store' }
            if (etag) fetchInit.headers = { 'if-none-match': etag }
            const response = await fetch('/antigravity-monitor/state' + query, fetchInit)
            if (response.status === 304) {
              if (!stopped) setFailure('')
              return
            }
            if (!response.ok) throw new Error('HTTP ' + response.status)
            const nextEtag = response.headers && typeof response.headers.get === 'function' ? (response.headers.get('etag') || '') : ''
            const data = await response.json()
            if (stopped) return
            etag = nextEtag
            setSnapshot(data)
            setFailure('')
            if (data.poll && data.poll.intervalMs) delay = Math.max(250, data.poll.intervalMs)
          } catch (error) {
            if (!stopped) setFailure(String((error && error.message) || error))
          } finally {
            loading = false
            schedule()
          }
        }
        const onVisibilityChange = () => {
          if (stopped) return
          if (isHidden()) {
            if (loading) return
            schedule()
          } else if (!loading) {
            if (timer) clearTimeout(timer)
            timer = null
            load()
          }
        }
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
          document.addEventListener('visibilitychange', onVisibilityChange)
        }
        load()
        return () => {
          stopped = true
          if (timer) clearTimeout(timer)
          if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
            document.removeEventListener('visibilitychange', onVisibilityChange)
          }
        }
      }, [monitorSessionId])
      const header = []
      if (snapshot) {
        header.push(h('span', { key: 'updated' }, t('meta.updated', { time: clock(snapshot.generatedAt) })))
        header.push(h('span', { key: 'count' }, [
          t('meta.count', { count: (snapshot.runs || []).length }),
          snapshot.poll ? ' · ' + t('meta.polling', { count: snapshot.poll.pollCount }) : '',
        ].join('')))
      }
      const runs = snapshot && Array.isArray(snapshot.runs) ? snapshot.runs : []
      const session = snapshot && snapshot.session ? snapshot.session : null
      let sessionNote = null
      if (session && session.id) {
        if (!session.logFound) sessionNote = t('meta.sessionMissing')
        else if (!session.promptCount && !runs.length) sessionNote = t('meta.noDispatch')
        else if (session.promptCount) {
          sessionNote = t('meta.sessionMatched', {
            prompts: session.promptCount,
            matched: session.matchedCount ?? runs.length,
          })
        } else sessionNote = t('meta.sessionBound', { matched: session.matchedCount ?? runs.length })
      }
      const canOpenSidebar = typeof canOpenInSidebar === 'function' ? canOpenInSidebar() : Boolean(openInSidebar)
      return h('div', { className: 'agm-section', 'data-agm-section': '', 'data-agm-surface': surface || 'panel' }, [
        h('style', { key: 'style' }, CSS),
        (canOpenSidebar || header.length) ? h('div', { className: 'agm-topbar', key: 'topbar' }, [
          header.length ? h('div', { className: 'agm-meta', key: 'meta' }, header) : null,
          canOpenSidebar ? h('div', { className: 'agm-section-actions', key: 'open-sidebar' }, [
            h('button', {
              key: 'button',
              type: 'button',
              className: 'agm-sidebar-open',
              title: t('sidebar.openHint'),
              onClick: () => { if (typeof openInSidebar === 'function') openInSidebar() },
            }, [
              h('svg', {
                key: 'icon',
                width: 12,
                height: 12,
                viewBox: '0 0 16 16',
                fill: 'none',
                'aria-hidden': 'true',
              }, [
                h('rect', { x: '2', y: '2.5', width: '12', height: '11', rx: '2', stroke: 'currentColor', strokeWidth: '1.3' }),
                h('path', { d: 'M10 2.5V13.5', stroke: 'currentColor', strokeWidth: '1.3' }),
              ]),
              h('span', { key: 'label' }, t('sidebar.open')),
            ]),
          ]) : null,
        ]) : null,
        h(DefaultsForm, { key: 'defaults', monitorSessionId, t }),
        sessionNote ? h('div', { className: 'agm-note agm-session-note', key: 'session' }, sessionNote) : null,
        failure ? h('div', { className: 'agm-error', key: 'failure' }, t('error.title', { message: failure })) : null,
        !snapshot && !failure ? h('div', { className: 'agm-note', key: 'loading' }, t('refresh.loading')) : null,
        snapshot && runs.length === 0 ? h('div', { className: 'agm-empty', key: 'empty' }, [
          h('span', { className: 'agm-empty-icon', key: 'icon', 'aria-hidden': 'true' }, [
            h('svg', { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none' }, [
              h('rect', { x: '2', y: '3', width: '12', height: '10', rx: '2', stroke: 'currentColor', strokeWidth: '1.3' }),
              h('path', { d: 'M5 6.5L7 8L5 9.5M8.5 9.5H11', stroke: 'currentColor', strokeWidth: '1.3', strokeLinecap: 'round', strokeLinejoin: 'round' }),
            ]),
          ]),
          h('div', { className: 'agm-empty-title', key: 'title' }, t('empty.title')),
          h('div', { className: 'agm-note', key: 'hint' }, t('empty.hint')),
        ]) : null,
        runs.length ? h('ul', { key: 'runs', className: 'agm-runs-list' },
          runs.map(run => h(RunCard, { key: run.key, run, t, monitorSessionId }))) : null,
        snapshot && snapshot.diagnostics && snapshot.diagnostics.length
          ? h('div', { className: 'agm-note', key: 'diag' }, snapshot.diagnostics.join(' | '))
          : null,
      ])
    }
    function MonitorSidebarTab({ monitorSessionId, t }) {
      return h(MonitorSection, { monitorSessionId, t, surface: 'sidebar' })
    }
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'antigravity-monitor: dictionaries')
        const t = ctx.locale.bind(NS)
        let tabRegistered = false
        let openSidebar = null
        ctx.inject(['sidebarRightTabs'], (sidebarCtx) => {
          sidebarCtx.effect(() => {
            tabRegistered = true
            const dispose = sidebarCtx.sidebarRightTabs.register({
              id: TAB_ID,
              kind: TAB_KIND,
              title: () => t('tab.title'),
              guide: [{
                id: 'runs',
                order: 40,
                title: () => t('tab.title'),
                description: () => t('tab.description'),
              }],
            })
            return () => { tabRegistered = false; dispose() }
          }, 'antigravity-monitor: sidebar tab type')
          sidebarCtx.effect(() => sidebarCtx.slots.inject('sidebar.right.pane.tab', () => sidebarCtx.slots.register({
            name: 'sidebar.right.pane.tab',
            key: TAB_ID,
            locale: NS,
            inject: (sessionId) => ({ monitorSessionId: sessionId }),
          }, MonitorSidebarTab)), 'antigravity-monitor: sidebar tab body')
        })
        ctx.inject(['sidebarRight'], (navCtx) => {
          navCtx.effect(() => {
            const open = () => {
              if (!tabRegistered) return
              try {
                navCtx.sidebarRight.openTab(TAB_KIND)
              } catch (error) {
                console.warn('[antigravity-monitor] openTab failed', error)
              }
            }
            openSidebar = open
            return () => { if (openSidebar === open) openSidebar = null }
          }, 'antigravity-monitor: sidebar navigation')
        })
        ctx.slots.inject('conversation.session.panel.section', () => ctx.slots.register({
          name: 'conversation.session.panel.section',
          id: 'external-runs',
          order: 500,
          label: () => t('section.title'),
          locale: NS,
          inject: (sessionId) => ({
            monitorSessionId: sessionId,
            openInSidebar: () => { if (openSidebar) openSidebar() },
            canOpenInSidebar: () => Boolean(openSidebar && tabRegistered),
          }),
        }, MonitorSection))
      },
    }
  },
})
