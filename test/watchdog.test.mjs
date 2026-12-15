import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { DEFAULT_CONFIG, normalizeConfig } from '../lib/monitor.js'
import {
  Launcher, evaluateRunWarnings, mergeLauncherRuns,
} from '../lib/launcher.js'

function baseSnapshot(runs) {
  return {
    runs,
    session: { id: 'sess', matchedCount: runs.filter(run => run.matched).length },
    limits: { maxRuns: 30, lookbackHours: 24 },
    totalRecent: runs.length,
  }
}

function logRun(extra = {}) {
  return {
    key: 'codex:log',
    harness: 'codex',
    externalId: 'ext-1',
    status: 'running',
    title: 'Task',
    startedAt: 1000,
    updatedAt: 1000,
    matched: true,
    matchedTool: 'codex',
    steps: [],
    tokens: { input: 0, cacheRead: 0, output: 0, total: 0 },
    stepCount: 0,
    ...extra,
  }
}

function toolSteps(count, name = 'shell', args = 'ls', interleave = false) {
  const steps = []
  for (let index = 0; index < count; index += 1) {
    steps.push({
      kind: 'tool_call',
      tools: [{ name, args, status: 'done' }],
    })
    if (interleave) steps.push({ kind: 'tool_result', tools: [] })
  }
  return steps
}

function emptySnapshot(now, sessionId = 'sess') {
  return {
    runs: [],
    session: { id: sessionId, matchedCount: 0 },
    limits: { maxRuns: 30, lookbackHours: 24 },
    totalRecent: 0,
    generatedAt: now,
  }
}

test('watchdog config has sensible defaults and clamps every value', () => {
  assert.equal(DEFAULT_CONFIG.watchdogIntervalMs, 30000)
  assert.equal(DEFAULT_CONFIG.stallWarnAfterMs, 180000)
  assert.equal(DEFAULT_CONFIG.loopWarnRepeats, 5)
  const defaults = normalizeConfig({})
  assert.equal(defaults.watchdogIntervalMs, 30000)
  assert.equal(defaults.stallWarnAfterMs, 180000)
  assert.equal(defaults.loopWarnRepeats, 5)
  const low = normalizeConfig({ watchdogIntervalMs: 1, stallWarnAfterMs: 1, loopWarnRepeats: 1 })
  assert.equal(low.watchdogIntervalMs, 5000)
  assert.equal(low.stallWarnAfterMs, 30000)
  assert.equal(low.loopWarnRepeats, 2)
  const high = normalizeConfig({ watchdogIntervalMs: 9999999, stallWarnAfterMs: 9999999, loopWarnRepeats: 999 })
  assert.equal(high.watchdogIntervalMs, 600000)
  assert.equal(high.stallWarnAfterMs, 3600000)
  assert.equal(high.loopWarnRepeats, 100)
  const fractional = normalizeConfig({ watchdogIntervalMs: 12345.6, stallWarnAfterMs: 60000.4, loopWarnRepeats: 4.6 })
  assert.equal(fractional.watchdogIntervalMs, 12346)
  assert.equal(fractional.stallWarnAfterMs, 60000)
  assert.equal(fractional.loopWarnRepeats, 5)
  const invalid = normalizeConfig({ watchdogIntervalMs: 'nope', stallWarnAfterMs: Number.NaN, loopWarnRepeats: 'x' })
  assert.equal(invalid.watchdogIntervalMs, 30000)
  assert.equal(invalid.stallWarnAfterMs, 180000)
  assert.equal(invalid.loopWarnRepeats, 5)
})

test('log runs warn as stalled after the threshold, clear on progress or terminal status', () => {
  const options = { stallWarnAfterMs: 30000, loopWarnRepeats: 5 }
  const snapshot = baseSnapshot([logRun()])
  const early = mergeLauncherRuns(snapshot, [], 'sess', 1000 + 29999, options)
  assert.deepEqual(early.runs[0].warnings, [])
  assert.deepEqual(snapshot.runs[0].warnings, undefined, 'snapshot input is not mutated')

  const late = mergeLauncherRuns(snapshot, [], 'sess', 1000 + 30001, options)
  assert.deepEqual(late.runs[0].warnings, [{ code: 'stalled', inactiveMs: 30001 }])
  assert.equal(late.runs[0].status, 'running')
  assert.deepEqual(mergeLauncherRuns(snapshot, [], 'sess', 1000 + 30000, options).runs[0].warnings, [])

  const progressed = baseSnapshot([logRun({ updatedAt: 1000 + 45000, stepCount: 1 })])
  const after = mergeLauncherRuns(progressed, [], 'sess', 1000 + 45000, options)
  assert.deepEqual(after.runs[0].warnings, [])

  for (const status of ['done', 'failed']) {
    const ended = baseSnapshot([logRun({ status })])
    const merged = mergeLauncherRuns(ended, [], 'sess', 1000 + 120000, options)
    assert.deepEqual(merged.runs[0].warnings, [])
  }
})

