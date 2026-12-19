import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  Launcher,
  buildInteractionNotice,
  INTERACTION_NOTIFY_RETRY_BASE_MS,
  INTERACTION_NOTIFY_RETRY_MAX_MS,
} from '../lib/launcher.js'
import {
  apply,
  attachUserResponseListeners,
  createInteractionNotifier,
  INTERACTION_MESSAGE_SOURCE,
} from '../index.js'
import { Monitor } from '../lib/monitor.js'

const flush = () => new Promise((resolve) => setImmediate(resolve))

function createTimeoutTimers() {
  let nextId = 1
  const timeouts = new Map()
  const intervals = []
  const timers = {
    setInterval(handler, ms) {
      const handle = { id: nextId++, handler, ms, unref() {} }
      intervals.push(handle)
      return handle
    },
    clearInterval(handle) {
      const index = intervals.indexOf(handle)
      if (index >= 0) intervals.splice(index, 1)
    },
    setTimeout(handler, ms) {
      const handle = { id: nextId++, handler, ms, cleared: false, unrefCalled: false, unref() { handle.unrefCalled = true } }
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
    pendingTimeouts() { return [...timeouts.values()] },
    pendingIntervals() { return [...intervals] },
    fireNext() {
      const next = timeouts.values().next().value
      if (!next) return null
      timeouts.delete(next.id)
      next.cleared = true
      next.handler()
      return next
    },
    fireAll() {
      const fired = []
      for (const handle of [...timeouts.values()]) {
        if (handle.cleared) continue
        timeouts.delete(handle.id)
        handle.cleared = true
        handle.handler()
        fired.push(handle)
      }
      return fired
    },
  }
}

function createScriptedRunner() {
  const calls = []
  const runner = (options) => {
    let resolve
    let reject
    const promise = new Promise((res, rej) => { resolve = res; reject = rej })
    calls.push({ options, resolve, reject })
    return promise
  }
  return { runner, calls }
}

function baseSnapshot(sessionId, runs = [], generatedAt = 100000) {
  return {
    version: 1,
    generatedAt,
    poll: { intervalMs: 1000, pollCount: 1, lastPollAt: generatedAt, lastScanAt: generatedAt },
    session: { id: sessionId, logFound: false, promptCount: 0, matchedCount: runs.filter((r) => r.matched).length },
    limits: { lookbackHours: 1, maxRuns: 30, staleAfterMs: 300000 },
    runs,
    diagnostics: [],
    totalRecent: runs.length,
  }
}

function approvalDesc(title = 'Run command', extra = {}) {
  return {
    harness: 'antigravity',
    kind: 'permission',
    type: 'approval',
    title,
    summary: 'Execute npm test in workspace',
    details: { command: 'npm test', hugeBlob: 'D'.repeat(5000) },
    options: [
      { id: 'allow', label: 'Allow once', kind: 'allow_once' },
      { id: 'deny', label: 'Deny', kind: 'reject_once' },
    ],
    ...extra,
  }
}

function questionDesc(title = 'Need answers') {
  return {
    harness: 'codex',
    kind: 'userInput',
    type: 'question',
    title,
    summary: 'Provide environment & secret',
    questions: [
      { id: 'env', header: 'Environment', question: 'Which environment?', options: [{ label: 'staging' }] },
      { id: 'apiKey', header: 'API Key', question: 'Enter token', isSecret: true },
    ],
  }
}

test('Launcher.merge attaches requests only to owning session runs with records and isolates sessions', async () => {
  let clock = 100000
  const agy = createScriptedRunner()
  const launcher = new Launcher({
    monitor: { sessionCwd: () => 'C:\\work' },
    config: { launchTimeoutMs: 60000, lookbackHours: 1 },
    now: () => clock,
    runners: { antigravity: agy.runner },
  })
  try {
    // Run 1: session A, has interaction
    const runA = launcher.startBackground({
      sessionId: 'sess-a', harness: 'antigravity', model: 'gemini-4-neon', effort: 'high', permission: 'allow', prompt: 'with interaction',
    }, { cwd: 'C:\\work' })
    agy.calls[0].options.onStart('ext-a')
    // Run 2: session A, NO interactions
    const runNoReq = launcher.startBackground({
      sessionId: 'sess-a', harness: 'antigravity', model: 'gemini-4-neon', effort: 'high', permission: 'readonly', prompt: 'without interaction',
    }, { cwd: 'C:\\work' })
    // Run 3: session B, has interaction
    const runB = launcher.startBackground({
      sessionId: 'sess-b', harness: 'antigravity', model: 'gemini-4-neon', effort: 'high', permission: 'allow', prompt: 'other session',
    }, { cwd: 'C:\\work' })

    const pA = agy.calls[0].options.requestDecision({
      ...approvalDesc('Approve A'),
      raw: { secret: 'RAW_SECRET_A' },
    })
    const pB = agy.calls[2].options.requestDecision(approvalDesc('Approve B'))

    // Log-only run in snapshot for sess-a + matched log run for runA
    const snapshotA = baseSnapshot('sess-a', [
      {
        key: 'antigravity:ext-a', harness: 'antigravity', externalId: 'ext-a', status: 'running',
        title: 'with interaction', startedAt: clock, updatedAt: clock, matched: false, matchedTool: null, steps: [],
      },
      {
        key: 'antigravity:native-subagent', harness: 'antigravity', externalId: 'native-1', status: 'done',
        title: 'Native log run', startedAt: clock - 10, updatedAt: clock - 10, matched: true, matchedTool: 'antigravity', steps: [],
      },
    ], clock)

    const mergedA = launcher.merge(snapshotA, 'sess-a')
    assert.equal(mergedA.runs.some((r) => r.key === runB.key), false, 'sess-b run must not appear in sess-a')
    const mergedRunA = mergedA.runs.find((r) => r.key === runA.key)
    const mergedNoReq = mergedA.runs.find((r) => r.key === runNoReq.key)
    const mergedNative = mergedA.runs.find((r) => r.key === 'antigravity:native-subagent')

    assert.ok(mergedRunA)
    assert.equal(Array.isArray(mergedRunA.requests), true)
    assert.equal(mergedRunA.requests.length, 1)
    assert.equal(mergedRunA.requests[0].status, 'pending')
    assert.equal(mergedRunA.requests[0].title, 'Approve A')
    assert.equal('sessionId' in mergedRunA.requests[0], false)
    assert.equal('raw' in mergedRunA.requests[0], false)
    assert.equal('resolve' in mergedRunA.requests[0], false)

    assert.ok(mergedNoReq)
    assert.equal('requests' in mergedNoReq, false, 'run with no interactions must not add requests field')
    assert.ok(mergedNative)
    assert.equal('requests' in mergedNative, false, 'log-only run must not add requests field')

    const mergedB = launcher.merge(baseSnapshot('sess-b', [], clock), 'sess-b')
    assert.equal(mergedB.runs.length, 1)
    assert.equal(mergedB.runs[0].key, runB.key)
    assert.equal(mergedB.runs[0].requests[0].title, 'Approve B')
    assert.equal(JSON.stringify(mergedB).includes('Approve A'), false)

    // Answer runA and finish -> history remains in merge
    const reqA = mergedRunA.requests[0]
    launcher.answerRequest(runA.id, 'sess-a', reqA.requestId, { choice: 'allow' })
    await pA
    agy.calls[0].resolve({ finalText: 'done A' })
    await runA.promise

    const afterDoneA = launcher.merge(baseSnapshot('sess-a', [], clock), 'sess-a')
    const doneViewA = afterDoneA.runs.find((r) => r.key === runA.key)
    assert.equal(doneViewA.status, 'done')
    assert.equal(doneViewA.requests.length, 1)
    assert.equal(doneViewA.requests[0].status, 'answered')
    assert.deepEqual(doneViewA.requests[0].decision, { choice: 'allow' })

    // Cancel runB -> cancelled history remains until prune
    launcher.cancel(runB.id, 'sess-b')
    await pB
    agy.calls[2].resolve({ finalText: 'cancelled B' })
    await runB.promise
    const afterCancelB = launcher.merge(baseSnapshot('sess-b', [], clock), 'sess-b')
    assert.equal(afterCancelB.runs[0].requests[0].status, 'cancelled')

    // Prune drops run and its interactions
    clock += 3600001
    agy.calls[1].resolve({ finalText: 'done no req' })
    await runNoReq.promise
    clock += 3600001
    const afterPruneA = launcher.merge(baseSnapshot('sess-a', [], clock), 'sess-a')
    assert.equal(afterPruneA.runs.length, 0)
    assert.equal(launcher.interactions.size, 0)
  } finally {
    launcher.stop()
  }
})

test('buildInteractionNotice formats bounded Chinese notice without raw or answer leaks', () => {
  const hugeSummary = 'S'.repeat(2000)
  const approvalNotice = buildInteractionNotice(
    { id: '12345678-aaaa-bbbb-cccc-000000000001', harness: 'antigravity' },
    {
      requestId: 'req-123',
      runId: '12345678-aaaa-bbbb-cccc-000000000001',
      harness: 'antigravity',
      type: 'approval',
      title: 'Allow shell command',
      summary: hugeSummary,
      details: { secretBlob: 'MUST_NOT_DUMP_DETAILS_' + 'Z'.repeat(3000) },
      options: [
        { id: 'o1', label: 'Allow once' },
        { id: 'o2', label: 'Deny' },
      ],
      raw: { internal: 'RAW_MUST_NOT_LEAK' },
      sessionId: 'sess-secret',
    },
  )
  assert.match(approvalNotice, /外部运行待决请求/)
  assert.match(approvalNotice, /不是用户回复或授权/)
  assert.match(approvalNotice, /不要替用户批准或作答/)
  assert.match(approvalNotice, /12345678-aaaa-bbbb-cccc-000000000001/)
  assert.match(approvalNotice, /req-123/)
  assert.match(approvalNotice, /antigravity/)
  assert.match(approvalNotice, /权限审批/)
  assert.match(approvalNotice, /Allow shell command/)
  assert.match(approvalNotice, /Allow once \/ Deny/)
  assert.match(approvalNotice, /外部运行.*RunCard/)
  assert.equal(approvalNotice.includes('MUST_NOT_DUMP_DETAILS'), false)
  assert.equal(approvalNotice.includes('RAW_MUST_NOT_LEAK'), false)
  assert.equal(approvalNotice.includes('sess-secret'), false)
  assert.ok(approvalNotice.length < 1500, 'notice must be bounded even for large summary/details')

  const questionNotice = buildInteractionNotice(
    { id: 'run-codex-1', externalId: 'thread-abcdef12', harness: 'codex' },
    {
      requestId: 'req-q1',
      runId: 'run-codex-1',
      harness: 'codex',
      type: 'question',
      title: 'Need user input',
      summary: 'Answer questions',
      questions: [
        { id: 'q1', header: 'Env', question: 'Which env?' },
        { id: 'q2', header: 'Token', question: 'Secret token?', isSecret: true },
      ],
    },
  )
  assert.match(questionNotice, /回答问题/)
  assert.match(questionNotice, /abcdef12/)
  assert.match(questionNotice, /Env；Token/)
})

test('notifyInteraction delivers once on sync success and skips timers when omitted', async () => {
  const fake = createTimeoutTimers()
  const agy = createScriptedRunner()
  const sent = []
  const launcher = new Launcher({
    monitor: { sessionCwd: () => 'C:\\work', snapshot: () => baseSnapshot('sess') },
    config: { launchTimeoutMs: 60000 },
    timers: fake.timers,
    notifyInteraction: (sessionId, text) => { sent.push({ sessionId, text }) },
    runners: { antigravity: agy.runner },
  })
  const noNotifyRunner = createScriptedRunner()
  const launcherNoNotify = new Launcher({
    monitor: { sessionCwd: () => 'C:\\work' },
    config: { launchTimeoutMs: 60000 },
    timers: fake.timers,
    runners: { antigravity: noNotifyRunner.runner },
  })
  try {
    const run = launcher.startBackground({
      sessionId: 'sess-sync', harness: 'antigravity', model: 'm', effort: 'high', permission: 'allow', prompt: 'task',
    }, { cwd: 'C:\\work' })
    const revBefore = launcher.revision
    const p1 = agy.calls[0].options.requestDecision(approvalDesc('Sync Req'))
    assert.equal(launcher.revision, revBefore + 1)
    assert.equal(sent.length, 1)
    assert.equal(sent[0].sessionId, 'sess-sync')
    assert.match(sent[0].text, /Sync Req/)
    assert.equal(fake.pendingTimeouts().length, 0)

    // Subsequent merges / watchdog ticks do not re-send or bump revision
    const revAfterOpen = launcher.revision
    launcher.merge(baseSnapshot('sess-sync'), 'sess-sync')
    launcher.checkWatchdog()
    assert.equal(sent.length, 1)
    assert.equal(launcher.revision, revAfterOpen)

    const [req] = launcher.listRequests(run.id, 'sess-sync')
    launcher.answerRequest(run.id, 'sess-sync', req.requestId, { choice: 'allow' })
    await p1
    agy.calls[0].resolve({ finalText: 'ok' })
    await run.promise

    // No notifyInteraction -> no timers, no diagnostics
    const run2 = launcherNoNotify.startBackground({
      sessionId: 'sess-none', harness: 'antigravity', model: 'm', effort: 'high', permission: 'allow', prompt: 'task',
    }, { cwd: 'C:\\work' })
    const p2 = noNotifyRunner.calls[0].options.requestDecision(approvalDesc('No Notify'))
    assert.equal(fake.pendingTimeouts().length, 0)
    assert.equal(launcherNoNotify.diagnostics.length, 0)
    assert.equal(launcherNoNotify.interactionDeliveries.size, 0)
    launcherNoNotify.stop()
    await p2
    noNotifyRunner.calls[0].resolve({ finalText: 'late' })
    await run2.promise
  } finally {
    launcher.stop()
    launcherNoNotify.stop()
  }
})

test('notifyInteraction retries sync throws and async rejections with backoff and stops on terminal state', async () => {
  const fake = createTimeoutTimers()
  const agy = createScriptedRunner()
  const unhandled = []
  const onUnhandled = (reason) => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)

  let mode = 'sync-throw'
  let deferredPromise = null
  const sent = []
  const launcher = new Launcher({
    monitor: { sessionCwd: () => 'C:\\work' },
    config: { launchTimeoutMs: 60000 },
    timers: fake.timers,
    notifyInteraction: (sessionId, text) => {
      sent.push({ sessionId, text, mode })
      if (mode === 'sync-throw') throw new Error('no live agent for session ' + sessionId)
      if (mode === 'async-reject') return Promise.reject(new Error('queue failed async'))
      if (mode === 'thenable-throw') {
        return {
          then() { throw new Error('thenable exploded') },
        }
      }
      if (mode === 'in-flight') {
        let res
        let rej
        const promise = new Promise((r, j) => { res = r; rej = j })
        deferredPromise = { resolve: res, reject: rej }
        return promise
      }
      return Promise.resolve()
    },
    runners: { antigravity: agy.runner },
  })

  try {
    // 1. Sync throw -> retry 1000ms -> async reject -> retry 2000ms -> thenable throw -> retry 4000ms -> resolve -> no more retries
    const run1 = launcher.startBackground({
      sessionId: 'sess-retry', harness: 'antigravity', model: 'm', effort: 'high', permission: 'allow', prompt: 'retry test',
    }, { cwd: 'C:\\work' })
    const p1 = agy.calls[0].options.requestDecision(approvalDesc('Retry Req'))
    const [req1] = launcher.listRequests(run1.id, 'sess-retry')

    assert.equal(sent.length, 1)
    assert.equal(fake.pendingTimeouts().length, 1)
    assert.equal(fake.pendingTimeouts()[0].ms, INTERACTION_NOTIFY_RETRY_BASE_MS)
    assert.equal(fake.pendingTimeouts()[0].unrefCalled, true)
    assert.ok(launcher.diagnostics.some((d) => d.includes('interaction notify')))

    mode = 'async-reject'
    fake.fireNext()
    await flush()
    assert.equal(sent.length, 2)
    assert.equal(fake.pendingTimeouts().length, 1)
    assert.equal(fake.pendingTimeouts()[0].ms, INTERACTION_NOTIFY_RETRY_BASE_MS * 2)

    mode = 'thenable-throw'
    fake.fireNext()
    assert.equal(sent.length, 3)
    assert.equal(fake.pendingTimeouts().length, 1)
    assert.equal(fake.pendingTimeouts()[0].ms, Math.min(INTERACTION_NOTIFY_RETRY_BASE_MS * 4, INTERACTION_NOTIFY_RETRY_MAX_MS))

    mode = 'resolve'
    fake.fireNext()
    await flush()
    assert.equal(sent.length, 4)
    assert.equal(fake.pendingTimeouts().length, 0, 'no retry scheduled after async success')

    // Re-queueing same requestId is a no-op
    launcher.queueInteractionNotification(run1, req1)
    assert.equal(sent.length, 4)

    launcher.answerRequest(run1.id, 'sess-retry', req1.requestId, { choice: 'allow' })
    await p1
    agy.calls[0].resolve({ finalText: 'done' })
    await run1.promise

    // 2. Answering while retry timer is pending cancels timer and never fires stale notice
    mode = 'sync-throw'
    const run2 = launcher.startBackground({
      sessionId: 'sess-cancel-retry', harness: 'antigravity', model: 'm', effort: 'high', permission: 'allow', prompt: 'answer cancels timer',
    }, { cwd: 'C:\\work' })
    const p2 = agy.calls[1].options.requestDecision(approvalDesc('Cancel Timer Req'))
    const [req2] = launcher.listRequests(run2.id, 'sess-cancel-retry')
    const countBeforeAnswer = sent.length
    assert.equal(fake.pendingTimeouts().length, 1)
    const retryHandle = fake.pendingTimeouts()[0]

    launcher.answerRequest(run2.id, 'sess-cancel-retry', req2.requestId, { choice: 'deny' })
    await p2
    assert.equal(retryHandle.cleared, true)
    assert.equal(fake.pendingTimeouts().length, 0)
    assert.equal(launcher.interactionDeliveries.size, 0)
    assert.equal(sent.length, countBeforeAnswer)

    // 3. In-flight promise does not duplicate; settling after stop() does not schedule retry
    mode = 'in-flight'
    const p3 = agy.calls[1].options.requestDecision(approvalDesc('InFlight Req'))
    const countInFlight = sent.length
    const [req3] = launcher.listRequests(run2.id, 'sess-cancel-retry').filter((r) => r.status === 'pending')
    launcher.queueInteractionNotification(run2, req3)
    assert.equal(sent.length, countInFlight, 'in-flight attempt must not duplicate')
    assert.equal(fake.pendingTimeouts().length, 0)

    launcher.stop()
    await p3
    deferredPromise.reject(new Error('late reject after stop'))
    await flush()
    assert.equal(fake.pendingTimeouts().length, 0)
    assert.equal(launcher.interactionDeliveries.size, 0)
    agy.calls[1].resolve({ finalText: 'late' })
    await run2.promise

    await flush()
    assert.deepEqual(unhandled, [])
  } finally {
    process.off('unhandledRejection', onUnhandled)
    launcher.stop()
  }
})

