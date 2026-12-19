import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { findChromiumBrowser } from '../test-fixtures/chromium.mjs'

const source = fs.readFileSync(path.join(import.meta.dirname, '..', 'client.js'), 'utf8')

const flush = async () => {
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))
}

function monitorSectionHarness({ hidden = false, withDocument = true, pollIntervalMs = 1000, defaultsForm = () => null, globals = {}, firstRef = null } = {}) {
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
  let rootRefOverride = firstRef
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
      if (!(index in refs)) refs[index] = rootRefOverride || { current: initial }
      rootRefOverride = null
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
    document, CSS: '', clock: () => '00:00', DefaultsForm: defaultsForm, RunCard: () => null,
    ...globals,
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
  assert.equal(zh['defaults.refresh'], '刷新模型列表')
  assert.equal(en['defaults.refresh'], 'Refresh models')
  assert.match(zh['defaults.refreshHint'], /重新探测可用模型.*跳过缓存/)
  assert.match(en['defaults.refreshHint'], /Re-detect available models.*cache/i)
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
  const defaultsHead = cssRuleDeclarations(css, '.agm-defaults-head')
  assert.equal(defaultsHead.display, 'flex')
  assert.equal(defaultsHead['flex-shrink'], '0', 'fixed header never shrinks or scrolls with the form')
  const defaultsRefresh = cssRuleDeclarations(css, '.agm-defaults-refresh')
  assert.equal(defaultsRefresh.flex, '0 0 auto', 'refresh button keeps its intrinsic width')
  assert.equal(defaultsRefresh['white-space'], 'nowrap')
  assert.match(css, /\.agm-defaults-head\[data-expanded='true'\]\s*\{[^\n]*box-shadow:\s*inset 0 -1px 0/)
  assert.match(css, /\.agm-defaults-refresh\[data-busy='true'\] \.agm-defaults-refresh-icon\s*\{[^\n]*animation:\s*agm-spin/)
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{[^\n]*\.agm-defaults-refresh\[data-busy='true'\] \.agm-defaults-refresh-icon[^\n]*animation:\s*none/)
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{[^\n]*\.agm-defaults-head, \.agm-defaults-toggle, \.agm-defaults-toggle-caret, \.agm-defaults-refresh,[^\n]*transition:\s*none/)
  assert.equal(
    /\.agm-card\[data-harness='codex'\]\s+\.agm-harness[^\n]*state-success/.test(css),
    false,
    'Codex badge does not reuse success green',
  )
})

test('defaults more-settings toggles use quiet link-button styling, focus-visible and hidden-region rules', () => {
  const css = clientCssText()
  const toggle = cssRuleDeclarations(css, '.agm-defaults-more-toggle')
  assert.equal(toggle.display, 'inline-flex')
  assert.equal(toggle.background, 'transparent')
  assert.equal(toggle.border, '0')
  assert.equal(toggle['font-size'], '11px')
  assert.equal(toggle['font-weight'], '500')
  assert.match(toggle.color, /label-secondary/)
  assert.match(css, /\.agm-defaults-more-toggle:focus-visible\s*\{[^\n]*outline:\s*2px solid var\(--agm-focus\)/)
  assert.match(css, /\.agm-defaults-more-toggle\[aria-expanded='true'\] \.agm-defaults-more-toggle-caret\s*\{[^\n]*transform:\s*rotate\(180deg\)/)
  assert.match(css, /\.agm-defaults-more\[hidden\], \.agm-defaults-threshold\[hidden\]\s*\{[^\n]*display:\s*none/)
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{[^\n]*\.agm-defaults-more-toggle[^\n]*transition:\s*none/)
  assert.equal(/#[0-9a-fA-F]{3,8}|%23[0-9a-fA-F]{3,8}|rgba?\(/.test(css), false, 'new fold styles stay token-only')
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
  assert.equal(/(?:^|\n)\s*\.agm-section\[data-agm-surface='panel'\]\s*\{[^}]*overflow-y\s*:\s*auto/.test(css), false, 'panel surface outside the host aside stays a normal block')
})

test('panel surface inside the host aside is bounded to the dynamic viewport and scrolls internally with unshrunk children', () => {
  const css = clientCssText()
  const scoped = "aside .agm-section[data-agm-surface='panel']"
  const panel = cssRuleDeclarations(css, scoped)
  assert.equal(panel['box-sizing'], 'border-box')
  assert.equal(panel['max-height'], 'calc(100dvh - 300px)')
  assert.equal(panel['min-height'], '0')
  assert.equal(panel['overflow-y'], 'auto')
  assert.equal(panel['overflow-x'], 'hidden')
  assert.equal(panel['scrollbar-width'], 'thin')
  const children = cssRuleDeclarations(css, scoped + ' > *')
  assert.equal(children['flex-shrink'], '0', 'the defaults card and empty state must keep their natural height inside the constrained panel')
  const expanded = cssRuleDeclarations(css, scoped + ':has(.agm-defaults-form)')
  assert.equal(expanded['overscroll-behavior'], 'contain', 'an expanded form keeps wheel momentum inside its own scroller')
  for (const pseudo of ['::-webkit-scrollbar', '::-webkit-scrollbar-thumb', '::-webkit-scrollbar-thumb:hover']) {
    assert.ok(css.includes(scoped + pseudo), 'panel reuses the themed thin scrollbar rule: ' + pseudo)
  }
})

test('expanding the defaults form in an aside-hosted panel scrolls the host just enough to reveal the full root and ignores non-aside placements', () => {
  let formProps = null
  const frames = new Map()
  let nextFrame = 1
  const observers = []
  class FakeResizeObserver {
    constructor(callback) { this.callback = callback; this.targets = []; observers.push(this) }
    observe(target) { this.targets.push(target) }
    disconnect() { this.disconnected = true }
  }
  const makeRoot = (surface, scroller) => {
    let expanded = false
    let naturalHeight = 180
    const root = {
      tagName: 'DIV',
      style: { maxHeight: '' },
      parentElement: scroller,
      getAttribute: name => name === 'data-agm-surface' ? surface : null,
      getBoundingClientRect() {
        const cap = Number.parseFloat(root.style.maxHeight)
        const height = expanded ? Math.min(naturalHeight, Number.isFinite(cap) ? cap : naturalHeight) : naturalHeight
        const top = 556 - scroller.scrollTop
        return { top, bottom: top + height, height, left: 0, right: 284, width: 284 }
      },
      expand(nextNaturalHeight) { expanded = true; naturalHeight = nextNaturalHeight },
      collapse() { expanded = false; naturalHeight = 180 },
    }
    return root
  }
  const makeScroller = (tagName, height) => {
    const scroller = {
      tagName, clientTop: 0, clientHeight: height, scrollHeight: 1052, scrollTop: 0,
      parentElement: null,
      getBoundingClientRect() { return { top: 128, bottom: 128 + scroller.clientHeight, height: scroller.clientHeight, left: 0, right: 300, width: 300 } },
    }
    return scroller
  }
  const aside = makeScroller('ASIDE', 626)
  const root = makeRoot('panel', aside)
  const globals = {
    getComputedStyle: node => ({ overflowY: node === aside ? 'auto' : 'visible' }),
    requestAnimationFrame: callback => { const id = nextFrame++; frames.set(id, callback); return id },
    cancelAnimationFrame: id => { frames.delete(id) },
    ResizeObserver: FakeResizeObserver,
  }
  const harness = monitorSectionHarness({ globals, firstRef: { current: root } })
  const flushFrame = () => { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(callback => callback()) }
  const defaultsProps = tree => {
    const children = Array.isArray(tree.children[0]) ? tree.children[0] : tree.children
    const node = children.find(child => child && typeof child.type === 'function' && child.props && typeof child.props.onOpenChange === 'function')
    assert.ok(node, 'MonitorSection passes onOpenChange to DefaultsForm')
    return node.props
  }
  formProps = defaultsProps(harness.render('s1', 'panel'))
  assert.equal(typeof formProps.onOpenChange, 'function', 'MonitorSection hands the defaults toggle an open-state callback')
  assert.equal(root.style.maxHeight, '618px', 'the panel cap is tightened to the measured aside client height minus breathing room')
  assert.equal(observers.length, 1, 'the mounted panel observes its root and host scroller')
  assert.equal(observers[0].targets.includes(root), true)
  assert.equal(observers[0].targets.includes(aside), true)

  root.expand(500)
  formProps.onOpenChange(true)
  assert.equal(frames.size, 1, 'expanding schedules one layout pass')
  flushFrame()
  assert.ok(aside.scrollTop > 0, 'expanding pulls the host scrollport toward the panel')
  let rect = root.getBoundingClientRect()
  assert.ok(rect.top >= 128 && rect.bottom <= 754, 'the whole expanded root is visible in the host aside: ' + JSON.stringify(rect))

  root.expand(1411)
  observers[0].callback()
  flushFrame()
  rect = root.getBoundingClientRect()
  assert.equal(root.style.maxHeight, '618px')
  assert.ok(Math.abs(rect.bottom - 754) <= 0.5, 'late options growth re-reveals the root at the host viewport bottom: ' + JSON.stringify(rect))
  assert.ok(rect.top >= 128 - 0.5 && rect.bottom <= 754 + 0.5)

  aside.clientHeight = 500
  aside.scrollHeight = 900
  observers[0].callback()
  flushFrame()
  assert.equal(root.style.maxHeight, '492px', 'a shrinking host scrollport lowers the panel cap')
  rect = root.getBoundingClientRect()
  assert.ok(rect.top >= 128 - 0.5 && rect.bottom <= 628 + 0.5, 'the panel still fits after the host viewport shrinks: ' + JSON.stringify(rect))

  root.collapse()
  const scrollBeforeCollapse = aside.scrollTop
  formProps.onOpenChange(false)
  flushFrame()
  assert.equal(frames.size, 0, 'collapsing does not schedule a host reveal')
  assert.equal(aside.scrollTop, scrollBeforeCollapse, 'collapsing leaves the host scroll position alone')
  harness.cleanup()
  assert.equal(observers[0].disconnected, true, 'observer disconnects on unmount')

  const sidebarRoot = makeRoot('sidebar', aside)
  const sidebarHarness = monitorSectionHarness({ globals, firstRef: { current: sidebarRoot } })
  formProps = defaultsProps(sidebarHarness.render('s1', 'sidebar'))
  assert.equal(sidebarRoot.style.maxHeight, '', 'the sidebar surface keeps its own 100% scroll root rather than the aside cap')
  formProps.onOpenChange(true)
  flushFrame()
  assert.equal(aside.scrollTop, scrollBeforeCollapse, 'sidebar expansion never scrolls a host aside')
  sidebarHarness.cleanup()

  const otherScroller = makeScroller('DIV', 500)
  const otherRoot = makeRoot('panel', otherScroller)
  const otherHarness = monitorSectionHarness({ globals, firstRef: { current: otherRoot } })
  formProps = defaultsProps(otherHarness.render('s1', 'panel'))
  assert.equal(otherRoot.style.maxHeight, '', 'panel outside an aside is not constrained or captured')
  formProps.onOpenChange(true)
  flushFrame()
  assert.equal(otherScroller.scrollTop, 0)
  otherHarness.cleanup()
})

test('MonitorSidebarTab keys the workspace to the bound DSH session', () => {
  const start = source.indexOf('    function MonitorSidebarTab(')
  const end = source.indexOf('    function conversationIcon(', start)
  assert.ok(start >= 0 && end > start, 'MonitorSidebarTab source found')
  const h = (type, props, ...children) => ({ type, props: props || {}, children })
  const context = vm.createContext({ h, ConversationWorkspace: function ConversationWorkspace() {} })
  vm.runInContext(source.slice(start, end) + '\n;globalThis.__MonitorSidebarTab = MonitorSidebarTab', context)
  const tabTree = context.__MonitorSidebarTab({ monitorSessionId: 's1', t: key => key })
  assert.equal(tabTree.type.name, 'ConversationWorkspace')
  assert.equal(tabTree.props.key, 's1')
  assert.equal(tabTree.props.monitorSessionId, 's1')

  const harness = monitorSectionHarness()
  const sectionTree = harness.render('s1', 'panel')
  assert.equal(sectionTree.type, 'div')
  assert.equal(sectionTree.props.className, 'agm-section')
  assert.equal(sectionTree.props['data-agm-surface'], 'panel')
  assert.equal(sectionTree.props['data-agm-section'], '')
  harness.cleanup()
})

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
        <label class="agm-field agm-field-inline"><span class="agm-field-label">权限</span><span class="agm-select-wrap"><select class="agm-select"><option value="readonly">只读</option><option value="allow">允许</option><option value="auto" selected>自动批准</option></select></span></label>
      </div>
      <div class="agm-note" data-kind="muted">「只读」不可写入；「允许」可修改文件和执行命令，审批会暂停等待你确认；「自动批准」在保留现有沙箱限制下自动放行审批（不会取消沙箱，也不会代答提问）。可写权限在 Git 仓库内默认新建独立工作树，仓库外原地运行。只有用户能更改权限，AI 无法通过工具参数修改。</div>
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
                      <div class="agm-defaults" data-expanded="true">
                        <div class="agm-defaults-head" data-expanded="true">
                          <button type="button" class="agm-defaults-toggle" aria-expanded="true"><span class="agm-defaults-toggle-title">默认模型</span></button>
                          <button type="button" class="agm-defaults-refresh" title="重新探测可用模型（跳过缓存）" aria-busy="false" data-busy="false"><svg class="agm-defaults-refresh-icon" width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M13.5 8A5.5 5.5 0 1 1 11.89 4.11" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"></path><path d="M13.5 2.5V5.7H10.3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"></path></svg><span class="agm-defaults-refresh-label">刷新模型列表</span></button>
                        </div>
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
  var head = section.querySelector('.agm-defaults-head')
  var toggle = section.querySelector('.agm-defaults-toggle')
  var title = section.querySelector('.agm-defaults-toggle-title')
  var refresh = section.querySelector('.agm-defaults-refresh')
  var form = document.getElementById('agm-defaults-form')
  var save = section.querySelector('.agm-defaults-save')
  var empty = section.querySelector('.agm-empty')
  var probe = document.getElementById('panel-probe')
  function round(n) { return Math.round(n * 100) / 100 }
  function rect(el) { var r = el.getBoundingClientRect(); return { top: round(r.top), bottom: round(r.bottom), height: round(r.height), width: round(r.width), left: round(r.left), right: round(r.right) } }
  function headerMetrics() {
    return {
      head: rect(head), headClientWidth: head.clientWidth, headScrollWidth: head.scrollWidth,
      toggle: rect(toggle), title: rect(title), titleClientWidth: title.clientWidth, titleScrollWidth: title.scrollWidth,
      refresh: rect(refresh), refreshClientWidth: refresh.clientWidth, refreshScrollWidth: refresh.scrollWidth,
      refreshLabel: rect(refresh.querySelector('.agm-defaults-refresh-label')),
    }
  }
  function measure(height, width) {
    app.style.height = height + 'px'
    panel.style.width = width + 'px'
    section.scrollTop = 0
    hostBody.scrollTop = 0
    form.scrollTop = 0
    var sectionRect = rect(section)
    var style = getComputedStyle(section)
    var defaultsStyle = getComputedStyle(defaults)
    var formStyle = getComputedStyle(form)
    var children = Array.prototype.slice.call(section.children).filter(function (el) { return el.tagName !== 'STYLE' }).map(function (el) {
      return { className: el.className, flexShrink: getComputedStyle(el).flexShrink, overflowY: getComputedStyle(el).overflowY, rect: rect(el), clientHeight: el.clientHeight, scrollHeight: el.scrollHeight }
    })
    var before = {
      section: sectionRect, root: sectionRect,
      defaults: rect(defaults), toggle: rect(toggle), form: rect(form), save: rect(save), empty: rect(empty),
      sectionScrollTop: section.scrollTop, formScrollTop: form.scrollTop, hostScrollTop: hostBody.scrollTop,
    }
    var header = headerMetrics()
    var formMetrics = {
      overflowY: formStyle.overflowY, overflowX: formStyle.overflowX,
      overscrollBehaviorY: formStyle.overscrollBehaviorY, overscrollBehavior: formStyle.overscrollBehavior,
      scrollbarGutter: formStyle.scrollbarGutter, scrollbarWidth: formStyle.scrollbarWidth,
      webkitScrollbarWidth: getComputedStyle(form, '::-webkit-scrollbar').width,
      thumb: getComputedStyle(form, '::-webkit-scrollbar-thumb').backgroundColor,
      clientHeight: form.clientHeight, scrollHeight: form.scrollHeight, scrollTop: form.scrollTop,
      clientWidth: form.clientWidth, scrollWidth: form.scrollWidth,
    }
    form.scrollTop = form.scrollHeight
    var formScrollMax = form.scrollTop
    var afterInner = {
      formScrollTop: form.scrollTop, save: rect(save), form: rect(form), toggle: rect(toggle), defaults: rect(defaults),
      refresh: rect(refresh), head: rect(head),
      sectionScrollTop: section.scrollTop, hostScrollTop: hostBody.scrollTop,
    }
    form.scrollTop = 0
    var states = []
    if (form.style.display !== 'none') {
      var originalChildren = Array.prototype.slice.call(form.children)
      var savedDisplays = originalChildren.map(function (el) { return el.style.display })
      function captureState(name, node) {
        states.push({
          name: name, card: rect(defaults), toggle: rect(toggle), refresh: rect(refresh), head: rect(head), form: rect(form),
          sectionHeight: section.clientHeight, sectionScrollHeight: section.scrollHeight,
          formScrollHeight: form.scrollHeight, sectionScrollTop: section.scrollTop, formScrollTop: form.scrollTop,
        })
        if (node && node.parentNode) node.parentNode.removeChild(node)
      }
      captureState('live', null)
      originalChildren.forEach(function (el) { el.style.display = 'none' })
      var skeleton = document.createElement('div')
      skeleton.className = 'agm-defaults-loading'
      skeleton.setAttribute('role', 'status')
      skeleton.innerHTML = '<div class="agm-loading-row"><span class="agm-spinner"></span><span class="agm-note">正在探测模型选项…</span></div><div class="agm-skeleton-group"><div class="agm-skeleton-bar"></div><div class="agm-skeleton-input"></div></div>'
      form.insertBefore(skeleton, originalChildren[0])
      captureState('skeleton', skeleton)
      originalChildren.forEach(function (el, index) { el.style.display = savedDisplays[index] })
      var probing = document.createElement('div')
      probing.className = 'agm-defaults-probing'
      probing.textContent = '正在后台探测可用模型…'
      form.insertBefore(probing, originalChildren[0])
      captureState('pending', probing)
      var fallback = document.createElement('div')
      fallback.className = 'agm-note'
      fallback.setAttribute('data-kind', 'warn')
      fallback.textContent = '模型探测失败，当前显示内置回退列表；保存时不做模型校验。'
      form.insertBefore(fallback, originalChildren[0])
      captureState('fallback', fallback)
      var actions = form.querySelector('.agm-defaults-actions')
      var saved = document.createElement('div')
      saved.className = 'agm-note'
      saved.setAttribute('data-kind', 'saved')
      saved.textContent = '默认模型已保存'
      actions.appendChild(saved)
      captureState('saved', saved)
    }
    var outerAfterInnerScroll = afterInner.hostScrollTop
    hostBody.scrollTop = hostBody.scrollHeight
    var outerScrollMax = hostBody.scrollTop
    var outerOverflow = hostBody.scrollHeight - hostBody.clientHeight
    var tabBodyOverflow = tabBody.scrollHeight - tabBody.clientHeight
    var result = {
      height: height, width: width,
      section: { rect: sectionRect, clientHeight: section.clientHeight, scrollHeight: section.scrollHeight, clientWidth: section.clientWidth, scrollWidth: section.scrollWidth, overflowY: style.overflowY, overflowX: style.overflowX, scrollbarWidth: style.scrollbarWidth },
      defaults: { rect: before.defaults, clientHeight: defaults.clientHeight, scrollHeight: defaults.scrollHeight, overflowY: defaultsStyle.overflowY, dataExpanded: defaults.getAttribute('data-expanded') },
      toggle: before.toggle, form: formMetrics, children: children, before: before, header: header, afterInner: afterInner, states: states,
      rootOverflow: section.scrollHeight - section.clientHeight, formScrollMax: formScrollMax,
      innerOverflow: formMetrics.scrollHeight - formMetrics.clientHeight,
      outerAfterInnerScroll: outerAfterInnerScroll, outerScrollMax: outerScrollMax, outerOverflow: outerOverflow,
      tabBodyOverflow: tabBodyOverflow,
      hostBodyClientHeight: hostBody.clientHeight, tabBodyClientHeight: tabBody.clientHeight,
      thumb: getComputedStyle(section, '::-webkit-scrollbar-thumb').backgroundColor,
      webkitScrollbarWidth: getComputedStyle(section, '::-webkit-scrollbar').width,
    }
    form.scrollTop = 0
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
  var darkThumb = {
    section: getComputedStyle(section, '::-webkit-scrollbar-thumb').backgroundColor,
    form: getComputedStyle(form, '::-webkit-scrollbar-thumb').backgroundColor,
  }
  app.style.removeProperty('--dsw-alias-border-l2')
  form.style.display = 'none'
  defaults.setAttribute('data-expanded', 'false')
  head.setAttribute('data-expanded', 'false')
  var shortContent = measure(620, 313)
  form.style.display = ''
  defaults.setAttribute('data-expanded', 'true')
  head.setAttribute('data-expanded', 'true')
  var probeStyle = getComputedStyle(probe)
  var panelSurface = {
    overflowY: probeStyle.overflowY, overflowX: probeStyle.overflowX,
    childFlexShrink: getComputedStyle(probe.querySelector('.agm-defaults')).flexShrink,
    height: probe.clientHeight, scrollHeight: probe.scrollHeight,
  }
  title.textContent = 'Default models'
  refresh.querySelector('.agm-defaults-refresh-label').textContent = 'Refresh models'
  refresh.title = 'Re-detect available models (skips the cache)'
  var englishHeader = [measure(620, 300), measure(620, 313)].map(function (item) {
    return { width: item.width, header: item.header, defaults: item.before.defaults, toggle: item.before.toggle, form: item.before.form }
  })
  document.getElementById('agm-layout-result').textContent = JSON.stringify({ results: results, darkThumb: darkThumb, shortContent: shortContent, panelSurface: panelSurface, englishHeader: englishHeader })
})()
</script></body></html>`
}

test('expanded defaults is a fixed-height window whose form alone scrolls inside the DSH right-sidebar host', (t) => {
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
      assert.equal(item.defaults.dataExpanded, 'true', label + ': defaults card carries its expanded state')
      assert.equal(item.defaults.overflowY, 'hidden', label + ': defaults window still clips its rounded corners')
      assert.equal(item.before.defaults.height, 360, label + ': expanded defaults window keeps its fixed 360px height')
      assert.ok(Math.abs(item.before.toggle.top - (item.before.defaults.top + 1)) <= 0.5, label + ': title bar stays at the top of the window')
      assert.ok(Math.abs(item.before.form.top - item.before.toggle.bottom) <= 0.5, label + ': scrolling viewport starts below the title bar')
      const header = item.header
      assert.ok(header.refresh.width > 0 && header.refresh.height > 0, label + ': refresh button is visible in the fixed header')
      assert.ok(header.head.left >= item.before.defaults.left - 0.5 && header.head.right <= item.before.defaults.right + 0.5, label + ': header stays inside the card')
      assert.ok(header.refresh.left >= item.before.toggle.right - 0.5, label + ': refresh button sits beside the toggle without overlapping it: ' + JSON.stringify(header))
      assert.ok(header.refresh.right <= item.before.defaults.right - 0.5, label + ': refresh button stays inside the card right edge')
      assert.ok(header.refresh.top >= item.before.defaults.top - 0.5 && header.refresh.bottom <= item.before.toggle.bottom + 0.5, label + ': refresh button stays within the fixed title bar')
      assert.ok(header.title.right <= header.toggle.right + 0.5, label + ': title stays inside the toggle before the refresh button')
      assert.ok(header.headScrollWidth <= header.headClientWidth + 1, label + ': header content does not overflow horizontally')
      assert.ok(header.titleScrollWidth <= header.titleClientWidth + 1, label + ': title text is not truncated')
      assert.ok(header.refreshScrollWidth <= header.refreshClientWidth + 1, label + ': refresh button label is not clipped')
      assert.ok(header.refreshLabel.right <= header.refresh.right + 0.5, label + ': refresh label fits inside its button')
      assert.ok(Math.abs(item.before.form.bottom - (item.before.defaults.bottom - 1)) <= 0.5, label + ': scrolling viewport reaches the bottom border of the window')
      assert.ok(item.before.toggle.height > 0 && item.before.form.height > 0 && item.before.form.height < 360, label + ': title bar and scrolling body split the fixed window')
      assert.equal(item.before.formScrollTop, 0, label + ': form starts at its top')
      assert.equal(item.before.sectionScrollTop, 0, label + ': sidebar root starts at its top')
      assert.ok(item.before.save.top > item.before.form.bottom, label + ': save button starts below the visible form viewport')

      const form = item.form
      assert.equal(form.overflowY, 'auto', label + ': only the form viewport owns internal vertical scrolling')
      assert.equal(form.overflowX, 'hidden', label + ': form viewport hides horizontal overflow')
      assert.equal(form.overscrollBehaviorY, 'contain', label + ': wheel/touch overscroll at form edges is contained inside the window')
      assert.equal(form.scrollbarWidth, 'thin', label + ': form viewport requests the themed thin scrollbar')
      assert.equal(form.webkitScrollbarWidth, '6px', label + ': form viewport uses the 6px themed scrollbar')
      assert.notEqual(form.thumb, 'rgba(0, 0, 0, 0)', label + ': form scrollbar thumb is visible')
      assert.ok(form.clientHeight > 200 && form.clientHeight < 360, label + ': form viewport leaves the fixed title bar visible')
      assert.ok(form.scrollHeight > form.clientHeight + 100, label + ': full options overflow inside the fixed form viewport')
      assert.equal(form.scrollWidth <= form.clientWidth, true, label + ': form content has no horizontal overflow')
      assert.ok(item.formScrollMax > 100 && Math.abs(item.formScrollMax - item.innerOverflow) <= 1, label + ': form viewport scrolls through its full overflow range')
      assert.equal(item.afterInner.formScrollTop, item.formScrollMax, label + ': form scrolls to its bottom')

      const topbar = item.children.find(child => child.className === 'agm-topbar')
      const formCard = item.children.find(child => child.className === 'agm-defaults')
      const emptyState = item.children.find(child => child.className === 'agm-empty')
      assert.ok(topbar && formCard && emptyState, label + ': expected sidebar section children rendered')
      for (const child of [topbar, formCard, emptyState]) assert.equal(child.flexShrink, '0', label + ': ' + child.className + ' keeps its natural size')
      assert.ok(item.before.empty.top >= item.before.defaults.bottom - 1, label + ': empty state flows after the fixed defaults window, not over it')

      assert.equal(item.outerOverflow <= 1, true, label + ': host pane body does not overflow or draw a second scrollbar, got ' + item.outerOverflow)
      assert.equal(item.outerAfterInnerScroll, 0, label + ': scrolling inside the window does not scroll the host pane body')
      assert.equal(item.outerScrollMax, 0, label + ': host pane body is not scrollable')
      assert.equal(item.tabBodyOverflow <= 1, true, label + ': host tab body fits its bounds')
      assert.ok(item.hostBodyClientHeight === item.section.clientHeight, label + ': section fills the host pane body height')
      assert.ok(item.tabBodyClientHeight === item.section.clientHeight, label + ': host tab body height resolves to the pane body height')

      assert.deepEqual(item.afterInner.toggle, item.before.toggle, label + ': title bar does not move when the form scrolls')
      assert.deepEqual(item.afterInner.refresh, item.header.refresh, label + ': refresh button does not move when the form scrolls')
      assert.deepEqual(item.afterInner.head, item.header.head, label + ': fixed header rect stays stable when the form scrolls')
      assert.deepEqual(item.afterInner.defaults, item.before.defaults, label + ': window outer rect does not move when the form scrolls')
      assert.deepEqual(item.afterInner.form, item.before.form, label + ': form viewport rect stays fixed while its contents scroll')
      assert.equal(item.afterInner.sectionScrollTop, 0, label + ': scrolling the form leaves the sidebar root at the top')
      assert.equal(item.afterInner.hostScrollTop, 0, label + ': scrolling the form leaves the host pane body at the top')
      assert.ok(item.afterInner.save.top >= item.afterInner.form.top - 0.5 && item.afterInner.save.bottom <= item.afterInner.form.bottom + 0.5, label + ': save button is fully visible inside the fixed window after scrolling its form: ' + JSON.stringify(item.afterInner))

      assert.deepEqual(item.states.map(state => state.name), ['live', 'skeleton', 'pending', 'fallback', 'saved'], label + ': measured form lifecycle states')
      for (const state of item.states) {
        assert.equal(state.card.height, item.before.defaults.height, label + '/' + state.name + ': outer window height stays fixed across content states')
        assert.deepEqual(state.card, item.before.defaults, label + '/' + state.name + ': window rect stays stable across content states')
        assert.deepEqual(state.toggle, item.before.toggle, label + '/' + state.name + ': title bar stays fixed across content states')
        assert.deepEqual(state.refresh, item.header.refresh, label + '/' + state.name + ': refresh button stays fixed across content states')
        assert.deepEqual(state.head, item.header.head, label + '/' + state.name + ': fixed header stays stable across content states')
        assert.deepEqual(state.form, item.before.form, label + '/' + state.name + ': form viewport stays fixed across content states')
        assert.equal(state.sectionHeight, item.section.clientHeight, label + '/' + state.name + ': sidebar root height stays stable across content states')
        assert.equal(state.sectionScrollHeight, item.section.scrollHeight, label + '/' + state.name + ': sidebar root scroll extent stays stable across content states')
        assert.equal(state.sectionScrollTop, 0, label + '/' + state.name + ': state changes do not scroll the root')
        assert.equal(state.formScrollTop, 0, label + '/' + state.name + ': state changes do not change form scroll position')
      }
      const shortState = item.states.find(state => state.name === 'skeleton')
      const liveState = item.states.find(state => state.name === 'live')
      assert.ok(shortState.formScrollHeight <= item.form.clientHeight + 1, label + ': initial skeleton fits inside the form viewport')
      assert.ok(liveState.formScrollHeight > shortState.formScrollHeight + 100, label + ': live/final content is much taller than the skeleton inside the same window')
      assert.ok(item.states.find(state => state.name === 'pending').formScrollHeight > liveState.formScrollHeight, label + ': background-probing status grows only the inner scroll extent')
      assert.ok(item.states.find(state => state.name === 'fallback').formScrollHeight > liveState.formScrollHeight, label + ': final fallback warning grows only the inner scroll extent')
      assert.ok(item.states.find(state => state.name === 'saved').formScrollHeight > liveState.formScrollHeight, label + ': saved notice grows only the inner scroll extent')
    }

    assert.deepEqual(layout.darkThumb, { section: 'rgb(58, 65, 80)', form: 'rgb(58, 65, 80)' }, 'root and form scrollbar thumbs follow the host border token in dark theme')
    assert.equal(layout.shortContent.defaults.dataExpanded, 'false', 'collapsed defaults card drops its fixed-height expanded state')
    assert.ok(layout.shortContent.defaults.rect.height > 0 && layout.shortContent.defaults.rect.height < 60, 'collapsed defaults card is only the title bar: ' + layout.shortContent.defaults.rect.height)
    assert.equal(layout.shortContent.before.form.height, 0, 'collapsed defaults card unmounts the form viewport')
    assert.ok(layout.shortContent.header.refresh.width > 0 && layout.shortContent.header.refresh.height > 0, 'collapsed card keeps the refresh button visible')
    assert.ok(layout.shortContent.header.refresh.left >= layout.shortContent.before.toggle.right - 0.5, 'collapsed refresh button does not overlap the toggle')
    assert.ok(layout.shortContent.header.refresh.right <= layout.shortContent.before.defaults.right - 0.5, 'collapsed refresh button stays inside the card')
    assert.ok(layout.shortContent.header.refresh.bottom <= layout.shortContent.before.defaults.bottom - 0.5, 'collapsed refresh button stays inside the header')
    assert.ok(layout.shortContent.rootOverflow <= 1, 'collapsed short content does not overflow the sidebar root: ' + layout.shortContent.rootOverflow)
    assert.equal(layout.englishHeader.length, 2, 'measured English header at both narrow widths')
    for (const item of layout.englishHeader) {
      const label = 'en/' + item.width
      const header = item.header
      assert.ok(header.refresh.width > 0 && header.refresh.height > 0, label + ': refresh button visible')
      assert.ok(header.refresh.left >= item.toggle.right - 0.5, label + ': English refresh button does not overlap the toggle: ' + JSON.stringify(header))
      assert.ok(header.refresh.right <= item.defaults.right - 0.5, label + ': English refresh button stays inside the card')
      assert.ok(header.title.right <= header.toggle.right + 0.5, label + ': English title stays inside the toggle')
      assert.ok(header.headScrollWidth <= header.headClientWidth + 1, label + ': English header does not overflow horizontally')
      assert.ok(header.titleScrollWidth <= header.titleClientWidth + 1, label + ': English title is not truncated')
      assert.ok(header.refreshScrollWidth <= header.refreshClientWidth + 1, label + ': English refresh label is not clipped')
      assert.ok(header.refreshLabel.width > 0 && header.refreshLabel.right <= header.refresh.right + 0.5, label + ': English refresh label stays inside its button')
    }
    assert.equal(layout.shortContent.outerOverflow <= 1, true, 'collapsed short content keeps the host pane body non-scrollable')
    assert.equal(layout.panelSurface.overflowY, 'visible', 'non-sidebar panel surface keeps normal block overflow')
    assert.equal(layout.panelSurface.childFlexShrink, '1', 'non-sidebar panel surface children keep the default flex behavior')
    assert.ok(layout.panelSurface.height >= layout.panelSurface.scrollHeight, 'non-sidebar panel surface grows to its content height')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

function asidePanelLayoutFixture() {
  const option = value => '<option value="' + value + '">' + value + '</option>'
  const row = (name, model, effort, note) => `
    <div class="agm-defaults-row" data-harness="${name}">
      <div class="agm-defaults-harness">${name === 'antigravity' ? 'Antigravity' : 'Codex'}</div>
      <div class="agm-defaults-grid" data-layout="harness">
        <label class="agm-field"><span class="agm-field-label">默认模型</span><span class="agm-select-wrap"><select class="agm-select">${option(model)}</select></span></label>
        <label class="agm-field"><span class="agm-field-label">默认思考强度</span><span class="agm-select-wrap"><select class="agm-select">${option(effort)}</select></span></label>
        <label class="agm-field agm-field-inline"><span class="agm-field-label">权限</span><span class="agm-select-wrap"><select class="agm-select"><option value="readonly">只读</option><option value="allow">允许</option><option value="auto" selected>自动批准</option></select></span></label>
      </div>
      <div class="agm-note" data-kind="muted">「只读」不可写入；「允许」可修改文件和执行命令，审批会暂停等待你确认；「自动批准」在保留现有沙箱限制下自动放行审批（不会取消沙箱，也不会代答提问）。可写权限在 Git 仓库内默认新建独立工作树，仓库外原地运行。只有用户能更改权限，AI 无法通过工具参数修改。</div>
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
<html lang="zh-CN"><head><meta charset="utf-8"><title>AGM aside panel layout regression</title>
<style>
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
:root {
  --dsw-radius-sm: 6px; --dsw-radius-md: 8px; --dsw-font-family: "Segoe UI", "Microsoft YaHei", sans-serif;
  --dsw-alias-state-business-primary: #1a6dff; --dsw-alias-state-error-primary: #d93025;
  --dsw-alias-state-warn-primary: #b46a00; --dsw-alias-state-warn-tertiary: rgba(180,106,0,.1);
  --dsw-alias-state-warn-label: #8a5200; --dsw-alias-label-primary: #17191c;
  --dsw-alias-label-secondary: #4b525c; --dsw-alias-label-tertiary: #737b87;
  --dsw-alias-border-l1: #e3e6eb; --dsw-alias-border-l2: #cfd4dc; --dsw-alias-border-l3: #adb5c0;
  --dsw-alias-bg-layer-1: #ffffff; --dsw-alias-bg-layer-2: #f5f6f8; --dsw-alias-bg-layer-3: #eceef2;
  --dsw-alias-button-primary-fill: #17191c; --dsw-alias-state-purple-primary: #9858e8;
}
.host-view { position: relative; width: 1000px; height: 900px; overflow: hidden; background: #e9ecf0; }
.host-aside { position: absolute; top: 128px; right: 8px; width: 300px; height: 626px; padding: 6px 1px 6px 8px; border-right: 2px solid transparent; border-radius: 8px; background: #fff; overflow-y: auto; overscroll-behavior: contain; scrollbar-gutter: stable; }
.native-filler { height: 150px; background: #f0f2f5; }
.host-section { position: relative; padding: 4px 0 6px; }
.host-section-head { height: 33px; font: 12px sans-serif; }
</style></head><body>
<div class="host-view" id="host-view">
  <aside class="host-aside" id="host-aside">
    <div class="native-filler" id="native-filler"></div>
    <section class="host-section">
      <div class="host-section-head">外部运行</div>
      <div class="host-section-body">
        <div data-slot="conversation.session.panel.section" style="display: contents;">
          <div class="agm-section" id="visible-panel" data-agm-section="" data-agm-surface="panel">
            <style>${clientCssText()}</style>
            <div class="agm-topbar"><div class="agm-meta"><span class="agm-meta-count">本会话 0 个运行</span><span class="agm-meta-sep">·</span><span class="agm-meta-time">更新于 17:18:28</span></div><div class="agm-section-actions"><button type="button" class="agm-sidebar-open">在侧边栏打开</button></div></div>
            <div class="agm-defaults" data-expanded="true">
              <div class="agm-defaults-head" data-expanded="true">
                <button type="button" class="agm-defaults-toggle" aria-expanded="true"><span class="agm-defaults-toggle-title">默认模型</span></button>
                <button type="button" class="agm-defaults-refresh" title="重新探测可用模型（跳过缓存）" aria-busy="false" data-busy="false"><svg class="agm-defaults-refresh-icon" width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M13.5 8A5.5 5.5 0 1 1 11.89 4.11" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"></path><path d="M13.5 2.5V5.7H10.3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"></path></svg><span class="agm-defaults-refresh-label">刷新模型列表</span></button>
              </div>
              <form class="agm-defaults-form" id="agm-defaults-form">
                <div class="agm-note" data-kind="muted">AI 调用 <code class="agm-inline-code">run_external_agent</code> 时默认使用这里的模型、思考强度、权限与子代理限制；权限和子代理限制是用户级设置，AI 不能通过工具参数更改；对话中也可以让 AI 指定其他模型。</div>
                <div class="agm-defaults-threshold">
                  <label class="agm-field"><span class="agm-field-label">自动压缩阈值（token）</span><input type="number" class="agm-number agm-threshold" value="320000"></label>
                  <div class="agm-note" data-kind="callout">自动压缩阈值：0 表示禁用；目前仅对 Codex 生效，Antigravity（<code class="agm-inline-code">agy acp 1.5.31</code>）忽略该阈值，只显示上下文占用并使用默认压缩阈值。保存后对新启动的运行生效。</div>
                </div>
                ${row('antigravity', 'Gemini 4 Neon', 'Medium', 'Antigravity 通过指令约束（软限制），不是硬性拦截。0 层 = 不能再启动子代理；1 层 = 子代理不能再启动子代理。')}
                ${row('codex', 'GPT-5.4', 'High', 'Codex 通过启动配置硬性限制（agents.max_depth / max_concurrent_threads_per_session）。0 层 = 不能再启动子代理。')}
                <div class="agm-defaults-actions"><button type="submit" class="agm-defaults-save">保存</button></div>
              </form>
            </div>
            <div class="agm-empty">
              <span class="agm-empty-icon">▣</span>
              <div class="agm-empty-title">本会话还没有外部 agent 运行</div>
              <div class="agm-note" data-kind="muted">AI 在本会话调用 <code class="agm-inline-code">run_external_agent</code>（或 <code class="agm-inline-code">subagent_antigravity</code> / <code class="agm-inline-code">subagent_codex</code>）后会出现在这里。</div>
            </div>
          </div>
        </div>
      </div>
    </section>
  </aside>
</div>
<pre id="agm-panel-layout-result"></pre>
<script>
(function () {
  var host = document.getElementById('host-view')
  var aside = document.getElementById('host-aside')
  var filler = document.getElementById('native-filler')
  var root = document.getElementById('visible-panel')
  var form = document.getElementById('agm-defaults-form')
  var defaults = root.querySelector('.agm-defaults')
  var head = root.querySelector('.agm-defaults-head')
  var toggle = root.querySelector('.agm-defaults-toggle')
  var title = root.querySelector('.agm-defaults-toggle-title')
  var refresh = root.querySelector('.agm-defaults-refresh')
  var save = root.querySelector('.agm-defaults-save')
  var empty = root.querySelector('.agm-empty')
  function round(n) { return Math.round(n * 100) / 100 }
  function rect(el) { var r = el.getBoundingClientRect(); return { top: round(r.top), bottom: round(r.bottom), height: round(r.height), width: round(r.width), left: round(r.left), right: round(r.right) } }
  function measure(asideH, fillerH, width) {
    aside.style.height = asideH + 'px'
    aside.style.width = width + 'px'
    filler.style.height = fillerH + 'px'
    root.style.maxHeight = ''
    root.scrollTop = 0
    aside.scrollTop = 0
    form.scrollTop = 0
    var cssStyle = getComputedStyle(root)
    var formStyle = getComputedStyle(form)
    var defaultsStyle = getComputedStyle(defaults)
    var cssCap = Math.max(0, innerHeight - 300)
    var cssState = {
      computedMaxHeight: cssStyle.maxHeight, cap: cssCap,
      root: rect(root), clientHeight: root.clientHeight, scrollHeight: root.scrollHeight, clientWidth: root.clientWidth, scrollWidth: root.scrollWidth,
      overflowY: cssStyle.overflowY, overflowX: cssStyle.overflowX, overscrollBehavior: cssStyle.overscrollBehavior,
      scrollbarWidth: cssStyle.scrollbarWidth, webkitScrollbarWidth: getComputedStyle(root, '::-webkit-scrollbar').width,
      thumb: getComputedStyle(root, '::-webkit-scrollbar-thumb').backgroundColor,
      aside: rect(aside), asideClientHeight: aside.clientHeight,
      defaults: rect(defaults), defaultsHeight: defaults.clientHeight, defaultsScrollHeight: defaults.scrollHeight, defaultsOverflowY: defaultsStyle.overflowY,
      form: rect(form), formOverflowY: formStyle.overflowY, formOverscrollBehaviorY: formStyle.overscrollBehaviorY,
      formScrollbarWidth: formStyle.scrollbarWidth, formWebkitScrollbarWidth: getComputedStyle(form, '::-webkit-scrollbar').width,
      formThumb: getComputedStyle(form, '::-webkit-scrollbar-thumb').backgroundColor,
      save: rect(save), empty: rect(empty),
      head: rect(head), toggle: rect(toggle), title: rect(title), refresh: rect(refresh),
      refreshLabel: rect(refresh.querySelector('.agm-defaults-refresh-label')),
      headClientWidth: head.clientWidth, headScrollWidth: head.scrollWidth,
      titleClientWidth: title.clientWidth, titleScrollWidth: title.scrollWidth,
      refreshClientWidth: refresh.clientWidth, refreshScrollWidth: refresh.scrollWidth,
    }
    var available = Math.floor(aside.clientHeight - 8)
    root.style.maxHeight = available + 'px'
    root.scrollTop = 0
    aside.scrollTop = 0
    var beforeRootRect = rect(root)
    var beforeAsideRect = rect(aside)
    var viewTop = beforeAsideRect.top
    var viewBottom = viewTop + aside.clientHeight
    var beforeReveal = { root: beforeRootRect, aside: beforeAsideRect, asideClientHeight: aside.clientHeight, asideScrollHeight: aside.scrollHeight, asideScrollTop: aside.scrollTop, viewTop: viewTop, viewBottom: viewBottom }
    var rootRectBefore = beforeRootRect
    var delta = rootRectBefore.bottom > viewBottom ? rootRectBefore.bottom - viewBottom : rootRectBefore.top < viewTop ? rootRectBefore.top - viewTop : 0
    var maxScroll = Math.max(0, aside.scrollHeight - aside.clientHeight)
    aside.scrollTop = Math.max(0, Math.min(maxScroll, aside.scrollTop + delta))
    var afterReveal = { root: rect(root), aside: rect(aside), asideScrollTop: aside.scrollTop, asideScrollMax: maxScroll, delta: delta, viewTop: viewTop, viewBottom: viewBottom }
    var beforeInner = {
      root: rect(root), rootScrollTop: root.scrollTop, asideScrollTop: aside.scrollTop,
      defaults: rect(defaults), toggle: rect(toggle), refresh: rect(refresh), head: rect(head), form: rect(form), empty: rect(empty), save: rect(save),
    }
    form.scrollTop = form.scrollHeight
    var innerScrollMax = form.scrollTop
    var afterInner = {
      root: rect(root), rootScrollTop: root.scrollTop, asideScrollTop: aside.scrollTop,
      defaults: rect(defaults), toggle: rect(toggle), refresh: rect(refresh), head: rect(head), form: rect(form), save: rect(save), empty: rect(empty),
      innerScrollMax: innerScrollMax, innerOverflow: form.scrollHeight - form.clientHeight,
      formClientHeight: form.clientHeight, formScrollHeight: form.scrollHeight,
    }
    form.scrollTop = 0
    root.scrollTop = 0
    aside.scrollTop = 0
    return { input: { asideH: asideH, fillerH: fillerH, width: width }, css: cssState, beforeReveal: beforeReveal, afterReveal: afterReveal, beforeInner: beforeInner, afterInner: afterInner, available: available, inlineMaxHeight: root.style.maxHeight }
  }
  var cases = []
  var inputs = [[626, 385, 313], [626, 150, 300], [826, 420, 380], [480, 385, 313]]
  for (var i = 0; i < inputs.length; i++) cases.push(measure(inputs[i][0], inputs[i][1], inputs[i][2]))
  host.style.setProperty('--dsw-alias-border-l2', '#3a4150')
  var darkThumb = {
    root: getComputedStyle(root, '::-webkit-scrollbar-thumb').backgroundColor,
    form: getComputedStyle(form, '::-webkit-scrollbar-thumb').backgroundColor,
  }
  host.style.removeProperty('--dsw-alias-border-l2')
  form.style.display = 'none'
  defaults.setAttribute('data-expanded', 'false')
  head.setAttribute('data-expanded', 'false')
  root.style.maxHeight = ''
  aside.style.height = '626px'
  aside.style.width = '313px'
  filler.style.height = '385px'
  root.scrollTop = 0
  aside.scrollTop = 0
  var shortContent = {
    clientHeight: root.clientHeight, scrollHeight: root.scrollHeight, asideOverflow: aside.scrollHeight - aside.clientHeight,
    defaults: rect(defaults), toggle: rect(toggle), refresh: rect(refresh), head: rect(head), dataExpanded: defaults.getAttribute('data-expanded'),
  }
  form.style.display = ''
  defaults.setAttribute('data-expanded', 'true')
  head.setAttribute('data-expanded', 'true')
  document.getElementById('agm-panel-layout-result').textContent = JSON.stringify({ viewportHeight: innerHeight, cases: cases, darkThumb: darkThumb, shortContent: shortContent })
})()
</script></body></html>`
}

test('aside-hosted panel surface bounds the form to the host scrollport and can reveal the full root before scrolling inside it', (t) => {
  const browser = findChromiumBrowser()
  if (!browser) {
    t.skip('No local Chromium browser found for the layout regression; set AGM_TEST_BROWSER to run it')
    return
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agm-aside-layout-'))
  try {
    const htmlFile = path.join(tmp, 'panel.html')
    fs.writeFileSync(htmlFile, asidePanelLayoutFixture(), 'utf8')
    const run = spawnSync(browser, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
      '--user-data-dir=' + path.join(tmp, 'profile'),
      '--window-size=1000,900', '--virtual-time-budget=1500', '--dump-dom',
      'file:///' + htmlFile.replace(/\\/g, '/'),
    ], { encoding: 'utf8', timeout: 45000, maxBuffer: 8 * 1024 * 1024, windowsHide: true })
    assert.equal(run.error, undefined, 'headless browser launched: ' + (run.error && run.error.message))
    assert.equal(run.status, 0, 'headless browser exit status; stderr: ' + String(run.stderr || '').slice(0, 800))
    const match = /<pre id="agm-panel-layout-result">([\s\S]*?)<\/pre>/.exec(run.stdout)
    assert.ok(match, 'panel layout result serialized into the DOM')
    const decoded = match[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    const layout = JSON.parse(decoded)
    assert.equal(layout.cases.length, 4)
    for (const item of layout.cases) {
      const label = item.input.asideH + '/' + item.input.fillerH + '/' + item.input.width
      const css = item.css
      assert.equal(css.overflowY, 'auto', label + ': panel root keeps its vertical overflow contract')
      assert.equal(css.overflowX, 'hidden', label + ': panel root hides horizontal overflow')
      assert.equal(css.overscrollBehavior, 'contain', label + ': expanded form contains wheel overscroll at the host boundary')
      assert.equal(css.scrollbarWidth, 'thin', label + ': panel root opts into a visible scrollbar')
      assert.equal(css.webkitScrollbarWidth, '6px', label + ': panel root reuses the themed 6px scrollbar')
      assert.notEqual(css.thumb, 'rgba(0, 0, 0, 0)', label + ': panel scrollbar thumb has a visible themed color')
      assert.equal(css.computedMaxHeight, css.cap + 'px', label + ': CSS max-height follows the dynamic viewport with the aside reserve')
      assert.ok(css.clientHeight <= css.cap + 1, label + ': panel height is capped even before layout script refines it: ' + css.clientHeight)
      assert.equal(css.scrollWidth <= css.clientWidth, true, label + ': no horizontal overflow in the panel')
      assert.equal(css.defaults.height, 360, label + ': expanded defaults window is fixed at 360px even under the CSS-only aside cap')
      assert.equal(css.defaultsOverflowY, 'hidden', label + ': fixed window still clips its rounded corners')
      assert.ok(css.refresh.width > 0 && css.refresh.height > 0, label + ': refresh button is visible in the fixed header')
      assert.ok(css.refresh.left >= css.toggle.right - 0.5, label + ': refresh button sits beside the toggle without overlapping it: ' + JSON.stringify(css))
      assert.ok(css.refresh.right <= css.defaults.right - 0.5, label + ': refresh button stays inside the card')
      assert.ok(css.refresh.top >= css.defaults.top - 0.5 && css.refresh.bottom <= css.toggle.bottom + 0.5, label + ': refresh button stays inside the fixed title bar')
      assert.ok(css.title.right <= css.toggle.right + 0.5, label + ': title stays inside the toggle')
      assert.ok(css.headScrollWidth <= css.headClientWidth + 1, label + ': header content does not overflow horizontally')
      assert.ok(css.titleScrollWidth <= css.titleClientWidth + 1, label + ': title text is not truncated')
      assert.ok(css.refreshScrollWidth <= css.refreshClientWidth + 1, label + ': refresh button label is not clipped')
      assert.ok(css.refreshLabel.right <= css.refresh.right + 0.5, label + ': refresh label fits inside its button')
      assert.ok(css.defaults.top >= css.root.top - 0.5 && css.defaults.bottom <= css.root.bottom + 0.5, label + ': fixed card sits inside the panel root viewport')
      assert.ok(css.form.top >= css.defaults.top + 30 && css.form.bottom <= css.defaults.bottom - 0.5, label + ': form viewport occupies the body below the fixed title bar')
      assert.equal(css.formOverflowY, 'auto', label + ': form viewport owns the configuration scrolling')
      assert.equal(css.formOverscrollBehaviorY, 'contain', label + ': form overscroll is contained inside the fixed window')
      assert.equal(css.formScrollbarWidth, 'thin', label + ': form viewport requests a thin themed scrollbar')
      assert.equal(css.formWebkitScrollbarWidth, '6px', label + ': form viewport uses the 6px themed scrollbar')
      assert.equal(css.formThumb, 'rgb(207, 212, 220)', label + ': form scrollbar thumb has the light-theme border color')
      assert.ok(css.empty.top >= css.defaults.bottom - 0.5, label + ': empty state flows after the fixed defaults window')

      assert.ok(item.inlineMaxHeight === item.available + 'px', label + ': measured aside height tightens the panel cap: ' + item.inlineMaxHeight)
      assert.ok(item.beforeReveal.root.height <= item.beforeReveal.asideClientHeight - 8 + 1, label + ': constrained root fits within the aside viewport')
      assert.ok(item.beforeReveal.root.bottom > item.beforeReveal.viewBottom - 0.5, label + ': the expanded root starts clipped at the host viewport bottom')
      assert.ok(item.afterReveal.root.top >= item.afterReveal.viewTop - 0.5 && item.afterReveal.root.bottom <= item.afterReveal.viewBottom + 0.5, label + ': programmatic host scroll reveals the full root: ' + JSON.stringify(item.afterReveal))
      assert.ok(item.afterReveal.asideScrollTop > 0 && item.afterReveal.asideScrollTop <= item.afterReveal.asideScrollMax + 0.5, label + ': host scroll stays within its real scroll range')
      assert.ok(item.afterInner.innerScrollMax > 100, label + ': form viewport can scroll to the save button inside the fixed window')
      assert.ok(item.afterInner.innerOverflow > 100, label + ': long form overflows the inner viewport by its own scroll extent')
      assert.equal(item.afterInner.asideScrollTop, item.afterReveal.asideScrollTop, label + ': scrolling the form does not move the host aside')
      assert.equal(item.afterInner.rootScrollTop, 0, label + ': scrolling the form does not move the outer panel root')
      assert.ok(item.afterInner.root.top >= item.afterReveal.viewTop - 0.5 && item.afterInner.root.bottom <= item.afterReveal.viewBottom + 0.5, label + ': root stays visible in the host after inner scrolling')
      assert.deepEqual(item.afterInner.defaults, item.beforeInner.defaults, label + ': fixed window rect stays stable while the form scrolls')
      assert.deepEqual(item.afterInner.toggle, item.beforeInner.toggle, label + ': title bar stays pinned at the top of the fixed window')
      assert.deepEqual(item.afterInner.refresh, item.beforeInner.refresh, label + ': refresh button stays pinned while the form scrolls')
      assert.deepEqual(item.afterInner.head, item.beforeInner.head, label + ': fixed header rect stays stable while the form scrolls')
      assert.deepEqual(item.afterInner.form, item.beforeInner.form, label + ': form viewport rect stays stable while its contents scroll')
      assert.equal(item.afterInner.defaults.height, 360, label + ': window keeps its fixed height after scrolling')
      assert.ok(item.afterInner.save.top >= item.afterInner.form.top - 0.5 && item.afterInner.save.bottom <= item.afterInner.form.bottom + 0.5, label + ': save button is fully visible inside the form viewport at the bottom: ' + JSON.stringify(item.afterInner))
      if (item.available >= 600) {
        assert.ok(item.afterInner.empty.top >= item.afterInner.root.top - 0.5 && item.afterInner.empty.bottom <= item.afterInner.root.bottom + 0.5, label + ': root, fixed window and empty state are all visible together in a normal-aside viewport')
      } else {
        assert.ok(item.afterInner.root.height <= item.available + 1, label + ': short aside still caps the root to its available height')
        assert.ok(item.afterInner.empty.bottom >= item.afterInner.root.bottom - 1, label + ': very short aside leaves the empty state to the outer root scroller rather than shrinking the fixed window')
      }
    }
    assert.deepEqual(layout.darkThumb, { root: 'rgb(58, 65, 80)', form: 'rgb(58, 65, 80)' }, 'root and form scrollbar thumbs follow the host border token in dark theme')
    assert.equal(layout.shortContent.dataExpanded, 'false', 'collapsed card drops the expanded window state')
    assert.ok(layout.shortContent.defaults.height > 0 && layout.shortContent.defaults.height < 60, 'collapsed card shows only its title bar: ' + layout.shortContent.defaults.height)
    assert.ok(layout.shortContent.refresh.width > 0 && layout.shortContent.refresh.height > 0, 'collapsed aside card keeps the refresh button visible')
    assert.ok(layout.shortContent.refresh.left >= layout.shortContent.toggle.right - 0.5, 'collapsed aside refresh button does not overlap the toggle')
    assert.ok(layout.shortContent.refresh.right <= layout.shortContent.defaults.right - 0.5, 'collapsed aside refresh button stays inside the card')
    assert.ok(layout.shortContent.refresh.bottom <= layout.shortContent.defaults.bottom - 0.5, 'collapsed aside refresh button stays inside the header')
    assert.ok(layout.shortContent.scrollHeight <= layout.shortContent.clientHeight + 1, 'collapsed short content does not overflow inside the panel')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

function permissionFieldLayoutFixture() {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>AGM permission field layout regression</title>
<style>
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
:root {
  --dsw-radius-sm: 6px; --dsw-radius-md: 8px;
  --dsw-alias-state-business-primary: #1a6dff; --dsw-alias-state-purple-primary: #9858e8;
  --dsw-alias-label-primary: #17191c; --dsw-alias-label-secondary: #4b525c; --dsw-alias-label-tertiary: #737b87;
  --dsw-alias-border-l1: #e3e6eb; --dsw-alias-border-l2: #cfd4dc;
  --dsw-alias-bg-layer-1: #ffffff; --dsw-alias-bg-layer-2: #f5f6f8; --dsw-alias-bg-layer-3: #eceef2;
  --dsw-font-family: "Segoe UI", "Microsoft YaHei", sans-serif;
}
</style>
<style>${clientCssText()}</style></head><body>
<div id="host" style="width: 313px;">
  <div class="agm-section" data-agm-surface="sidebar">
    <div class="agm-defaults" data-expanded="true">
      <form class="agm-defaults-form">
        <div class="agm-defaults-row" data-harness="antigravity">
          <div class="agm-defaults-harness">Antigravity</div>
          <div class="agm-defaults-grid" data-layout="harness" data-probe="harness">
            <label class="agm-field" data-probe="model"><span class="agm-field-label">默认模型</span><span class="agm-select-wrap"><select class="agm-select"><option>Gemini 4 Neon</option></select><span class="agm-select-chevron"></span></span></label>
            <label class="agm-field" data-probe="effort"><span class="agm-field-label">默认思考强度</span><span class="agm-select-wrap"><select class="agm-select"><option>Medium</option></select><span class="agm-select-chevron"></span></span></label>
            <label class="agm-field agm-field-inline" data-probe="permission"><span class="agm-field-label">权限</span><span class="agm-select-wrap"><select class="agm-select"><option value="readonly">只读</option><option value="allow">允许</option><option value="auto" selected>自动批准</option></select><span class="agm-select-chevron"></span></span></label>
          </div>
          <div class="agm-note" data-kind="muted">「只读」不可写入；「允许」可修改文件和执行命令，审批会暂停等待你确认；「自动批准」在保留现有沙箱限制下自动放行审批（不会取消沙箱，也不会代答提问）。可写权限在 Git 仓库内默认新建独立工作树，仓库外原地运行。只有用户能更改权限，AI 无法通过工具参数修改。</div>
          <div class="agm-subagent">
            <label class="agm-checkbox"><input type="checkbox" checked><span>允许执行子代理</span></label>
            <div class="agm-defaults-grid" data-probe="limits">
              <label class="agm-field"><span class="agm-field-label">嵌套层数上限（0–8）</span><input type="number" class="agm-number" value="1"></label>
              <label class="agm-field"><span class="agm-field-label">同时运行上限（1–16）</span><input type="number" class="agm-number" value="2"></label>
            </div>
          </div>
        </div>
      </form>
    </div>
  </div>
</div>
<pre id="agm-permission-layout-result"></pre>
<script>
(function () {
  var host = document.getElementById('host')
  var permission = document.querySelector('[data-probe="permission"]')
  var label = permission.querySelector('.agm-field-label')
  var wrap = permission.querySelector('.agm-select-wrap')
  var select = wrap.querySelector('.agm-select')
  var form = document.querySelector('.agm-defaults-form')
  var row = document.querySelector('.agm-defaults-row')
  var grid = document.querySelector('[data-probe="harness"]')
  function round(n) { return Math.round(n * 100) / 100 }
  function rect(el) { var r = el.getBoundingClientRect(); return { top: round(r.top), bottom: round(r.bottom), left: round(r.left), right: round(r.right), width: round(r.width), height: round(r.height) } }
  function overflow(el) { return { clientWidth: el.clientWidth, scrollWidth: el.scrollWidth } }
  function measure(width) {
    host.style.width = width + 'px'
    var ps = getComputedStyle(permission)
    var ws = getComputedStyle(wrap)
    var limits = getComputedStyle(document.querySelector('[data-probe="limits"]'))
    return {
      width: width,
      permission: { display: ps.display, flexDirection: ps.flexDirection, alignItems: ps.alignItems, justifyContent: ps.justifyContent, columnGap: ps.columnGap, rowGap: ps.rowGap, rect: rect(permission), overflow: overflow(permission) },
      label: { rect: rect(label) },
      wrap: { width: ws.width, flexShrink: ws.flexShrink, rect: rect(wrap) },
      select: { rect: rect(select) },
      modelDirection: getComputedStyle(document.querySelector('[data-probe="model"]')).flexDirection,
      effortDirection: getComputedStyle(document.querySelector('[data-probe="effort"]')).flexDirection,
      limitsColumns: limits.gridTemplateColumns.split(' ').filter(Boolean).length,
      permissionNotes: row.querySelectorAll(':scope > .agm-note').length,
      overflow: { form: overflow(form), row: overflow(row), grid: overflow(grid) },
    }
  }
  var widths = [180, 190, 200, 220, 240, 300, 313, 380]
  document.getElementById('agm-permission-layout-result').textContent = JSON.stringify({ cases: widths.map(measure) })
})()
</script></body></html>`
}

test('permission field keeps its label and unshrunk 112px select on one space-between row after the generic .agm-field rule', (t) => {
  const browser = findChromiumBrowser()
  if (!browser) {
    t.skip('No local Chromium browser found for the permission layout regression; set AGM_TEST_BROWSER to run it')
    return
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agm-permission-layout-'))
  try {
    const htmlFile = path.join(tmp, 'permission.html')
    fs.writeFileSync(htmlFile, permissionFieldLayoutFixture(), 'utf8')
    const run = spawnSync(browser, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
      '--user-data-dir=' + path.join(tmp, 'profile'),
      '--window-size=1000,900', '--virtual-time-budget=1500', '--dump-dom',
      'file:///' + htmlFile.replace(/\\/g, '/'),
    ], { encoding: 'utf8', timeout: 45000, maxBuffer: 8 * 1024 * 1024, windowsHide: true })
    assert.equal(run.error, undefined, 'headless browser launched: ' + (run.error && run.error.message))
    assert.equal(run.status, 0, 'headless browser exit status; stderr: ' + String(run.stderr || '').slice(0, 800))
    const match = /<pre id="agm-permission-layout-result">([\s\S]*?)<\/pre>/.exec(run.stdout)
    assert.ok(match, 'permission layout measurements serialized into the DOM')
    const decoded = match[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    const layout = JSON.parse(decoded)
    assert.deepEqual(layout.cases.map(item => item.width), [180, 190, 200, 220, 240, 300, 313, 380])
    for (const item of layout.cases) {
      const at = 'sidebar width ' + item.width + 'px: '
      const field = item.permission
      const label = item.label.rect
      const wrap = item.wrap.rect
      assert.equal(field.display, 'flex', at + 'permission keeps its flex container')
      assert.equal(field.flexDirection, 'row', at + 'cascaded permission field must be a row, not the generic column')
      assert.equal(field.columnGap, '10px', at + 'the inline column gap wins over the generic field gap')
      assert.equal(item.wrap.width, '112px', at + 'permission .agm-select-wrap keeps its 112px computed width')
      assert.equal(item.wrap.flexShrink, '0', at + 'permission .agm-select-wrap must not shrink')
      assert.ok(Math.abs(wrap.width - 112) <= 0.5, at + 'rendered permission select wrap is 112px wide, got ' + wrap.width)
      assert.ok(Math.abs(item.select.rect.width - 112) <= 0.5, at + 'rendered permission select fills the 112px wrap, got ' + item.select.rect.width)
      assert.ok(Math.abs(label.left - field.rect.left) <= 0.5, at + 'permission label is left-aligned, label=' + JSON.stringify(label) + ' field=' + JSON.stringify(field.rect))
      assert.ok(Math.abs(wrap.right - field.rect.right) <= 0.5, at + 'permission select wrap is right-aligned, wrap=' + JSON.stringify(wrap) + ' field=' + JSON.stringify(field.rect))
      assert.equal(item.modelDirection, 'column', at + 'the model field keeps the generic column layout')
      assert.equal(item.effortDirection, 'column', at + 'the effort field keeps the generic column layout')
      assert.equal(item.limitsColumns, 2, at + 'the subagent number grid keeps its two columns')
      assert.equal(item.permissionNotes, 1, at + 'the permission note stays present below the grid')
      for (const [name, box] of Object.entries(item.overflow)) {
        assert.ok(box.scrollWidth <= box.clientWidth + 1, at + name + ' has no horizontal overflow: ' + JSON.stringify(box))
      }
      assert.ok(field.rect.left >= -0.5 && wrap.left >= label.left && wrap.right <= field.rect.right + 0.5, at + 'permission layout stays inside its field')
      if (item.width >= 220) {
        assert.equal(field.justifyContent, 'space-between', at + 'permission label and select are pushed to opposite ends')
        assert.equal(field.alignItems, 'center', at + 'permission label and select are vertically centered')
        assert.ok(label.right <= wrap.left + 0.5, at + 'permission label sits to the left of the select on the same row without overlap')
        const labelCenter = (label.top + label.bottom) / 2
        const wrapCenter = (wrap.top + wrap.bottom) / 2
        assert.ok(Math.abs(labelCenter - wrapCenter) <= 0.5, at + 'permission label and select share a vertical center, label=' + JSON.stringify(label) + ' wrap=' + JSON.stringify(wrap))
      } else {
        assert.equal(field.rowGap, '4px', at + 'ultra-narrow fallback uses the compact row gap')
        assert.ok(label.bottom + 3.5 <= wrap.top, at + 'ultra-narrow fallback wraps below the natural-width label instead of overflowing, label=' + JSON.stringify(label) + ' wrap=' + JSON.stringify(wrap))
        assert.ok(Math.abs(wrap.top - label.bottom - 4) <= 0.5, at + 'ultra-narrow fallback separates the two flex lines by 4px')
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

function runCardControlLayoutFixture() {
  const runningZhCard = `
    <li class="agm-card" data-status="running" data-harness="codex" data-awaiting="approval" data-case="running-zh">
      <div class="agm-card-bar">
        <button type="button" class="agm-card-head" aria-expanded="true">
          <span class="agm-head-top">
            <span class="agm-caret"></span>
            <span class="agm-harness">Codex</span>
            <span class="agm-awaiting" data-kind="approval">等待审批 (2)</span>
            <span class="agm-status" data-status="running">运行中</span>
          </span>
        </button>
        <div class="agm-run-actions">
          <button type="button" class="agm-stop">停止</button>
        </div>
      </div>
      <div class="agm-card-sub">
        <div class="agm-sub-meta">
          <span class="agm-id">thread-0…cdef</span>
          <span class="agm-model"><span class="agm-chip" data-kind="model">gpt-5.4-codex</span><span class="agm-chip" data-kind="effort">xhigh</span></span>
        </div>
        <div class="agm-control-strip">
          <span class="agm-control-badge" data-kind="turn">第 3 轮</span>
          <span class="agm-control-badge" data-kind="source" data-source="steer-queue">排队转入</span>
          <span class="agm-control-badge" data-kind="queue">排队 2 条</span>
          <span class="agm-control-badge" data-kind="approval">等待审批 (1)</span>
          <span class="agm-control-badge" data-kind="question">等待回答 (1)</span>
        </div>
      </div>
    </li>`
  const runningEnCard = `
    <li class="agm-card" data-status="running" data-harness="antigravity" data-awaiting="approval" data-case="running-en">
      <div class="agm-card-bar">
        <button type="button" class="agm-card-head" aria-expanded="true">
          <span class="agm-head-top">
            <span class="agm-caret"></span>
            <span class="agm-harness">Antigravity</span>
            <span class="agm-awaiting" data-kind="approval">Awaiting approval (2)</span>
            <span class="agm-status" data-status="running">Running</span>
          </span>
        </button>
        <div class="agm-run-actions">
          <button type="button" class="agm-stop">Stop</button>
        </div>
      </div>
      <div class="agm-card-sub">
        <div class="agm-sub-meta">
          <span class="agm-id">conv-abc…7890</span>
          <span class="agm-model"><span class="agm-chip" data-kind="model">gemini-4-neon</span><span class="agm-chip" data-kind="effort">high</span></span>
        </div>
        <div class="agm-control-strip">
          <span class="agm-control-badge" data-kind="turn">Turn 3</span>
          <span class="agm-control-badge" data-kind="source" data-source="steer-queue">From queue</span>
          <span class="agm-control-badge" data-kind="queue">2 queued</span>
          <span class="agm-control-badge" data-kind="approval">Awaiting approval (1)</span>
          <span class="agm-control-badge" data-kind="question">Awaiting answer (1)</span>
        </div>
      </div>
    </li>`
  const interruptedZhCard = `
    <li class="agm-card" data-status="interrupted" data-harness="codex" data-case="interrupted-zh">
      <div class="agm-card-bar">
        <button type="button" class="agm-card-head" aria-expanded="false">
          <span class="agm-head-top">
            <span class="agm-caret"></span>
            <span class="agm-harness">Codex</span>
            <span class="agm-status" data-status="interrupted">已中断·结果待核实</span>
          </span>
        </button>
      </div>
      <div class="agm-card-sub">
        <div class="agm-sub-meta">
          <span class="agm-id">thread-h…3456</span>
          <span class="agm-model"><span class="agm-chip" data-kind="model">gpt-5.4</span><span class="agm-chip" data-kind="effort">high</span></span>
          <span class="agm-sub-time">16:20:05</span>
        </div>
        <div class="agm-control-strip">
          <span class="agm-control-badge" data-kind="turn">第 2 轮</span>
          <span class="agm-control-badge" data-kind="source" data-source="continue">续跑</span>
          <span class="agm-control-badge" data-kind="recovered" data-tone="warn">已从账本恢复</span>
        </div>
        <span class="agm-head-summary" data-kind="last">最后一步 · 工具调用</span>
      </div>
    </li>`
  const interruptedEnCard = `
    <li class="agm-card" data-status="interrupted" data-harness="codex" data-case="interrupted-en">
      <div class="agm-card-bar">
        <button type="button" class="agm-card-head" aria-expanded="false">
          <span class="agm-head-top">
            <span class="agm-caret"></span>
            <span class="agm-harness">Codex</span>
            <span class="agm-status" data-status="interrupted">Interrupted · verify</span>
          </span>
        </button>
      </div>
      <div class="agm-card-sub">
        <div class="agm-sub-meta">
          <span class="agm-id">thread-h…3456</span>
          <span class="agm-model"><span class="agm-chip" data-kind="model">gpt-5.4</span><span class="agm-chip" data-kind="effort">high</span></span>
          <span class="agm-sub-time">16:20:05</span>
        </div>
        <div class="agm-control-strip">
          <span class="agm-control-badge" data-kind="turn">Turn 2</span>
          <span class="agm-control-badge" data-kind="source" data-source="continue">Continued</span>
          <span class="agm-control-badge" data-kind="recovered" data-tone="warn">Recovered</span>
        </div>
        <span class="agm-head-summary" data-kind="last">Last step · Tool call</span>
      </div>
    </li>`
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>AGM RunCard control layout regression</title>
<style>
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
:root {
  --dsw-radius-sm: 6px; --dsw-radius-md: 8px;
  --dsw-alias-state-business-primary: #1a6dff; --dsw-alias-state-business-tertiary: rgba(26,109,255,.12);
  --dsw-alias-state-success-primary: #14865a; --dsw-alias-state-success-tertiary: rgba(20,134,90,.12);
  --dsw-alias-state-error-primary: #d93025; --dsw-alias-state-warn-primary: #b46a00;
  --dsw-alias-state-warn-tertiary: rgba(180,106,0,.1); --dsw-alias-state-warn-label: #8a5200;
  --dsw-alias-state-purple-primary: #9858e8;
  --dsw-alias-label-primary: #17191c; --dsw-alias-label-secondary: #4b525c; --dsw-alias-label-tertiary: #737b87;
  --dsw-alias-border-l1: #e3e6eb; --dsw-alias-border-l2: #cfd4dc; --dsw-alias-border-l3: #adb5c0;
  --dsw-alias-bg-layer-1: #ffffff; --dsw-alias-bg-layer-2: #f5f6f8; --dsw-alias-bg-layer-3: #eceef2;
  --dsw-font-family: "Segoe UI", "Microsoft YaHei", sans-serif; --dsw-font-mono: Consolas, monospace;
}
</style>
<style>${clientCssText()}</style></head><body>
<div id="host" style="width: 300px;">
  <div class="agm-section" data-agm-surface="sidebar">
    <ul class="agm-runs-list">${runningZhCard}${runningEnCard}${interruptedZhCard}${interruptedEnCard}</ul>
  </div>
</div>
<pre id="agm-control-layout-result"></pre>
<script>
(function () {
  var host = document.getElementById('host')
  var section = host.querySelector('.agm-section')
  function round(n) { return Math.round(n * 100) / 100 }
  function rect(el) { var r = el.getBoundingClientRect(); return { top: round(r.top), bottom: round(r.bottom), left: round(r.left), right: round(r.right), width: round(r.width), height: round(r.height) } }
  function overlaps(a, b) {
    return a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5
  }
  function checkPairs(els) {
    var hits = []
    var rects = els.map(rect)
    for (var i = 0; i < rects.length; i++) {
      for (var j = i + 1; j < rects.length; j++) {
        if (overlaps(rects[i], rects[j])) hits.push([els[i].className + ':' + els[i].textContent, els[j].className + ':' + els[j].textContent])
      }
    }
    return hits
  }
  function measure(width) {
    host.style.width = width + 'px'
    var cards = Array.prototype.slice.call(section.querySelectorAll('.agm-card')).map(function (card) {
      var cr = rect(card)
      var badges = Array.prototype.slice.call(card.querySelectorAll('.agm-control-badge'))
      var headItems = Array.prototype.slice.call(card.querySelectorAll('.agm-head-top > *'))
      var stop = card.querySelector('.agm-stop')
      var strip = card.querySelector('.agm-control-strip')
      var outOfBounds = badges.filter(function (el) {
        var r = rect(el)
        return r.left < cr.left - 0.5 || r.right > cr.right + 0.5 || r.width <= 0 || r.height <= 0
      }).map(function (el) { return el.textContent })
      var headOutOfBounds = headItems.filter(function (el) {
        var r = rect(el)
        return r.left < cr.left - 0.5 || r.right > cr.right + 0.5 || r.width <= 0 || r.height <= 0
      }).map(function (el) { return el.textContent })
      var stopOk = true
      var stopOverlapsHead = false
      if (stop) {
        var sr = rect(stop)
        var hr = rect(card.querySelector('.agm-card-head'))
        stopOk = sr.width > 0 && sr.height > 0 && sr.left >= cr.left - 0.5 && sr.right <= cr.right + 0.5 && stop.scrollWidth <= stop.clientWidth + 1
        stopOverlapsHead = overlaps(sr, hr)
      }
      return {
        name: card.getAttribute('data-case'),
        cardScrollWidth: card.scrollWidth,
        cardClientWidth: card.clientWidth,
        stripScrollWidth: strip.scrollWidth,
        stripClientWidth: strip.clientWidth,
        badgeOverlaps: checkPairs(badges),
        headOverlaps: checkPairs(headItems),
        outOfBounds: outOfBounds,
        headOutOfBounds: headOutOfBounds,
        stopOk: stopOk,
        stopOverlapsHead: stopOverlapsHead,
      }
    })
    return {
      width: width,
      sectionScrollWidth: section.scrollWidth,
      sectionClientWidth: section.clientWidth,
      cards: cards,
    }
  }
  document.getElementById('agm-control-layout-result').textContent = JSON.stringify({ cases: [300, 313].map(measure) })
})()
</script></body></html>`
}

test('RunCard control badges and interrupted header fit without overlap or overflow at 300px and 313px in zh and en', (t) => {
  const browser = findChromiumBrowser()
  if (!browser) {
    t.skip('No local Chromium browser found for the RunCard control layout regression; set AGM_TEST_BROWSER to run it')
    return
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agm-runcard-control-layout-'))
  try {
    const htmlFile = path.join(tmp, 'runcard-control.html')
    fs.writeFileSync(htmlFile, runCardControlLayoutFixture(), 'utf8')
    const run = spawnSync(browser, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
      '--user-data-dir=' + path.join(tmp, 'profile'),
      '--window-size=1000,900', '--virtual-time-budget=1500', '--dump-dom',
      'file:///' + htmlFile.replace(/\\/g, '/'),
    ], { encoding: 'utf8', timeout: 45000, maxBuffer: 8 * 1024 * 1024, windowsHide: true })
    assert.equal(run.error, undefined, 'headless browser launched: ' + (run.error && run.error.message))
    assert.equal(run.status, 0, 'headless browser exit status; stderr: ' + String(run.stderr || '').slice(0, 800))
    const match = /<pre id="agm-control-layout-result">([\s\S]*?)<\/pre>/.exec(run.stdout)
    assert.ok(match, 'RunCard control layout result serialized into DOM')
    const decoded = match[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    const layout = JSON.parse(decoded)
    assert.equal(layout.cases.length, 2)
    for (const view of layout.cases) {
      assert.ok(view.sectionScrollWidth <= view.sectionClientWidth + 1, `width ${view.width}: section has no horizontal overflow`)
      for (const card of view.cards) {
        const label = `width ${view.width} / ${card.name}`
        assert.ok(card.cardScrollWidth <= card.cardClientWidth + 1, `${label}: card has no horizontal overflow (${card.cardScrollWidth} > ${card.cardClientWidth})`)
        assert.ok(card.stripScrollWidth <= card.stripClientWidth + 1, `${label}: control strip has no horizontal overflow`)
        assert.deepEqual(card.badgeOverlaps, [], `${label}: control badges do not overlap`)
        assert.deepEqual(card.headOverlaps, [], `${label}: header items do not overlap`)
        assert.deepEqual(card.outOfBounds, [], `${label}: control badges stay inside card`)
        assert.deepEqual(card.headOutOfBounds, [], `${label}: header items stay inside card`)
        assert.equal(card.stopOk, true, `${label}: stop button fits unclipped`)
        assert.equal(card.stopOverlapsHead, false, `${label}: stop button does not overlap card head`)
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

function runCardDetailsLayoutFixture() {
  const longLine = 'PASS_OR_FAIL_VERY_LONG_UNBROKEN_TOKEN_' + '0123456789abcdef'.repeat(12)
  const manyLines = Array.from({ length: 28 }, (_, i) => `line ${i + 1}: ${longLine}`).join('\n')
  const makeCard = (name, lang) => {
    const isZh = lang === 'zh'
    return `
      <li class="agm-card" data-status="running" data-harness="codex" data-case="${name}">
        <div class="agm-card-bar">
          <button type="button" class="agm-card-head" aria-expanded="true">
            <span class="agm-head-top">
              <span class="agm-caret"></span>
              <span class="agm-harness">Codex</span>
              <span class="agm-status" data-status="running">${isZh ? '运行中' : 'Running'}</span>
            </span>
          </button>
          <div class="agm-run-actions">
            <button type="button" class="agm-stop">${isZh ? '停止' : 'Stop'}</button>
          </div>
        </div>
        <div class="agm-card-sub">
          <div class="agm-sub-meta">
            <span class="agm-id">thread-0…cdef</span>
            <span class="agm-model"><span class="agm-chip" data-kind="model">gpt-5.4</span></span>
          </div>
          <div class="agm-control-strip">
            <span class="agm-control-badge" data-kind="turn">${isZh ? '第 2 轮' : 'Turn 2'}</span>
            <span class="agm-control-badge" data-kind="output" data-tone="error">${isZh ? '输出 3 · 1 失败' : '3 outputs · 1 failed'}</span>
          </div>
        </div>
        <div class="agm-body">
          <div class="agm-title"><span class="agm-title-main"><span class="agm-title-text">Verify output &amp; diff layout</span></span></div>
          <div class="agm-details" data-open="true">
            <button type="button" class="agm-details-toggle" aria-expanded="true">
              <span>${isZh ? '输出与变更' : 'Output &amp; changes'}</span>
              <span class="agm-details-count">3</span>
              <span class="agm-details-fail">${isZh ? '1 失败' : '1 failed'}</span>
              <span class="agm-details-caret">▾</span>
            </button>
            <div class="agm-details-body">
              <div class="agm-artifact-list">
                <div class="agm-artifact" data-kind="test" data-status="failed">
                  <button type="button" class="agm-artifact-head" aria-expanded="true">
                    <span class="agm-artifact-kind" data-kind="test">${isZh ? '测试' : 'Test'}</span>
                    <span class="agm-artifact-title">node --test test/very_long_suite_name_without_breaks_0123456789.test.mjs</span>
                    <span class="agm-artifact-badges">
                      <span class="agm-artifact-meta">${isZh ? '退出 1' : 'exit 1'}</span>
                      <span class="agm-artifact-status" data-status="failed">${isZh ? '失败' : 'Failed'}</span>
                    </span>
                  </button>
                  <pre class="agm-output-pre">${manyLines}</pre>
                </div>
                <div class="agm-artifact" data-kind="test" data-status="passed">
                  <button type="button" class="agm-artifact-head" aria-expanded="false">
                    <span class="agm-artifact-kind" data-kind="test">${isZh ? '测试' : 'Test'}</span>
                    <span class="agm-artifact-title" data-clamped="true">pytest -q tests/unit/test_smoke.py</span>
                    <span class="agm-artifact-badges">
                      <span class="agm-artifact-meta">${isZh ? '退出 0' : 'exit 0'}</span>
                      <span class="agm-artifact-status" data-status="passed">${isZh ? '通过' : 'Passed'}</span>
                    </span>
                  </button>
                </div>
                <div class="agm-artifact" data-kind="diff" data-status="done">
                  <button type="button" class="agm-artifact-head" aria-expanded="true">
                    <span class="agm-artifact-kind" data-kind="diff">Diff</span>
                    <span class="agm-artifact-title">src/components/very_long_module_path/panel_renderer.js</span>
                    <span class="agm-artifact-badges">
                      <span class="agm-diff-stat"><span class="agm-diff-add-num">+12</span><span class="agm-diff-del-num">-4</span></span>
                      <span class="agm-artifact-status" data-status="done">${isZh ? '完成' : 'Done'}</span>
                    </span>
                  </button>
                  <div class="agm-diff-view">
                    <div class="agm-diff-line" data-kind="meta">--- a/src/components/panel_renderer.js</div>
                    <div class="agm-diff-line" data-kind="meta">+++ b/src/components/panel_renderer.js</div>
                    <div class="agm-diff-line" data-kind="hunk">@@ -10,4 +10,5 @@</div>
                    <div class="agm-diff-line" data-kind="del">-const oldLongIdentifier = "${longLine}"</div>
                    <div class="agm-diff-line" data-kind="add">+const newLongIdentifier = "${longLine}"</div>
                    ${Array.from({ length: 20 }, (_, i) => `<div class="agm-diff-line" data-kind="${i % 2 === 0 ? 'add' : 'ctx'}">${i % 2 === 0 ? '+' : ' '}const line${i} = ${i}</div>`).join('')}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </li>`
  }
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>AGM RunCard details layout regression</title>
<style>
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
:root {
  --dsw-radius-sm: 6px; --dsw-radius-md: 8px;
  --dsw-alias-state-business-primary: #1a6dff; --dsw-alias-state-business-tertiary: rgba(26,109,255,.12);
  --dsw-alias-state-success-primary: #14865a; --dsw-alias-state-success-tertiary: rgba(20,134,90,.12);
  --dsw-alias-state-error-primary: #d93025; --dsw-alias-state-warn-primary: #b46a00;
  --dsw-alias-state-warn-tertiary: rgba(180,106,0,.1); --dsw-alias-state-warn-label: #8a5200;
  --dsw-alias-state-purple-primary: #9858e8;
  --dsw-alias-label-primary: #17191c; --dsw-alias-label-secondary: #4b525c; --dsw-alias-label-tertiary: #737b87;
  --dsw-alias-border-l1: #e3e6eb; --dsw-alias-border-l2: #cfd4dc; --dsw-alias-border-l3: #adb5c0;
  --dsw-alias-bg-layer-1: #ffffff; --dsw-alias-bg-layer-2: #f5f6f8; --dsw-alias-bg-layer-3: #eceef2;
  --dsw-font-family: "Segoe UI", "Microsoft YaHei", sans-serif; --dsw-font-mono: Consolas, monospace;
}
</style>
<style>${clientCssText()}</style></head><body>
<div id="host" style="width: 300px;">
  <div class="agm-section" data-agm-surface="sidebar">
    <ul class="agm-runs-list">${makeCard('details-zh', 'zh')}${makeCard('details-en', 'en')}</ul>
  </div>
</div>
<pre id="agm-details-layout-result"></pre>
<script>
(function () {
  var host = document.getElementById('host')
  var section = host.querySelector('.agm-section')
  function round(n) { return Math.round(n * 100) / 100 }
  function rect(el) { var r = el.getBoundingClientRect(); return { top: round(r.top), bottom: round(r.bottom), left: round(r.left), right: round(r.right), width: round(r.width), height: round(r.height) } }
  function measure(width) {
    host.style.width = width + 'px'
    var cards = Array.prototype.slice.call(section.querySelectorAll('.agm-card')).map(function (card) {
      var cr = rect(card)
      var pre = card.querySelector('.agm-output-pre')
      var diff = card.querySelector('.agm-diff-view')
      var stop = card.querySelector('.agm-stop')
      var sr = rect(stop)
      var pr = rect(pre)
      var dr = rect(diff)
      return {
        name: card.getAttribute('data-case'),
        cardScrollWidth: card.scrollWidth,
        cardClientWidth: card.clientWidth,
        stopOk: sr.width > 0 && sr.height > 0 && sr.right <= cr.right + 0.5 && stop.scrollWidth <= stop.clientWidth + 1,
        preBounded: pr.height <= 221 && pr.right <= cr.right + 0.5 && pre.scrollHeight > pre.clientHeight && pre.scrollWidth > pre.clientWidth,
        diffBounded: dr.height <= 241 && dr.right <= cr.right + 0.5 && diff.scrollHeight > diff.clientHeight && diff.scrollWidth > diff.clientWidth,
      }
    })
    return { width: width, sectionScrollWidth: section.scrollWidth, sectionClientWidth: section.clientWidth, cards: cards }
  }
  document.getElementById('agm-details-layout-result').textContent = JSON.stringify({ cases: [300, 313].map(measure) })
})()
</script></body></html>`
}

test('RunCard expanded output and red/green diff panels stay bounded and internally scrollable at 300px and 313px in zh and en without overflowing the card', (t) => {
  const browser = findChromiumBrowser()
  if (!browser) {
    t.skip('No local Chromium browser found for the RunCard details layout regression; set AGM_TEST_BROWSER to run it')
    return
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agm-runcard-details-layout-'))
  try {
    const htmlFile = path.join(tmp, 'runcard-details.html')
    fs.writeFileSync(htmlFile, runCardDetailsLayoutFixture(), 'utf8')
    const run = spawnSync(browser, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
      '--user-data-dir=' + path.join(tmp, 'profile'),
      '--window-size=1000,900', '--virtual-time-budget=1500', '--dump-dom',
      'file:///' + htmlFile.replace(/\\/g, '/'),
    ], { encoding: 'utf8', timeout: 45000, maxBuffer: 8 * 1024 * 1024, windowsHide: true })
    assert.equal(run.error, undefined, 'headless browser launched: ' + (run.error && run.error.message))
    assert.equal(run.status, 0, 'headless browser exit status; stderr: ' + String(run.stderr || '').slice(0, 800))
    const match = /<pre id="agm-details-layout-result">([\s\S]*?)<\/pre>/.exec(run.stdout)
    assert.ok(match, 'RunCard details layout result serialized into DOM')
    const decoded = match[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    const layout = JSON.parse(decoded)
    assert.equal(layout.cases.length, 2)
    for (const view of layout.cases) {
      assert.ok(view.sectionScrollWidth <= view.sectionClientWidth + 1, `width ${view.width}: section has no horizontal overflow (${view.sectionScrollWidth} > ${view.sectionClientWidth})`)
      for (const card of view.cards) {
        const label = `width ${view.width} / ${card.name}`
        assert.ok(card.cardScrollWidth <= card.cardClientWidth + 1, `${label}: card has no horizontal overflow (${card.cardScrollWidth} > ${card.cardClientWidth})`)
        assert.equal(card.stopOk, true, `${label}: stop button stays visible and unclipped`)
        assert.equal(card.preBounded, true, `${label}: command output pre is height-bounded and internally scrollable`)
        assert.equal(card.diffBounded, true, `${label}: diff view is height-bounded and internally scrollable`)
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

function defaultsFoldLayoutFixture(lang) {
  const d = clientDictionaries()[lang]
  const opt = (value, label) => `<option value="${value}">${label}</option>`
  const row = (name, harnessName, model, effort) => `
    <div class="agm-defaults-row" data-harness="${name}">
      <div class="agm-defaults-harness">${harnessName}</div>
      <div class="agm-defaults-grid" data-layout="harness">
        <label class="agm-field"><span class="agm-field-label">${d['defaults.model']}</span><span class="agm-select-wrap"><select class="agm-select">${opt(model, model)}</select><span class="agm-select-chevron">▾</span></span></label>
        <label class="agm-field"><span class="agm-field-label">${d['defaults.effort']}</span><span class="agm-select-wrap"><select class="agm-select">${opt(effort, effort)}</select><span class="agm-select-chevron">▾</span></span></label>
      </div>
      <button type="button" class="agm-defaults-more-toggle" aria-expanded="false" aria-controls="agm-defaults-more-${name}"><span>${d['defaults.more.toggle']}</span><span class="agm-defaults-more-toggle-caret" aria-hidden="true">▾</span></button>
      <div class="agm-defaults-more" id="agm-defaults-more-${name}" hidden>
        <label class="agm-field agm-field-inline"><span class="agm-field-label">${d['defaults.permission']}</span><span class="agm-select-wrap"><select class="agm-select">${opt('readonly', d['defaults.permission.readonly'])}${opt('auto', d['defaults.permission.auto'])}${opt('allow', d['defaults.permission.allow'])}</select><span class="agm-select-chevron">▾</span></span></label>
        <div class="agm-note" data-kind="muted">${d['defaults.permissionNote']}</div>
        <div class="agm-subagent">
          <label class="agm-checkbox"><input type="checkbox" checked><span>${d['defaults.subagents.allow']}</span></label>
          <div class="agm-defaults-grid">
            <label class="agm-field"><span class="agm-field-label">${d['defaults.subagents.maxDepth']}</span><input type="number" class="agm-number" value="1"></label>
            <label class="agm-field"><span class="agm-field-label">${d['defaults.subagents.maxConcurrent']}</span><input type="number" class="agm-number" value="4"></label>
          </div>
          <div class="agm-note" data-kind="callout">${d['defaults.subagents.antigravityNote']}</div>
        </div>
      </div>
    </div>`
  return `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><title>AGM defaults fold layout regression</title>
<style>
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
:root {
  --dsw-radius-sm: 6px; --dsw-radius-md: 8px;
  --dsw-alias-state-business-primary: #1a6dff; --dsw-alias-state-business-tertiary: rgba(26,109,255,.12);
  --dsw-alias-state-success-primary: #14865a; --dsw-alias-state-success-tertiary: rgba(20,134,90,.12);
  --dsw-alias-state-error-primary: #d93025; --dsw-alias-state-warn-primary: #b46a00;
  --dsw-alias-state-warn-tertiary: rgba(180,106,0,.1); --dsw-alias-state-warn-label: #8a5200;
  --dsw-alias-label-primary: #17191c; --dsw-alias-label-secondary: #4b525c; --dsw-alias-label-tertiary: #737b87;
  --dsw-alias-border-l1: #e3e6eb; --dsw-alias-border-l2: #cfd4dc; --dsw-alias-border-l3: #adb5c0;
  --dsw-alias-bg-layer-1: #ffffff; --dsw-alias-bg-layer-2: #f5f6f8; --dsw-alias-bg-layer-3: #eceef2;
  --dsw-alias-button-primary-fill: #17191c; --dsw-alias-button-primary-hover: #30343a; --dsw-alias-button-primary-label: #ffffff;
  --dsw-alias-interactive-bg-hover: #eef0f3; --dsw-alias-state-purple-primary: #9858e8;
  --dsw-font-family: "Segoe UI", "Microsoft YaHei", sans-serif; --dsw-font-mono: Consolas, monospace;
}
</style>
<style>${clientCssText()}</style></head><body>
<div id="host" style="width: 300px; height: 900px;">
  <div class="agm-section" id="section" data-agm-surface="sidebar">
    <div class="agm-defaults" id="defaults" data-expanded="true">
      <div class="agm-defaults-head" data-expanded="true">
        <button type="button" class="agm-defaults-toggle" aria-expanded="true"><span class="agm-defaults-toggle-title">${d['defaults.title']}</span><span class="agm-defaults-toggle-caret" aria-hidden="true">▾</span></button>
        <button type="button" class="agm-defaults-refresh" aria-busy="false" data-busy="false"><span class="agm-defaults-refresh-label">${d['defaults.refresh']}</span></button>
      </div>
      <form class="agm-defaults-form" id="agm-defaults-form">
        <div class="agm-note" data-kind="muted">${d['defaults.hint']}</div>
        ${row('antigravity', 'Antigravity', 'Gemini 4 Neon', 'Medium')}
        ${row('codex', 'Codex', 'GPT-5.4', 'High')}
        <button type="button" class="agm-defaults-more-toggle" aria-expanded="false" aria-controls="agm-defaults-advanced"><span>${d['defaults.more.thresholdToggle']}</span><span class="agm-defaults-more-toggle-caret" aria-hidden="true">▾</span></button>
        <div class="agm-defaults-threshold" id="agm-defaults-advanced" hidden>
          <label class="agm-field"><span class="agm-field-label">${d['defaults.autoCompactThreshold']}</span><input type="number" class="agm-number agm-threshold" value="320000"></label>
          <div class="agm-note" data-kind="callout">${d['defaults.autoCompactNote']}</div>
        </div>
        <div class="agm-defaults-actions"><button type="submit" class="agm-defaults-save">${d['defaults.save']}</button></div>
      </form>
    </div>
  </div>
</div>
<pre id="agm-fold-layout-result"></pre>
<script>
(function () {
  var host = document.getElementById('host')
  var section = document.getElementById('section')
  var defaults = document.getElementById('defaults')
  var form = document.getElementById('agm-defaults-form')
  function round(n) { return Math.round(n * 100) / 100 }
  function isVisible(el) { return el.getClientRects().length > 0 && getComputedStyle(el).display !== 'none' }
  function visibleCounts(scope) {
    var selects = Array.prototype.slice.call(scope.querySelectorAll('select')).filter(isVisible)
    var inputs = Array.prototype.slice.call(scope.querySelectorAll('input')).filter(isVisible)
    return { selects: selects.length, inputs: inputs.length, selectValues: selects.map(function (el) { return el.value }) }
  }
  function snapshot() {
    var toggles = Array.prototype.slice.call(form.querySelectorAll('.agm-defaults-more-toggle'))
    return {
      defaultsHeight: round(defaults.getBoundingClientRect().height),
      formClientHeight: form.clientHeight,
      formScrollHeight: form.scrollHeight,
      formClientWidth: form.clientWidth,
      formScrollWidth: form.scrollWidth,
      sectionClientWidth: section.clientWidth,
      sectionScrollWidth: section.scrollWidth,
      docScrollWidth: document.documentElement.scrollWidth,
      innerWidth: innerWidth,
      ag: visibleCounts(form.querySelector('[data-harness="antigravity"]')),
      codex: visibleCounts(form.querySelector('[data-harness="codex"]')),
      allInputs: visibleCounts(form).inputs,
      moreDisplay: getComputedStyle(document.getElementById('agm-defaults-more-antigravity')).display,
      thresholdDisplay: getComputedStyle(document.getElementById('agm-defaults-advanced')).display,
      toggleCount: toggles.length,
      toggleOk: toggles.every(function (el) {
        return el.tagName === 'BUTTON' && el.getAttribute('type') === 'button'
          && el.getAttribute('aria-controls') && document.getElementById(el.getAttribute('aria-controls'))
          && el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().width > 0
      }),
      toggleFontSize: getComputedStyle(toggles[0]).fontSize,
      toggleDisplay: getComputedStyle(toggles[0]).display,
      expandedFlags: toggles.map(function (el) { return el.getAttribute('aria-expanded') }),
    }
  }
  function setExpanded(name, on) {
    var region = document.getElementById('agm-defaults-more-' + name)
    var toggle = form.querySelector('[aria-controls="agm-defaults-more-' + name + '"]')
    region.hidden = !on
    toggle.setAttribute('aria-expanded', on ? 'true' : 'false')
  }
  function setThreshold(on) {
    document.getElementById('agm-defaults-advanced').hidden = !on
    form.querySelector('[aria-controls="agm-defaults-advanced"]').setAttribute('aria-expanded', on ? 'true' : 'false')
  }
  function measure(width) {
    host.style.width = width + 'px'
    setExpanded('antigravity', false)
    setExpanded('codex', false)
    setThreshold(false)
    form.scrollTop = 0
    var collapsed = snapshot()
    setExpanded('antigravity', true)
    var expanded = snapshot()
    setThreshold(true)
    var allExpanded = snapshot()
    return { width: width, collapsed: collapsed, expanded: expanded, allExpanded: allExpanded }
  }
  document.getElementById('agm-fold-layout-result').textContent = JSON.stringify([300, 313, 560, 860].map(measure))
})()
</script></body></html>`
}

test('defaults fold layout stays a fixed 360px scrolling window with no horizontal overflow at 300/313/560/860 in zh and en', (t) => {
  const browser = findChromiumBrowser()
  if (!browser) {
    t.skip('No local Chromium browser found for the defaults fold layout regression; set AGM_TEST_BROWSER to run it')
    return
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agm-defaults-fold-layout-'))
  try {
    for (const lang of ['zh', 'en']) {
      const htmlFile = path.join(tmp, 'fold-' + lang + '.html')
      fs.writeFileSync(htmlFile, defaultsFoldLayoutFixture(lang), 'utf8')
      const run = spawnSync(browser, [
        '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
        '--user-data-dir=' + path.join(tmp, 'profile-' + lang),
        '--window-size=1000,900', '--virtual-time-budget=1500', '--dump-dom',
        'file:///' + htmlFile.replace(/\\/g, '/'),
      ], { encoding: 'utf8', timeout: 45000, maxBuffer: 8 * 1024 * 1024, windowsHide: true })
      assert.equal(run.error, undefined, lang + ': headless browser launched: ' + (run.error && run.error.message))
      assert.equal(run.status, 0, lang + ': headless browser exit status; stderr: ' + String(run.stderr || '').slice(0, 800))
      const match = /<pre id="agm-fold-layout-result">([\s\S]*?)<\/pre>/.exec(run.stdout)
      assert.ok(match, lang + ': fold layout result serialized into DOM')
      const decoded = match[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
      const cases = JSON.parse(decoded)
      assert.deepEqual(cases.map(item => item.width), [300, 313, 560, 860])
      for (const item of cases) {
        const label = lang + '/' + item.width
        for (const state of [item.collapsed, item.expanded, item.allExpanded]) {
          assert.equal(state.defaultsHeight, 360, label + ': expanded defaults window stays fixed at 360px')
          assert.ok(state.formScrollHeight > state.formClientHeight, label + ': the form viewport remains scrollable')
          assert.ok(state.formScrollWidth <= state.formClientWidth + 1, label + ': form has no horizontal overflow: ' + state.formScrollWidth + '>' + state.formClientWidth)
          assert.ok(state.sectionScrollWidth <= state.sectionClientWidth + 1, label + ': sidebar root has no horizontal overflow')
          assert.ok(state.docScrollWidth <= state.innerWidth + 1, label + ': document has no horizontal overflow')
          assert.equal(state.toggleCount, 3, label + ': three labelled more-settings buttons render')
          assert.equal(state.toggleOk, true, label + ': every toggle is a type=button with an existing aria-controls target and fits its text')
          assert.equal(state.toggleFontSize, '11px', label + ': quiet low-emphasis toggle text')
          assert.notEqual(state.toggleDisplay, 'none', label + ': toggle is a plain link-style inline control')
        }
        assert.deepEqual(item.collapsed.expandedFlags, ['false', 'false', 'false'], label + ': all entries are aria-expanded=false by default')
        assert.equal(item.collapsed.moreDisplay, 'none', label + ': hidden advanced region is not rendered visibly')
        assert.equal(item.collapsed.thresholdDisplay, 'none', label + ': hidden threshold region is not rendered visibly')
        assert.deepEqual(item.collapsed.ag, { selects: 2, inputs: 0, selectValues: ['Gemini 4 Neon', 'Medium'] }, label + ': antigravity shows only model + effort by default')
        assert.deepEqual(item.collapsed.codex, { selects: 2, inputs: 0, selectValues: ['GPT-5.4', 'High'] }, label + ': codex shows only model + effort by default')
        assert.equal(item.collapsed.allInputs, 0, label + ': no inputs are visible in the default folded state')
        assert.equal(item.expanded.moreDisplay, 'flex', label + ': expanding antigravity reveals its advanced region')
        assert.equal(item.expanded.thresholdDisplay, 'none', label + ': its expansion does not open the shared threshold region')
        assert.equal(item.expanded.ag.selects, 3, label + ': antigravity reveals its permission select only')
        assert.equal(item.expanded.codex.selects, 2, label + ': codex stays folded after antigravity opens')
        assert.equal(item.expanded.expandedFlags[0], 'true', label + ': antigravity aria-expanded reflects its own state')
        assert.equal(item.expanded.expandedFlags[1], 'false', label + ': codex aria-expanded stays false')
        assert.equal(item.allExpanded.thresholdDisplay, 'flex', label + ': the shared threshold entry expands')
        assert.equal(item.allExpanded.allInputs, 4, label + ': the opened harness and threshold show their original inputs')
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
