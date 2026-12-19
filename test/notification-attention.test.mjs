import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  COMPLETION_BATCH_MS,
  Launcher,
} from '../lib/launcher.js'
import { LedgerStore } from '../lib/ledger.js'
import { LaunchFailure } from '../lib/failure.js'
import { NOTIFICATION_SOURCE_KINDS, OUTBOX_RETRY_BASE_MS } from '../lib/outbox.js'
import {
  createCompletionNotifier,
  createInteractionNotifier,
  createWatchdogNotifier,
} from '../index.js'
import {
  createExternalToolDefinitions,
  LIST_RUNS_TOOL_NAME,
  RUN_TOOL_NAME,
  START_TOOL_NAME,
  STOP_TOOL_NAME,
  WAIT_TOOL_NAME,
} from '../lib/ai-tools.js'

const flush = async (turns = 4) => {
  for (let i = 0; i < turns; i += 1) await new Promise((resolve) => setImmediate(resolve))
}

async function waitUntil(predicate, maxTurns = 500) {
  for (let i = 0; i < maxTurns; i += 1) {
    if (predicate()) return
    await new Promise((resolve) => setImmediate(resolve))
  }
  throw new Error('condition was not reached')
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function createFakeTimers() {
  let nextId = 1
  const handles = new Map()
  const timers = {
    setInterval(handler, ms) {
      const handle = { id: nextId++, kind: 'interval', handler, ms, cleared: false, unref() {} }
      handles.set(handle.id, handle)
      return handle
    },
    clearInterval(handle) {
      if (!handle) return
      handle.cleared = true
      handles.delete(handle.id)
    },
    setTimeout(handler, ms) {
      const handle = { id: nextId++, kind: 'timeout', handler, ms, cleared: false, unref() {} }
      handles.set(handle.id, handle)
      return handle
    },
    clearTimeout(handle) {
      if (!handle) return
      handle.cleared = true
      handles.delete(handle.id)
    },
  }
  return {
    timers,
    pendingTimeouts(ms = null) {
      return [...handles.values()].filter((handle) => handle.kind === 'timeout' && (ms === null || handle.ms === ms))
    },
    fireWhere(predicate) {
      let count = 0
      for (const handle of [...handles.values()]) {
        if (handle.kind !== 'timeout' || handle.cleared || !handles.has(handle.id) || !predicate(handle)) continue
        handles.delete(handle.id)
        handle.cleared = true
        handle.handler()
        count += 1
      }
      return count
    },
  }
}

function baseSnapshot(now) {
  return {
    version: 1,
    generatedAt: now,
    poll: { intervalMs: 1000, pollCount: 0, lastPollAt: now, lastScanAt: now },
    session: { id: 'sess', logFound: false, promptCount: 0, matchedCount: 0 },
    limits: { lookbackHours: 24, maxRuns: 30, staleAfterMs: 300000 },
    runs: [],
    diagnostics: [],
    totalRecent: 0,
  }
}

const liveOptions = {
  generatedAt: 1,
  defaultPermission: 'readonly',
  harnesses: {
    antigravity: {
      source: 'live',
      defaultModel: 'gemini-4-neon',
      defaultEffort: 'high',
      models: [{ id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: [{ id: 'high' }], defaultEffort: 'high' }],
    },
    codex: {
      source: 'live',
      defaultModel: 'gpt-x',
      defaultEffort: 'high',
      models: [{ id: 'gpt-x', name: 'gpt-x', efforts: [{ id: 'high' }], defaultEffort: 'high' }],
    },
  },
}

function approvalDesc(title = 'Approve command') {
  return {
    harness: 'codex',
    kind: 'permission',
    type: 'approval',
    title,
    summary: 'Run npm test for APPROVAL_SECRET_SUMMARY',
    details: { command: 'npm test', secret: 'RAW_APPROVAL_SECRET' },
    options: [
      { id: 'allow', label: 'Allow once', kind: 'allow_once' },
      { id: 'deny', label: 'Deny', kind: 'reject_once' },
    ],
  }
}

function createFakeWorkspaces() {
  const leases = {
    acquired: [],
    released: [],
    acquire(args) {
      const lease = { ...args, released: false }
      this.acquired.push(lease)
      return lease
    },
    release(lease) {
      if (!lease || lease.released) return
      lease.released = true
      this.released.push(lease)
    },
  }
  return {
    leases,
    bindRun() {},
    dispose() {},
    verifyContinuationWorktree() {},
    continuationRepository() {},
  }
}

function createHarness({
  store = true,
  workspaces = null,
  agents = null,
  seed = null,
  sessionInboxReader = null,
  sessionEventsReader = null,
} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agm-attention-'))
  const file = path.join(dir, 'subagent-monitor', 'ledger.json')
  if (seed) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(seed, null, 2) + '\n', 'utf8')
  }
  const clock = { value: 100000 }
  const fake = createFakeTimers()
  const calls = []
  const byPrompt = new Map()
  const runner = (options) => {
    const entry = deferred()
    const call = { options, ...entry }
    calls.push(call)
    byPrompt.set(options.prompt, call)
    options.signal?.addEventListener('abort', () => {
      entry.reject(new LaunchFailure(options.signal.reason === 'timeout' ? 'timeout' : 'cancelled', 'aborted'))
    }, { once: true })
    return entry.promise
  }
  runner.resolve = (prompt, result) => {
    const call = byPrompt.get(prompt)
    if (!call) throw new Error('no runner call for ' + prompt)
    call.resolve(result)
  }
  runner.reject = (prompt, error) => {
    const call = byPrompt.get(prompt)
    if (!call) throw new Error('no runner call for ' + prompt)
    call.reject(error)
  }
  const notices = { completion: [], watchdog: [], interaction: [] }
  const modes = { completion: 'ack', watchdog: 'ack', interaction: 'ack' }
  const pendingAcks = { completion: [], watchdog: [], interaction: [] }
  const ackFor = (type, options = {}, yieldable = true) => ({
    ok: true,
    messageId: options.messageId || ('fake-' + type + '-' + pendingAcks[type].length),
    kind: NOTIFICATION_SOURCE_KINDS[type],
    accepted: true,
    ...(yieldable ? { yieldable: true } : {}),
  })
  const tagYieldable = (thenable) => {
    Object.defineProperty(thenable, 'yieldable', { value: true, configurable: true })
    return thenable
  }
  const deliver = (type, sessionId, options) => {
    const pending = deferred()
    pendingAcks[type].push(pending)
    const mode = modes[type]
    if (mode === 'ack') return ackFor(type, options, true)
    if (mode === 'ack-unflagged') return ackFor(type, options, false)
    if (mode === 'resolve-ack') return Promise.resolve(ackFor(type, options, true))
    if (mode === 'resolve-ack-unflagged') return Promise.resolve(ackFor(type, options, false))
    if (mode === 'throw') throw new Error('no live agent for session ' + sessionId)
    if (mode === 'reject') return Promise.reject(new Error('local transport unavailable'))
    if (mode === 'undefined') return undefined
    if (mode === 'resolve-undefined') return Promise.resolve(undefined)
    if (mode === 'deferred') return tagYieldable(pending.promise)
    if (mode === 'untagged-deferred') return pending.promise
    throw new Error('unknown notifier mode ' + mode)
  }
  const config = { launchTimeoutMs: 1800000, defaultPermission: 'readonly' }
  const agentCtx = agents
    ? { get: (name) => (name === 'agents' ? { get: (id) => agents[id] } : undefined) }
    : null
  const watchdogNotifier = agentCtx ? createWatchdogNotifier(agentCtx) : null
  const completionNotifier = agentCtx ? createCompletionNotifier(agentCtx) : null
  const interactionNotifier = agentCtx ? createInteractionNotifier(agentCtx) : null
  const launcher = new Launcher({
    monitor: { sessionCwd: () => dir, snapshot: () => baseSnapshot(clock.value) },
    config,
    now: () => clock.value,
    timers: fake.timers,
    ...(store ? { store: new LedgerStore(file, { now: () => clock.value }) } : {}),
    ...(workspaces ? { workspaces } : {}),
    ...(sessionInboxReader ? { sessionInboxReader } : {}),
    ...(sessionEventsReader ? { sessionEventsReader } : {}),
    probe: {
      antigravity: async () => liveOptions.harnesses.antigravity,
      codex: async () => liveOptions.harnesses.codex,
    },
    runners: { codex: runner, antigravity: runner },
    notify: (run, warnings, text, options = {}) => {
      notices.watchdog.push({ sessionId: run.sessionId, runId: run.id, text, options })
      return watchdogNotifier ? watchdogNotifier(run, warnings, text, options) : deliver('watchdog', run.sessionId, options)
    },
    notifyCompletion: (sessionId, text, options = {}) => {
      notices.completion.push({ sessionId, text, options })
      return completionNotifier ? completionNotifier(sessionId, text, options) : deliver('completion', sessionId, options)
    },
    notifyInteraction: (sessionId, text, options = {}) => {
      notices.interaction.push({ sessionId, text, options })
      return interactionNotifier ? interactionNotifier(sessionId, text, options) : deliver('interaction', sessionId, options)
    },
  })
  const definitions = createExternalToolDefinitions({
    launcher,
    defaultsStore: { read: () => ({ version: 1, harnesses: {} }) },
    monitor: launcher.monitor,
    config,
    getDirectory: () => dir,
  })
  const tool = (name) => {
    const definition = definitions.find((item) => item.name === name)
    if (!definition) throw new Error('missing tool ' + name)
    return definition
  }
  return {
    dir,
    file,
    clock,
    fake,
    runner,
    calls,
    byPrompt,
    notices,
    modes,
    pendingAcks,
    launcher,
    tools: {
      run: tool(RUN_TOOL_NAME),
      start: tool(START_TOOL_NAME),
      wait: tool(WAIT_TOOL_NAME),
      stop: tool(STOP_TOOL_NAME),
      listRuns: tool(LIST_RUNS_TOOL_NAME),
    },
    exec(sessionId, signal = new AbortController().signal) {
      return { agent: { session: { id: sessionId } }, signal }
    },
    input(sessionId, prompt, extra = {}) {
      return {
        sessionId,
        harness: 'codex',
        model: 'gpt-x',
        effort: 'high',
        permission: 'readonly',
        prompt,
        ...extra,
      }
    },
    start(sessionId, prompt, extra = {}) {
      return launcher.startBackground(this.input(sessionId, prompt, extra), { cwd: dir })
    },
    runFor(prompt) {
      return [...launcher.runs.values()].find((run) => run.prompt === prompt)
    },
    fireCompletionWindow() {
      return fake.fireWhere((handle) => handle.ms === COMPLETION_BATCH_MS)
    },
    entriesOfType(type) {
      return [...launcher.outbox.values()].filter((entry) => entry.type === type)
    },
    cleanup() {
      try { launcher.stop() } catch { /* already stopped */ }
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    },
  }
}