test('Two pending requests deliver and retry independently, and completion notice stays intact', async () => {
  const fake = createTimeoutTimers()
  const codex = createScriptedRunner()
  const agy = createScriptedRunner()
  const interactionSent = []
  const completionSent = []
  let failRun1 = true
  const launcher = new Launcher({
    monitor: { sessionCwd: () => 'C:\\work' },
    config: { launchTimeoutMs: 60000 },
    timers: fake.timers,
    notifyInteraction: (sessionId, text) => {
      interactionSent.push({ sessionId, text })
      if (sessionId === 'sess-1' && failRun1) throw new Error('temporary failure')
    },
    notifyCompletion: (sessionId, text) => {
      completionSent.push({ sessionId, text })
    },
    runners: { antigravity: agy.runner, codex: codex.runner },
  })
  try {
    const run1 = launcher.startBackground({
      sessionId: 'sess-1', harness: 'antigravity', model: 'm', effort: 'high', permission: 'allow', prompt: 'one',
    }, { cwd: 'C:\\work' })
    const run2 = launcher.startBackground({
      sessionId: 'sess-2', harness: 'codex', model: 'm', effort: 'high', permission: 'readonly', prompt: 'two',
    }, { cwd: 'C:\\work' })

    const p1 = agy.calls[0].options.requestDecision(approvalDesc('First'))
    const p2 = codex.calls[0].options.requestDecision(questionDesc('Second'))
    assert.equal(interactionSent.length, 2)
    assert.equal(fake.pendingTimeouts().length, 1, 'only sess-1 scheduled a retry')

    failRun1 = false
    fake.fireNext()
    assert.equal(interactionSent.length, 3)
    assert.equal(fake.pendingTimeouts().length, 0)

    const [r1] = launcher.listRequests(run1.id, 'sess-1')
    const [r2] = launcher.listRequests(run2.id, 'sess-2')
    launcher.answerRequest(run1.id, 'sess-1', r1.requestId, { choice: 'allow' })
    launcher.answerRequest(run2.id, 'sess-2', r2.requestId, { answers: { env: ['staging'], apiKey: ['sec'] } })
    await Promise.all([p1, p2])

    agy.calls[0].resolve({ finalText: 'done 1' })
    codex.calls[0].resolve({ status: 'completed', finalText: 'done 2' })
    await Promise.all([run1.promise, run2.promise])

    // Flush completion batch timers
    assert.equal(fake.pendingTimeouts().length, 2)
    fake.fireAll()
    assert.equal(completionSent.length, 2)
    assert.equal(launcher.interactionDeliveries.size, 0)
  } finally {
    launcher.stop()
  }
})

