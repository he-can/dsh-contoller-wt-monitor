import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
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
  const render = (monitorSessionId = 's1') => {
    hookIndex = 0
    effectIndex = 0
    const tree = context.__MonitorSection({ monitorSessionId, t: key => key, surface: 'panel' })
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