function fakeHostAgent({ steer = true, followup = true } = {}) {
  return {
    steered: [],
    followed: [],
    ...(steer ? { steer(message) { this.steered.push(message); return undefined } } : {}),
    ...(followup ? { followup(message) { this.followed.push(message); return undefined } } : {}),
  }
}

function historyCompletionEntry(key, batchId, messageId, runId = 'run-history-old', sessionId = 'sess-history') {
  return {
    key,
    type: 'completion',
    status: 'sent',
    sessionId,
    runId,
    runIds: [runId],
    requestId: '',
    generation: 1,
    attempts: 1,
    createdAt: 90000,
    updatedAt: 95000,
    nextAttemptAt: 0,
    lastError: '',
    messageId,
    deliveredAt: null,
    codes: [],
    batchId,
  }
}

function historyRunRecord(id = 'run-history-old', sessionId = 'sess-history') {
  return {
    id,
    sessionId,
    harness: 'codex',
    model: 'gpt-x',
    modelFamily: 'gpt-x',
    effort: 'high',
    permission: 'readonly',
    cwd: 'C:\\history-work',
    externalId: 'thread-' + id,
    startedAt: 90000,
    updatedAt: 95000,
    turnCount: 1,
    status: 'done',
    errorCode: '',
    error: '',
    errorDetail: '',
    summary: 'old persisted summary',
    title: 'old persisted run',
    continuation: { rootRunId: id, round: 1, source: 'start', startedAt: 90000 },
  }
}

test('waitRuns yields on an interaction reminder, leaves the run and lease alive, and a later wait settles it', async () => {
  const workspaces = createFakeWorkspaces()
  const h = createHarness({ workspaces })
  try {
    const run = h.start('sess-a', 'approval work', { permission: 'allow' })
    const [lease] = workspaces.leases.acquired
    assert.ok(lease)
    assert.equal(run.workspace.leased, true)

    const waiting = h.launcher.waitRuns([run.id], 'sess-a', { timeoutMs: 60000 })
    assert.equal(h.launcher.attentionWaiters.size, 1)
    const decision = h.byPrompt.get('approval work').options.requestDecision(approvalDesc('Secret approval title'))
    const [request] = h.launcher.listRequests(run.id, 'sess-a')
    assert.equal(request.status, 'pending')

    const yielded = await waiting
    assert.equal(yielded.allDone, false)
    assert.equal(yielded.timedOut, false)
    assert.deepEqual(yielded.attention, { type: 'interaction', runId: run.id, requestId: request.requestId })
    assert.equal(yielded.runs.length, 1)
    assert.equal(yielded.runs[0].runId, run.id)
    assert.equal(yielded.runs[0].status, 'running')
    assert.equal('finalText' in yielded.runs[0], false)
    assert.equal(JSON.stringify(yielded).includes('SECRET'), false, 'attention never leaks notice text or request details')
    assert.equal(run.status, 'running')
    assert.equal(h.launcher.activeCount(), 1)
    assert.equal(h.launcher.attentionWaiters.size, 0)
    assert.equal(lease.released, false, 'attention does not release the held write lease')
    assert.equal(h.launcher.getRun(run.id, 'sess-a').workspace.leased, true)
    assert.equal(h.launcher.getRequest(run.id, 'sess-a', request.requestId).status, 'pending', 'the reminder is not user approval')
    assert.equal(run.warningAutoStopTimer, null)

    assert.equal(h.notices.interaction.length, 1)
    const entry = h.launcher.outbox.get('interaction:' + request.requestId)
    assert.equal(entry.status, 'sent', 'a steer handoff is only accepted/local enqueue until user/message confirms it')
    assert.equal(entry.attempts, 1)
    assert.equal(entry.messageId, h.notices.interaction[0].options.messageId)
    assert.equal(h.notices.interaction[0].text.includes('RAW_APPROVAL_SECRET'), false)
    const sentinel = Symbol('pending')
    assert.equal(await Promise.race([decision.then(() => sentinel), Promise.resolve('pending')]), 'pending')
    await flush()
    assert.equal(h.launcher.getRequest(run.id, 'sess-a', request.requestId).status, 'pending')

    const second = h.launcher.waitRuns([run.id], 'sess-a', { timeoutMs: 60000 })
    assert.equal(h.launcher.attentionWaiters.size, 1)
    const answered = h.launcher.answerRequest(run.id, 'sess-a', request.requestId, { choice: 'allow' })
    assert.equal(answered.status, 'answered')
    assert.deepEqual(await decision, { status: 'answered', decision: { choice: 'allow' } })
    h.runner.resolve('approval work', { status: 'completed', finalText: 'finished after user approval' })

    const settled = await second
    assert.equal(settled.allDone, true)
    assert.equal(settled.timedOut, false)
    assert.equal('attention' in settled, false)
    assert.equal(settled.runs[0].status, 'done')
    assert.equal(settled.runs[0].finalText, 'finished after user approval')
    assert.equal(h.launcher.attentionWaiters.size, 0)
    assert.equal(lease.released, true, 'the lease releases only when the run actually settles')
    assert.equal(run.workspace.leased, false)
    assert.equal(h.notices.completion.length, 0, 'the later wait consumed the promoted background result')
    assert.equal(h.fireCompletionWindow(), 0)
    assert.equal(h.notices.completion.length, 0)
  } finally {
    h.cleanup()
  }
})

test('waitRuns yields on a watchdog reminder only after an accepted handoff, not for offline failures or retries', async () => {
  const h = createHarness()
  try {
    const run = h.start('sess-wd', 'watchdog target')
    run.warnings = [{ code: 'stalled', inactiveMs: 120000 }]
    run.warningEpisodeSince = h.clock.value
    h.modes.watchdog = 'throw'
    let resolved = false
    const waiting = h.launcher.waitRuns([run.id], 'sess-wd', { timeoutMs: 60000 })
    waiting.then(() => { resolved = true })
    h.launcher.notifyNewWarnings(run)
    let entry = h.entriesOfType('watchdog')[0]
    assert.equal(entry.status, 'pending')
    assert.equal(entry.attempts, 1)
    assert.equal(entry.lastError, 'agent_offline')
    assert.equal(h.launcher.attentionWaiters.size, 1)
    await flush()
    assert.equal(resolved, false, 'a throwing/offline notifier must not yield the wait')
    assert.equal(run.warningAutoStopTimer, null)

    h.modes.watchdog = 'reject'
    h.clock.value += OUTBOX_RETRY_BASE_MS
    assert.equal(h.fake.fireWhere((handle) => handle.ms === OUTBOX_RETRY_BASE_MS), 1)
    await flush()
    entry = h.launcher.outbox.get(entry.key)
    assert.equal(entry.status, 'pending')
    assert.equal(entry.attempts, 2)
    assert.equal(entry.lastError, 'notifier_failed')
    assert.equal(resolved, false, 'an async rejection must not yield the wait')
    assert.equal(h.launcher.attentionWaiters.size, 1)

    h.modes.watchdog = 'ack'
    h.clock.value += OUTBOX_RETRY_BASE_MS * 2
    assert.equal(h.fake.fireWhere((handle) => handle.ms === OUTBOX_RETRY_BASE_MS * 2), 1)
    const yielded = await waiting
    assert.equal(yielded.allDone, false)
    assert.equal(yielded.timedOut, false)
    assert.deepEqual(yielded.attention, { type: 'watchdog', runId: run.id })
    assert.equal(yielded.runs[0].status, 'running')
    assert.equal(run.status, 'running')
    assert.equal(h.launcher.activeCount(), 1)
    assert.equal(h.notices.watchdog.length, 3)
    assert.equal(entry.status, 'sent')
    assert.equal(entry.attempts, 3)
    assert.equal(entry.lastError, '')
    assert.equal(h.launcher.attentionWaiters.size, 0)
    assert.equal(run.warningAutoStopTimer, null, 'a successful steer/ack is not session delivery and does not arm auto-stop')

    await h.launcher.reconcileOutbox({ force: true })
    await flush()
    assert.equal(h.notices.watchdog.length, 3, 'settled entries are not sent or yielded again by reconciliation')

    let secondResolved = false
    const second = h.launcher.waitRuns([run.id], 'sess-wd', { timeoutMs: 25 })
    second.then(() => { secondResolved = true })
    await flush()
    assert.equal(secondResolved, false, 'an older accepted notice does not wake a waiter that started later')
    assert.equal(h.launcher.attentionWaiters.size, 1)
    const timedOut = await second
    assert.equal(timedOut.timedOut, true)
    assert.equal(timedOut.allDone, false)
    assert.equal('attention' in timedOut, false)
    assert.equal(timedOut.runs[0].status, 'running')
    assert.equal(h.launcher.attentionWaiters.size, 0)

    assert.equal(h.launcher.noteNotificationConfirmed('sess-wd', entry.messageId, NOTIFICATION_SOURCE_KINDS.watchdog), true)
    assert.equal(entry.status, 'delivered')
    assert.equal(run.warningAutoStopTimer, null)
    h.runner.resolve('watchdog target', { status: 'completed', finalText: 'done safely' })
    const final = await h.launcher.waitRuns([run.id], 'sess-wd', { timeoutMs: 1000 })
    assert.equal(final.allDone, true)
    assert.equal(final.timedOut, false)
    assert.equal('attention' in final, false)
    assert.equal(run.warningAutoStopTimer, null)
    assert.equal(h.notices.completion.length, 0)
    assert.equal(h.fireCompletionWindow(), 0)
  } finally {
    h.cleanup()
  }
})

