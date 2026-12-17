import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'

const source = fs.readFileSync(path.join(import.meta.dirname, '..', 'client.js'), 'utf8')

const flush = async () => {
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))
}

function monitorSectionHarness({ hidden = false, withDocument = true, pollIntervalMs = 1000 } = {}) {
  const start = source.indexOf('    function MonitorSection(')
  const end = source.indexOf('    function MonitorSidebarTab(', start)
  assert.ok(start >= 0 && end > start, 'MonitorSection source found')
  const h = (type, props, ...children) => ({ type, props: props || {}, children })
  const timers = new Map()
  let nextTimer = 1
  const scheduled = []
  const listeners = new Map()
  const fakeSetTimeout = (handler, ms) => {
    const id = nextTimer++
    timers.set(id, { id, handler, ms })
    scheduled.push(ms)
    return id
  }
  const fakeClearTimeout = (id) => { timers.delete(id) }
  const document = withDocument ? {
    hidden,
    addEventListener(name, handler) {
      const list = listeners.get(name) || []
      list.push(handler)
      listeners.set(name, list)
    },
    removeEventListener(name, handler) {
      const list = listeners.get(name) || []
      const index = list.indexOf(handler)
      if (index >= 0) list.splice(index, 1)
    },
  } : undefined
  const emit = (name) => {
    for (const handler of [...(listeners.get(name) || [])]) handler()
  }
  const fetchCalls = []
  const fetchImpl = async (url) => {
    fetchCalls.push(url)
    return {
      ok: true,
      status: 200,
      json: async () => ({ runs: [], poll: { intervalMs: pollIntervalMs } }),
    }
  }
  let hookIndex = 0
  let effectIndex = 0
  const stateValues = []
  const refs = []
  const effects = []
  const React = {
    createElement: h,
    useState(initial) {
      const index = hookIndex++
      if (!(index in stateValues)) stateValues[index] = initial
      return [stateValues[index], (value) => {
        stateValues[index] = typeof value === 'function' ? value(stateValues[index]) : value
      }]
    },
    useRef(initial) {
      const index = hookIndex++
      if (!(index in refs)) refs[index] = { current: initial }
      return refs[index]
    },
    useEffect(effect, deps) {
      const index = effectIndex++
      const previous = effects[index]
      if (!previous || !deps || !previous.deps || deps.length !== previous.deps.length
        || deps.some((value, position) => !Object.is(value, previous.deps[position]))) {
        effects[index] = { deps, pending: effect, cleanup: previous ? previous.cleanup : null }
      }
    },
  }
  const context = vm.createContext({
    React, h, console, fetch: fetchImpl, setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout,
    document, CSS: '', clock: () => '00:00', DefaultsForm: () => null, RunCard: () => null,
  })
  vm.runInContext(source.slice(start, end) + '\n;globalThis.__MonitorSection = MonitorSection', context)
  const render = (monitorSessionId = 's1', surface = 'panel') => {
    hookIndex = 0
    effectIndex = 0
    const tree = context.__MonitorSection({ monitorSessionId, t: key => key, surface })
    for (const entry of effects) {
      if (!entry || !entry.pending) continue
      const pending = entry.pending
      entry.pending = null
      const cleanup = pending()
      if (typeof cleanup === 'function') entry.cleanup = cleanup
    }
    return tree
  }
  return {
    render,
    fetchCalls,
    scheduled,
    timers,
    emit,
    listeners,
    stateValues,
    setHidden(value) {
      if (document) document.hidden = value
      emit('visibilitychange')
    },
    nextTimer() {
      const entry = [...timers.values()][0]
      assert.ok(entry, 'a poll timer is pending')
      timers.delete(entry.id)
      entry.handler()
    },
    cleanup() {
      for (const entry of effects) {
        if (entry && typeof entry.cleanup === 'function') entry.cleanup()
      }
    },
  }
}

test('MonitorSection throttles polling while hidden and refreshes immediately when visible', async () => {
  const harness = monitorSectionHarness({ hidden: false, pollIntervalMs: 1000 })
  harness.render('s1')
  await flush()
  assert.deepEqual(harness.fetchCalls, ['/antigravity-monitor/state?sessionId=s1'])
  assert.equal(harness.timers.size, 1)
  assert.equal(harness.scheduled.at(-1), 1000)
  assert.equal(harness.listeners.get('visibilitychange').length, 1)

  harness.setHidden(true)
  assert.equal(harness.timers.size, 1)
  assert.equal(harness.scheduled.at(-1), 5000, 'hidden page defers the next poll to 5s')

  harness.nextTimer()
  await flush()
  assert.equal(harness.fetchCalls.length, 2)
  assert.equal(harness.scheduled.at(-1), 5000)

  harness.setHidden(false)
  await flush()
  assert.equal(harness.fetchCalls.length, 3, 'visible again refreshes immediately')
  assert.equal(harness.scheduled.at(-1), 1000, 'visible polling returns to 1s')
  harness.cleanup()
  assert.equal(harness.listeners.get('visibilitychange')?.length ?? 0, 0)
  assert.equal(harness.timers.size, 0)

  const idle = monitorSectionHarness({ hidden: false, pollIntervalMs: 1000 })
  idle.render('s1')
  await flush()
  assert.equal(idle.scheduled.at(-1), 1000)
  idle.setHidden(true)
  assert.equal(idle.scheduled.at(-1), 5000)
  idle.cleanup()
})

test('MonitorSection polling uses a hidden delay of at least five seconds when document.hidden is true', async () => {
  const harness = monitorSectionHarness({ hidden: true, pollIntervalMs: 1000 })
  harness.render('s1')
  await flush()
  assert.deepEqual(harness.fetchCalls, ['/antigravity-monitor/state?sessionId=s1'])
  assert.equal(harness.scheduled.at(-1), 5000, 'hidden page schedules the next poll at 5s')

  harness.nextTimer()
  await flush()
  assert.equal(harness.fetchCalls.length, 2)
  assert.equal(harness.scheduled.at(-1), 5000, 'still hidden keeps the throttled interval')

  harness.setHidden(false)
  await flush()
  assert.equal(harness.fetchCalls.length, 3, 'returning to visible refreshes immediately')
  assert.equal(harness.scheduled.at(-1), 1000, 'visible polling returns to the 1s interval')
  harness.cleanup()
})

test('MonitorSection keeps the normal interval without a document object', async () => {
  const harness = monitorSectionHarness({ withDocument: false, pollIntervalMs: 1000 })
  harness.render('s1')
  await flush()
  assert.equal(harness.fetchCalls.length, 1)
  assert.equal(harness.timers.size, 1)
  assert.equal(harness.scheduled.at(-1), 1000)
  harness.cleanup()
})