test('launcher-only synthesized runs use launch activity and never the merge-time updatedAt', async () => {
  let clock = 100000
  let resolveRunner
  const launcher = new Launcher({
    monitor: { sessionCwd: () => 'C:\\work' },
    config: { stallWarnAfterMs: 30000, watchdogIntervalMs: 5000, loopWarnRepeats: 5 },
    now: () => clock,
    runners: { codex: () => new Promise((resolve) => { resolveRunner = resolve }) },
  })
  try {
    const run = launcher.start({
      sessionId: 'sess', harness: 'codex', model: 'm', effort: 'high', permission: 'readonly', prompt: 'Task',
    }, 'C:\\work')
    clock = 100000 + 30000
    let merged = launcher.merge(emptySnapshot(clock), 'sess')
    assert.equal(merged.runs[0].key, 'launch:' + run.id)
    assert.equal(merged.runs[0].updatedAt, clock, 'merged updatedAt is refreshed to now')
    assert.deepEqual(merged.runs[0].warnings, [], 'observable threshold is not applied to launcher-only runs')

    clock = 100000 + 59999
    assert.deepEqual(launcher.merge(emptySnapshot(clock), 'sess').runs[0].warnings, [])

    clock = 100000 + 60000
    assert.deepEqual(launcher.merge(emptySnapshot(clock), 'sess').runs[0].warnings, [], '2x threshold is still strict')

    clock = 100000 + 60001
    merged = launcher.merge(emptySnapshot(clock), 'sess')
    assert.deepEqual(merged.runs[0].warnings, [{ code: 'stalled', inactiveMs: 60001 }])
    assert.equal(run.status, 'running')
    assert.equal(launcher.activeCount(), 1)
    assert.equal(run.controller.signal.aborted, false)
    resolveRunner({ status: 'completed', finalText: 'ok' })
    await run.promise
    clock = 100000 + 200000
    merged = launcher.merge(emptySnapshot(clock), 'sess')
    assert.equal(merged.runs[0].status, 'done')
    assert.deepEqual(merged.runs[0].warnings, [])
  } finally {
    launcher.stop()
  }
})

test('matched log runs report stalled from log progress and clear when the log advances', async () => {
  let clock = 500000
  let resolveRunner
  const launcher = new Launcher({
    monitor: { sessionCwd: () => 'C:\\work' },
    config: { stallWarnAfterMs: 30000, watchdogIntervalMs: 5000, loopWarnRepeats: 5 },
    now: () => clock,
    runners: {
      codex: (options) => {
        options.onStart('ext-1')
        return new Promise((resolve) => { resolveRunner = resolve })
      },
    },
  })
  try {
    const run = launcher.start({
      sessionId: 'sess', harness: 'codex', model: 'm', effort: 'high', permission: 'readonly', prompt: 'Task',
    }, 'C:\\work')
    await new Promise(resolve => setTimeout(resolve, 0))
    const snapshot = (now, updatedAt) => ({
      runs: [logRun({ updatedAt, startedAt: 500000, matched: false, matchedTool: null })],
      session: { id: 'sess', matchedCount: 0 },
      limits: { maxRuns: 30, lookbackHours: 24 },
      totalRecent: 1,
      generatedAt: now,
    })
    clock = 500000
    let merged = launcher.merge(snapshot(clock, 500000), 'sess')
    assert.equal(merged.runs[0].key, 'codex:log')
    assert.deepEqual(merged.runs[0].warnings, [])

    clock = 540001
    merged = launcher.merge(snapshot(clock, 510000), 'sess')
    assert.deepEqual(merged.runs[0].warnings, [{ code: 'stalled', inactiveMs: 30001 }])
    assert.equal(merged.runs[0].status, 'running')

    clock = 549000
    merged = launcher.merge(snapshot(clock, 549000), 'sess')
    assert.deepEqual(merged.runs[0].warnings, [])

    resolveRunner({ status: 'completed', finalText: 'ok' })
    await run.promise
    clock = 700000
    merged = launcher.merge(snapshot(clock, 549000), 'sess')
    assert.equal(merged.runs[0].status, 'done')
    assert.deepEqual(merged.runs[0].warnings, [])
  } finally {
    launcher.stop()
  }
})