test('waitRuns yields on a merged background completion notice while another run stays running', async () => {
  const h = createHarness()
  try {
    const first = h.start('sess-c', 'complete A')
    const second = h.start('sess-c', 'complete C')
    const observer = h.start('sess-c', 'still B')
    h.runner.resolve('complete A', { status: 'completed', finalText: 'answer A' })
    h.runner.resolve('complete C', { status: 'completed', finalText: 'answer C' })
    await Promise.all([first.promise, second.promise])
    assert.equal(h.notices.completion.length, 0)

    const waiting = h.launcher.waitRuns([observer.id], 'sess-c', { timeoutMs: 60000 })
    assert.equal(h.launcher.attentionWaiters.size, 1)
    assert.equal(h.fireCompletionWindow(), 1)
    const yielded = await waiting
    assert.equal(yielded.allDone, false)
    assert.equal(yielded.timedOut, false)
    assert.deepEqual(yielded.attention, { type: 'completion', runId: first.id, runIds: [first.id, second.id] })
    assert.deepEqual(yielded.runs.map((run) => run.runId), [observer.id])
    assert.equal(yielded.runs[0].status, 'running')
    assert.equal(observer.status, 'running')
    assert.equal(h.launcher.activeCount(), 1)
    assert.equal(h.launcher.attentionWaiters.size, 0)
    assert.equal(h.notices.completion.length, 1)
    assert.match(h.notices.completion[0].text, /2 个后台运行/)
    const entry = h.entriesOfType('completion')[0]
    assert.equal(entry.status, 'sent')
    assert.equal(entry.attempts, 1)
    assert.equal(entry.messageId, h.notices.completion[0].options.messageId)
    assert.deepEqual(entry.runIds, [first.id, second.id], 'yielding does not consume or suppress the completed runs')

    let secondResolved = false
    const waitingAgain = h.launcher.waitRuns([observer.id], 'sess-c', { timeoutMs: 1000 })
    waitingAgain.then(() => { secondResolved = true })
    await flush()
    assert.equal(secondResolved, false)
    h.runner.resolve('still B', { status: 'completed', finalText: 'answer B' })
    const final = await waitingAgain
    assert.equal(final.allDone, true)
    assert.equal(final.timedOut, false)
    assert.equal('attention' in final, false)
    assert.equal(final.runs[0].finalText, 'answer B')
    assert.equal(h.notices.completion.length, 1)
    assert.equal(h.fireCompletionWindow(), 0)
  } finally {
    h.cleanup()
  }
})

test('waitRuns does not yield for a completion notice already consumed or suppressed', async () => {
  const h = createHarness()
  try {
    const consumed = h.start('sess-s', 'consumed A')
    h.runner.resolve('consumed A', { status: 'completed', finalText: 'consumed answer' })
    await consumed.promise
    assert.equal(h.entriesOfType('completion').length, 1)
    const direct = await h.launcher.waitRuns([consumed.id], 'sess-s', { timeoutMs: 1000 })
    assert.equal(direct.allDone, true)
    assert.equal('attention' in direct, false)
    assert.equal(h.fireCompletionWindow(), 0)
    assert.equal(h.notices.completion.length, 0)

    const observer = h.start('sess-s', 'observer B')
    let resolved = false
    const waiting = h.launcher.waitRuns([observer.id], 'sess-s', { timeoutMs: 1000 })
    waiting.then(() => { resolved = true })
    await flush()
    await h.launcher.reconcileOutbox({ force: true })
    await flush()
    assert.equal(resolved, false)
    assert.equal(h.launcher.attentionWaiters.size, 1)
    assert.equal(h.notices.completion.length, 0)
    h.runner.resolve('observer B', { status: 'completed', finalText: 'observer answer' })
    const final = await waiting
    assert.equal(final.allDone, true)
    assert.equal('attention' in final, false)
    assert.equal(final.runs[0].finalText, 'observer answer')
  } finally {
    h.cleanup()
  }
})

test('a notice wakes every waiter for its own session only, and stale/superseded acks never yield', async () => {
  const h = createHarness()
  try {
    const a = h.start('sess-a', 'multi A')
    const b = h.start('sess-b', 'multi B')
    const flags = { a1: false, a2: false, b: false }
    const a1 = h.launcher.waitRuns([a.id], 'sess-a', { timeoutMs: 60000 }).then((result) => { flags.a1 = true; return result })
    const a2 = h.launcher.waitRuns([a.id], 'sess-a', { timeoutMs: 60000 }).then((result) => { flags.a2 = true; return result })
    const bw = h.launcher.waitRuns([b.id], 'sess-b', { timeoutMs: 60000 }).then((result) => { flags.b = true; return result })
    assert.equal(h.launcher.attentionWaiters.size, 3)

    h.modes.interaction = 'deferred'
    const decisionB = h.byPrompt.get('multi B').options.requestDecision(approvalDesc('B approval'))
    const [requestB] = h.launcher.listRequests(b.id, 'sess-b')
    await flush()
    assert.equal(h.notices.interaction.length, 1)
    assert.equal(flags.b, false, 'a pending async notifier result is not yet a handoff')
    assert.equal(h.launcher.attentionWaiters.size, 3)

    // The request is answered while the notifier promise is still pending: the stale ack must not yield anyone.
    h.launcher.answerRequest(b.id, 'sess-b', requestB.requestId, { choice: 'deny' })
    h.pendingAcks.interaction.at(-1).resolve({
      ok: true,
      messageId: h.notices.interaction[0].options.messageId,
      kind: NOTIFICATION_SOURCE_KINDS.interaction,
      accepted: true,
      yieldable: true,
    })
    assert.deepEqual(await decisionB, { status: 'answered', decision: { choice: 'deny' } })
    await flush()
    assert.equal(flags.b, false)
    assert.equal(flags.a1, false)
    assert.equal(flags.a2, false)
    assert.equal(h.launcher.attentionWaiters.size, 3)

    // A new request for session B is accepted asynchronously and wakes only B's waiter.
    h.modes.interaction = 'resolve-ack'
    const decisionB2 = h.byPrompt.get('multi B').options.requestDecision(approvalDesc('B second approval'))
    const requestB2 = h.launcher.listRequests(b.id, 'sess-b').find((item) => item.status === 'pending')
    assert.ok(requestB2)
    const bResult = await bw
    assert.equal(flags.b, true)
    assert.equal(flags.a1, false)
    assert.equal(flags.a2, false)
    assert.deepEqual(bResult.attention, { type: 'interaction', runId: b.id, requestId: requestB2.requestId })
    assert.equal(bResult.allDone, false)
    assert.equal(bResult.timedOut, false)
    assert.equal(bResult.runs[0].runId, b.id)
    assert.equal(bResult.runs[0].status, 'running')
    assert.equal(h.launcher.attentionWaiters.size, 2)
    assert.equal(a.status, 'running')
    assert.equal(b.status, 'running')

    h.modes.watchdog = 'ack'
    a.warnings = [{ code: 'possibleLoop', tool: 'shell', count: 3 }]
    h.launcher.notifyNewWarnings(a)
    const [ra1, ra2] = await Promise.all([a1, a2])
    for (const result of [ra1, ra2]) {
      assert.equal(result.allDone, false)
      assert.equal(result.timedOut, false)
      assert.deepEqual(result.attention, { type: 'watchdog', runId: a.id })
      assert.equal(result.runs[0].runId, a.id)
      assert.equal(result.runs[0].status, 'running')
    }
    assert.equal(h.launcher.attentionWaiters.size, 0)
    assert.equal(h.notices.watchdog.length, 1)
    assert.equal(a.status, 'running')
    assert.equal(b.status, 'running')
    assert.equal(h.launcher.activeCount(), 2)
    assert.equal(h.launcher.getRequest(b.id, 'sess-b', requestB2.requestId).status, 'pending')
  } finally {
    h.cleanup()
  }
})