test('Pending interaction suppresses watchdog stall warnings and auto-stop until answered', async () => {
  let clock = 100000
  const fake = createTimeoutTimers()
  const agy = createScriptedRunner()
  const watchdogNotices = []
  const launcher = new Launcher({
    monitor: {
      sessionCwd: () => 'C:\\work',
      snapshot: () => baseSnapshot('sess-wd', [], clock),
    },
    config: {
      stallWarnAfterMs: 30000,
      watchdogIntervalMs: 5000,
      warningAutoStopAfterMs: 60000,
      launchTimeoutMs: 600000,
    },
    now: () => clock,
    timers: fake.timers,
    notify: (run, warnings, text) => watchdogNotices.push({ run, warnings, text }),
    notifyInteraction: () => {},
    runners: { antigravity: agy.runner },
  })
  try {
    const run = launcher.startBackground({
      sessionId: 'sess-wd', harness: 'antigravity', model: 'm', effort: 'high', permission: 'allow', prompt: 'wait human',
    }, { cwd: 'C:\\work' })

    // Trigger a stall warning BEFORE opening interaction
    clock += 60001
    launcher.checkWatchdog()
    assert.equal(run.warnings.length, 1)
    assert.equal(watchdogNotices.length, 1)
    assert.equal(launcher.noteReminderDelivered('sess-wd', watchdogNotices[0].text), true)
    assert.ok(run.warningAutoStopTimer)

    // Opening pending interaction clears prior warning & auto-stop timer
    const p1 = agy.calls[0].options.requestDecision(approvalDesc('Human decide'))
    assert.deepEqual(run.warnings, [])
    assert.equal(run.warningAutoStopTimer, null)

    // Long wait during pending interaction produces NO warnings and NO auto-stop
    clock += 300000
    launcher.checkWatchdog()
    assert.deepEqual(run.warnings, [])
    assert.equal(watchdogNotices.length, 1)
    assert.equal(run.status, 'running')
    assert.deepEqual(launcher.merge(baseSnapshot('sess-wd', [], clock), 'sess-wd').runs[0].warnings, [])

    // Answering updates lastActivityAt and resumes normal stall timing afterwards
    const [req] = launcher.listRequests(run.id, 'sess-wd')
    launcher.answerRequest(run.id, 'sess-wd', req.requestId, { choice: 'allow' })
    await p1
    launcher.checkWatchdog()
    assert.deepEqual(run.warnings, [], 'just answered, not stalled yet')

    clock += 60001
    launcher.checkWatchdog()
    assert.equal(run.warnings.length, 1)
    assert.equal(run.warnings[0].code, 'stalled')
    assert.equal(watchdogNotices.length, 2)

    agy.calls[0].resolve({ finalText: 'done' })
    await run.promise
  } finally {
    launcher.stop()
  }
})