test('possibleLoop warns only for consecutive identical tool calls reaching the threshold', () => {
  const options = { stallWarnAfterMs: 30000, loopWarnRepeats: 5 }
  const render = (steps, now = 2000) => mergeLauncherRuns(
    baseSnapshot([logRun({ updatedAt: 2000, steps, stepCount: steps.length })]),
    [],
    'sess',
    now,
    options,
  ).runs[0]

  const loop = render(toolSteps(5, 'shell', 'npm test'))
  assert.deepEqual(loop.warnings, [{ code: 'possibleLoop', tool: 'shell', args: 'npm test', count: 5 }])
  assert.equal(loop.status, 'running')

  assert.deepEqual(render(toolSteps(4, 'shell', 'npm test')).warnings, [])

  const interleaved = render(toolSteps(5, 'shell', 'npm test', true))
  assert.deepEqual(interleaved.warnings, [{ code: 'possibleLoop', tool: 'shell', args: 'npm test', count: 5 }])

  const differentArgs = render([
    ...toolSteps(3, 'shell', 'npm test'),
    ...toolSteps(2, 'shell', 'npm run lint'),
    ...toolSteps(2, 'shell', 'npm test'),
  ])
  assert.deepEqual(differentArgs.warnings, [])

  const differentTools = render([
    ...toolSteps(3, 'shell', 'npm test'),
    ...toolSteps(3, 'read_file', 'npm test'),
  ])
  assert.deepEqual(differentTools.warnings, [])

  const done = render(toolSteps(5, 'shell', 'npm test'))
  const ended = mergeLauncherRuns(
    baseSnapshot([logRun({ status: 'done', updatedAt: 2000, steps: toolSteps(5, 'shell', 'npm test'), stepCount: 5 })]),
    [],
    'sess',
    2000,
    options,
  ).runs[0]
  assert.deepEqual(ended.warnings, [])
  assert.equal(done.status, 'running')
})

test('warnings never cancel, abort or count against concurrency', async () => {
  const run = {
    status: 'running', steps: toolSteps(5, 'shell', 'ls'), now: 100000,
    lastProgressAt: 1000, observable: true, stallWarnAfterMs: 30000, loopWarnRepeats: 5,
  }
  const warnings = evaluateRunWarnings(run)
  assert.deepEqual(warnings, [
    { code: 'stalled', inactiveMs: 99000 },
    { code: 'possibleLoop', tool: 'shell', args: 'ls', count: 5 },
  ])
  assert.deepEqual(evaluateRunWarnings({ ...run, status: 'done' }), [])
  assert.deepEqual(evaluateRunWarnings({ ...run, status: 'failed' }), [])

  let clock = 1000
  const pending = []
  let resolveRunner
  const launcher = new Launcher({
    monitor: { sessionCwd: () => 'C:\\work' },
    config: { stallWarnAfterMs: 30000, watchdogIntervalMs: 5000, loopWarnRepeats: 5 },
    now: () => clock,
    runners: { codex: () => new Promise((resolve) => { resolveRunner = resolve; pending.push(resolve) }) },
  })
  try {
    const tracked = launcher.start({
      sessionId: 'sess', harness: 'codex', model: 'm', effort: 'high', permission: 'readonly', prompt: 'Task',
    }, 'C:\\work')
    clock = 100001
    const merged = launcher.merge(emptySnapshot(clock), 'sess')
    assert.equal(merged.runs[0].status, 'running')
    assert.deepEqual(merged.runs[0].warnings, [{ code: 'stalled', inactiveMs: 99001 }])
    assert.equal(tracked.status, 'running')
    assert.equal(tracked.controller.signal.aborted, false)
    assert.equal(launcher.activeCount(), 1)
    resolveRunner({ status: 'completed', finalText: 'ok' })
    await tracked.promise
    assert.equal(pending.length, 1)
  } finally {
    launcher.stop()
  }
})

