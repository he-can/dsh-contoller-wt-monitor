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
.agm-section { display: flex; flex-direction: column; gap: 8px; padding: 2px 2px 10px; color: var(--dsw-alias-label-primary); font-size: 12px; line-height: 1.45; min-width: 0; }
.agm-meta { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 8px; color: var(--dsw-alias-label-tertiary); font-size: 11px; }
.agm-error { color: var(--dsw-alias-state-error-primary); overflow-wrap: anywhere; }
.agm-note { color: var(--dsw-alias-label-tertiary); font-size: 11px; }
.agm-card { display: flex; flex-direction: column; gap: 5px; padding: 8px 10px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); min-width: 0; }
.agm-card[data-status='running'] { border-color: var(--dsw-alias-state-business-primary); }
.agm-card[data-status='failed'] { border-color: var(--dsw-alias-state-error-primary); }
.agm-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
.agm-card-head { display: flex; flex-direction: column; gap: 4px; width: 100%; padding: 0; border: 0; background: transparent; color: inherit; text-align: left; font: inherit; cursor: pointer; }
.agm-card-head:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; border-radius: 8px; }
.agm-head-top { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
.agm-caret { color: var(--dsw-alias-label-tertiary); font-size: 10px; }
.agm-harness { padding: 1px 6px; border-radius: 999px; background: var(--dsw-alias-bg-layer-3); color: var(--dsw-alias-label-secondary); font-size: 10px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; }
.agm-id { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: var(--dsw-alias-label-secondary); }
.agm-status { margin-left: auto; font-size: 11px; font-weight: 600; }
.agm-status[data-status='running'] { color: var(--dsw-alias-state-business-primary); }
.agm-status[data-status='done'] { color: var(--dsw-alias-state-success-primary); }
.agm-status[data-status='failed'] { color: var(--dsw-alias-state-error-primary); }
.agm-run-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
.agm-stop { padding: 2px 10px; border: 1px solid var(--dsw-alias-state-error-primary); border-radius: 6px; background: transparent; color: var(--dsw-alias-state-error-primary); font: inherit; font-size: 11px; font-weight: 600; cursor: pointer; }
.agm-stop:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-3); }
.agm-stop:disabled { opacity: 0.5; cursor: default; }
.agm-stop:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.agm-warnings { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.agm-warning { padding: 3px 8px; border: 1px solid var(--dsw-alias-state-error-primary); border-radius: 8px; background: var(--dsw-alias-bg-layer-3); color: var(--dsw-alias-state-error-primary); font-size: 11px; font-weight: 600; overflow-wrap: anywhere; }
.agm-model { color: var(--dsw-alias-label-secondary); font-size: 11px; overflow-wrap: anywhere; }
.agm-head-summary { color: var(--dsw-alias-label-tertiary); font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
.agm-head-summary[data-kind='summary'] { white-space: pre-wrap; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; }
.agm-body { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.agm-body[hidden] { display: none; }
.agm-summary { display: flex; flex-direction: column; gap: 2px; min-width: 0; padding: 5px 8px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-layer-3); }
.agm-summary-text { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 200px; overflow-y: auto; }
.agm-title { color: var(--dsw-alias-label-primary); overflow-wrap: anywhere; }
.agm-line { color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
.agm-label { color: var(--dsw-alias-label-tertiary); }
.agm-usage { color: var(--dsw-alias-label-tertiary); font-size: 11px; overflow-wrap: anywhere; }
.agm-steps { display: flex; flex-direction: column; gap: 4px; max-height: 240px; overflow-y: auto; margin: 0; padding: 6px 0 0; border-top: 1px solid var(--dsw-alias-border-l1); list-style: none; }
.agm-steps-hint { color: var(--dsw-alias-label-tertiary); font-size: 10px; }
.agm-step { display: flex; flex-direction: column; gap: 2px; padding: 2px 0; min-width: 0; }
.agm-step-head { display: flex; align-items: baseline; gap: 6px; color: var(--dsw-alias-label-secondary); }
.agm-step-kind { font-weight: 600; color: var(--dsw-alias-label-primary); }
.agm-step[data-status='failed'] .agm-step-kind { color: var(--dsw-alias-state-error-primary); }
.agm-step-meta { margin-left: auto; color: var(--dsw-alias-label-tertiary); font-size: 11px; white-space: nowrap; }
.agm-text, .agm-think, .agm-tool, .agm-step-error { overflow-wrap: anywhere; }
.agm-think { color: var(--dsw-alias-label-tertiary); font-style: italic; }
.agm-step-error { color: var(--dsw-alias-state-error-primary); }
.agm-tool { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 5px; }
.agm-tool-name { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-weight: 600; }
.agm-tool-args { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: var(--dsw-alias-label-secondary); }
.agm-tool-status { color: var(--dsw-alias-label-tertiary); font-size: 10px; }
.agm-tool-status[data-status='failed'] { color: var(--dsw-alias-state-error-primary); }
.agm-empty { display: flex; flex-direction: column; gap: 4px; padding: 8px 2px; }
.agm-empty-title { color: var(--dsw-alias-label-secondary); }
.agm-defaults { display: flex; flex-direction: column; gap: 6px; }
.agm-defaults-toggle { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 10px; border: 1px dashed var(--dsw-alias-border-l2); border-radius: 10px; background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-weight: 600; cursor: pointer; text-align: left; }
.agm-defaults-toggle[aria-expanded='true'] { border-style: solid; }
.agm-defaults-toggle:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.agm-defaults-form { display: flex; flex-direction: column; gap: 8px; padding: 8px 10px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); }
.agm-defaults-row { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.agm-defaults-harness { color: var(--dsw-alias-label-primary); font-weight: 600; }
.agm-defaults-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
.agm-defaults-threshold { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.agm-subagent { display: flex; flex-direction: column; gap: 4px; min-width: 0; padding-top: 6px; border-top: 1px dashed var(--dsw-alias-border-l1); }
.agm-checkbox { display: flex; align-items: center; gap: 6px; color: var(--dsw-alias-label-secondary); cursor: pointer; }
.agm-checkbox input { margin: 0; accent-color: var(--dsw-alias-brand-primary); }
.agm-defaults-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.agm-defaults-save { padding: 4px 12px; border: 1px solid var(--dsw-alias-brand-primary); border-radius: 6px; background: transparent; color: var(--dsw-alias-brand-primary); font: inherit; font-weight: 600; cursor: pointer; }
.agm-defaults-save:disabled { opacity: 0.5; cursor: default; }
.agm-defaults-save:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.agm-field { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.agm-field-label { color: var(--dsw-alias-label-tertiary); font-size: 11px; }
.agm-select { width: 100%; box-sizing: border-box; padding: 4px 6px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 6px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; }
.agm-number { width: 100%; box-sizing: border-box; padding: 4px 6px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 6px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; }
.agm-number:disabled { opacity: 0.5; cursor: default; }
.agm-number:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.agm-link-button { padding: 0; border: 0; background: transparent; color: var(--dsw-alias-brand-primary); font: inherit; cursor: pointer; text-decoration: underline; }
.agm-section-actions { display: flex; justify-content: flex-end; }
.agm-sidebar-open { padding: 2px 8px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 6px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 11px; cursor: pointer; }
.agm-sidebar-open:hover { color: var(--dsw-alias-label-primary); border-color: var(--dsw-alias-border-l3); }
.agm-sidebar-open:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.agm-section[data-agm-surface='sidebar'] { height: 100%; min-height: 0; box-sizing: border-box; overflow-y: auto; overflow-x: hidden; padding: 12px 14px 18px; gap: 10px; }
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
      const contextText = context && typeof context === 'object' && Number.isFinite(context.used) && context.used >= 0
        ? (Number.isFinite(context.window) && context.window > 0
          ? t('context.known', {
            used: number(context.used),
            window: number(context.window),
            percent: Number.isFinite(context.percent) ? context.percent : Math.round((context.used / context.window) * 100),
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
            h('span', { className: 'agm-caret', 'aria-hidden': 'true' }, open ? '▾' : '▸'),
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
          h('div', { className: 'agm-usage', key: 'usage' }, [
            t('tokens.input', { n: number(tokens.input) }), ' · ',
            t('tokens.cache', { n: number(tokens.cacheRead) }), ' · ',
            t('tokens.output', { n: number(tokens.output) }), ' · ',
            t('tokens.total', { n: number(tokens.total) }),
            ' · ', clock(run.updatedAt, true),
          ].join('')),
          contextText ? h('div', { className: 'agm-usage', 'data-field': 'context', key: 'context' }, contextText) : null,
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
          body.push(h('div', { className: 'agm-defaults-row', key: name }, [
            h('div', { className: 'agm-defaults-harness' }, harnessName(name)),
            h('div', { className: 'agm-defaults-grid' }, [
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
          h('span', { key: 'label' }, t('defaults.title')),
          h('span', { key: 'caret', 'aria-hidden': 'true' }, open ? '−' : '+'),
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
            const response = await fetch('/antigravity-monitor/state' + query, {
              credentials: 'same-origin', cache: 'no-store',
            })
            if (!response.ok) throw new Error('HTTP ' + response.status)
            const data = await response.json()
            if (stopped) return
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
        canOpenSidebar ? h('div', { className: 'agm-section-actions', key: 'open-sidebar' }, [
          h('button', {
            key: 'button',
            type: 'button',
            className: 'agm-sidebar-open',
            title: t('sidebar.openHint'),
            onClick: () => { if (typeof openInSidebar === 'function') openInSidebar() },
          }, t('sidebar.open')),
        ]) : null,
        header.length ? h('div', { className: 'agm-meta', key: 'meta' }, header) : null,
        h(DefaultsForm, { key: 'defaults', monitorSessionId, t }),
        sessionNote ? h('div', { className: 'agm-note', key: 'session' }, sessionNote) : null,
        failure ? h('div', { className: 'agm-error', key: 'failure' }, t('error.title', { message: failure })) : null,
        !snapshot && !failure ? h('div', { className: 'agm-note', key: 'loading' }, t('refresh.loading')) : null,
        snapshot && runs.length === 0 ? h('div', { className: 'agm-empty', key: 'empty' }, [
          h('div', { className: 'agm-empty-title', key: 'title' }, t('empty.title')),
          h('div', { className: 'agm-note', key: 'hint' }, t('empty.hint')),
        ]) : null,
        runs.length ? h('ul', { key: 'runs', style: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '8px' } },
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