test('MonitorSection sends If-None-Match from ETag and skips json parsing on 304 Not Modified', async () => {
  const start = source.indexOf('    function MonitorSection(')
  const end = source.indexOf('    function MonitorSidebarTab(', start)
  const h = (type, props, ...children) => ({ type, props: props || {}, children })
  const calls = []
  let jsonCalls = 0
  let responseIndex = 0
  let timerHandler = null
  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    responseIndex += 1
    if (responseIndex === 1) {
      return {
        ok: true,
        status: 200,
        headers: { get: (k) => (k.toLowerCase() === 'etag' ? 'W/"1-1-0"' : null) },
        json: async () => { jsonCalls += 1; return { runs: [], poll: { intervalMs: 1000 } } },
      }
    }
    return {
      ok: false,
      status: 304,
      headers: { get: () => 'W/"1-1-0"' },
      json: async () => { jsonCalls += 1; throw new Error('json must not be called on 304') },
    }
  }
  let hookIndex = 0
  let effectIndex = 0
  const stateValues = []
  const effects = []
  let snapshotSets = 0
  const React = {
    createElement: h,
    useState(initial) {
      const index = hookIndex++
      if (!(index in stateValues)) stateValues[index] = initial
      return [stateValues[index], (value) => {
        if (index === 0) snapshotSets += 1
        stateValues[index] = typeof value === 'function' ? value(stateValues[index]) : value
      }]
    },
    useRef(initial) { return { current: initial } },
    useEffect(effect, deps) {
      const index = effectIndex++
      if (!effects[index]) effects[index] = { deps, pending: effect }
    },
  }
  const ctx = vm.createContext({
    React, h, console, fetch: fetchImpl,
    setTimeout: (fn) => { timerHandler = fn; return 1 },
    clearTimeout: () => {},
    document: undefined, CSS: '', clock: () => '00:00', DefaultsForm: () => null, RunCard: () => null,
  })
  vm.runInContext(source.slice(start, end) + '\n;globalThis.__MonitorSection = MonitorSection', ctx)
  ctx.__MonitorSection({ monitorSessionId: 's1', t: key => key, surface: 'panel' })
  const cleanup = effects[0].pending()
  await flush()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].init.headers, undefined)
  assert.equal(jsonCalls, 1)
  assert.equal(snapshotSets, 1)

  timerHandler()
  await flush()
  assert.equal(calls.length, 2)
  assert.equal(calls[1].init.headers['if-none-match'], 'W/"1-1-0"')
  assert.equal(jsonCalls, 1, '304 skips response.json()')
  assert.equal(snapshotSets, 1, '304 skips setSnapshot re-render')
  cleanup()
})

function runCardHarness(fetchImpl) {
  const start = source.indexOf('    const DEFAULTS_ERROR_CODES = [')
  const end = source.indexOf('    function DefaultsForm(', start)
  assert.ok(start >= 0 && end > start, 'RunCard source found')
  const h = (type, props, ...children) => ({ type, props: props || {}, children })
  let hookIndex = 0
  let effectIndex = 0
  const stateValues = []
  const refs = []
  const effects = []
  const React = {
    createElement: h,
    useState(initial) {
      const index = hookIndex++
      if (!(index in stateValues)) stateValues[index] = initial
      return [stateValues[index], (value) => {
        stateValues[index] = typeof value === 'function' ? value(stateValues[index]) : value
      }]
    },
    useRef(initial) {
      const index = hookIndex++
      if (!(index in refs)) refs[index] = { current: initial }
      return refs[index]
    },
    useEffect(effect, deps) {
      const index = effectIndex++
      const previous = effects[index]
      if (!previous || !deps || !previous.deps || deps.length !== previous.deps.length
        || deps.some((value, position) => !Object.is(value, previous.deps[position]))) {
        effects[index] = { deps, pending: effect }
      }
    },
  }
  const context = vm.createContext({ React, h, console, fetch: fetchImpl })
  vm.runInContext(source.slice(start, end) + '\n;globalThis.__RunCard = RunCard', context)
  const render = (run, t) => {
    hookIndex = 0
    effectIndex = 0
    const tree = context.__RunCard({ run, t, monitorSessionId: 'session-9' })
    for (const entry of effects) {
      if (!entry || !entry.pending) continue
      const pending = entry.pending
      entry.pending = null
      pending()
    }
    return tree
  }
  const findAll = (node, predicate, found = []) => {
    if (!node || typeof node !== 'object') return found
    if (Array.isArray(node)) {
      for (const item of node) findAll(item, predicate, found)
      return found
    }
    if (predicate(node)) found.push(node)
    findAll(node.children || [], predicate, found)
    return found
  }
  return { render, findAll, stateValues }
}

function clientDictionaries() {
  const zhStart = source.indexOf('const zh = {')
  const enStart = source.indexOf('const en = {')
  const cssStart = source.indexOf('const CSS = `')
  assert.ok(zhStart >= 0 && enStart > zhStart && cssStart > enStart, 'client dictionaries found')
  const context = vm.createContext({})
  const zh = vm.runInContext(source.slice(zhStart, enStart) + '\n;zh', context)
  const en = vm.runInContext(source.slice(enStart, cssStart) + '\n;en', context)
  return { zh, en }
}

function translate(dict) {
  return (key, vars) => {
    const template = Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : key
    return String(template).replace(/\{(\w+)\}/g, (match, name) => (
      vars && Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match
    ))
  }
}

function nodeText(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(nodeText).join('')
  if (typeof node === 'object') return nodeText(node.children || [])
  return ''
}

test('client dictionaries include the auto-compaction limit note in zh and en', () => {
  const { zh, en } = clientDictionaries()
  assert.match(zh['defaults.autoCompactNote'], /仅对 Codex 生效/)
  assert.match(zh['defaults.autoCompactNote'], /Antigravity/)
  assert.match(zh['defaults.autoCompactNote'], /只显示上下文占用/)
  assert.match(zh['defaults.autoCompactNote'], /0 表示禁用/)
  assert.match(zh['defaults.autoCompactNote'], /保存后对新启动的运行生效/)
  assert.match(en['defaults.autoCompactNote'], /only to Codex/)
  assert.match(en['defaults.autoCompactNote'], /Antigravity/)
  assert.match(en['defaults.autoCompactNote'], /default compaction threshold/)
  assert.match(en['defaults.autoCompactNote'], /0 disables/)
  assert.match(en['defaults.autoCompactNote'], /newly started runs/)
  assert.equal(zh['defaults.autoCompactThreshold'], '自动压缩阈值（token）')
  assert.equal(en['defaults.autoCompactThreshold'], 'Auto-compaction threshold (tokens)')
  assert.match(zh['defaults.error.invalidAutoCompactThreshold'], /0/)
  assert.match(zh['defaults.error.invalidAutoCompactThreshold'], /10000–10000000/)
  assert.match(en['defaults.error.invalidAutoCompactThreshold'], /0/)
  assert.match(en['defaults.error.invalidAutoCompactThreshold'], /10000 and 10000000/)
})

