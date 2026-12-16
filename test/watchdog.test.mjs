import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { DEFAULT_CONFIG, normalizeConfig } from '../lib/monitor.js'
import {
  Launcher, evaluateRunWarnings, mergeLauncherRuns, buildWatchdogNotice, buildCompletionNotice, COMPLETION_BATCH_MS,
  IN_FLIGHT_STALL_WARN_MS,
} from '../lib/launcher.js'
import { LaunchFailure } from '../lib/failure.js'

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

function createTimeoutTimers() {
  let nextId = 1
  const timeouts = new Map()
  const intervals = []
  const timers = {
    setInterval(handler, ms) {
      const handle = { handler, ms, unref() {} }
      intervals.push(handle)
      return handle
    },
    clearInterval(handle) {
      const index = intervals.indexOf(handle)
      if (index >= 0) intervals.splice(index, 1)
    },
    setTimeout(handler, ms) {
      const handle = { id: nextId++, handler, ms, cleared: false, unref() {} }
      timeouts.set(handle.id, handle)
      return handle
    },
    clearTimeout(handle) {
      if (!handle) return
      handle.cleared = true
      timeouts.delete(handle.id)
    },
  }
  return {
    timers,
    pending() { return [...timeouts.values()] },
    fire(handle) {
      if (!handle || handle.cleared) return
      timeouts.delete(handle.id)
      handle.cleared = true
      handle.handler()
    },
  }
}