test('createInteractionNotifier steers with a distinct source and attachUserResponseListeners ignores it', () => {
  const calls = { 'sess-a': [] }
  const followups = []
  const agents = {
    'sess-a': {
      steer(msg) { calls['sess-a'].push(msg) },
      followup(msg) { followups.push(msg) },
    },
  }
  const listeners = new Map()
  const ctx = {
    get(name) {
      return name === 'agents' ? { get: (id) => agents[id] } : undefined
    },
    on(name, handler) {
      const list = listeners.get(name) || []
      list.push(handler)
      listeners.set(name, list)
      return () => {}
    },
  }

  assert.equal(INTERACTION_MESSAGE_SOURCE, 'antigravity-monitor-interaction')
  const notify = createInteractionNotifier(ctx)
  const ack = notify('sess-a', '请审批')
  assert.equal(calls['sess-a'].length, 1)
  assert.equal(followups.length, 0, 'production notifier prefers steer over followup')
  assert.equal(calls['sess-a'][0].role, 'user')
  assert.deepEqual(calls['sess-a'][0].content, [{ type: 'text', text: '请审批' }])
  assert.deepEqual(calls['sess-a'][0].source, { kind: INTERACTION_MESSAGE_SOURCE })
  assert.deepEqual(ack, { ok: true, messageId: calls['sess-a'][0].id, kind: INTERACTION_MESSAGE_SOURCE, accepted: true, yieldable: true })

  assert.throws(() => notify('sess-missing', 'x'), /no live agent/)
  assert.throws(() => notify('', 'x'), /missing session id/)

  const userCalls = []
  const reminderCalls = []
  const detach = attachUserResponseListeners(ctx, {
    noteUserResponse: (sid) => { userCalls.push(sid); return true },
    noteReminderDelivered: (sid, text) => { reminderCalls.push({ sid, text }); return true },
  })
  const emit = (name, ...args) => {
    for (const h of listeners.get(name) || []) h(...args)
  }
  emit('agent/inbox/inserted', {
    agent: { id: 'sess-a' },
    message: { id: 'm1', role: 'user', content: [], source: { kind: INTERACTION_MESSAGE_SOURCE } },
  })
  emit('session/event', { id: 'sess-a' }, {
    type: 'user/message',
    data: { id: 'm2', role: 'user', content: [{ type: 'text', text: 'runId：r1' }], source: { kind: INTERACTION_MESSAGE_SOURCE } },
  })
  assert.deepEqual(userCalls, [])
  assert.deepEqual(reminderCalls, [])
  detach()
})