test('RunCard shows context usage with window, without window and hides it when missing in zh and en', () => {
  const harness = runCardHarness()
  const { zh, en } = clientDictionaries()
  assert.equal(zh['context.known'], '上下文 {used} / {window} ({percent}%)')
  assert.equal(zh['context.noWindow'], '上下文 {used}（窗口未知）')
  assert.equal(en['context.known'], 'Context {used} / {window} ({percent}%)')
  assert.equal(en['context.noWindow'], 'Context {used} (window unknown)')
  const format = value => Number(value || 0).toLocaleString()
  const base = { key: 'launch:l1', harness: 'antigravity', shortId: 'l1', status: 'running', title: 'Task', steps: [], tokens: {} }
  const contextNodes = tree => harness.findAll(tree, node => node.props && node.props['data-field'] === 'context')

  const withWindow = { ...base, context: { used: 6005, window: 380000, percent: 2 } }
  let nodes = contextNodes(harness.render(withWindow, translate(zh)))
  assert.equal(nodes.length, 1)
  assert.equal(nodeText(nodes[0]), '上下文 ' + format(6005) + ' / ' + format(380000) + ' (2%)')
  nodes = contextNodes(harness.render(withWindow, translate(en)))
  assert.equal(nodes.length, 1)
  assert.equal(nodeText(nodes[0]), 'Context ' + format(6005) + ' / ' + format(380000) + ' (2%)')

  const withWindowNoPercent = { ...base, context: { used: 500, window: 1000, percent: null } }
  nodes = contextNodes(harness.render(withWindowNoPercent, translate(en)))
  assert.equal(nodeText(nodes[0]), 'Context ' + format(500) + ' / ' + format(1000) + ' (50%)')

  const noWindow = { ...base, context: { used: 16629, window: null, percent: null } }
  nodes = contextNodes(harness.render(noWindow, translate(zh)))
  assert.equal(nodes.length, 1)
  assert.equal(nodeText(nodes[0]), '上下文 ' + format(16629) + '（窗口未知）')
  nodes = contextNodes(harness.render(noWindow, translate(en)))
  assert.equal(nodes.length, 1)
  assert.equal(nodeText(nodes[0]), 'Context ' + format(16629) + ' (window unknown)')

  for (const context of [undefined, null, {}, { used: null, window: null, percent: null }, { used: -1, window: 10, percent: null }]) {
    const tree = harness.render({ ...base, context }, translate(zh))
    assert.equal(contextNodes(tree).length, 0, JSON.stringify(context))
  }
})

test('RunCard renders context progress bar with clamped width and severity levels', () => {
  const harness = runCardHarness()
  const { zh } = clientDictionaries()
  const t = translate(zh)
  const base = { key: 'launch:l2', harness: 'codex', shortId: 'l2', status: 'running', title: 'Task', steps: [], tokens: {} }
  const fills = tree => harness.findAll(tree, node => node.props && node.props.className === 'agm-context-fill')

  let nodes = fills(harness.render({ ...base, context: { used: 38000, window: 380000, percent: 10 } }, t))
  assert.equal(nodes.length, 1)
  assert.equal(nodes[0].props['data-level'], 'normal')
  assert.equal(nodes[0].props.style.width, '10%')

  nodes = fills(harness.render({ ...base, context: { used: 280000, window: 380000, percent: 74 } }, t))
  assert.equal(nodes[0].props['data-level'], 'warn')
  assert.equal(nodes[0].props.style.width, '74%')

  nodes = fills(harness.render({ ...base, context: { used: 420000, window: 380000, percent: 111 } }, t))
  assert.equal(nodes[0].props['data-level'], 'high')
  assert.equal(nodes[0].props.style.width, '100%')

  nodes = fills(harness.render({ ...base, context: { used: 16629, window: null, percent: null } }, t))
  assert.equal(nodes.length, 0)
})

test('RunCard resets stopRequested when the run stops running', async () => {
  let resolveFetch
  const fetchImpl = () => new Promise(resolve => { resolveFetch = resolve })
  const harness = runCardHarness(fetchImpl)
  const t = key => ({
    'run.stop': 'Stop', 'run.stopping': 'Stopping', 'run.stopRequested': 'Stop requested',
    'status.running': 'running', 'tokens.input': '{n}', 'tokens.cache': '{n}', 'tokens.output': '{n}', 'tokens.total': '{n}',
  }[key] || key)
  const run = {
    key: 'launch:l1', harness: 'codex', shortId: 'l1', status: 'running', title: 'Task',
    launchId: 'l1', cancellable: true, steps: [], tokens: {},
  }
  let tree = harness.render(run, t)
  const stop = harness.findAll(tree, node => node.props && node.props.className === 'agm-stop')[0]
  assert.ok(stop)
  stop.props.onClick({ preventDefault() {}, stopPropagation() {} })
  resolveFetch({ ok: true, status: 200, json: async () => ({ ok: true }) })
  await flush()
  tree = harness.render(run, t)
  assert.ok(harness.findAll(tree, node => node.props && node.props.className === 'agm-note')
    .some(node => node.children.includes('Stop requested')))
  const stopRequestedIndex = 4
  assert.equal(harness.stateValues[stopRequestedIndex], true, 'stopRequested is set after a successful cancel request')

  harness.render({ ...run, status: 'failed', errorCode: 'cancelled', cancellable: false, launchId: undefined }, t)
  assert.equal(harness.stateValues[stopRequestedIndex], false, 'leaving running resets stopRequested')
})

