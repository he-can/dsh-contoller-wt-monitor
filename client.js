window.__ModuleLoader__.load({
  id: '@local/antigravity-monitor',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'antigravityMonitor'
    const zh = {
      'section.title': '外部运行',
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
    }
    const en = {
      'section.title': 'External runs',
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
.agm-harness { padding: 1px 6px; border-radius: 999px; background: var(--dsw-alias-bg-layer-3); color: var(--dsw-alias-label-secondary); font-size: 10px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; }
.agm-id { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: var(--dsw-alias-label-secondary); }
.agm-status { margin-left: auto; font-size: 11px; font-weight: 600; }
.agm-status[data-status='running'] { color: var(--dsw-alias-state-business-primary); }
.agm-status[data-status='done'] { color: var(--dsw-alias-state-success-primary); }
.agm-status[data-status='failed'] { color: var(--dsw-alias-state-error-primary); }
.agm-match { padding: 0 6px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 999px; color: var(--dsw-alias-brand-primary); font-size: 10px; }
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
`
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
      return h('li', { className: 'agm-card', 'data-status': status, 'data-harness': run.harness }, [
        h('div', { className: 'agm-head' }, [
          h('span', { className: 'agm-harness' }, run.harness === 'antigravity' ? 'Antigravity' : 'Codex'),
          h('span', { className: 'agm-id' }, run.shortId),
          run.matched ? h('span', { className: 'agm-match' }, t('matched')) : null,
          h('span', { className: 'agm-status', 'data-status': status }, t('status.' + status)),
        ]),
        h('div', { className: 'agm-title' }, run.title || t('untitled')),
        h('div', { className: 'agm-line' }, [
          h('span', { className: 'agm-label' }, t('lastStep') + ': '),
          lastStepText(t, run),
        ]),
        h('div', { className: 'agm-usage' }, [
          run.model ? run.model + ' · ' : '',
          t('tokens.input', { n: number(tokens.input) }), ' · ',
          t('tokens.cache', { n: number(tokens.cacheRead) }), ' · ',
          t('tokens.output', { n: number(tokens.output) }), ' · ',
          t('tokens.total', { n: number(tokens.total) }),
          ' · ', clock(run.updatedAt, true),
        ].join('')),
        run.error ? h('div', { className: 'agm-error' }, run.error) : null,
        steps.length > 0 ? h('ol', { className: 'agm-steps' }, [
          run.stepCount > steps.length
            ? h('li', { className: 'agm-steps-hint', key: 'hint' }, t('step.showing', { shown: steps.length, total: run.stepCount }))
            : null,
          ...steps.map((step, index) => h(StepItem, { key: step.index + '-' + index, step, t })),
        ]) : null,
      ])
    }
    function MonitorSection({ monitorSessionId, t }) {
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
      return h('div', { className: 'agm-section', 'data-agm-section': '' }, [
        h('style', { key: 'style' }, CSS),
        header.length ? h('div', { className: 'agm-meta', key: 'meta' }, header) : null,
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
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'antigravity-monitor: dictionaries')
        const t = ctx.locale.bind(NS)
        ctx.slots.inject('conversation.session.panel.section', () => ctx.slots.register({
          name: 'conversation.session.panel.section',
          id: 'external-runs',
          order: 500,
          label: () => t('section.title'),
          locale: NS,
          inject: (sessionId) => ({ monitorSessionId: sessionId }),
        }, MonitorSection))
      },
    }
  },
})