function createAutoStopHarness({ notify = () => {}, config = {}, notifyCompletion = null, background = false } = {}) {
  let clock = 100000
  let resolveRunner = null
  let rejectRunner = null
  let currentLog = logRun({ updatedAt: 100000, startedAt: 100000 })
  const fake = createTimeoutTimers()
  const launcher = new Launcher({
    monitor: {
      snapshot: () => ({
        runs: currentLog ? [{ ...currentLog }] : [],
        session: { id: null, matchedCount: 0 },
        limits: { maxRuns: 30, lookbackHours: 24 },
        totalRecent: currentLog ? 1 : 0,
        generatedAt: clock,
      }),
    },
    config: {
      stallWarnAfterMs: 30000,
      watchdogIntervalMs: 5000,
      loopWarnRepeats: 5,
      warningAutoStopAfterMs: 60000,
      ...config,
    },
    now: () => clock,
    timers: fake.timers,
    runners: {
      codex: (options) => {
        options.onStart('ext-1')
        return new Promise((resolve, reject) => {
          resolveRunner = resolve
          rejectRunner = reject
        })
      },
    },
    notify,
    notifyCompletion,
  })
  return {
    launcher,
    fake,
    setClock(value) { clock = value },
    setLog(log) { currentLog = log },
    async startRun() {
      const run = launcher.start({
        sessionId: 'sess', harness: 'codex', model: 'm', effort: 'high', permission: 'readonly', prompt: 'Task',
      }, 'C:\\work', { background })
      await new Promise(resolve => setTimeout(resolve, 0))
      return run
    },
    resolve(result = { status: 'completed', finalText: 'ok' }) {
      resolveRunner?.(result)
    },
    reject(error) {
      rejectRunner?.(error)
    },
    deliver(run, text) {
      const notice = text ?? buildWatchdogNotice(run, run.warnings, {
        warningAutoStopAfterMs: launcher.config.warningAutoStopAfterMs,
      })
      return launcher.noteReminderDelivered(run.sessionId, notice)
    },
    stop() {
      launcher.stop()
      resolveRunner?.({ status: 'completed', finalText: 'late' })
    },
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
    assert.equal(merged.runs[0].key, 'launch:' + run.id)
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

test('in-flight tools extend the stall threshold to 15 minutes without changing loops', () => {
  const MINUTE = 60 * 1000
  const runningTool = (name = 'shell', args = 'sleep') => ({
    kind: 'tool_call',
    tools: [{ name, args, status: 'running' }],
  })
  const finishedTool = (status) => ({
    kind: 'tool_call',
    tools: [{ name: 'shell', args: 'ls', status }],
  })
  const warn = (steps, now, extra = {}) => evaluateRunWarnings({
    status: 'running', steps, now, lastProgressAt: 0, observable: true,
    stallWarnAfterMs: 180000, loopWarnRepeats: 5, ...extra,
  })
  assert.equal(IN_FLIGHT_STALL_WARN_MS, 15 * MINUTE)

  const inFlight = [runningTool()]
  assert.deepEqual(warn(inFlight, 3 * MINUTE), [])
  assert.deepEqual(warn(inFlight, 14 * MINUTE), [])
  assert.deepEqual(warn(inFlight, IN_FLIGHT_STALL_WARN_MS), [])
  assert.deepEqual(warn(inFlight, IN_FLIGHT_STALL_WARN_MS + 1), [
    { code: 'stalled', inactiveMs: IN_FLIGHT_STALL_WARN_MS + 1 },
  ])

  assert.deepEqual(warn(inFlight, 29 * MINUTE, { stallWarnAfterMs: 30 * MINUTE }), [])
  assert.deepEqual(warn(inFlight, 30 * MINUTE + 1, { stallWarnAfterMs: 30 * MINUTE }), [
    { code: 'stalled', inactiveMs: 30 * MINUTE + 1 },
  ])
  assert.deepEqual(warn(inFlight, 14 * MINUTE, { stallWarnAfterMs: 30000 }), [])
  assert.deepEqual(warn(inFlight, IN_FLIGHT_STALL_WARN_MS + 1, { stallWarnAfterMs: 30000 }), [
    { code: 'stalled', inactiveMs: IN_FLIGHT_STALL_WARN_MS + 1 },
  ])

  for (const status of ['done', 'failed']) {
    const steps = [finishedTool(status)]
    assert.deepEqual(warn(steps, 3 * MINUTE), [])
    assert.deepEqual(warn(steps, 3 * MINUTE + 1), [{ code: 'stalled', inactiveMs: 3 * MINUTE + 1 }])
  }
  assert.deepEqual(warn([runningTool(), finishedTool('done')], 3 * MINUTE + 1), [
    { code: 'stalled', inactiveMs: 3 * MINUTE + 1 },
  ])
  const trailing = [runningTool(), { kind: 'tool_result', tools: [] }, { kind: 'assistant', tools: [] }, { kind: 'thinking', tools: [] }]
  assert.deepEqual(warn(trailing, 14 * MINUTE), [])
  assert.deepEqual(warn(trailing, IN_FLIGHT_STALL_WARN_MS + 1), [
    { code: 'stalled', inactiveMs: IN_FLIGHT_STALL_WARN_MS + 1 },
  ])

  assert.deepEqual(evaluateRunWarnings({
    status: 'running', steps: [], now: 6 * MINUTE, lastProgressAt: 0, observable: false,
    stallWarnAfterMs: 180000, loopWarnRepeats: 5,
  }), [])
  assert.deepEqual(evaluateRunWarnings({
    status: 'running', steps: [], now: 6 * MINUTE + 1, lastProgressAt: 0, observable: false,
    stallWarnAfterMs: 180000, loopWarnRepeats: 5,
  }), [{ code: 'stalled', inactiveMs: 6 * MINUTE + 1 }])

  const repeated = Array.from({ length: 5 }, () => runningTool('shell', 'npm test'))
  assert.deepEqual(warn(repeated, 14 * MINUTE), [
    { code: 'possibleLoop', tool: 'shell', args: 'npm test', count: 5 },
  ])
  assert.deepEqual(warn(repeated, IN_FLIGHT_STALL_WARN_MS + 1), [
    { code: 'stalled', inactiveMs: IN_FLIGHT_STALL_WARN_MS + 1 },
    { code: 'possibleLoop', tool: 'shell', args: 'npm test', count: 5 },
  ])
})

test('merged snapshot warnings use the same in-flight stall threshold', () => {
  const options = { stallWarnAfterMs: 30000, loopWarnRepeats: 5 }
  const steps = [{ kind: 'tool_call', tools: [{ name: 'shell', args: 'sleep', status: 'running' }] }]
  const snapshot = () => baseSnapshot([logRun({ updatedAt: 1000, steps, stepCount: 1 })])
  assert.deepEqual(mergeLauncherRuns(snapshot(), [], 'sess', 1000 + 3 * 60 * 1000 + 1, options).runs[0].warnings, [])
  assert.deepEqual(mergeLauncherRuns(snapshot(), [], 'sess', 1000 + 14 * 60 * 1000, options).runs[0].warnings, [])
  const late = mergeLauncherRuns(snapshot(), [], 'sess', 1000 + IN_FLIGHT_STALL_WARN_MS + 1, options)
  assert.deepEqual(late.runs[0].warnings, [{ code: 'stalled', inactiveMs: IN_FLIGHT_STALL_WARN_MS + 1 }])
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

  const six = render(toolSteps(6, 'shell', 'npm test'))
  assert.deepEqual(six.warnings, [{ code: 'possibleLoop', tool: 'shell', args: 'npm test', count: 6 }])

  const brokenByArgs = render([
    ...toolSteps(5, 'shell', 'npm test'),
    ...toolSteps(1, 'shell', 'npm run lint'),
  ])
  assert.deepEqual(brokenByArgs.warnings, [])
  assert.equal(brokenByArgs.status, 'running')

  const brokenByTool = render([
    ...toolSteps(5, 'shell', 'npm test'),
    ...toolSteps(1, 'read_file', 'npm test'),
  ])
  assert.deepEqual(brokenByTool.warnings, [])
  assert.equal(brokenByTool.status, 'running')

  const restarted = render([
    ...toolSteps(5, 'shell', 'npm test'),
    ...toolSteps(1, 'shell', 'npm run lint'),
    ...toolSteps(5, 'shell', 'npm test'),
  ])
  assert.deepEqual(restarted.warnings, [{ code: 'possibleLoop', tool: 'shell', args: 'npm test', count: 5 }])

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

test('warning auto-stop timeout config defaults to 5 minutes and clamps to 5s-1h', () => {
  assert.equal(DEFAULT_CONFIG.warningAutoStopAfterMs, 300000)
  assert.equal(normalizeConfig({}).warningAutoStopAfterMs, 300000)
  assert.equal(normalizeConfig({ warningAutoStopAfterMs: 1 }).warningAutoStopAfterMs, 5000)
  assert.equal(normalizeConfig({ warningAutoStopAfterMs: 99999999 }).warningAutoStopAfterMs, 3600000)
  assert.equal(normalizeConfig({ warningAutoStopAfterMs: 'nope' }).warningAutoStopAfterMs, 300000)
  assert.equal(normalizeConfig({ warningAutoStopAfterMs: 60000.4 }).warningAutoStopAfterMs, 60000)

  const warning = [{ code: 'stalled', inactiveMs: 30001 }]
  const run = { id: 'run-1', harness: 'codex', model: 'm', effort: 'high', cwd: 'C:\\work' }
  const defaultText = buildWatchdogNotice(run, warning)
  assert.match(defaultText, /若用户在 5 分钟内未回复，系统会自动停止该运行/)
  assert.match(defaultText, /用户回复后不再自动停止/)
  assert.match(defaultText, /请提醒用户及时回应\/确认/)
  assert.match(defaultText, /stop_external_agent\(\{ runId: "run-1" \}\)/)
  assert.match(defaultText, /或在面板点击停止/)
  assert.match(buildWatchdogNotice(run, warning, { warningAutoStopAfterMs: 120000 }), /若用户在 2 分钟内未回复/)
  assert.match(buildWatchdogNotice(run, warning, { warningAutoStopAfterMs: 5000 }), /若用户在 5 秒内未回复/)
})

test('successful warning notice arms one auto-stop timer that fails the run on expiry', async () => {
  const notices = []
  const h = createAutoStopHarness({ notify: (run, warnings, text) => notices.push({ run, warnings, text }) })
  const run = await h.startRun()
  try {
    h.setLog(logRun({ updatedAt: 100000, startedAt: 100000, steps: toolSteps(5, 'shell', 'npm test'), stepCount: 5 }))
    h.setClock(130001)
    h.launcher.checkWatchdog()
    assert.equal(notices.length, 1)
    assert.equal(notices[0].run, run)
    assert.match(notices[0].text, /若用户在 1 分钟内未回复/)
    assert.equal(run.warningAutoStopTimer, null, 'queuing the reminder does not arm auto-stop')
    assert.equal(h.fake.pending().length, 0)
    assert.equal(h.deliver(run), true)
    assert.equal(h.fake.pending().length, 1)
    const timer = h.fake.pending()[0]
    assert.equal(timer.ms, 60000)
    assert.equal(run.status, 'running')
    assert.equal(run.warningAutoStopTimer, timer)

    h.setClock(160001)
    h.launcher.checkWatchdog()
    assert.equal(notices.length, 1, 'same warning episode does not notify again')
    assert.deepEqual(h.fake.pending(), [timer], 'same warning episode does not reset the timer')
    assert.equal(run.status, 'running')

    h.setClock(190001)
    h.fake.fire(timer)
    assert.equal(run.status, 'failed')
    assert.equal(run.errorCode, 'warningTimeout')
    assert.equal(run.error, 'The run was stopped automatically because no user response arrived after a warning.')
    assert.equal(run.errorDetail, '')
    assert.deepEqual(run.warnings, [])
    assert.equal(run.controller.signal.aborted, true)
    assert.equal(run.warningAutoStopTimer, null)
    assert.equal(h.fake.pending().length, 0)
    assert.equal(h.launcher.activeCount(), 0)
    assert.equal(run.notifiedWarningCodes.size, 0)
    assert.ok(h.launcher.diagnostics.some(line => /watchdog auto-stop/.test(line) && /warningTimeout/.test(line) && line.includes('ext-1')))
    assert.equal(await run.promise, run)
    h.launcher.checkWatchdog()
    assert.equal(notices.length, 1, 'an auto-stopped run is not notified or stopped again')
  } finally {
    h.stop()
  }
})

test('real user response cancels only that session\'s auto-stop and later episodes re-arm', async () => {
  const notices = []
  const h = createAutoStopHarness({ notify: (run, warnings, text) => notices.push({ run, warnings, text }) })
  const run = await h.startRun()
  try {
    h.setLog(logRun({ updatedAt: 100000, startedAt: 100000, steps: toolSteps(5, 'shell', 'npm test'), stepCount: 5 }))
    h.setClock(130001)
    h.launcher.checkWatchdog()
    assert.equal(notices.length, 1)
    assert.equal(h.deliver(run), true)
    const timer = run.warningAutoStopTimer
    assert.ok(timer)
    assert.equal(h.launcher.noteUserResponse('other-session'), false)
    assert.equal(run.warningAutoStopTimer, timer, 'other sessions do not cancel the timer')
    assert.equal(h.launcher.noteUserResponse('sess'), true)
    assert.equal(run.warningAutoStopTimer, null)
    assert.equal(run.warningAutoStopCanceled, true)
    assert.equal(h.fake.pending().length, 0)
    assert.equal(run.status, 'running')
    h.fake.fire(timer)
    assert.equal(run.status, 'running', 'cancelled timer does not stop the run')
    assert.equal(h.launcher.activeCount(), 1)

    h.setClock(160001)
    h.launcher.checkWatchdog()
    assert.equal(notices.length, 1)
    assert.equal(h.fake.pending().length, 0, 'same episode stays cancelled after a response')
    assert.equal(run.status, 'running')

    h.setLog(logRun({ updatedAt: 160000, startedAt: 100000 }))
    h.setClock(160001)
    h.launcher.checkWatchdog()
    assert.deepEqual(run.warnings, [])
    assert.equal(run.warningAutoStopCanceled, false)

    h.setLog(logRun({ updatedAt: 160000, startedAt: 100000, steps: toolSteps(5, 'shell', 'npm test'), stepCount: 5 }))
    h.setClock(200001)
    h.launcher.checkWatchdog()
    assert.equal(notices.length, 2)
    assert.equal(h.deliver(run), true)
    assert.equal(h.fake.pending().length, 1)
    const nextTimer = run.warningAutoStopTimer
    assert.ok(nextTimer)
    h.fake.fire(nextTimer)
    assert.equal(run.status, 'failed')
    assert.equal(run.errorCode, 'warningTimeout')
  } finally {
    h.stop()
  }
})

test('warning disappearance and terminal run states clear pending auto-stop timers', async () => {
  const h = createAutoStopHarness({})
  try {
    const cleared = await h.startRun()
    h.setClock(cleared.startedAt + 30001)
    h.launcher.checkWatchdog()
    assert.equal(h.deliver(cleared), true)
    assert.equal(h.fake.pending().length, 1)
    const clearedTimer = cleared.warningAutoStopTimer
    assert.ok(clearedTimer)
    h.setLog(logRun({ updatedAt: cleared.startedAt + 30001, startedAt: cleared.startedAt }))
    h.launcher.checkWatchdog()
    assert.deepEqual(cleared.warnings, [])
    assert.equal(cleared.warningAutoStopTimer, null)
    assert.equal(h.fake.pending().length, 0)
    h.fake.fire(clearedTimer)
    assert.equal(cleared.status, 'running')
    h.resolve({ status: 'completed', finalText: 'ok' })
    await cleared.promise
    assert.equal(cleared.status, 'done')

    h.setLog(logRun({ updatedAt: 100000, startedAt: 100000 }))
    const cancelled = await h.startRun()
    h.setClock(cancelled.startedAt + 60001)
    h.launcher.checkWatchdog()
    assert.equal(h.deliver(cancelled), true)
    assert.equal(h.fake.pending().length, 1)
    const cancelledTimer = cancelled.warningAutoStopTimer
    assert.ok(cancelledTimer)
    h.launcher.cancel(cancelled.id, 'sess')
    assert.equal(cancelled.status, 'failed')
    assert.equal(cancelled.errorCode, 'cancelled')
    assert.equal(cancelled.warningAutoStopTimer, null)
    assert.equal(h.fake.pending().length, 0)
    h.fake.fire(cancelledTimer)
    assert.equal(cancelled.errorCode, 'cancelled')

    h.setLog(logRun({ updatedAt: 100000, startedAt: 100000 }))
    const failed = await h.startRun()
    h.setClock(failed.startedAt + 60001)
    h.launcher.checkWatchdog()
    assert.equal(h.deliver(failed), true)
    assert.equal(h.fake.pending().length, 1)
    const failedTimer = failed.warningAutoStopTimer
    assert.ok(failedTimer)
    h.reject(new Error('boom'))
    await failed.promise
    assert.equal(failed.status, 'failed')
    assert.equal(failed.errorCode, 'unknown')
    assert.equal(failed.warningAutoStopTimer, null)
    assert.equal(h.fake.pending().length, 0)
    h.fake.fire(failedTimer)
    assert.equal(failed.errorCode, 'unknown')
  } finally {
    h.stop()
  }
})

test('failed warning notifications are retried on later ticks and recorded only after success', async () => {
  let mode = 'throw'
  const notices = []
  const h = createAutoStopHarness({
    notify: (run, warnings, text) => {
      if (mode === 'throw') throw new Error('no live agent')
      if (mode === 'reject') return Promise.reject(new Error('queue failed'))
      notices.push({ run, warnings, text })
    },
  })
  const run = await h.startRun()
  try {
    h.setClock(130001)
    h.launcher.checkWatchdog()
    assert.deepEqual(run.warnings, [{ code: 'stalled', inactiveMs: 30001 }])
    assert.equal(run.status, 'running')
    assert.equal(run.notifiedWarningCodes.size, 0)
    assert.equal(run.warningAutoStopTimer, null)
    assert.equal(h.fake.pending().length, 0)
    assert.ok(h.launcher.diagnostics.some(line => /watchdog notify/.test(line) && /no live agent/.test(line)))

    h.launcher.checkWatchdog()
    assert.equal(run.notifiedWarningCodes.size, 0, 'sync failure is not marked as notified')
    assert.ok(h.launcher.diagnostics.filter(line => /watchdog notify/.test(line) && /no live agent/.test(line)).length >= 2, 'next tick retries after a sync failure')

    mode = 'reject'
    h.launcher.checkWatchdog()
    await new Promise(resolve => setTimeout(resolve, 0))
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.equal(run.notifiedWarningCodes.size, 0, 'rejected promise is not marked as notified')
    assert.equal(run.pendingWarningCodes.size, 0)
    assert.equal(h.fake.pending().length, 0)
    assert.ok(h.launcher.diagnostics.some(line => /watchdog notify/.test(line) && /queue failed/.test(line)))

    mode = 'ok'
    h.launcher.checkWatchdog()
    assert.equal(notices.length, 1, 'next tick retries after a rejected promise')
    assert.equal(run.notifiedWarningCodes.has('stalled'), true)
    assert.equal(run.warningAutoStopTimer, null, 'notification success alone does not arm auto-stop')
    assert.equal(h.fake.pending().length, 0)

    h.launcher.checkWatchdog()
    assert.equal(notices.length, 1, 'successful notification is not repeated while the warning persists')
    assert.equal(h.deliver(run), true)
    assert.equal(h.fake.pending().length, 1)
    assert.equal(run.warningAutoStopTimer, h.fake.pending()[0])
  } finally {
    h.stop()
  }
})

test('pending warning notification is not duplicated or treated as delivered', async () => {
  let resolveNotify
  const notices = []
  const h = createAutoStopHarness({
    notify: (run, warnings, text) => {
      notices.push({ run, warnings, text })
      return new Promise((resolve) => { resolveNotify = resolve })
    },
  })
  const run = await h.startRun()
  try {
    h.setClock(130001)
    h.launcher.checkWatchdog()
    assert.equal(notices.length, 1)
    assert.equal(run.notifiedWarningCodes.size, 0)
    assert.equal(run.pendingWarningCodes.has('stalled'), true)
    assert.equal(run.warningAutoStopTimer, null)
    assert.equal(h.fake.pending().length, 0)

    h.launcher.checkWatchdog()
    assert.equal(notices.length, 1, 'pending notification suppresses duplicate sends')
    assert.equal(run.notifiedWarningCodes.size, 0)

    resolveNotify()
    await new Promise(resolve => setTimeout(resolve, 0))
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.equal(run.notifiedWarningCodes.has('stalled'), true)
    assert.equal(run.pendingWarningCodes.size, 0)
    assert.equal(run.warningAutoStopTimer, null, 'resolved notification still waits for delivery')
    assert.equal(h.fake.pending().length, 0)

    assert.equal(h.deliver(run), true)
    assert.equal(h.fake.pending().length, 1)
    assert.equal(run.warningAutoStopTimer, h.fake.pending()[0])

    h.launcher.checkWatchdog()
    assert.equal(notices.length, 1)
    assert.deepEqual(h.fake.pending(), [run.warningAutoStopTimer], 'timer is not reset by later ticks')
  } finally {
    h.stop()
  }
})

test('reminder delivery arms auto-stop only for matching session, run id and active warning', async () => {
  const notices = []
  const h = createAutoStopHarness({ notify: (run, warnings, text) => notices.push({ run, warnings, text }) })
  const run = await h.startRun()
  try {
    h.setLog(logRun({ updatedAt: 100000, startedAt: 100000, steps: toolSteps(5, 'shell', 'npm test'), stepCount: 5 }))
    h.setClock(130001)
    h.launcher.checkWatchdog()
    assert.equal(notices.length, 1)
    assert.equal(h.fake.pending().length, 0)

    h.setClock(430001)
    h.launcher.checkWatchdog()
    assert.equal(notices.length, 1)
    assert.equal(run.status, 'running')
    assert.equal(run.warningAutoStopTimer, null)
    assert.equal(h.fake.pending().length, 0, 'no auto-stop without reminder delivery')

    assert.equal(h.launcher.noteReminderDelivered('other-session', 'x\n- runId：' + run.id), false)
    assert.equal(h.launcher.noteReminderDelivered('sess', 'no matching id here'), false)
    assert.equal(h.fake.pending().length, 0)
    assert.equal(run.warningAutoStopTimer, null)

    assert.equal(h.deliver(run), true)
    assert.equal(h.fake.pending().length, 1)
    const timer = run.warningAutoStopTimer
    assert.equal(timer.ms, 60000)

    h.setClock(430001 + 60000)
    h.fake.fire(timer)
    assert.equal(run.status, 'failed')
    assert.equal(run.errorCode, 'warningTimeout')
    assert.equal(run.warningAutoStopTimer, null)
  } finally {
    h.stop()
  }

  const cleared = createAutoStopHarness({ notify: (run, warnings, text) => notices.push({ run, warnings, text }) })
  const clearedRun = await cleared.startRun()
  try {
    cleared.setClock(130001)
    cleared.launcher.checkWatchdog()
    assert.deepEqual(clearedRun.warnings, [{ code: 'stalled', inactiveMs: 30001 }])
    cleared.setLog(logRun({ updatedAt: 130001, startedAt: 100000 }))
    cleared.launcher.checkWatchdog()
    assert.deepEqual(clearedRun.warnings, [])
    assert.equal(cleared.deliver(clearedRun), false, 'delivery after warnings clear does not arm auto-stop')
    assert.equal(clearedRun.warningAutoStopTimer, null)
    assert.equal(cleared.fake.pending().length, 0)
  } finally {
    cleared.stop()
  }
})

test('auto-stop expiry recomputes warnings and spares a run that progressed recently', async () => {
  const h = createAutoStopHarness({})
  const run = await h.startRun()
  try {
    h.setLog(logRun({ updatedAt: 100000, startedAt: 100000, steps: toolSteps(5, 'shell', 'npm test'), stepCount: 5 }))
    h.setClock(130001)
    h.launcher.checkWatchdog()
    assert.ok(run.warnings.length > 0)
    assert.equal(h.deliver(run), true)
    const timer = run.warningAutoStopTimer
    assert.ok(timer)
    assert.equal(h.fake.pending().length, 1)

    h.setLog(logRun({ updatedAt: 180000, startedAt: 100000, steps: toolSteps(2, 'shell', 'npm test'), stepCount: 2 }))
    h.setClock(190001)
    h.fake.fire(timer)
    assert.equal(run.status, 'running', 'stale warnings do not stop a run that progressed')
    assert.deepEqual(run.warnings, [])
    assert.equal(run.warningAutoStopTimer, null)
    assert.equal(run.warningAutoStopCanceled, false)
    assert.equal(run.notifiedWarningCodes.size, 0)
    assert.equal(h.fake.pending().length, 0)
    assert.equal(h.launcher.diagnostics.some(line => /watchdog auto-stop/.test(line)), false)
    assert.equal(run.controller.signal.aborted, false)
    assert.equal(h.launcher.activeCount(), 1)

    h.resolve({ status: 'completed', finalText: 'ok' })
    await run.promise
    assert.equal(run.status, 'done')
  } finally {
    h.stop()
  }
})

test('user response after the warning condition starts but before detection suppresses auto-stop', async () => {
  const notices = []
  const h = createAutoStopHarness({ notify: (run, warnings, text) => notices.push({ run, warnings, text }) })
  const run = await h.startRun()
  try {
    h.setClock(135000)
    assert.equal(h.launcher.noteUserResponse('sess'), false, 'no warning detected yet')
    assert.equal(run.lastUserResponseAt, 135000)
    assert.equal(run.warningAutoStopCanceled, false)

    h.setClock(140000)
    h.launcher.checkWatchdog()
    assert.deepEqual(run.warnings, [{ code: 'stalled', inactiveMs: 40000 }])
    assert.equal(run.warningEpisodeSince, 130000)
    assert.equal(notices.length, 1)
    assert.equal(h.deliver(run), false)
    assert.equal(run.warningAutoStopCanceled, true)
    assert.equal(run.warningAutoStopTimer, null)
    assert.equal(h.fake.pending().length, 0, 'earlier user reply prevents arming after delivery')

    h.setClock(400000)
    h.launcher.checkWatchdog()
    assert.equal(notices.length, 1)
    assert.equal(h.fake.pending().length, 0)
    assert.equal(run.status, 'running')
    assert.equal(run.controller.signal.aborted, false)
  } finally {
    h.stop()
  }

  const early = createAutoStopHarness({})
  const earlyRun = await early.startRun()
  try {
    early.setClock(125000)
    assert.equal(early.launcher.noteUserResponse('sess'), false)
    early.setClock(130001)
    early.launcher.checkWatchdog()
    assert.deepEqual(earlyRun.warnings, [{ code: 'stalled', inactiveMs: 30001 }])
    assert.equal(early.deliver(earlyRun), true, 'a reply before the warning condition began does not suppress auto-stop')
    assert.equal(early.fake.pending().length, 1)
  } finally {
    early.stop()
  }
})

test('in-flight stalled episode starts 15 minutes after progress and stays frozen', async () => {
  const running = [{ kind: 'tool_call', tools: [{ name: 'shell', args: 'sleep 600', status: 'running' }] }]
  const h = createAutoStopHarness({})
  const run = await h.startRun()
  try {
    h.setLog(logRun({ updatedAt: 100000, startedAt: 100000, steps: running, stepCount: 1 }))
    h.setClock(100000 + 3 * 60 * 1000 + 1)
    h.launcher.checkWatchdog()
    assert.deepEqual(run.warnings, [])
    h.setClock(100000 + 14 * 60 * 1000)
    h.launcher.checkWatchdog()
    assert.deepEqual(run.warnings, [])

    h.setClock(100000 + IN_FLIGHT_STALL_WARN_MS + 1)
    h.launcher.checkWatchdog()
    assert.deepEqual(run.warnings, [{ code: 'stalled', inactiveMs: IN_FLIGHT_STALL_WARN_MS + 1 }])
    assert.equal(run.warningEpisodeSince, 100000 + IN_FLIGHT_STALL_WARN_MS)

    run.observedSteps = [{ kind: 'tool_call', tools: [{ name: 'shell', args: 'ls', status: 'done' }] }]
    h.setClock(100000 + IN_FLIGHT_STALL_WARN_MS + 2)
    h.launcher.checkWatchdog()
    assert.equal(run.warningEpisodeSince, 100000 + IN_FLIGHT_STALL_WARN_MS, 'episode start stays frozen')
  } finally {
    h.stop()
  }

  const upper = createAutoStopHarness({ config: { stallWarnAfterMs: 30 * 60 * 1000 } })
  const upperRun = await upper.startRun()
  try {
    upper.setLog(logRun({ updatedAt: 100000, startedAt: 100000, steps: running, stepCount: 1 }))
    upper.setClock(100000 + IN_FLIGHT_STALL_WARN_MS + 1)
    upper.launcher.checkWatchdog()
    assert.deepEqual(upperRun.warnings, [], 'configured 30 minute threshold still wins')
    upper.setClock(100000 + 30 * 60 * 1000 + 1)
    upper.launcher.checkWatchdog()
    assert.deepEqual(upperRun.warnings, [{ code: 'stalled', inactiveMs: 30 * 60 * 1000 + 1 }])
    assert.equal(upperRun.warningEpisodeSince, 100000 + 30 * 60 * 1000)
  } finally {
    upper.stop()
  }
})

test('in-flight stalled warnings honor the episode start when deciding user reply races', async () => {
  const running = [{ kind: 'tool_call', tools: [{ name: 'shell', args: 'sleep 600', status: 'running' }] }]
  const early = createAutoStopHarness({})
  const earlyRun = await early.startRun()
  try {
    early.setLog(logRun({ updatedAt: 100000, startedAt: 100000, steps: running, stepCount: 1 }))
    early.setClock(100000 + IN_FLIGHT_STALL_WARN_MS - 1)
    assert.equal(early.launcher.noteUserResponse('sess'), false)
    early.setClock(100000 + IN_FLIGHT_STALL_WARN_MS + 1)
    early.launcher.checkWatchdog()
    assert.equal(earlyRun.warningEpisodeSince, 100000 + IN_FLIGHT_STALL_WARN_MS)
    assert.equal(early.deliver(earlyRun), true, 'reply before the episode start does not suppress auto-stop')
    assert.equal(early.fake.pending().length, 1)
  } finally {
    early.stop()
  }

  const timely = createAutoStopHarness({})
  const timelyRun = await timely.startRun()
  try {
    timely.setLog(logRun({ updatedAt: 100000, startedAt: 100000, steps: running, stepCount: 1 }))
    timely.setClock(100000 + IN_FLIGHT_STALL_WARN_MS)
    assert.equal(timely.launcher.noteUserResponse('sess'), false)
    timely.setClock(100000 + IN_FLIGHT_STALL_WARN_MS + 1)
    timely.launcher.checkWatchdog()
    assert.equal(timelyRun.warningEpisodeSince, 100000 + IN_FLIGHT_STALL_WARN_MS)
    assert.equal(timely.deliver(timelyRun), false, 'reply at the episode start suppresses auto-stop')
    assert.equal(timelyRun.warningAutoStopCanceled, true)
    assert.equal(timely.fake.pending().length, 0)
  } finally {
    timely.stop()
  }
})

test('watchdog pushes one reminder per new warning code and re-notifies after it clears', async () => {
  let clock = 100000
  let resolveRunner
  let currentLog = logRun({
    updatedAt: 100000, startedAt: 100000,
    steps: toolSteps(5, 'shell', 'npm test'), stepCount: 5,
  })
  const monitor = {
    snapshot: () => ({
      runs: [{ ...currentLog }],
      session: { id: null, matchedCount: 0 },
      limits: { maxRuns: 30, lookbackHours: 24 },
      totalRecent: 1,
      generatedAt: clock,
    }),
  }
  const notices = []
  const launcher = new Launcher({
    monitor,
    config: { stallWarnAfterMs: 30000, watchdogIntervalMs: 5000, loopWarnRepeats: 5 },
    now: () => clock,
    runners: {
      codex: (options) => {
        options.onStart('ext-1')
        return new Promise((resolve) => { resolveRunner = resolve })
      },
    },
    notify: (run, warnings, text) => notices.push({ run, warnings, text }),
  })
  try {
    const run = launcher.start({
      sessionId: 'sess', harness: 'codex', model: 'm', effort: 'high', permission: 'readonly', prompt: 'Task',
    }, 'C:\\work')
    await new Promise(resolve => setTimeout(resolve, 0))

    clock = 130001
    launcher.checkWatchdog()
    assert.deepEqual(run.warnings, [
      { code: 'stalled', inactiveMs: 30001 },
      { code: 'possibleLoop', tool: 'shell', args: 'npm test', count: 5 },
    ])
    assert.equal(notices.length, 1, 'both codes arrive as one message')
    assert.equal(notices[0].run, run)
    assert.deepEqual(notices[0].warnings.map(item => item.code), ['stalled', 'possibleLoop'])
    const text = notices[0].text
    assert.match(text, /^\[外部运行告警\]/)
    assert.match(text, /codex/)
    assert.match(text, new RegExp(run.id))
    assert.match(text, /ext-1/)
    assert.match(text, /m \/ high/)
    assert.match(text, /C:\\work/)
    assert.match(text, /疑似卡住：已 30 秒 无进展/)
    assert.match(text, /疑似死循环：工具 shell 已连续重复 5 次/)
    assert.match(text, /stop_external_agent\(\{ runId/)
    assert.match(text, /若用户在 5 分钟内未回复，系统会自动停止该运行/)
    assert.match(text, /用户回复后不再自动停止/)
    assert.match(text, /请提醒用户及时回应\/确认/)

    clock = 160001
    launcher.checkWatchdog()
    assert.equal(run.warnings.length, 2)
    assert.equal(notices.length, 1, 'same warning episode does not repeat notifications')

    currentLog = logRun({
      updatedAt: 160000, startedAt: 100000,
      steps: [...toolSteps(5, 'shell', 'npm test'), ...toolSteps(1, 'shell', 'echo done')], stepCount: 6,
    })
    clock = 160001
    launcher.checkWatchdog()
    assert.deepEqual(run.warnings, [])
    assert.equal(notices.length, 1)

    currentLog = logRun({
      updatedAt: 160000, startedAt: 100000,
      steps: toolSteps(5, 'shell', 'npm test'), stepCount: 5,
    })
    clock = 200001
    launcher.checkWatchdog()
    assert.deepEqual(run.warnings, [
      { code: 'stalled', inactiveMs: 40001 },
      { code: 'possibleLoop', tool: 'shell', args: 'npm test', count: 5 },
    ])
    assert.equal(notices.length, 2, 'warning reappears after clearing -> notify again')

    resolveRunner({ status: 'completed', finalText: 'ok' })
    await run.promise
    assert.equal(run.status, 'done')
    assert.deepEqual(run.warnings, [])
    assert.equal(run.notifiedWarningCodes.size, 0)
    clock = 300001
    launcher.checkWatchdog()
    assert.equal(notices.length, 2)
  } finally {
    launcher.stop()
    resolveRunner?.({ status: 'completed', finalText: 'late' })
  }
})

test('watchdog clears warning notification state on cancel and failure', async () => {
  let clock = 100000
  let rejectRunner
  let launchCount = 0
  const notices = []
  const monitor = {
    snapshot: () => ({
      runs: [logRun({ externalId: 'ext-' + launchCount, updatedAt: 100000, startedAt: 100000 })],
      session: { id: null, matchedCount: 0 },
      limits: { maxRuns: 30, lookbackHours: 24 },
      totalRecent: 1,
      generatedAt: clock,
    }),
  }
  const launcher = new Launcher({
    monitor,
    config: { stallWarnAfterMs: 30000, watchdogIntervalMs: 5000, loopWarnRepeats: 5 },
    now: () => clock,
    runners: {
      codex: (options) => {
        launchCount += 1
        options.onStart('ext-' + launchCount)
        return new Promise((resolve, reject) => { rejectRunner = reject })
      },
    },
    notify: (run, warnings, text) => notices.push({ run, warnings, text }),
  })
  try {
    const cancelled = launcher.start({
      sessionId: 'sess', harness: 'codex', model: 'm', effort: 'high', permission: 'readonly', prompt: 'Task',
    }, 'C:\\work')
    await new Promise(resolve => setTimeout(resolve, 0))
    clock = 130001
    launcher.checkWatchdog()
    assert.equal(notices.length, 1)
    launcher.cancel(cancelled.id, 'sess')
    assert.equal(cancelled.status, 'failed')
    assert.equal(cancelled.errorCode, 'cancelled')
    assert.deepEqual(cancelled.warnings, [])
    assert.equal(cancelled.notifiedWarningCodes.size, 0)
    clock = 160001
    launcher.checkWatchdog()
    assert.equal(notices.length, 1, 'cancelled run adds no notification')

    const failing = launcher.start({
      sessionId: 'sess', harness: 'codex', model: 'm', effort: 'high', permission: 'readonly', prompt: 'Task',
    }, 'C:\\work')
    await new Promise(resolve => setTimeout(resolve, 0))
    clock = 190002
    launcher.checkWatchdog()
    assert.equal(notices.length, 2)
    rejectRunner(new Error('boom'))
    await failing.promise
    assert.equal(failing.status, 'failed')
    assert.deepEqual(failing.warnings, [])
    assert.equal(failing.notifiedWarningCodes.size, 0)
    clock = 220001
    launcher.checkWatchdog()
    assert.equal(notices.length, 2, 'failed run adds no notification')
  } finally {
    launcher.stop()
  }
})

test('watchdog catches notifier failures and keeps checking warnings', async () => {
  let clock = 100000
  let resolveRunner
  let currentLog = logRun({ updatedAt: 100000, startedAt: 100000 })
  let shouldThrow = true
  const notices = []
  const launcher = new Launcher({
    monitor: {
      snapshot: () => ({
        runs: [{ ...currentLog }],
        session: { id: null, matchedCount: 0 },
        limits: { maxRuns: 30, lookbackHours: 24 },
        totalRecent: 1,
        generatedAt: clock,
      }),
    },
    config: { stallWarnAfterMs: 30000, watchdogIntervalMs: 5000, loopWarnRepeats: 5 },
    now: () => clock,
    runners: {
      codex: (options) => {
        options.onStart('ext-1')
        return new Promise((resolve) => { resolveRunner = resolve })
      },
    },
    notify: (run, warnings, text) => {
      if (shouldThrow) throw new Error('agent boom')
      notices.push({ run, warnings, text })
    },
  })
  try {
    const run = launcher.start({
      sessionId: 'sess', harness: 'codex', model: 'm', effort: 'high', permission: 'readonly', prompt: 'Task',
    }, 'C:\\work')
    await new Promise(resolve => setTimeout(resolve, 0))
    clock = 130001
    launcher.checkWatchdog()
    assert.deepEqual(run.warnings, [{ code: 'stalled', inactiveMs: 30001 }])
    assert.equal(run.status, 'running')
    assert.equal(run.controller.signal.aborted, false)
    assert.equal(launcher.activeCount(), 1)
    assert.equal(notices.length, 0)
    assert.ok(launcher.diagnostics.some(line => /watchdog notify/.test(line) && /agent boom/.test(line)))

    currentLog = logRun({ updatedAt: 130000, startedAt: 100000, stepCount: 1 })
    clock = 130001
    launcher.checkWatchdog()
    assert.deepEqual(run.warnings, [])

    shouldThrow = false
    clock = 170001
    launcher.checkWatchdog()
    assert.deepEqual(run.warnings, [{ code: 'stalled', inactiveMs: 40001 }])
    assert.equal(notices.length, 1)
  } finally {
    launcher.stop()
    resolveRunner?.({ status: 'completed', finalText: 'late' })
  }
})

test('watchdog refreshes progress from monitor snapshots without any panel merge', async () => {
  let clock = 100000
  let resolveRunner
  let snapshotAt = 100000
  const monitor = {
    snapshot: () => ({
      runs: [logRun({ updatedAt: snapshotAt, startedAt: 100000 })],
      session: { id: null, matchedCount: 0 },
      limits: { maxRuns: 30, lookbackHours: 24 },
      totalRecent: 1,
      generatedAt: clock,
    }),
  }
  const notices = []
  const launcher = new Launcher({
    monitor,
    config: { stallWarnAfterMs: 30000, watchdogIntervalMs: 5000, loopWarnRepeats: 5 },
    now: () => clock,
    runners: {
      codex: (options) => {
        options.onStart('ext-1')
        return new Promise((resolve) => { resolveRunner = resolve })
      },
    },
    notify: (run, warnings, text) => notices.push({ run, warnings, text }),
  })
  try {
    const run = launcher.start({
      sessionId: 'sess', harness: 'codex', model: 'm', effort: 'high', permission: 'readonly', prompt: 'Task',
    }, 'C:\\work')
    await new Promise(resolve => setTimeout(resolve, 0))
    clock = 130001
    launcher.checkWatchdog()
    assert.deepEqual(run.warnings, [{ code: 'stalled', inactiveMs: 30001 }])
    assert.equal(notices.length, 1)

    snapshotAt = 130000
    clock = 130001
    launcher.checkWatchdog()
    assert.deepEqual(run.warnings, [], 'progress is read from the monitor snapshot without merge')
    assert.equal(run.status, 'running')
    assert.equal(notices.length, 1)

    clock = 170001
    launcher.checkWatchdog()
    assert.deepEqual(run.warnings, [{ code: 'stalled', inactiveMs: 40001 }])
    assert.equal(notices.length, 2)
  } finally {
    launcher.stop()
    resolveRunner?.({ status: 'completed', finalText: 'late' })
  }
})

function createClientHarness() {
  const source = fs.readFileSync(path.join(import.meta.dirname, '..', 'client.js'), 'utf8')
  const start = source.indexOf('    const DEFAULTS_ERROR_CODES = [')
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

test('client RunCard renders the warningTimeout failure reason', () => {
  const harness = createClientHarness()
  const copy = {
    'run.error.warningTimeout': '告警提醒后用户超时未响应，运行已自动停止。',
    'status.failed': '失败',
  }
  const t = (key, params = {}) => {
    let value = copy[key] || key
    for (const [name, replacement] of Object.entries(params)) {
      value = value.split('{' + name + '}').join(String(replacement))
    }
    return value
  }
  const tree = harness.render({
    key: 'launch:l2', harness: 'codex', shortId: 'l2', status: 'failed', title: 'Task',
    errorCode: 'warningTimeout',
    error: 'The run was stopped automatically because no user response arrived after a warning.',
    steps: [], tokens: {},
  }, t, 'session-9')
  const errors = harness.findAll(tree, node => node.props && node.props.className === 'agm-error')
  assert.equal(errors.length, 1)
  assert.match(harness.text(errors[0]), /告警提醒后用户超时未响应，运行已自动停止/)
  assert.match(harness.source, /'run\.error\.warningTimeout': '告警提醒后用户超时未响应，运行已自动停止。'/)
  assert.match(harness.source, /'run\.error\.warningTimeout': 'The run was stopped automatically because no user response arrived after a warning\.'/)
  assert.match(harness.source, /const RUN_ERROR_CODES = \[[^\]]*'warningTimeout'/)
})

function createCompletionHarness({ notifyCompletion = () => {} } = {}) {
  let clock = 100000
  const pending = new Map()
  const fake = createTimeoutTimers()
  const calls = []
  const launcher = new Launcher({
    monitor: { sessionCwd: () => 'C:\\work', snapshot: () => emptySnapshot(clock) },
    config: { watchdogIntervalMs: 5000, stallWarnAfterMs: 30000, loopWarnRepeats: 5, warningAutoStopAfterMs: 60000 },
    now: () => clock,
    timers: fake.timers,
    notify: () => {},
    notifyCompletion: (sessionId, text) => {
      calls.push({ sessionId, text })
      return notifyCompletion(sessionId, text)
    },
    runners: {
      codex: (options) => new Promise((resolve, reject) => {
        pending.set(options.prompt, { resolve, reject })
      }),
    },
  })
  const input = { sessionId: 'sess', harness: 'codex', model: 'm', effort: 'high', permission: 'readonly', prompt: 'Task' }
  return {
    launcher,
    fake,
    calls,
    async settle(prompt, outcome = {}) {
      const entry = pending.get(prompt)
      if (!entry) throw new Error('no pending runner for ' + prompt)
      if (outcome.error) entry.reject(outcome.error)
      else entry.resolve(outcome.result ?? { status: 'completed', finalText: 'finished ' + prompt })
      await new Promise((resolve) => setTimeout(resolve, 0))
    },
    start(prompt = 'Task', { sessionId = 'sess', background = true } = {}) {
      const runInput = { ...input, sessionId, prompt }
      return background ? launcher.startBackground(runInput, { cwd: 'C:\\work' }) : launcher.start(runInput, 'C:\\work')
    },
    completionTimers() {
      return fake.pending().filter((handle) => handle.ms === COMPLETION_BATCH_MS)
    },
    fireCompletionTimers() {
      for (const handle of fake.pending().filter((item) => item.ms === COMPLETION_BATCH_MS)) fake.fire(handle)
    },
  }
}

test('background runs send one completion notice on done and failed with bounded content', async () => {
  const h = createCompletionHarness()
  try {
    const done = h.start('Background task')
    await h.settle('Background task', { result: { status: 'completed', finalText: 'Finished the work' } })
    assert.equal(h.completionTimers().length, 1)
    assert.equal(h.calls.length, 0)
    h.fireCompletionTimers()
    assert.equal(h.calls.length, 1)
    assert.equal(h.calls[0].sessionId, 'sess')
    const doneText = h.calls[0].text
    assert.match(doneText, /^\[外部运行完成\]/)
    assert.match(doneText, /done（完成）/)
    assert.match(doneText, /harness：codex/)
    assert.ok(doneText.includes('短 id：' + done.id.slice(-8)))
    assert.ok(doneText.includes('- runId：' + done.id))
    assert.match(doneText, /模型 \/ 思考强度：m \/ high/)
    assert.ok(doneText.includes('工作目录：C:\\work'))
    assert.match(doneText, /任务：Background task/)
    assert.match(doneText, /Finished the work/)
    assert.match(doneText, /不是用户回复/)
    assert.ok(doneText.includes('wait_external_agent({ runIds: ["' + done.id + '"] })'))
    assert.match(doneText, /list_external_agent_runs/)
    assert.equal(done.status, 'done')
    assert.deepEqual(done.warnings, [])
    h.launcher.finishRun(done)
    assert.equal(h.completionTimers().length, 0)
    assert.equal(h.calls.length, 1)

    const failed = h.start('Failing task')
    await h.settle('Failing task', { error: new LaunchFailure('timeout', 'x'.repeat(800)) })
    assert.equal(failed.status, 'failed')
    h.fireCompletionTimers()
    assert.equal(h.calls.length, 2)
    const failedText = h.calls[1].text
    assert.match(failedText, /failed（失败）/)
    assert.match(failedText, /错误码：timeout/)
    assert.match(failedText, /错误：The run timed out\./)
    assert.match(failedText, /错误详情：\n/)
    assert.equal(failedText.includes('x'.repeat(600)), false, 'error detail is bounded')

    const long = h.start('Long answer')
    await h.settle('Long answer', { result: { status: 'completed', finalText: 'y'.repeat(6000) } })
    h.fireCompletionTimers()
    assert.equal(h.calls.length, 3)
    assert.match(h.calls[2].text, /…/)
    assert.ok(h.calls[2].text.length < 5200, 'final answer summary is bounded')

    const blockingDirect = h.start('Blocking direct', { background: false })
    await h.settle('Blocking direct')
    await blockingDirect.promise
    assert.equal(h.completionTimers().length, 0)
    assert.equal(h.calls.length, 3)

    const runAndWaitPromise = h.launcher.runAndWait({
      sessionId: 'sess', harness: 'codex', model: 'm', effort: 'high', permission: 'readonly', prompt: 'runAndWait task',
    }, { cwd: 'C:\\work' })
    await h.settle('runAndWait task')
    await runAndWaitPromise
    assert.equal(h.completionTimers().length, 0)
    assert.equal(h.calls.length, 3)
  } finally {
    h.launcher.stop()
  }
})

test('background runs finishing in the same short window merge into one notice per session', async () => {
  const h = createCompletionHarness()
  try {
    const first = h.start('First')
    const second = h.start('Second')
    await h.settle('First')
    await h.settle('Second')
    assert.equal(h.completionTimers().length, 1)
    h.fireCompletionTimers()
    assert.equal(h.calls.length, 1)
    assert.match(h.calls[0].text, /2 个后台运行/)
    assert.ok(h.calls[0].text.includes('- runId：' + first.id))
    assert.ok(h.calls[0].text.includes('- runId：' + second.id))
    assert.ok(h.calls[0].text.includes('"' + first.id + '"'))
    assert.ok(h.calls[0].text.includes('"' + second.id + '"'))

    const other = h.start('Other session', { sessionId: 'other' })
    await h.settle('Other session')
    assert.equal(h.completionTimers().length, 1)
    h.fireCompletionTimers()
    assert.equal(h.calls.length, 2)
    assert.equal(h.calls[1].sessionId, 'other')
    assert.ok(h.calls[1].text.includes(other.id))
    assert.equal(h.calls[1].text.includes(first.id), false)
  } finally {
    h.launcher.stop()
  }
})

test('waitRuns suppresses completion notices for terminal runs but not for still-running ones', async () => {
  const h = createCompletionHarness()
  try {
    const first = h.start('Waited')
    await h.settle('Waited', { result: { status: 'completed', finalText: 'waited result' } })
    assert.equal(h.completionTimers().length, 1)
    const waited = await h.launcher.waitRuns([first.id], 'sess', { timeoutMs: 1000 })
    assert.equal(waited.allDone, true)
    assert.equal(waited.runs[0].finalText, 'waited result')
    assert.equal(h.completionTimers().length, 0)
    h.fireCompletionTimers()
    assert.equal(h.calls.length, 0)

    const running = h.start('Still running')
    const timed = await h.launcher.waitRuns([running.id], 'sess', { timeoutMs: 10 })
    assert.equal(timed.timedOut, true)
    await h.settle('Still running')
    assert.equal(h.completionTimers().length, 1)
    h.fireCompletionTimers()
    assert.equal(h.calls.length, 1)
    assert.ok(h.calls[0].text.includes(running.id))

    const kept = h.start('Kept')
    const removed = h.start('Removed')
    await h.settle('Kept')
    await h.settle('Removed')
    assert.equal(h.completionTimers().length, 1)
    const result = await h.launcher.waitRuns([removed.id], 'sess', { timeoutMs: 1000 })
    assert.equal(result.runs[0].status, 'done')
    h.fireCompletionTimers()
    assert.equal(h.calls.length, 2)
    assert.ok(h.calls[1].text.includes(kept.id))
    assert.equal(h.calls[1].text.includes(removed.id), false)
  } finally {
    h.launcher.stop()
  }
})

test('stop_external_agent suppresses its run notice while panel cancel still notifies', async () => {
  const h = createCompletionHarness()
  try {
    const stoppedByTool = h.start('Stopped by tool')
    const view = h.launcher.stopRun(stoppedByTool.id, 'sess')
    assert.equal(view.status, 'failed')
    assert.equal(view.errorCode, 'cancelled')
    assert.equal(h.completionTimers().length, 0)
    h.fireCompletionTimers()
    assert.equal(h.calls.length, 0)

    const stoppedByPanel = h.start('Stopped by panel')
    const result = h.launcher.cancel(stoppedByPanel.id, 'sess')
    assert.equal(result.errorCode, 'cancelled')
    assert.equal(h.completionTimers().length, 1)
    h.fireCompletionTimers()
    assert.equal(h.calls.length, 1)
    assert.ok(h.calls[0].text.includes(stoppedByPanel.id))
    assert.match(h.calls[0].text, /cancelled/)
    assert.match(h.calls[0].text, /failed（失败）/)
  } finally {
    h.launcher.stop()
  }
})

test('Launcher.stop clears pending completion notices and never notifies on unload', async () => {
  const queued = createCompletionHarness()
  queued.start('Queued')
  await queued.settle('Queued')
  assert.equal(queued.completionTimers().length, 1)
  queued.launcher.stop()
  assert.equal(queued.fake.pending().length, 0)
  queued.fireCompletionTimers()
  assert.equal(queued.calls.length, 0)

  const running = createCompletionHarness()
  running.start('Running on stop')
  running.launcher.stop()
  assert.equal(running.completionTimers().length, 0)
  running.fireCompletionTimers()
  assert.equal(running.calls.length, 0)
})

test('completion notify failures are diagnosed, never thrown and leave no pending state', async () => {
  let mode = 'throw'
  const h = createCompletionHarness({
    notifyCompletion: () => {
      if (mode === 'throw') throw new Error('followup failed')
      if (mode === 'reject') return Promise.reject(new Error('async failed'))
      return undefined
    },
  })
  try {
    h.start('Throws')
    await h.settle('Throws')
    assert.doesNotThrow(() => h.fireCompletionTimers())
    assert.ok(h.launcher.diagnostics.some((line) => line.includes('completion notify') && line.includes('followup failed')))
    assert.equal(h.fake.pending().length, 0)

    mode = 'reject'
    h.start('Rejects')
    await h.settle('Rejects')
    h.fireCompletionTimers()
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.ok(h.launcher.diagnostics.some((line) => line.includes('completion notify') && line.includes('async failed')))
    assert.equal(h.fake.pending().length, 0)

    mode = 'ok'
    const ok = h.start('Works later')
    await h.settle('Works later')
    h.fireCompletionTimers()
    assert.equal(h.calls.length, 3)
    assert.ok(h.calls[2].text.includes(ok.id))
  } finally {
    h.launcher.stop()
  }
})

test('background run stopped by warningTimeout still sends one completion notice', async () => {
  const notices = []
  const completions = []
  const h = createAutoStopHarness({
    background: true,
    notify: (run, warnings, text) => { notices.push(text) },
    notifyCompletion: (sessionId, text) => { completions.push({ sessionId, text }) },
  })
  const run = await h.startRun()
  try {
    h.setLog(logRun({ updatedAt: 100000, startedAt: 100000, steps: toolSteps(5, 'shell', 'npm test'), stepCount: 5 }))
    h.setClock(130001)
    h.launcher.checkWatchdog()
    assert.equal(notices.length, 1)
    assert.equal(h.deliver(run), true)
    const autoStop = run.warningAutoStopTimer
    assert.ok(autoStop)
    h.setClock(190001)
    h.fake.fire(autoStop)
    assert.equal(run.status, 'failed')
    assert.equal(run.errorCode, 'warningTimeout')
    const timers = h.fake.pending()
    assert.equal(timers.length, 1)
    assert.equal(timers[0].ms, COMPLETION_BATCH_MS)
    h.fake.fire(timers[0])
    assert.equal(completions.length, 1)
    assert.equal(completions[0].sessionId, 'sess')
    assert.match(completions[0].text, /failed（失败）/)
    assert.match(completions[0].text, /错误码：warningTimeout/)
    assert.equal(notices.length, 1)
    assert.equal(h.fake.pending().length, 0)
  } finally {
    h.stop()
  }
})
