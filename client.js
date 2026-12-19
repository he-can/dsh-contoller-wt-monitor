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
      'tab.description': '在右侧边栏浏览本机有外部运行记录的会话',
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
      'status.interrupted': '已中断·结果待核实',
      'control.turn': '第 {count} 轮',
      'control.queued': '排队 {count} 条',
      'control.source.continue': '续跑',
      'control.source.steerQueue': '排队转入',
      'control.recovered.history': '账本历史',
      'control.recovered.interrupted': '已从账本恢复',
      'details.title': '输出与变更',
      'details.chip': '输出 {count}',
      'details.chipFailed': '输出 {count} · {failed} 失败',
      'details.failedCount': '{count} 失败',
      'details.loading': '加载输出中…',
      'details.waiting': '等待命令输出或文件变更…',
      'details.empty': '本次运行没有记录到命令输出或文件变更。',
      'details.unavailable.hydrated': '账本历史不保留实时输出与 Diff。',
      'details.unavailable.cleared': '运行已停止，实时输出缓存已清理。',
      'details.unavailable.generic': '当前运行没有可用的详细输出。',
      'details.dropped': '已折叠更早的 {count} 条输出',
      'details.truncated': '输出过长，已截断（省略 {chars} 字符）',
      'details.truncatedBadge': '已截断',
      'details.partialDiff': '局部/摘要 Diff（工具未提供完整文件补丁）',
      'details.loadFailed': '输出加载失败（{message}）。',
      'details.retry': '重试',
      'details.exitCode': '退出 {code}',
      'details.kind.command': '命令',
      'details.kind.test': '测试',
      'details.kind.diff': 'Diff',
      'details.kind.read': '读取',
      'details.kind.tool': '工具',
      'details.status.running': '运行中',
      'details.status.passed': '通过',
      'details.status.failed': '失败',
      'details.status.done': '完成',
      'details.testUnverified': '未确认退出码',
      'summary': '总结',
      'lastStep': '最后一步',
      'sidebar.elapsed': '已用 {duration}',
      'sidebar.noSummary': '没有可用的最终回答',
      'sidebar.expandTask': '展开任务',
      'conversations.turnPrompt': '第 {count} 轮提示词',
      'conversations.turnReply': '第 {count} 轮回答',
      'conversations.missingPrompt': '没有可用的提示词',
      'conversations.expandFullTask': '展开完整派单内容（共 {lines} 行）',
      'conversations.expandOneLine': '展开完整派单内容（共 1 行）',
      'conversations.expandPartialTask': '展开派单内容（已截断）',
      'sidebar.collapseTask': '收起任务',
      'conversations.title': '会话',
      'conversations.back': '会话列表',
      'conversations.search': '搜索会话…',
      'conversations.current': '本会话',
      'conversations.count': '{count} 个会话',
      'conversations.runs': '{count} 轮',
      'conversations.noWorkspace': '未找到目录',
      'conversations.untitled': '外部运行会话',
      'conversations.empty': '暂无外部运行会话',
      'conversations.noResults': '没有匹配的会话',
      'conversations.worktree': '工作树',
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
      'defaults.permission.auto': '工作区内放行',
      'defaults.permission.allow': '完全允许',
      'defaults.permissionNote': '「只读」不可写入，拒绝审批；「工作区内放行」沿用外部 agent 自身工作区限制并自动放行审批（Antigravity 的 --sandbox 在部分 Windows 版本可能不可用；Codex 在工作区内自动执行、越界请求仍暂停询问）；「完全允许」会移除沙箱并自动放行全部审批，可触及工作区外文件、敏感操作与外部命令，仅在信任任务时使用。用户提问始终由你本人回答；可写权限在 Git 仓库内默认新建独立工作树，仓库外原地运行。只有用户能更改权限，AI 无法通过工具参数修改。',
      'defaults.save': '保存',
      'defaults.saving': '保存中…',
      'defaults.saved': '默认模型已保存',
      'defaults.loading': '正在探测模型选项…',
      'defaults.probing': '正在后台探测可用模型…',
      'defaults.loadFailed': '模型选项加载失败。',
      'defaults.retry': '重试',
      'defaults.refresh': '刷新模型列表',
      'defaults.refreshHint': '重新探测可用模型（跳过缓存）',
      'defaults.fallbackNote': '模型探测失败，当前显示内置回退列表；保存时不做模型校验。',
      'defaults.autoCompactNote': '自动压缩阈值：0 表示禁用；目前仅对 Codex 生效，Antigravity（agy acp 1.5.31）忽略该阈值，只显示上下文占用并使用默认压缩阈值。保存后对新启动的运行生效。',
      'defaults.autoCompactThreshold': '自动压缩阈值（token）',
      'defaults.more.toggle': '更多设置（权限 · 子代理）',
      'defaults.more.thresholdToggle': '其他设置（自动压缩阈值）',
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
      'run.error.interrupted': '宿主/插件重载时该运行仍在进行，结果未经核实；请先确认原外部会话与任务状态。',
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
      'interaction.awaitingApproval': '等待审批',
      'interaction.awaitingAnswer': '等待回答',
      'interaction.awaitingCount': '{label} ({count})',
      'interaction.pendingHeadSummary': '{kind}：{title}',
      'interaction.type.approval': '审批',
      'interaction.type.question': '提问',
      'interaction.choice.accept': '批准一次',
      'interaction.choice.acceptForSession': '本会话内允许',
      'interaction.choice.decline': '拒绝',
      'interaction.choice.cancel': '取消',
      'interaction.choice.approved': '批准一次',
      'interaction.choice.approvedForSession': '本会话内允许',
      'interaction.choice.abort': '拒绝并中止',
      'interaction.choice.allowOnce': '允许一次',
      'interaction.choice.allowAlways': '始终允许',
      'interaction.choice.rejectOnce': '拒绝一次',
      'interaction.choice.rejectAlways': '始终拒绝',
      'interaction.submitting': '提交中…',
      'interaction.submitAnswers': '提交回答',
      'interaction.delivered': '已送达，外部运行继续…',
      'interaction.otherLabel': '其他（请填写）',
      'interaction.otherPlaceholder': '请输入其他回答…',
      'interaction.answerPlaceholder': '请输入回答…',
      'interaction.secretHint': '敏感输入（提交后隐藏）',
      'interaction.secretHidden': '已隐藏（敏感答案）',
      'interaction.validation.required': '请先选择或填写此问题的答案。',
      'interaction.status.answered': '已回答',
      'interaction.status.expired': '已过期',
      'interaction.status.cancelled': '已取消',
      'interaction.history.heading': '交互记录',
      'interaction.history.choiceLabel': '已选：',
      'interaction.reason.timeout': '超时未响应',
      'interaction.reason.roundEnded': '当前轮次已结束',
      'interaction.reason.roundCancelled': '当前轮次已取消',
      'interaction.reason.cancelled': '已取消',
      'interaction.reason.protocol': '协议连接中断',
      'interaction.reason.shutdown': '插件已关闭',
      'interaction.reason.warningTimeout': '告警提醒超时未响应',
      'interaction.reason.runDropped': '运行已结束',
      'answer.error.invalidBody': '请求无效。',
      'answer.error.invalidSession': '会话无效。',
      'answer.error.invalidRun': '运行标识无效。',
      'answer.error.invalidRequest': '交互请求标识无效。',
      'answer.error.invalidDecision': '提交的选项或回答无效，请检查后重试。',
      'answer.error.invalidJson': '请求格式无效。',
      'answer.error.bodyTooLarge': '请求过大。',
      'answer.error.forbidden': '没有权限。',
      'answer.error.notFound': '找不到该交互请求，或它不属于当前会话。',
      'answer.error.alreadyAnswered': '该交互已被处理，正在等待状态刷新…',
      'answer.error.expired': '该交互已过期。',
      'answer.error.cancelled': '该交互已取消。',
      'answer.error.unavailable': '交互通道不可用，请稍后重试。',
      'answer.error.answerFailed': '提交回答失败，请重试。',
      'answer.error.network': '网络错误，请重试。',
      'answer.error.generic': '提交失败（HTTP {status}）。',
    }
    const en = {
      'section.title': 'External runs',
      'tab.title': 'External runs',
      'tab.description': 'Browse local conversations with external runs in the right sidebar',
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
      'status.interrupted': 'Interrupted · verify',
      'control.turn': 'Turn {count}',
      'control.queued': '{count} queued',
      'control.source.continue': 'Continued',
      'control.source.steerQueue': 'From queue',
      'control.recovered.history': 'Ledger history',
      'control.recovered.interrupted': 'Recovered',
      'details.title': 'Output & changes',
      'details.chip': '{count} outputs',
      'details.chipFailed': '{count} outputs · {failed} failed',
      'details.failedCount': '{count} failed',
      'details.loading': 'Loading output…',
      'details.waiting': 'Waiting for command output or file changes…',
      'details.empty': 'No command output or file changes recorded.',
      'details.unavailable.hydrated': 'Live output and diffs are not retained for ledger history.',
      'details.unavailable.cleared': 'Run stopped; live output buffer was cleared.',
      'details.unavailable.generic': 'Detailed output is unavailable for this run.',
      'details.dropped': '{count} earlier items dropped',
      'details.truncated': 'Output truncated ({chars} chars omitted)',
      'details.truncatedBadge': 'Truncated',
      'details.partialDiff': 'Partial/summary diff (full unified patch not provided)',
      'details.loadFailed': 'Failed to load output ({message}).',
      'details.retry': 'Retry',
      'details.exitCode': 'exit {code}',
      'details.kind.command': 'Command',
      'details.kind.test': 'Test',
      'details.kind.diff': 'Diff',
      'details.kind.read': 'Read',
      'details.kind.tool': 'Tool',
      'details.status.running': 'Running',
      'details.status.passed': 'Passed',
      'details.status.failed': 'Failed',
      'details.status.done': 'Done',
      'details.testUnverified': 'Exit code unverified',
      'summary': 'Summary',
      'lastStep': 'Last step',
      'sidebar.elapsed': 'Elapsed {duration}',
      'sidebar.noSummary': 'No final answer available',
      'sidebar.expandTask': 'Expand task',
      'conversations.turnPrompt': 'Turn {count} prompt',
      'conversations.turnReply': 'Turn {count} reply',
      'conversations.missingPrompt': 'Prompt unavailable',
      'conversations.expandFullTask': 'Expand full task ({lines} lines)',
      'conversations.expandOneLine': 'Expand full task (1 line)',
      'conversations.expandPartialTask': 'Expand task (truncated)',
      'sidebar.collapseTask': 'Collapse task',
      'conversations.title': 'Conversations',
      'conversations.back': 'Conversations',
      'conversations.search': 'Search conversations…',
      'conversations.current': 'This session',
      'conversations.count': '{count} total',
      'conversations.runs': '{count} turns',
      'conversations.noWorkspace': 'No workspace',
      'conversations.untitled': 'External run conversation',
      'conversations.empty': 'No conversations with external runs',
      'conversations.noResults': 'No matching conversations',
      'conversations.worktree': 'Worktree',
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
      'defaults.permission.auto': 'Workspace auto-approve',
      'defaults.permission.allow': 'Full access',
      'defaults.permissionNote': 'Read-only blocks edits and refuses approvals; Workspace auto-approve keeps each agent\'s workspace boundary and auto-approves requests (Antigravity\'s --sandbox may be unavailable on some Windows versions; Codex runs automatically inside the workspace and still pauses for out-of-workspace requests); Full access removes the sandbox and auto-approves all tool permissions, allowing access to files outside the workspace, sensitive actions and external commands—use only for trusted tasks. User questions always wait for you. Writable runs default to a new worktree inside Git and run in place elsewhere. Only you can change this permission; the AI cannot.',
      'defaults.save': 'Save',
      'defaults.saving': 'Saving…',
      'defaults.saved': 'Default models saved',
      'defaults.loading': 'Detecting available models…',
      'defaults.probing': 'Detecting available models in the background…',
      'defaults.loadFailed': 'Could not load model choices.',
      'defaults.retry': 'Retry',
      'defaults.refresh': 'Refresh models',
      'defaults.refreshHint': 'Re-detect available models (skips the cache)',
      'defaults.fallbackNote': 'Model detection failed; showing the built-in fallback list and saving without model validation.',
      'defaults.autoCompactNote': 'Auto-compaction threshold: 0 disables it; it currently applies only to Codex, while Antigravity (agy acp 1.5.31) ignores this threshold and only displays context usage using its default compaction threshold. Changes take effect for newly started runs.',
      'defaults.autoCompactThreshold': 'Auto-compaction threshold (tokens)',
      'defaults.more.toggle': 'More settings (permission · subagents)',
      'defaults.more.thresholdToggle': 'Other settings (auto-compaction threshold)',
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
      'run.error.interrupted': 'The host/plugin reloaded while this run was still in progress; its outcome is unverified. Verify the original external session and task state first.',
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
      'interaction.awaitingApproval': 'Awaiting approval',
      'interaction.awaitingAnswer': 'Awaiting answer',
      'interaction.awaitingCount': '{label} ({count})',
      'interaction.pendingHeadSummary': '{kind}: {title}',
      'interaction.type.approval': 'Approval',
      'interaction.type.question': 'Question',
      'interaction.choice.accept': 'Approve once',
      'interaction.choice.acceptForSession': 'Approve for this session',
      'interaction.choice.decline': 'Decline',
      'interaction.choice.cancel': 'Cancel',
      'interaction.choice.approved': 'Approve once',
      'interaction.choice.approvedForSession': 'Approve for this session',
      'interaction.choice.abort': 'Decline & abort',
      'interaction.choice.allowOnce': 'Allow once',
      'interaction.choice.allowAlways': 'Allow always',
      'interaction.choice.rejectOnce': 'Reject once',
      'interaction.choice.rejectAlways': 'Reject always',
      'interaction.submitting': 'Submitting…',
      'interaction.submitAnswers': 'Submit answers',
      'interaction.delivered': 'Delivered; the external run is continuing…',
      'interaction.otherLabel': 'Other (please specify)',
      'interaction.otherPlaceholder': 'Enter your answer…',
      'interaction.answerPlaceholder': 'Enter your answer…',
      'interaction.secretHint': 'Sensitive input (hidden after submit)',
      'interaction.secretHidden': 'Hidden (sensitive answer)',
      'interaction.validation.required': 'Please select or enter an answer for this question.',
      'interaction.status.answered': 'Answered',
      'interaction.status.expired': 'Expired',
      'interaction.status.cancelled': 'Cancelled',
      'interaction.history.heading': 'Interaction history',
      'interaction.history.choiceLabel': 'Choice: ',
      'interaction.reason.timeout': 'Timed out',
      'interaction.reason.roundEnded': 'Turn ended',
      'interaction.reason.roundCancelled': 'Turn cancelled',
      'interaction.reason.cancelled': 'Cancelled',
      'interaction.reason.protocol': 'Protocol disconnected',
      'interaction.reason.shutdown': 'Plugin shut down',
      'interaction.reason.warningTimeout': 'Stopped after warning timeout',
      'interaction.reason.runDropped': 'Run ended',
      'answer.error.invalidBody': 'Invalid request.',
      'answer.error.invalidSession': 'Invalid session.',
      'answer.error.invalidRun': 'Invalid run identifier.',
      'answer.error.invalidRequest': 'Invalid request identifier.',
      'answer.error.invalidDecision': 'Invalid choice or answer. Check your input and try again.',
      'answer.error.invalidJson': 'Malformed request.',
      'answer.error.bodyTooLarge': 'Request is too large.',
      'answer.error.forbidden': 'Permission denied.',
      'answer.error.notFound': 'Interaction not found, or it does not belong to this session.',
      'answer.error.alreadyAnswered': 'This interaction has already been answered; waiting for status refresh…',
      'answer.error.expired': 'This interaction has expired.',
      'answer.error.cancelled': 'This interaction was cancelled.',
      'answer.error.unavailable': 'Interaction channel is unavailable. Try again shortly.',
      'answer.error.answerFailed': 'Could not deliver the answer. Try again.',
      'answer.error.network': 'Network error. Try again.',
      'answer.error.generic': 'Could not submit answer (HTTP {status}).',
    }
    const CSS = `
@keyframes agm-pulse { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.4; transform: scale(0.8); } }
@keyframes agm-spin { to { transform: rotate(360deg); } }
@keyframes agm-shimmer { 0%, 100% { opacity: 0.45; } 50% { opacity: 0.85; } }
.agm-section { --agm-radius-sm: var(--dsw-radius-sm, 6px); --agm-radius-md: var(--dsw-radius-md, 8px); --agm-ag: var(--dsw-alias-state-business-primary); --agm-codex: var(--dsw-alias-state-purple-primary, color-mix(in srgb, var(--dsw-alias-state-business-primary) 48%, var(--dsw-alias-state-error-primary))); --agm-focus: var(--dsw-alias-state-focus-ring, var(--dsw-alias-state-business-primary)); display: flex; flex-direction: column; gap: 10px; padding: 2px 2px 14px; color: var(--dsw-alias-label-primary); font-family: var(--dsw-font-family, inherit); font-size: 12px; line-height: 1.45; min-width: 0; }
.agm-section *, .agm-section *::before, .agm-section *::after { box-sizing: border-box; }
.agm-spinner { display: inline-block; width: 12px; height: 12px; border: 1.5px solid var(--dsw-alias-border-l2); border-top-color: var(--dsw-alias-state-business-primary); border-radius: 999px; animation: agm-spin 720ms linear infinite; flex-shrink: 0; }
.agm-topbar { display: flex; align-items: center; justify-content: space-between; gap: 6px 8px; flex-wrap: wrap; min-width: 0; padding: 0 2px; }
.agm-meta { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 3px 6px; flex: 1 1 130px; min-width: 0; color: var(--dsw-alias-label-tertiary); font-size: 11px; font-variant-numeric: tabular-nums; line-height: 1.4; }
.agm-meta-count { color: var(--dsw-alias-label-secondary); font-weight: 500; }
.agm-meta-sep { opacity: 0.6; }
.agm-meta-time { white-space: nowrap; }
.agm-section-actions { display: flex; align-items: center; justify-content: flex-end; margin-left: auto; flex-shrink: 0; }
.agm-sidebar-open { display: inline-flex; align-items: center; gap: 5px; height: 24px; padding: 0 8px; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--agm-radius-sm); background: var(--dsw-alias-button-floating-fill, transparent); color: var(--dsw-alias-label-secondary); font: inherit; font-size: 11px; font-weight: 500; white-space: nowrap; cursor: pointer; transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease; }
.agm-sidebar-open:hover { background: var(--dsw-alias-button-floating-hover, var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2))); color: var(--dsw-alias-label-primary); border-color: var(--dsw-alias-border-l3, var(--dsw-alias-border-l2)); }
.agm-sidebar-open:focus-visible { outline: 2px solid var(--agm-focus); outline-offset: 2px; }
.agm-error { padding: 6px 9px; border-radius: var(--agm-radius-sm); border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 32%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 9%, transparent); color: var(--dsw-alias-state-error-primary); font-size: 11px; line-height: 1.45; overflow-wrap: anywhere; }
.agm-note { color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 1.5; }
.agm-note[data-kind='muted'] { color: var(--dsw-alias-label-tertiary); }
.agm-note[data-kind='callout'] { padding: 6px 8px; border-radius: var(--agm-radius-sm); background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-3)); color: var(--dsw-alias-label-secondary); }
.agm-note[data-kind='warn'] { padding: 6px 9px; border-radius: var(--agm-radius-sm); border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary)) 32%, transparent); background: var(--dsw-alias-state-warn-tertiary, color-mix(in srgb, var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary)) 10%, transparent)); color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary))); }
.agm-note[data-kind='saved'] { color: var(--dsw-alias-state-success-primary); font-weight: 500; text-align: center; }
.agm-inline-code { font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-size: 10.5px; padding: 0.5px 4px; border-radius: 4px; background: var(--dsw-alias-bg-layer-3, var(--dsw-alias-bg-layer-2)); color: var(--dsw-alias-label-primary); overflow-wrap: anywhere; }
.agm-session-note { margin: 0; }
.agm-loading-row { display: inline-flex; align-items: center; gap: 7px; padding: 4px 2px; color: var(--dsw-alias-label-tertiary); font-size: 11.5px; }
.agm-runs-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 7px; }
.agm-card { position: relative; display: flex; flex-direction: column; gap: 6px; padding: 8px 10px 8px 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--agm-radius-md); background: var(--dsw-alias-bg-layer-1); min-width: 0; contain: layout style; transition: border-color 140ms ease, background-color 140ms ease; }
.agm-card::before { content: ''; position: absolute; left: 0; top: 7px; bottom: 7px; width: 2.5px; border-radius: 0 3px 3px 0; background: transparent; transition: background-color 140ms ease; }
.agm-card:hover { border-color: var(--dsw-alias-border-l2); }
.agm-card[data-status='running'] { border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 42%, var(--dsw-alias-border-l1)); background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 2.5%, var(--dsw-alias-bg-layer-1)); }
.agm-card[data-status='running']::before { background: var(--dsw-alias-state-business-primary); }
.agm-card[data-status='done']::before { background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 55%, transparent); }
.agm-card[data-status='failed'] { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 42%, var(--dsw-alias-border-l1)); }
.agm-card[data-status='failed']::before { background: var(--dsw-alias-state-error-primary); }
.agm-card[data-status='interrupted'] { border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary)) 42%, var(--dsw-alias-border-l1)); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary)) 2.5%, var(--dsw-alias-bg-layer-1)); }
.agm-card[data-status='interrupted']::before { background: var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary)); }
.agm-card-bar { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
.agm-card-head { display: flex; align-items: center; gap: 6px; flex: 1 1 auto; min-width: 0; padding: 0; border: 0; background: transparent; color: inherit; text-align: left; font: inherit; cursor: pointer; }
.agm-card-head:focus-visible { outline: 2px solid var(--agm-focus); outline-offset: 3px; border-radius: 5px; }
.agm-head-top { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; width: 100%; }
.agm-card-sub { display: flex; flex-direction: column; gap: 5px; min-width: 0; cursor: pointer; }
.agm-caret { display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; border-radius: 4px; color: var(--dsw-alias-label-tertiary); transition: transform 150ms ease, background-color 140ms ease, color 140ms ease; flex-shrink: 0; }
.agm-card-head:hover .agm-caret { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-3)); color: var(--dsw-alias-label-primary); }
.agm-card-head[aria-expanded='true'] .agm-caret { transform: rotate(90deg); }
.agm-harness { display: inline-flex; align-items: center; gap: 4px; padding: 1px 6px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-3)); color: var(--dsw-alias-label-secondary); font-size: 10px; font-weight: 600; letter-spacing: 0.03em; text-transform: uppercase; line-height: 1.5; flex-shrink: 0; }
.agm-harness::before { content: ''; width: 5px; height: 5px; border-radius: 999px; background: currentColor; flex-shrink: 0; }
.agm-card[data-harness='antigravity'] .agm-harness { border-color: color-mix(in srgb, var(--agm-ag) 26%, transparent); background: color-mix(in srgb, var(--agm-ag) 9%, transparent); color: var(--agm-ag); }
.agm-card[data-harness='codex'] .agm-harness { border-color: color-mix(in srgb, var(--agm-codex) 26%, transparent); background: color-mix(in srgb, var(--agm-codex) 9%, transparent); color: var(--agm-codex); }
.agm-id { font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-size: 10.5px; color: var(--dsw-alias-label-tertiary); font-variant-numeric: tabular-nums; flex-shrink: 0; }
.agm-status { display: inline-flex; align-items: center; gap: 5px; margin-left: auto; padding: 1px 7px; border-radius: 999px; font-size: 10.5px; font-weight: 600; line-height: 1.5; flex-shrink: 0; }
.agm-status::before { content: ''; width: 5.5px; height: 5.5px; border-radius: 999px; background: currentColor; flex-shrink: 0; }
.agm-status[data-status='running'] { background: var(--dsw-alias-state-business-tertiary, color-mix(in srgb, var(--dsw-alias-state-business-primary) 14%, transparent)); color: var(--dsw-alias-state-business-primary); }
.agm-status[data-status='running']::before { animation: agm-pulse 1.5s ease-in-out infinite; }
.agm-status[data-status='done'] { background: var(--dsw-alias-state-success-tertiary, color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, transparent)); color: var(--dsw-alias-state-success-primary); }
.agm-status[data-status='failed'] { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 13%, transparent); color: var(--dsw-alias-state-error-primary); }
.agm-status[data-status='interrupted'] { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary)) 14%, transparent); color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary))); }
.agm-run-actions { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; flex-shrink: 0; min-width: 0; }
.agm-run-actions[data-wide='true'] { flex: 1 0 100%; }
.agm-stop { display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 8px; border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, transparent); border-radius: var(--agm-radius-sm); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent); color: var(--dsw-alias-state-error-primary); font: inherit; font-size: 11px; font-weight: 600; line-height: 1; white-space: nowrap; cursor: pointer; transition: background-color 140ms ease, border-color 140ms ease; }
.agm-stop:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover-danger, color-mix(in srgb, var(--dsw-alias-state-error-primary) 16%, transparent)); border-color: var(--dsw-alias-state-error-primary); }
.agm-stop:disabled { opacity: 0.5; cursor: default; }
.agm-stop:focus-visible { outline: 2px solid var(--agm-focus); outline-offset: 2px; }
.agm-warnings { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.agm-warning { padding: 5px 8px; border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary)) 32%, transparent); border-left: 3px solid var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary)); border-radius: var(--agm-radius-sm); background: var(--dsw-alias-state-warn-tertiary, color-mix(in srgb, var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary)) 10%, transparent)); color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary))); font-size: 11px; font-weight: 600; overflow-wrap: anywhere; }
.agm-sub-meta { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; min-width: 0; font-size: 11px; color: var(--dsw-alias-label-secondary); }
.agm-model { display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap; color: var(--dsw-alias-label-secondary); font-size: 11px; min-width: 0; overflow-wrap: anywhere; }
.agm-chip { display: inline-flex; align-items: center; padding: 0 5px; border-radius: 4px; background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-3)); color: var(--dsw-alias-label-secondary); font-size: 10.5px; line-height: 1.55; max-width: 100%; overflow-wrap: anywhere; }
.agm-chip[data-kind='effort'] { color: var(--dsw-alias-label-tertiary); }
.agm-sub-time { margin-left: auto; color: var(--dsw-alias-label-tertiary); font-size: 10.5px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.agm-control-strip { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; min-width: 0; max-width: 100%; }
.agm-control-badge { display: inline-flex; align-items: center; gap: 3px; max-width: 100%; min-width: 0; padding: 0 6px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 999px; background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-3)); color: var(--dsw-alias-label-secondary); font-size: 10px; font-weight: 500; line-height: 1.55; font-variant-numeric: tabular-nums; white-space: normal; overflow-wrap: anywhere; }
.agm-control-badge[data-kind='turn'] { color: var(--dsw-alias-label-primary); font-weight: 600; }
.agm-control-badge[data-kind='source'] { border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 26%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 8%, transparent); color: var(--dsw-alias-state-business-primary); }
.agm-control-badge[data-kind='queue'] { border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 38%, transparent); background: var(--dsw-alias-state-business-tertiary, color-mix(in srgb, var(--dsw-alias-state-business-primary) 13%, transparent)); color: var(--dsw-alias-state-business-primary); font-weight: 600; }
.agm-control-badge[data-kind='approval'], .agm-control-badge[data-kind='question'] { border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary)) 36%, transparent); background: var(--dsw-alias-state-warn-tertiary, color-mix(in srgb, var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary)) 12%, transparent)); color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary))); font-weight: 600; }
.agm-control-badge[data-kind='recovered'][data-tone='warn'] { border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary)) 34%, transparent); background: var(--dsw-alias-state-warn-tertiary, color-mix(in srgb, var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary)) 10%, transparent)); color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary))); }
.agm-control-badge[data-kind='recovered'][data-tone='muted'] { color: var(--dsw-alias-label-tertiary); }
.agm-control-badge[data-kind='output'] { color: var(--dsw-alias-label-secondary); }
.agm-control-badge[data-kind='output'][data-tone='error'] { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 38%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); color: var(--dsw-alias-state-error-primary); font-weight: 600; }
.agm-details { display: flex; flex-direction: column; gap: 5px; min-width: 0; max-width: 100%; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--agm-radius-sm); background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-3)); overflow: hidden; }
.agm-details-toggle { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; width: 100%; min-width: 0; padding: 6px 8px; border: 0; background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 11px; font-weight: 600; text-align: left; cursor: pointer; transition: background-color 140ms ease; }
.agm-details-toggle:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-3)); }
.agm-details-toggle:focus-visible { outline: 2px solid var(--agm-focus); outline-offset: -2px; }
.agm-details-toggle[aria-expanded='true'] .agm-details-caret { transform: rotate(180deg); }
.agm-details-caret { display: inline-flex; align-items: center; justify-content: center; margin-left: auto; color: var(--dsw-alias-label-tertiary); transition: transform 150ms ease; flex-shrink: 0; }
.agm-details-count { display: inline-flex; align-items: center; padding: 0 5px; border-radius: 999px; background: var(--dsw-alias-bg-layer-3, var(--dsw-alias-bg-layer-1)); color: var(--dsw-alias-label-secondary); font-size: 10px; font-weight: 600; font-variant-numeric: tabular-nums; line-height: 1.5; }
.agm-details-fail { display: inline-flex; align-items: center; padding: 0 5px; border-radius: 999px; background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 13%, transparent); color: var(--dsw-alias-state-error-primary); font-size: 10px; font-weight: 600; font-variant-numeric: tabular-nums; line-height: 1.5; }
.agm-details-body { display: flex; flex-direction: column; gap: 6px; padding: 0 7px 7px; min-width: 0; max-width: 100%; }
.agm-artifact-list { display: flex; flex-direction: column; gap: 5px; min-width: 0; max-width: 100%; }
.agm-artifact { display: flex; flex-direction: column; gap: 4px; min-width: 0; max-width: 100%; padding: 5px 7px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--agm-radius-sm); background: var(--dsw-alias-bg-layer-1); }
.agm-artifact[data-status='failed'] { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 42%, var(--dsw-alias-border-l1)); }
.agm-artifact[data-status='passed'] { border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 35%, var(--dsw-alias-border-l1)); }
.agm-artifact-head { display: flex; align-items: flex-start; gap: 5px; flex-wrap: wrap; width: 100%; min-width: 0; padding: 0; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.agm-artifact-head:focus-visible { outline: 2px solid var(--agm-focus); outline-offset: 2px; border-radius: 4px; }
.agm-artifact-kind { display: inline-flex; align-items: center; padding: 0 5px; border-radius: 4px; background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-3)); color: var(--dsw-alias-label-secondary); font-size: 10px; font-weight: 600; line-height: 1.55; flex-shrink: 0; }
.agm-artifact-kind[data-kind='test'] { background: var(--dsw-alias-state-business-tertiary, color-mix(in srgb, var(--dsw-alias-state-business-primary) 12%, transparent)); color: var(--dsw-alias-state-business-primary); }
.agm-artifact-kind[data-kind='diff'] { background: color-mix(in srgb, var(--agm-codex) 12%, transparent); color: var(--agm-codex); }
.agm-artifact-title { flex: 1 1 110px; min-width: 0; max-width: 100%; font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-size: 10.5px; font-weight: 500; color: var(--dsw-alias-label-primary); line-height: 1.4; white-space: normal; overflow-wrap: anywhere; word-break: break-word; }
.agm-artifact-title[data-clamped='true'] { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 1; line-clamp: 1; overflow: hidden; }
.agm-artifact-badges { display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap; min-width: 0; max-width: 100%; margin-left: auto; }
.agm-artifact-status { display: inline-flex; align-items: center; gap: 4px; padding: 0 5px; border-radius: 999px; font-size: 10px; font-weight: 600; line-height: 1.55; background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-3)); color: var(--dsw-alias-label-tertiary); white-space: normal; overflow-wrap: anywhere; }
.agm-artifact-status[data-status='running'] { background: var(--dsw-alias-state-business-tertiary, color-mix(in srgb, var(--dsw-alias-state-business-primary) 13%, transparent)); color: var(--dsw-alias-state-business-primary); }
.agm-artifact-status[data-status='running']::before { content: ''; width: 5px; height: 5px; border-radius: 999px; background: currentColor; flex-shrink: 0; animation: agm-pulse 1.5s ease-in-out infinite; }
.agm-artifact-status[data-status='passed'] { background: var(--dsw-alias-state-success-tertiary, color-mix(in srgb, var(--dsw-alias-state-success-primary) 13%, transparent)); color: var(--dsw-alias-state-success-primary); }
.agm-artifact-status[data-status='failed'] { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 13%, transparent); color: var(--dsw-alias-state-error-primary); }
.agm-artifact-meta { color: var(--dsw-alias-label-tertiary); font-size: 10px; font-variant-numeric: tabular-nums; white-space: normal; overflow-wrap: anywhere; }
.agm-diff-stat { display: inline-flex; align-items: center; gap: 3px; font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-size: 10px; font-variant-numeric: tabular-nums; }
.agm-diff-add-num { color: var(--dsw-alias-state-success-primary); font-weight: 600; }
.agm-diff-del-num { color: var(--dsw-alias-state-error-primary); font-weight: 600; }
.agm-artifact-preview { margin: 0; padding: 4px 6px; max-width: 100%; min-width: 0; border-radius: 4px; background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-3)); color: var(--dsw-alias-label-secondary); font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-size: 10px; line-height: 1.4; white-space: pre-wrap; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; line-clamp: 3; overflow: hidden; }
.agm-output-pre { margin: 0; padding: 6px 8px; max-width: 100%; min-width: 0; max-height: 220px; overflow: auto; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--agm-radius-sm); background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1)); color: var(--dsw-alias-label-primary); font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-size: 10.5px; line-height: 1.45; white-space: pre; tab-size: 2; scrollbar-width: thin; }
.agm-diff-view { display: flex; flex-direction: column; max-width: 100%; min-width: 0; max-height: 240px; overflow: auto; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--agm-radius-sm); background: var(--dsw-alias-bg-layer-1); font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-size: 10.5px; line-height: 1.45; scrollbar-width: thin; }
.agm-diff-line { padding: 0 7px; white-space: pre; min-width: max-content; }
.agm-diff-line[data-kind='add'] { background: var(--dsw-alias-state-success-tertiary, color-mix(in srgb, var(--dsw-alias-state-success-primary) 13%, transparent)); color: var(--dsw-alias-state-success-primary); }
.agm-diff-line[data-kind='del'] { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, transparent); color: var(--dsw-alias-state-error-primary); }
.agm-diff-line[data-kind='hunk'] { background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-3)); color: var(--dsw-alias-state-business-primary); font-weight: 500; }
.agm-diff-line[data-kind='meta'] { color: var(--dsw-alias-label-tertiary); font-weight: 600; }
.agm-diff-line[data-kind='ctx'] { color: var(--dsw-alias-label-secondary); }
.agm-head-summary { color: var(--dsw-alias-label-tertiary); font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
.agm-head-summary[data-kind='summary'] { padding: 4px 7px; border-left: 2px solid var(--dsw-alias-border-l2); border-radius: 0 var(--agm-radius-sm) var(--agm-radius-sm) 0; background: var(--dsw-alias-bg-layer-2, transparent); color: var(--dsw-alias-label-secondary); font-size: 11.5px; line-height: 1.4; white-space: pre-wrap; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; }
.agm-head-summary[data-tone='warn'] { border-left-color: var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary)); background: var(--dsw-alias-state-warn-tertiary, color-mix(in srgb, var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary)) 9%, transparent)); color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary, var(--dsw-alias-label-primary))); }
.agm-body { display: flex; flex-direction: column; gap: 7px; padding-top: 7px; border-top: 1px solid var(--dsw-alias-border-l1); min-width: 0; }
.agm-body[hidden] { display: none; }
.agm-summary { display: flex; flex-direction: column; gap: 3px; min-width: 0; padding: 6px 8px; border-left: 2.5px solid color-mix(in srgb, var(--dsw-alias-state-business-primary) 55%, var(--dsw-alias-border-l2)); border-radius: 0 var(--agm-radius-sm) var(--agm-radius-sm) 0; background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-3)); }
.agm-summary[data-tone='warn'] { border-left-color: var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary)); background: var(--dsw-alias-state-warn-tertiary, color-mix(in srgb, var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary)) 9%, transparent)); }
.agm-summary .agm-label { font-size: 10.5px; font-weight: 600; letter-spacing: 0.02em; color: var(--dsw-alias-label-tertiary); }
.agm-summary[data-tone='warn'] .agm-label { color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary, var(--dsw-alias-label-tertiary))); }
.agm-summary-text { color: var(--dsw-alias-label-primary); font-size: 11.5px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 200px; overflow-y: auto; scrollbar-width: thin; }
.agm-card .agm-title[data-turn] { align-self: flex-end; max-width: 90%; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--agm-radius-md); padding: 6px 8px; }
.agm-summary[data-turn] .agm-summary-text[data-clamped] { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 4; line-clamp: 4; overflow: hidden; }
.agm-title[data-turn] { flex-direction: column; align-items: stretch; }
.agm-title { display: flex; align-items: flex-start; gap: 5px; color: var(--dsw-alias-label-primary); font-size: 12px; font-weight: 500; line-height: 1.45; min-width: 0; overflow-wrap: anywhere; }
.agm-title-main { flex: 1 1 auto; min-width: 0; display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 6px; }
.agm-title-text { min-width: 0; overflow-wrap: anywhere; }
.agm-title[data-clamped='true'] .agm-title-text { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; }
.agm-title[data-boilerplate='true'] .agm-title-text { color: var(--dsw-alias-label-secondary); font-weight: 400; font-size: 11.5px; }
.agm-prompt-tag { display: inline-flex; align-items: center; padding: 0 5px; border-radius: 4px; background: var(--dsw-alias-bg-layer-3, var(--dsw-alias-bg-layer-2)); color: var(--dsw-alias-label-tertiary); font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-size: 10px; font-weight: 500; line-height: 1.6; flex-shrink: 0; }
.agm-expand-btn { display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; padding: 0; border: 1px solid transparent; border-radius: 4px; background: transparent; color: var(--dsw-alias-label-tertiary); cursor: pointer; flex-shrink: 0; transition: background-color 140ms ease, color 140ms ease, transform 140ms ease; }
.agm-expand-btn:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-3)); color: var(--dsw-alias-label-primary); }
.agm-expand-btn[aria-expanded='true'] svg { transform: rotate(180deg); }
.agm-expand-btn:focus-visible { outline: 2px solid var(--agm-focus); outline-offset: 1px; }
.agm-title[data-task] { flex-direction: column; align-items: stretch; gap: 3px; }
.agm-title[data-task] .agm-title-main { display: block; }
.agm-title[data-task] .agm-title-text { display: block; white-space: pre-wrap; max-height: 22em; overflow-y: auto; scrollbar-width: thin; }
.agm-title[data-task][data-clamped] .agm-title-text { display: -webkit-box; overflow: hidden; }
.agm-title[data-task] .agm-expand-btn { align-self: flex-start; width: auto; max-width: 100%; height: auto; gap: 4px; font: inherit; font-size: 11.5px; font-weight: 500; color: var(--dsw-alias-state-business-primary); white-space: normal; overflow-wrap: anywhere; text-align: start; }
.agm-md { min-width: 0; white-space: normal; overflow-wrap: anywhere; line-height: inherit; }
.agm-md > * { margin: 0; }
.agm-md > * + * { margin-top: .55em; }
.agm-md :is(p, li, blockquote) { white-space: pre-wrap; }
.agm-md :is(h1, h2, h3, h4, h5, h6) { font-size: 1.06em; font-weight: 650; line-height: 1.4; color: var(--dsw-alias-label-primary); }
.agm-md h1 { font-size: 1.3em; }
.agm-md h2 { font-size: 1.16em; }
.agm-md strong, .agm-head-summary strong { font-weight: 700; }
.agm-head-summary code { padding: 0 .25em; border-radius: 3px; background: var(--dsw-alias-bg-layer-3, var(--dsw-alias-bg-layer-2)); font: .92em var(--dsw-font-mono, ui-monospace, monospace); }
.agm-md :is(ul, ol) { padding-inline-start: 1.65em; }
.agm-md li + li { margin-top: .15em; }
.agm-md blockquote { padding-inline-start: .8em; border-inline-start: 3px solid var(--dsw-alias-border-l3); color: var(--dsw-alias-label-secondary); }
.agm-md hr { border: 0; border-top: 1px solid var(--dsw-alias-border-l2); }
.agm-md a { color: var(--dsw-alias-state-business-primary); text-decoration: underline; text-underline-offset: .16em; }
.agm-md code, .agm-md-pre { font-family: var(--dsw-font-mono, ui-monospace, monospace); }
.agm-md :not(pre) > code, .agm-md-pre { background: var(--dsw-alias-bg-layer-3, var(--dsw-alias-bg-layer-2)); border-radius: 4px; font-size: .92em; }
.agm-md :not(pre) > code { padding: .08em .3em; }
.agm-md-pre { box-sizing: border-box; max-width: 100%; overflow-x: auto; white-space: pre; overflow-wrap: normal; scrollbar-width: thin; padding: 8px 10px; line-height: 1.5; }
.agm-md-pre[data-language]::before { content: attr(data-language); display: block; color: var(--dsw-alias-label-secondary); font-size: .9em; margin-bottom: 4px; }
.agm-md-table-wrap { max-width: 100%; min-width: 0; overflow-x: auto; scrollbar-width: thin; }
.agm-md-table { border-collapse: collapse; border-spacing: 0; width: max-content; min-width: 100%; font-size: .96em; line-height: 1.45; }
.agm-md-table th, .agm-md-table td { border: 1px solid var(--dsw-alias-border-l2); padding: 4px 8px; vertical-align: top; text-align: left; white-space: normal; overflow-wrap: anywhere; }
.agm-md-table th { background: var(--dsw-alias-bg-layer-3, var(--dsw-alias-bg-layer-2)); color: var(--dsw-alias-label-primary); font-weight: 600; }
.agm-md-table tbody tr:nth-child(even) { background: var(--dsw-alias-bg-layer-2); }
.agm-line { color: var(--dsw-alias-label-secondary); font-size: 11.5px; line-height: 1.4; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; }
.agm-label { color: var(--dsw-alias-label-tertiary); }
.agm-usage { color: var(--dsw-alias-label-tertiary); font-size: 11px; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.agm-metrics { display: flex; flex-direction: column; gap: 6px; padding: 7px 9px; border-radius: var(--agm-radius-sm); background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-3)); }
.agm-stats-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 3px 10px; font-size: 11px; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-secondary); }
.agm-stat { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.agm-stat[data-kind='total'] { color: var(--dsw-alias-label-primary); font-weight: 500; }
.agm-metrics-waiting { display: flex; align-items: center; gap: 6px; color: var(--dsw-alias-label-tertiary); font-size: 11px; }
.agm-metrics-footer { display: flex; align-items: center; justify-content: flex-end; color: var(--dsw-alias-label-tertiary); font-size: 10.5px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.agm-context { display: flex; flex-direction: column; gap: 4px; min-width: 0; padding-top: 5px; border-top: 1px solid var(--dsw-alias-border-l1); }
.agm-context[data-alone='true'] { padding-top: 0; border-top: 0; }
.agm-context-label { color: var(--dsw-alias-label-secondary); font-size: 11px; font-weight: 500; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.agm-context-label[data-level='warn'] { color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary)); }
.agm-context-label[data-level='high'] { color: var(--dsw-alias-state-error-primary); }
.agm-context-bar { width: 100%; height: 6px; border-radius: 999px; background: color-mix(in srgb, var(--dsw-alias-border-l2) 72%, transparent); overflow: hidden; }
.agm-context-fill { height: 100%; border-radius: 999px; background: var(--dsw-alias-state-business-primary); transition: width 220ms ease, background-color 220ms ease; }
.agm-context-fill[data-nonzero='true'] { min-width: 6px; }
.agm-context-fill[data-level='warn'] { background: var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-business-primary)); }
.agm-context-fill[data-level='high'] { background: var(--dsw-alias-state-error-primary); }
.agm-steps { display: flex; flex-direction: column; gap: 6px; max-height: 280px; overflow-y: auto; margin: 0; padding: 7px 2px 2px 9px; border-top: 1px solid var(--dsw-alias-border-l1); list-style: none; scrollbar-width: thin; }
.agm-steps-hint { color: var(--dsw-alias-label-tertiary); font-size: 10.5px; padding-bottom: 2px; }
.agm-step { position: relative; display: flex; flex-direction: column; gap: 3px; padding: 0 0 6px 10px; border-left: 1px solid var(--dsw-alias-border-l1); min-width: 0; }
.agm-step:last-child { padding-bottom: 0; border-left-color: transparent; }
.agm-step::before { content: ''; position: absolute; left: -3px; top: 5px; width: 5px; height: 5px; border-radius: 999px; background: var(--dsw-alias-border-l3, var(--dsw-alias-label-tertiary)); }
.agm-step[data-latest='true']::before { background: var(--dsw-alias-state-business-primary); }
.agm-step[data-status='failed']::before { background: var(--dsw-alias-state-error-primary); }
.agm-step-head { display: flex; align-items: center; gap: 6px; color: var(--dsw-alias-label-secondary); min-width: 0; }
.agm-step-kind { font-size: 11px; font-weight: 600; color: var(--dsw-alias-label-primary); flex-shrink: 0; }
.agm-step[data-status='failed'] .agm-step-kind { color: var(--dsw-alias-state-error-primary); }
.agm-step-meta { margin-left: auto; color: var(--dsw-alias-label-tertiary); font-size: 10.5px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.agm-text, .agm-think, .agm-tool, .agm-step-error { overflow-wrap: anywhere; }
.agm-step-text-wrap { display: flex; align-items: flex-start; gap: 4px; min-width: 0; }
.agm-text { flex: 1 1 auto; min-width: 0; color: var(--dsw-alias-label-primary); font-size: 11.5px; line-height: 1.45; }
.agm-text[data-clamped='true'] { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; line-clamp: 3; overflow: hidden; }
.agm-text[data-boilerplate='true'] { color: var(--dsw-alias-label-tertiary); font-size: 11px; -webkit-line-clamp: 1; line-clamp: 1; }
.agm-think { flex: 1 1 auto; min-width: 0; padding-left: 7px; border-left: 2px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-tertiary); font-size: 11px; font-style: italic; line-height: 1.4; }
.agm-think[data-clamped='true'] { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; }
.agm-step-error { color: var(--dsw-alias-state-error-primary); font-size: 11px; }
.agm-tool { display: flex; flex-wrap: wrap; align-items: center; gap: 3px 6px; padding: 3px 6px; border-radius: var(--agm-radius-sm); background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-3)); }
.agm-tool-name { font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-size: 11px; font-weight: 600; color: var(--dsw-alias-label-primary); }
.agm-tool-args { font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-size: 10.5px; color: var(--dsw-alias-label-secondary); }
.agm-tool-status { padding: 0 5px; border-radius: 999px; background: var(--dsw-alias-bg-layer-3); color: var(--dsw-alias-label-tertiary); font-size: 10px; font-weight: 500; line-height: 1.6; }
.agm-tool-status[data-status='running'] { background: var(--dsw-alias-state-business-tertiary, color-mix(in srgb, var(--dsw-alias-state-business-primary) 14%, transparent)); color: var(--dsw-alias-state-business-primary); }
.agm-tool-status[data-status='done'] { background: var(--dsw-alias-state-success-tertiary, color-mix(in srgb, var(--dsw-alias-state-success-primary) 12%, transparent)); color: var(--dsw-alias-state-success-primary); }
.agm-tool-status[data-status='failed'] { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 14%, transparent); color: var(--dsw-alias-state-error-primary); }
.agm-empty { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 6px; padding: 20px 14px; border: 1px dashed var(--dsw-alias-border-l2); border-radius: var(--agm-radius-md); background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1)); }
.agm-empty-icon { display: inline-flex; align-items: center; justify-content: center; width: 30px; height: 30px; border-radius: var(--agm-radius-md); background: var(--dsw-alias-bg-layer-3); color: var(--dsw-alias-label-tertiary); }
.agm-empty-title { color: var(--dsw-alias-label-primary); font-weight: 500; font-size: 12px; }
.agm-defaults { display: flex; flex-direction: column; gap: 0; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--agm-radius-md); background: var(--dsw-alias-bg-layer-1); overflow: hidden; }
.agm-defaults[data-expanded='true'] { height: 360px; }
.agm-defaults-head { display: flex; align-items: stretch; gap: 4px; flex-shrink: 0; min-width: 0; background: transparent; transition: background-color 140ms ease; }
.agm-defaults-head[data-expanded='true'] { background: var(--dsw-alias-bg-layer-2, transparent); box-shadow: inset 0 -1px 0 var(--dsw-alias-border-l1); }
.agm-defaults-head:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); }
.agm-defaults-toggle { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex: 1 1 auto; width: auto; min-width: 0; padding: 8px 2px 8px 10px; border: 0; background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px; font-weight: 600; cursor: pointer; text-align: left; transition: background-color 140ms ease; }
.agm-defaults-toggle:focus-visible { outline: 2px solid var(--agm-focus); outline-offset: -2px; }
.agm-defaults-toggle-title { display: inline-flex; align-items: center; gap: 7px; min-width: 0; white-space: nowrap; }
.agm-defaults-toggle-icon { color: var(--dsw-alias-label-secondary); flex-shrink: 0; }
.agm-defaults-toggle-caret { display: inline-flex; align-items: center; justify-content: center; color: var(--dsw-alias-label-tertiary); transition: transform 150ms ease; flex-shrink: 0; }
.agm-defaults-toggle[aria-expanded='true'] .agm-defaults-toggle-caret { transform: rotate(180deg); }
.agm-defaults-refresh { display: inline-flex; align-items: center; justify-content: center; gap: 4px; flex: 0 0 auto; align-self: center; min-height: 24px; padding: 2px 7px; margin-right: 6px; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--agm-radius-sm); background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 11px; font-weight: 500; line-height: 1.2; white-space: nowrap; cursor: pointer; transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease, opacity 140ms ease; }
.agm-defaults-refresh:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-1, transparent); border-color: var(--dsw-alias-border-l3, var(--dsw-alias-border-l2)); color: var(--dsw-alias-label-primary); }
.agm-defaults-refresh:disabled { opacity: 0.55; cursor: default; }
.agm-defaults-refresh:focus-visible { outline: 2px solid var(--agm-focus); outline-offset: 2px; }
.agm-defaults-refresh-icon { flex-shrink: 0; }
.agm-defaults-refresh[data-busy='true'] .agm-defaults-refresh-icon { animation: agm-spin 900ms linear infinite; }
.agm-defaults-form { display: flex; flex-direction: column; gap: 12px; padding: 11px 11px 12px; background: var(--dsw-alias-bg-layer-1); flex: 1 1 auto; min-height: 0; min-width: 0; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-gutter: stable; }
.agm-defaults-probing { display: inline-flex; align-items: center; gap: 6px; align-self: flex-start; padding: 0 2px; color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 1.45; }
.agm-defaults-probing::before { content: ''; display: inline-block; width: 5px; height: 5px; border-radius: 999px; background: var(--dsw-alias-state-business-primary); opacity: 0.65; animation: agm-pulse 1.5s ease-in-out infinite; flex-shrink: 0; }
.agm-defaults-loading { display: flex; flex-direction: column; gap: 10px; min-height: 156px; padding: 4px 0; }
.agm-skeleton-group { display: flex; flex-direction: column; gap: 7px; }
.agm-skeleton-bar { height: 10px; width: 42%; border-radius: 4px; background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-3)); animation: agm-shimmer 1.4s ease-in-out infinite; }
.agm-skeleton-input { height: 30px; width: 100%; border-radius: var(--agm-radius-sm); background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-3)); animation: agm-shimmer 1.4s ease-in-out infinite; }
.agm-defaults-threshold { display: flex; flex-direction: column; gap: 6px; min-width: 0; padding-top: 10px; border-top: 1px solid var(--dsw-alias-border-l1); }
.agm-defaults-row { display: flex; flex-direction: column; gap: 8px; min-width: 0; padding-top: 12px; border-top: 1px solid var(--dsw-alias-border-l1); }
.agm-defaults-more-toggle { display: inline-flex; align-items: center; align-self: flex-start; gap: 4px; min-height: 20px; margin: 0; padding: 1px 0; border: 0; border-radius: 2px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 11px; font-weight: 500; line-height: 1.4; text-align: left; cursor: pointer; }
.agm-defaults-more-toggle:hover { color: var(--dsw-alias-label-primary); text-decoration: underline; text-underline-offset: 2px; }
.agm-defaults-more-toggle:focus-visible { outline: 2px solid var(--agm-focus); outline-offset: 2px; }
.agm-defaults-more-toggle-caret { display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; color: var(--dsw-alias-label-tertiary); transition: transform 150ms ease; }
.agm-defaults-more-toggle[aria-expanded='true'] .agm-defaults-more-toggle-caret { transform: rotate(180deg); }
.agm-defaults-more { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.agm-defaults-more[hidden], .agm-defaults-threshold[hidden] { display: none; }
.agm-defaults-harness { display: inline-flex; align-items: center; gap: 7px; color: var(--dsw-alias-label-primary); font-size: 12px; font-weight: 600; letter-spacing: 0.01em; }
.agm-defaults-harness::before { content: ''; width: 7px; height: 7px; border-radius: 999px; background: var(--dsw-alias-label-tertiary); flex-shrink: 0; }
.agm-defaults-row[data-harness='antigravity'] .agm-defaults-harness::before { background: var(--agm-ag); }
.agm-defaults-row[data-harness='codex'] .agm-defaults-harness::before { background: var(--agm-codex); }
.agm-defaults-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: end; gap: 8px; }
.agm-defaults-grid[data-layout='harness'] { grid-template-columns: minmax(0, 1fr); gap: 8px; }
.agm-subagent { display: flex; flex-direction: column; gap: 7px; min-width: 0; padding-top: 8px; border-top: 1px dashed var(--dsw-alias-border-l1); }
.agm-subagent .agm-field-label { font-size: 11px; line-height: 1.35; }
.agm-checkbox { display: inline-flex; align-items: center; gap: 7px; color: var(--dsw-alias-label-primary); font-size: 11.5px; font-weight: 500; cursor: pointer; user-select: none; }
.agm-checkbox input { width: 14px; height: 14px; margin: 0; accent-color: var(--dsw-alias-state-business-primary); cursor: pointer; }
.agm-defaults-actions { display: flex; flex-direction: column; align-items: stretch; gap: 6px; padding-top: 10px; border-top: 1px solid var(--dsw-alias-border-l1); }
.agm-defaults-save { display: inline-flex; align-items: center; justify-content: center; width: 100%; height: 32px; padding: 0 14px; border: 1px solid var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary)); border-radius: var(--agm-radius-sm); background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary)); color: var(--dsw-alias-button-primary-label, var(--dsw-alias-label-primary-foreground, var(--dsw-alias-bg-layer-1))); font: inherit; font-size: 12px; font-weight: 600; cursor: pointer; transition: background-color 140ms ease, border-color 140ms ease, opacity 140ms ease; }
.agm-defaults-save:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover, var(--dsw-alias-brand-primary)); border-color: var(--dsw-alias-button-primary-hover, var(--dsw-alias-brand-primary)); }
.agm-defaults-save:disabled { opacity: 0.5; cursor: default; }
.agm-defaults-save:focus-visible { outline: 2px solid var(--agm-focus); outline-offset: 2px; }
.agm-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.agm-field-inline { display: flex; flex-direction: row; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; row-gap: 4px; min-width: 0; }
.agm-field-inline .agm-select-wrap { width: 112px; flex-shrink: 0; margin-left: auto; }
.agm-field-label { color: var(--dsw-alias-label-secondary); font-size: 11.5px; font-weight: 500; }
.agm-select-wrap { position: relative; display: flex; align-items: center; width: 100%; min-width: 0; }
.agm-select-chevron { position: absolute; right: 8px; top: 50%; transform: translateY(-50%); display: inline-flex; color: var(--dsw-alias-label-tertiary); pointer-events: none; transition: color 140ms ease; }
.agm-select-wrap:hover .agm-select-chevron { color: var(--dsw-alias-label-secondary); }
.agm-select:disabled + .agm-select-chevron { opacity: 0.45; }
.agm-select, .agm-number { width: 100%; height: 30px; padding: 4px 9px; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--agm-radius-sm); background-color: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1)); color: var(--dsw-alias-label-primary); font: inherit; font-size: 11.5px; transition: border-color 140ms ease, background-color 140ms ease, box-shadow 140ms ease; }
.agm-select { appearance: none; -webkit-appearance: none; padding-right: 26px; cursor: pointer; text-overflow: ellipsis; }
.agm-number { font-variant-numeric: tabular-nums; }
.agm-select:hover:not(:disabled), .agm-number:hover:not(:disabled) { border-color: var(--dsw-alias-border-l3, var(--dsw-alias-border-l2)); }
.agm-select:disabled, .agm-number:disabled { opacity: 0.48; cursor: default; }
.agm-select:focus-visible, .agm-number:focus-visible { outline: none; border-color: var(--dsw-alias-state-business-primary); box-shadow: 0 0 0 2px color-mix(in srgb, var(--agm-focus) 28%, transparent); }
.agm-link-button { padding: 0; border: 0; background: transparent; color: var(--dsw-alias-link, var(--dsw-alias-state-business-primary)); font: inherit; font-weight: 600; cursor: pointer; text-decoration: underline; }
.agm-section[data-agm-surface='sidebar'] { --agm-codex: var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary)); height: 100%; min-height: 0; box-sizing: border-box; overflow-y: auto; overflow-x: hidden; padding: 10px 12px 24px; gap: 10px; scrollbar-width: thin; background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1)); }
.agm-section[data-agm-surface='sidebar'] > * { flex-shrink: 0; }
.agm-section[data-agm-surface='sidebar'] > .agm-runs-list { align-self: center; width: 100%; max-width: 640px; gap: 24px; padding-top: 4px; }
.agm-section.agm-conversations { --agm-codex: var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary)); container: agm-conversations / inline-size; height: 100%; min-height: 0; padding: 0; overflow: hidden; background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1)); }
.agm-conversation-layout { display: grid; grid-template-columns: minmax(0, 1fr); flex: 1; min-height: 0; min-width: 0; }
.agm-conversation-nav, .agm-conversation-main { display: flex; flex-direction: column; min-height: 0; min-width: 0; }
.agm-conversation-nav { background: color-mix(in srgb, var(--dsw-alias-bg-layer-2) 78%, var(--dsw-alias-bg-layer-3)); }
.agm-conversation-layout[data-view='content'] > .agm-conversation-nav, .agm-conversation-layout[data-view='list'] > .agm-conversation-main { display: none; }
.agm-conversation-scroll { min-height: 0; min-width: 0; overflow: auto; overflow-x: hidden; overscroll-behavior: contain; scrollbar-width: thin; }
.agm-conversation-nav .agm-conversation-scroll { flex: 1; padding: 4px 10px 12px; }
.agm-conversation-pane { display: flex; flex: 1; flex-direction: column; gap: 12px; padding: 12px 12px 22px; }
.agm-conversation-pane > * { flex-shrink: 0; margin-inline: auto; width: 100%; max-width: 640px; box-sizing: border-box; }
.agm-conversation-pane > .agm-runs-list { gap: 24px; }
.agm-conversation-tools, .agm-conversation-header { flex: none; padding: 12px; min-width: 0; }
.agm-conversation-header { border-bottom: 1px solid var(--dsw-alias-border-l1, var(--dsw-alias-border-l2)); background: var(--dsw-alias-bg-layer-1); }
.agm-conversation-context { flex: none; min-width: 0; padding: 7px 12px 8px; border-bottom: 1px solid var(--dsw-alias-border-l1, var(--dsw-alias-border-l2)); background: var(--dsw-alias-bg-layer-1); }
.agm-conversation-context .agm-context { padding-top: 0; border-top: 0; gap: 5px; }
.agm-conversation-context .agm-context-label { font-size: 11.5px; }
.agm-conversation-context .agm-context-bar { height: 5px; }
.agm-conversation-tokens { display: flex; flex-wrap: wrap; gap: 2px 10px; margin-top: 5px; min-width: 0; font-size: 11px; line-height: 1.4; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-secondary); }
.agm-conversation-token { min-width: 0; max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
.agm-conversation-token[data-kind='total'] { color: var(--dsw-alias-label-primary); font-weight: 500; }
.agm-conversation-heading { display: flex; align-items: baseline; flex-wrap: wrap; justify-content: space-between; gap: 2px 8px; margin-bottom: 8px; }
.agm-conversation-heading h2, .agm-conversation-header h2 { margin: 0; font-size: 14px; font-weight: 650; overflow-wrap: anywhere; }
.agm-conversation-header h2 { font-size: 16px; line-height: 1.3; }
.agm-conversation-header h2:focus { outline-offset: 2px; }
.agm-conversation-info { display: flex; flex-wrap: wrap; gap: 2px 8px; align-items: baseline; margin-top: 4px; overflow-wrap: anywhere; }
.agm-conversation-search { position: relative; display: block; }
.agm-conversation-search svg { position: absolute; inset-inline-start: 8px; top: 8px; color: var(--dsw-alias-label-secondary); pointer-events: none; }
.agm-conversation-search input { box-sizing: border-box; width: 100%; height: 32px; padding: 0 8px 0 28px; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--agm-radius-sm); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; }
.agm-conversation-search input::placeholder { color: var(--dsw-alias-label-secondary); }
.agm-conversation-group { margin-bottom: 10px; }
.agm-conversation-group h3 { display: flex; align-items: center; gap: 6px; margin: 0 2px 4px; padding: 4px; font-size: 11px; font-weight: 650; color: var(--dsw-alias-label-secondary); }
.agm-conversation-group h3 > span:first-of-type { flex: 1; overflow-wrap: anywhere; }
.agm-conversation-group ul { display: grid; gap: 3px; list-style: none; padding: 0; margin: 0; }
.agm-conversation-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 2px 6px; width: 100%; padding: 7px 8px; text-align: start; color: inherit; font: inherit; border: 1px solid transparent; border-radius: var(--agm-radius-md); background: transparent; cursor: pointer; }
.agm-conversation-row:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-3)); }
.agm-conversation-row[aria-current='true'] { background: var(--dsw-alias-bg-layer-1); border-color: var(--dsw-alias-border-l2); box-shadow: inset 2px 0 var(--agm-focus); }
.agm-conversation-row:focus-visible, .agm-conversation-search input:focus-visible { outline: 2px solid var(--agm-focus); outline-offset: 1px; }
.agm-conversation-title, .agm-conversation-model { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.agm-conversation-title { font-weight: 600; }
.agm-conversation-meta { grid-column: 1 / -1; display: flex; flex-wrap: wrap; align-items: center; gap: 2px 6px; color: var(--dsw-alias-label-secondary); font-size: 10px; }
.agm-conversation-model { min-width: 0; max-width: 100%; }
.agm-conversation-badge { padding: 0 5px; border-radius: 999px; background: var(--dsw-alias-bg-layer-3); color: var(--dsw-alias-label-primary); }
.agm-conversation-dot { border-radius: 50%; width: 7px; height: 7px; background: var(--dsw-alias-label-tertiary); }
.agm-conversation-dot[data-status='done'] { background: var(--dsw-alias-state-success-primary); }
.agm-conversation-dot[data-status='failed'] { background: var(--dsw-alias-state-error-primary); }
.agm-conversation-dot[data-status='interrupted'] { background: var(--dsw-alias-state-warn-primary); }
.agm-conversation-dot[data-status='running'] { background: var(--dsw-alias-state-business-primary); box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-state-business-primary) 22%, transparent); }
.agm-conversation-icon { flex-shrink: 0; }
.agm-conversation-back { margin-bottom: 8px; min-height: 28px; }
.agm-conversation-current-link { margin-top: 8px; min-height: 28px; }
@container agm-conversations (min-width: 580px) {
  .agm-conversation-layout { grid-template-columns: 224px minmax(0, 1fr); }
  .agm-conversation-layout[data-view] > .agm-conversation-nav, .agm-conversation-layout[data-view] > .agm-conversation-main { display: flex; }
  .agm-conversation-nav { border-inline-end: 1px solid var(--dsw-alias-border-l1, var(--dsw-alias-border-l2)); }
  .agm-conversation-back { display: none; }
  .agm-conversation-header, .agm-conversation-pane, .agm-conversation-context { padding-inline: 18px; }
}
.agm-turn { --agm-accent: var(--agm-ag); --agm-reply-accent: var(--agm-accent); display: flex; flex-direction: column; gap: 7px; min-width: 0; overflow-wrap: anywhere; }
.agm-turn[data-harness='codex'] { --agm-accent: var(--agm-codex); }
.agm-turn[data-status='failed'] { --agm-reply-accent: var(--dsw-alias-state-error-primary); }
.agm-turn[data-status='interrupted'], .agm-turn[data-awaiting] { --agm-reply-accent: var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary)); }
.agm-turn .agm-title { align-self: flex-end; max-width: 90%; padding: 9px 11px; margin-bottom: 3px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 13px 4px 13px 13px; background: var(--dsw-alias-bg-layer-3, var(--dsw-alias-bg-layer-1)); font-weight: 400; font-size: 13px; line-height: 1.55; }
.agm-turn .agm-title-text { white-space: pre-wrap; }
.agm-turn .agm-title[data-clamped='true'] .agm-title-text { -webkit-line-clamp: 4; line-clamp: 4; }
.agm-turn .agm-card-bar { gap: 5px 8px; }
.agm-turn .agm-run-actions { max-width: 100%; }
.agm-turn .agm-card-head { flex: 1 1 164px; gap: 8px; padding: 3px; border-radius: 8px; }
.agm-turn .agm-card-head:hover { background: color-mix(in srgb, var(--agm-accent) 6%, transparent); }
.agm-avatar { display: grid; place-items: center; flex: 0 0 28px; height: 28px; border: 1px solid color-mix(in srgb, var(--agm-accent) 34%, transparent); border-radius: 50%; background: color-mix(in srgb, var(--agm-accent) 13%, var(--dsw-alias-bg-layer-1)); color: color-mix(in srgb, var(--agm-accent) 70%, var(--dsw-alias-label-primary)); font-size: 13px; font-weight: 700; }
.agm-turn .agm-head-top { gap: 3px 7px; }
.agm-turn .agm-harness { padding: 0; border: 0; background: none; color: var(--dsw-alias-label-primary); font-size: 12px; letter-spacing: 0; text-transform: none; }
.agm-turn .agm-harness::before { content: none; }
.agm-turn .agm-status { margin-left: 0; }
.agm-turn .agm-status[data-status='running'] { color: color-mix(in srgb, var(--agm-accent) 74%, var(--dsw-alias-label-primary)); background: color-mix(in srgb, var(--agm-accent) 12%, var(--dsw-alias-bg-layer-1)); }
.agm-turn[data-awaiting] .agm-status[data-status='running']::before, .agm-turn .agm-awaiting::before { animation: none; }
.agm-turn .agm-status[data-status='done'] { color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-layer-1); }
.agm-identity-model { flex: 1 0 100%; min-width: 0; }
.agm-turn .agm-chip { padding: 0; background: none; color: var(--dsw-alias-label-secondary); }
.agm-turn .agm-chip[data-kind='effort']::before { content: '·'; margin-inline: 2px 5px; }
.agm-turn .agm-stop, .agm-turn .agm-expand-btn, .agm-turn .agm-details-toggle { min-height: 26px; }
.agm-turn .agm-link-button:focus-visible { outline: 2px solid var(--agm-focus); outline-offset: 2px; }
.agm-reply { display: flex; flex-direction: column; gap: 8px; min-width: 0; margin-inline-end: 3%; padding: 10px; border: 1px solid color-mix(in srgb, var(--agm-reply-accent) 24%, var(--dsw-alias-border-l1)); border-radius: 4px 13px 13px 13px; background: color-mix(in srgb, var(--agm-reply-accent) 3%, var(--dsw-alias-bg-layer-1)); }
.agm-turn[data-status='running'] .agm-reply, .agm-turn[data-awaiting] .agm-reply { border-color: color-mix(in srgb, var(--agm-reply-accent) 50%, var(--dsw-alias-border-l1)); }
.agm-turn[data-status='done'] .agm-reply { background: var(--dsw-alias-bg-layer-1); }
.agm-turn .agm-reply[data-history] { --agm-reply-accent: var(--agm-accent); margin-bottom: 8px; }
.agm-turn .agm-body { gap: 9px; padding: 0; border: 0; }
.agm-turn .agm-summary, .agm-turn .agm-head-summary { padding: 0; border: 0; background: none; }
.agm-turn .agm-summary[data-tone='warn'] { border-inline-start: 2px solid var(--dsw-alias-state-warn-primary, var(--agm-reply-accent)); padding-inline-start: 8px; }
.agm-turn .agm-summary-text, .agm-turn .agm-head-summary[data-kind='summary'] { color: var(--dsw-alias-label-primary); font-size: 14px; line-height: 1.65; }
.agm-turn .agm-summary-text { max-height: none; overflow: visible; }
.agm-turn .agm-head-summary { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 4; line-clamp: 4; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.55; }
.agm-turn .agm-head-summary[data-tone='warn'] { color: var(--dsw-alias-state-warn-label, var(--dsw-alias-label-primary)); }
.agm-narration { display: flex; flex-direction: column; gap: 4px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.6; white-space: pre-wrap; }
.agm-turn .agm-details { background: color-mix(in srgb, var(--agm-accent) 4%, var(--dsw-alias-bg-layer-1)); }
.agm-turn .agm-artifact-title { flex-basis: 84px; }
.agm-turn .agm-artifact { border-color: var(--dsw-alias-border-l1); }
.agm-turn .agm-interaction[data-status='pending'] { background: color-mix(in srgb, var(--agm-reply-accent) 8%, var(--dsw-alias-bg-layer-1)); }
.agm-turn .agm-steps { padding-inline-start: 0; }
.agm-turn .agm-metrics { padding: 6px 0 0; gap: 3px; border-top: 1px solid var(--dsw-alias-border-l1); border-radius: 0; background: none; }
.agm-turn .agm-stats-grid { display: flex; flex-wrap: wrap; gap: 2px 9px; }
.agm-turn .agm-stat, .agm-turn .agm-stat[data-kind='total'] { white-space: normal; color: var(--dsw-alias-label-secondary); font-weight: 400; }
.agm-turn .agm-context { border: 0; padding: 0; }
.agm-turn .agm-context-bar { height: 3px; }
.agm-reply-footer { display: flex; flex-direction: column; gap: 3px; min-width: 0; color: var(--dsw-alias-label-secondary); font-size: 10.5px; font-variant-numeric: tabular-nums; }
.agm-reply-meta { display: flex; flex-wrap: wrap; gap: 2px 8px; align-items: center; min-width: 0; }
.agm-turn .agm-id { flex-shrink: 1; min-width: 0; }
.agm-turn .agm-control-badge { padding-inline: 0; border: 0; background: none; color: var(--dsw-alias-label-secondary); font-weight: 400; }
.agm-turn .agm-control-badge + .agm-control-badge::before { content: '·'; margin-inline: 2px 4px; }
.agm-turn .agm-control-badge[data-tone='error'] { color: var(--dsw-alias-state-error-primary); }
.agm-turn .agm-control-badge[data-tone='warn'] { color: var(--dsw-alias-state-warn-label, var(--dsw-alias-label-primary)); }
aside .agm-section[data-agm-surface='panel'] { box-sizing: border-box; max-height: calc(100dvh - 300px); min-height: 0; overflow-y: auto; overflow-x: hidden; scrollbar-width: thin; }
aside .agm-section[data-agm-surface='panel'] > * { flex-shrink: 0; }
aside .agm-section[data-agm-surface='panel']:has(.agm-defaults-form) { overscroll-behavior: contain; }
.agm-card[data-awaiting] { border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary)) 55%, var(--dsw-alias-border-l1)); }
.agm-awaiting { display: inline-flex; align-items: center; gap: 4px; max-width: 100%; min-width: 0; padding: 1px 7px; border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary)) 38%, transparent); border-radius: 999px; background: var(--dsw-alias-state-warn-tertiary, color-mix(in srgb, var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary)) 13%, transparent)); color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary))); font-size: 10.5px; font-weight: 600; line-height: 1.45; white-space: normal; overflow-wrap: anywhere; }
.agm-awaiting::before { content: ''; width: 5.5px; height: 5.5px; border-radius: 999px; background: currentColor; flex-shrink: 0; animation: agm-pulse 1.5s ease-in-out infinite; }
.agm-interactions { display: flex; flex-direction: column; gap: 7px; min-width: 0; }
.agm-interaction { display: flex; flex-direction: column; gap: 7px; min-width: 0; padding: 8px 9px; border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-business-primary)) 38%, var(--dsw-alias-border-l1)); border-left: 3px solid var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-business-primary)); border-radius: var(--agm-radius-sm); background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1)); }
.agm-interaction-head { display: flex; align-items: flex-start; gap: 5px 6px; flex-wrap: wrap; min-width: 0; }
.agm-interaction-kind { display: inline-flex; align-items: center; padding: 1px 6px; border-radius: 999px; background: var(--dsw-alias-state-warn-tertiary, color-mix(in srgb, var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-business-primary)) 14%, transparent)); color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary, var(--dsw-alias-label-primary))); font-size: 10px; font-weight: 600; line-height: 1.5; flex-shrink: 0; }
.agm-interaction-title { flex: 1 1 140px; min-width: 0; color: var(--dsw-alias-label-primary); font-size: 12px; font-weight: 600; line-height: 1.4; white-space: normal; overflow-wrap: anywhere; word-break: break-word; }
.agm-interaction-summary { margin: 0; padding: 5px 7px; border-left: 2px solid var(--dsw-alias-border-l2); border-radius: 0 var(--agm-radius-sm) var(--agm-radius-sm) 0; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; max-height: 160px; overflow-y: auto; scrollbar-width: thin; }
.agm-interaction-details { display: flex; flex-direction: column; gap: 3px; min-width: 0; padding: 4px 7px; border-radius: var(--agm-radius-sm); background: var(--dsw-alias-bg-layer-1); font-size: 11px; line-height: 1.4; }
.agm-interaction-detail { display: flex; flex-wrap: wrap; gap: 2px 5px; min-width: 0; }
.agm-interaction-detail-key { color: var(--dsw-alias-label-tertiary); font-weight: 500; flex-shrink: 0; }
.agm-interaction-detail-val { color: var(--dsw-alias-label-secondary); min-width: 0; overflow-wrap: anywhere; word-break: break-word; }
.agm-interaction-options { display: flex; flex-wrap: wrap; gap: 6px; min-width: 0; }
.agm-choice-btn { display: inline-flex; align-items: center; justify-content: center; gap: 5px; max-width: 100%; min-width: 0; min-height: 28px; padding: 5px 10px; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--agm-radius-sm); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; font-size: 11.5px; font-weight: 600; line-height: 1.35; text-align: center; white-space: normal; overflow-wrap: anywhere; word-break: break-word; cursor: pointer; transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease, opacity 140ms ease; }
.agm-choice-btn:hover:not(:disabled) { border-color: var(--dsw-alias-border-l3, var(--dsw-alias-border-l2)); background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-3)); }
.agm-choice-btn[data-tone='allow'] { border-color: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary, var(--dsw-alias-state-business-primary))); background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary, var(--dsw-alias-state-business-primary))); color: var(--dsw-alias-button-primary-label, var(--dsw-alias-label-primary-foreground, var(--dsw-alias-bg-layer-1))); }
.agm-choice-btn[data-tone='allow']:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover, var(--dsw-alias-brand-primary, var(--dsw-alias-state-business-primary))); border-color: var(--dsw-alias-button-primary-hover, var(--dsw-alias-brand-primary, var(--dsw-alias-state-business-primary))); }
.agm-choice-btn[data-tone='deny'] { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 42%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 9%, var(--dsw-alias-bg-layer-1)); color: var(--dsw-alias-state-error-primary); }
.agm-choice-btn[data-tone='deny']:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover-danger, color-mix(in srgb, var(--dsw-alias-state-error-primary) 16%, var(--dsw-alias-bg-layer-1))); border-color: var(--dsw-alias-state-error-primary); }
.agm-choice-btn:disabled { opacity: 0.5; cursor: default; }
.agm-choice-btn:focus-visible { outline: 2px solid var(--agm-focus); outline-offset: 2px; }
.agm-q-form { display: flex; flex-direction: column; gap: 9px; min-width: 0; }
.agm-q-item { display: flex; flex-direction: column; gap: 5px; min-width: 0; padding-top: 6px; border-top: 1px dashed var(--dsw-alias-border-l1); }
.agm-q-item:first-child { padding-top: 0; border-top: 0; }
.agm-q-header { color: var(--dsw-alias-label-secondary); font-size: 11px; font-weight: 600; line-height: 1.35; overflow-wrap: anywhere; word-break: break-word; }
.agm-q-prompt { color: var(--dsw-alias-label-primary); font-size: 11.5px; font-weight: 500; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; }
.agm-q-secret-hint { color: var(--dsw-alias-label-tertiary); font-size: 10.5px; line-height: 1.35; overflow-wrap: anywhere; }
.agm-q-options { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.agm-q-option { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; width: 100%; max-width: 100%; min-width: 0; padding: 6px 8px; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--agm-radius-sm); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; text-align: left; white-space: normal; overflow-wrap: anywhere; word-break: break-word; cursor: pointer; transition: background-color 140ms ease, border-color 140ms ease, opacity 140ms ease; }
.agm-q-option:hover:not(:disabled) { border-color: var(--dsw-alias-border-l3, var(--dsw-alias-border-l2)); background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-3)); }
.agm-q-option[aria-pressed='true'] { border-color: var(--dsw-alias-state-business-primary); background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 11%, var(--dsw-alias-bg-layer-1)); }
.agm-q-option:disabled { opacity: 0.5; cursor: default; }
.agm-q-option:focus-visible { outline: 2px solid var(--agm-focus); outline-offset: 1px; }
.agm-q-option-label { font-size: 11.5px; font-weight: 600; line-height: 1.35; min-width: 0; max-width: 100%; overflow-wrap: anywhere; word-break: break-word; }
.agm-q-option-desc { color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 1.4; min-width: 0; max-width: 100%; overflow-wrap: anywhere; word-break: break-word; }
.agm-q-other { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.agm-input, .agm-textarea { width: 100%; max-width: 100%; min-width: 0; box-sizing: border-box; padding: 5px 8px; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--agm-radius-sm); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; font-size: 11.5px; line-height: 1.4; transition: border-color 140ms ease, box-shadow 140ms ease; }
.agm-textarea { resize: vertical; min-height: 52px; }
.agm-input:disabled, .agm-textarea:disabled { opacity: 0.5; cursor: default; }
.agm-input:focus-visible, .agm-textarea:focus-visible { outline: none; border-color: var(--dsw-alias-state-business-primary); box-shadow: 0 0 0 2px color-mix(in srgb, var(--agm-focus) 28%, transparent); }
.agm-q-submit { display: inline-flex; align-items: center; justify-content: center; width: 100%; max-width: 100%; min-width: 0; min-height: 30px; padding: 5px 12px; border: 1px solid var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary, var(--dsw-alias-state-business-primary))); border-radius: var(--agm-radius-sm); background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary, var(--dsw-alias-state-business-primary))); color: var(--dsw-alias-button-primary-label, var(--dsw-alias-label-primary-foreground, var(--dsw-alias-bg-layer-1))); font: inherit; font-size: 11.5px; font-weight: 600; line-height: 1.35; white-space: normal; overflow-wrap: anywhere; cursor: pointer; transition: background-color 140ms ease, border-color 140ms ease, opacity 140ms ease; }
.agm-q-submit:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover, var(--dsw-alias-brand-primary, var(--dsw-alias-state-business-primary))); border-color: var(--dsw-alias-button-primary-hover, var(--dsw-alias-brand-primary, var(--dsw-alias-state-business-primary))); }
.agm-q-submit:disabled { opacity: 0.5; cursor: default; }
.agm-q-submit:focus-visible { outline: 2px solid var(--agm-focus); outline-offset: 2px; }
.agm-delivered { padding: 5px 8px; border-radius: var(--agm-radius-sm); border: 1px solid color-mix(in srgb, var(--dsw-alias-state-success-primary) 32%, transparent); background: var(--dsw-alias-state-success-tertiary, color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent)); color: var(--dsw-alias-state-success-primary); font-size: 11px; font-weight: 500; line-height: 1.4; overflow-wrap: anywhere; }
.agm-history-list { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.agm-history-heading { color: var(--dsw-alias-label-tertiary); font-size: 10.5px; font-weight: 600; line-height: 1.35; }
.agm-history-item { display: flex; flex-direction: column; gap: 3px; min-width: 0; padding: 6px 8px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--agm-radius-sm); background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1)); }
.agm-history-head { display: flex; align-items: center; justify-content: space-between; gap: 4px 6px; flex-wrap: wrap; min-width: 0; }
.agm-history-title { flex: 1 1 120px; min-width: 0; color: var(--dsw-alias-label-primary); font-size: 11.5px; font-weight: 500; line-height: 1.4; white-space: normal; overflow-wrap: anywhere; word-break: break-word; }
.agm-interaction-status { display: inline-flex; align-items: center; padding: 1px 6px; border-radius: 999px; font-size: 10px; font-weight: 600; line-height: 1.45; flex-shrink: 0; }
.agm-interaction-status[data-status='answered'] { background: var(--dsw-alias-state-success-tertiary, color-mix(in srgb, var(--dsw-alias-state-success-primary) 13%, transparent)); color: var(--dsw-alias-state-success-primary); }
.agm-interaction-status[data-status='expired'] { background: var(--dsw-alias-state-warn-tertiary, color-mix(in srgb, var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary)) 12%, transparent)); color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary))); }
.agm-interaction-status[data-status='cancelled'] { background: var(--dsw-alias-bg-layer-3, var(--dsw-alias-bg-layer-2)); color: var(--dsw-alias-label-tertiary); }
.agm-history-answer, .agm-history-reason { color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 1.4; white-space: normal; overflow-wrap: anywhere; word-break: break-word; }
.agm-history-qa { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.agm-history-qa-row { display: flex; flex-direction: column; gap: 1px; min-width: 0; font-size: 11px; line-height: 1.4; }
.agm-history-q { color: var(--dsw-alias-label-tertiary); overflow-wrap: anywhere; word-break: break-word; }
.agm-history-a { color: var(--dsw-alias-label-primary); font-weight: 500; overflow-wrap: anywhere; word-break: break-word; }
.agm-section[data-agm-surface='sidebar']::-webkit-scrollbar, aside .agm-section[data-agm-surface='panel']::-webkit-scrollbar, .agm-defaults-form::-webkit-scrollbar, .agm-steps::-webkit-scrollbar, .agm-summary-text::-webkit-scrollbar, .agm-interaction-summary::-webkit-scrollbar, .agm-output-pre::-webkit-scrollbar, .agm-diff-view::-webkit-scrollbar { width: 6px; height: 6px; }
.agm-section[data-agm-surface='sidebar']::-webkit-scrollbar-thumb, aside .agm-section[data-agm-surface='panel']::-webkit-scrollbar-thumb, .agm-defaults-form::-webkit-scrollbar-thumb, .agm-steps::-webkit-scrollbar-thumb, .agm-summary-text::-webkit-scrollbar-thumb, .agm-interaction-summary::-webkit-scrollbar-thumb, .agm-output-pre::-webkit-scrollbar-thumb, .agm-diff-view::-webkit-scrollbar-thumb { border-radius: 999px; background: var(--dsw-alias-border-l2); }
.agm-section[data-agm-surface='sidebar']::-webkit-scrollbar-thumb:hover, aside .agm-section[data-agm-surface='panel']::-webkit-scrollbar-thumb:hover, .agm-defaults-form::-webkit-scrollbar-thumb:hover, .agm-steps::-webkit-scrollbar-thumb:hover, .agm-summary-text::-webkit-scrollbar-thumb:hover, .agm-interaction-summary::-webkit-scrollbar-thumb:hover, .agm-output-pre::-webkit-scrollbar-thumb:hover, .agm-diff-view::-webkit-scrollbar-thumb:hover { background: var(--dsw-alias-border-l3, var(--dsw-alias-label-tertiary)); }
@media (prefers-reduced-motion: reduce) { .agm-status[data-status='running']::before, .agm-awaiting::before, .agm-artifact-status[data-status='running']::before, .agm-spinner, .agm-defaults-probing::before, .agm-defaults-refresh[data-busy='true'] .agm-defaults-refresh-icon, .agm-skeleton-bar, .agm-skeleton-input { animation: none; } .agm-card, .agm-caret, .agm-details-caret, .agm-details-toggle, .agm-context-fill, .agm-defaults-head, .agm-defaults-toggle, .agm-defaults-toggle-caret, .agm-defaults-refresh, .agm-defaults-more-toggle, .agm-defaults-more-toggle-caret, .agm-defaults-save, .agm-select, .agm-number, .agm-sidebar-open, .agm-stop, .agm-expand-btn, .agm-select-chevron, .agm-choice-btn, .agm-q-option, .agm-q-submit, .agm-input, .agm-textarea { transition: none; } }
`
    const DEFAULTS_ERROR_CODES = [
      'invalidBody', 'invalidDefaults', 'invalidHarness', 'invalidModel', 'invalidEffort', 'invalidPermission',
      'invalidAutoCompactThreshold', 'invalidAllowSubagents', 'invalidMaxDepth', 'invalidMaxConcurrent',
      'invalidJson', 'bodyTooLarge', 'forbidden', 'saveFailed', 'unavailable', 'network',
    ]
    const RUN_ERROR_CODES = ['spawn', 'protocol', 'timeout', 'stopped', 'turnFailed', 'options', 'cancelled', 'warningTimeout', 'interrupted', 'unknown']
    const SUBAGENT_FALLBACK = { allowSubagents: true, maxDepth: 1, maxConcurrent: 4 }
    const SUBAGENT_DEPTH_RANGE = [0, 8]
    const SUBAGENT_CONCURRENT_RANGE = [1, 16]
    const OPTIONS_POLL_MS = 500
    const OPTIONS_RETRY_MAX_MS = 4000
    const OPTIONS_REQUEST_TIMEOUT_MS = 8000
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
    function contextUsageInfo(context) {
      const hasContextUsed = Boolean(context && typeof context === 'object' && Number.isFinite(context.used) && context.used >= 0)
      if (!hasContextUsed) return null
      const hasContextWindow = Boolean(Number.isFinite(context.window) && context.window > 0)
      const percent = hasContextWindow
        ? (Number.isFinite(context.percent) ? context.percent : Math.round((context.used / context.window) * 100))
        : null
      const percentClamped = percent === null ? null : Math.max(0, Math.min(100, percent))
      const level = percent === null ? '' : (percent >= 85 ? 'high' : (percent >= 70 ? 'warn' : 'normal'))
      return { context, hasContextWindow, percent, percentClamped, level }
    }
    function contextUsageText(view, t) {
      return view.hasContextWindow
        ? t('context.known', { used: number(view.context.used), window: number(view.context.window), percent: view.percent })
        : t('context.noWindow', { used: number(view.context.used) })
    }
    function contextUsageNode(context, t, keyPrefix, alone) {
      const view = contextUsageInfo(context)
      if (!view) return null
      return h('div', { className: 'agm-context', 'data-alone': alone ? 'true' : undefined, key: keyPrefix }, [
        h('div', { className: 'agm-context-label', 'data-field': 'context', 'data-level': view.level || undefined, key: keyPrefix + '-label' }, contextUsageText(view, t)),
        view.percentClamped !== null ? h('div', { className: 'agm-context-bar', key: keyPrefix + '-bar', 'aria-hidden': 'true' }, [
          h('div', {
            className: 'agm-context-fill',
            'data-level': view.level,
            'data-nonzero': view.percentClamped > 0 ? 'true' : 'false',
            style: { width: view.percentClamped + '%' },
            key: keyPrefix + '-fill',
          }),
        ]) : null,
      ])
    }
    function contextRunTime(run) {
      const updated = Number(run && run.updatedAt)
      if (Number.isFinite(updated)) return updated
      const started = Number(run && run.startedAt)
      return Number.isFinite(started) ? started : -Infinity
    }
    function pickContextRun(runs) {
      if (!Array.isArray(runs)) return null
      const valid = runs.filter(run => run && contextUsageInfo(run.context))
      if (!valid.length) return null
      const running = valid.filter(run => run.status === 'running')
      if (running.length) {
        let newest = running[0]
        for (const run of running) {
          if (contextRunTime(run) > contextRunTime(newest)) newest = run
        }
        return newest
      }
      return valid[0]
    }
    function conversationTokenTotals(runs) {
      if (!Array.isArray(runs)) return null
      const amount = value => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0)
      let input = 0
      let cacheRead = 0
      let output = 0
      let total = 0
      for (const run of runs) {
        const tokens = run && run.tokens
        if (!tokens || typeof tokens !== 'object') continue
        const nextInput = amount(tokens.input)
        const nextCache = amount(tokens.cacheRead)
        const nextOutput = amount(tokens.output)
        input += nextInput
        cacheRead += nextCache
        output += nextOutput
        total += Number.isFinite(tokens.total) && tokens.total >= 0 ? tokens.total : nextInput + nextCache + nextOutput
      }
      return total > 0 ? { input, cacheRead, output, total } : null
    }
    function conversationTokenSummaryNode(totals, t) {
      if (!totals) return null
      const items = [
        ['input', t('tokens.input', { n: number(totals.input) })],
        ['cache', t('tokens.cache', { n: number(totals.cacheRead) })],
        ['output', t('tokens.output', { n: number(totals.output) })],
        ['total', t('tokens.total', { n: number(totals.total) })],
      ]
      const label = items.map(item => item[1]).join(' · ')
      return h('div', {
        className: 'agm-conversation-tokens',
        role: 'group',
        'aria-label': label,
        title: label,
        key: 'top-tokens',
      }, items.map(item => h('span', {
        className: 'agm-conversation-token',
        'data-kind': item[0],
        key: item[0],
      }, item[1])))
    }
    function conversationContextNode(runs, t) {
      const run = pickContextRun(runs)
      const view = run ? contextUsageInfo(run.context) : null
      const totals = conversationTokenTotals(runs)
      if (!view && !totals) return null
      const tokenNode = conversationTokenSummaryNode(totals, t)
      const text = [view ? contextUsageText(view, t) : '', tokenNode ? tokenNode.props['aria-label'] : '']
        .filter(Boolean).join(' · ')
      return h('div', {
        className: 'agm-conversation-context',
        role: 'group',
        'aria-label': text,
        title: text,
        'data-context-run': run ? (run.key || '') : undefined,
      }, [
        view ? contextUsageNode(run.context, t, 'top-context') : null,
        tokenNode,
      ])
    }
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
      return value === 'readonly' || value === 'auto' || value === 'allow' ? value : ''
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
    function emptyDefaultsRows() {
      return {
        antigravity: { model: '', effort: '', permission: 'readonly', ...subagentState(null) },
        codex: { model: '', effort: '', permission: 'readonly', ...subagentState(null) },
      }
    }
    function rowsFromOptionsSnapshot(data) {
      const fallbackPermission = normalizePermission(data && data.defaultPermission) || 'readonly'
      const next = {}
      for (const name of ['antigravity', 'codex']) {
        const saved = data && data.defaults && data.defaults[name] ? data.defaults[name] : null
        next[name] = pickSavedSelection(harnessOf(data, name), saved, fallbackPermission)
      }
      return next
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
    function formatEffortLabel(item) {
      const id = item && typeof item.id === 'string' ? item.id.trim() : ''
      const name = item && typeof item.name === 'string' ? item.name.trim() : ''
      if (!name) return id
      if (!id) return name
      const lowerName = name.toLowerCase()
      const lowerId = id.toLowerCase()
      if (lowerName === lowerId || lowerName.startsWith(lowerId + ' ') || lowerName.includes('(' + lowerId + ')')) return name
      return name + ' (' + id + ')'
    }
    const INLINE_CODE_RE = /(agents\.max_depth|max_concurrent_threads_per_session|agy acp [0-9.]+|run_external_agent|subagent_antigravity|subagent_codex)/g
    function renderNoteContent(text) {
      if (typeof text !== 'string' || !text) return text
      INLINE_CODE_RE.lastIndex = 0
      if (!INLINE_CODE_RE.test(text)) return text
      INLINE_CODE_RE.lastIndex = 0
      const parts = []
      let lastIndex = 0
      let match
      while ((match = INLINE_CODE_RE.exec(text)) !== null) {
        if (match.index > lastIndex) parts.push(text.slice(lastIndex, match.index))
        parts.push(h('code', { className: 'agm-inline-code', key: 'c-' + match.index }, match[0]))
        lastIndex = match.index + match[0].length
      }
      if (lastIndex < text.length) parts.push(text.slice(lastIndex))
      return parts
    }
    function hasWarningTone(text) {
      if (typeof text !== 'string' || !text) return false
      return text.includes('\u26A0') || /^\s*(?:Warning:|FAILED_PRECONDITION\b|ERROR:)/i.test(text)
    }
    function pathTail(rawPath) {
      const cleaned = String(rawPath || '').replace(/[<>'"`,;:]+$/g, '').replace(/[\\/]+$/, '')
      const parts = cleaned.split(/[\\/]/).filter(Boolean)
      return parts.length ? parts[parts.length - 1] : cleaned
    }
    function cleanPromptText(raw) {
      const source = typeof raw === 'string' ? raw.trim() : ''
      if (!source) return { display: '', raw: '', tag: '', hadBoilerplate: false, boilerplateOnly: false }
      let text = source
      let tag = ''
      let fallbackLabel = ''
      let hadBoilerplate = false
      const agentsMatch = text.match(/^#\s*AGENTS\.md instructions for\s+([^\s<]+)/i)
      if (agentsMatch) {
        hadBoilerplate = true
        tag = 'AGENTS.md'
        fallbackLabel = pathTail(agentsMatch[1])
      }
      const next = text
        .replace(/<!--\s*antigravity-monitor:subagent-policy:start\s*-->[\s\S]*?<!--\s*antigravity-monitor:subagent-policy:end\s*-->/gi, ' ')
        .replace(/\[Subagent policy[^\]]*\][\s\S]*?\[End of subagent policy\]/gi, ' ')
        .replace(/^#\s*AGENTS\.md instructions for\s+[^\s<]+\s*<INSTRUCTIONS\b[^>]*>[\s\S]*?<\/INSTRUCTIONS>/i, ' ')
        .replace(/<(INSTRUCTIONS|environment_context|user_instructions|permissions instructions|collaboration_mode|skills_instructions)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
        .replace(/^#\s*AGENTS\.md instructions for\s+[^\s<]+\s*<INSTRUCTIONS\b[\s\S]*$/i, ' ')
        .replace(/^#\s*AGENTS\.md instructions for\s+[^\s<]+(?:\s+|$)/i, ' ')
        .trim()
      if (next !== text) {
        hadBoilerplate = true
        text = next
      }
      if (/^<(INSTRUCTIONS|environment_context|user_instructions|permissions instructions|collaboration_mode|skills_instructions)\b/i.test(text)) {
        hadBoilerplate = true
        if (!tag) tag = /^<environment_context\b/i.test(text) ? 'env' : 'system'
        const cwdMatch = text.match(/<cwd>([^<]+)<\/cwd>/i)
        if (!fallbackLabel && cwdMatch) fallbackLabel = pathTail(cwdMatch[1])
        text = ''
      } else if (/^\[Subagent policy\b/i.test(text) || /^<!--\s*antigravity-monitor:subagent-policy:start\s*-->/i.test(text)) {
        hadBoilerplate = true
        if (!tag) tag = 'policy'
        text = ''
      }
      text = text.replace(/\s+/g, ' ').trim()
      if (text) return { display: text, raw: source, tag: '', hadBoilerplate, boilerplateOnly: false }
      return {
        display: fallbackLabel || source.replace(/\s+/g, ' ').slice(0, 72),
        raw: source,
        tag: tag || 'system',
        hadBoilerplate: true,
        boilerplateOnly: true,
      }
    }
    function ChevronIcon({ size = 12 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 12 12', fill: 'none', 'aria-hidden': 'true' }, [
        h('path', { d: 'M3 4.5L6 7.5L9 4.5', stroke: 'currentColor', strokeWidth: '1.4', strokeLinecap: 'round', strokeLinejoin: 'round' }),
      ])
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
    const ANSWER_ERROR_CODES = [
      'invalidBody', 'invalidSession', 'invalidRun', 'invalidRequest', 'invalidDecision',
      'invalidJson', 'bodyTooLarge', 'forbidden', 'notFound', 'alreadyAnswered',
      'expired', 'cancelled', 'unavailable', 'answerFailed', 'network',
    ]
    const INTERACTION_REASON_CODES = [
      'timeout', 'roundEnded', 'roundCancelled', 'cancelled', 'protocol', 'shutdown', 'warningTimeout', 'runDropped',
    ]
    const APPROVAL_ID_KEYS = {
      accept: 'interaction.choice.accept',
      acceptForSession: 'interaction.choice.acceptForSession',
      decline: 'interaction.choice.decline',
      cancel: 'interaction.choice.cancel',
      approved: 'interaction.choice.approved',
      approved_for_session: 'interaction.choice.approvedForSession',
      abort: 'interaction.choice.abort',
    }
    const APPROVAL_KIND_KEYS = {
      allow_once: 'interaction.choice.allowOnce',
      allow_always: 'interaction.choice.allowAlways',
      reject_once: 'interaction.choice.rejectOnce',
      reject_always: 'interaction.choice.rejectAlways',
    }
    function answerErrorText(t, failure) {
      if (!failure) return ''
      if (failure.code && ANSWER_ERROR_CODES.includes(failure.code)) {
        return t('answer.error.' + failure.code)
      }
      return t('answer.error.generic', { status: failure.status || '' })
    }
    function approvalOptionLabel(t, option) {
      if (!option || typeof option !== 'object') return ''
      if (option.id && Object.prototype.hasOwnProperty.call(APPROVAL_ID_KEYS, option.id)) {
        return t(APPROVAL_ID_KEYS[option.id])
      }
      if (option.kind && Object.prototype.hasOwnProperty.call(APPROVAL_KIND_KEYS, option.kind)) {
        return t(APPROVAL_KIND_KEYS[option.kind])
      }
      if (option.kind === 'cancel' && option.label === 'Cancel') {
        return t('interaction.choice.cancel')
      }
      return option.label || option.id || ''
    }
    function approvalOptionTone(option) {
      if (!option || typeof option !== 'object') return 'neutral'
      const kind = option.kind || ''
      const id = option.id || ''
      if (kind === 'allow' || kind === 'allowSession' || kind === 'allow_once' || kind === 'allow_always'
        || id === 'accept' || id === 'acceptForSession' || id === 'approved' || id === 'approved_for_session') {
        return 'allow'
      }
      if (kind === 'deny' || kind === 'reject_once' || kind === 'reject_always' || id === 'decline' || id === 'abort') {
        return 'deny'
      }
      if (kind === 'cancel' || id === 'cancel') return 'cancel'
      return 'neutral'
    }
    function interactionReasonText(t, reason) {
      const raw = typeof reason === 'string' ? reason.trim() : ''
      if (!raw) return ''
      if (INTERACTION_REASON_CODES.includes(raw)) return t('interaction.reason.' + raw)
      const firstLine = raw.split(/\r?\n/)[0].trim()
      return firstLine.length > 120 ? firstLine.slice(0, 119) + '…' : firstLine
    }
    function extractReadableDetails(details, summary) {
      if (!details || typeof details !== 'object' || Array.isArray(details)) return []
      const summaryText = typeof summary === 'string' ? summary : ''
      const preferredKeys = ['command', 'cmd', 'cwd', 'path', 'file', 'target', 'tool', 'toolName', 'kind', 'reason', 'description']
      const seen = new Set()
      const entries = []
      const pushKey = (key) => {
        if (entries.length >= 4 || seen.has(key) || !Object.prototype.hasOwnProperty.call(details, key)) return
        seen.add(key)
        const val = details[key]
        let text = ''
        if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
          text = String(val).trim()
        } else if (Array.isArray(val)) {
          const parts = val.filter(item => typeof item === 'string' || typeof item === 'number').map(item => String(item).trim()).filter(Boolean)
          if (parts.length) text = parts.join(' ')
        }
        if (!text || (summaryText && summaryText.includes(text))) return
        entries.push({ key, value: text.length > 240 ? text.slice(0, 239) + '…' : text })
      }
      for (const key of preferredKeys) pushKey(key)
      for (const key of Object.keys(details)) pushKey(key)
      return entries
    }
    function buildRedactedAnswers(questions, answers) {
      const out = {}
      for (const q of Array.isArray(questions) ? questions : []) {
        if (!q || !q.id) continue
        if (q.isSecret) {
          out[q.id] = ['[REDACTED]']
        } else if (answers && Array.isArray(answers[q.id])) {
          out[q.id] = answers[q.id].slice()
        }
      }
      return out
    }
    function ApprovalInteraction({ request, monitorSessionId, runId, t, onUserInteracted, onDelivered }) {
      const [submitting, setSubmitting] = React.useState(false)
      const [submittingChoice, setSubmittingChoice] = React.useState('')
      const [failure, setFailure] = React.useState(null)
      const submittingRef = React.useRef(false)
      const options = Array.isArray(request.options) ? request.options : []
      const detailRows = extractReadableDetails(request.details, request.summary)
      const choose = async (option) => {
        if (!option || !option.id || submittingRef.current) return
        submittingRef.current = true
        setSubmitting(true)
        setSubmittingChoice(option.id)
        setFailure(null)
        if (typeof onUserInteracted === 'function') onUserInteracted()
        try {
          const response = await fetch('/antigravity-monitor/answer', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              sessionId: monitorSessionId,
              runId: request.runId || runId,
              requestId: request.requestId,
              decision: { choice: option.id },
            }),
          })
          let data = null
          try { data = await response.json() } catch { data = null }
          if (!response.ok) {
            setFailure({ code: data && typeof data.error === 'string' ? data.error : '', status: response.status })
            return
          }
          const answeredView = data && data.request && typeof data.request === 'object'
            ? data.request
            : { ...request, status: 'answered', resolvedAt: Date.now(), reason: '', decision: { choice: option.id } }
          if (typeof onDelivered === 'function') onDelivered(request.requestId, answeredView)
        } catch {
          setFailure({ code: 'network', status: 0 })
        } finally {
          submittingRef.current = false
          setSubmitting(false)
          setSubmittingChoice('')
        }
      }
      return h('div', { className: 'agm-interaction', 'data-type': 'approval', 'data-status': 'pending' }, [
        h('div', { className: 'agm-interaction-head', key: 'head' }, [
          h('span', { className: 'agm-interaction-kind', key: 'kind' }, t('interaction.type.approval')),
          h('span', { className: 'agm-interaction-title', key: 'title' }, request.title || ''),
        ]),
        request.summary ? h('div', { className: 'agm-interaction-summary', key: 'summary' }, request.summary) : null,
        detailRows.length ? h('div', { className: 'agm-interaction-details', key: 'details' }, detailRows.map(row => (
          h('div', { className: 'agm-interaction-detail', key: row.key }, [
            h('span', { className: 'agm-interaction-detail-key', key: 'k' }, row.key + ':'),
            h('span', { className: 'agm-interaction-detail-val', key: 'v' }, row.value),
          ])
        ))) : null,
        h('div', {
          className: 'agm-interaction-options',
          role: 'group',
          'aria-label': request.title || t('interaction.type.approval'),
          key: 'options',
        }, options.map((option) => {
          const isThis = submitting && submittingChoice === option.id
          const label = approvalOptionLabel(t, option)
          return h('button', {
            key: option.id,
            type: 'button',
            className: 'agm-choice-btn',
            'data-tone': approvalOptionTone(option),
            'data-option-id': option.id,
            title: option.label || label,
            disabled: submitting,
            onClick: () => choose(option),
          }, isThis ? t('interaction.submitting') : label)
        })),
        failure ? h('div', { className: 'agm-error', role: 'alert', key: 'error' }, answerErrorText(t, failure)) : null,
      ])
    }
    function QuestionInteraction({ request, monitorSessionId, runId, t, onUserInteracted, onDelivered }) {
      const [drafts, setDrafts] = React.useState({})
      const [validationErrors, setValidationErrors] = React.useState({})
      const [submitting, setSubmitting] = React.useState(false)
      const [failure, setFailure] = React.useState(null)
      const submittingRef = React.useRef(false)
      const questions = Array.isArray(request.questions) ? request.questions : []
      const detailRows = extractReadableDetails(request.details, request.summary)
      const selectOption = (qid, label) => {
        if (submitting) return
        setDrafts(prev => ({ ...prev, [qid]: { selected: label, custom: '' } }))
        setValidationErrors(prev => {
          if (!prev[qid]) return prev
          const next = { ...prev }
          delete next[qid]
          return next
        })
        setFailure(null)
      }
      const changeCustom = (qid, value, hasOptions) => {
        if (submitting) return
        const nextValue = String(value === undefined || value === null ? '' : value)
        setDrafts(prev => {
          const current = prev[qid] || { selected: '', custom: '' }
          const selected = hasOptions && nextValue.length > 0 ? '' : current.selected
          return { ...prev, [qid]: { selected, custom: nextValue } }
        })
        if (nextValue.trim()) {
          setValidationErrors(prev => {
            if (!prev[qid]) return prev
            const next = { ...prev }
            delete next[qid]
            return next
          })
        }
        setFailure(null)
      }
      const submitAnswers = async (event) => {
        if (event && typeof event.preventDefault === 'function') event.preventDefault()
        if (submittingRef.current) return
        const errors = {}
        const answers = {}
        for (const q of questions) {
          const draft = drafts[q.id] || { selected: '', custom: '' }
          const hasOptions = Array.isArray(q.options) && q.options.length > 0
          let answer = ''
          if (hasOptions) {
            answer = q.isOther
              ? (String(draft.custom || '').trim() || String(draft.selected || '').trim())
              : String(draft.selected || '').trim()
          } else {
            answer = String(draft.custom || '').trim()
          }
          if (!answer) {
            errors[q.id] = t('interaction.validation.required')
          } else {
            answers[q.id] = [answer]
          }
        }
        if (Object.keys(errors).length > 0) {
          setValidationErrors(errors)
          return
        }
        setValidationErrors({})
        submittingRef.current = true
        setSubmitting(true)
        setFailure(null)
        if (typeof onUserInteracted === 'function') onUserInteracted()
        try {
          const response = await fetch('/antigravity-monitor/answer', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              sessionId: monitorSessionId,
              runId: request.runId || runId,
              requestId: request.requestId,
              decision: { answers },
            }),
          })
          let data = null
          try { data = await response.json() } catch { data = null }
          if (!response.ok) {
            setFailure({ code: data && typeof data.error === 'string' ? data.error : '', status: response.status })
            return
          }
          const safeDecision = { answers: buildRedactedAnswers(questions, answers) }
          setDrafts({})
          setValidationErrors({})
          setFailure(null)
          const answeredView = data && data.request && typeof data.request === 'object'
            ? data.request
            : { ...request, status: 'answered', resolvedAt: Date.now(), reason: '', decision: safeDecision }
          if (typeof onDelivered === 'function') onDelivered(request.requestId, answeredView)
        } catch {
          setFailure({ code: 'network', status: 0 })
        } finally {
          submittingRef.current = false
          setSubmitting(false)
        }
      }
      return h('div', { className: 'agm-interaction', 'data-type': 'question', 'data-status': 'pending' }, [
        h('div', { className: 'agm-interaction-head', key: 'head' }, [
          h('span', { className: 'agm-interaction-kind', key: 'kind' }, t('interaction.type.question')),
          h('span', { className: 'agm-interaction-title', key: 'title' }, request.title || ''),
        ]),
        request.summary ? h('div', { className: 'agm-interaction-summary', key: 'summary' }, request.summary) : null,
        detailRows.length ? h('div', { className: 'agm-interaction-details', key: 'details' }, detailRows.map(row => (
          h('div', { className: 'agm-interaction-detail', key: row.key }, [
            h('span', { className: 'agm-interaction-detail-key', key: 'k' }, row.key + ':'),
            h('span', { className: 'agm-interaction-detail-val', key: 'v' }, row.value),
          ])
        ))) : null,
        h('form', { className: 'agm-q-form', onSubmit: submitAnswers, key: 'form' }, [
          ...questions.map((q) => {
            const draft = drafts[q.id] || { selected: '', custom: '' }
            const qOptions = Array.isArray(q.options) ? q.options : []
            const hasOptions = qOptions.length > 0
            const qError = validationErrors[q.id] || ''
            return h('div', { className: 'agm-q-item', key: q.id, 'data-question-id': q.id }, [
              q.header ? h('div', { className: 'agm-q-header', key: 'header' }, q.header) : null,
              h('div', { className: 'agm-q-prompt', key: 'prompt' }, q.question || ''),
              q.isSecret ? h('div', { className: 'agm-q-secret-hint', key: 'secret' }, t('interaction.secretHint')) : null,
              hasOptions ? h('div', {
                className: 'agm-q-options',
                role: 'group',
                'aria-label': q.question || q.header || q.id,
                key: 'options',
              }, qOptions.map((opt, idx) => (
                h('button', {
                  key: opt.label + '-' + idx,
                  type: 'button',
                  className: 'agm-q-option',
                  'aria-pressed': draft.selected === opt.label,
                  disabled: submitting,
                  onClick: () => selectOption(q.id, opt.label),
                }, [
                  h('span', { className: 'agm-q-option-label', key: 'label' }, opt.label),
                  opt.description ? h('span', { className: 'agm-q-option-desc', key: 'desc' }, opt.description) : null,
                ])
              ))) : null,
              hasOptions && q.isOther ? h('label', { className: 'agm-q-other', key: 'other' }, [
                h('span', { className: 'agm-field-label', key: 'label' }, t('interaction.otherLabel')),
                h('input', {
                  key: 'input',
                  type: q.isSecret ? 'password' : 'text',
                  className: 'agm-input',
                  autoComplete: q.isSecret ? 'off' : undefined,
                  value: draft.custom,
                  placeholder: t('interaction.otherPlaceholder'),
                  disabled: submitting,
                  onChange: (event) => changeCustom(q.id, event && event.target ? event.target.value : '', true),
                }),
              ]) : null,
              !hasOptions ? (q.isSecret
                ? h('input', {
                  key: 'secret-input',
                  type: 'password',
                  className: 'agm-input',
                  autoComplete: 'off',
                  value: draft.custom,
                  placeholder: t('interaction.answerPlaceholder'),
                  disabled: submitting,
                  onChange: (event) => changeCustom(q.id, event && event.target ? event.target.value : '', false),
                })
                : h('textarea', {
                  key: 'textarea',
                  className: 'agm-textarea',
                  rows: 2,
                  value: draft.custom,
                  placeholder: t('interaction.answerPlaceholder'),
                  disabled: submitting,
                  onChange: (event) => changeCustom(q.id, event && event.target ? event.target.value : '', false),
                })
              ) : null,
              qError ? h('div', { className: 'agm-error', role: 'alert', key: 'q-error' }, qError) : null,
            ])
          }),
          h('button', {
            key: 'submit',
            type: 'submit',
            className: 'agm-q-submit',
            disabled: submitting,
          }, submitting ? t('interaction.submitting') : t('interaction.submitAnswers')),
          failure ? h('div', { className: 'agm-error', role: 'alert', key: 'error' }, answerErrorText(t, failure)) : null,
        ]),
      ])
    }
    function PendingInteraction(props) {
      if (!props.request) return null
      if (props.request.type === 'question') return h(QuestionInteraction, props)
      return h(ApprovalInteraction, props)
    }
    function InteractionRecord({ request, deliveredLocally, t }) {
      const status = request.status || 'cancelled'
      const reasonText = status !== 'answered' ? interactionReasonText(t, request.reason) : ''
      const options = Array.isArray(request.options) ? request.options : []
      const questions = Array.isArray(request.questions) ? request.questions : []
      let approvalChoiceText = ''
      if (status === 'answered' && request.type === 'approval' && request.decision && typeof request.decision.choice === 'string') {
        const matched = options.find(opt => opt && opt.id === request.decision.choice)
        approvalChoiceText = matched ? approvalOptionLabel(t, matched) : request.decision.choice
      }
      const qaRows = []
      if (status === 'answered' && request.type === 'question' && request.decision && request.decision.answers && typeof request.decision.answers === 'object') {
        for (const q of questions) {
          if (!q || !q.id) continue
          const rawVals = request.decision.answers[q.id]
          const vals = Array.isArray(rawVals) ? rawVals : []
          const isRedacted = Boolean(q.isSecret) || vals.some(val => val === '[REDACTED]')
          const displayAnswer = isRedacted ? t('interaction.secretHidden') : vals.join(', ')
          const promptLabel = q.header && q.question ? (q.header + ' · ' + q.question) : (q.header || q.question || q.id)
          qaRows.push({ id: q.id, prompt: promptLabel, answer: displayAnswer })
        }
      }
      return h('div', { className: 'agm-history-item', 'data-status': status, 'data-type': request.type || 'approval' }, [
        h('div', { className: 'agm-history-head', key: 'head' }, [
          h('span', { className: 'agm-history-title', key: 'title' }, request.title || t('interaction.type.' + (request.type === 'question' ? 'question' : 'approval'))),
          h('span', { className: 'agm-interaction-status', 'data-status': status, key: 'status' }, t('interaction.status.' + status)),
        ]),
        deliveredLocally ? h('div', { className: 'agm-delivered', role: 'status', key: 'delivered' }, t('interaction.delivered')) : null,
        approvalChoiceText ? h('div', { className: 'agm-history-answer', key: 'choice' }, t('interaction.history.choiceLabel') + approvalChoiceText) : null,
        qaRows.length ? h('div', { className: 'agm-history-qa', key: 'qa' }, qaRows.map(row => (
          h('div', { className: 'agm-history-qa-row', key: row.id }, [
            h('span', { className: 'agm-history-q', key: 'q' }, row.prompt),
            h('span', { className: 'agm-history-a', key: 'a' }, row.answer),
          ])
        ))) : null,
        reasonText ? h('div', { className: 'agm-history-reason', key: 'reason' }, reasonText) : null,
      ])
    }
    function InteractionPanel({ requests, deliveredMap, monitorSessionId, runId, t, onUserInteracted, onDelivered }) {
      const list = Array.isArray(requests) ? requests : []
      const pending = []
      const history = []
      for (const req of list) {
        if (!req || !req.requestId) continue
        const localDelivered = deliveredMap && deliveredMap[req.requestId]
        if (req.status === 'pending' && !localDelivered) {
          pending.push(req)
        } else if (req.status === 'pending' && localDelivered) {
          history.push({ request: localDelivered, deliveredLocally: true })
        } else {
          history.push({ request: req, deliveredLocally: Boolean(localDelivered) })
        }
      }
      if (!pending.length && !history.length) return null
      return h('div', { className: 'agm-interactions' }, [
        ...pending.map(req => h(PendingInteraction, {
          key: req.requestId,
          request: req,
          monitorSessionId,
          runId,
          t,
          onUserInteracted,
          onDelivered,
        })),
        history.length ? h('div', { className: 'agm-history-list', key: 'history' }, [
          h('div', { className: 'agm-history-heading', key: 'heading' }, t('interaction.history.heading')),
          ...history.map(item => h(InteractionRecord, {
            key: item.request.requestId,
            request: item.request,
            deliveredLocally: item.deliveredLocally,
            t,
          })),
        ]) : null,
      ])
    }
    function ToolLine({ tool, t }) {
      return h('div', { className: 'agm-tool' }, [
        h('span', { className: 'agm-tool-name' }, tool.name),
        tool.args ? h('span', { className: 'agm-tool-args' }, tool.args) : null,
        h('span', { className: 'agm-tool-status', 'data-status': tool.status }, toolStatusLabel(t, tool.status)),
      ])
    }
    function StepItem({ step, t, isLatest }) {
      const [expanded, setExpanded] = React.useState(false)
      const meta = [clock(step.at), duration(step.durationMs)].filter(Boolean).join(' · ')
      const tokens = step.tokens && step.tokens.input + step.tokens.cacheRead + step.tokens.output > 0
        ? t('step.tokenLine', {
          input: number(step.tokens.input), cache: number(step.tokens.cacheRead), output: number(step.tokens.output),
        })
        : ''
      const isUserOrSystem = step.kind === 'user' || step.kind === 'system'
      const cleaned = step.text && isUserOrSystem ? cleanPromptText(step.text) : null
      const displayText = cleaned && !expanded ? cleaned.display : (step.text || '')
      const textBoilerplate = Boolean(cleaned && cleaned.boilerplateOnly && !expanded)
      const textExpandable = Boolean(step.text && (step.text.length > 130 || (cleaned && cleaned.hadBoilerplate)))
      const thinkExpandable = Boolean(step.think && step.think.length > 110)
      const toggleExpand = () => setExpanded(prev => !prev)
      return h('li', { className: 'agm-step', 'data-status': step.status, 'data-latest': isLatest ? 'true' : undefined }, [
        h('div', { className: 'agm-step-head' }, [
          h('span', { className: 'agm-step-kind' }, stepKindLabel(t, step)),
          cleaned && cleaned.tag && !expanded ? h('span', { className: 'agm-prompt-tag' }, cleaned.tag) : null,
          h('span', { className: 'agm-step-meta' }, meta),
        ]),
        step.think ? h('div', { className: 'agm-step-text-wrap' }, [
          h('div', { className: 'agm-think', 'data-clamped': thinkExpandable && !expanded ? 'true' : undefined }, step.think),
          thinkExpandable && !textExpandable ? h('button', {
            type: 'button',
            className: 'agm-expand-btn',
            'aria-expanded': expanded,
            onClick: toggleExpand,
          }, h(ChevronIcon, { size: 11 })) : null,
        ]) : null,
        (step.tools || []).map((tool, index) => h(ToolLine, { key: index, tool, t })),
        step.text ? h('div', { className: 'agm-step-text-wrap' }, [
          h('div', {
            className: 'agm-text',
            'data-clamped': textExpandable && !expanded ? 'true' : undefined,
            'data-boilerplate': textBoilerplate ? 'true' : undefined,
            title: textExpandable && !expanded ? step.text : undefined,
          }, displayText),
          textExpandable ? h('button', {
            type: 'button',
            className: 'agm-expand-btn',
            'aria-expanded': expanded,
            onClick: toggleExpand,
          }, h(ChevronIcon, { size: 11 })) : null,
        ]) : null,
        step.error ? h('div', { className: 'agm-step-error' }, step.error) : null,
        tokens ? h('div', { className: 'agm-usage' }, tokens) : null,
      ])
    }
    function lastStepText(t, run) {
      const last = run.lastStep
      if (!last) return ''
      const parts = [stepKindLabel(t, last)]
      if (last.tools && last.tools.length) parts.push(last.tools.join(', '))
      if (last.text) {
        const cleaned = last.kind === 'user' || last.kind === 'system' ? cleanPromptText(last.text) : null
        parts.push(cleaned ? (cleaned.tag ? '[' + cleaned.tag + '] ' + cleaned.display : cleaned.display) : last.text)
      }
      return parts.join(' · ')
    }
    function normalizeRunControl(run) {
      const raw = run && run.control && typeof run.control === 'object' ? run.control : null
      const turnCount = raw && Number.isInteger(raw.turnCount) && raw.turnCount >= 1 ? raw.turnCount : 1
      const cont = raw && raw.continuation && typeof raw.continuation === 'object' ? raw.continuation : null
      const source = cont && (cont.source === 'continue' || cont.source === 'steer-queue') ? cont.source : 'start'
      const queuedCount = raw && Number.isInteger(raw.queuedCount) && raw.queuedCount > 0 ? raw.queuedCount : 0
      const pendingApprovalCount = raw && Number.isInteger(raw.pendingApprovalCount) && raw.pendingApprovalCount > 0 ? raw.pendingApprovalCount : 0
      const pendingQuestionCount = raw && Number.isInteger(raw.pendingQuestionCount) && raw.pendingQuestionCount > 0 ? raw.pendingQuestionCount : 0
      const recovered = Boolean(raw && raw.recovered === true)
      const nativeShortId = raw && typeof raw.nativeShortId === 'string' ? raw.nativeShortId.trim() : ''
      return {
        hasControl: Boolean(raw),
        turnCount,
        source,
        queuedCount,
        pendingApprovalCount,
        pendingQuestionCount,
        recovered,
        nativeShortId,
      }
    }
    function normalizeOutputSummary(run) {
      const raw = run && run.outputSummary && typeof run.outputSummary === 'object' ? run.outputSummary : null
      return {
        hasSummary: Boolean(raw),
        available: Boolean(raw && raw.available === true),
        total: raw && Number.isInteger(raw.total) && raw.total > 0 ? raw.total : 0,
        dropped: raw && Number.isInteger(raw.dropped) && raw.dropped > 0 ? raw.dropped : 0,
        running: raw && Number.isInteger(raw.running) && raw.running > 0 ? raw.running : 0,
        failed: raw && Number.isInteger(raw.failed) && raw.failed > 0 ? raw.failed : 0,
        truncated: Boolean(raw && raw.truncated === true),
        revision: raw && Number.isInteger(raw.revision) && raw.revision >= 0 ? raw.revision : 0,
      }
    }
    function diffLineKind(line) {
      if (line.startsWith('+++') || line.startsWith('---')) return 'meta'
      if (line.startsWith('@@')) return 'hunk'
      if (line.startsWith('+')) return 'add'
      if (line.startsWith('-')) return 'del'
      return 'ctx'
    }
    function artifactPreviewText(item) {
      const source = item && typeof item.text === 'string' && item.text ? item.text : ''
      if (!source) return ''
      const lines = source.split('\n')
      const kept = (item.kind === 'command' || item.kind === 'test') ? lines.slice(-3) : lines.slice(0, 3)
      return kept.join('\n').trim()
    }
    function ArtifactItem({ item, expanded, onToggle, t }) {
      const kind = ['command', 'test', 'diff', 'read', 'tool'].includes(item.kind) ? item.kind : 'tool'
      const status = ['running', 'passed', 'failed', 'done'].includes(item.status) ? item.status : 'done'
      const label = item.command || item.path || item.title || t('details.kind.' + kind)
      const hasDiff = typeof item.diff === 'string' && item.diff.length > 0
      const hasText = typeof item.text === 'string' && item.text.length > 0
      const hasContent = hasDiff || hasText
      const preview = !expanded && !hasDiff ? artifactPreviewText(item) : ''
      const exitLabel = Number.isInteger(item.exitCode) ? t('details.exitCode', { code: item.exitCode }) : ''
      const durLabel = item.durationMs !== null && item.durationMs !== undefined ? duration(item.durationMs) : ''
      const unverifiedTest = kind === 'test' && status === 'done' && item.exitCode === null
      const diffLines = expanded && hasDiff ? item.diff.split('\n') : []
      return h('div', {
        className: 'agm-artifact',
        'data-kind': kind,
        'data-status': status,
        'data-artifact-id': item.id,
      }, [
        h('button', {
          type: 'button',
          className: 'agm-artifact-head',
          'aria-expanded': expanded,
          onClick: () => onToggle(item.id),
          key: 'head',
        }, [
          h('span', { className: 'agm-artifact-kind', 'data-kind': kind, key: 'kind' }, t('details.kind.' + kind)),
          h('span', {
            className: 'agm-artifact-title',
            'data-clamped': !expanded ? 'true' : undefined,
            key: 'title',
          }, label),
          h('span', { className: 'agm-artifact-badges', key: 'badges' }, [
            item.diffStats ? h('span', { className: 'agm-diff-stat', key: 'dstat' }, [
              h('span', { className: 'agm-diff-add-num', key: 'a' }, '+' + (item.diffStats.added || 0)),
              h('span', { className: 'agm-diff-del-num', key: 'r' }, '-' + (item.diffStats.removed || 0)),
            ]) : null,
            exitLabel ? h('span', { className: 'agm-artifact-meta', key: 'exit' }, exitLabel) : null,
            durLabel ? h('span', { className: 'agm-artifact-meta', key: 'dur' }, durLabel) : null,
            item.truncated ? h('span', { className: 'agm-artifact-meta', key: 'trunc' }, t('details.truncatedBadge')) : null,
            h('span', { className: 'agm-artifact-status', 'data-status': status, key: 'status' }, t('details.status.' + status)),
          ]),
        ]),
        unverifiedTest ? h('div', { className: 'agm-note', 'data-kind': 'muted', key: 'unverified' }, t('details.testUnverified')) : null,
        preview ? h('pre', { className: 'agm-artifact-preview', key: 'preview' }, preview) : null,
        expanded && hasDiff ? h('div', { className: 'agm-diff-view', key: 'diff' }, diffLines.map((line, index) => (
          h('div', { className: 'agm-diff-line', 'data-kind': diffLineKind(line), key: index }, line || ' ')
        ))) : null,
        expanded && item.diffStats && item.diffStats.partial ? h('div', { className: 'agm-note', 'data-kind': 'muted', key: 'partial' }, t('details.partialDiff')) : null,
        expanded && hasText && !hasDiff ? h('pre', { className: 'agm-output-pre', key: 'output' }, item.text) : null,
        expanded && item.truncated && item.omittedChars > 0
          ? h('div', { className: 'agm-note', 'data-kind': 'muted', key: 'trunc-note' }, t('details.truncated', { chars: number(item.omittedChars) }))
          : null,
        expanded && !hasContent ? h('div', { className: 'agm-note', 'data-kind': 'muted', key: 'empty' }, status === 'running' ? t('details.waiting') : t('details.empty')) : null,
      ])
    }
    function conversationTurns(run, count) {
      const first = { turn: 1, title: run.title, taskText: run.taskText, taskTextTruncated: run.taskTextTruncated }
      if (count <= 1) return [first]
      const followUps = Array.isArray(run.followUps) ? run.followUps : []
      const original = cleanPromptText(first.taskText || first.title)
      const missingFirst = !original.display || original.boilerplateOnly
      // Only the last assistant message between user prompts is the reply.
      // Tool calls, progress updates and injected instructions stay in the step log.
      const logged = []
      for (const step of run.steps || []) {
        if (typeof step?.text !== 'string' || !step.text.trim()) continue
        if (step.kind === 'user') {
          const info = cleanPromptText(step.text)
          if (!info.boilerplateOnly) logged.push({ title: info.display })
        } else if (step.kind === 'assistant' && !step.tools?.length && logged.length) {
          logged.at(-1).reply = step.text.trim()
        }
      }
      const turns = new Map()
      if (!missingFirst) turns.set(1, first)
      for (const item of followUps) turns.set(item.turn, item)
      // A partial log can start mid-run or lag behind a just-started follow-up.
      const matches = (text, preview) => text === preview ||
        (preview.endsWith('…') && text.startsWith(preview.slice(0, -1))) ||
        (text.endsWith('…') && preview.startsWith(text.slice(0, -1)))
      if (logged.length > count && turns.size === count) {
        // With all original prompts available, fold mid-turn injections into their turn.
        let turn = 0
        for (const entry of logged) {
          const next = turns.get(turn + 1)
          if (next && matches(cleanPromptText(next.taskText || next.title).display, entry.title)) turn++
          if (turn) turns.set(turn, { ...turns.get(turn), logged: true, reply: entry.reply || turns.get(turn).reply })
        }
      } else if (logged.length && logged.length <= count) {
        const matchesFirst = !missingFirst && matches(original.display, logged[0].title)
        const lastPrompt = logged.length < count && followUps.findLast(item =>
          matches(cleanPromptText(item.taskText).display, logged.at(-1).title))
        const beforeFollowUps = followUps.length && logged.length === followUps[0].turn - 1
        const end = lastPrompt?.turn || (matchesFirst || beforeFollowUps ? logged.length : count)
        const offset = Math.max(0, end - logged.length)
        logged.forEach(({ title, reply }, index) => {
          const turn = offset + index + 1
          const known = turns.get(turn)
          const prompt = turn === 1 && !matchesFirst && !followUps.length ? null : known
          turns.set(turn, { ...(prompt || { turn, title }), logged: true, reply })
        })
      }
      if (!turns.has(count)) turns.set(count, { turn: count })
      return [...turns.values()].sort((a, b) => a.turn - b.turn)
    }

    function taskToggleLabel(t, text, expanded, truncated) {
      if (expanded) return t('sidebar.collapseTask')
      if (!text) return t('sidebar.expandTask')
      if (truncated) return t('conversations.expandPartialTask')
      const lines = 1 + (text.match(/\r\n?|\n/g)?.length || 0)
      return lines === 1 ? t('conversations.expandOneLine') : t('conversations.expandFullTask', { lines })
    }

    // Tokens are either React text or a fixed set of elements. Keep code, HTML-like
    // text and rejected link destinations opaque, including any markup inside them.
    function markdownInline(text, mode = 'body') {
      const tokens = /`([^`\n]+)`|<[^<>\n]*>|\[([^\]\n]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)|\*\*|~~|\*|`/g
      const tags = { '**': 'strong', '*': 'em', '~~': 'del' }
      const stack = [{ children: [] }]
      let offset = 0
      for (const match of text.matchAll(tokens)) {
        const [token, code, label, href] = match
        const frame = stack[stack.length - 1]
        const key = match.index
        if (key > offset) frame.children.push(text.slice(offset, key))
        offset = key + token.length
        if (code !== undefined) {
          frame.children.push(h('code', { key }, code))
        } else if (href !== undefined) {
          if (mode === 'preview') {
            frame.children.push(h('span', { key }, markdownInline(label, 'preview')))
          } else if (mode === 'body' && /^(?:https?:\/\/|mailto:)[^\s<>"\\\u0000-\u001f]+$/i.test(href)) {
            frame.children.push(h('a', { key, href, target: '_blank', rel: 'noopener noreferrer' }, markdownInline(label, 'label')))
          } else {
            frame.children.push(token)
          }
        } else if (token === frame.marker && frame.children.length) {
          stack.pop()
          stack[stack.length - 1].children.push(h(tags[token], { key: frame.key }, frame.children))
        } else if (tags[token] && stack.length < 8 && !/\s/.test(text[offset] || ' ')) {
          stack.push({ marker: token, key, children: [] })
        } else if (mode !== 'preview' || !['`', '**', '~~'].includes(token)) {
          frame.children.push(token)
        }
      }
      if (offset < text.length) stack[stack.length - 1].children.push(text.slice(offset))
      while (stack.length > 1) {
        const frame = stack.pop()
        if (mode !== 'preview') stack[stack.length - 1].children.push(frame.marker)
        stack[stack.length - 1].children.push(...frame.children)
      }
      return stack[0].children
    }

    // GFM pipe tables: pipes inside `code` spans or escaped as \| never split a cell.
    function markdownTableCells(line) {
      const text = line.trim()
      const cells = []
      let cell = ''
      let tick = 0
      for (let i = 0; i < text.length;) {
        const ch = text[i]
        if (ch === '\\' && text[i + 1] === '|') { cell += '|'; i += 2; continue }
        if (ch === '`') {
          let run = 1
          while (text[i + run] === '`') run++
          tick = !tick ? run : (tick === run ? 0 : tick)
          cell += text.slice(i, i + run)
          i += run
          continue
        }
        if (ch === '|' && !tick) { cells.push(cell); cell = ''; i++; continue }
        cell += ch
        i++
      }
      cells.push(cell)
      if (text.startsWith('|')) cells.shift()
      if (cells.length > 1 && !cells[cells.length - 1].trim()) cells.pop()
      return cells.map(cell => cell.trim())
    }

    function markdownTableAlign(line) {
      if (!line.includes('|')) return null
      const cells = markdownTableCells(line)
      const align = []
      for (const cell of cells) {
        const text = cell.trim()
        if (!/^:?-+:?$/.test(text)) return null
        const left = text.startsWith(':')
        const right = text.endsWith(':')
        align.push(left ? (right ? 'center' : 'left') : (right ? 'right' : undefined))
      }
      return align.length ? align : null
    }

    // Only inline elements fit the clamped preview. Keep links inert inside the panel toggle.
    function markdownPreview(text) {
      const rows = []
      const lines = text.split(/\r\n?|\n/)
      const push = (content, tag) => {
        if (rows.length) rows.push('\n')
        rows.push(h(tag, { key: rows.length }, markdownInline(content, 'preview')))
      }
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        if (!line.trim() || /^ {0,3}(?:`{3,}|~{3,}|(?:-{3,}|\*{3,}|_{3,})\s*$)/.test(line)) continue
        const align = markdownTableAlign(lines[i + 1] || '')
        if (align && !/^ {0,3}#{1,6}\s+/.test(line) && !/^ {0,3}(?:[-*+]|\d{1,9}\.)\s+/.test(line) && !/^ {0,3}>/.test(line)) {
          const cells = source => markdownTableCells(source).slice(0, align.length).join(' · ')
          push(cells(line), 'strong')
          let j = i + 2
          let shown = 0
          while (j < lines.length && lines[j].trim() && lines[j].includes('|')) {
            if (shown < 5) push(cells(lines[j]), 'span')
            shown++
            j++
          }
          if (shown > 5) push('…', 'span')
          i = j - 1
          continue
        }
        const heading = /^ {0,3}#{1,6}\s+/.test(line)
        const content = line.replace(/^ {0,3}> ?/, '').replace(/^ {0,3}[-*]\s+/, '• ')
          .replace(/(^|\s)#{1,6}\s+/g, '$1')
        push(content, heading ? 'strong' : 'span')
      }
      return rows
    }

    function renderMarkdown(text) {
      const lines = text.replace(/\r\n?/g, '\n').split('\n')
      const blocks = []
      const listItem = /^ {0,3}([-*]|\d{1,9}\.)[ \t]+(.*)$/
      const rule = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})[ \t]*$/
      const quote = /^ {0,3}> ?/
      let paragraph = []
      function flush() {
        if (!paragraph.length) return
        blocks.push(h('p', { key: blocks.length }, markdownInline(paragraph.join('\n'))))
        paragraph = []
      }
      for (let i = 0; i < lines.length;) {
        const line = lines[i++]
        const fence = line.match(/^ {0,3}(`{3,}|~{3,})\s*([\w.+#-]*)/)
        const heading = line.match(/^ {0,3}(#{1,6})[ \t]+(.+)$/)
        const item = line.match(listItem)
        if (line.trim() && !fence && !heading && !item && !rule.test(line) && !quote.test(line)) {
          const align = markdownTableAlign(lines[i] || '')
          if (align) {
            flush()
            const key = blocks.length
            const width = align.length
            const cell = (tag, value, c) => h(tag, {
              key: c,
              'data-align': align[c],
              style: align[c] ? { textAlign: align[c] } : undefined,
            }, markdownInline(value))
            const fill = cells => cells.slice(0, width).concat(Array(Math.max(0, width - cells.length)).fill(''))
            const header = fill(markdownTableCells(line)).map((value, c) => cell('th', value, c))
            i++
            const rows = []
            while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
              const cells = fill(markdownTableCells(lines[i++]))
              rows.push(h('tr', { key: rows.length }, cells.map((value, c) => cell('td', value, c))))
            }
            blocks.push(h('div', { className: 'agm-md-table-wrap', key },
              h('table', { className: 'agm-md-table' },
                h('thead', null, h('tr', null, header)),
                h('tbody', null, rows))))
            continue
          }
          paragraph.push(line)
          continue
        }
        flush()
        const key = blocks.length
        if (!line.trim()) {
          // Preserve paragraph separators in copied plain text.
          blocks.push(i < lines.length && lines[i].trim() ? '\n\n' : '\n')
        } else if (fence) {
          const start = i
          const close = new RegExp('^ {0,3}' + fence[1][0] + '{' + fence[1].length + ',}\\s*$')
          while (i < lines.length && !close.test(lines[i])) i++
          const code = lines.slice(start, i).join('\n')
          if (i < lines.length) i++
          blocks.push(h('pre', { className: 'agm-md-pre', 'data-language': fence[2] || undefined, key },
            h('code', null, code)))
        } else if (heading) {
          blocks.push(h('h' + heading[1].length, { key }, markdownInline(heading[2])))
        } else if (rule.test(line)) {
          blocks.push(h('hr', { key }))
        } else if (item) {
          const ordered = item[1].endsWith('.')
          const items = [h('li', { key: 0 }, markdownInline(item[2]))]
          while (i < lines.length) {
            const next = lines[i].match(listItem)
            if (!next || next[1].endsWith('.') !== ordered) break
            items.push(h('li', { key: items.length }, markdownInline(next[2])))
            i++
          }
          blocks.push(h(ordered ? 'ol' : 'ul', { key, start: ordered ? parseInt(item[1], 10) : undefined }, items))
        } else {
          const body = [line.replace(quote, '')]
          while (i < lines.length && quote.test(lines[i])) body.push(lines[i++].replace(quote, ''))
          blocks.push(h('blockquote', { key }, markdownInline(body.join('\n'))))
        }
      }
      flush()
      return h('div', { className: 'agm-md' }, blocks)
    }

    function RunCard({ run, t, monitorSessionId, surface, snapshotTime }) {
      const sidebar = surface === 'sidebar'
      const tokens = run.tokens || { input: 0, cacheRead: 0, output: 0, total: 0 }
      const steps = run.steps || []
      const status = run.status || 'done'
      const requests = Array.isArray(run.requests) ? run.requests : []
      const [open, setOpen] = React.useState(
        status === 'running' || requests.some(req => req && req.status === 'pending'),
      )
      const touched = React.useRef(false)
      const previousStatus = React.useRef(status)
      const [stopping, setStopping] = React.useState(false)
      const [stopRequested, setStopRequested] = React.useState(false)
      const [stopFailure, setStopFailure] = React.useState(null)
      const [expandedTasks, setExpandedTasks] = React.useState({})
      const [deliveredMap, setDeliveredMap] = React.useState({})
      const seenPendingRef = React.useRef({})
      const [detailsOpen, setDetailsOpen] = React.useState(false)
      const [detailsData, setDetailsData] = React.useState(null)
      const [detailsLoading, setDetailsLoading] = React.useState(false)
      const [detailsError, setDetailsError] = React.useState('')
      const [expandedItems, setExpandedItems] = React.useState({})
      const [detailsRetrySeq, setDetailsRetrySeq] = React.useState(0)
      const detailsCycleRef = React.useRef({
        seq: 0, inFlight: false, timer: null, abort: null, etag: '', revision: -1, retryCount: 0, lastKey: '',
      })
      const pendingRequests = requests.filter(req => req && req.status === 'pending' && !deliveredMap[req.requestId])
      const unseenPending = pendingRequests.some(req => !seenPendingRef.current[req.requestId])
      const isOpen = open || unseenPending
      const hasActiveOrDelivered = pendingRequests.length > 0 || Object.keys(deliveredMap).length > 0
      const pendingKey = pendingRequests.map(req => req.requestId).join('\n')
      const bodyId = (sidebar ? 'agm-sidebar-run-' : 'agm-run-') + String(run.key || '').replace(/[^A-Za-z0-9_-]/g, '-')
      React.useEffect(() => {
        if (previousStatus.current === 'running' && status !== 'running' && !touched.current && !hasActiveOrDelivered) setOpen(false)
        previousStatus.current = status
      }, [status, hasActiveOrDelivered])
      React.useEffect(() => {
        if (status !== 'running') setStopRequested(false)
      }, [status])
      React.useEffect(() => {
        if (!pendingRequests.length) return
        let hasNew = false
        for (const req of pendingRequests) {
          if (!seenPendingRef.current[req.requestId]) {
            seenPendingRef.current[req.requestId] = true
            hasNew = true
          }
        }
        if (hasNew) {
          touched.current = true
          if (!open) setOpen(true)
        }
      }, [pendingKey])
      const outputSummary = normalizeOutputSummary(run)
      const canFetchDetails = Boolean(monitorSessionId && run.key && (outputSummary.available || outputSummary.total > 0))
      React.useEffect(() => {
        const cycle = detailsCycleRef.current
        const clearCycleTimer = () => {
          if (cycle.timer !== null && cycle.timer !== undefined && typeof clearTimeout === 'function') {
            clearTimeout(cycle.timer)
          }
          cycle.timer = null
        }
        const abortCycle = () => {
          if (cycle.abort) {
            try { cycle.abort.abort() } catch { /* already settled */ }
          }
          cycle.abort = null
        }
        if (!isOpen || !detailsOpen || !canFetchDetails) {
          cycle.seq += 1
          cycle.inFlight = false
          clearCycleTimer()
          abortCycle()
          return undefined
        }
        const runKey = String(run.key)
        if (cycle.lastKey !== runKey) {
          cycle.lastKey = runKey
          cycle.etag = ''
          cycle.revision = -1
          cycle.retryCount = 0
        }
        let cancelled = false
        const fetchDetails = async () => {
          if (cancelled || cycle.inFlight) return
          cycle.inFlight = true
          const seq = ++cycle.seq
          if (cycle.revision < 0) setDetailsLoading(true)
          const aborter = typeof AbortController === 'function' ? new AbortController() : null
          cycle.abort = aborter
          const init = { credentials: 'same-origin', cache: 'no-store' }
          if (aborter) init.signal = aborter.signal
          if (cycle.etag) init.headers = { 'if-none-match': cycle.etag }
          try {
            const url = '/antigravity-monitor/details?sessionId=' + encodeURIComponent(String(monitorSessionId))
              + '&runId=' + encodeURIComponent(runKey)
            const response = await fetch(url, init)
            if (cancelled || seq !== cycle.seq) return
            if (response.status === 304) {
              cycle.retryCount = 0
              setDetailsError('')
              return
            }
            if (!response.ok) {
              let errCode = ''
              try {
                const errData = await response.json()
                if (errData && typeof errData.error === 'string') errCode = errData.error
              } catch { /* ignore */ }
              throw new Error(errCode || ('HTTP ' + response.status))
            }
            const nextEtag = response.headers && typeof response.headers.get === 'function'
              ? (response.headers.get('etag') || '')
              : ''
            const data = await response.json()
            if (cancelled || seq !== cycle.seq) return
            const nextRev = data && Number.isInteger(data.revision) ? data.revision : 0
            if (cycle.revision >= 0 && nextRev < cycle.revision) return
            cycle.etag = nextEtag
            cycle.revision = nextRev
            cycle.retryCount = 0
            setDetailsData(data)
            setDetailsError('')
          } catch (error) {
            if (cancelled || seq !== cycle.seq) return
            cycle.retryCount += 1
            setDetailsError(String((error && error.message) || error || 'network'))
          } finally {
            if (seq === cycle.seq) {
              cycle.inFlight = false
              cycle.abort = null
              setDetailsLoading(false)
              if (!cancelled && status === 'running' && typeof setTimeout === 'function') {
                const delay = cycle.retryCount > 0
                  ? Math.min(1200 * (2 ** Math.min(cycle.retryCount, 3)), 5000)
                  : 1200
                clearCycleTimer()
                cycle.timer = setTimeout(() => {
                  cycle.timer = null
                  if (!cancelled) fetchDetails()
                }, delay)
              }
            }
          }
        }
        fetchDetails()
        return () => {
          cancelled = true
          cycle.seq += 1
          cycle.inFlight = false
          clearCycleTimer()
          abortCycle()
        }
      }, [isOpen, detailsOpen, canFetchDetails, status, monitorSessionId, run.key, outputSummary.revision, detailsRetrySeq])
      const toggleDetails = () => {
        setDetailsOpen(prev => !prev)
      }
      const toggleArtifactItem = (id) => {
        setExpandedItems(prev => ({ ...prev, [id]: !prev[id] }))
      }
      const retryDetails = () => {
        const cycle = detailsCycleRef.current
        cycle.etag = ''
        cycle.revision = -1
        cycle.retryCount = 0
        setDetailsError('')
        setDetailsRetrySeq(prev => prev + 1)
      }
      const toggle = () => {
        touched.current = true
        setOpen(!isOpen)
      }
      const handleUserInteracted = () => {
        touched.current = true
        if (!isOpen) setOpen(true)
      }
      const handleDelivered = (requestId, answeredView) => {
        touched.current = true
        setOpen(true)
        setDeliveredMap(prev => ({ ...prev, [requestId]: answeredView }))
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
      const contextView = contextUsageInfo(run.context)
      const contextText = contextView ? contextUsageText(contextView, t) : ''
      const modelName = run.modelFamily || run.model || ''
      const effortName = run.effort || ''
      const modelText = runModelText(t, run)
      const control = normalizeRunControl(run)
      const multi = control.turnCount > 1
      const turns = conversationTurns(run, control.turnCount)
      // A resumed run may still have the previous turn's summary until the log catches up.
      const currentTurn = turns.at(-1)
      const awaitingLog = multi && !currentTurn.logged && turns.some(item => item.logged)
      const last = awaitingLog ? null : run.lastStep
      const summary = last ? lastStepText(t, run) : ''
      let runSummary = typeof run.summary === 'string' ? run.summary.trim() : ''
      if (multi) runSummary = status === 'done' ? runSummary || currentTurn.reply || '' : ''
      const summaryWarn = hasWarningTone(runSummary)
      const errorText = runErrorText(t, run)
      const hasTokens = (tokens.input || 0) + (tokens.cacheRead || 0) + (tokens.output || 0) + (tokens.total || 0) > 0
      const updatedTime = clock(run.updatedAt, true)
      const shortTime = clock(run.updatedAt, false)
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
      const displayShortId = control.nativeShortId || run.shortId || ''
      const firstPending = pendingRequests[0] || null
      let pendingApprovals = 0
      let pendingQuestions = 0
      if (requests.length > 0) {
        for (const req of pendingRequests) {
          if (req.type === 'question') pendingQuestions += 1
          else pendingApprovals += 1
        }
      } else {
        pendingApprovals = control.pendingApprovalCount
        pendingQuestions = control.pendingQuestionCount
      }
      const totalPendingCount = requests.length > 0 ? pendingRequests.length : (pendingApprovals + pendingQuestions)
      const pendingKind = firstPending
        ? (firstPending.type === 'question' ? 'question' : 'approval')
        : (pendingApprovals > 0 ? 'approval' : (pendingQuestions > 0 ? 'question' : ''))
      const pendingKindLabel = pendingKind
        ? t(pendingKind === 'question' ? 'interaction.awaitingAnswer' : 'interaction.awaitingApproval')
        : ''
      const pendingBadgeLabel = pendingKind
        ? (totalPendingCount > 1
          ? t('interaction.awaitingCount', { label: pendingKindLabel, count: totalPendingCount })
          : pendingKindLabel)
        : ''
      const pendingHeadSummary = firstPending
        ? (firstPending.title
          ? t('interaction.pendingHeadSummary', { kind: pendingKindLabel, title: firstPending.title })
          : pendingKindLabel)
        : ''
      const showSplitPending = pendingApprovals > 0 && pendingQuestions > 0
      const controlBadges = []
      if (control.hasControl) {
        controlBadges.push(h('span', {
          key: 'turn',
          className: 'agm-control-badge',
          'data-kind': 'turn',
        }, t('control.turn', { count: control.turnCount })))
      }
      if (control.source === 'continue') {
        controlBadges.push(h('span', {
          key: 'source',
          className: 'agm-control-badge',
          'data-kind': 'source',
          'data-source': 'continue',
        }, t('control.source.continue')))
      } else if (control.source === 'steer-queue') {
        controlBadges.push(h('span', {
          key: 'source',
          className: 'agm-control-badge',
          'data-kind': 'source',
          'data-source': 'steer-queue',
        }, t('control.source.steerQueue')))
      }
      if (control.queuedCount > 0) {
        controlBadges.push(h('span', {
          key: 'queue',
          className: 'agm-control-badge',
          'data-kind': 'queue',
        }, t('control.queued', { count: control.queuedCount })))
      }
      if (showSplitPending) {
        controlBadges.push(h('span', {
          key: 'pending-approval',
          className: 'agm-control-badge',
          'data-kind': 'approval',
        }, t('interaction.awaitingCount', { label: t('interaction.awaitingApproval'), count: pendingApprovals })))
        controlBadges.push(h('span', {
          key: 'pending-question',
          className: 'agm-control-badge',
          'data-kind': 'question',
        }, t('interaction.awaitingCount', { label: t('interaction.awaitingAnswer'), count: pendingQuestions })))
      }
      if (control.recovered) {
        controlBadges.push(h('span', {
          key: 'recovered',
          className: 'agm-control-badge',
          'data-kind': 'recovered',
          'data-tone': status === 'interrupted' ? 'warn' : 'muted',
        }, t(status === 'interrupted' ? 'control.recovered.interrupted' : 'control.recovered.history')))
      }
      const effectiveDetailsSummary = detailsData && detailsData.summary ? detailsData.summary : outputSummary
      const outputTotal = Math.max(outputSummary.total, effectiveDetailsSummary.total || 0)
      const outputFailed = Math.max(outputSummary.failed, effectiveDetailsSummary.failed || 0)
      const outputRunning = status === 'running' ? Math.max(outputSummary.running, effectiveDetailsSummary.running || 0) : 0
      if (outputTotal > 0) {
        controlBadges.push(h('span', {
          key: 'output',
          className: 'agm-control-badge',
          'data-kind': 'output',
          'data-tone': outputFailed > 0 ? 'error' : undefined,
        }, outputFailed > 0
          ? t('details.chipFailed', { count: outputTotal, failed: outputFailed })
          : t('details.chip', { count: outputTotal })))
      }
      const showDetailsSection = Boolean(outputSummary.available || outputTotal > 0 || control.recovered)
      const detailItems = detailsData && Array.isArray(detailsData.items) ? detailsData.items : []
      const detailDropped = detailsData && detailsData.summary && Number.isInteger(detailsData.summary.dropped)
        ? detailsData.summary.dropped
        : outputSummary.dropped
      const detailUnavailableReason = detailsData && detailsData.available === false
        ? (detailsData.reason || 'generic')
        : (!canFetchDetails ? (control.recovered ? 'hydrated' : 'generic') : '')
      const actionsWide = Boolean(stopRequested || stopFailure)
      const orderedSteps = steps.length > 1 ? [...steps].reverse() : steps
      const showSubRow = Boolean(displayShortId || modelName || effortName || shortTime || controlBadges.length > 0 || (!isOpen && (firstPending || runSummary || summary)))
      const model = (modelName || effortName) ? h('span', { className: 'agm-model', key: 'model', title: modelText || run.model || '' }, [
        modelName ? h('span', { className: 'agm-chip', 'data-kind': 'model', key: 'm' }, modelName) : null,
        effortName ? h('span', { className: 'agm-chip', 'data-kind': 'effort', key: 'e' }, effortName) : null,
      ]) : null
      const shortId = displayShortId ? h('span', { className: 'agm-id', key: 'id' }, displayShortId) : null
      const controls = controlBadges.length > 0 ? h('div', { className: 'agm-control-strip', key: 'control' }, controlBadges) : null
      const recentThought = sidebar && status === 'running' && !awaitingLog && !last?.text && last?.kind !== 'user'
        ? steps.findLast(step => step.think && step.kind !== 'user' && step.kind !== 'system')?.think : ''
      let latest = summary
      if (sidebar && last) {
        if (last.kind === 'user') latest = ''
        else if (last.text && (last.kind === 'assistant' || last.kind === 'thinking') && !last.tools?.length) latest = last.text
      }
      const shownInDialogue = multi && (last?.kind === 'user' || (runSummary && last?.kind === 'assistant'))
      const previewText = multi && (runSummary || shownInDialogue) ? '' : runSummary || recentThought || latest
      const preview = !isOpen && (firstPending || previewText)
        ? h('span', {
          className: 'agm-head-summary',
          'data-kind': firstPending ? 'pending' : (runSummary ? 'summary' : 'last'),
          'data-tone': (firstPending || (runSummary && summaryWarn)) ? 'warn' : undefined,
          key: 'summary',
        }, firstPending ? pendingHeadSummary : markdownPreview(previewText))
        : null
      const statusBadge = h('span', { className: 'agm-status', 'data-status': status, key: 'status' }, t('status.' + status))
      const caret = h('span', { className: 'agm-caret', 'aria-hidden': 'true', key: 'caret' },
        h('svg', { width: 12, height: 12, viewBox: '0 0 12 12', fill: 'none' },
          h('path', { d: 'M4.5 3L7.5 6L4.5 9', stroke: 'currentColor', strokeWidth: '1.4', strokeLinecap: 'round', strokeLinejoin: 'round' })))
      const header = h('div', { className: 'agm-card-bar', key: 'bar' }, [
        h('button', {
          key: 'head',
          type: 'button',
          className: 'agm-card-head',
          'aria-expanded': isOpen,
          'aria-controls': bodyId,
          onClick: toggle,
        }, [
          sidebar ? h('span', { className: 'agm-avatar', 'aria-hidden': 'true', key: 'avatar' }, harnessName(run.harness)[0]) : null,
          h('span', { className: 'agm-head-top', key: 'top' }, [
            !sidebar ? caret : null,
            h('span', { className: 'agm-harness', key: 'harness' }, harnessName(run.harness)),
            sidebar ? statusBadge : null,
            pendingKind ? h('span', {
              key: 'awaiting',
              className: 'agm-awaiting',
              'data-kind': pendingKind,
            }, pendingBadgeLabel) : null,
            !sidebar ? statusBadge : null,
            sidebar && model ? h('span', { className: 'agm-identity-model', key: 'identity' }, model) : null,
          ]),
          sidebar ? caret : null,
        ]),
        canCancel ? h('div', { className: 'agm-run-actions', 'data-wide': actionsWide ? 'true' : undefined, key: 'actions' }, [
          stopRequested
            ? h('span', { className: 'agm-note', key: 'requested', role: 'status' }, t('run.stopRequested'))
            : h('button', {
              type: 'button',
              className: 'agm-stop',
              onClick: stop,
              disabled: stopping,
            }, [
              !stopping ? h('svg', { key: 'icon', width: 8, height: 8, viewBox: '0 0 8 8', fill: 'none', 'aria-hidden': 'true' }, [
                h('rect', { x: '1', y: '1', width: '6', height: '6', rx: '1.2', fill: 'currentColor' }),
              ]) : null,
              stopping ? t('run.stopping') : t('run.stop'),
            ]),
          stopFailure ? h('span', { className: 'agm-error', key: 'failure', role: 'alert' }, cancelErrorText(t, stopFailure)) : null,
        ]) : null,
      ])
      const answer = !multi && runSummary ? h('div', { className: 'agm-summary', 'data-tone': summaryWarn ? 'warn' : undefined, key: 'summary' }, [
        h('div', { className: 'agm-label', key: 'label' }, t('summary')),
        h('div', { className: 'agm-summary-text', key: 'text' }, isOpen ? renderMarkdown(runSummary) : runSummary),
      ]) : null
      function turnReply(item) {
        const current = item.turn === control.turnCount
        const text = current ? runSummary : item.reply
        if (!text && current && status !== 'done') return null
        const label = t('conversations.turnReply', { count: item.turn })
        const content = h('div', {
          className: 'agm-summary', key: 'reply-' + item.turn, 'data-turn': item.turn,
          'data-tone': hasWarningTone(text) ? 'warn' : undefined,
        }, [
          h('div', { className: 'agm-label', key: 'label' }, sidebar && current ? label : harnessName(run.harness) + ' · ' + label),
          text ? h('div', { className: 'agm-summary-text', 'data-clamped': !isOpen ? 'true' : undefined, key: 'text' },
            isOpen ? renderMarkdown(text) : markdownPreview(text))
            : h('div', { className: 'agm-note', key: 'missing' }, t('sidebar.noSummary')),
        ])
        return sidebar && !current
          ? h('div', { className: 'agm-reply', 'data-history': 'true', key: 'history-' + item.turn }, content)
          : content
      }
      function turnTitle(item) {
        const turn = item.turn
        const turnLabel = multi ? t('conversations.turnPrompt', { count: turn }) : ''
        const taskId = bodyId + '-task' + (multi ? '-' + turn : '')
        const titleExpanded = Boolean(expandedTasks[turn])
        const rawTitle = typeof item.title === 'string' ? item.title.trim() : ''
        let titleInfo = sidebar && !multi ? { display: rawTitle } : cleanPromptText(rawTitle)
        const taskText = typeof item.taskText === 'string' && item.taskText.trim() ? item.taskText : ''
        if (!multi && !sidebar && !taskText && titleInfo.boilerplateOnly && steps.length) {
          const realUserStep = steps.find(step => step && step.kind === 'user' && step.text && !cleanPromptText(step.text).boilerplateOnly)
          if (realUserStep) {
            const recovered = cleanPromptText(realUserStep.text)
            titleInfo = { display: recovered.display, raw: rawTitle, tag: '', hadBoilerplate: true, boilerplateOnly: false }
          }
        }
        // Legacy unbounded titles can still be unclamped. A stored 110-character title is only a preview.
        const titleExpandable = Boolean(taskText || ((multi || !run.control?.recovered) && rawTitle.length > 110))
        const titleMarkdown = titleExpanded && Boolean(taskText)
        const titleDisplay = titleExpanded && titleExpandable ? (taskText || rawTitle)
          : (titleInfo.display || taskText.slice(0, 110) || t(multi ? 'conversations.missingPrompt' : 'untitled'))
        const taskLabel = titleExpandable && taskToggleLabel(t, taskText, titleExpanded, item.taskTextTruncated)
        return h('div', {
          className: 'agm-title',
          'data-task': taskText ? 'true' : undefined,
          'data-clamped': titleExpandable && !titleExpanded ? 'true' : undefined,
          'data-boilerplate': titleInfo.boilerplateOnly && !titleExpanded ? 'true' : undefined,
          title: !sidebar && titleExpandable && !titleExpanded ? rawTitle : undefined,
          key: 'title-' + turn,
          'data-turn': multi ? turn : undefined,
        }, [
          multi ? h('span', { className: 'agm-label', key: 'turn' }, turnLabel) : null,
          h('span', { className: 'agm-title-main', key: 'main' }, [
            titleInfo.tag && !titleExpanded ? h('span', { className: 'agm-prompt-tag', key: 'tag' }, titleInfo.tag) : null,
            h(titleMarkdown ? 'div' : 'span', { className: 'agm-title-text', id: taskId, key: 'text' },
              titleMarkdown ? renderMarkdown(taskText) : titleDisplay),
          ]),
          titleExpandable ? h('button', {
            type: 'button',
            className: 'agm-expand-btn',
            'aria-expanded': titleExpanded,
            'aria-label': multi ? turnLabel + ' · ' + taskLabel : taskLabel,
            'aria-controls': taskId,
            onClick: () => setExpandedTasks(prev => ({ ...prev, [turn]: !prev[turn] })),
            key: 'expand',
          }, h(ChevronIcon, { size: 11 }), taskText ? taskLabel : null) : null,
        ])
      }
      // The sidebar's current reply owns the shared run header, controls and details.
      const dialogue = turns.flatMap(item => multi && (!sidebar || item.turn !== control.turnCount)
        ? [turnTitle(item), turnReply(item)] : [turnTitle(item)])
      const interaction = requests.length ? h(InteractionPanel, {
        key: 'interactions',
        requests,
        deliveredMap,
        monitorSessionId,
        runId: run.runId,
        t,
        onUserInteracted: handleUserInteracted,
        onDelivered: handleDelivered,
      }) : null
      const lastLine = last && !shownInDialogue ? h('div', { className: 'agm-line', key: 'last' }, [
        h('span', { className: 'agm-label' }, t('lastStep') + ': '),
        summary,
      ]) : null
      const metrics = (hasTokens || (!sidebar && (contextText || status === 'running' || updatedTime))) ? h('div', { className: 'agm-metrics', key: 'metrics' }, [
        hasTokens ? h('div', { className: 'agm-stats-grid', key: 'usage' }, [
          h('span', { className: 'agm-stat', key: 'in' }, t('tokens.input', { n: number(tokens.input) })),
          h('span', { className: 'agm-stat', key: 'cache' }, t('tokens.cache', { n: number(tokens.cacheRead) })),
          h('span', { className: 'agm-stat', key: 'out' }, t('tokens.output', { n: number(tokens.output) })),
          h('span', { className: 'agm-stat', 'data-kind': 'total', key: 'total' }, t('tokens.total', { n: number(tokens.total) })),
        ]) : (!sidebar && status === 'running' ? h('div', { className: 'agm-metrics-waiting', 'data-state': 'waiting', key: 'waiting' }, [
          h('span', { className: 'agm-spinner', 'aria-hidden': 'true', key: 'spin' }),
          h('span', { key: 'label' }, t('refresh.loading')),
        ]) : null),
        !sidebar && contextText ? contextUsageNode(run.context, t, 'context-wrap', !hasTokens && status !== 'running') : null,
        !sidebar && updatedTime ? h('div', { className: 'agm-metrics-footer', key: 'time' }, updatedTime) : null,
      ]) : null
      const details = showDetailsSection ? h('div', { className: 'agm-details', 'data-open': detailsOpen ? 'true' : 'false', key: 'details' }, [
        h('button', {
          type: 'button',
          className: 'agm-details-toggle',
          'aria-expanded': detailsOpen,
          onClick: toggleDetails,
          key: 'toggle',
        }, [
          h('span', { key: 'label' }, t('details.title')),
          outputTotal > 0 ? h('span', { className: 'agm-details-count', key: 'count' }, String(outputTotal)) : null,
          outputRunning > 0 ? h('span', { className: 'agm-spinner', 'aria-hidden': 'true', key: 'spin' }) : null,
          outputFailed > 0 ? h('span', { className: 'agm-details-fail', key: 'fail' }, t('details.failedCount', { count: outputFailed })) : null,
          h('span', { className: 'agm-details-caret', 'aria-hidden': 'true', key: 'caret' }, h(ChevronIcon, { size: 11 })),
        ]),
        detailsOpen ? h('div', { className: 'agm-details-body', key: 'body' }, [
          detailUnavailableReason && detailItems.length === 0 ? h('div', { className: 'agm-note', 'data-kind': 'muted', key: 'unavail' },
            t(detailUnavailableReason === 'hydrated'
              ? 'details.unavailable.hydrated'
              : (detailUnavailableReason === 'cleared' ? 'details.unavailable.cleared' : 'details.unavailable.generic'))) : null,
          detailsLoading && !detailsData && !detailUnavailableReason ? h('div', { className: 'agm-loading-row', key: 'loading', role: 'status' }, [
            h('span', { className: 'agm-spinner', 'aria-hidden': 'true', key: 'spin' }),
            h('span', { className: 'agm-note', key: 'text' }, t('details.loading')),
          ]) : null,
          detailsError ? h('div', { className: 'agm-error', role: 'alert', key: 'error' }, [
            t('details.loadFailed', { message: detailsError }), ' ',
            h('button', { type: 'button', className: 'agm-link-button', onClick: retryDetails }, t('details.retry')),
          ]) : null,
          detailDropped > 0 ? h('div', { className: 'agm-note', 'data-kind': 'muted', key: 'dropped' }, t('details.dropped', { count: detailDropped })) : null,
          detailItems.length > 0 ? h('div', { className: 'agm-artifact-list', key: 'list' }, detailItems.map(item => (
            h(ArtifactItem, {
              key: item.id,
              item,
              expanded: Boolean(expandedItems[item.id]),
              onToggle: toggleArtifactItem,
              t,
            })
          ))) : null,
          !detailUnavailableReason && !detailsLoading && !detailsError && detailItems.length === 0
            ? h('div', { className: 'agm-note', 'data-kind': 'muted', key: 'empty' }, status === 'running' ? t('details.waiting') : t('details.empty'))
            : null,
        ]) : null,
      ]) : null
      const runError = errorText ? h('div', { className: 'agm-error', key: 'error' }, errorText) : null
      const stepList = orderedSteps.length > 0 ? h('ol', { className: 'agm-steps', key: 'steps' }, [
        run.stepCount > steps.length
          ? h('li', { className: 'agm-steps-hint', key: 'hint' }, t('step.showing', { shown: steps.length, total: run.stepCount }))
          : null,
        ...orderedSteps.map((step, index) => h(StepItem, { key: step.index + '-' + index, step, t, isLatest: index === 0 })),
      ]) : null
      const time = shortTime ? h('span', { className: 'agm-sub-time', key: 'time', title: updatedTime }, shortTime) : null
      const cardProps = {
        'data-status': status,
        'data-harness': run.harness,
        'data-awaiting': pendingKind || undefined,
      }
      if (sidebar) {
        const observedAt = status === 'running' ? (snapshotTime || run.updatedAt) : run.updatedAt
        const elapsed = Number.isFinite(run.startedAt) && run.startedAt > 0 && Number.isFinite(observedAt) && observedAt >= run.startedAt
          ? t('sidebar.elapsed', { duration: duration(observedAt - run.startedAt) })
          : ''
        // Logs flatten assistant step previews. Don't repeat the final answer as raw Markdown.
        const prose = (last?.kind === 'assistant' || last?.kind === 'thinking') && !last.tools?.length
        const narration = runSummary && (last?.text === runSummary || (prose && status === 'done')) ? '' : latest
        const progress = narration || recentThought
          ? h('div', { className: 'agm-narration', key: 'progress' }, [
            narration ? h('div', { key: 'last' }, prose ? renderMarkdown(narration) : narration) : null,
            recentThought ? h('div', { key: 'think' }, renderMarkdown(recentThought)) : null,
          ]) : null
        const missingAnswer = !multi && status === 'done' && !runSummary
          ? h('div', { className: 'agm-note', key: 'missing' }, t('sidebar.noSummary')) : null
        return h('li', { ...cardProps, className: 'agm-turn' }, [
          ...dialogue,
          header,
          h('div', { className: 'agm-reply', key: 'reply' }, [
            warningList,
            runError,
            multi ? turnReply(currentTurn) : null,
            missingAnswer,
            preview,
            h('div', { className: 'agm-body', key: 'body', id: bodyId, hidden: !isOpen }, [
              answer, interaction, progress, details, stepList, metrics,
            ]),
            (shortId || time || elapsed || controls) ? h('footer', { className: 'agm-reply-footer', key: 'footer' }, [
              (shortId || time || elapsed) ? h('div', { className: 'agm-reply-meta', key: 'meta' }, [
                shortId, elapsed ? h('span', { key: 'elapsed' }, elapsed) : null, time,
              ]) : null,
              controls,
            ]) : null,
          ]),
        ])
      }
      return h('li', { ...cardProps, className: 'agm-card' }, [
        header,
        showSubRow ? h('div', { className: 'agm-card-sub', key: 'sub', onClick: toggle }, [
          (shortId || model || time) ? h('div', { className: 'agm-sub-meta', key: 'meta' }, [shortId, model, !isOpen ? time : null]) : null,
          controls,
          preview,
        ]) : null,
        ...(multi ? dialogue : []),
        warningList,
        h('div', { className: 'agm-body', key: 'body', id: bodyId, hidden: !isOpen }, [
          answer, ...(!multi ? dialogue : []), ...(interaction ? [interaction] : []), lastLine, metrics, details, runError, stepList,
        ]),
      ])
    }
    function DefaultsForm({ monitorSessionId, t, onOpenChange }) {
      const formId = 'agm-defaults-form'
      const [open, setOpen] = React.useState(false)
      const [options, setOptions] = React.useState(null)
      const [rows, setRows] = React.useState(emptyDefaultsRows())
      const [loading, setLoading] = React.useState(false)
      const [pending, setPending] = React.useState(false)
      const [loadFailed, setLoadFailed] = React.useState(false)
      const [saving, setSaving] = React.useState(false)
      const [notice, setNotice] = React.useState('')
      const [failure, setFailure] = React.useState(null)
      const [threshold, setThreshold] = React.useState('')
      const [moreOpen, setMoreOpen] = React.useState({ antigravity: false, codex: false })
      const [thresholdOpen, setThresholdOpen] = React.useState(false)
      const optionsRef = React.useRef(null)
      const rowsRef = React.useRef(rows)
      const thresholdRef = React.useRef('')
      const dirtyRef = React.useRef({ antigravity: false, codex: false, threshold: false })
      const committedRef = React.useRef({ antigravity: null, codex: null, threshold: null })
      const savingRef = React.useRef(false)
      const cycleRef = React.useRef({
        active: false, generation: 0, seq: 0, inFlight: false, timer: null, timeoutTimer: null, abort: null,
        retryCount: 0, reconcileAfterSeq: null, query: '', session: '', forceRefresh: false,
      })
      const harnesses = ['antigravity', 'codex']
      const clearTimer = (timer) => {
        if (timer !== null && timer !== undefined && typeof clearTimeout === 'function') clearTimeout(timer)
      }
      const stopCycle = () => {
        const cycle = cycleRef.current
        cycle.active = false
        cycle.generation += 1
        cycle.seq += 1
        cycle.inFlight = false
        cycle.retryCount = 0
        cycle.reconcileAfterSeq = null
        cycle.forceRefresh = false
        clearTimer(cycle.timer)
        cycle.timer = null
        clearTimer(cycle.timeoutTimer)
        cycle.timeoutTimer = null
        if (cycle.abort) {
          try { cycle.abort.abort() } catch { /* request already settled */ }
        }
        cycle.abort = null
        savingRef.current = false
      }
      const schedulePoll = (generation, delay) => {
        const cycle = cycleRef.current
        if (!cycle.active || cycle.generation !== generation || cycle.timer !== null || typeof setTimeout !== 'function') return
        cycle.timer = setTimeout(() => {
          cycle.timer = null
          if (cycle.active && cycle.generation === generation) fetchOptions(generation)
        }, delay)
      }
      // Rows stay in refs so late responses compare against the latest edits and save barrier.
      const applySnapshot = (data, seq) => {
        const normalizedPending = Boolean(data.pending)
        const previous = optionsRef.current
        optionsRef.current = data
        setOptions(data)
        setPending(normalizedPending)
        setLoadFailed(false)
        if (!previous) {
          const nextRows = rowsFromOptionsSnapshot(data)
          rowsRef.current = nextRows
          setRows(nextRows)
          const nextThreshold = data.autoCompactThresholdTokens !== undefined ? String(data.autoCompactThresholdTokens) : ''
          thresholdRef.current = nextThreshold
          setThreshold(nextThreshold)
          setNotice('')
          setFailure(null)
          return false
        }
        const fallbackPermission = normalizePermission(data && data.defaultPermission) || 'readonly'
        const protectAll = savingRef.current
        let heldCommitted = false
        let nextRows = rowsRef.current
        let rowsChanged = false
        for (const name of harnesses) {
          if (protectAll || dirtyRef.current[name]) continue
          const committed = committedRef.current[name]
          if (committed && seq <= committed.afterSeq) {
            heldCommitted = true
            continue
          }
          const saved = data && data.defaults && data.defaults[name] ? data.defaults[name] : null
          if (!rowsChanged) {
            nextRows = { ...rowsRef.current }
            rowsChanged = true
          }
          nextRows[name] = pickSavedSelection(harnessOf(data, name), saved, fallbackPermission)
          if (committed) committedRef.current[name] = null
        }
        if (rowsChanged) {
          rowsRef.current = nextRows
          setRows(nextRows)
        }
        const committedThreshold = committedRef.current.threshold
        if (!protectAll && !dirtyRef.current.threshold) {
          if (committedThreshold && seq <= committedThreshold.afterSeq) {
            heldCommitted = true
          } else {
            const nextThreshold = data.autoCompactThresholdTokens !== undefined ? String(data.autoCompactThresholdTokens) : ''
            if (committedThreshold) committedRef.current.threshold = null
            if (nextThreshold !== thresholdRef.current) {
              thresholdRef.current = nextThreshold
              setThreshold(nextThreshold)
            }
          }
        }
        return heldCommitted
      }
      const fetchOptions = async (generation) => {
        const cycle = cycleRef.current
        if (!cycle.active || cycle.generation !== generation || cycle.inFlight) return
        cycle.inFlight = true
        const seq = ++cycle.seq
        if (optionsRef.current === null) setLoading(true)
        const aborter = typeof AbortController === 'function' ? new AbortController() : null
        if (aborter) cycle.abort = aborter
        const init = { credentials: 'same-origin', cache: 'no-store' }
        if (aborter) init.signal = aborter.signal
        let timeoutTimer = null
        const force = cycle.forceRefresh === true
        try {
          const request = (async () => {
            const refreshQuery = force ? (cycle.query ? '&' : '?') + 'refresh=1' : ''
            const response = await fetch('/antigravity-monitor/options' + cycle.query + refreshQuery, init)
            if (!response.ok) throw new Error('HTTP ' + response.status)
            const data = await response.json()
            if (!data || typeof data !== 'object') throw new Error('invalid options response')
            return data
          })()
          let data
          if (typeof setTimeout === 'function') {
            const timeoutPromise = new Promise((resolve, reject) => {
              timeoutTimer = setTimeout(() => {
                if (aborter) {
                  try { aborter.abort() } catch { /* request already settled */ }
                }
                reject(new Error('timeout'))
              }, OPTIONS_REQUEST_TIMEOUT_MS)
              cycle.timeoutTimer = timeoutTimer
            })
            data = await Promise.race([request, timeoutPromise])
          } else {
            data = await request
          }
          if (!cycle.active || cycle.generation !== generation || cycle.seq !== seq) return
          if (force) cycle.forceRefresh = false
          const heldCommitted = applySnapshot(data, seq)
          if (!cycle.active || cycle.generation !== generation || cycle.seq !== seq) return
          if (cycle.reconcileAfterSeq !== null && seq > cycle.reconcileAfterSeq) cycle.reconcileAfterSeq = null
          if (data.pending) {
            cycle.retryCount = 0
            schedulePoll(generation, OPTIONS_POLL_MS)
          } else if (cycle.reconcileAfterSeq !== null || heldCommitted) {
            if (cycle.reconcileAfterSeq === null) cycle.reconcileAfterSeq = seq
            schedulePoll(generation, 0)
          }
        } catch {
          if (!cycle.active || cycle.generation !== generation || cycle.seq !== seq) return
          if (optionsRef.current === null) {
            setLoading(false)
            setLoadFailed(true)
          } else {
            const delay = Math.min(OPTIONS_POLL_MS * (2 ** Math.min(cycle.retryCount, 3)), OPTIONS_RETRY_MAX_MS)
            cycle.retryCount += 1
            schedulePoll(generation, delay)
          }
        } finally {
          if (cycle.active && cycle.generation === generation && cycle.seq === seq) {
            cycle.inFlight = false
            cycle.abort = null
            cycle.timeoutTimer = null
            clearTimer(timeoutTimer)
            setLoading(false)
          } else {
            clearTimer(timeoutTimer)
          }
        }
      }
      const startCycle = ({ refresh = false } = {}) => {
        const cycle = cycleRef.current
        if (cycle.active) return
        cycle.active = true
        cycle.generation += 1
        cycle.seq = 0
        cycle.inFlight = false
        cycle.timer = null
        cycle.timeoutTimer = null
        cycle.abort = null
        cycle.retryCount = 0
        cycle.reconcileAfterSeq = null
        cycle.forceRefresh = Boolean(refresh)
        cycle.session = monitorSessionId === undefined || monitorSessionId === null ? '' : String(monitorSessionId)
        cycle.query = monitorSessionId ? '?sessionId=' + encodeURIComponent(String(monitorSessionId)) : ''
        optionsRef.current = null
        const blankRows = emptyDefaultsRows()
        rowsRef.current = blankRows
        thresholdRef.current = ''
        dirtyRef.current = { antigravity: false, codex: false, threshold: false }
        committedRef.current = { antigravity: null, codex: null, threshold: null }
        savingRef.current = false
        setOptions(null)
        setRows(blankRows)
        setThreshold('')
        setLoading(false)
        setPending(false)
        setLoadFailed(false)
        setSaving(false)
        setNotice('')
        setFailure(null)
        fetchOptions(cycle.generation)
      }
      const retryLoad = () => {
        stopCycle()
        startCycle()
      }
      React.useEffect(() => {
        if (!open) return undefined
        const session = monitorSessionId === undefined || monitorSessionId === null ? '' : String(monitorSessionId)
        if (!cycleRef.current.active || cycleRef.current.session !== session) {
          if (cycleRef.current.active) stopCycle()
          startCycle()
        }
        return () => { stopCycle() }
      }, [open, monitorSessionId])
      const toggle = () => {
        const next = !open
        setOpen(next)
        if (typeof onOpenChange === 'function') onOpenChange(next)
        if (next) {
          startCycle()
        } else {
          stopCycle()
          setLoading(false)
          setPending(false)
          setSaving(false)
        }
      }
      const refreshModels = () => {
        if (savingRef.current || saving) return
        const cycle = cycleRef.current
        if (pending || loading || cycle.inFlight) return
        if (!open || !cycle.active) {
          if (!open) {
            setOpen(true)
            if (typeof onOpenChange === 'function') onOpenChange(true)
          }
          if (cycle.active) stopCycle()
          startCycle({ refresh: true })
          return
        }
        cycle.forceRefresh = true
        cycle.retryCount = 0
        clearTimer(cycle.timer)
        cycle.timer = null
        if (optionsRef.current === null) {
          setLoadFailed(false)
        } else {
          setPending(true)
        }
        fetchOptions(cycle.generation)
      }
      const changeModel = (harness) => (event) => {
        if (savingRef.current) return
        const nextModel = event.target.value
        const current = rowsRef.current
        const previous = current[harness] ? current[harness].effort : ''
        const picked = pickSelection(harnessOf(optionsRef.current, harness), nextModel, previous)
        const nextRows = { ...current, [harness]: { ...(current[harness] || {}), ...picked } }
        rowsRef.current = nextRows
        dirtyRef.current[harness] = true
        setRows(nextRows)
        setNotice('')
        setFailure(null)
      }
      const changeEffort = (harness) => (event) => {
        if (savingRef.current) return
        const current = rowsRef.current
        const nextRows = { ...current, [harness]: { ...(current[harness] || {}), effort: event.target.value } }
        rowsRef.current = nextRows
        dirtyRef.current[harness] = true
        setRows(nextRows)
        setNotice('')
        setFailure(null)
      }
      const changePermission = (harness) => (event) => {
        if (savingRef.current) return
        const current = rowsRef.current
        const permission = normalizePermission(event.target.value) || 'readonly'
        const nextRows = { ...current, [harness]: { ...(current[harness] || {}), permission } }
        rowsRef.current = nextRows
        dirtyRef.current[harness] = true
        setRows(nextRows)
        setNotice('')
        setFailure(null)
      }
      const changeThreshold = (event) => {
        if (savingRef.current) return
        thresholdRef.current = event.target.value
        dirtyRef.current.threshold = true
        setThreshold(event.target.value)
        setNotice('')
        setFailure(null)
      }
      const changeSubagentToggle = (harness) => (event) => {
        if (savingRef.current) return
        const current = rowsRef.current
        const nextRows = { ...current, [harness]: { ...(current[harness] || {}), allowSubagents: Boolean(event.target.checked) } }
        rowsRef.current = nextRows
        dirtyRef.current[harness] = true
        setRows(nextRows)
        setNotice('')
        setFailure(null)
      }
      const changeSubagentNumber = (harness, field) => (event) => {
        if (savingRef.current) return
        const current = rowsRef.current
        const nextRows = { ...current, [harness]: { ...(current[harness] || {}), [field]: event.target.value } }
        rowsRef.current = nextRows
        dirtyRef.current[harness] = true
        setRows(nextRows)
        setNotice('')
        setFailure(null)
      }
      const blurSubagentNumber = (harness, field) => () => {
        if (savingRef.current) return
        const current = rowsRef.current
        const row = current[harness] || {}
        const parsed = parseSubagentNumber(row[field], field === 'maxDepth' ? SUBAGENT_DEPTH_RANGE : SUBAGENT_CONCURRENT_RANGE)
        const code = field === 'maxDepth' ? 'invalidMaxDepth' : 'invalidMaxConcurrent'
        if (parsed === null) {
          setNotice('')
          setFailure({ code, status: 0 })
          return
        }
        const nextRows = { ...current, [harness]: { ...row, [field]: String(parsed) } }
        rowsRef.current = nextRows
        dirtyRef.current[harness] = true
        setRows(nextRows)
        if (failure && failure.code === code) setFailure(null)
      }
      const submit = async (event) => {
        event.preventDefault()
        if (savingRef.current) return
        const rawThreshold = String(thresholdRef.current === null || thresholdRef.current === undefined ? '' : thresholdRef.current).trim()
        const thresholdNumber = rawThreshold === '' ? NaN : Number(rawThreshold)
        if (!Number.isFinite(thresholdNumber) || thresholdNumber < 0) {
          setNotice('')
          setFailure({ code: 'invalidAutoCompactThreshold', status: 0 })
          setThresholdOpen(true)
          return
        }
        const currentRows = rowsRef.current
        const harnessesToSave = {}
        let problem = null
        let problemHarness = null
        for (const name of harnesses) {
          const selection = currentRows[name]
          if (selection && selection.model) {
            const maxDepth = parseSubagentNumber(selection.maxDepth, SUBAGENT_DEPTH_RANGE)
            if (maxDepth === null) {
              problem = { code: 'invalidMaxDepth', status: 0 }
              problemHarness = name
              break
            }
            const maxConcurrent = parseSubagentNumber(selection.maxConcurrent, SUBAGENT_CONCURRENT_RANGE)
            if (maxConcurrent === null) {
              problem = { code: 'invalidMaxConcurrent', status: 0 }
              problemHarness = name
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
          if (problemHarness) setMoreOpen(prev => (prev[problemHarness] ? prev : { ...prev, [problemHarness]: true }))
          return
        }
        const cycle = cycleRef.current
        const saveGeneration = cycle.generation
        const sameCycle = () => cycleRef.current.active && cycleRef.current.generation === saveGeneration
        let savedSuccess = false
        savingRef.current = true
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
          try { data = await response.json() } catch { data = null }
          if (!response.ok) {
            if (sameCycle()) setFailure({ code: data && typeof data.error === 'string' ? data.error : '', status: response.status })
            return
          }
          savedSuccess = true
          if (!sameCycle()) return
          const previousOptions = optionsRef.current
          if (previousOptions && data && data.defaults) {
            const nextOptions = {
              ...previousOptions,
              defaults: data.defaults,
              ...(data.autoCompactThresholdTokens !== undefined ? { autoCompactThresholdTokens: data.autoCompactThresholdTokens } : {}),
            }
            optionsRef.current = nextOptions
            setOptions(nextOptions)
          }
          dirtyRef.current.threshold = false
          committedRef.current.threshold = { afterSeq: cycle.seq }
          if (data && data.autoCompactThresholdTokens !== undefined) {
            const savedThreshold = String(data.autoCompactThresholdTokens)
            thresholdRef.current = savedThreshold
            setThreshold(savedThreshold)
          }
          for (const name of Object.keys(harnessesToSave)) {
            dirtyRef.current[name] = false
            committedRef.current[name] = { afterSeq: cycle.seq }
          }
          if (optionsRef.current && optionsRef.current.pending) {
            cycle.reconcileAfterSeq = cycle.seq
            if (!cycle.inFlight && cycle.timer === null) schedulePoll(saveGeneration, 0)
          }
          setNotice(t('defaults.saved'))
        } catch {
          if (sameCycle()) setFailure({ code: 'network', status: 0 })
        } finally {
          if (sameCycle()) {
            savingRef.current = false
            setSaving(false)
          } else if (savedSuccess && cycleRef.current.active && !savingRef.current) {
            const current = cycleRef.current
            current.reconcileAfterSeq = current.seq
            if (!current.inFlight && current.timer === null) schedulePoll(current.generation, 0)
          }
        }
      }
      const busy = saving
      const refreshBusy = Boolean(pending || loading)
      const refreshDisabled = busy || refreshBusy
      const anyFallback = Boolean(options && !pending && harnesses.some(name => {
        const harnessOptions = harnessOf(options, name)
        return harnessOptions && harnessOptions.source === 'fallback'
      }))
      const body = []
      if (loading && !options) {
        body.push(h('div', { className: 'agm-defaults-loading', key: 'loading', role: 'status' }, [
          h('div', { className: 'agm-loading-row', key: 'label' }, [
            h('span', { className: 'agm-spinner', 'aria-hidden': 'true', key: 'spin' }),
            h('span', { className: 'agm-note', key: 'text' }, t('defaults.loading')),
          ]),
          h('div', { className: 'agm-skeleton-group', 'aria-hidden': 'true', key: 'sk1' }, [
            h('div', { className: 'agm-skeleton-bar', key: 'b' }),
            h('div', { className: 'agm-skeleton-input', key: 'i' }),
          ]),
          h('div', { className: 'agm-skeleton-group', 'aria-hidden': 'true', key: 'sk2' }, [
            h('div', { className: 'agm-skeleton-bar', key: 'b' }),
            h('div', { className: 'agm-skeleton-input', key: 'i' }),
          ]),
        ]))
      }
      if (loadFailed) body.push(h('div', { className: 'agm-error', key: 'load-failed' }, [
        t('defaults.loadFailed'), ' ',
        h('button', { type: 'button', className: 'agm-link-button', onClick: retryLoad, disabled: loading }, t('defaults.retry')),
      ]))
      const selectChevron = () => h('span', { className: 'agm-select-chevron', 'aria-hidden': 'true' }, h(ChevronIcon, { size: 12 }))
      const defaultsMoreToggle = (key, id, expanded, onToggle, label) => h('button', {
        key,
        type: 'button',
        className: 'agm-defaults-more-toggle',
        'aria-expanded': expanded,
        'aria-controls': id,
        onClick: onToggle,
      }, [
        h('span', { key: 'text' }, label),
        h('span', { key: 'caret', className: 'agm-defaults-more-toggle-caret', 'aria-hidden': 'true' }, [
          h('svg', { width: 12, height: 12, viewBox: '0 0 12 12', fill: 'none' }, [
            h('path', { d: 'M3 4.5L6 7.5L9 4.5', stroke: 'currentColor', strokeWidth: '1.4', strokeLinecap: 'round', strokeLinejoin: 'round' }),
          ]),
        ]),
      ])
      if (options) {
        if (pending) {
          body.push(h('div', { className: 'agm-defaults-probing', key: 'probing', role: 'status' }, t('defaults.probing')))
        }
        body.push(h('div', { className: 'agm-note', 'data-kind': 'muted', key: 'hint' }, renderNoteContent(t('defaults.hint'))))
        if (anyFallback) body.push(h('div', { className: 'agm-note', 'data-kind': 'warn', key: 'fallback' }, renderNoteContent(t('defaults.fallbackNote'))))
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
          const effortItems = efforts.map(item => h('option', { key: item.id, value: item.id }, formatEffortLabel(item)))
          if (selection.effort && !efforts.some(item => item.id === selection.effort)) {
            effortItems.unshift(h('option', { key: selection.effort, value: selection.effort }, selection.effort))
          }
          const selectedModelOption = models.find(item => item.id === selection.model)
          const selectedEffortOption = efforts.find(item => item.id === selection.effort)
          body.push(h('div', { className: 'agm-defaults-row', 'data-harness': name, key: name }, [
            h('div', { className: 'agm-defaults-harness' }, harnessName(name)),
            h('div', { className: 'agm-defaults-grid', 'data-layout': 'harness' }, [
              h('label', { className: 'agm-field', key: 'model' }, [
                h('span', { className: 'agm-field-label' }, t('defaults.model')),
                h('span', { className: 'agm-select-wrap' }, [
                  h('select', {
                    className: 'agm-select',
                    value: selection.model,
                    title: selectedModelOption ? (selectedModelOption.name || selectedModelOption.id) : selection.model,
                    onChange: changeModel(name),
                    disabled: busy || !models.length,
                  }, modelItems),
                  selectChevron(),
                ]),
              ]),
              h('label', { className: 'agm-field', key: 'effort' }, [
                h('span', { className: 'agm-field-label' }, t('defaults.effort')),
                h('span', { className: 'agm-select-wrap' }, [
                  h('select', {
                    className: 'agm-select',
                    value: selection.effort,
                    title: selectedEffortOption ? formatEffortLabel(selectedEffortOption) : selection.effort,
                    onChange: changeEffort(name),
                    disabled: busy || !efforts.length,
                  }, effortItems),
                  selectChevron(),
                ]),
              ]),
            ]),
            defaultsMoreToggle('more-toggle', 'agm-defaults-more-' + name, Boolean(moreOpen[name]), () => setMoreOpen(prev => ({ ...prev, [name]: !prev[name] })), t('defaults.more.toggle')),
            h('div', { className: 'agm-defaults-more', id: 'agm-defaults-more-' + name, key: 'more', hidden: !moreOpen[name] }, [
              h('label', { className: 'agm-field agm-field-inline', key: 'permission' }, [
                h('span', { className: 'agm-field-label' }, t('defaults.permission')),
                h('span', { className: 'agm-select-wrap' }, [
                  h('select', {
                    className: 'agm-select',
                    value: normalizePermission(selection.permission) || 'readonly',
                    onChange: changePermission(name),
                    disabled: busy,
                  }, [
                    h('option', { key: 'readonly', value: 'readonly' }, t('defaults.permission.readonly')),
                    h('option', { key: 'auto', value: 'auto' }, t('defaults.permission.auto')),
                    h('option', { key: 'allow', value: 'allow' }, t('defaults.permission.allow')),
                  ]),
                  selectChevron(),
                ]),
              ]),
              h('div', { className: 'agm-note', 'data-kind': normalizePermission(selection.permission) === 'allow' ? 'warn' : 'muted', key: 'permission-note' }, renderNoteContent(t('defaults.permissionNote'))),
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
                h('div', { className: 'agm-note', 'data-kind': 'callout', key: 'note' }, renderNoteContent(t(name === 'antigravity' ? 'defaults.subagents.antigravityNote' : 'defaults.subagents.codexNote'))),
              ]),
            ]),
          ]))
        }
        body.push(defaultsMoreToggle('threshold-toggle', 'agm-defaults-advanced', thresholdOpen, () => setThresholdOpen(prev => !prev), t('defaults.more.thresholdToggle')))
        body.push(h('div', { className: 'agm-defaults-threshold', id: 'agm-defaults-advanced', key: 'threshold', hidden: !thresholdOpen }, [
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
          h('div', { className: 'agm-note', 'data-kind': 'callout', key: 'auto-compact-note' }, renderNoteContent(t('defaults.autoCompactNote'))),
        ]))
        body.push(h('div', { className: 'agm-defaults-actions', key: 'actions' }, [
          h('button', { type: 'submit', className: 'agm-defaults-save', disabled: busy },
            saving ? t('defaults.saving') : t('defaults.save')),
          notice ? h('div', { className: 'agm-note', 'data-kind': 'saved', key: 'notice' }, notice) : null,
        ]))
        if (failure) body.push(h('div', { className: 'agm-error', key: 'failure' }, defaultsErrorText(t, failure)))
      }
      return h('div', { className: 'agm-defaults', 'data-expanded': open ? 'true' : 'false' }, [
        h('div', { key: 'head', className: 'agm-defaults-head', 'data-expanded': open ? 'true' : 'false' }, [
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
                h('circle', { cx: '5.5', cy: '4.5', r: '1.5', fill: 'var(--dsw-alias-bg-layer-1)', stroke: 'currentColor', strokeWidth: '1.3' }),
                h('circle', { cx: '10.5', cy: '8', r: '1.5', fill: 'var(--dsw-alias-bg-layer-1)', stroke: 'currentColor', strokeWidth: '1.3' }),
                h('circle', { cx: '6.5', cy: '11.5', r: '1.5', fill: 'var(--dsw-alias-bg-layer-1)', stroke: 'currentColor', strokeWidth: '1.3' }),
              ]),
              h('span', { key: 'text' }, t('defaults.title')),
            ]),
            h('span', { key: 'caret', className: 'agm-defaults-toggle-caret', 'aria-hidden': 'true' }, [
              h('svg', { width: 12, height: 12, viewBox: '0 0 12 12', fill: 'none' }, [
                h('path', { d: 'M3 4.5L6 7.5L9 4.5', stroke: 'currentColor', strokeWidth: '1.4', strokeLinecap: 'round', strokeLinejoin: 'round' }),
              ]),
            ]),
          ]),
          h('button', {
            key: 'refresh',
            type: 'button',
            className: 'agm-defaults-refresh',
            onClick: refreshModels,
            disabled: refreshDisabled,
            'aria-busy': refreshBusy ? 'true' : 'false',
            'data-busy': refreshBusy ? 'true' : 'false',
            title: t('defaults.refreshHint'),
          }, [
            h('svg', {
              key: 'icon',
              className: 'agm-defaults-refresh-icon',
              width: 12,
              height: 12,
              viewBox: '0 0 16 16',
              fill: 'none',
              'aria-hidden': 'true',
            }, [
              h('path', { d: 'M13.5 8A5.5 5.5 0 1 1 11.89 4.11', stroke: 'currentColor', strokeWidth: '1.4', strokeLinecap: 'round' }),
              h('path', { d: 'M13.5 2.5V5.7H10.3', stroke: 'currentColor', strokeWidth: '1.4', strokeLinecap: 'round', strokeLinejoin: 'round' }),
            ]),
            h('span', { key: 'label', className: 'agm-defaults-refresh-label' }, t('defaults.refresh')),
          ]),
        ]),
        !open ? null : h('form', { key: 'form', className: 'agm-defaults-form', id: formId, onSubmit: submit }, body),
      ])
    }

    function MonitorSection({ monitorSessionId, t, surface, openInSidebar, canOpenInSidebar }) {
      const { snapshot, failure } = useMonitorPoll(monitorUrl('state', monitorSessionId))
      const rootRef = React.useRef(null)
      const defaultsExpandedRef = React.useRef(false)
      const revealFrameRef = React.useRef(0)
      const findPanelScroller = () => {
        const root = rootRef.current
        if (!root || typeof document === 'undefined' || typeof getComputedStyle !== 'function') return null
        if (typeof root.getAttribute !== 'function' || root.getAttribute('data-agm-surface') !== 'panel') return null
        let node = root.parentElement
        while (node && node !== document.body && node !== document.documentElement) {
          const style = getComputedStyle(node)
          if (style && /(auto|scroll|overlay)/.test(style.overflowY || '')) {
            return typeof node.tagName === 'string' && node.tagName.toLowerCase() === 'aside' ? node : null
          }
          node = node.parentElement
        }
        return null
      }
      const syncPanelMaxHeight = () => {
        const root = rootRef.current
        const scroller = findPanelScroller()
        if (!root || !scroller) return null
        const available = Math.floor(scroller.clientHeight - 8)
        if (available > 0 && root.style) root.style.maxHeight = available + 'px'
        return scroller
      }
      const revealPanel = () => {
        const root = rootRef.current
        if (!root) return
        const scroller = syncPanelMaxHeight()
        if (!scroller || !defaultsExpandedRef.current) return
        if (typeof root.getBoundingClientRect !== 'function' || typeof scroller.getBoundingClientRect !== 'function') return
        const viewportHeight = scroller.clientHeight
        const rootRect = root.getBoundingClientRect()
        if (!(viewportHeight > 0) || !(rootRect.height > 0)) return
        const viewRect = scroller.getBoundingClientRect()
        const viewTop = viewRect.top + (scroller.clientTop || 0)
        const viewBottom = viewTop + viewportHeight
        let delta = 0
        if (rootRect.height <= viewportHeight) {
          if (rootRect.bottom > viewBottom) delta = rootRect.bottom - viewBottom
          else if (rootRect.top < viewTop) delta = rootRect.top - viewTop
        } else {
          delta = rootRect.top - viewTop
        }
        if (Math.abs(delta) <= 0.5) return
        const maxScroll = Math.max(0, scroller.scrollHeight - viewportHeight)
        const target = Math.max(0, Math.min(maxScroll, scroller.scrollTop + delta))
        if (Math.abs(target - scroller.scrollTop) > 0.5) scroller.scrollTop = target
      }
      const scheduleReveal = () => {
        if (typeof requestAnimationFrame === 'function') {
          if (revealFrameRef.current && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(revealFrameRef.current)
          revealFrameRef.current = requestAnimationFrame(() => {
            revealFrameRef.current = 0
            revealPanel()
          })
        } else if (typeof setTimeout === 'function') {
          setTimeout(revealPanel, 0)
        }
      }
      const handleDefaultsOpenChange = (open) => {
        defaultsExpandedRef.current = open === true
        if (open) scheduleReveal()
      }
      React.useEffect(() => {
        const root = rootRef.current
        const cancelReveal = () => {
          if (revealFrameRef.current && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(revealFrameRef.current)
          revealFrameRef.current = 0
        }
        if (!root || typeof ResizeObserver !== 'function') return cancelReveal
        const scroller = syncPanelMaxHeight()
        if (!scroller) return cancelReveal
        const observer = new ResizeObserver(() => {
          scheduleReveal()
        })
        observer.observe(root)
        observer.observe(scroller)
        return () => {
          observer.disconnect()
          cancelReveal()
        }
      }, [])
      const runs = snapshot && Array.isArray(snapshot.runs) ? snapshot.runs : []
      const session = snapshot && snapshot.session ? snapshot.session : null
      let sessionWarning = null
      let sessionDetail = ''
      if (session && session.id) {
        if (!session.logFound) sessionWarning = t('meta.sessionMissing')
        else if (!session.promptCount && !runs.length) sessionDetail = t('meta.noDispatch')
        else if (session.promptCount) {
          sessionDetail = t('meta.sessionMatched', {
            prompts: session.promptCount,
            matched: session.matchedCount ?? runs.length,
          })
        } else sessionDetail = t('meta.sessionBound', { matched: session.matchedCount ?? runs.length })
      }
      const metaTooltip = snapshot ? [
        sessionDetail,
        snapshot.poll ? t('meta.polling', { count: snapshot.poll.pollCount }) : '',
      ].filter(Boolean).join(' · ') : ''
      const header = []
      if (snapshot) {
        header.push(h('span', { key: 'count', className: 'agm-meta-count' }, t('meta.count', { count: runs.length })))
        const updatedText = clock(snapshot.generatedAt)
        if (updatedText) {
          header.push(h('span', { key: 'sep', className: 'agm-meta-sep', 'aria-hidden': 'true' }, '·'))
          header.push(h('span', { key: 'updated', className: 'agm-meta-time' }, t('meta.updated', { time: updatedText })))
        }
      }
      const canOpenSidebar = typeof canOpenInSidebar === 'function' ? canOpenInSidebar() : Boolean(openInSidebar)
      return h('div', { className: 'agm-section', 'data-agm-section': '', 'data-agm-surface': surface || 'panel', ref: rootRef }, [
        h('style', { key: 'style' }, CSS),
        (canOpenSidebar || header.length) ? h('div', { className: 'agm-topbar', key: 'topbar' }, [
          header.length ? h('div', { className: 'agm-meta', key: 'meta', title: metaTooltip || undefined }, header) : null,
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
        h(DefaultsForm, { key: 'defaults', monitorSessionId, t, onOpenChange: handleDefaultsOpenChange }),
        ...monitorRunContent({ snapshot, runs, failure, sessionWarning, monitorSessionId, t, surface }),
      ])
    }
    function monitorUrl(endpoint, sessionId) {
      return '/antigravity-monitor/' + endpoint + (sessionId ? '?sessionId=' + encodeURIComponent(String(sessionId)) : '')
    }
    function useMonitorPoll(url, conversations = false) {
      const [result, setResult] = React.useState(null)
      React.useEffect(() => {
        if (!url) return
        let stopped = false
        let timer = null
        let delay = conversations ? 5000 : 1000
        const aborter = typeof AbortController === 'function' ? new AbortController() : null
        let loading = false
        let etag = ''
        let failed = false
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
            const fetchInit = { credentials: 'same-origin', cache: 'no-store' }
            if (aborter) fetchInit.signal = aborter.signal
            if (etag) fetchInit.headers = { 'if-none-match': etag }
            const response = await fetch(url, fetchInit)
            if (response.status === 304) {
              if (!stopped && failed) setResult(previous => ({ ...previous, failure: '' }))
              failed = false
              return
            }
            if (!response.ok) throw new Error('HTTP ' + response.status)
            const nextEtag = response.headers && typeof response.headers.get === 'function' ? (response.headers.get('etag') || '') : ''
            const data = await response.json()
            if (stopped) return
            etag = nextEtag
            failed = false
            setResult({ url, snapshot: data, failure: '' })
            if (conversations) {
              delay = data.conversations?.some(item => item.runningCount > 0) ? 2000 : 5000
            } else if (data.poll?.intervalMs) delay = Math.max(250, data.poll.intervalMs)
          } catch (error) {
            failed = true
            if (!stopped) setResult(previous => ({
              url,
              snapshot: previous?.url === url ? previous.snapshot : null,
              failure: String((error && error.message) || error),
            }))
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
          if (aborter) aborter.abort()
          if (timer) clearTimeout(timer)
          if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
            document.removeEventListener('visibilitychange', onVisibilityChange)
          }
        }
      }, [url, conversations])
      return result?.url === url ? result : { snapshot: null, failure: '' }
    }
    function monitorRunContent({ snapshot, runs, failure, sessionWarning, monitorSessionId, t, surface }) {
      return [
        sessionWarning ? h('div', { className: 'agm-note agm-session-note', 'data-kind': 'warn', key: 'session' }, sessionWarning) : null,
        failure ? h('div', { className: 'agm-error', key: 'failure' }, t('error.title', { message: failure })) : null,
        !snapshot && !failure ? h('div', { className: 'agm-loading-row', key: 'loading', role: 'status' }, [
          h('span', { className: 'agm-spinner', 'aria-hidden': 'true', key: 'spin' }),
          h('span', { className: 'agm-note', key: 'text' }, t('refresh.loading')),
        ]) : null,
        snapshot && runs.length === 0 ? h('div', { className: 'agm-empty', key: 'empty' }, [
          h('span', { className: 'agm-empty-icon', key: 'icon', 'aria-hidden': 'true' }, [
            h('svg', { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none' }, [
              h('rect', { x: '2', y: '3', width: '12', height: '10', rx: '2', stroke: 'currentColor', strokeWidth: '1.3' }),
              h('path', { d: 'M5 6.5L7 8L5 9.5M8.5 9.5H11', stroke: 'currentColor', strokeWidth: '1.3', strokeLinecap: 'round', strokeLinejoin: 'round' }),
            ]),
          ]),
          h('div', { className: 'agm-empty-title', key: 'title' }, t('empty.title')),
          h('div', { className: 'agm-note', 'data-kind': 'muted', key: 'hint' }, t('empty.hint')),
        ]) : null,
        runs.length ? h('ul', { key: 'runs', className: 'agm-runs-list' },
          runs.map(run => h(RunCard, { key: run.key, run, t, monitorSessionId, surface, snapshotTime: snapshot.generatedAt }))) : null,
        snapshot && snapshot.diagnostics && snapshot.diagnostics.length
          ? h('div', { className: 'agm-note', 'data-kind': 'muted', key: 'diag' }, snapshot.diagnostics.join(' | '))
          : null,
      ]
    }
    function MonitorSidebarTab({ monitorSessionId, t }) {
      return h(ConversationWorkspace, { key: monitorSessionId, monitorSessionId, t })
    }
    function conversationIcon(path) {
      return h('svg', {
        className: 'agm-conversation-icon', width: 15, height: 15, viewBox: '0 0 16 16',
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.35,
        strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
      }, h('path', { d: path }))
    }
    function conversationIdOfRun(run) {
      if (typeof run?.conversationId === 'string' && run.conversationId) return run.conversationId
      const harness = typeof run?.harness === 'string' && run.harness ? run.harness : 'unknown'
      const anchor = (typeof run?.externalId === 'string' && run.externalId) || run?.key || run?.id || ''
      return anchor ? harness + ':' + anchor : ''
    }
    function defaultConversationId(items, monitorSessionId) {
      if (!Array.isArray(items) || items.length === 0) return ''
      const mine = items.filter(item => item.sessionId === monitorSessionId)
      if (mine.length === 0) return items[0]?.conversationId || ''
      let best = mine[0]
      for (const item of mine) if ((item.updatedAt || 0) > (best.updatedAt || 0)) best = item
      return best?.conversationId || ''
    }
    function ConversationList({ conversations, failure, loading, selectedId, currentId, onSelect, t }) {
      const [search, setSearch] = React.useState('')
      const query = search.trim().toLowerCase()
      const groups = new Map()
      let count = 0
      for (const item of conversations) {
        const folder = item.workspace || ''
        const label = item.parentWorkspace || folder || t('conversations.noWorkspace')
        const groupKey = item.parentWorkspace
          ? 'workspace:' + (item.parentWorkspaceId || item.parentWorkspace)
          : 'folder:' + label
        const title = item.title || t('conversations.untitled')
        if (query && !title.toLowerCase().includes(query) && !label.toLowerCase().includes(query)
          && !folder.toLowerCase().includes(query)) continue
        if (!groups.has(groupKey)) groups.set(groupKey, { key: groupKey, label, entries: [] })
        groups.get(groupKey).entries.push({ ...item, title })
        count += 1
      }
      const selectedItem = conversations.find(item => item.conversationId === selectedId)
      const currentItems = conversations.filter(item => item.sessionId === currentId)
      const showCurrentLink = Boolean(currentId) && currentItems.length > 0
        && Boolean(selectedItem) && selectedItem.sessionId !== currentId
      return h('nav', { className: 'agm-conversation-nav', 'aria-label': t('conversations.title') },
        h('div', { className: 'agm-conversation-tools' },
          h('div', { className: 'agm-conversation-heading' },
            h('h2', null, t('conversations.title')),
            h('span', { className: 'agm-note', role: 'status' }, t('conversations.count', { count }))),
          h('label', { className: 'agm-conversation-search' },
            conversationIcon('M11 11l3 3M12 7a5 5 0 1 1-10 0 5 5 0 0 1 10 0Z'),
            h('input', {
              type: 'search', value: search, placeholder: t('conversations.search'),
              'aria-label': t('conversations.search'), onChange: event => setSearch(event.target.value),
            })),
          showCurrentLink
            ? h('button', {
              type: 'button', className: 'agm-sidebar-open agm-conversation-current-link',
              onClick: () => onSelect(defaultConversationId(currentItems, currentId)),
            }, t('conversations.current')) : null),
        h('div', { className: 'agm-conversation-scroll' },
          failure ? h('div', { className: 'agm-error', role: 'status' }, t('error.title', { message: failure })) : null,
          count === 0 && (!failure || query) ? h('p', { className: 'agm-note' }, t(loading
            ? 'refresh.loading'
            : query ? 'conversations.noResults' : 'conversations.empty')) : null,
          Array.from(groups.values(), group => h('section', { className: 'agm-conversation-group', key: group.key },
            h('h3', null,
              conversationIcon('M2 4h4l1.5 1.5H14v7H2z'),
              h('span', null, group.label),
              h('span', { 'aria-label': t('conversations.count', { count: group.entries.length }) }, group.entries.length)),
            h('ul', null, group.entries.map(item => {
              const model = [item.harness ? harnessName(item.harness) : '', item.model].filter(Boolean).join(' · ')
              const status = item.status ? t('status.' + item.status) : ''
              return h('li', { key: item.conversationId },
                h('button', {
                  type: 'button', className: 'agm-conversation-row',
                  'aria-current': item.conversationId === selectedId ? 'true' : undefined,
                  onClick: () => onSelect(item.conversationId),
                },
                h('span', { className: 'agm-conversation-title', title: item.title }, item.title),
                h('span', { className: 'agm-conversation-dot', role: 'img', 'aria-label': status, title: status, 'data-status': item.status }),
                h('span', { className: 'agm-conversation-meta' },
                  item.isCurrent ? h('span', { className: 'agm-conversation-badge' }, t('conversations.current')) : null,
                  item.worktree ? h('span', { className: 'agm-conversation-badge' }, t('conversations.worktree')) : null,
                  model ? h('span', { className: 'agm-conversation-model', title: model }, model) : null,
                  h('span', null, clock(item.updatedAt, true)),
                  h('span', null, t('conversations.runs', { count: item.runCount })))))
            }))))))
    }
    function fallbackConversations(sessionId, snapshot) {
      const runs = Array.isArray(snapshot?.runs) ? snapshot.runs : []
      if (!sessionId || !runs.length) return []
      const groups = new Map()
      for (const run of runs) {
        const conversationId = conversationIdOfRun(run)
        if (!conversationId) continue
        if (!groups.has(conversationId)) groups.set(conversationId, [])
        groups.get(conversationId).push(run)
      }
      const sessionCwd = snapshot.session?.cwd
      return Array.from(groups, ([conversationId, list]) => {
        const ordered = [...list].sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0))
        const first = ordered[0] || list[0]
        const latest = list.reduce((best, run) =>
          ((run.updatedAt || run.startedAt || 0) > (best.updatedAt || best.startedAt || 0) ? run : best), list[0])
        const runningCount = list.filter(run => run.status === 'running').length
        const cwd = first.cwd || sessionCwd
        const workspace = typeof cwd === 'string' ? cwd.split(/[\\/]+/).filter(Boolean).at(-1) : ''
        return {
          conversationId, sessionId, isCurrent: true,
          title: String(first.title || '').slice(0, 110),
          workspace: /^[A-Za-z]:$/.test(workspace || '') ? '' : (workspace || ''),
          worktree: first.workspace?.mode === 'worktree',
          harness: first.harness, model: first.model, effort: first.effort,
          updatedAt: latest.updatedAt || latest.startedAt || first.updatedAt || first.startedAt,
          runCount: list.length, runningCount,
          status: runningCount ? 'running' : (latest.status || first.status),
        }
      })
    }
    function ConversationRuns({ conversationId, sessionId, snapshot, failure, publishCurrent, t }) {
      React.useEffect(() => {
        if (snapshot && publishCurrent) publishCurrent(fallbackConversations(sessionId, snapshot))
      }, [sessionId, snapshot, publishCurrent])
      const all = Array.isArray(snapshot?.runs) ? snapshot.runs : []
      const runs = conversationId ? all.filter(run => conversationIdOfRun(run) === conversationId) : []
      return monitorRunContent({ snapshot, runs, failure, monitorSessionId: sessionId, t, surface: 'sidebar' })
    }
    function ConversationWorkspace({ monitorSessionId, t }) {
      const [selectedConversationId, setSelectedConversationId] = React.useState('')
      const [view, setView] = React.useState('content')
      const [currentFallback, setCurrentFallback] = React.useState(null)
      const root = React.useRef(null)
      const scroller = React.useRef(null)
      const shouldFocus = React.useRef(false)
      const { snapshot, failure } = useMonitorPoll(monitorSessionId ? monitorUrl('conversations', monitorSessionId) : '', true)
      const conversations = Array.isArray(snapshot?.conversations) ? snapshot.conversations : []
      const fallbackItems = Array.isArray(currentFallback) ? currentFallback : []
      const currentWorkspace = snapshot?.currentWorkspace
      const extraFallback = fallbackItems
        .filter(item => !conversations.some(entry => entry.conversationId === item.conversationId))
        .map(item => currentWorkspace && !item.parentWorkspace
          ? { ...item, parentWorkspace: currentWorkspace.title, parentWorkspaceId: currentWorkspace.id }
          : item)
      const items = extraFallback.length ? [...extraFallback, ...conversations] : conversations
      const chosen = items.find(item => item.conversationId === selectedConversationId) || null
      const defaultPick = defaultConversationId(items, monitorSessionId)
      const selected = chosen || items.find(item => item.conversationId === defaultPick) || null
      const selectedId = selected ? selected.conversationId : ''
      const selectedIsCurrent = Boolean(selected && selected.sessionId === monitorSessionId)
      const stateSessionId = selected?.sessionId || monitorSessionId
      const { snapshot: stateSnapshot, failure: stateFailure } = useMonitorPoll(stateSessionId ? monitorUrl('state', stateSessionId) : '')
      const stateRuns = Array.isArray(stateSnapshot?.runs) ? stateSnapshot.runs : []
      const conversationRuns = selectedId ? stateRuns.filter(run => conversationIdOfRun(run) === selectedId) : []
      React.useEffect(() => {
        if (!shouldFocus.current) return
        shouldFocus.current = false
        const selector = view === 'list' ? '.agm-conversation-search input' : '.agm-conversation-header h2'
        root.current?.querySelector(selector)?.focus({ preventScroll: true })
      }, [view])
      const select = conversationId => {
        if (view === 'list') shouldFocus.current = true
        if (selectedId !== conversationId && scroller.current) scroller.current.scrollTop = 0
        setSelectedConversationId(conversationId)
        setView('content')
      }
      return h('div', { className: 'agm-section agm-conversations', 'data-agm-section': '', 'data-agm-surface': 'workspace', ref: root },
        h('style', null, CSS),
        h('div', { className: 'agm-conversation-layout', 'data-view': view },
          h(ConversationList, {
            conversations: items, selectedId, currentId: monitorSessionId, onSelect: select, failure,
            loading: Boolean(monitorSessionId && !snapshot && !failure), t,
          }),
          h('section', { className: 'agm-conversation-main', 'aria-label': t('section.title') },
            h('header', { className: 'agm-conversation-header' },
              h('button', {
                type: 'button', className: 'agm-sidebar-open agm-conversation-back',
                onClick: () => { shouldFocus.current = true; setView('list') },
              }, conversationIcon('M7 3 2 8l5 5M2 8h12'), t('conversations.back')),
              h('h2', { tabIndex: -1 }, selected?.title || selected?.workspace || t(selectedIsCurrent ? 'conversations.current' : 'conversations.untitled')),
              h('div', { className: 'agm-conversation-info agm-note' },
                selectedIsCurrent && (selected?.title || selected?.workspace)
                  ? h('span', { className: 'agm-conversation-badge' }, t('conversations.current')) : null,
                selected?.harness ? h('span', { className: 'agm-conversation-harness' }, harnessName(selected.harness)) : null,
                selected?.model ? h('span', { className: 'agm-conversation-model' }, selected.model) : null,
                selected?.workspace ? h('span', null, selected.workspace) : null,
                selected ? h('span', null, t('conversations.runs', { count: selected.runCount })) : null,
                selected?.updatedAt ? h('span', null, clock(selected.updatedAt, true)) : null)),
            conversationContextNode(conversationRuns, t),
            h('div', { className: 'agm-conversation-scroll agm-conversation-pane', ref: scroller },
              h(DefaultsForm, { monitorSessionId, t }),
              snapshot || failure ? h(ConversationRuns, {
                key: selectedId || ('bootstrap:' + monitorSessionId),
                conversationId: selectedId,
                sessionId: selected ? selected.sessionId : monitorSessionId,
                snapshot: stateSnapshot,
                failure: stateFailure,
                publishCurrent: selected && selected.sessionId !== monitorSessionId ? null : setCurrentFallback,
                t,
              }) : monitorRunContent({ snapshot: null, runs: [], failure: null, monitorSessionId, t, surface: 'sidebar' })))))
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