test('watchdog timer is created once, checks warnings and is cleaned up on stop', async () => {
  let clock = 1000
  const intervals = []
  const cleared = []
  const timers = {
    setInterval(handler, ms) {
      const handle = { handler, ms, unref() {} }
      intervals.push(handle)
      return handle
    },
    clearInterval(handle) { cleared.push(handle) },
  }
  let resolveRunner
  const launcher = new Launcher({
    monitor: { sessionCwd: () => 'C:\\work' },
    config: { stallWarnAfterMs: 30000, watchdogIntervalMs: 5000, loopWarnRepeats: 5 },
    now: () => clock,
    timers,
    runners: {
      codex: (options) => {
        options.onStart('ext-1')
        return new Promise((resolve) => { resolveRunner = resolve })
      },
    },
  })
  try {
    assert.equal(launcher.watchdogTimer, null)
    launcher.startWatchdog()
    launcher.startWatchdog()
    assert.equal(intervals.length, 1)
    assert.equal(intervals[0].ms, 5000)
    assert.equal(launcher.watchdogTimer, intervals[0])

    const run = launcher.start({
      sessionId: 'sess', harness: 'codex', model: 'm', effort: 'high', permission: 'readonly', prompt: 'Task',
    }, 'C:\\work')
    await new Promise(resolve => setTimeout(resolve, 0))
    launcher.merge({
      runs: [logRun({ updatedAt: 1000, startedAt: 1000, matched: false, matchedTool: null, steps: toolSteps(5, 'shell', 'ls'), stepCount: 5 })],
      session: { id: 'sess', matchedCount: 0 },
      limits: { maxRuns: 30, lookbackHours: 24 },
      totalRecent: 1,
      generatedAt: 1000,
    }, 'sess')
    clock = 31001
    intervals[0].handler()
    assert.deepEqual(run.warnings, [
      { code: 'stalled', inactiveMs: 30001 },
      { code: 'possibleLoop', tool: 'shell', args: 'ls', count: 5 },
    ])
    assert.equal(run.status, 'running')
    assert.equal(run.controller.signal.aborted, false)
    assert.equal(launcher.activeCount(), 1)

    launcher.stopWatchdog()
    assert.equal(cleared.length, 1)
    assert.equal(cleared[0], intervals[0])
    assert.equal(launcher.watchdogTimer, null)

    launcher.startWatchdog()
    assert.equal(intervals.length, 2)
    launcher.stop()
    assert.equal(cleared.length, 2)
    assert.equal(cleared[1], intervals[1])
    assert.equal(launcher.watchdogTimer, null)
    launcher.startWatchdog()
    assert.equal(intervals.length, 2, 'watchdog does not restart after stop()')
    assert.equal(run.status, 'failed')
    assert.equal(run.errorCode, 'cancelled')
  } finally {
    launcher.stop()
    resolveRunner?.({ status: 'completed', finalText: 'late' })
  }
})

test('warnings stay scoped to each session and never leak between snapshots', async () => {
  let clock = 1000
  const launcher = new Launcher({
    monitor: { sessionCwd: () => 'C:\\work' },
    config: { stallWarnAfterMs: 30000, watchdogIntervalMs: 5000, loopWarnRepeats: 5 },
    now: () => clock,
    runners: { codex: () => new Promise(() => {}) },
  })
  try {
    launcher.start({
      sessionId: 'sess-a', harness: 'codex', model: 'm', effort: 'high', permission: 'readonly', prompt: 'Task A',
    }, 'C:\\work')
    launcher.start({
      sessionId: 'sess-b', harness: 'codex', model: 'm', effort: 'high', permission: 'readonly', prompt: 'Task B',
    }, 'C:\\work')
    clock = 100001
    const a = launcher.merge(emptySnapshot(clock, 'sess-a'), 'sess-a')
    const b = launcher.merge(emptySnapshot(clock, 'sess-b'), 'sess-b')
    assert.equal(a.runs.length, 1)
    assert.equal(b.runs.length, 1)
    assert.equal(a.runs[0].title, 'Task A')
    assert.equal(b.runs[0].title, 'Task B')
    assert.deepEqual(a.runs[0].warnings, [{ code: 'stalled', inactiveMs: 99001 }])
    assert.deepEqual(b.runs[0].warnings, [{ code: 'stalled', inactiveMs: 99001 }])
    assert.equal(a.runs.some(run => run.title === 'Task B'), false)
    assert.equal(b.runs.some(run => run.title === 'Task A'), false)
  } finally {
    launcher.stop()
  }
})