test('waitRuns clears wait timers on attention yield, timeout, normal completion and launcher stop', async () => {
  const h = createHarness()
  try {
    const a = h.start('sess-t', 'timer target')
    const b = h.start('sess-t', 'dispose target')
    const originalSetTimeout = globalThis.setTimeout
    const originalClearTimeout = globalThis.clearTimeout
    const tracked = new Map()
    globalThis.setTimeout = (handler, ms, ...args) => {
      const handle = originalSetTimeout(handler, ms, ...args)
      tracked.set(handle, { ms, cleared: false })
      return handle
    }
    globalThis.clearTimeout = (handle) => {
      const record = tracked.get(handle)
      if (record) record.cleared = true
      return originalClearTimeout(handle)
    }
    try {
      const first = h.launcher.waitRuns([a.id], 'sess-t', { timeoutMs: 60000 })
      const firstTimer = [...tracked.keys()][0]
      assert.equal(tracked.size, 1)
      a.warnings = [{ code: 'stalled', inactiveMs: 70000 }]
      h.launcher.notifyNewWarnings(a)
      const yielded = await first
      assert.equal(yielded.attention.type, 'watchdog')
      assert.equal(tracked.get(firstTimer).cleared, true)
      assert.equal(h.launcher.attentionWaiters.size, 0)
      tracked.clear()

      const timed = await h.launcher.waitRuns([a.id], 'sess-t', { timeoutMs: 15 })
      assert.equal(timed.timedOut, true)
      assert.equal(timed.runs[0].status, 'running')
      assert.equal(tracked.size, 1)
      assert.equal([...tracked.values()][0].cleared, true)
      assert.equal(h.launcher.attentionWaiters.size, 0)
      tracked.clear()

      const completionWait = h.launcher.waitRuns([a.id], 'sess-t', { timeoutMs: 60000 })
      assert.equal(tracked.size, 1)
      h.runner.resolve('timer target', { status: 'completed', finalText: 'timer done' })
      const completed = await completionWait
      assert.equal(completed.allDone, true)
      assert.equal(completed.timedOut, false)
      assert.equal('attention' in completed, false)
      assert.equal(tracked.get([...tracked.keys()][0]).cleared, true)
      assert.equal(h.launcher.attentionWaiters.size, 0)
      tracked.clear()

      const disposeWait = h.launcher.waitRuns([b.id], 'sess-t', { timeoutMs: 60000 })
      assert.equal(tracked.size, 1)
      assert.equal(h.launcher.attentionWaiters.size, 1)
      h.launcher.stop()
      const disposed = await disposeWait
      assert.equal(disposed.allDone, true)
      assert.equal(disposed.timedOut, false)
      assert.equal('attention' in disposed, false)
      assert.equal(disposed.runs[0].status, 'failed')
      assert.equal(disposed.runs[0].errorCode, 'cancelled')
      assert.equal([...tracked.values()][0].cleared, true)
      assert.equal(h.launcher.attentionWaiters.size, 0)
    } finally {
      globalThis.setTimeout = originalSetTimeout
      globalThis.clearTimeout = originalClearTimeout
      for (const handle of tracked.keys()) originalClearTimeout(handle)
    }
  } finally {
    h.cleanup()
  }
})

test('a real confirmation that beats an async ack yields once and a late ack never yields again', async () => {
  const h = createHarness()
  try {
    const run = h.start('sess-race', 'confirmation race')
    h.modes.interaction = 'deferred'
    let wakeCount = 0
    const first = h.launcher.waitRuns([run.id], 'sess-race', { timeoutMs: 60000 }).then((result) => {
      wakeCount += 1
      return result
    })
    const decision = h.byPrompt.get('confirmation race').options.requestDecision(approvalDesc('Race approval'))
    const [request] = h.launcher.listRequests(run.id, 'sess-race')
    const messageId = h.notices.interaction[0].options.messageId
    assert.equal(h.launcher.attentionSeq, 0)
    assert.equal(h.launcher.noteNotificationConfirmed('sess-race', messageId, NOTIFICATION_SOURCE_KINDS.interaction), true)
    const yielded = await first
    assert.equal(wakeCount, 1)
    assert.equal(h.launcher.attentionSeq, 1)
    assert.deepEqual(yielded.attention, { type: 'interaction', runId: run.id, requestId: request.requestId })
    assert.equal(yielded.allDone, false)
    assert.equal(yielded.timedOut, false)
    const entry = h.launcher.outbox.get('interaction:' + request.requestId)
    assert.equal(entry.status, 'delivered')
    assert.equal(entry.messageId, messageId)

    h.pendingAcks.interaction.at(-1).resolve({
      ok: true,
      messageId,
      kind: NOTIFICATION_SOURCE_KINDS.interaction,
      accepted: true,
      yieldable: true,
    })
    await flush()
    assert.equal(h.launcher.attentionSeq, 1, 'the late ack for an already confirmed messageId is ignored')
    assert.equal(wakeCount, 1)
    assert.equal(h.launcher.noteNotificationConfirmed('sess-race', messageId, NOTIFICATION_SOURCE_KINDS.interaction), false)
    const second = await h.launcher.waitRuns([run.id], 'sess-race', { timeoutMs: 20 })
    assert.equal(second.timedOut, true)
    assert.equal('attention' in second, false)
    assert.equal(h.launcher.attentionSeq, 1)
    assert.equal(h.launcher.attentionWaiters.size, 0)
    h.launcher.answerRequest(run.id, 'sess-race', request.requestId, { choice: 'allow' })
    assert.deepEqual(await decision, { status: 'answered', decision: { choice: 'allow' } })
  } finally {
    h.cleanup()
  }
})

test('runAndWait yields on a live notice, keeps its lease, detaches its abort signal, promotes to background, and notifies on later completion', async () => {
  const workspaces = createFakeWorkspaces()
  const h = createHarness({ workspaces })
  try {
    const controller = new AbortController()
    const promise = h.launcher.runAndWait(h.input('sess-fg', 'foreground approval', { permission: 'allow' }), { cwd: h.dir, signal: controller.signal })
    const run = h.runFor('foreground approval')
    const [lease] = workspaces.leases.acquired
    assert.ok(lease)
    assert.equal(run.workspace.leased, true)
    const call = h.byPrompt.get('foreground approval')
    assert.equal(typeof run.unlinkSignal, 'function')
    const decision = call.options.requestDecision(approvalDesc('Foreground approval'))
    const [request] = h.launcher.listRequests(run.id, 'sess-fg')
    const yielded = await promise
    assert.equal(yielded.status, 'running')
    assert.equal(yielded.runId, run.id)
    assert.equal(yielded.harness, 'codex')
    assert.equal(yielded.continuedInBackground, true)
    assert.deepEqual(yielded.attention, { type: 'interaction', runId: run.id, requestId: request.requestId })
    assert.equal('finalText' in yielded, false)
    assert.equal(yielded.errorCode, undefined)
    assert.equal(run.status, 'running')
    assert.equal(run.background, true)
    assert.equal(run.unlinkSignal, null)
    assert.equal(h.launcher.activeCount(), 1)
    assert.equal(h.launcher.attentionWaiters.size, 0)
    assert.equal(h.notices.interaction.length, 1)
    assert.equal(run.warningAutoStopTimer, null)
    assert.equal(lease.released, false, 'promotion keeps the workspace write lease')
    assert.equal(run.workspace.leased, true)
    assert.equal(yielded.workspace.leased, true)

    controller.abort('tool call ended after yielding')
    await flush()
    assert.equal(run.status, 'running', 'aborting the original tool signal does not cancel the promoted run')
    assert.equal(run.controller.signal.aborted, false)
    assert.equal(run.errorCode, '')
    assert.equal(h.launcher.activeCount(), 1)
    assert.equal(lease.released, false)
    assert.equal(h.launcher.getRequest(run.id, 'sess-fg', request.requestId).status, 'pending')

    h.launcher.answerRequest(run.id, 'sess-fg', request.requestId, { choice: 'deny' })
    assert.deepEqual(await decision, { status: 'answered', decision: { choice: 'deny' } })
    h.runner.resolve('foreground approval', { status: 'completed', finalText: 'continued result' })
    const final = await run.promise
    assert.equal(final.status, 'done')
    assert.equal(final.finalText, 'continued result')
    assert.equal(lease.released, true, 'the promoted run releases its lease only when it actually settles')
    assert.equal(run.workspace.leased, false)
    assert.equal(final.workspace.leased, false)
    assert.equal(h.notices.completion.length, 0)
    assert.equal(h.fake.pendingTimeouts(COMPLETION_BATCH_MS).length, 1)
    assert.equal(h.fireCompletionWindow(), 1)
    assert.equal(h.notices.completion.length, 1)
    assert.equal(h.notices.completion[0].sessionId, 'sess-fg')
    assert.ok(h.notices.completion[0].text.includes(run.id))
    assert.ok(h.notices.completion[0].text.includes('continued result'))
    const entry = h.entriesOfType('completion')[0]
    assert.equal(entry.status, 'sent')
    assert.equal(entry.attempts, 1)
    assert.equal(entry.messageId, h.notices.completion[0].options.messageId)
    assert.equal(h.launcher.noteNotificationConfirmed('sess-fg', entry.messageId, NOTIFICATION_SOURCE_KINDS.completion), true)
    assert.equal(entry.status, 'delivered')
  } finally {
    h.cleanup()
  }
})

test('a yielded foreground run can be waited immediately without a duplicate completion notice', async () => {
  const h = createHarness()
  try {
    const controller = new AbortController()
    const promise = h.launcher.runAndWait(h.input('sess-fg2', 'foreground watchdog'), { cwd: h.dir, signal: controller.signal })
    const run = h.runFor('foreground watchdog')
    run.warnings = [{ code: 'stalled', inactiveMs: 90000 }]
    h.launcher.notifyNewWarnings(run)
    const yielded = await promise
    assert.equal(yielded.status, 'running')
    assert.equal(yielded.continuedInBackground, true)
    assert.deepEqual(yielded.attention, { type: 'watchdog', runId: run.id })
    assert.equal(run.background, true)
    assert.equal(run.unlinkSignal, null)
    assert.equal(run.status, 'running')
    assert.equal(h.notices.watchdog.length, 1)

    const waiting = h.launcher.waitRuns([run.id], 'sess-fg2', { timeoutMs: 60000 })
    assert.equal(h.launcher.attentionWaiters.size, 1)
    h.runner.resolve('foreground watchdog', { status: 'completed', finalText: 'watched final' })
    const final = await waiting
    assert.equal(final.allDone, true)
    assert.equal(final.timedOut, false)
    assert.equal('attention' in final, false)
    assert.equal(final.runs[0].status, 'done')
    assert.equal(final.runs[0].finalText, 'watched final')
    assert.equal(h.launcher.attentionWaiters.size, 0)
    assert.equal(h.notices.completion.length, 0, 'immediate wait consumption suppresses the pending completion notice')
    assert.equal(h.fake.pendingTimeouts(COMPLETION_BATCH_MS).length, 0)
    assert.equal(h.fireCompletionWindow(), 0)
    assert.equal(h.notices.completion.length, 0)
  } finally {
    h.cleanup()
  }
})