test('apply wires createInteractionNotifier so missing live agent triggers Launcher retry until agent arrives', async () => {
  const fake = createTimeoutTimers()
  const delivered = []
  const agentsMap = new Map()
  const disposers = []
  const services = {
    webServer: { register() { return () => {} } },
    agents: { get: (id) => agentsMap.get(id) },
  }
  const captured = {}
  const isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agm-interaction-delivery-host-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = isolatedHome
  const origMonitorStart = Monitor.prototype.start
  const origWatchdogStart = Launcher.prototype.startWatchdog
  Monitor.prototype.start = function captureMonitor() { captured.monitor = this }
  Launcher.prototype.startWatchdog = function captureLauncher() { captured.launcher = this }
  try {
    apply({
      webServer: services.webServer,
      on() { return () => {} },
      logger: { warn() {} },
      effect(cb) {
        const d = cb()
        if (typeof d === 'function') disposers.push(d)
        return d
      },
      inject() {},
      get(name) { return services[name] },
    }, { launchTimeoutMs: 60000 })
  } finally {
    Monitor.prototype.start = origMonitorStart
    Launcher.prototype.startWatchdog = origWatchdogStart
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
  }
  const launcher = captured.launcher
  const agy = createScriptedRunner()
  launcher.timers = fake.timers
  launcher.runActions.antigravity = agy.runner
  try {
    const run = launcher.startBackground({
      sessionId: 'sess-live-later', harness: 'antigravity', model: 'm', effort: 'high', permission: 'allow', prompt: 'wait agent',
    }, { cwd: 'C:\\work' })
    const p = agy.calls[0].options.requestDecision(approvalDesc('Wired Req'))
    assert.equal(delivered.length, 0)
    assert.equal(fake.pendingTimeouts().length, 1)
    assert.ok(launcher.diagnostics.some((d) => d.includes('no live agent')))

    agentsMap.set('sess-live-later', {
      steer(msg) {
        delivered.push(msg)
        return Promise.resolve()
      },
      followup() {
        throw new Error('followup must not be used when steer exists')
      },
    })
    fake.fireNext()
    await flush()
    assert.equal(delivered.length, 1)
    assert.deepEqual(delivered[0].source, { kind: INTERACTION_MESSAGE_SOURCE })
    assert.match(delivered[0].content[0].text, /Wired Req/)
    assert.equal(fake.pendingTimeouts().length, 0)
    assert.equal(launcher.outbox.size, 1)
    assert.equal([...launcher.outbox.values()][0].type, 'interaction')

    const [req] = launcher.listRequests(run.id, 'sess-live-later')
    launcher.answerRequest(run.id, 'sess-live-later', req.requestId, { choice: 'allow' })
    await p
    agy.calls[0].resolve({ finalText: 'done' })
    await run.promise
  } finally {
    while (disposers.length) {
      try { disposers.pop()() } catch { /* ignore */ }
    }
    fs.rmSync(isolatedHome, { recursive: true, force: true })
  }
})