test('client styles avoid hardcoded hex colors and use distinct non-clashing harness tokens', () => {
  const cssStart = source.indexOf('const CSS = `')
  const cssEnd = source.indexOf('`', cssStart + 13)
  const css = source.slice(cssStart, cssEnd)
  assert.equal(/#[0-9a-fA-F]{3,8}|%23[0-9a-fA-F]{3,8}|rgba?\(/.test(css), false, 'CSS has no hardcoded colors')
  assert.equal(source.includes('#1f2329'), false, 'SVG icons have no hardcoded dark fill')
  assert.equal(source.includes('#ffffff'), false, 'no hardcoded white fallback')
  assert.match(css, /--agm-ag:\s*var\(--dsw-alias-state-business-primary\)/)
  assert.match(css, /\.agm-context-fill\s*\{[^\n]*var\(--dsw-alias-state-business-primary\)/)
  assert.match(css, /\.agm-context-fill\[data-nonzero='true'\]\s*\{[^\n]*min-width:/)
  assert.match(css, /\.agm-defaults-grid\[data-layout='harness'\]\s*\{[^\n]*grid-template-columns:\s*minmax\(0,\s*1fr\)/)
  assert.equal(
    /\.agm-card\[data-harness='codex'\]\s+\.agm-harness[^\n]*state-success/.test(css),
    false,
    'Codex badge does not reuse success green',
  )
})

test('RunCard cleans AGENTS.md boilerplate titles, recovers real prompt, and allows expanding raw text', () => {
  const harness = runCardHarness()
  const { zh } = clientDictionaries()
  const t = translate(zh)
  const rawBoilerplate = '# AGENTS.md instructions for C:\\Users\\had\\Desktop\\project\\dsh-contoller <INSTRUCTIONS> # dsh-contoller 项目指令 - 本仓库是 DSH Desktop 插件…'

  const withoutRealStep = {
    key: 'codex:bp1', harness: 'codex', shortId: 'bp1', status: 'running',
    title: rawBoilerplate, steps: [], tokens: {},
  }
  let tree = harness.render(withoutRealStep, t)
  let titleNode = harness.findAll(tree, node => node.props && node.props.className === 'agm-title')[0]
  assert.ok(titleNode)
  assert.equal(titleNode.props['data-boilerplate'], 'true')
  assert.equal(titleNode.props.title, rawBoilerplate)
  assert.match(nodeText(titleNode), /AGENTS\.md/)
  assert.match(nodeText(titleNode), /dsh-contoller/)
  assert.equal(nodeText(titleNode).includes('<INSTRUCTIONS>'), false)

  const expandBtn = harness.findAll(titleNode, node => node.props && node.props.className === 'agm-expand-btn')[0]
  assert.ok(expandBtn)
  assert.equal(expandBtn.props['aria-expanded'], false)
  expandBtn.props.onClick()
  tree = harness.render(withoutRealStep, t)
  titleNode = harness.findAll(tree, node => node.props && node.props.className === 'agm-title')[0]
  assert.equal(nodeText(titleNode), rawBoilerplate)

  const harness2 = runCardHarness()
  const withRealStep = {
    key: 'codex:bp2', harness: 'codex', shortId: 'bp2', status: 'running',
    title: rawBoilerplate,
    steps: [
      { index: 0, kind: 'user', status: 'done', text: rawBoilerplate },
      { index: 1, kind: 'user', status: 'done', text: '修复侧边栏思考强度下拉截断问题' },
      { index: 2, kind: 'tool_call', status: 'done', tools: [{ name: 'read_file', args: 'client.js', status: 'done' }] },
    ],
    tokens: {},
  }
  const tree2 = harness2.render(withRealStep, t)
  const recoveredTitle = harness2.findAll(tree2, node => node.props && node.props.className === 'agm-title')[0]
  assert.equal(recoveredTitle.props['data-boilerplate'], undefined)
  assert.match(nodeText(recoveredTitle), /修复侧边栏思考强度下拉截断问题/)

  const stepElements = harness2.findAll(tree2, node => typeof node.type === 'function' && node.type.name === 'StepItem')
  assert.equal(stepElements.length, 3)
  assert.equal(stepElements[0].props.step.index, 2, 'newest step rendered first')
  assert.equal(stepElements[0].props.isLatest, true)
  assert.equal(stepElements[2].props.step.index, 0)
})

test('StepItem collapses boilerplate user steps and clamps/expands long text', () => {
  const start = source.indexOf('    const DEFAULTS_ERROR_CODES = [')
  const end = source.indexOf('    function DefaultsForm(', start)
  const h = (type, props, ...children) => ({ type, props: props || {}, children })
  let hookIndex = 0
  const stateValues = []
  const React = {
    createElement: h,
    useState(initial) {
      const index = hookIndex++
      if (!(index in stateValues)) stateValues[index] = initial
      return [stateValues[index], (value) => {
        stateValues[index] = typeof value === 'function' ? value(stateValues[index]) : value
      }]
    },
    useRef(initial) { return { current: initial } },
    useEffect() {},
  }
  const ctx = vm.createContext({ React, h, console, fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }) })
  vm.runInContext(source.slice(start, end) + '\n;globalThis.__StepItem = StepItem', ctx)
  const findAll = (node, predicate, found = []) => {
    if (!node || typeof node !== 'object') return found
    if (Array.isArray(node)) {
      for (const item of node) findAll(item, predicate, found)
      return found
    }
    if (predicate(node)) found.push(node)
    findAll(node.children || [], predicate, found)
    return found
  }
  const { zh } = clientDictionaries()
  const t = translate(zh)
  const raw = '# AGENTS.md instructions for C:\\Users\\had\\Desktop\\project\\dsh-contoller <INSTRUCTIONS> long body'
  const step = { index: 0, kind: 'user', status: 'done', at: Date.now(), text: raw }

  hookIndex = 0
  let tree = ctx.__StepItem({ step, t, isLatest: false })
  let textNode = findAll(tree, node => node.props && node.props.className === 'agm-text')[0]
  assert.equal(textNode.props['data-boilerplate'], 'true')
  assert.equal(textNode.props['data-clamped'], 'true')
  assert.equal(nodeText(textNode), 'dsh-contoller')
  assert.equal(findAll(tree, node => node.props && node.props.className === 'agm-prompt-tag').length, 1)

  const expandBtn = findAll(tree, node => node.props && node.props.className === 'agm-expand-btn')[0]
  expandBtn.props.onClick()
  hookIndex = 0
  tree = ctx.__StepItem({ step, t, isLatest: false })
  textNode = findAll(tree, node => node.props && node.props.className === 'agm-text')[0]
  assert.equal(textNode.props['data-clamped'], undefined)
  assert.equal(nodeText(textNode), raw)
})

test('RunCard highlights warning summaries, shows waiting state for zero-token runs, and marks tiny context bars nonzero', () => {
  const harness = runCardHarness()
  const { zh } = clientDictionaries()
  const t = translate(zh)

  const warnDone = {
    key: 'codex:w1', harness: 'codex', shortId: '6f4effbf', status: 'done',
    title: 'Check quota', summary: '⚠ FAILED_PRECONDITION (code 400): quota exhausted',
    steps: [], tokens: { input: 1200, cacheRead: 800, output: 150, total: 1350 },
    context: { used: 6116, window: 380000, percent: 2 },
    updatedAt: Date.now(),
  }
  let tree = harness.render(warnDone, t)
  const headSummary = harness.findAll(tree, node => node.props && node.props.className === 'agm-head-summary')[0]
  assert.equal(headSummary.props['data-tone'], 'warn')
  const expandedSummary = harness.findAll(tree, node => node.props && node.props.className === 'agm-summary')[0]
  assert.equal(expandedSummary.props['data-tone'], 'warn')
  const stats = harness.findAll(tree, node => node.props && node.props.className === 'agm-stats-grid')
  assert.equal(stats.length, 1)
  const fill = harness.findAll(tree, node => node.props && node.props.className === 'agm-context-fill')[0]
  assert.equal(fill.props.style.width, '2%')
  assert.equal(fill.props['data-nonzero'], 'true')

  const waitingHarness = runCardHarness()
  const earlyRunning = {
    key: 'ag:r1', harness: 'antigravity', shortId: 'r1', status: 'running',
    title: 'Run task', steps: [], tokens: { input: 0, cacheRead: 0, output: 0, total: 0 },
    context: { used: 0, window: 380000, percent: 0 },
  }
  const runningTree = waitingHarness.render(earlyRunning, t)
  assert.equal(waitingHarness.findAll(runningTree, node => node.props && node.props.className === 'agm-stats-grid').length, 0)
  assert.equal(waitingHarness.findAll(runningTree, node => node.props && node.props['data-state'] === 'waiting').length, 1)
  const zeroFill = waitingHarness.findAll(runningTree, node => node.props && node.props.className === 'agm-context-fill')[0]
  assert.equal(zeroFill.props['data-nonzero'], 'false')
})

test('DefaultsForm formats effort options cleanly, shows loading skeleton, and highlights inline identifiers', async () => {
  const start = source.indexOf('    const DEFAULTS_ERROR_CODES')
  const end = source.indexOf('    function MonitorSection(', start)
  const h = (type, props, ...children) => ({ type, props: props || {}, children })
  let hookIndex = 0
  let effectIndex = 0
  const stateValues = []
  const refs = []
  const effects = []
  const React = {
    createElement: h,
    useState(initial) {
      const index = hookIndex++
      if (!(index in stateValues)) stateValues[index] = initial
      return [stateValues[index], (value) => {
        stateValues[index] = typeof value === 'function' ? value(stateValues[index]) : value
      }]
    },
    useRef(initial) {
      const index = hookIndex++
      if (!(index in refs)) refs[index] = { current: initial }
      return refs[index]
    },
    useEffect(effect, deps) {
      const index = effectIndex++
      if (!effects[index]) effects[index] = { deps, pending: effect }
    },
  }
  let resolveOptions
  const fetchImpl = () => new Promise(resolve => { resolveOptions = resolve })
  const context = vm.createContext({ React, h, console, fetch: fetchImpl })
  vm.runInContext(source.slice(start, end) + '\n;globalThis.__DefaultsForm = DefaultsForm', context)
  const { zh } = clientDictionaries()
  const t = translate(zh)
  const render = () => {
    hookIndex = 0
    effectIndex = 0
    return context.__DefaultsForm({ monitorSessionId: 's1', t })
  }
  const findAll = (node, predicate, found = []) => {
    if (!node || typeof node !== 'object') return found
    if (Array.isArray(node)) {
      for (const item of node) findAll(item, predicate, found)
      return found
    }
    if (predicate(node)) found.push(node)
    findAll(node.children || [], predicate, found)
    return found
  }

  let tree = render()
  findAll(tree, node => node.props && node.props.className === 'agm-defaults-toggle')[0].props.onClick()
  tree = render()
  assert.equal(findAll(tree, node => node.props && node.props.className === 'agm-defaults-loading').length, 1)
  assert.equal(findAll(tree, node => node.props && node.props.className === 'agm-spinner').length, 1)

  resolveOptions({
    ok: true,
    status: 200,
    json: async () => ({
      defaultPermission: 'readonly',
      autoCompactThresholdTokens: 320000,
      harnesses: {
        antigravity: {
          source: 'live', defaultModel: 'g4', defaultEffort: 'medium',
          models: [{
            id: 'g4', name: 'Gemini 4', defaultEffort: 'medium',
            efforts: [
              { id: 'low', name: 'Low' },
              { id: 'medium', name: 'Medium' },
              { id: 'high', name: 'High (model default)' },
              { id: 'xhigh', name: 'Extra' },
            ],
          }],
        },
        codex: {
          source: 'live', defaultModel: 'c1', defaultEffort: 'high',
          models: [{ id: 'c1', name: 'c1', defaultEffort: 'high', efforts: [{ id: 'low' }, { id: 'high' }] }],
        },
      },
      defaults: {},
    }),
  })
  await flush()
  tree = render()

  const effortOptions = findAll(tree, node => node.type === 'option' && ['low', 'medium', 'high', 'xhigh'].includes(node.props.value))
  const labelsByValue = new Map()
  for (const opt of effortOptions) {
    if (!labelsByValue.has(opt.props.value)) labelsByValue.set(opt.props.value, nodeText(opt))
  }
  assert.equal(labelsByValue.get('low'), 'Low')
  assert.equal(labelsByValue.get('medium'), 'Medium')
  assert.equal(labelsByValue.get('high'), 'High (model default)')
  assert.equal(labelsByValue.get('xhigh'), 'Extra (xhigh)')

  const inlineCodes = findAll(tree, node => node.props && node.props.className === 'agm-inline-code').map(nodeText)
  assert.ok(inlineCodes.includes('agents.max_depth'))
  assert.ok(inlineCodes.includes('agy acp 1.5.31'))
})

test('MonitorSection consolidates polling and session stats into topbar tooltip and only warns when session log is missing', async () => {
  const start = source.indexOf('    function MonitorSection(')
  const end = source.indexOf('    function MonitorSidebarTab(', start)
  const h = (type, props, ...children) => ({ type, props: props || {}, children })
  const findAll = (node, predicate, found = []) => {
    if (!node || typeof node !== 'object') return found
    if (Array.isArray(node)) {
      for (const item of node) findAll(item, predicate, found)
      return found
    }
    if (predicate(node)) found.push(node)
    findAll(node.children || [], predicate, found)
    return found
  }
  const { zh } = clientDictionaries()
  const t = translate(zh)

  const runWithPayload = async (payload) => {
    let hookIndex = 0
    let effectIndex = 0
    const stateValues = []
    const effects = []
    const React = {
      createElement: h,
      useState(initial) {
        const index = hookIndex++
        if (!(index in stateValues)) stateValues[index] = initial
        return [stateValues[index], (value) => {
          stateValues[index] = typeof value === 'function' ? value(stateValues[index]) : value
        }]
      },
      useRef(initial) { return { current: initial } },
      useEffect(effect, deps) {
        const index = effectIndex++
        if (!effects[index]) effects[index] = { deps, pending: effect }
      },
    }
    const ctx = vm.createContext({
      React, h, console,
      fetch: async () => ({ ok: true, status: 200, headers: { get: () => '' }, json: async () => payload }),
      setTimeout: () => 1, clearTimeout: () => {},
      document: undefined, CSS: '', clock: () => '15:58:26', DefaultsForm: () => null, RunCard: () => null,
    })
    vm.runInContext(source.slice(start, end) + '\n;globalThis.__MonitorSection = MonitorSection', ctx)
    const render = () => {
      hookIndex = 0
      effectIndex = 0
      return ctx.__MonitorSection({ monitorSessionId: 's1', t, surface: 'panel', openInSidebar: () => {}, canOpenInSidebar: () => true })
    }
    render()
    const cleanup = effects[0].pending()
    await flush()
    const tree = render()
    if (typeof cleanup === 'function') cleanup()
    return tree
  }

  const matchedTree = await runWithPayload({
    generatedAt: Date.now(),
    runs: [{ key: 'r1' }, { key: 'r2' }],
    poll: { intervalMs: 1000, pollCount: 884 },
    session: { id: 's1', logFound: true, promptCount: 11, matchedCount: 2 },
  })
  const meta = findAll(matchedTree, node => node.props && node.props.className === 'agm-meta')[0]
  assert.ok(meta)
  assert.match(nodeText(meta), /本会话 2 个运行/)
  assert.match(nodeText(meta), /更新于 15:58:26/)
  assert.equal(nodeText(meta).includes('轮询 #884'), false, 'poll count demoted out of visible text')
  assert.match(meta.props.title, /轮询 #884/)
  assert.match(meta.props.title, /11 次外部 agent 调用/)
  assert.equal(findAll(matchedTree, node => node.props && typeof node.props.className === 'string' && node.props.className.includes('agm-session-note')).length, 0)

  const missingTree = await runWithPayload({
    generatedAt: Date.now(),
    runs: [],
    poll: { intervalMs: 1000, pollCount: 3 },
    session: { id: 's1', logFound: false, promptCount: 0, matchedCount: 0 },
  })
  const warnNotes = findAll(missingTree, node => node.props && typeof node.props.className === 'string' && node.props.className.includes('agm-session-note'))
  assert.equal(warnNotes.length, 1)
  assert.equal(warnNotes[0].props['data-kind'], 'warn')
  assert.match(nodeText(warnNotes[0]), /未找到本会话日志/)
})

function clientCssText() {
  const cssStart = source.indexOf('const CSS = `')
  const cssEnd = source.indexOf('`', cssStart + 13)
  assert.ok(cssStart >= 0 && cssEnd > cssStart + 13, 'client CSS literal found')
  return source.slice(cssStart + 13, cssEnd)
}

function cssRuleDeclarations(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(escaped + '\\s*\\{([^}]*)\\}').exec(css)
  assert.ok(match, 'CSS rule found: ' + selector)
  const declarations = {}
  for (const entry of match[1].split(';')) {
    const colon = entry.indexOf(':')
    if (colon < 0) continue
    declarations[entry.slice(0, colon).trim()] = entry.slice(colon + 1).trim()
  }
  return declarations
}

test('sidebar scroll surface keeps its constrained height, overflow contract and unshrunk flex children', () => {
  const css = clientCssText()
  const base = cssRuleDeclarations(css, '.agm-section')
  assert.equal(base.display, 'flex')
  assert.equal(base['flex-direction'], 'column')
  const defaults = cssRuleDeclarations(css, '.agm-defaults')
  assert.equal(defaults.overflow, 'hidden', 'the defaults card clips overflow, so flex shrinking would silently hide its fields')

  const sidebar = cssRuleDeclarations(css, ".agm-section[data-agm-surface='sidebar']")
  assert.equal(sidebar.height, '100%')
  assert.equal(sidebar['min-height'], '0')
  assert.equal(sidebar['overflow-y'], 'auto')
  assert.equal(sidebar['overflow-x'], 'hidden')
  assert.equal(sidebar['scrollbar-width'], 'thin')

  const children = cssRuleDeclarations(css, ".agm-section[data-agm-surface='sidebar'] > *")
  assert.equal(children['flex-shrink'], '0', 'sidebar children must keep their natural height so the section overflows and scrolls')
  assert.equal(/\.agm-section\[data-agm-surface='panel'\][^{]*\{[^}]*overflow-y\s*:\s*auto/.test(css), false, 'panel surface stays a normal block inside its host panel')
})

test('MonitorSidebarTab renders MonitorSection with the sidebar surface and the section root carries that surface marker', () => {
  const start = source.indexOf('    function MonitorSidebarTab(')
  const end = source.indexOf('    return {', start)
  assert.ok(start >= 0 && end > start, 'MonitorSidebarTab source found')
  const h = (type, props, ...children) => ({ type, props: props || {}, children })
  const context = vm.createContext({ h, MonitorSection: function MonitorSection() {} })
  vm.runInContext(source.slice(start, end) + '\n;globalThis.__MonitorSidebarTab = MonitorSidebarTab', context)
  const tabTree = context.__MonitorSidebarTab({ monitorSessionId: 's1', t: key => key })
  assert.equal(tabTree.type.name, 'MonitorSection')
  assert.equal(tabTree.props.surface, 'sidebar')
  assert.equal(tabTree.props.monitorSessionId, 's1')

  const harness = monitorSectionHarness()
  const sectionTree = harness.render('s1', 'sidebar')
  assert.equal(sectionTree.type, 'div')
  assert.equal(sectionTree.props.className, 'agm-section')
  assert.equal(sectionTree.props['data-agm-surface'], 'sidebar')
  assert.equal(sectionTree.props['data-agm-section'], '')
  harness.cleanup()
})

function findChromiumBrowser() {
  const local = process.env.LOCALAPPDATA
  const programFiles = process.env.ProgramFiles
  const programFilesX86 = process.env['ProgramFiles(x86)']
  const candidates = [
    process.env.AGM_TEST_BROWSER,
    programFiles && path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    programFilesX86 && path.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    local && path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    programFiles && path.join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    programFilesX86 && path.join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean)
  return candidates.find(candidate => {
    try { return fs.statSync(candidate).isFile() } catch { return false }
  }) || ''
}

function sidebarLayoutFixture() {
  const pluginCss = clientCssText()
  // Read-only copy of the DSH Desktop 0.3.0-rc.3 sidebar height chain:
  // dsh-client-ui-sidebar-right SidebarRight.module.css (.panel/.panelBody/.tabBody)
  // and dsh-client-ui-dockkit dockkit.module.css (.surface/.tabLayout/.tabCell/.tabHost/.pane/.tabHostHeader/.tabHostBody/.paneBody).
  const hostCss = `
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
:root {
  --dsw-radius-sm: 6px; --dsw-radius-md: 8px;
  --dsw-alias-state-business-primary: #1a6dff; --dsw-alias-state-business-tertiary: rgba(26,109,255,.12);
  --dsw-alias-state-success-primary: #14865a; --dsw-alias-state-success-tertiary: rgba(20,134,90,.12);
  --dsw-alias-state-error-primary: #d93025; --dsw-alias-state-warn-primary: #b46a00;
  --dsw-alias-state-warn-tertiary: rgba(180,106,0,.1); --dsw-alias-state-warn-label: #8a5200;
  --dsw-alias-state-focus-ring: #1a6dff; --dsw-alias-label-primary: #17191c;
  --dsw-alias-label-secondary: #4b525c; --dsw-alias-label-tertiary: #737b87;
  --dsw-alias-label-primary-foreground: #ffffff; --dsw-alias-border-l1: #e3e6eb;
  --dsw-alias-border-l2: #cfd4dc; --dsw-alias-border-l3: #adb5c0; --dsw-alias-border-l4: #98a1ae;
  --dsw-alias-bg-base: #ffffff; --dsw-alias-bg-layer-1: #ffffff;
  --dsw-alias-bg-layer-2: #f5f6f8; --dsw-alias-bg-layer-3: #eceef2;
  --dsw-alias-button-primary-fill: #17191c; --dsw-alias-button-primary-hover: #30343a;
  --dsw-alias-button-primary-label: #ffffff; --dsw-alias-button-floating-fill: transparent;
  --dsw-alias-interactive-bg-hover: #eef0f3; --dsw-alias-state-purple-primary: #9858e8;
  --dsw-alias-scrollbar-bg-l2: #c5cbd4; --dsw-alias-scrollbar-hover-l2: #9aa3b0;
  --dsw-font-family: "Segoe UI", "Microsoft YaHei", sans-serif; --dsw-font-mono: Consolas, monospace;
}
.host-app { position: relative; overflow: hidden; width: 1000px; height: 480px; }
.host-panel { position: absolute; top: 0; right: 0; bottom: 0; width: 313px; display: flex; flex-direction: column; min-width: 0; overflow: clip; background: #fff; }
.host-panel-body { display: flex; flex: auto; min-height: 0; }
.host-surface { display: flex; flex: auto; min-width: 0; min-height: 0; }
.host-tab-layout { display: grid; flex: auto; grid-template-rows: minmax(0, 1fr); min-width: 0; min-height: 0; }
.host-tab-cell { display: flex; min-width: 0; min-height: 0; }
.host-tab { display: flex; flex: auto; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden; }
.host-tab-header { flex: none; height: 38px; }
.host-tab-host-body { position: relative; flex: auto; min-width: 0; min-height: 0; overflow: auto; }
.host-tab-body { display: flex; flex-direction: column; height: 100%; min-height: 0; min-width: 0; overflow: hidden; }
`
  const option = value => '<option value="' + value + '">' + value + '</option>'
  const harnessRow = (name, model, effort, note) => `
    <div class="agm-defaults-row" data-harness="${name}">
      <div class="agm-defaults-harness">${name === 'antigravity' ? 'Antigravity' : 'Codex'}</div>
      <div class="agm-defaults-grid" data-layout="harness">
        <label class="agm-field"><span class="agm-field-label">默认模型</span><span class="agm-select-wrap"><select class="agm-select">${option(model)}</select></span></label>
        <label class="agm-field"><span class="agm-field-label">默认思考强度</span><span class="agm-select-wrap"><select class="agm-select">${option(effort)}</select></span></label>
        <label class="agm-field agm-field-inline"><span class="agm-field-label">权限</span><span class="agm-select-wrap"><select class="agm-select">${option('只读')}${option('允许')}</select></span></label>
      </div>
      <div class="agm-note" data-kind="muted">「允许」允许外部 agent 修改文件、执行命令；这是用户级设置，AI 不能通过工具参数更改。</div>
      <div class="agm-subagent">
        <label class="agm-checkbox"><input type="checkbox" checked><span>允许执行子代理</span></label>
        <div class="agm-defaults-grid">
          <label class="agm-field"><span class="agm-field-label">嵌套层数上限（0–8）</span><input type="number" class="agm-number" value="1"></label>
          <label class="agm-field"><span class="agm-field-label">同时运行上限（1–16）</span><input type="number" class="agm-number" value="2"></label>
        </div>
        <div class="agm-note" data-kind="callout">${note}</div>
      </div>
    </div>`
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>AGM sidebar layout regression</title>
<style>${hostCss}</style></head><body>
<div class="host-app" id="host-app">
  <div class="host-panel" id="host-panel">
    <div class="host-panel-body">
      <div class="host-surface">
        <div class="host-tab-layout" style="grid-template-columns: minmax(0, 1fr);">
          <div class="host-tab-cell" style="grid-column: 1; grid-row: 1;">
            <section class="host-tab" tabindex="-1" data-dockkit-pane="pane1">
              <div class="host-tab-header" data-dockkit-strip="pane1">外部运行 · 任务管理</div>
              <div class="host-tab-host-body" id="host-tab-host-body" data-dockkit-pane-body="">
                <div class="host-tab-body" id="host-tab-body" data-sidebar-right-tab="t1">
                  <div data-slot="sidebar.right.pane.tab" style="display: contents;">
                    <div class="agm-section" id="sidebar-section" data-agm-section="" data-agm-surface="sidebar">
                      <style>${pluginCss}</style>
                      <div class="agm-topbar"><div class="agm-meta"><span class="agm-meta-count">本会话 0 个运行</span><span class="agm-meta-sep">·</span><span class="agm-meta-time">更新于 17:18:28</span></div></div>
                      <div class="agm-defaults">
                        <button type="button" class="agm-defaults-toggle" aria-expanded="true"><span class="agm-defaults-toggle-title">默认模型</span></button>
                        <form class="agm-defaults-form" id="agm-defaults-form">
                          <div class="agm-note" data-kind="muted">AI 调用 <code class="agm-inline-code">run_external_agent</code> 时默认使用这里的模型、思考强度、权限与子代理限制；权限和子代理限制是用户级设置，AI 不能通过工具参数更改；对话中也可以让 AI 指定其他模型。</div>
                          <div class="agm-defaults-threshold">
                            <label class="agm-field"><span class="agm-field-label">自动压缩阈值（token）</span><input type="number" class="agm-number agm-threshold" value="320000"></label>
                            <div class="agm-note" data-kind="callout">自动压缩阈值：0 表示禁用；目前仅对 Codex 生效，Antigravity（<code class="agm-inline-code">agy acp 1.5.31</code>）忽略该阈值，只显示上下文占用并使用默认压缩阈值。保存后对新启动的运行生效。</div>
                          </div>
                          ${harnessRow('antigravity', 'Gemini 4 Neon', 'Medium', 'Antigravity 通过指令约束（软限制），不是硬性拦截。0 层 = 不能再启动子代理；1 层 = 子代理不能再启动子代理。')}
                          ${harnessRow('codex', 'GPT-5.4', 'High', 'Codex 通过启动配置硬性限制（agents.max_depth / max_concurrent_threads_per_session）。0 层 = 不能再启动子代理。')}
                          <div class="agm-defaults-actions"><button type="submit" class="agm-defaults-save">保存</button></div>
                        </form>
                      </div>
                      <div class="agm-empty">
                        <div class="agm-empty-title">本会话还没有外部 agent 运行</div>
                        <div class="agm-note" data-kind="muted">AI 在本会话调用 <code class="agm-inline-code">run_external_agent</code>（或 <code class="agm-inline-code">subagent_antigravity</code> / <code class="agm-inline-code">subagent_codex</code>）后会出现在这里。</div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  </div>
</div>
<div class="agm-section" id="panel-probe" data-agm-section="" data-agm-surface="panel"><div class="agm-defaults"><div class="agm-defaults-toggle">默认模型</div></div></div>
<pre id="agm-layout-result"></pre>
<script>
(function () {
  var app = document.getElementById('host-app')
  var panel = document.getElementById('host-panel')
  var hostBody = document.getElementById('host-tab-host-body')
  var tabBody = document.getElementById('host-tab-body')
  var section = document.getElementById('sidebar-section')
  var defaults = section.querySelector('.agm-defaults')
  var form = document.getElementById('agm-defaults-form')
  var save = section.querySelector('.agm-defaults-save')
  var empty = section.querySelector('.agm-empty')
  var probe = document.getElementById('panel-probe')
  function round(n) { return Math.round(n * 100) / 100 }
  function rect(el) { var r = el.getBoundingClientRect(); return { top: round(r.top), bottom: round(r.bottom), height: round(r.height), width: round(r.width), left: round(r.left), right: round(r.right) } }
  function measure(height, width) {
    app.style.height = height + 'px'
    panel.style.width = width + 'px'
    section.scrollTop = 0
    hostBody.scrollTop = 0
    var sectionRect = rect(section)
    var style = getComputedStyle(section)
    var children = Array.prototype.slice.call(section.children).filter(function (el) { return el.tagName !== 'STYLE' }).map(function (el) {
      return { className: el.className, flexShrink: getComputedStyle(el).flexShrink, overflowY: getComputedStyle(el).overflowY, rect: rect(el), clientHeight: el.clientHeight, scrollHeight: el.scrollHeight }
    })
    var before = { save: rect(save), empty: rect(empty), defaults: rect(defaults) }
    section.scrollTop = section.scrollHeight
    var innerScrollMax = section.scrollTop
    var outerAfterInnerScroll = hostBody.scrollTop
    var after = { section: rect(section), save: rect(save), empty: rect(empty) }
    hostBody.scrollTop = hostBody.scrollHeight
    var outerScrollMax = hostBody.scrollTop
    var outerOverflow = hostBody.scrollHeight - hostBody.clientHeight
    var tabBodyOverflow = tabBody.scrollHeight - tabBody.clientHeight
    var result = {
      height: height, width: width,
      section: { rect: sectionRect, clientHeight: section.clientHeight, scrollHeight: section.scrollHeight, clientWidth: section.clientWidth, scrollWidth: section.scrollWidth, overflowY: style.overflowY, overflowX: style.overflowX, scrollbarWidth: style.scrollbarWidth },
      defaults: { rect: before.defaults, clientHeight: defaults.clientHeight, scrollHeight: defaults.scrollHeight, overflowY: getComputedStyle(defaults).overflowY },
      children: children,
      before: before, after: after,
      innerScrollMax: innerScrollMax, innerOverflow: section.scrollHeight - section.clientHeight,
      outerAfterInnerScroll: outerAfterInnerScroll, outerScrollMax: outerScrollMax, outerOverflow: outerOverflow,
      tabBodyOverflow: tabBodyOverflow,
      hostBodyClientHeight: hostBody.clientHeight, tabBodyClientHeight: tabBody.clientHeight,
      thumb: getComputedStyle(section, '::-webkit-scrollbar-thumb').backgroundColor,
      webkitScrollbarWidth: getComputedStyle(section, '::-webkit-scrollbar').width,
    }
    section.scrollTop = 0
    hostBody.scrollTop = 0
    return result
  }
  var results = []
  var heights = [360, 420, 480, 620]
  var widths = [300, 313, 380]
  for (var h = 0; h < heights.length; h++) {
    for (var w = 0; w < widths.length; w++) results.push(measure(heights[h], widths[w]))
  }
  app.style.setProperty('--dsw-alias-border-l2', '#3a4150')
  var darkThumb = getComputedStyle(section, '::-webkit-scrollbar-thumb').backgroundColor
  app.style.removeProperty('--dsw-alias-border-l2')
  form.style.display = 'none'
  var shortContent = measure(620, 313)
  form.style.display = ''
  var probeStyle = getComputedStyle(probe)
  var panelSurface = {
    overflowY: probeStyle.overflowY, overflowX: probeStyle.overflowX,
    childFlexShrink: getComputedStyle(probe.querySelector('.agm-defaults')).flexShrink,
    height: probe.clientHeight, scrollHeight: probe.scrollHeight,
  }
  document.getElementById('agm-layout-result').textContent = JSON.stringify({ results: results, darkThumb: darkThumb, shortContent: shortContent, panelSurface: panelSurface })
})()
</script></body></html>`
}

test('sidebar surface scrolls the long defaults form inside the DSH right-sidebar host without clipping or double scrollbars', (t) => {
  const browser = findChromiumBrowser()
  if (!browser) {
    t.skip('No local Chromium browser found for the layout regression; set AGM_TEST_BROWSER to run it')
    return
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agm-sidebar-layout-'))
  try {
    const htmlFile = path.join(tmp, 'layout.html')
    fs.writeFileSync(htmlFile, sidebarLayoutFixture(), 'utf8')
    const run = spawnSync(browser, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
      '--user-data-dir=' + path.join(tmp, 'profile'),
      '--window-size=1000,900', '--virtual-time-budget=1500', '--dump-dom',
      'file:///' + htmlFile.replace(/\\/g, '/'),
    ], { encoding: 'utf8', timeout: 45000, maxBuffer: 8 * 1024 * 1024, windowsHide: true })
    assert.equal(run.error, undefined, 'headless browser launched: ' + (run.error && run.error.message))
    assert.equal(run.status, 0, 'headless browser exit status; stderr: ' + String(run.stderr || '').slice(0, 800))
    const match = /<pre id="agm-layout-result">([\s\S]*?)<\/pre>/.exec(run.stdout)
    assert.ok(match, 'layout result serialized into the DOM')
    const decoded = match[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    const layout = JSON.parse(decoded)
    assert.equal(layout.results.length, 12)

    for (const item of layout.results) {
      const label = item.height + 'x' + item.width
      assert.ok(Math.abs(item.section.rect.height - (item.height - 38)) <= 1, label + ': sidebar scroll root keeps the effective height left by the host tab strip: ' + JSON.stringify(item.section))
      assert.equal(item.section.overflowY, 'auto', label + ': sidebar root is the vertical scroll container')
      assert.equal(item.section.overflowX, 'hidden', label + ': sidebar root hides horizontal overflow')
      assert.equal(item.section.scrollbarWidth, 'thin', label + ': sidebar root opts into a visible scrollbar')
      assert.equal(item.webkitScrollbarWidth, '6px', label + ': sidebar scrollbar participates in the themed thin-bar rules')
      assert.notEqual(item.thumb, 'rgba(0, 0, 0, 0)', label + ': scrollbar thumb has a visible themed color')
      assert.equal(item.section.scrollWidth <= item.section.clientWidth, true, label + ': no horizontal overflow inside the sidebar')
      assert.ok(item.innerOverflow > 100, label + ': the expanded long form produces real inner overflow, got ' + item.innerOverflow)
      assert.equal(item.innerScrollMax > 100, true, label + ': the sidebar root can scroll through the form')

      assert.equal(item.defaults.overflowY, 'hidden', label + ': host form card still clips its rounded corners')
      assert.ok(item.defaults.clientHeight >= item.defaults.scrollHeight - 1, label + ': defaults card is not squeezed below its own content: ' + item.defaults.clientHeight + ' < ' + item.defaults.scrollHeight)
      const topbar = item.children.find(child => child.className === 'agm-topbar')
      const formCard = item.children.find(child => child.className === 'agm-defaults')
      const emptyState = item.children.find(child => child.className === 'agm-empty')
      assert.ok(topbar && formCard && emptyState, label + ': expected sidebar section children rendered')
      for (const child of [topbar, formCard, emptyState]) assert.equal(child.flexShrink, '0', label + ': ' + child.className + ' keeps its natural height')
      assert.ok(formCard.clientHeight >= formCard.scrollHeight - 1, label + ': form card client height matches its content')
      assert.ok(item.before.save.top >= item.section.rect.bottom - 1, label + ': save button starts below the fold before scrolling')
      assert.ok(item.before.empty.top >= item.before.defaults.bottom - 1, label + ': empty state flows after the full form card, not over it')

      assert.equal(item.outerOverflow <= 1, true, label + ': host pane body does not overflow or draw a second scrollbar, got ' + item.outerOverflow)
      assert.equal(item.outerAfterInnerScroll, 0, label + ': scrolling the section does not scroll the host pane body')
      assert.equal(item.outerScrollMax, 0, label + ': host pane body is not scrollable')
      assert.equal(item.tabBodyOverflow <= 1, true, label + ': host tab body fits its bounds')
      assert.ok(item.hostBodyClientHeight === item.section.clientHeight, label + ': section fills the host pane body height')
      assert.ok(item.tabBodyClientHeight === item.section.clientHeight, label + ': host tab body height resolves to the pane body height')

      assert.ok(item.after.save.top >= item.after.section.top - 0.5 && item.after.save.bottom <= item.after.section.bottom + 0.5, label + ': save button is fully visible inside the sidebar after scrolling to the bottom: ' + JSON.stringify(item.after))
      assert.ok(item.after.empty.top >= item.after.section.top - 0.5 && item.after.empty.bottom <= item.after.section.bottom + 0.5, label + ': empty state is fully visible inside the sidebar after scrolling to the bottom: ' + JSON.stringify(item.after))
      assert.ok(item.after.save.bottom <= item.after.empty.top + 0.5, label + ': save button stays above the empty state at the bottom')
    }

    assert.equal(layout.darkThumb, 'rgb(58, 65, 80)', 'scrollbar thumb follows the host border token in dark theme')
    assert.ok(layout.shortContent.innerOverflow <= 1, 'short content does not overflow the sidebar: ' + layout.shortContent.innerOverflow)
    assert.equal(layout.shortContent.outerOverflow <= 1, true, 'short content keeps the host pane body non-scrollable')
    assert.equal(layout.panelSurface.overflowY, 'visible', 'non-sidebar panel surface keeps normal block overflow')
    assert.equal(layout.panelSurface.childFlexShrink, '1', 'non-sidebar panel surface children keep the default flex behavior')
    assert.ok(layout.panelSurface.height >= layout.panelSurface.scrollHeight, 'non-sidebar panel surface grows to its content height')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