test('runAndWait neither yields for an offline notifier nor leaks its waiter; the original signal still cancels it', async () => {
  const h = createHarness()
  try {
    h.modes.interaction = 'throw'
    const controller = new AbortController()
    const promise = h.launcher.runAndWait(h.input('sess-off', 'offline foreground'), { cwd: h.dir, signal: controller.signal })
    const run = h.runFor('offline foreground')
    const decision = h.byPrompt.get('offline foreground').options.requestDecision(approvalDesc('Offline approval'))
    await flush()
    assert.equal(run.status, 'running')
    assert.equal(run.background, false)
    assert.equal(typeof run.unlinkSignal, 'function')
    assert.equal(h.notices.interaction.length, 1)
    const entry = h.entriesOfType('interaction')[0]
    assert.equal(entry.status, 'pending')
    assert.equal(entry.attempts, 1)
    assert.equal(entry.lastError, 'agent_offline')
    assert.equal(h.launcher.attentionWaiters.size, 1, 'the foreground wait is still active after the failed notice')

    controller.abort('caller cancelled')
    const failed = await promise
    assert.equal(failed.status, 'failed')
    assert.equal(failed.errorCode, 'cancelled')
    assert.equal(run.status, 'failed')
    assert.equal(run.unlinkSignal, null)
    assert.equal(h.launcher.attentionWaiters.size, 0)
    assert.equal(h.notices.completion.length, 0)
    assert.deepEqual(await decision, { status: 'cancelled', reason: 'cancelled' })
    assert.equal(h.launcher.outbox.get(entry.key).status, 'superseded')
  } finally {
    h.cleanup()
  }
})

test('a caller cancellation already in flight when the notice is accepted wins over promotion', async () => {
  const h = createHarness()
  try {
    const controller = new AbortController()
    const promise = h.launcher.runAndWait(h.input('sess-race-fg', 'cancelled foreground'), { cwd: h.dir, signal: controller.signal })
    const run = h.runFor('cancelled foreground')
    const decision = h.byPrompt.get('cancelled foreground').options.requestDecision(approvalDesc('Cancelled approval'))
    controller.abort('caller cancelled in the same tick')
    const result = await promise
    assert.equal(result.status, 'failed')
    assert.equal(result.errorCode, 'cancelled')
    assert.equal('attention' in result, false)
    assert.equal(run.status, 'failed')
    assert.equal(run.background, false)
    assert.equal(h.launcher.attentionWaiters.size, 0)
    assert.equal(h.notices.completion.length, 0)
    assert.deepEqual(await decision, { status: 'cancelled', reason: 'cancelled' })
  } finally {
    h.cleanup()
  }
})

test('runAndWait returns ordinary failures without attention and leaves no waiter behind', async () => {
  const h = createHarness()
  try {
    const failedPromise = h.launcher.runAndWait(h.input('sess-err', 'runner error'), { cwd: h.dir })
    const failedRun = h.runFor('runner error')
    h.runner.reject('runner error', new Error('local runner failed'))
    const failed = await failedPromise
    assert.equal(failed.runId ?? failed.id, failedRun.id)
    assert.equal(failed.status, 'failed')
    assert.equal(failed.errorCode, 'unknown')
    assert.equal('attention' in failed, false)
    assert.equal(h.launcher.attentionWaiters.size, 0)

    const okPromise = h.launcher.runAndWait(h.input('sess-err', 'runner ok'), { cwd: h.dir })
    const okRun = h.runFor('runner ok')
    h.runner.resolve('runner ok', { status: 'completed', finalText: 'plain result' })
    const ok = await okPromise
    assert.equal(ok.id, okRun.id)
    assert.equal(ok.status, 'done')
    assert.equal(ok.finalText, 'plain result')
    assert.equal('attention' in ok, false)
    assert.equal(h.launcher.attentionWaiters.size, 0)
    assert.equal(h.notices.completion.length, 0)
    assert.equal(h.fireCompletionWindow(), 0, 'a foreground run that never yielded is not promoted or notified')
  } finally {
    h.cleanup()
  }
})

test('run tool yields a normal running JSON result with bounded attention and keeps the promoted run controllable', async () => {
  const h = createHarness()
  try {
    const controller = new AbortController()
    const execution = h.tools.run.execute({ agent: 'codex', prompt: 'tool foreground' }, h.exec('sess-tool', controller.signal))
    await waitUntil(() => h.byPrompt.has('tool foreground'))
    const run = h.runFor('tool foreground')
    const decision = h.byPrompt.get('tool foreground').options.requestDecision(approvalDesc('Tool approval'))
    const [request] = h.launcher.listRequests(run.id, 'sess-tool')
    const raw = await execution
    const result = JSON.parse(raw)
    assert.equal(result.status, 'running')
    assert.equal(result.runId, run.id)
    assert.equal(result.harness, 'codex')
    assert.equal(result.continuedInBackground, true)
    assert.deepEqual(result.attention, { type: 'interaction', runId: run.id, requestId: request.requestId })
    assert.equal('finalText' in result, false)
    assert.equal('errorCode' in result, false)
    assert.equal(JSON.stringify(result).includes('RAW_APPROVAL_SECRET'), false)
    assert.match(result.note, /still running in the background/i)
    assert.match(result.note, /was not cancelled or failed/i)
    assert.match(result.note, /not the final completion/i)
    assert.match(result.note, /never answer on their behalf/i)
    assert.match(result.note, new RegExp('wait_external_agent\\(\\{ runIds: \\["' + run.id + '"\\] \\}\\)'))
    assert.equal(run.background, true)
    assert.equal(run.unlinkSignal, null)
    assert.equal(run.status, 'running')
    assert.equal(h.launcher.activeCount(), 1)

    controller.abort('tool call ended')
    await flush()
    assert.equal(run.status, 'running')
    const listed = JSON.parse(await h.tools.listRuns.execute({ runId: run.id }, h.exec('sess-tool')))
    assert.equal(listed.runs[0].status, 'running')

    h.launcher.answerRequest(run.id, 'sess-tool', request.requestId, { choice: 'allow' })
    assert.deepEqual(await decision, { status: 'answered', decision: { choice: 'allow' } })
    const waiting = h.tools.wait.execute({ runIds: [run.id], timeoutMs: 5000 }, h.exec('sess-tool'))
    await waitUntil(() => h.launcher.attentionWaiters.size === 1)
    h.runner.resolve('tool foreground', { status: 'completed', finalText: 'TASK COMPLETE' })
    const waited = JSON.parse(await waiting)
    assert.equal(waited.allDone, true)
    assert.equal(waited.timedOut, false)
    assert.equal('attention' in waited, false)
    assert.equal(waited.runs[0].status, 'done')
    assert.equal(waited.runs[0].finalText, 'TASK COMPLETE')
    assert.equal(h.notices.completion.length, 0)
    assert.equal(h.fireCompletionWindow(), 0)
    assert.equal(h.launcher.activeCount(), 0)
  } finally {
    h.cleanup()
  }
})

test('run tool treats a yielded watchdog notice as a normal running result and the promoted run can be stopped', async () => {
  const h = createHarness()
  try {
    const execution = h.tools.run.execute({ agent: 'codex', prompt: 'tool watchdog' }, h.exec('sess-tool-wd'))
    await waitUntil(() => h.byPrompt.has('tool watchdog'))
    const run = h.runFor('tool watchdog')
    run.warnings = [{ code: 'stalled', inactiveMs: 80000 }]
    h.launcher.notifyNewWarnings(run)
    const result = JSON.parse(await execution)
    assert.equal(result.status, 'running')
    assert.equal(result.runId, run.id)
    assert.equal(result.continuedInBackground, true)
    assert.deepEqual(result.attention, { type: 'watchdog', runId: run.id })
    assert.match(result.note, /still running in the background and was not cancelled or failed/i)
    assert.equal(run.status, 'running')
    assert.equal(h.notices.watchdog.length, 1)

    const stopped = JSON.parse(await h.tools.stop.execute({ runId: run.id }, h.exec('sess-tool-wd')))
    assert.equal(stopped.runId, run.id)
    assert.equal(stopped.status, 'failed')
    assert.equal(stopped.errorCode, 'cancelled')
    assert.equal(run.status, 'failed')
    assert.equal(h.launcher.activeCount(), 0)
    assert.equal(h.notices.completion.length, 0)
    assert.equal(h.fireCompletionWindow(), 0)
  } finally {
    h.cleanup()
  }
})

test('wait_external_agent returns attention with allDone false and timedOut false, then a later wait settles normally', async () => {
  const h = createHarness()
  try {
    const started = JSON.parse(await h.tools.start.execute({ agent: 'codex', prompt: 'tool wait target' }, h.exec('sess-wait')))
    const execution = h.tools.wait.execute({ runIds: [started.runId], timeoutMs: 60000 }, h.exec('sess-wait'))
    await waitUntil(() => h.launcher.attentionWaiters.size === 1)
    const call = h.byPrompt.get('tool wait target')
    const decision = call.options.requestDecision(approvalDesc('Wait approval'))
    const [request] = h.launcher.listRequests(started.runId, 'sess-wait')
    const yielded = JSON.parse(await execution)
    assert.equal(yielded.allDone, false)
    assert.equal(yielded.timedOut, false)
    assert.deepEqual(yielded.attention, { type: 'interaction', runId: started.runId, requestId: request.requestId })
    assert.equal(yielded.runs.length, 1)
    assert.equal(yielded.runs[0].runId, started.runId)
    assert.equal(yielded.runs[0].status, 'running')
    assert.equal('finalText' in yielded.runs[0], false)
    assert.equal(h.launcher.getRun(started.runId, 'sess-wait').status, 'running')
    assert.equal(h.launcher.activeCount(), 1)
    assert.equal(h.launcher.getRequest(started.runId, 'sess-wait', request.requestId).status, 'pending')
    assert.equal(h.launcher.attentionWaiters.size, 0)

    h.launcher.answerRequest(started.runId, 'sess-wait', request.requestId, { choice: 'allow' })
    assert.deepEqual(await decision, { status: 'answered', decision: { choice: 'allow' } })
    const second = h.tools.wait.execute({ runIds: [started.runId], timeoutMs: 5000 }, h.exec('sess-wait'))
    await waitUntil(() => h.launcher.attentionWaiters.size === 1)
    h.runner.resolve('tool wait target', { status: 'completed', finalText: 'WAIT FINAL' })
    const settled = JSON.parse(await second)
    assert.equal(settled.allDone, true)
    assert.equal(settled.timedOut, false)
    assert.equal('attention' in settled, false)
    assert.equal(settled.runs[0].status, 'done')
    assert.equal(settled.runs[0].finalText, 'WAIT FINAL')
    assert.equal(h.notices.completion.length, 0)
    assert.equal(h.fireCompletionWindow(), 0)
  } finally {
    h.cleanup()
  }
})