function createClientHarness() {
  const source = fs.readFileSync(path.join(import.meta.dirname, '..', 'client.js'), 'utf8')
  const start = source.indexOf('    function pad(')
  const end = source.indexOf('    function DefaultsForm(', start)
  assert.ok(start >= 0 && end > start, 'RunCard helpers found in client source')
  const h = (type, props, ...children) => ({ type, props: props || {}, children })
  assert.equal(source.includes('function RunCard('), true)
  let hookIndex = 0
  const stateValues = []
  const stateRefs = []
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
      if (!(index in stateRefs)) stateRefs[index] = { current: initial }
      return stateRefs[index]
    },
    useEffect() {},
  }
  const context = vm.createContext({ React, h, console, fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }) })
  vm.runInContext(source.slice(start, end) + '\n;globalThis.__runCard = RunCard', context)
  const render = (run, t, monitorSessionId = 'session-1') => {
    hookIndex = 0
    return context.__runCard({ run, t, monitorSessionId })
  }
  const text = (node) => {
    if (node === null || node === undefined || node === false) return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(text).join('')
    return text(node.children || [])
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
  return { render, text, findAll, source }
}

test('client RunCard shows readable stall and loop warnings even when collapsed', () => {
  const harness = createClientHarness()
  const copy = {
    'run.warning.stalled': '疑似卡住：已 {duration} 无进展',
    'run.warning.possibleLoop': '疑似死循环：{tool} 已重复 {count} 次',
    'status.running': '运行中',
  }
  const t = (key, params = {}) => {
    let value = copy[key] || key
    for (const [name, replacement] of Object.entries(params)) {
      value = value.split('{' + name + '}').join(String(replacement))
    }
    return value
  }
  const run = {
    key: 'launch:l1', harness: 'codex', shortId: 'l1', status: 'running', title: 'Task',
    launchId: 'l1', cancellable: true, steps: [], tokens: {},
    warnings: [
      { code: 'stalled', inactiveMs: 180000 },
      { code: 'possibleLoop', tool: 'shell', args: 'npm test', count: 5 },
    ],
  }
  let tree = harness.render(run, t, 'session-9')
  let boxes = harness.findAll(tree, node => node.props && node.props.className === 'agm-warnings')
  assert.equal(boxes.length, 1)
  assert.match(harness.text(boxes[0]), /疑似卡住：已 3m 0s 无进展/)
  assert.match(harness.text(boxes[0]), /疑似死循环：shell 已重复 5 次/)
  const warnings = harness.findAll(tree, node => node.props && node.props.className === 'agm-warning')
  assert.equal(warnings.length, 2)
  assert.equal(warnings[0].props['data-code'], 'stalled')
  assert.equal(warnings[1].props.title, 'npm test')
  assert.equal(harness.findAll(tree, node => node.props && node.props.className === 'agm-stop').length, 1)

  const head = harness.findAll(tree, node => node.props && node.props.className === 'agm-card-head')[0]
  head.props.onClick()
  tree = harness.render(run, t, 'session-9')
  const body = harness.findAll(tree, node => node.props && node.props.className === 'agm-body')[0]
  assert.equal(body.props.hidden, true)
  assert.equal(harness.findAll(tree, node => node.props && node.props.className === 'agm-warnings').length, 1)
  assert.equal(harness.findAll(body, node => node.props && node.props.className === 'agm-warnings').length, 0)
  assert.equal(harness.findAll(tree, node => node.props && node.props.className === 'agm-stop').length, 1)

  const cleanTree = harness.render({ ...run, warnings: [] }, t, 'session-9')
  assert.equal(harness.findAll(cleanTree, node => node.props && node.props.className === 'agm-warnings').length, 0)

  assert.match(harness.source, /'run\.warning\.stalled': '疑似卡住/)
  assert.match(harness.source, /'run\.warning\.possibleLoop': '疑似死循环/)
  assert.match(harness.source, /'run\.warning\.stalled': 'Possible stall/)
  assert.match(harness.source, /'run\.warning\.possibleLoop': 'Possible loop/)
})