test('cancel, advanceInteractionGeneration, and prune clear pending delivery retry timers cleanly', async () => {
  let clock = 100000
  const fake = createTimeoutTimers()
  const agy = createScriptedRunner()
  const launcher = new Launcher({
    monitor: { sessionCwd: () => 'C:\\work' },
    config: { launchTimeoutMs: 60000, lookbackHours: 1 },
    now: () => clock,
    timers: fake.timers,
    notifyInteraction: () => { throw new Error('offline') },
    runners: { antigravity: agy.runner },
  })
  try {
    // 1. cancel clears pending retry timer
    const run1 = launcher.startBackground({
      sessionId: 'sess-c', harness: 'antigravity', model: 'm', effort: 'high', permission: 'allow', prompt: 'cancel me',
    }, { cwd: 'C:\\work' })
    const p1 = agy.calls[0].options.requestDecision(approvalDesc('Cancel Clear'))
    assert.equal(fake.pendingTimeouts().length, 1)
    launcher.cancel(run1.id, 'sess-c')
    await p1
    assert.equal(fake.pendingTimeouts().length, 0)
    assert.equal(launcher.interactionDeliveries.size, 0)
    agy.calls[0].resolve({ finalText: 'late' })
    await run1.promise

    // 2. advanceInteractionGeneration clears expired round retry timer
    const run2 = launcher.startBackground({
      sessionId: 'sess-g', harness: 'antigravity', model: 'm', effort: 'high', permission: 'allow', prompt: 'round gen',
    }, { cwd: 'C:\\work' })
    const p2 = agy.calls[1].options.requestDecision(approvalDesc('Gen Clear'))
    assert.equal(fake.pendingTimeouts().length, 1)
    launcher.advanceInteractionGeneration(run2.id, run2.interactionGeneration + 1)
    await p2
    assert.equal(fake.pendingTimeouts().length, 0)
    assert.equal(launcher.interactionDeliveries.size, 0)
    agy.calls[1].resolve({ finalText: 'done' })
    await run2.promise

    // 3. prune drops run and clears any remaining delivery entry
    clock += 3600001
    launcher.prune()
    assert.equal(launcher.runs.size, 0)
    assert.equal(launcher.interactionDeliveries.size, 0)
  } finally {
    launcher.stop()
  }
})