test('no-store direct notifiers yield only for flagged steer acknowledgements and tagged thenables', async () => {
  for (const type of ['watchdog', 'interaction', 'completion']) {
    const h = createHarness({ store: false })
    try {
      if (type === 'completion') {
        const finished = h.start('sess-legacy', 'legacy finished')
        h.runner.resolve('legacy finished', { status: 'completed', finalText: 'legacy background result' })
        await finished.promise
        const run = h.start('sess-legacy', 'legacy completion observer')
        let resolved = false
        const waiting = h.launcher.waitRuns([run.id], 'sess-legacy', { timeoutMs: 1000 })
        waiting.then(() => { resolved = true })
        h.modes.completion = 'resolve-ack'
        assert.equal(h.fireCompletionWindow(), 1)
        const result = await waiting
        assert.equal(resolved, true)
        assert.equal(result.allDone, false)
        assert.equal(result.timedOut, false)
        assert.deepEqual(result.attention, { type: 'completion', runId: finished.id, runIds: [finished.id] })
        assert.equal(result.runs[0].runId, run.id)
        assert.equal(result.runs[0].status, 'running')
        assert.equal(h.launcher.attentionWaiters.size, 0)
        h.runner.resolve('legacy completion observer', { status: 'completed', finalText: 'legacy observer result' })
        const observerDone = await h.launcher.waitRuns([run.id], 'sess-legacy', { timeoutMs: 1000 })
        assert.equal(observerDone.allDone, true)
        assert.equal('attention' in observerDone, false)
        continue
      }
      const run = h.start('sess-legacy', 'legacy ' + type)
      let resolved = false
      const waiting = h.launcher.waitRuns([run.id], 'sess-legacy', { timeoutMs: 1000 })
      waiting.then(() => { resolved = true })
      h.modes[type] = 'resolve-ack'
      if (type === 'watchdog') {
        run.warnings = [{ code: 'stalled', inactiveMs: 90000 }]
        h.launcher.notifyNewWarnings(run)
        const result = await waiting
        assert.equal(resolved, true)
        assert.deepEqual(result.attention, { type: 'watchdog', runId: run.id })
        assert.equal(result.allDone, false)
        assert.equal(result.timedOut, false)
        assert.equal(h.launcher.attentionWaiters.size, 0)
      } else {
        const decision = h.byPrompt.get('legacy interaction').options.requestDecision(approvalDesc('Legacy approval'))
        const [request] = h.launcher.listRequests(run.id, 'sess-legacy')
        const result = await waiting
        assert.equal(resolved, true)
        assert.deepEqual(result.attention, { type: 'interaction', runId: run.id, requestId: request.requestId })
        assert.equal(result.allDone, false)
        assert.equal(result.timedOut, false)
        assert.equal(h.launcher.attentionWaiters.size, 0)
        assert.equal(h.launcher.interactionDeliveries.get(request.requestId).delivered, true)
        h.launcher.answerRequest(run.id, 'sess-legacy', request.requestId, { choice: 'deny' })
        await decision
      }
    } finally {
      h.cleanup()
    }
  }
})

test('followup-only production agents receive all notice types without yielding active waits', async () => {
  for (const type of ['watchdog', 'interaction', 'completion']) {
    const agent = fakeHostAgent({ steer: false, followup: true })
    const h = createHarness({ agents: { 'sess-fallback': agent } })
    try {
      let run
      let waiting
      let resolved = false
      let request = null
      let decision = null
      let requestId = ''
      if (type === 'completion') {
        const finished = h.start('sess-fallback', 'fallback completed')
        h.runner.resolve('fallback completed', { status: 'completed', finalText: 'fallback result' })
        await finished.promise
        run = h.start('sess-fallback', 'fallback observer')
        waiting = h.launcher.waitRuns([run.id], 'sess-fallback', { timeoutMs: 1000 })
        waiting.then(() => { resolved = true })
        assert.equal(h.fireCompletionWindow(), 1)
      } else if (type === 'watchdog') {
        run = h.start('sess-fallback', 'fallback watchdog')
        run.warnings = [{ code: 'stalled', inactiveMs: 120000 }]
        waiting = h.launcher.waitRuns([run.id], 'sess-fallback', { timeoutMs: 1000 })
        waiting.then(() => { resolved = true })
        h.launcher.notifyNewWarnings(run)
      } else {
        run = h.start('sess-fallback', 'fallback approval')
        waiting = h.launcher.waitRuns([run.id], 'sess-fallback', { timeoutMs: 1000 })
        waiting.then(() => { resolved = true })
        decision = h.byPrompt.get('fallback approval').options.requestDecision(approvalDesc('Fallback approval'))
        request = h.launcher.listRequests(run.id, 'sess-fallback')[0]
        requestId = request.requestId
      }
      await flush(6)
      assert.equal(agent.steered.length, 0, type + ': followup-only Agent has no steer call')
      assert.equal(agent.followed.length, 1, type + ': followup fallback still enqueues the notice')
      const notice = agent.followed[0]
      assert.equal(notice.role, 'user')
      assert.equal(notice.source.kind, NOTIFICATION_SOURCE_KINDS[type])
      assert.ok(notice.id)
      const entry = h.entriesOfType(type)[0]
      assert.ok(entry)
      assert.equal(entry.status, 'sent', type + ': accepted followup still uses the existing sent lifecycle')
      assert.equal(entry.messageId, notice.id)
      assert.equal(entry.attempts, 1)
      assert.equal(h.launcher.attentionSeq, 0, type + ': followup fallback never emits attention')
      assert.equal(resolved, false, type + ': waiter remains blocked after followup enqueue')
      assert.equal(h.launcher.attentionWaiters.size, 1)
      assert.equal(run.status, 'running')
      if (type !== 'completion') assert.equal(h.launcher.getRun(run.id, 'sess-fallback').status, 'running')

      const messageId = notice.id
      assert.equal(h.launcher.noteNotificationConfirmed('sess-fallback', messageId, NOTIFICATION_SOURCE_KINDS[type]), true)
      assert.equal(entry.status, 'delivered', type + ': real user/message confirmation still reconciles')
      await flush()
      assert.equal(h.launcher.attentionSeq, 0, type + ': confirmation of unflagged followup does not yield either')
      assert.equal(resolved, false)
      assert.equal(h.launcher.attentionWaiters.size, 1)

      if (type === 'interaction') {
        assert.equal(h.launcher.getRequest(run.id, 'sess-fallback', requestId).status, 'pending', 'followup enqueue is not approval')
        h.launcher.answerRequest(run.id, 'sess-fallback', requestId, { choice: 'allow' })
        assert.deepEqual(await decision, { status: 'answered', decision: { choice: 'allow' } })
      }
      const prompt = type === 'completion' ? 'fallback observer' : type === 'watchdog' ? 'fallback watchdog' : 'fallback approval'
      h.runner.resolve(prompt, { status: 'completed', finalText: 'fallback settled ' + type })
      const final = await waiting
      assert.equal(resolved, true)
      assert.equal(final.allDone, true)
      assert.equal(final.timedOut, false)
      assert.equal('attention' in final, false)
      assert.equal(final.runs[0].status, 'done')
      assert.equal(final.runs[0].finalText, 'fallback settled ' + type)
      assert.equal(h.launcher.attentionSeq, 0)
      assert.equal(agent.followed.length, 1)
      assert.equal(h.fireCompletionWindow(), 0)
    } finally {
      h.cleanup()
    }
  }
})

test('runAndWait does not promote or yield for followup-only production delivery and keeps the caller abort linked', async () => {
  const agent = fakeHostAgent({ steer: false, followup: true })
  const h = createHarness({ agents: { 'sess-fg-fallback': agent } })
  try {
    const controller = new AbortController()
    const promise = h.launcher.runAndWait(h.input('sess-fg-fallback', 'foreground fallback'), { cwd: h.dir, signal: controller.signal })
    const run = h.runFor('foreground fallback')
    const initialUnlink = run.unlinkSignal
    assert.equal(typeof initialUnlink, 'function')
    const decision = h.byPrompt.get('foreground fallback').options.requestDecision(approvalDesc('Foreground fallback'))
    const [request] = h.launcher.listRequests(run.id, 'sess-fg-fallback')
    await flush(6)
    assert.equal(agent.steered.length, 0)
    assert.equal(agent.followed.length, 1)
    assert.equal(agent.followed[0].source.kind, NOTIFICATION_SOURCE_KINDS.interaction)
    const entry = h.launcher.outbox.get('interaction:' + request.requestId)
    assert.equal(entry.status, 'sent')
    assert.equal(entry.messageId, agent.followed[0].id)
    assert.equal(h.launcher.attentionSeq, 0)
    assert.equal(h.launcher.attentionWaiters.size, 1, 'runAndWait is still blocking normally')
    assert.equal(run.status, 'running')
    assert.equal(run.background, false, 'followup fallback must not promote the foreground run')
    assert.equal(run.unlinkSignal, initialUnlink, 'the original tool-call abort listener stays attached')
    assert.equal(run.controller.signal.aborted, false)

    controller.abort('caller cancelled the still-blocking tool call')
    const failed = await promise
    assert.equal(failed.status, 'failed')
    assert.equal(failed.errorCode, 'cancelled')
    assert.equal('attention' in failed, false)
    assert.equal('continuedInBackground' in failed, false)
    assert.equal(run.status, 'failed')
    assert.equal(run.background, false)
    assert.equal(run.unlinkSignal, null)
    assert.equal(h.launcher.attentionWaiters.size, 0)
    assert.equal(h.notices.completion.length, 0)
    assert.deepEqual(await decision, { status: 'cancelled', reason: 'cancelled' })
  } finally {
    h.cleanup()
  }
})

