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
      'tab.description': '在右侧边栏标签页中监控本机的 Antigravity 与 Codex 运行',
      'sidebar.open': '在侧边栏打开',
      'sidebar.openHint': '在右侧边栏以标签页打开「外部运行」',
      'meta.updated': '更新于 {time}',
      'meta.count': '{count} 个运行',
      'meta.polling': '轮询 #{count}',
      'meta.sessionMissing': '未找到本会话日志，显示最近运行',
      'meta.noDispatch': '本会话还没有 subagent 调用',
      'meta.sessionMatched': '本会话匹配到 {matched} 个',
      'empty.title': '最近 {hours} 小时内没有运行记录',
      'empty.hint': '派发 subagent_antigravity 或 subagent_codex 后会出现在这里。',
      'status.running': '运行中',
      'status.done': '已完成',
      'status.failed': '失败',
      'matched': '本会话',
      'lastStep': '最后一步',
      'tokens.input': '输入 {n}',
      'tokens.cache': '缓存 {n}',
      'tokens.output': '输出 {n}',
      'tokens.total': '合计 {n}',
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
      'launch.title': '使用外部 agent',
      'launch.harness': '外部 agent',
      'launch.model': '模型',
      'launch.effort': '思考强度',
      'launch.permission': '权限',
      'launch.permission.readonly': '只读',
      'launch.permission.allow': '允许写文件和命令',
      'launch.prompt': '任务',
      'launch.promptPlaceholder': '输入要交给外部 agent 的任务…',
      'launch.submit': '启动',
      'launch.starting': '启动中…',
      'launch.optionsLoading': '正在探测模型选项…',
      'launch.optionsFailed': '模型选项加载失败。',
      'launch.retry': '重试',
      'launch.success': '已启动 {harness}：{model} · 思考强度 {effort}',
      'launch.noSession': '当前会话尚未识别，暂时无法派单。',
      'launch.error.invalidBody': '请求无效。',
      'launch.error.invalidSession': '会话标识无效。',
      'launch.error.invalidHarness': '外部 agent 无效。',
      'launch.error.invalidModel': '模型无效，请重新选择。',
      'launch.error.invalidEffort': '思考强度无效，请重新选择。',
      'launch.error.invalidPermission': '权限选项无效。',
      'launch.error.emptyPrompt': '任务不能为空。',
      'launch.error.promptTooLong': '任务过长（最多 {max} 个字符）。',
      'launch.error.tooManyRuns': '同时运行的外部 agent 已达 {max} 个。',
      'launch.error.sessionNotFound': '无法定位当前会话的工作目录。',
      'launch.error.forbidden': '没有权限。',
      'launch.error.invalidJson': '请求格式无效。',
      'launch.error.bodyTooLarge': '请求过大。',
      'launch.error.launchFailed': '启动失败。',
      'launch.error.unavailable': '插件正在关闭，请稍后重试。',
      'launch.error.sessionMissing': '当前会话尚未识别，无法派单。',
      'launch.error.network': '网络错误。',
      'launch.error.generic': '启动失败（HTTP {status}）。',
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
      'run.error.unknown': '外部 agent 运行失败。',
    }
    const en = {
      'section.title': 'External runs',
      'tab.title': 'External runs',
      'tab.description': 'Monitor local Antigravity and Codex runs in a right sidebar tab',
      'sidebar.open': 'Open in sidebar',
      'sidebar.openHint': 'Open External runs as a right sidebar tab',
      'meta.updated': 'Updated {time}',
      'meta.count': '{count} runs',
      'meta.polling': 'Poll #{count}',
      'meta.sessionMissing': 'Session log not found; showing recent runs',
      'meta.noDispatch': 'No subagent calls in this session yet',
      'meta.sessionMatched': '{matched} matched to this session',
      'empty.title': 'No runs in the last {hours} hours',
      'empty.hint': 'Runs appear here after dispatching subagent_antigravity or subagent_codex.',
      'status.running': 'Running',
      'status.done': 'Done',
      'status.failed': 'Failed',
      'matched': 'This session',
      'lastStep': 'Last step',
      'tokens.input': 'in {n}',
      'tokens.cache': 'cache {n}',
      'tokens.output': 'out {n}',
      'tokens.total': 'total {n}',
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
      'launch.title': 'Use an external agent',
      'launch.harness': 'External agent',
      'launch.model': 'Model',
      'launch.effort': 'Effort',
      'launch.permission': 'Permission',
      'launch.permission.readonly': 'Read-only',
      'launch.permission.allow': 'Allow writing files and commands',
      'launch.prompt': 'Task',
      'launch.promptPlaceholder': 'Describe the task for the external agent…',
      'launch.submit': 'Start',
      'launch.starting': 'Starting…',
      'launch.optionsLoading': 'Detecting available models…',
      'launch.optionsFailed': 'Could not load model choices.',
      'launch.retry': 'Retry',
      'launch.success': 'Started {harness}: {model} · effort {effort}',
      'launch.noSession': 'This session is not identified yet, so it cannot launch a run.',
      'launch.error.invalidBody': 'Invalid request.',
      'launch.error.invalidSession': 'Invalid session id.',
      'launch.error.invalidHarness': 'Invalid external agent.',
      'launch.error.invalidModel': 'Invalid model. Choose another.',
      'launch.error.invalidEffort': 'Invalid effort. Choose another.',
      'launch.error.invalidPermission': 'Invalid permission choice.',
      'launch.error.emptyPrompt': 'The task cannot be empty.',
      'launch.error.promptTooLong': 'The task is too long (at most {max} characters).',
      'launch.error.tooManyRuns': '{max} external agents are already running.',
      'launch.error.sessionNotFound': 'Could not resolve this session working directory.',
      'launch.error.forbidden': 'Permission denied.',
      'launch.error.invalidJson': 'Malformed request.',
      'launch.error.bodyTooLarge': 'Request is too large.',
      'launch.error.launchFailed': 'Could not start the run.',
      'launch.error.unavailable': 'The plugin is unloading. Try again shortly.',
      'launch.error.sessionMissing': 'This session is not identified yet, so it cannot launch a run.',
      'launch.error.network': 'Network error.',
      'launch.error.generic': 'Could not start the run (HTTP {status}).',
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
      'run.error.unknown': 'The external agent run failed.',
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
.agm-match { padding: 0 6px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 999px; color: var(--dsw-alias-brand-primary); font-size: 10px; }
.agm-model { color: var(--dsw-alias-label-secondary); font-size: 11px; overflow-wrap: anywhere; }
.agm-head-summary { color: var(--dsw-alias-label-tertiary); font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
.agm-body { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.agm-body[hidden] { display: none; }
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
.agm-launch { display: flex; flex-direction: column; gap: 6px; }
.agm-launch-toggle { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 10px; border: 1px dashed var(--dsw-alias-border-l2); border-radius: 10px; background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-weight: 600; cursor: pointer; text-align: left; }
.agm-launch-toggle[aria-expanded='true'] { border-style: solid; }
.agm-launch-toggle:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.agm-launch-form { display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); }
.agm-field { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.agm-field-label { color: var(--dsw-alias-label-tertiary); font-size: 11px; }
.agm-select, .agm-textarea { width: 100%; box-sizing: border-box; padding: 4px 6px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 6px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; }
.agm-textarea { resize: vertical; min-height: 54px; }
.agm-launch-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.agm-launch-submit { padding: 4px 12px; border: 1px solid var(--dsw-alias-brand-primary); border-radius: 6px; background: transparent; color: var(--dsw-alias-brand-primary); font: inherit; font-weight: 600; cursor: pointer; }
.agm-launch-submit:disabled { opacity: 0.5; cursor: default; }
.agm-launch-submit:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.agm-link-button { padding: 0; border: 0; background: transparent; color: var(--dsw-alias-brand-primary); font: inherit; cursor: pointer; text-decoration: underline; }
.agm-section-actions { display: flex; justify-content: flex-end; }
.agm-sidebar-open { padding: 2px 8px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 6px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 11px; cursor: pointer; }
.agm-sidebar-open:hover { color: var(--dsw-alias-label-primary); border-color: var(--dsw-alias-border-l3); }
.agm-sidebar-open:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.agm-section[data-agm-surface='sidebar'] { height: 100%; min-height: 0; box-sizing: border-box; overflow-y: auto; overflow-x: hidden; padding: 12px 14px 18px; gap: 10px; }
`
    const LAUNCH_ERROR_CODES = [
      'invalidBody', 'invalidSession', 'invalidHarness', 'invalidModel', 'invalidEffort',
      'invalidPermission', 'emptyPrompt', 'promptTooLong', 'tooManyRuns', 'sessionNotFound',
      'forbidden', 'invalidJson', 'bodyTooLarge', 'launchFailed', 'unavailable',
      'sessionMissing', 'network',
    ]
    const RUN_ERROR_CODES = ['spawn', 'protocol', 'timeout', 'stopped', 'turnFailed', 'options', 'cancelled', 'unknown']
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
    function pickModelChoice(harnessOptions, currentId) {
      const models = harnessOptions && Array.isArray(harnessOptions.models) ? harnessOptions.models : []
      if (!models.length) return { model: '', effort: '' }
      const chosen = models.find(model => model.id === currentId)
        || models.find(model => model.id === harnessOptions.defaultModel)
        || models[0]
      const efforts = Array.isArray(chosen.efforts) ? chosen.efforts : []
      const preferred = chosen.defaultEffort || harnessOptions.defaultEffort
      const effort = preferred && efforts.some(item => item.id === preferred) ? preferred : (efforts[0] ? efforts[0].id : '')
      return { model: chosen.id, effort }
    }
    function launchErrorText(t, failure) {
      if (!failure) return ''
      if (failure.code && LAUNCH_ERROR_CODES.includes(failure.code)) {
        return t('launch.error.' + failure.code, { max: 20000, maxRuns: 4 })
      }
      return t('launch.error.generic', { status: failure.status || '' })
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
    function RunCard({ run, t }) {
      const tokens = run.tokens || { input: 0, cacheRead: 0, output: 0, total: 0 }
      const steps = run.steps || []
      const status = run.status || 'done'
      const [open, setOpen] = React.useState(status === 'running')
      const touched = React.useRef(false)
      const previousStatus = React.useRef(status)
      const bodyId = 'agm-run-' + String(run.key || '').replace(/[^A-Za-z0-9_-]/g, '-')
      React.useEffect(() => {
        if (previousStatus.current === 'running' && status !== 'running' && !touched.current) setOpen(false)
        previousStatus.current = status
      }, [status])
      const toggle = () => {
        touched.current = true
        setOpen(!open)
      }
      const modelText = runModelText(t, run)
      const summary = lastStepText(t, run)
      const errorText = runErrorText(t, run)
      const last = run.lastStep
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
            run.matched ? h('span', { className: 'agm-match' }, t('matched')) : null,
            h('span', { className: 'agm-status', 'data-status': status }, t('status.' + status)),
            h('span', { className: 'agm-caret', 'aria-hidden': 'true' }, open ? '▾' : '▸'),
          ]),
          modelText ? h('span', { className: 'agm-model', key: 'model', title: run.model || '' }, modelText) : null,
          !open && summary ? h('span', { className: 'agm-head-summary', key: 'summary' }, summary) : null,
        ]),
        h('div', { className: 'agm-body', key: 'body', id: bodyId, hidden: !open }, [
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
    function LaunchForm({ monitorSessionId, t }) {
      const formId = 'agm-launch-form'
      const [open, setOpen] = React.useState(false)
      const [options, setOptions] = React.useState(null)
      const [loadingOptions, setLoadingOptions] = React.useState(false)
      const [optionsFailed, setOptionsFailed] = React.useState(false)
      const [harness, setHarness] = React.useState('antigravity')
      const [model, setModel] = React.useState('')
      const [effort, setEffort] = React.useState('')
      const [permission, setPermission] = React.useState('readonly')
      const [prompt, setPrompt] = React.useState('')
      const [submitting, setSubmitting] = React.useState(false)
      const [notice, setNotice] = React.useState(null)
      const [failure, setFailure] = React.useState(null)
      const loadingRef = React.useRef(false)
      const loadOptions = async () => {
        if (loadingRef.current) return
        loadingRef.current = true
        setLoadingOptions(true)
        setOptionsFailed(false)
        try {
          const query = monitorSessionId ? '?sessionId=' + encodeURIComponent(String(monitorSessionId)) : ''
          const response = await fetch('/antigravity-monitor/options' + query, { credentials: 'same-origin', cache: 'no-store' })
          if (!response.ok) throw new Error('HTTP ' + response.status)
          const data = await response.json()
          const names = data && data.harnesses ? Object.keys(data.harnesses) : []
          const initialHarness = names.includes('antigravity') ? 'antigravity' : (names.includes('codex') ? 'codex' : 'antigravity')
          const picked = pickModelChoice(harnessOf(data, initialHarness), '')
          setOptions(data)
          setPermission(data && data.defaultPermission === 'allow' ? 'allow' : 'readonly')
          setHarness(initialHarness)
          setModel(picked.model)
          setEffort(picked.effort)
        } catch (error) {
          setOptionsFailed(true)
        } finally {
          loadingRef.current = false
          setLoadingOptions(false)
        }
      }
      const toggle = () => {
        const next = !open
        setOpen(next)
        if (next && !options && !loadingRef.current) loadOptions()
      }
      const changeHarness = (event) => {
        const next = event.target.value
        const picked = pickModelChoice(harnessOf(options, next), '')
        setHarness(next)
        setModel(picked.model)
        setEffort(picked.effort)
      }
      const changeModel = (event) => {
        const next = event.target.value
        const harnessOptions = harnessOf(options, harness)
        const picked = pickModelChoice(harnessOptions, next)
        setModel(next)
        setEffort(picked.effort)
      }
      const submit = async (event) => {
        event.preventDefault()
        if (submitting) return
        if (!monitorSessionId) {
          setFailure({ code: 'sessionMissing', status: 0 })
          return
        }
        if (!model || !effort || !prompt.trim()) return
        setSubmitting(true)
        setFailure(null)
        setNotice(null)
        try {
          const response = await fetch('/antigravity-monitor/launch', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId: String(monitorSessionId), harness, model, effort, permission, prompt }),
          })
          let data = null
          try { data = await response.json() } catch { data = null }
          if (!response.ok) {
            setFailure({ code: data && typeof data.error === 'string' ? data.error : '', status: response.status })
            return
          }
          setNotice({ harness, model, effort })
          setPrompt('')
        } catch (error) {
          setFailure({ code: 'network', status: 0 })
        } finally {
          setSubmitting(false)
        }
      }
      const harnessOptions = harnessOf(options, harness)
      const models = harnessOptions && Array.isArray(harnessOptions.models) ? harnessOptions.models : []
      const chosen = models.find(item => item.id === model) || null
      const efforts = chosen && Array.isArray(chosen.efforts) ? chosen.efforts : []
      const busy = loadingOptions || submitting
      const harnessNames = options && options.harnesses ? Object.keys(options.harnesses) : []
      const canSubmit = !busy && Boolean(monitorSessionId) && Boolean(model) && Boolean(effort) && Boolean(prompt.trim())
      return h('div', { className: 'agm-launch' }, [
        h('button', {
          key: 'toggle',
          type: 'button',
          className: 'agm-launch-toggle',
          'aria-expanded': open,
          'aria-controls': formId,
          onClick: toggle,
        }, [
          h('span', { key: 'label' }, t('launch.title')),
          h('span', { key: 'caret', 'aria-hidden': 'true' }, open ? '−' : '+'),
        ]),
        !open ? null : h('form', { key: 'form', className: 'agm-launch-form', id: formId, onSubmit: submit }, [
          loadingOptions ? h('div', { className: 'agm-note', key: 'loading' }, t('launch.optionsLoading')) : null,
          optionsFailed ? h('div', { className: 'agm-error', key: 'options-failed' }, [
            t('launch.optionsFailed'), ' ', 
            h('button', { type: 'button', className: 'agm-link-button', onClick: loadOptions, disabled: loadingOptions }, t('launch.retry')),
          ]) : null,
          h('label', { className: 'agm-field', key: 'harness' }, [
            h('span', { className: 'agm-field-label' }, t('launch.harness')),
            h('select', { className: 'agm-select', value: harness, onChange: changeHarness, disabled: busy || !harnessNames.length },
              harnessNames.map(name => h('option', { key: name, value: name }, harnessName(name)))),
          ]),
          h('label', { className: 'agm-field', key: 'model' }, [
            h('span', { className: 'agm-field-label' }, t('launch.model')),
            h('select', { className: 'agm-select', value: model, onChange: changeModel, disabled: busy || !models.length },
              models.map(item => h('option', { key: item.id, value: item.id }, item.name || item.id))),
          ]),
          h('label', { className: 'agm-field', key: 'effort' }, [
            h('span', { className: 'agm-field-label' }, t('launch.effort')),
            h('select', { className: 'agm-select', value: effort, onChange: event => setEffort(event.target.value), disabled: busy || !efforts.length },
              efforts.map(item => h('option', { key: item.id, value: item.id }, item.name && item.name !== item.id ? item.name + ' (' + item.id + ')' : item.id))),
          ]),
          h('label', { className: 'agm-field', key: 'permission' }, [
            h('span', { className: 'agm-field-label' }, t('launch.permission')),
            h('select', { className: 'agm-select', value: permission, onChange: event => setPermission(event.target.value), disabled: busy }, [
              h('option', { key: 'readonly', value: 'readonly' }, t('launch.permission.readonly')),
              h('option', { key: 'allow', value: 'allow' }, t('launch.permission.allow')),
            ]),
          ]),
          h('label', { className: 'agm-field', key: 'prompt' }, [
            h('span', { className: 'agm-field-label' }, t('launch.prompt')),
            h('textarea', {
              className: 'agm-textarea',
              value: prompt,
              onChange: event => setPrompt(event.target.value),
              rows: 3,
              maxLength: 20000,
              placeholder: t('launch.promptPlaceholder'),
              disabled: busy,
            }),
          ]),
          !monitorSessionId ? h('div', { className: 'agm-note', key: 'no-session' }, t('launch.noSession')) : null,
          h('div', { className: 'agm-launch-actions', key: 'actions' }, [
            h('button', { type: 'submit', className: 'agm-launch-submit', disabled: !canSubmit },
              submitting ? t('launch.starting') : t('launch.submit')),
            notice ? h('div', { className: 'agm-note', key: 'notice' },
              t('launch.success', { harness: harnessName(notice.harness), model: notice.model, effort: notice.effort })) : null,
          ]),
          failure ? h('div', { className: 'agm-error', key: 'failure' }, launchErrorText(t, failure)) : null,
        ]),
      ])
    }
    function MonitorSection({ monitorSessionId, t, surface, openInSidebar, canOpenInSidebar }) {
      const [snapshot, setSnapshot] = React.useState(null)
      const [failure, setFailure] = React.useState('')
      React.useEffect(() => {
        let stopped = false
        let timer = null
        let delay = 1000
        const load = async () => {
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
          }
          if (!stopped) timer = setTimeout(load, delay)
        }
        load()
        return () => { stopped = true; if (timer) clearTimeout(timer) }
      }, [monitorSessionId])
      const header = []
      if (snapshot) {
        header.push(h('span', { key: 'updated' }, t('meta.updated', { time: clock(snapshot.generatedAt) })))
        header.push(h('span', { key: 'count' }, [
          t('meta.count', { count: (snapshot.runs || []).length }),
          snapshot.poll ? ' · ' + t('meta.polling', { count: snapshot.poll.pollCount }) : '',
        ].join('')))
      }
      const session = snapshot && snapshot.session ? snapshot.session : null
      let sessionNote = null
      if (session && session.id) {
        if (!session.logFound) sessionNote = t('meta.sessionMissing')
        else if (!session.promptCount) sessionNote = t('meta.noDispatch')
        else sessionNote = t('meta.sessionMatched', { matched: session.matchedCount })
      }
      const runs = snapshot && Array.isArray(snapshot.runs) ? snapshot.runs : []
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
        h(LaunchForm, { key: 'launch', monitorSessionId, t }),
        sessionNote ? h('div', { className: 'agm-note', key: 'session' }, sessionNote) : null,
        failure ? h('div', { className: 'agm-error', key: 'failure' }, t('error.title', { message: failure })) : null,
        !snapshot && !failure ? h('div', { className: 'agm-note', key: 'loading' }, t('refresh.loading')) : null,
        snapshot && runs.length === 0 ? h('div', { className: 'agm-empty', key: 'empty' }, [
          h('div', { className: 'agm-empty-title', key: 'title' }, t('empty.title', { hours: snapshot.limits ? snapshot.limits.lookbackHours : '' })),
          h('div', { className: 'agm-note', key: 'hint' }, t('empty.hint')),
        ]) : null,
        runs.length ? h('ul', { key: 'runs', style: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '8px' } },
          runs.map(run => h(RunCard, { key: run.key, run, t }))) : null,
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