test('production steer delivery still yields an active wait and reports the same stable message id', async () => {
  const agent = fakeHostAgent({ steer: true, followup: false })
  const h = createHarness({ agents: { 'sess-prod-steer': agent } })
  try {
    const run = h.start('sess-prod-steer', 'production steer approval')
    let resolved = false
    const waiting = h.launcher.waitRuns([run.id], 'sess-prod-steer', { timeoutMs: 60000 })
    waiting.then(() => { resolved = true })
    const decision = h.byPrompt.get('production steer approval').options.requestDecision(approvalDesc('Production steer approval'))
    const [request] = h.launcher.listRequests(run.id, 'sess-prod-steer')
    const yielded = await waiting
    assert.equal(resolved, true)
    assert.equal(yielded.allDone, false)
    assert.equal(yielded.timedOut, false)
    assert.deepEqual(yielded.attention, { type: 'interaction', runId: run.id, requestId: request.requestId })
    assert.equal(agent.steered.length, 1)
    assert.equal(agent.followed.length, 0)
    assert.equal(agent.steered[0].id, h.launcher.outbox.get('interaction:' + request.requestId).messageId)
    assert.equal(h.launcher.attentionSeq, 1)
    assert.equal(run.status, 'running')
    assert.equal(h.launcher.attentionWaiters.size, 0)
    h.launcher.answerRequest(run.id, 'sess-prod-steer', request.requestId, { choice: 'allow' })
    assert.deepEqual(await decision, { status: 'answered', decision: { choice: 'allow' } })
    h.runner.resolve('production steer approval', { status: 'completed', finalText: 'steered run done' })
    const final = await run.promise
    assert.equal(final.status, 'done')
    assert.equal(final.finalText, 'steered run done')
  } finally {
    h.cleanup()
  }
})

test('outbox notices accepted by unflagged acks or legacy notifier outcomes never yield active waits', async () => {
  for (const type of ['watchdog', 'interaction', 'completion']) {
    for (const mode of ['ack-unflagged', 'resolve-ack-unflagged', 'undefined', 'resolve-undefined']) {
      const h = createHarness()
      try {
        let run
        let waiting
        let resolved = false
        let decision = null
        if (type === 'completion') {
          const finished = h.start('sess-non-yield', 'finished target')
          h.runner.resolve('finished target', { status: 'completed', finalText: 'finished result' })
          await finished.promise
          run = h.start('sess-non-yield', 'running observer')
          waiting = h.launcher.waitRuns([run.id], 'sess-non-yield', { timeoutMs: 60000 })
          waiting.then(() => { resolved = true })
          h.modes.completion = mode
          assert.equal(h.fireCompletionWindow(), 1)
        } else if (type === 'watchdog') {
          run = h.start('sess-non-yield', 'watchdog target')
          run.warnings = [{ code: 'stalled', inactiveMs: 90000 }]
          waiting = h.launcher.waitRuns([run.id], 'sess-non-yield', { timeoutMs: 60000 })
          waiting.then(() => { resolved = true })
          h.modes.watchdog = mode
          h.launcher.notifyNewWarnings(run)
        } else {
          run = h.start('sess-non-yield', 'interaction target')
          waiting = h.launcher.waitRuns([run.id], 'sess-non-yield', { timeoutMs: 60000 })
          waiting.then(() => { resolved = true })
          h.modes.interaction = mode
          decision = h.byPrompt.get('interaction target').options.requestDecision(approvalDesc('Unflagged approval'))
        }
        await flush(8)
        const label = type + ' via ' + mode
        assert.equal(h.notices[type].length, 1, label)
        const entry = h.entriesOfType(type)[0]
        assert.ok(entry, label)
        assert.equal(entry.attempts, 1, label)
        assert.equal(entry.status, mode.includes('ack') ? 'sent' : 'delivered', label + ': existing acceptance semantics are preserved')
        assert.equal(h.launcher.attentionSeq, 0, label + ': non-yieldable outcome emits no attention')
        assert.equal(h.launcher.attentionWaiters.size, 1, label + ': waiter is still subscribed')
        assert.equal(resolved, false, label + ': waiter did not early-yield')
        if (type === 'interaction') {
          const request = h.launcher.listRequests(run.id, 'sess-non-yield')[0]
          h.launcher.answerRequest(run.id, 'sess-non-yield', request.requestId, { choice: 'allow' })
          assert.deepEqual(await decision, { status: 'answered', decision: { choice: 'allow' } })
        }
        const prompt = type === 'completion' ? 'running observer' : type + ' target'
        h.runner.resolve(prompt, { status: 'completed', finalText: 'non-yield settled ' + type })
        const final = await waiting
        assert.equal(resolved, true, label + ': only the run completing releases the wait')
        assert.equal(final.allDone, true)
        assert.equal(final.timedOut, false)
        assert.equal('attention' in final, false)
        assert.equal(final.runs[0].runId, run.id)
        assert.equal(final.runs[0].status, 'done')
        assert.equal(final.runs[0].finalText, 'non-yield settled ' + type)
        assert.equal(h.launcher.attentionSeq, 0)
        assert.equal(h.launcher.attentionWaiters.size, 0)
      } finally {
        h.cleanup()
      }
    }
  }
})

test('direct no-store watchdog, interaction and completion paths yield only for flagged steer outcomes', async () => {
  for (const type of ['watchdog', 'interaction', 'completion']) {
    for (const mode of ['ack-unflagged', 'resolve-ack-unflagged', 'undefined', 'resolve-undefined', 'untagged-deferred']) {
      const h = createHarness({ store: false })
      try {
        let run
        let waiting
        let resolved = false
        let decision = null
        if (type === 'completion') {
          const finished = h.start('sess-direct', 'direct finished')
          h.runner.resolve('direct finished', { status: 'completed', finalText: 'direct background result' })
          await finished.promise
          run = h.start('sess-direct', 'direct observer')
          waiting = h.launcher.waitRuns([run.id], 'sess-direct', { timeoutMs: 60000 })
          waiting.then(() => { resolved = true })
          h.modes.completion = mode
          assert.equal(h.fireCompletionWindow(), 1)
        } else if (type === 'watchdog') {
          run = h.start('sess-direct', 'direct watchdog')
          run.warnings = [{ code: 'stalled', inactiveMs: 90000 }]
          waiting = h.launcher.waitRuns([run.id], 'sess-direct', { timeoutMs: 60000 })
          waiting.then(() => { resolved = true })
          h.modes.watchdog = mode
          h.launcher.notifyNewWarnings(run)
        } else {
          run = h.start('sess-direct', 'direct interaction')
          waiting = h.launcher.waitRuns([run.id], 'sess-direct', { timeoutMs: 60000 })
          waiting.then(() => { resolved = true })
          h.modes.interaction = mode
          decision = h.byPrompt.get('direct interaction').options.requestDecision(approvalDesc('Direct unflagged approval'))
        }
        const label = 'direct ' + type + ' via ' + mode
        await flush(6)
        if (mode === 'untagged-deferred') {
          assert.equal(resolved, false, label + ': pending async notifier is not a handoff')
          assert.equal(h.launcher.attentionSeq, 0)
          h.pendingAcks[type].at(-1).resolve({
            ok: true,
            messageId: 'legacy-unflagged-ack',
            kind: NOTIFICATION_SOURCE_KINDS[type],
            accepted: true,
          })
          await flush(6)
        }
        assert.equal(resolved, false, label + ': non-yieldable direct outcome must not wake the wait')
        assert.equal(h.launcher.attentionSeq, 0, label)
        assert.equal(h.launcher.attentionWaiters.size, 1)
        if (type === 'interaction') {
          const entry = [...h.launcher.interactionDeliveries.values()][0]
          assert.equal(entry.delivered, true, label + ': direct notice is still recorded delivered')
          const request = h.launcher.listRequests(run.id, 'sess-direct')[0]
          h.launcher.answerRequest(run.id, 'sess-direct', request.requestId, { choice: 'allow' })
          assert.deepEqual(await decision, { status: 'answered', decision: { choice: 'allow' } })
        }
        const prompt = type === 'completion' ? 'direct observer' : 'direct ' + type
        h.runner.resolve(prompt, { status: 'completed', finalText: 'direct non-yield settled ' + type })
        const final = await waiting
        assert.equal(resolved, true, label + ': only the run completing releases the wait')
        assert.equal(final.allDone, true)
        assert.equal(final.timedOut, false)
        assert.equal('attention' in final, false)
        assert.equal(final.runs[0].runId, run.id)
        assert.equal(final.runs[0].status, 'done')
        assert.equal(final.runs[0].finalText, 'direct non-yield settled ' + type)
        assert.equal(h.launcher.attentionSeq, 0)
        assert.equal(h.launcher.attentionWaiters.size, 0)
      } finally {
        h.cleanup()
      }
    }
  }
})

test('direct no-store paths yield for synchronous flagged acks and tagged steer thenables', async () => {
  for (const type of ['watchdog', 'interaction', 'completion']) {
    for (const mode of ['ack', 'deferred']) {
      const h = createHarness({ store: false })
      try {
        let run
        let waiting
        let request = null
        let decision = null
        if (type === 'completion') {
          const finished = h.start('sess-direct-yield', 'direct yield finished')
          h.runner.resolve('direct yield finished', { status: 'completed', finalText: 'direct yield result' })
          await finished.promise
          run = h.start('sess-direct-yield', 'direct yield observer')
          waiting = h.launcher.waitRuns([run.id], 'sess-direct-yield', { timeoutMs: 1000 })
          h.modes.completion = mode
          assert.equal(h.fireCompletionWindow(), 1)
        } else if (type === 'watchdog') {
          run = h.start('sess-direct-yield', 'direct yield watchdog')
          run.warnings = [{ code: 'stalled', inactiveMs: 90000 }]
          waiting = h.launcher.waitRuns([run.id], 'sess-direct-yield', { timeoutMs: 1000 })
          h.modes.watchdog = mode
          h.launcher.notifyNewWarnings(run)
        } else {
          run = h.start('sess-direct-yield', 'direct yield interaction')
          waiting = h.launcher.waitRuns([run.id], 'sess-direct-yield', { timeoutMs: 1000 })
          h.modes.interaction = mode
          decision = h.byPrompt.get('direct yield interaction').options.requestDecision(approvalDesc('Direct yield approval'))
          request = h.launcher.listRequests(run.id, 'sess-direct-yield')[0]
        }
        if (mode === 'deferred') {
          await flush()
          assert.equal(h.launcher.attentionSeq, 0, type + ': unresolved tagged thenable does not yield before settlement')
          h.pendingAcks[type].at(-1).resolve({
            ok: true,
            messageId: h.notices[type][0].options.messageId || 'direct-yield-ack',
            kind: NOTIFICATION_SOURCE_KINDS[type],
            accepted: true,
            yieldable: true,
          })
        }
        const yielded = await waiting
        assert.equal(yielded.allDone, false, type + ' via ' + mode)
        assert.equal(yielded.timedOut, false)
        if (type === 'watchdog') assert.deepEqual(yielded.attention, { type: 'watchdog', runId: run.id })
        else if (type === 'interaction') assert.deepEqual(yielded.attention, { type: 'interaction', runId: run.id, requestId: request.requestId })
        else assert.deepEqual(yielded.attention, { type: 'completion', runId: h.runFor('direct yield finished').id, runIds: [h.runFor('direct yield finished').id] })
        assert.equal(h.launcher.attentionSeq, 1)
        assert.equal(h.launcher.attentionWaiters.size, 0)
        if (type === 'interaction') {
          h.launcher.answerRequest(run.id, 'sess-direct-yield', request.requestId, { choice: 'allow' })
          assert.deepEqual(await decision, { status: 'answered', decision: { choice: 'allow' } })
        }
      } finally {
        h.cleanup()
      }
    }
  }
})

test('hydrated historical confirmations via reconcile/history or delayed events never yield an active wait', async () => {
  const oldConfirmed = 'msg-history-confirmed-old'
  const oldDelayed = 'msg-history-delayed-old'
  const sessionId = 'sess-history'
  const seed = {
    schemaVersion: 1,
    updatedAt: 96000,
    revision: 1,
    runs: [historyRunRecord('run-history-old', sessionId)],
    outbox: [
      historyCompletionEntry('completion:sess-history:old-a', 'old-a', oldConfirmed, 'run-history-old', sessionId),
      historyCompletionEntry('completion:sess-history:old-b', 'old-b', oldDelayed, 'run-history-old', sessionId),
    ],
  }
  const h = createHarness({
    seed,
    sessionInboxReader: async (id) => (id === sessionId ? [oldConfirmed, oldDelayed] : []),
    sessionEventsReader: async (id) => (id === sessionId
      ? [
          { type: 'assistant/message', data: { id: 'unrelated' } },
          { type: 'user/message', data: { id: oldConfirmed, role: 'user', source: { kind: NOTIFICATION_SOURCE_KINDS.completion }, content: [] } },
        ]
      : { events: null, error: 'unavailable' }),
  })
  try {
    assert.ok(h.launcher.runs.get('run-history-old')?._hydrated)
    const run = h.start(sessionId, 'history observer')
    let resolved = false
    const waiting = h.launcher.waitRuns([run.id], sessionId, { timeoutMs: 60000 })
    waiting.then(() => { resolved = true })
    assert.equal(h.launcher.outbox.get('completion:sess-history:old-a').status, 'sent')
    assert.equal(h.launcher.outbox.get('completion:sess-history:old-b').status, 'sent')
    assert.equal(h.launcher.attentionSeq, 0)

    const reconciled = await h.launcher.reconcileOutbox({ sessionIds: [sessionId], force: true })
    assert.equal(reconciled.delivered, 1)
    const entryA = h.launcher.outbox.get('completion:sess-history:old-a')
    const entryB = h.launcher.outbox.get('completion:sess-history:old-b')
    assert.equal(entryA.status, 'delivered', 'persisted history confirms the old message id')
    assert.equal(entryB.status, 'sent', 'still-held restored inbox id is not resent')
    await flush()
    assert.equal(h.launcher.attentionSeq, 0, 'history reconciliation never emits attention')
    assert.equal(resolved, false, 'history confirmation does not wake a wait that started later')
    assert.equal(h.launcher.attentionWaiters.size, 1)
    assert.equal(run.status, 'running')

    assert.equal(h.launcher.noteNotificationConfirmed(sessionId, oldDelayed, NOTIFICATION_SOURCE_KINDS.completion), true)
    assert.equal(entryB.status, 'delivered')
    await flush()
    assert.equal(h.launcher.attentionSeq, 0, 'delayed event for an old hydrated entry never emits attention')
    assert.equal(resolved, false)
    assert.equal(h.launcher.attentionWaiters.size, 1)

    h.runner.resolve('history observer', { status: 'completed', finalText: 'history observer done' })
    const final = await waiting
    assert.equal(resolved, true)
    assert.equal(final.allDone, true)
    assert.equal(final.timedOut, false)
    assert.equal('attention' in final, false)
    assert.equal(final.runs[0].finalText, 'history observer done')
    assert.equal(h.launcher.attentionSeq, 0)
    assert.equal(h.launcher.attentionWaiters.size, 0)
    assert.equal(h.fireCompletionWindow(), 0)
  } finally {
    h.cleanup()
  }
})

test('an untagged async ack that follows live confirmation yields once only if the resolved ack is flagged steer', async () => {
  for (const flagged of [true, false]) {
    const h = createHarness()
    try {
      const run = h.start('sess-late-ack', 'late ack target')
      h.modes.interaction = 'untagged-deferred'
      let wakeCount = 0
      const first = h.launcher.waitRuns([run.id], 'sess-late-ack', { timeoutMs: 60000 }).then((result) => {
        wakeCount += 1
        return result
      })
      const decision = h.byPrompt.get('late ack target').options.requestDecision(approvalDesc('Late ack approval'))
      const [request] = h.launcher.listRequests(run.id, 'sess-late-ack')
      const messageId = h.notices.interaction[0].options.messageId
      assert.equal(h.launcher.noteNotificationConfirmed('sess-late-ack', messageId, NOTIFICATION_SOURCE_KINDS.interaction), true)
      await flush()
      assert.equal(h.launcher.attentionSeq, 0, 'untagged pending ack is not yet known to be a steer handoff')
      assert.equal(wakeCount, 0)
      assert.equal(h.launcher.attentionWaiters.size, 1)
      const entry = h.launcher.outbox.get('interaction:' + request.requestId)
      assert.equal(entry.status, 'delivered')

      h.pendingAcks.interaction.at(-1).resolve({
        ok: true,
        messageId,
        kind: NOTIFICATION_SOURCE_KINDS.interaction,
        accepted: true,
        ...(flagged ? { yieldable: true } : {}),
      })
      if (flagged) {
        const yielded = await first
        assert.equal(wakeCount, 1)
        assert.equal(h.launcher.attentionSeq, 1)
        assert.deepEqual(yielded.attention, { type: 'interaction', runId: run.id, requestId: request.requestId })
        assert.equal(yielded.allDone, false)
        assert.equal(yielded.timedOut, false)
        await flush()
        assert.equal(h.launcher.attentionSeq, 1, 'one event per messageId')
        assert.equal(wakeCount, 1)
        h.launcher.answerRequest(run.id, 'sess-late-ack', request.requestId, { choice: 'allow' })
        assert.deepEqual(await decision, { status: 'answered', decision: { choice: 'allow' } })
      } else {
        await flush()
        assert.equal(h.launcher.attentionSeq, 0, 'late unflagged ack still never yields')
        assert.equal(wakeCount, 0)
        assert.equal(h.launcher.attentionWaiters.size, 1)
        h.launcher.answerRequest(run.id, 'sess-late-ack', request.requestId, { choice: 'allow' })
        assert.deepEqual(await decision, { status: 'answered', decision: { choice: 'allow' } })
        h.runner.resolve('late ack target', { status: 'completed', finalText: 'late ack settled' })
        const final = await first
        assert.equal(wakeCount, 1)
        assert.equal(final.allDone, true)
        assert.equal(final.timedOut, false)
        assert.equal('attention' in final, false)
        assert.equal(final.runs[0].status, 'done')
        assert.equal(final.runs[0].finalText, 'late ack settled')
        assert.equal(h.launcher.attentionSeq, 0)
        assert.equal(h.launcher.attentionWaiters.size, 0)
      }
    } finally {
      h.cleanup()
    }
  }
})
