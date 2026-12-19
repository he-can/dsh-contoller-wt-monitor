import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  COMPLETION_BATCH_MS,
  INTERACTION_NOTIFY_RETRY_BASE_MS,
  INTERACTION_NOTIFY_RETRY_MAX_MS,
  Launcher,
  LaunchError,
  buildWatchdogNotice,
} from '../lib/launcher.js'
import { LedgerStore } from '../lib/ledger.js'
import {
  NOTIFICATION_SOURCE_KINDS,
  OUTBOX_RETRY_BASE_MS,
  OUTBOX_RETRY_MAX_MS,
  outboxRetryDelay,
} from '../lib/outbox.js'

const flush = () => new Promise((resolve) => setImmediate(resolve))

function tempDir(prefix = 'agm-outbox-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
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
  const pending = (kind) => [...handles.values()].filter((handle) => !handle.cleared && (!kind || handle.kind === kind))
  return {
    timers,
    pendingTimeouts(ms = null) { return pending('timeout').filter((handle) => ms === null || handle.ms === ms) },
    pendingIntervals() { return pending('interval') },
    fire(handle) {
      if (!handle || handle.cleared || !handles.has(handle.id)) return false
      handles.delete(handle.id)
      handle.cleared = true
      handle.handler()
      return true
    },
    fireWhere(predicate) {
      let count = 0
      for (const handle of [...pending('timeout')]) {
        if (!predicate(handle)) continue
        if (!handles.has(handle.id)) continue
        handles.delete(handle.id)
        handle.cleared = true
        handle.handler()
        count += 1
      }
      return count
    },
  }
}

function emptySnapshot(now) {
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

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function readLedger(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function makeRunner() {
  const calls = new Map()
  const runner = (options) => {
    const entry = deferred()
    calls.set(options.prompt, { options, ...entry })
    return entry.promise
  }
  return {
    runner,
    calls,
    resolve(prompt, result = { status: 'completed', finalText: 'done ' + prompt }) {
      const entry = calls.get(prompt)
      if (!entry) throw new Error('no pending runner for ' + prompt)
      entry.resolve(result)
    },
    reject(prompt, error) {
      const entry = calls.get(prompt)
      if (!entry) throw new Error('no pending runner for ' + prompt)
      entry.reject(error)
    },
  }
}

function completionNotifier(calls, { offline = () => false, mode = 'ack' } = {}) {
  return (sessionId, text, options = {}) => {
    calls.push({ sessionId, text, options })
    if (offline()) throw new Error('no live agent for session ' + sessionId)
    if (mode === 'undefined') return undefined
    if (mode === 'promise') return Promise.resolve(undefined)
    return { ok: true, messageId: options.messageId, kind: NOTIFICATION_SOURCE_KINDS.completion, accepted: true }
  }
}

function watchdogNotifier(calls, { offline = () => false } = {}) {
  return (run, warnings, text, options = {}) => {
    calls.push({ runId: run.id, warnings, text, options })
    if (offline()) throw new Error('no live agent for session ' + run.sessionId)
    return { ok: true, messageId: options.messageId, kind: NOTIFICATION_SOURCE_KINDS.watchdog, accepted: true }
  }
}

function interactionNotifier(calls, { offline = () => false } = {}) {
  return (sessionId, text, options = {}) => {
    calls.push({ sessionId, text, options })
    if (offline()) throw new Error('no live agent for session ' + sessionId)
    return { ok: true, messageId: options.messageId, kind: NOTIFICATION_SOURCE_KINDS.interaction, accepted: true }
  }
}

function makeCompletionHarness(notifierOverride = null) {
  const dir = tempDir()
  const file = path.join(dir, 'subagent-monitor', 'ledger.json')
  const clock = { value: 100000 }
  const fake = createFakeTimers()
  const runner = makeRunner()
  const calls = []
  const completionCalls = []
  const notifier = notifierOverride || completionNotifier(completionCalls)
  const launcher = new Launcher({
    monitor: { sessionCwd: () => dir, snapshot: () => emptySnapshot(clock.value) },
    config: { launchTimeoutMs: 1800000 },
    now: () => clock.value,
    timers: fake.timers,
    store: new LedgerStore(file, { now: () => clock.value }),
    runners: { codex: runner.runner, antigravity: runner.runner },
    notify: () => {},
    notifyCompletion: (sessionId, text, options) => {
      calls.push({ sessionId, text, options })
      return notifier(sessionId, text, options)
    },
  })
  return {
    dir, file, clock, fake, runner, calls, completionCalls, launcher,
    start(prompt, { sessionId = 'sess', background = true } = {}) {
      const input = { sessionId, harness: 'codex', model: 'gpt-5', effort: 'high', permission: 'readonly', prompt }
      return background
        ? launcher.startBackground(input, { cwd: dir })
        : launcher.start(input, dir)
    },
    async finish(prompt, result = { status: 'completed', finalText: 'answer for ' + prompt }) {
      runner.resolve(prompt, result)
      await flush()
      await flush()
    },
    fireCompletionWindow() {
      return fake.fireWhere((handle) => handle.ms === COMPLETION_BATCH_MS)
    },
    cleanup() {
      try { launcher.stop() } catch { /* ignore */ }
      fs.rmSync(dir, { recursive: true, force: true })
    },
  }
}

function entriesOfType(launcher, type) {
  return [...launcher.outbox.values()].filter((entry) => entry.type === type)
}

test('background completion persists intake before the 500ms window, sends with a stable message id, and requires event confirmation to become delivered', async () => {
  const h = makeCompletionHarness()
  try {
    const run = h.start('completion lifecycle')
    const fullFinal = 'A'.repeat(4600) + ' FULL_FINAL_SECRET_TAIL'
    await h.finish('completion lifecycle', { status: 'completed', finalText: fullFinal })
    assert.equal(run.status, 'done')
    const beforeWindow = readLedger(h.file)
    assert.equal(beforeWindow.runs[0].status, 'done')
    assert.equal(beforeWindow.outbox.length, 1)
    assert.equal(beforeWindow.outbox[0].type, 'completion')
    assert.equal(beforeWindow.outbox[0].status, 'pending')
    assert.deepEqual(beforeWindow.outbox[0].runIds, [run.id])
    assert.equal(beforeWindow.outbox[0].attempts, 0)
    assert.equal(JSON.stringify(beforeWindow).includes('FULL_FINAL_SECRET_TAIL'), false)
    assert.equal(h.calls.length, 0, 'the 500ms merge window has not elapsed yet')

    assert.equal(h.fireCompletionWindow(), 1)
    assert.equal(h.calls.length, 1)
    const sentLedger = readLedger(h.file)
    const sentEntry = sentLedger.outbox[0]
    assert.equal(sentEntry.status, 'sent')
    assert.equal(sentEntry.attempts, 1)
    assert.equal(sentEntry.messageId, h.calls[0].options.messageId)
    assert.equal(sentLedger.runs[0].status, 'done')
    assert.equal(sentEntry.nextAttemptAt, 0)
    assert.match(h.calls[0].text, /^\[外部运行完成\]/)
    assert.ok(h.calls[0].text.includes(run.id))
    assert.equal(h.launcher.outbox.get(sentEntry.key).deliveredAt, null)

    assert.equal(h.launcher.noteNotificationConfirmed('sess', sentEntry.messageId, NOTIFICATION_SOURCE_KINDS.completion), true)
    const delivered = h.launcher.outbox.get(sentEntry.key)
    assert.equal(delivered.status, 'delivered')
    assert.equal(delivered.deliveredAt, h.clock.value)
    assert.equal(readLedger(h.file).outbox[0].status, 'delivered')
    assert.equal(h.launcher.noteNotificationConfirmed('sess', sentEntry.messageId, NOTIFICATION_SOURCE_KINDS.completion), false)
    assert.equal(h.fake.pendingTimeouts().length, 0, 'confirmed delivery leaves no retry timers')

    // A new launcher loaded from the same ledger never resends a confirmed item or a hydrated done run.
    const reloadRunner = makeRunner()
    const reloadCalls = []
    const reloaded = new Launcher({
      monitor: { sessionCwd: () => h.dir, snapshot: () => emptySnapshot(h.clock.value) },
      config: { launchTimeoutMs: 1800000 },
      now: () => h.clock.value,
      store: new LedgerStore(h.file, { now: () => h.clock.value }),
      runners: { codex: reloadRunner.runner },
      notifyCompletion: completionNotifier(reloadCalls),
    })
    try {
      await reloaded.reconcileOutbox({ force: true })
      assert.equal(entriesOfType(reloaded, 'completion')[0].status, 'delivered')
      assert.equal(reloadCalls.length, 0)
      assert.equal(reloadRunner.calls.size, 0)
      assert.equal(reloaded.activeCount(), 0)
    } finally {
      reloaded.stop()
    }
  } finally {
    h.cleanup()
  }
})

test('offline completion failures use bounded exponential backoff, persist attempts/errors, and redeliver exactly once when the agent is available', async () => {
  let offline = true
  const h = makeCompletionHarness(completionNotifier([], { offline }))
  try {
    h.launcher.notifyCompletion = (sessionId, text, options) => {
      h.calls.push({ sessionId, text, options })
      if (offline) throw new Error('no live agent for session ' + sessionId)
      return { ok: true, messageId: options.messageId, kind: NOTIFICATION_SOURCE_KINDS.completion }
    }
    const run = h.start('offline completion')
    await h.finish('offline completion', { status: 'completed', finalText: 'offline answer' })
    assert.equal(h.fireCompletionWindow(), 1)
    let entry = entriesOfType(h.launcher, 'completion')[0]
    assert.equal(h.calls.length, 1)
    assert.equal(entry.status, 'pending')
    assert.equal(entry.attempts, 1)
    assert.equal(entry.messageId, '')
    assert.equal(entry.lastError, 'agent_offline')
    assert.equal(entry.nextAttemptAt, h.clock.value + OUTBOX_RETRY_BASE_MS)
    assert.equal(h.fake.pendingTimeouts(OUTBOX_RETRY_BASE_MS).length, 1)
    assert.ok(h.launcher.diagnostics.some((line) => line.includes('completion notify') && line.includes('no live agent')))
    let stored = readLedger(h.file).outbox[0]
    assert.equal(stored.attempts, 1)
    assert.equal(stored.status, 'pending')
    assert.equal(stored.lastError, 'agent_offline')

    h.clock.value += OUTBOX_RETRY_BASE_MS
    assert.equal(h.fake.fireWhere((handle) => handle.ms === OUTBOX_RETRY_BASE_MS), 1)
    entry = entriesOfType(h.launcher, 'completion')[0]
    assert.equal(entry.attempts, 2)
    assert.equal(entry.status, 'pending')
    assert.equal(entry.nextAttemptAt, h.clock.value + OUTBOX_RETRY_BASE_MS * 2)
    assert.equal(h.fake.pendingTimeouts(OUTBOX_RETRY_BASE_MS * 2).length, 1)
    assert.equal(outboxRetryDelay(3), 4000)
    assert.equal(outboxRetryDelay(20), OUTBOX_RETRY_MAX_MS)
    assert.equal(OUTBOX_RETRY_BASE_MS, INTERACTION_NOTIFY_RETRY_BASE_MS)
    assert.equal(OUTBOX_RETRY_MAX_MS, INTERACTION_NOTIFY_RETRY_MAX_MS)

    offline = false
    await h.launcher.noteAgentAvailable('sess')
    entry = entriesOfType(h.launcher, 'completion')[0]
    assert.equal(entry.status, 'sent')
    assert.equal(entry.attempts, 3)
    assert.equal(entry.lastError, '')
    assert.ok(entry.messageId)
    assert.equal(h.calls.length, 3, 'two failed offline attempts plus one successful online followup')
    assert.equal(h.fake.pendingTimeouts().filter((handle) => handle.ms !== 1800000).length, 0)
    const deliveredMessageId = entry.messageId
    assert.equal(h.launcher.noteNotificationConfirmed('sess', deliveredMessageId, NOTIFICATION_SOURCE_KINDS.completion), true)
    assert.equal(entriesOfType(h.launcher, 'completion')[0].status, 'delivered')
    await h.launcher.reconcileOutbox({ force: true })
    assert.equal(h.calls.length, 3, 'confirmed online delivery is never sent twice')
    assert.equal(readLedger(h.file).outbox[0].status, 'delivered')
    assert.equal(readLedger(h.file).runs[0].status, 'done')
    assert.equal(run.id, readLedger(h.file).runs[0].id)
  } finally {
    h.cleanup()
  }
})

test('multiple background runs in the same 500ms window merge into one persistent completion notice', async () => {
  const h = makeCompletionHarness()
  try {
    const first = h.start('merge first')
    const second = h.start('merge second')
    await h.finish('merge first', { status: 'completed', finalText: 'first result' })
    h.runner.reject('merge second', new Error('boom'))
    await flush()
    await flush()
    assert.equal(second.status, 'failed')
    const pendingEntries = entriesOfType(h.launcher, 'completion')
    assert.equal(pendingEntries.length, 1)
    assert.deepEqual(pendingEntries[0].runIds, [first.id, second.id])
    assert.equal(readLedger(h.file).outbox.length, 1)
    assert.deepEqual(readLedger(h.file).outbox[0].runIds, [first.id, second.id])
    assert.equal(h.fireCompletionWindow(), 1)
    assert.equal(h.calls.length, 1)
    assert.match(h.calls[0].text, /2 个后台运行/)
    assert.ok(h.calls[0].text.includes(first.id))
    assert.ok(h.calls[0].text.includes(second.id))
    const entry = entriesOfType(h.launcher, 'completion')[0]
    assert.equal(entry.status, 'sent')
    assert.equal(h.launcher.noteNotificationConfirmed('sess', entry.messageId, NOTIFICATION_SOURCE_KINDS.completion), true)
    const delivered = readLedger(h.file).outbox[0]
    assert.equal(delivered.status, 'delivered')
    assert.equal(delivered.messageId, entry.messageId)
    assert.equal(h.fake.pendingTimeouts().length, 0)
  } finally {
    h.cleanup()
  }
})

test('waitRuns, stop_external_agent and continue suppress completion notices persistently without resurrecting them after reload', async () => {
  const h = makeCompletionHarness()
  try {
    // waitRuns consumption before the 500ms flush
    const waited = h.start('suppress by wait')
    await h.finish('suppress by wait', { status: 'completed', finalText: 'waited answer' })
    assert.equal(entriesOfType(h.launcher, 'completion').length, 1)
    const waitedView = await h.launcher.waitRuns([waited.id], 'sess', { timeoutMs: 100 })
    assert.equal(waitedView.allDone, true)
    assert.equal(entriesOfType(h.launcher, 'completion')[0].status, 'superseded')
    assert.equal(h.fireCompletionWindow(), 0)
    assert.equal(h.calls.length, 0)
    assert.equal(readLedger(h.file).outbox.find((entry) => entry.runId === waited.id).status, 'superseded')

    // stop_external_agent suppresses before any outbox item is enqueued
    const stopped = h.start('suppress by stop tool')
    const stoppedView = h.launcher.stopRun(stopped.id, 'sess')
    assert.equal(stoppedView.status, 'failed')
    assert.equal(stoppedView.errorCode, 'cancelled')
    assert.equal(entriesOfType(h.launcher, 'completion').some((entry) => entry.runId === stopped.id || entry.runIds.includes(stopped.id)), false)
    assert.equal(h.fireCompletionWindow(), 0)
    assert.equal(h.calls.length, 0)

    // continue drops the previous terminal notice and creates a fresh one only for the new terminal state
    const continuedRun = h.start('continue suppress')
    h.runner.calls.get('continue suppress').options.onStart('thread-continue-suppress')
    await h.finish('continue suppress', { status: 'completed', finalText: 'first terminal' })
    const oldKey = entriesOfType(h.launcher, 'completion')[0].key
    const continued = h.launcher.continueRun(continuedRun.id, 'sess', 'continued prompt')
    assert.equal(continued.status, 'running')
    assert.equal(continued.turnCount, 2)
    assert.equal(h.launcher.outbox.get(oldKey).status, 'superseded')
    assert.equal(h.fireCompletionWindow(), 0)
    assert.equal(h.calls.length, 0)
    await flush()
    await h.finish('continued prompt', { status: 'completed', finalText: 'second terminal' })
    const newEntries = entriesOfType(h.launcher, 'completion').filter((entry) => entry.status === 'pending')
    assert.equal(newEntries.length, 1)
    assert.notEqual(newEntries[0].key, oldKey)
    assert.equal(h.fireCompletionWindow(), 1)
    assert.equal(h.calls.length, 1)
    assert.ok(h.calls[0].text.includes(continuedRun.id))
    assert.ok(h.calls[0].text.includes('second terminal'))
    assert.equal(h.calls[0].text.includes('first terminal'), false)
    const confirmed = entriesOfType(h.launcher, 'completion').find((entry) => entry.status === 'sent')
    h.launcher.noteNotificationConfirmed('sess', confirmed.messageId, NOTIFICATION_SOURCE_KINDS.completion)

    // suppress a sent (unconfirmed) item too; reload must not deliver it again
    const late = h.start('suppress after sent')
    await h.finish('suppress after sent', { status: 'completed', finalText: 'late answer' })
    h.fireCompletionWindow()
    assert.equal(h.calls.length, 2)
    const lateEntry = entriesOfType(h.launcher, 'completion').find((entry) => entry.status === 'sent')
    assert.ok(lateEntry)
    h.launcher.suppressCompletion(late)
    assert.equal(h.launcher.outbox.get(lateEntry.key).status, 'superseded')
    assert.equal(h.launcher.outbox.get(lateEntry.key).messageId, '')

    const reloadCalls = []
    const reloaded = new Launcher({
      monitor: { sessionCwd: () => h.dir },
      now: () => h.clock.value,
      store: new LedgerStore(h.file, { now: () => h.clock.value }),
      runs: {},
      notifyCompletion: completionNotifier(reloadCalls),
    })
    try {
      await reloaded.reconcileOutbox({ force: true })
      assert.equal(reloadCalls.length, 0, 'suppressed terminal notices stay suppressed after reload')
    } finally {
      reloaded.stop()
    }
  } finally {
    h.cleanup()
  }
})

test('consuming one run from a sent multi-run merged completion preserves the other run through discard/dispose and re-delivers only the remaining run', async () => {
  for (const trigger of ['discard', 'dispose']) {
    const h = makeCompletionHarness()
    try {
      const first = h.start(`${trigger} first`)
      const second = h.start(`${trigger} second`)
      await h.finish(`${trigger} first`, { status: 'completed', finalText: `${trigger} first body` })
      await h.finish(`${trigger} second`, { status: 'completed', finalText: `${trigger} second body` })
      assert.equal(h.fireCompletionWindow(), 1)
      assert.equal(h.calls.length, 1)
      assert.match(h.calls[0].text, /2 个后台运行/)
      assert.ok(h.calls[0].text.includes(first.id))
      assert.ok(h.calls[0].text.includes(second.id))
      let entry = entriesOfType(h.launcher, 'completion')[0]
      assert.equal(entry.status, 'sent')
      assert.deepEqual(entry.runIds, [first.id, second.id])
      const originalMessageId = entry.messageId
      assert.equal(originalMessageId, h.calls[0].options.messageId)

      // waitRuns consumes only run1; the already-sent multi-run message remains a single accepted batch for run2.
      const waited = await h.launcher.waitRuns([first.id], 'sess', { timeoutMs: 100 })
      assert.equal(waited.allDone, true)
      assert.equal(waited.runs[0].status, 'done')
      entry = entriesOfType(h.launcher, 'completion')[0]
      assert.equal(entry.status, 'sent', 'consuming one run must not supersede the whole sent batch')
      assert.equal(entry.messageId, originalMessageId, 'confirmation lifecycle of the accepted batch is preserved')
      assert.deepEqual(entry.runIds, [first.id, second.id])
      assert.deepEqual(entry.suppressedRunIds, [first.id])
      let stored = readLedger(h.file).outbox[0]
      assert.equal(stored.status, 'sent')
      assert.equal(stored.messageId, originalMessageId)
      assert.deepEqual(stored.runIds, [first.id, second.id])
      assert.deepEqual(stored.suppressedRunIds, [first.id])

      if (trigger === 'discard') {
        assert.equal(h.launcher.noteNotificationDiscarded('sess', originalMessageId, NOTIFICATION_SOURCE_KINDS.completion), true)
      } else {
        assert.equal(h.launcher.noteAgentDisposed('sess'), true)
      }
      entry = entriesOfType(h.launcher, 'completion')[0]
      assert.equal(entry.status, 'pending', 'discarded/disposed accepted batch becomes retryable for the remaining run')
      assert.equal(entry.messageId, '')
      assert.equal(entry.runId, second.id)
      assert.deepEqual(entry.runIds, [second.id], 'consumed run1 is removed when the retry batch is rebuilt')
      assert.deepEqual(entry.suppressedRunIds, [])
      assert.equal(entry.lastError, trigger === 'discard' ? 'message_discarded' : 'agent_disposed')
      assert.equal(entry.attempts, 1)
      assert.equal(entry.nextAttemptAt, h.clock.value + OUTBOX_RETRY_BASE_MS)
      assert.equal(h.fake.pendingTimeouts(OUTBOX_RETRY_BASE_MS).length, 1)
      stored = readLedger(h.file).outbox[0]
      assert.equal(stored.status, 'pending')
      assert.deepEqual(stored.runIds, [second.id])
      assert.equal(h.launcher.noteNotificationConfirmed('sess', originalMessageId, NOTIFICATION_SOURCE_KINDS.completion), false, 'old consumed id cannot confirm the rebuilt attempt')

      h.clock.value += OUTBOX_RETRY_BASE_MS
      assert.equal(h.fake.fireWhere((handle) => handle.ms === OUTBOX_RETRY_BASE_MS), 1)
      assert.equal(h.calls.length, 2)
      const retryText = h.calls[1].text
      assert.ok(retryText.includes(second.id), 'run2 is re-delivered and never lost')
      assert.ok(retryText.includes(`${trigger} second body`))
      assert.equal(retryText.includes(first.id), false, 'consumed run1 is omitted from the rebuilt notice')
      assert.equal(retryText.includes(`${trigger} first body`), false)
      entry = entriesOfType(h.launcher, 'completion')[0]
      assert.equal(entry.status, 'sent')
      assert.equal(entry.attempts, 2)
      assert.notEqual(entry.messageId, originalMessageId, 'retry uses a fresh message id')
      assert.deepEqual(entry.runIds, [second.id])
      assert.equal(h.launcher.noteNotificationConfirmed('sess', entry.messageId, NOTIFICATION_SOURCE_KINDS.completion), true)
      assert.equal(entry.status, 'delivered')
      stored = readLedger(h.file).outbox[0]
      assert.equal(stored.status, 'delivered')
      assert.equal(stored.messageId, entry.messageId)
      assert.deepEqual(stored.runIds, [second.id])
    } finally {
      h.cleanup()
    }
  }
})

test('reloading a sent multi-run batch consumed run1 retries only the remaining run with consistent ledger runIds', async () => {
  const h = makeCompletionHarness()
  let reloaded = null
  try {
    const first = h.start('reload suppressed first')
    const second = h.start('reload suppressed second')
    await h.finish('reload suppressed first', { status: 'completed', finalText: 'reload first body' })
    await h.finish('reload suppressed second', { status: 'completed', finalText: 'reload second body' })
    assert.equal(h.fireCompletionWindow(), 1)
    let entry = entriesOfType(h.launcher, 'completion')[0]
    assert.equal(entry.status, 'sent')
    const originalId = entry.messageId
    await h.launcher.waitRuns([first.id], 'sess', { timeoutMs: 100 })
    entry = entriesOfType(h.launcher, 'completion')[0]
    assert.equal(entry.status, 'sent')
    assert.deepEqual(entry.suppressedRunIds, [first.id])
    // Simulate host unload with the accepted batch still unconfirmed; ledger keeps sent + suppressedRunIds.
    h.launcher.stop()
    assert.equal(readLedger(h.file).outbox[0].status, 'sent')
    assert.deepEqual(readLedger(h.file).outbox[0].suppressedRunIds, [first.id])

    const retryCalls = []
    reloaded = new Launcher({
      monitor: { sessionCwd: () => h.dir },
      now: () => h.clock.value + 5000,
      store: new LedgerStore(h.file, { now: () => h.clock.value + 5000 }),
      runners: { codex: () => { throw new Error('must not rerun') } },
      notifyCompletion: completionNotifier(retryCalls),
      sessionEventsReader: async () => [],
    })
    const loaded = reloaded.outbox.get(readLedger(h.file).outbox[0].key)
    assert.equal(loaded.status, 'pending')
    assert.equal(loaded.lastError, 'unconfirmed_on_reload')
    assert.equal(loaded.messageId, originalId)
    const result = await reloaded.reconcileOutbox({ force: true })
    assert.equal(result.delivered, 0)
    assert.equal(retryCalls.length, 1)
    assert.ok(retryCalls[0].text.includes(second.id))
    assert.ok(retryCalls[0].text.includes('reload second body'))
    assert.equal(retryCalls[0].text.includes(first.id), false)
    assert.equal(retryCalls[0].text.includes('reload first body'), false)
    entry = reloaded.outbox.get(loaded.key)
    assert.equal(entry.status, 'sent')
    assert.equal(entry.attempts, 2)
    assert.notEqual(entry.messageId, originalId)
    assert.deepEqual(entry.runIds, [second.id])
    assert.equal(entry.runId, second.id)
    assert.equal((entry.suppressedRunIds || []).length, 0, 'consumed run suppression is collapsed when the retry batch is rebuilt')
    const stored = readLedger(h.file).outbox[0]
    assert.equal(stored.status, 'sent')
    assert.deepEqual(stored.runIds, [second.id])
    assert.equal(stored.suppressedRunIds ?? undefined, undefined)
    assert.equal(stored.messageId, entry.messageId)
    assert.equal(reloaded.noteNotificationConfirmed('sess', entry.messageId, NOTIFICATION_SOURCE_KINDS.completion), true)
    assert.equal(readLedger(h.file).outbox[0].status, 'delivered')
    assert.deepEqual(readLedger(h.file).outbox[0].runIds, [second.id])
  } finally {
    try { reloaded?.stop() } catch { /* ignore */ }
    h.cleanup()
  }
})

test('discarded and disposed notifications are requeued with a fresh message id and wait for the new confirmation', async () => {
  const h = makeCompletionHarness()
  try {
    const run = h.start('discard me')
    await h.finish('discard me', { status: 'completed', finalText: 'discarded answer' })
    h.fireCompletionWindow()
    let entry = entriesOfType(h.launcher, 'completion')[0]
    assert.equal(entry.status, 'sent')
    const firstId = entry.messageId
    assert.equal(h.calls.length, 1)
    assert.equal(h.launcher.noteNotificationDiscarded('sess', firstId, NOTIFICATION_SOURCE_KINDS.completion), true)
    entry = entriesOfType(h.launcher, 'completion')[0]
    assert.equal(entry.status, 'pending')
    assert.equal(entry.messageId, '')
    assert.equal(entry.lastError, 'message_discarded')
    assert.equal(entry.attempts, 1)
    assert.equal(entry.nextAttemptAt, h.clock.value + OUTBOX_RETRY_BASE_MS)
    assert.equal(h.fake.pendingTimeouts(OUTBOX_RETRY_BASE_MS).length, 1)

    h.clock.value += OUTBOX_RETRY_BASE_MS
    h.fake.fireWhere((handle) => handle.ms === OUTBOX_RETRY_BASE_MS)
    entry = entriesOfType(h.launcher, 'completion')[0]
    assert.equal(entry.status, 'sent')
    assert.equal(entry.attempts, 2)
    assert.notEqual(entry.messageId, firstId, 'a retry generates a new independent message id')
    assert.equal(h.calls.length, 2)
    assert.equal(h.launcher.noteNotificationConfirmed('sess', firstId, NOTIFICATION_SOURCE_KINDS.completion), false, 'old discarded id is ignored')
    assert.equal(entry.status, 'sent')

    // agent disposed requeues the live sent item; it is retried only on the next attempt/availability
    assert.equal(h.launcher.noteAgentDisposed('sess'), true)
    entry = entriesOfType(h.launcher, 'completion')[0]
    assert.equal(entry.status, 'pending')
    assert.equal(entry.messageId, '')
    assert.equal(entry.lastError, 'agent_disposed')
    assert.equal(entry.nextAttemptAt, h.clock.value + OUTBOX_RETRY_BASE_MS * 2)
    h.clock.value += OUTBOX_RETRY_BASE_MS * 2
    h.fake.fireWhere((handle) => handle.ms === OUTBOX_RETRY_BASE_MS * 2)
    entry = entriesOfType(h.launcher, 'completion')[0]
    assert.equal(entry.status, 'sent')
    assert.equal(entry.attempts, 3)
    const thirdId = entry.messageId
    assert.notEqual(thirdId, firstId)
    assert.equal(h.calls.length, 3)
    assert.equal(h.launcher.noteNotificationConfirmed('sess', thirdId, NOTIFICATION_SOURCE_KINDS.completion), true)
    assert.equal(entriesOfType(h.launcher, 'completion')[0].status, 'delivered')
    assert.equal(readLedger(h.file).outbox[0].status, 'delivered')
    assert.equal(run.id, readLedger(h.file).runs[0].id)
    assert.equal(run.status, 'done')
  } finally {
    h.cleanup()
  }
})

test('reload reconciles unconfirmed sent completions through read-only session events and retries when reconciliation is unavailable', async () => {
  const dir = tempDir()
  try {
    const buildSent = async (name) => {
      const file = path.join(dir, name, 'ledger.json')
      const clock = { value: 50000 }
      const fake = createFakeTimers()
      const runner = makeRunner()
      const calls = []
      const launcher = new Launcher({
        monitor: { sessionCwd: () => dir },
        config: { launchTimeoutMs: 1800000 },
        now: () => clock.value,
        timers: fake.timers,
        store: new LedgerStore(file, { now: () => clock.value }),
        runners: { codex: runner.runner },
        notifyCompletion: completionNotifier(calls),
      })
      const run = launcher.startBackground({
        sessionId: 'sess', harness: 'codex', model: 'gpt-5', effort: 'high', permission: 'readonly', prompt: name,
      }, { cwd: dir })
      runner.resolve(name, { status: 'completed', finalText: 'done ' + name })
      await flush()
      await flush()
      fake.fireWhere((handle) => handle.ms === COMPLETION_BATCH_MS)
      const entry = entriesOfType(launcher, 'completion')[0]
      assert.equal(entry.status, 'sent')
      const messageId = entry.messageId
      assert.equal(calls.length, 1)
      // Simulate a host crash without graceful stop: leave the file with a sent item and stop timers only.
      launcher.stop()
      assert.equal(readLedger(file).outbox[0].status, 'sent')
      return { file, run, messageId, entryKey: entry.key }
    }

    const confirmed = await buildSent('confirmed')
    const reconcileCalls = []
    const readerCalls = []
    const recovered = new Launcher({
      monitor: { sessionCwd: () => dir },
      now: () => 90000,
      store: new LedgerStore(confirmed.file, { now: () => 90000 }),
      runners: { codex: () => { throw new Error('must not rerun') } },
      notifyCompletion: completionNotifier(reconcileCalls),
      sessionEventsReader: async (sessionId) => {
        readerCalls.push(sessionId)
        return [
          { type: 'assistant/message', data: { id: 'other' } },
          { type: 'user/message', data: { id: 'wrong-id', source: { kind: NOTIFICATION_SOURCE_KINDS.completion } } },
          { type: 'user/message', data: { id: confirmed.messageId, source: { kind: NOTIFICATION_SOURCE_KINDS.completion } } },
        ]
      },
    })
    try {
      assert.equal(recovered.outbox.get(confirmed.entryKey).status, 'pending', 'loaded sent items await reconciliation')
      assert.equal(recovered.outbox.get(confirmed.entryKey).messageId, confirmed.messageId)
      const result = await recovered.reconcileOutbox({ force: true })
      assert.equal(result.delivered, 1)
      assert.equal(recovered.outbox.get(confirmed.entryKey).status, 'delivered')
      assert.equal(recovered.outbox.get(confirmed.entryKey).deliveredAt, 90000)
      assert.equal(reconcileCalls.length, 0, 'confirmed event prevents a duplicate resend')
      assert.deepEqual(readerCalls, ['sess'])
      assert.equal(readLedger(confirmed.file).outbox[0].status, 'delivered')
    } finally {
      recovered.stop()
    }

    const unavailable = await buildSent('unavailable')
    const retryCalls = []
    const diagnostics = []
    const retrying = new Launcher({
      monitor: { sessionCwd: () => dir },
      now: () => 91000,
      store: new LedgerStore(unavailable.file, { now: () => 91000 }),
      notifyCompletion: completionNotifier(retryCalls),
      sessionEventsReader: async () => { throw new Error('session log unreadable') },
    })
    const origDiag = retrying.diag.bind(retrying)
    retrying.diag = (line) => { diagnostics.push(String(line)); origDiag(line) }
    try {
      const result = await retrying.reconcileOutbox({ force: true })
      assert.equal(result.delivered, 0)
      const entry = retrying.outbox.get(unavailable.entryKey)
      assert.equal(entry.status, 'sent')
      assert.equal(entry.attempts, 2, 'fallback retry increments attempts')
      assert.notEqual(entry.messageId, unavailable.messageId, 'new attempt uses a new message id')
      assert.equal(retryCalls.length, 1)
      assert.ok(diagnostics.some((line) => line.includes('outbox reconcile') && line.includes('session log unreadable')))
      assert.equal(entry.deliveredAt, null, 'unreadable history is never treated as delivered')
      assert.equal(readLedger(unavailable.file).outbox[0].status, 'sent')
      assert.equal(readLedger(unavailable.file).outbox[0].attempts, 2)
      assert.equal(retrying.noteNotificationConfirmed('sess', entry.messageId, NOTIFICATION_SOURCE_KINDS.completion), true)
      assert.equal(retrying.outbox.get(unavailable.entryKey).status, 'delivered')
    } finally {
      retrying.stop()
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('legacy injected notifiers returning undefined or a Promise keep their old delivered semantics with a persistent store', async () => {
  for (const mode of ['undefined', 'promise']) {
    const calls = []
    const h = makeCompletionHarness(completionNotifier(calls, { mode }))
    try {
      const run = h.start('legacy ' + mode)
      await h.finish('legacy ' + mode, { status: 'completed', finalText: 'legacy answer' })
      h.fireCompletionWindow()
      if (mode === 'promise') await flush()
      const entry = entriesOfType(h.launcher, 'completion')[0]
      assert.equal(entry.status, 'delivered', mode + ': legacy notifier success marks delivered without event confirmation')
      assert.equal(entry.deliveredAt, h.clock.value)
      assert.equal(h.calls.length, 1)
      assert.equal(h.fake.pendingTimeouts().length, 0, 'legacy success schedules no confirmation/retry timer')
      assert.equal(readLedger(h.file).outbox[0].status, 'delivered')
      assert.equal(run.id, readLedger(h.file).runs[0].id)
    } finally {
      h.cleanup()
    }
  }
})

test('500ms completion merge window is sealed against forced reconciliation and finalized batches never absorb later runs', async () => {
  const h = makeCompletionHarness()
  try {
    const first = h.start('force window first')
    await h.finish('force window first', { status: 'completed', finalText: 'first merged body' })
    let entries = entriesOfType(h.launcher, 'completion')
    assert.equal(entries.length, 1)
    const firstKey = entries[0].key
    assert.equal(h.calls.length, 0)

    // Reconciliation/created/force in the middle of the 500ms window must not send or finalize the open batch early.
    await h.launcher.reconcileOutbox({ force: true })
    await h.launcher.noteAgentAvailable('sess')
    h.launcher.processPendingOutbox({ force: true })
    await h.launcher.retryOutbox({ force: true })
    await flush()
    assert.equal(h.calls.length, 0, 'forced paths leave an open completion batch for its merge timer')
    entries = entriesOfType(h.launcher, 'completion')
    assert.equal(entries.length, 1)
    assert.equal(entries[0].status, 'pending')
    assert.equal(entries[0].attempts, 0)
    assert.deepEqual(entries[0].runIds, [first.id])
    assert.equal(h.fake.pendingTimeouts(COMPLETION_BATCH_MS).length, 1)

    const second = h.start('force window second')
    await h.finish('force window second', { status: 'completed', finalText: 'second merged body' })
    entries = entriesOfType(h.launcher, 'completion')
    assert.equal(entries.length, 1)
    assert.equal(entries[0].key, firstKey)
    assert.equal(entries[0].status, 'pending')
    assert.equal(entries[0].attempts, 0)
    assert.deepEqual(entries[0].runIds, [first.id, second.id])
    assert.deepEqual(readLedger(h.file).outbox[0].runIds, [first.id, second.id])
    assert.equal(readLedger(h.file).outbox[0].status, 'pending')

    assert.equal(h.fireCompletionWindow(), 1)
    assert.equal(h.calls.length, 1)
    const text = h.calls[0].text
    assert.match(text, /2 个后台运行/)
    assert.ok(text.includes(first.id))
    assert.ok(text.includes(second.id))
    assert.ok(text.includes('first merged body'))
    assert.ok(text.includes('second merged body'))
    entries = entriesOfType(h.launcher, 'completion')
    assert.equal(entries.length, 1)
    assert.equal(entries[0].status, 'sent')
    assert.equal(entries[0].attempts, 1)
    assert.deepEqual(entries[0].runIds, [first.id, second.id])
    assert.equal(entries[0].messageId, h.calls[0].options.messageId)
    assert.deepEqual(readLedger(h.file).outbox[0].runIds, [first.id, second.id])
    assert.equal(h.launcher.noteNotificationConfirmed('sess', entries[0].messageId, NOTIFICATION_SOURCE_KINDS.completion), true)
    assert.equal(entries[0].status, 'delivered')

    // Once the first batch is finalized, later terminal runs must start a new batch/entry instead of mutating it.
    const third = h.start('force window third')
    await h.finish('force window third', { status: 'completed', finalText: 'third body' })
    await h.launcher.reconcileOutbox({ force: true })
    await flush()
    assert.equal(h.calls.length, 1, 'the new batch is also sealed until its own 500ms timer')
    const fourth = h.start('force window fourth')
    await h.finish('force window fourth', { status: 'completed', finalText: 'fourth body' })
    entries = entriesOfType(h.launcher, 'completion')
    assert.equal(entries.length, 2)
    const oldBatch = entries.find((entry) => entry.key === firstKey)
    assert.equal(oldBatch.status, 'delivered')
    assert.deepEqual(oldBatch.runIds, [first.id, second.id], 'finalized first batch is untouched by later runs')
    const nextBatch = entries.find((entry) => entry.key !== firstKey)
    assert.equal(nextBatch.status, 'pending')
    assert.deepEqual(nextBatch.runIds, [third.id, fourth.id])
    assert.equal(h.fireCompletionWindow(), 1)
    assert.equal(h.calls.length, 2)
    assert.match(h.calls[1].text, /2 个后台运行/)
    assert.ok(h.calls[1].text.includes(third.id))
    assert.ok(h.calls[1].text.includes(fourth.id))
    assert.equal(h.calls[1].text.includes(first.id), false)
    assert.equal(h.calls[1].text.includes(second.id), false)
    assert.equal(nextBatch.messageId, h.calls[1].options.messageId)
    assert.equal(h.launcher.noteNotificationConfirmed('sess', nextBatch.messageId, NOTIFICATION_SOURCE_KINDS.completion), true)
    assert.equal(readLedger(h.file).outbox.find((entry) => entry.key === nextBatch.key).status, 'delivered')
    assert.deepEqual(readLedger(h.file).outbox.find((entry) => entry.key === nextBatch.key).runIds, [third.id, fourth.id])
  } finally {
    h.cleanup()
  }
})

test('stale async acknowledgements and rejections from invalidated attempts are ignored after discard requeue and only the new attempt settles', async () => {
  // Scenario 1: explicit ack for attempt 1 arrives after discard requeued and attempt 2 started.
  {
    const pending = []
    const notifier = (sessionId, text, options = {}) => {
      const entry = { ...deferred(), sessionId, text, messageId: options.messageId }
      pending.push(entry)
      return entry.promise
    }
    const h = makeCompletionHarness(notifier)
    try {
      const run = h.start('async stale ack')
      await h.finish('async stale ack', { status: 'completed', finalText: 'async answer' })
      h.fireCompletionWindow()
      await flush()
      let outboxEntry = entriesOfType(h.launcher, 'completion')[0]
      assert.equal(h.calls.length, 1)
      assert.equal(pending.length, 1)
      assert.equal(outboxEntry.status, 'pending')
      assert.equal(outboxEntry.attempts, 1)
      assert.equal(h.launcher.outboxInFlight.has(outboxEntry.key), true)
      const firstId = outboxEntry.messageId
      assert.equal(pending[0].messageId, firstId)

      assert.equal(h.launcher.noteNotificationDiscarded('sess', firstId, NOTIFICATION_SOURCE_KINDS.completion), true)
      outboxEntry = entriesOfType(h.launcher, 'completion')[0]
      assert.equal(outboxEntry.status, 'pending')
      assert.equal(outboxEntry.messageId, '')
      assert.equal(outboxEntry.lastError, 'message_discarded')
      assert.equal(h.launcher.outboxInFlight.has(outboxEntry.key), false, 'discard invalidates the old attempt token')
      h.clock.value += OUTBOX_RETRY_BASE_MS
      assert.equal(h.fake.fireWhere((handle) => handle.ms === OUTBOX_RETRY_BASE_MS), 1)
      await flush()
      assert.equal(h.calls.length, 2)
      assert.equal(pending.length, 2)
      const secondId = outboxEntry.messageId
      assert.equal(outboxEntry.attempts, 2)
      assert.notEqual(secondId, firstId)
      assert.equal(pending[1].messageId, secondId)

      // Late explicit ack from attempt 1 must be completely ignored.
      pending[0].resolve({ ok: true, messageId: firstId, kind: NOTIFICATION_SOURCE_KINDS.completion })
      await flush()
      await flush()
      outboxEntry = entriesOfType(h.launcher, 'completion')[0]
      assert.equal(outboxEntry.status, 'pending', 'stale ack cannot move the entry to sent')
      assert.equal(outboxEntry.messageId, secondId)
      assert.equal(outboxEntry.attempts, 2)
      assert.equal(h.launcher.outboxInFlight.has(outboxEntry.key), true, 'stale callback cannot clear the current in-flight token')
      assert.equal(readLedger(h.file).outbox[0].status, 'pending')
      assert.equal(readLedger(h.file).outbox[0].messageId, secondId)

      pending[1].resolve({ ok: true, messageId: secondId, kind: NOTIFICATION_SOURCE_KINDS.completion })
      await flush()
      await flush()
      outboxEntry = entriesOfType(h.launcher, 'completion')[0]
      assert.equal(outboxEntry.status, 'sent')
      assert.equal(outboxEntry.messageId, secondId)
      assert.equal(outboxEntry.attempts, 2)
      assert.equal(h.launcher.noteNotificationConfirmed('sess', secondId, NOTIFICATION_SOURCE_KINDS.completion), true)
      assert.equal(h.launcher.noteNotificationConfirmed('sess', firstId, NOTIFICATION_SOURCE_KINDS.completion), false)
      assert.equal(outboxEntry.status, 'delivered')
      assert.equal(outboxEntry.attempts, 2)
      assert.equal(readLedger(h.file).outbox[0].status, 'delivered')
      assert.equal(readLedger(h.file).outbox[0].messageId, secondId)
      assert.equal(run.id, readLedger(h.file).runs[0].id)
    } finally {
      h.cleanup()
    }
  }

  // Scenario 2: late rejection from a disposed/requeued attempt must not overwrite the new attempt.
  {
    const pending = []
    const notifier = (sessionId, text, options = {}) => {
      const entry = { ...deferred(), sessionId, text, messageId: options.messageId }
      pending.push(entry)
      return entry.promise
    }
    const h = makeCompletionHarness(notifier)
    try {
      h.start('async stale reject')
      await h.finish('async stale reject', { status: 'completed', finalText: 'reject answer' })
      h.fireCompletionWindow()
      await flush()
      let outboxEntry = entriesOfType(h.launcher, 'completion')[0]
      const firstId = outboxEntry.messageId
      assert.equal(h.launcher.noteAgentDisposed('sess'), true)
      outboxEntry = entriesOfType(h.launcher, 'completion')[0]
      assert.equal(outboxEntry.status, 'pending')
      assert.equal(outboxEntry.lastError, 'agent_disposed')
      h.clock.value += OUTBOX_RETRY_BASE_MS
      assert.equal(h.fake.fireWhere((handle) => handle.ms === OUTBOX_RETRY_BASE_MS), 1)
      await flush()
      assert.equal(pending.length, 2)
      const secondId = outboxEntry.messageId
      assert.equal(outboxEntry.attempts, 2)
      assert.notEqual(secondId, firstId)

      pending[0].reject(new Error('LATE_REJECT_SECRET_TEXT'))
      await flush()
      await flush()
      outboxEntry = entriesOfType(h.launcher, 'completion')[0]
      assert.equal(outboxEntry.status, 'pending')
      assert.equal(outboxEntry.messageId, secondId)
      assert.equal(outboxEntry.attempts, 2)
      assert.equal(outboxEntry.lastError, '')
      assert.equal(h.launcher.outboxInFlight.has(outboxEntry.key), true)
      assert.equal(h.fake.pendingTimeouts(OUTBOX_RETRY_BASE_MS).length, 0, 'late reject schedules no extra retry')
      assert.equal(fs.readFileSync(h.file, 'utf8').includes('LATE_REJECT_SECRET_TEXT'), false)

      pending[1].resolve({ ok: true, messageId: secondId, kind: NOTIFICATION_SOURCE_KINDS.completion })
      await flush()
      await flush()
      outboxEntry = entriesOfType(h.launcher, 'completion')[0]
      assert.equal(outboxEntry.status, 'sent')
      assert.equal(h.launcher.noteNotificationConfirmed('sess', secondId, NOTIFICATION_SOURCE_KINDS.completion), true)
      assert.equal(outboxEntry.status, 'delivered')
      assert.equal(outboxEntry.attempts, 2)
    } finally {
      h.cleanup()
    }
  }

  // Scenario 3: legacy late undefined resolution must not mark the requeued entry delivered; only the new attempt can.
  {
    const pending = []
    const notifier = (sessionId, text, options = {}) => {
      const entry = { ...deferred(), sessionId, text, messageId: options.messageId }
      pending.push(entry)
      return entry.promise
    }
    const h = makeCompletionHarness(notifier)
    try {
      h.start('async stale legacy')
      await h.finish('async stale legacy', { status: 'completed', finalText: 'legacy answer' })
      h.fireCompletionWindow()
      await flush()
      let outboxEntry = entriesOfType(h.launcher, 'completion')[0]
      const firstId = outboxEntry.messageId
      assert.equal(h.launcher.noteNotificationDiscarded('sess', firstId, NOTIFICATION_SOURCE_KINDS.completion), true)
      h.clock.value += OUTBOX_RETRY_BASE_MS
      h.fake.fireWhere((handle) => handle.ms === OUTBOX_RETRY_BASE_MS)
      await flush()
      assert.equal(pending.length, 2)
      const secondId = outboxEntry.messageId
      pending[0].resolve(undefined)
      await flush()
      await flush()
      outboxEntry = entriesOfType(h.launcher, 'completion')[0]
      assert.equal(outboxEntry.status, 'pending', 'late legacy resolution is ignored')
      assert.equal(outboxEntry.messageId, secondId)
      assert.equal(outboxEntry.attempts, 2)
      pending[1].resolve(undefined)
      await flush()
      await flush()
      outboxEntry = entriesOfType(h.launcher, 'completion')[0]
      assert.equal(outboxEntry.status, 'delivered', 'current legacy attempt still delivers under compatibility semantics')
      assert.equal(outboxEntry.attempts, 2)
      assert.equal(h.launcher.outboxInFlight.size, 0)
      assert.equal(readLedger(h.file).outbox[0].status, 'delivered')
    } finally {
      h.cleanup()
    }
  }
})

test('a watchdog warning code appearing while an async notice is in flight is queued after the old ack without marking unsent codes notified', async () => {
  const dir = tempDir()
  const file = path.join(dir, 'subagent-monitor', 'ledger.json')
  const clock = { value: 100000 }
  const fake = createFakeTimers()
  const runner = makeRunner()
  const calls = []
  const pendingNotices = []
  const launcher = new Launcher({
    monitor: { sessionCwd: () => dir, snapshot: () => emptySnapshot(clock.value) },
    config: {
      launchTimeoutMs: 1800000,
      stallWarnAfterMs: 30000,
      watchdogIntervalMs: 5000,
      loopWarnRepeats: 5,
      warningAutoStopAfterMs: 60000,
    },
    now: () => clock.value,
    timers: fake.timers,
    store: new LedgerStore(file, { now: () => clock.value }),
    runners: { codex: runner.runner },
    notify: (run, warnings, text, options = {}) => {
      calls.push({ runId: run.id, warnings: warnings.map((warning) => warning.code), text, messageId: options.messageId })
      const entry = { ...deferred(), messageId: options.messageId }
      pendingNotices.push(entry)
      return entry.promise
    },
  })
  try {
    const run = launcher.startBackground({
      sessionId: 'sess', harness: 'codex', model: 'gpt-5', effort: 'high', permission: 'readonly', prompt: 'watchdog async code',
    }, { cwd: dir })
    runner.calls.get('watchdog async code').options.onStart('thread-warn-async')
    clock.value += 60001
    launcher.checkWatchdog()
    let entries = entriesOfType(launcher, 'watchdog')
    assert.equal(entries.length, 1)
    const first = entries[0]
    assert.equal(first.status, 'pending')
    assert.equal(first.attempts, 1)
    assert.deepEqual(first.codes, ['stalled'])
    assert.equal(calls.length, 1)
    assert.equal(pendingNotices.length, 1)
    assert.equal(launcher.outboxInFlight.has(first.key), true)
    const firstId = first.messageId
    assert.equal(pendingNotices[0].messageId, firstId)
    assert.match(calls[0].text, /疑似卡住/)
    assert.equal(calls[0].text.includes('疑似死循环'), false)

    // A second warning code appears while the first notice attempt is still waiting for its async ack.
    run.observedSteps = [{
      kind: 'tool_call',
      tools: Array.from({ length: 5 }, () => ({ name: 'shell', args: 'same-command', status: 'done' })),
    }]
    launcher.checkWatchdog()
    assert.equal(run.warnings.some((warning) => warning.code === 'possibleLoop'), true)
    entries = entriesOfType(launcher, 'watchdog')
    assert.equal(entries.length, 1, 'in-flight notice must not be mutated with a new code')
    assert.deepEqual(entries[0].codes, ['stalled'])
    assert.equal(entries[0].status, 'pending')
    assert.equal(calls.length, 1)
    assert.equal(pendingNotices.length, 1)

    // Resolving the old ack queues a separate notice for the uncovered code, not marking it notified yet.
    pendingNotices[0].resolve({ ok: true, messageId: firstId, kind: NOTIFICATION_SOURCE_KINDS.watchdog })
    await flush()
    await flush()
    entries = entriesOfType(launcher, 'watchdog')
    assert.equal(entries.length, 2)
    const second = entries.find((entry) => entry.key !== first.key)
    assert.ok(second)
    assert.equal(first.status, 'sent')
    assert.equal(first.messageId, firstId)
    assert.deepEqual(first.codes, ['stalled'])
    assert.equal(second.status, 'pending')
    assert.equal(second.attempts, 1)
    assert.deepEqual(second.codes, ['possibleLoop'])
    assert.equal(calls.length, 2)
    assert.equal(calls[1].messageId, second.messageId)
    assert.match(calls[1].text, /疑似死循环/)
    assert.equal(calls[1].text.includes('疑似卡住'), false, 'already-sent warning code is not repeated in the follow-up notice')
    assert.equal(pendingNotices.length, 2)
    assert.equal(pendingNotices[1].messageId, second.messageId)
    assert.equal(run.notifiedWarningCodes.has('stalled'), false)
    assert.equal(run.notifiedWarningCodes.has('possibleLoop'), false)

    // Confirming the first notice marks only the codes that were actually sent in it.
    assert.equal(launcher.noteNotificationConfirmed('sess', firstId, NOTIFICATION_SOURCE_KINDS.watchdog), true)
    assert.equal(first.status, 'delivered')
    assert.equal(run.notifiedWarningCodes.has('stalled'), true)
    assert.equal(run.notifiedWarningCodes.has('possibleLoop'), false, 'unsent in-flight code is never marked notified by the old ack/confirmation')
    assert.equal(calls.length, 2, 'no duplicate notice for the already-covered code')

    pendingNotices[1].resolve({ ok: true, messageId: second.messageId, kind: NOTIFICATION_SOURCE_KINDS.watchdog })
    await flush()
    await flush()
    assert.equal(second.status, 'sent')
    assert.equal(calls.length, 2)
    assert.equal(launcher.noteNotificationConfirmed('sess', second.messageId, NOTIFICATION_SOURCE_KINDS.watchdog), true)
    assert.equal(second.status, 'delivered')
    assert.equal(run.notifiedWarningCodes.has('stalled'), true)
    assert.equal(run.notifiedWarningCodes.has('possibleLoop'), true)
    assert.equal(run.pendingWarningCodes.size, 0)
    launcher.checkWatchdog()
    assert.equal(calls.length, 2, 'both codes are deduplicated after confirmed delivery')
    assert.equal(entriesOfType(launcher, 'watchdog').filter((entry) => entry.status === 'pending' || entry.status === 'sent').length, 0)
    assert.equal(launcher.outboxInFlight.size, 0)
    const stored = readLedger(file).outbox.filter((entry) => entry.type === 'watchdog')
    assert.equal(stored.length, 2)
    assert.equal(stored.every((entry) => entry.status === 'delivered'), true)
  } finally {
    launcher.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('persisted outbox lastError uses only fixed safe categories and never raw notifier text or secrets', async () => {
  const secretMarker = 'SECRET_NOTIFIER_BODY_98765'
  let mode = 'secret'
  const notifier = (sessionId, text, options = {}) => {
    if (mode === 'secret') throw new Error(secretMarker + ' ' + text.slice(0, 80))
    const error = new Error('SECRET_FOLLOWUP_RAW_43210 ' + text.slice(0, 40))
    error.code = 'followup_unavailable'
    throw error
  }
  const h = makeCompletionHarness(notifier)
  try {
    h.start('safe error category')
    await h.finish('safe error category', { status: 'completed', finalText: 'safe answer body' })
    h.fireCompletionWindow()
    let entry = entriesOfType(h.launcher, 'completion')[0]
    assert.equal(entry.status, 'pending')
    assert.equal(entry.attempts, 1)
    assert.equal(entry.lastError, 'notifier_failed', 'arbitrary exception text is reduced to a fixed category')
    assert.equal(entry.lastError.includes(secretMarker), false)
    assert.ok(entry.nextAttemptAt > h.clock.value)
    assert.ok(h.launcher.diagnostics.some((line) => line.includes(secretMarker)), 'raw notifier detail may exist only in bounded in-memory diagnostics')
    let rawFile = fs.readFileSync(h.file, 'utf8')
    assert.equal(rawFile.includes(secretMarker), false)
    assert.equal(rawFile.includes('SECRET_FOLLOWUP_RAW_43210'), false)
    let stored = readLedger(h.file).outbox[0]
    assert.equal(stored.lastError, 'notifier_failed')
    assert.equal(stored.attempts, 1)

    mode = 'controlled'
    h.clock.value += OUTBOX_RETRY_BASE_MS
    assert.equal(h.fake.fireWhere((handle) => handle.ms === OUTBOX_RETRY_BASE_MS), 1)
    entry = entriesOfType(h.launcher, 'completion')[0]
    assert.equal(entry.attempts, 2)
    assert.equal(entry.lastError, 'followup_unavailable', 'controlled error code maps to its whitelisted category')
    rawFile = fs.readFileSync(h.file, 'utf8')
    assert.equal(rawFile.includes('SECRET_FOLLOWUP_RAW_43210'), false)
    assert.equal(rawFile.includes(secretMarker), false)
    assert.equal(rawFile.includes('SECRET_FOLLOWUP_RAW_43210'), false)
    stored = readLedger(h.file).outbox[0]
    assert.equal(stored.lastError, 'followup_unavailable')
    assert.equal(stored.attempts, 2)
    assert.ok(stored.nextAttemptAt > h.clock.value)
  } finally {
    h.cleanup()
  }
})

test('watchdog reminders persist with outbox backoff, arm auto-stop only on real session delivery, dedupe thereafter, and are superseded when cleared or on stop', async () => {
  const dir = tempDir()
  const file = path.join(dir, 'subagent-monitor', 'ledger.json')
  const clock = { value: 100000 }
  const fake = createFakeTimers()
  const runner = makeRunner()
  const watchdogCalls = []
  let offline = true
  const launcher = new Launcher({
    monitor: { sessionCwd: () => dir, snapshot: () => emptySnapshot(clock.value) },
    config: {
      launchTimeoutMs: 1800000,
      stallWarnAfterMs: 30000,
      watchdogIntervalMs: 5000,
      loopWarnRepeats: 5,
      warningAutoStopAfterMs: 60000,
    },
    now: () => clock.value,
    timers: fake.timers,
    store: new LedgerStore(file, { now: () => clock.value }),
    runners: { codex: runner.runner },
    notify: (run, warnings, text, options) => {
      watchdogCalls.push({ runId: run.id, warnings: warnings.map((warning) => warning.code), text, options })
      if (offline) throw new Error('no live agent for session ' + run.sessionId)
      return { ok: true, messageId: options.messageId, kind: NOTIFICATION_SOURCE_KINDS.watchdog }
    },
  })
  try {
    const run = launcher.startBackground({
      sessionId: 'sess', harness: 'codex', model: 'gpt-5', effort: 'high', permission: 'readonly', prompt: 'warn me',
    }, { cwd: dir })
    runner.calls.get('warn me').options.onStart('thread-warn')
    clock.value += 60001
    launcher.checkWatchdog()
    assert.equal(run.warnings.length, 1)
    assert.equal(run.warnings[0].code, 'stalled')
    let entries = entriesOfType(launcher, 'watchdog')
    assert.equal(entries.length, 1)
    assert.equal(entries[0].status, 'pending')
    assert.equal(entries[0].attempts, 1)
    assert.equal(entries[0].generation, run.generation)
    assert.equal(entries[0].lastError, 'agent_offline')
    assert.equal(run.warningAutoStopTimer, null, 'failed notification attempt never arms auto-stop')
    assert.equal(fake.pendingTimeouts(60000).length, 0)
    assert.equal(fake.pendingTimeouts(OUTBOX_RETRY_BASE_MS).length, 1)
    assert.equal(watchdogCalls.length, 1)
    assert.equal(readLedger(file).outbox.find((entry) => entry.type === 'watchdog').status, 'pending')

    // Another watchdog tick during backoff is deduplicated by the active persistent entry.
    launcher.checkWatchdog()
    assert.equal(entriesOfType(launcher, 'watchdog').filter((entry) => entry.status === 'pending').length, 1)
    assert.equal(watchdogCalls.length, 1)
    assert.equal(run.warningAutoStopTimer, null)

    offline = false
    await launcher.noteAgentAvailable('sess')
    entries = entriesOfType(launcher, 'watchdog')
    const sentEntry = entries.find((entry) => entry.status === 'sent')
    assert.ok(sentEntry)
    assert.equal(sentEntry.attempts, 2)
    assert.equal(watchdogCalls.length, 2, 'online redelivery occurs once')
    assert.equal(run.warningAutoStopTimer, null, 'enqueue acknowledgement alone never arms auto-stop')
    assert.equal(fake.pendingTimeouts(60000).length, 0)
    assert.equal(run.notifiedWarningCodes.size, 0, 'codes are marked notified only after real session delivery')

    // Simulate the real session/event user/message listener order: noteReminderDelivered then confirmation.
    const noticeText = buildWatchdogNotice(run, run.warnings, { warningAutoStopAfterMs: launcher.config.warningAutoStopAfterMs })
    assert.equal(launcher.noteReminderDelivered('sess', noticeText), true)
    assert.ok(run.warningAutoStopTimer)
    assert.equal(fake.pendingTimeouts(60000).length, 1, 'real user/message delivery arms the existing warning auto-stop timer')
    assert.equal(launcher.noteNotificationConfirmed('sess', sentEntry.messageId, NOTIFICATION_SOURCE_KINDS.watchdog), true)
    assert.equal(launcher.outbox.get(sentEntry.key).status, 'delivered')
    assert.equal(run.notifiedWarningCodes.has('stalled'), true)
    assert.equal(run.pendingWarningCodes.size, 0)
    assert.equal(readLedger(file).outbox.find((entry) => entry.key === sentEntry.key).status, 'delivered')

    // Same warning episode: no new reminder is created after confirmed delivery.
    launcher.checkWatchdog()
    assert.equal(watchdogCalls.length, 2)
    assert.equal(entriesOfType(launcher, 'watchdog').filter((entry) => entry.status === 'pending' || entry.status === 'sent').length, 0)

    // Progress clears warnings, pending auto-stop timer and notifies again next episode.
    run.lastActivityAt = clock.value
    launcher.checkWatchdog()
    assert.deepEqual(run.warnings, [])
    assert.equal(run.warningAutoStopTimer, null)
    offline = true
    clock.value += 60001
    launcher.checkWatchdog()
    assert.equal(run.warnings[0].code, 'stalled')
    const secondActive = entriesOfType(launcher, 'watchdog').find((entry) => entry.status === 'pending')
    assert.ok(secondActive)
    assert.equal(watchdogCalls.length, 3)
    assert.equal(run.warningAutoStopTimer, null)

    // Warning disappears before retry succeeds: active outbox item must be superseded and its retry timer cleared.
    run.lastActivityAt = clock.value
    launcher.checkWatchdog()
    assert.equal(launcher.outbox.get(secondActive.key).status, 'superseded')
    assert.equal(launcher.outbox.get(secondActive.key).reason, 'warningsCleared')
    assert.equal(fake.pendingTimeouts(OUTBOX_RETRY_BASE_MS).length, 0)
    assert.equal(readLedger(file).outbox.find((entry) => entry.key === secondActive.key).status, 'superseded')

    // Terminal stop/cancel also supersedes an unconfirmed watchdog item.
    offline = false
    clock.value += 60001
    launcher.checkWatchdog()
    const third = entriesOfType(launcher, 'watchdog').find((entry) => entry.status === 'sent')
    assert.ok(third)
    launcher.cancel(run.id, 'sess')
    assert.equal(run.status, 'failed')
    assert.equal(launcher.outbox.get(third.key).status, 'superseded')
    assert.equal(run.warningAutoStopTimer, null)
    assert.equal(readLedger(file).outbox.find((entry) => entry.key === third.key).status, 'superseded')

    // Reload keeps only historical tombstones, never stale watchdog reminders.
    guardWithReload(file, dir, clock.value, async (reloadCalls, reloaded) => {
      await reloaded.reconcileOutbox({ force: true })
      assert.equal(reloadCalls.length, 0)
      assert.equal(entriesOfType(reloaded, 'watchdog').every((entry) => entry.status === 'delivered' || entry.status === 'superseded'), true)
    })
  } finally {
    launcher.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

async function guardWithReload(file, dir, now, callback) {
  const calls = []
  const launcher = new Launcher({
    monitor: { sessionCwd: () => dir },
    now: () => now,
    store: new LedgerStore(file, { now: () => now }),
    runners: {},
    notify: (...args) => { calls.push(args); return undefined },
    notifyCompletion: (...args) => { calls.push(args); return undefined },
    notifyInteraction: (...args) => { calls.push(args); return undefined },
  })
  try {
    await callback(calls, launcher)
  } finally {
    launcher.stop()
  }
}

test('secret interaction answers never reach the ledger or outbox and remain redacted in broker views', async () => {
  const dir = tempDir()
  const file = path.join(dir, 'subagent-monitor', 'ledger.json')
  const runner = makeRunner()
  const calls = []
  const launcher = new Launcher({
    monitor: { sessionCwd: () => dir },
    config: { launchTimeoutMs: 1800000 },
    now: () => 300000,
    store: new LedgerStore(file, { now: () => 300000 }),
    runners: { codex: runner.runner },
    notifyInteraction: interactionNotifier(calls),
  })
  try {
    const run = launcher.startBackground({
      sessionId: 'sess', harness: 'codex', model: 'gpt-5', effort: 'high', permission: 'readonly', prompt: 'ask secret',
    }, { cwd: dir })
    const outcome = runner.calls.get('ask secret').options.requestDecision({
      harness: 'codex',
      kind: 'userInput',
      type: 'question',
      title: 'Need answers',
      summary: 'Environment and token',
      questions: [
        { id: 'env', header: 'Environment', question: 'Which environment?', options: [{ label: 'staging' }] },
        { id: 'apiKey', header: 'API Key', question: 'Enter token', isSecret: true },
      ],
    })
    await flush()
    const [request] = launcher.listRequests(run.id, 'sess')
    assert.equal(request.status, 'pending')
    assert.equal(calls.length, 1)
    const secret = 'SUPER_SECRET_ANSWER_TOKEN_12345'
    const answered = launcher.answerRequest(run.id, 'sess', request.requestId, {
      answers: { env: ['staging'], apiKey: [secret] },
    })
    assert.equal(answered.status, 'answered')
    assert.equal(answered.decision.answers.apiKey[0], '[REDACTED]')
    assert.deepEqual(answered.decision.answers.env, ['staging'])
    // The native request outcome receives the real answer, while every persisted/view surface stays redacted.
    assert.deepEqual(await outcome, { status: 'answered', decision: { answers: { env: ['staging'], apiKey: [secret] } } })
    assert.equal(launcher.outbox.get('interaction:' + request.requestId).status, 'superseded')
    assert.equal(fs.readFileSync(file, 'utf8').includes(secret), false, 'secret answers never appear in the ledger/outbox file')
    assert.equal(fs.readFileSync(file, 'utf8').includes('staging'), false, 'answers are not copied to the ledger/outbox at all')
    assert.equal(fs.readFileSync(file, 'utf8').includes('Need answers'), false, 'interaction descriptors are not stored in the ledger/outbox')
    assert.equal(JSON.stringify([...launcher.outbox.values()]).includes(secret), false)
    assert.equal(calls.length, 1)
    runner.resolve('ask secret', { status: 'completed', finalText: 'done' })
    await flush()
    await flush()
    assert.equal(fs.readFileSync(file, 'utf8').includes(secret), false)
    const reloaded = new Launcher({ monitor: { sessionCwd: () => dir }, store: new LedgerStore(file), runners: { codex: () => { throw new Error('must not run') } } })
    try {
      assert.deepEqual(reloaded.listRequests(run.id, 'sess'), [])
      assert.equal(fs.readFileSync(file, 'utf8').includes(secret), false)
    } finally {
      reloaded.stop()
    }
  } finally {
    launcher.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('pending interaction reminders persist and backoff, are superseded by answering, expiry/cancel/stop/reload, and never store request/answer secrets', async () => {
  const dir = tempDir()
  const file = path.join(dir, 'subagent-monitor', 'ledger.json')
  const clock = { value: 200000 }
  const fake = createFakeTimers()
  const runner = makeRunner()
  const interactionCalls = []
  let offline = true
  let launcher = new Launcher({
    monitor: { sessionCwd: () => dir },
    config: { launchTimeoutMs: 1800000, defaultPermission: 'allow' },
    now: () => clock.value,
    timers: fake.timers,
    store: new LedgerStore(file, { now: () => clock.value }),
    runners: { antigravity: runner.runner, codex: runner.runner },
    notifyInteraction: (sessionId, text, options = {}) => {
      interactionCalls.push({ sessionId, text, options })
      if (offline) throw new Error('no live agent for session ' + sessionId)
      return { ok: true, messageId: options.messageId, kind: NOTIFICATION_SOURCE_KINDS.interaction }
    },
  })
  const descriptor = {
    harness: 'antigravity',
    kind: 'permission',
    type: 'approval',
    title: 'REQUEST_SECRET_MARKER approval',
    summary: 'summary REQUEST_SECRET_MARKER',
    details: { command: 'echo REQUEST_SECRET_MARKER' },
    options: [
      { id: 'allow', label: 'Allow once', kind: 'allow_once' },
      { id: 'deny', label: 'Deny', kind: 'reject_once' },
    ],
  }
  try {
    const run = launcher.startBackground({
      sessionId: 'sess', harness: 'antigravity', model: 'gemini-4-neon', effort: 'high', permission: 'allow', prompt: 'needs approval',
    }, { cwd: dir })
    const options = runner.calls.get('needs approval').options
    const outcome = options.requestDecision(descriptor)
    await flush()
    const [request] = launcher.listRequests(run.id, 'sess')
    assert.equal(request.status, 'pending')
    assert.equal(request.type, 'approval')
    const requestId = request.requestId
    let entries = entriesOfType(launcher, 'interaction')
    assert.equal(entries.length, 1)
    assert.equal(entries[0].requestId, requestId)
    assert.equal(entries[0].runId, run.id)
    assert.equal(entries[0].sessionId, 'sess')
    assert.equal(entries[0].generation, run.interactionGeneration)
    assert.equal(entries[0].status, 'pending')
    assert.equal(entries[0].attempts, 1)
    assert.equal(entries[0].lastError, 'agent_offline')
    assert.equal(entries[0].nextAttemptAt, clock.value + OUTBOX_RETRY_BASE_MS)
    assert.equal(fake.pendingTimeouts(OUTBOX_RETRY_BASE_MS).length, 1)
    assert.equal(interactionCalls.length, 1)
    const forgedLedger = fs.readFileSync(file, 'utf8')
    assert.equal(forgedLedger.includes('REQUEST_SECRET_MARKER'), false, 'interaction descriptors are not copied into the outbox/ledger')
    assert.equal(forgedLedger.includes('allow_once'), false)

    // While still pending, offline retry uses exponential backoff and preserves the same requestId entry.
    clock.value += OUTBOX_RETRY_BASE_MS
    fake.fireWhere((handle) => handle.ms === OUTBOX_RETRY_BASE_MS)
    entries = entriesOfType(launcher, 'interaction')
    assert.equal(entries.length, 1)
    assert.equal(entries[0].attempts, 2)
    assert.equal(entries[0].status, 'pending')
    assert.equal(entries[0].nextAttemptAt, clock.value + OUTBOX_RETRY_BASE_MS * 2)
    assert.equal(interactionCalls.length, 2)

    offline = false
    await launcher.noteAgentAvailable('sess')
    entries = entriesOfType(launcher, 'interaction')
    assert.equal(entries[0].status, 'sent')
    assert.equal(entries[0].attempts, 3)
    assert.equal(interactionCalls.length, 3)
    assert.equal(interactionCalls[2].sessionId, 'sess')
    assert.equal(interactionCalls[2].options.messageId, entries[0].messageId)
    assert.match(interactionCalls[2].text, /^\[外部运行待决请求\]/)
    assert.equal(fake.pendingTimeouts(OUTBOX_RETRY_BASE_MS * 2).length, 0)

    // Answering supersedes the unconfirmed reminder immediately, clears timers, and resolves the broker outcome.
    const answered = launcher.answerRequest(run.id, 'sess', requestId, { choice: 'allow' })
    assert.equal(answered.status, 'answered')
    assert.equal((await outcome).status, 'answered')
    assert.equal(launcher.outbox.get(entries[0].key).status, 'superseded')
    assert.equal(launcher.outbox.get(entries[0].key).reason, 'interactionSettled')
    assert.equal(fake.pendingTimeouts().filter((handle) => handle.ms !== 1800000).length, 0)
    const afterAnswerLedger = readLedger(file)
    assert.equal(afterAnswerLedger.outbox.find((entry) => entry.requestId === requestId).status, 'superseded')
    assert.equal(JSON.stringify(afterAnswerLedger).includes('ANSWER_SECRET_MARKER'), false)
    runner.resolve('needs approval', { status: 'completed', finalText: 'finished after approval' })
    await flush()
    await flush()

    // A second pending request that is cancelled by stopping the run is superseded and never retried.
    offline = true
    const run2 = launcher.startBackground({
      sessionId: 'sess', harness: 'antigravity', model: 'gemini-4-neon', effort: 'high', permission: 'allow', prompt: 'needs second approval',
    }, { cwd: dir })
    const outcome2 = runner.calls.get('needs second approval').options.requestDecision({ ...descriptor, title: 'Second' })
    await flush()
    const secondEntry = entriesOfType(launcher, 'interaction').find((entry) => entry.runId === run2.id)
    assert.equal(secondEntry.status, 'pending')
    launcher.cancel(run2.id, 'sess')
    assert.equal((await outcome2).status, 'cancelled')
    assert.equal(launcher.outbox.get(secondEntry.key).status, 'superseded')
    assert.equal(fake.pendingTimeouts(OUTBOX_RETRY_BASE_MS).filter((handle) => handle.ms !== 1800000).length, 0)
    assert.equal(readLedger(file).outbox.find((entry) => entry.key === secondEntry.key).status, 'superseded')

    // Persist a still-pending interaction item from another run, then reload: broker requests are gone,
    // so that item must be superseded rather than replayed as a stale approval reminder.
    offline = true
    const run3 = launcher.startBackground({
      sessionId: 'sess', harness: 'antigravity', model: 'gemini-4-neon', effort: 'high', permission: 'allow', prompt: 'pending at reload',
    }, { cwd: dir })
    runner.calls.get('pending at reload').options.requestDecision({ ...descriptor, title: 'Reload pending' })
    await flush()
    const staleEntry = entriesOfType(launcher, 'interaction').find((entry) => entry.runId === run3.id)
    assert.equal(staleEntry.status, 'pending')
    assert.equal(readLedger(file).outbox.find((entry) => entry.key === staleEntry.key).status, 'pending')

    const reloadFile = path.join(dir, 'reload-snapshot', 'subagent-monitor', 'ledger.json')
    fs.mkdirSync(path.dirname(reloadFile), { recursive: true })
    fs.copyFileSync(file, reloadFile)
    const reloadCalls = []
    const reloaded = new Launcher({
      monitor: { sessionCwd: () => dir },
      now: () => clock.value,
      store: new LedgerStore(reloadFile, { now: () => clock.value }),
      notifyInteraction: interactionNotifier(reloadCalls),
    })
    try {
      assert.equal(reloaded.outbox.get(staleEntry.key).status, 'superseded')
      assert.equal(reloaded.outbox.get(staleEntry.key).reason, 'reloaded')
      await reloaded.reconcileOutbox({ force: true })
      assert.equal(reloadCalls.length, 0, 'stale interaction reminders are never delivered after reload')
      assert.equal(readLedger(reloadFile).outbox.find((entry) => entry.key === staleEntry.key).status, 'superseded')
      const hydrated = reloaded.runs.get(run3.id)
      assert.equal(hydrated.status, 'interrupted')
      assert.deepEqual(reloaded.listRequests(run3.id, 'sess'), [], 'interaction broker history is intentionally memory-only')
    } finally {
      reloaded.stop()
    }
  } finally {
    launcher.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function persistedDoneRun(id, summary = 'summary ' + id, extra = {}) {
  return {
    id,
    sessionId: 'sess',
    harness: 'codex',
    model: 'gpt-5',
    modelFamily: 'gpt-5',
    effort: 'high',
    permission: 'readonly',
    cwd: 'C:\\work',
    externalId: 'thread-' + id,
    startedAt: 1000,
    updatedAt: 2000,
    turnCount: 1,
    status: 'done',
    errorCode: '',
    error: '',
    errorDetail: '',
    summary,
    title: 'title ' + id,
    continuation: { rootRunId: id, round: 1, source: 'start', startedAt: 1000 },
    ...extra,
  }
}

function persistedCompletionEntry({
  key = 'completion:sess:batch-1',
  runId = 'run-1',
  runIds = [runId],
  status = 'sent',
  messageId = 'msg-original',
  attempts = 1,
  sessionId = 'sess',
  extra = {},
} = {}) {
  return {
    key,
    type: 'completion',
    status,
    sessionId,
    runId,
    runIds,
    requestId: '',
    generation: 1,
    attempts,
    createdAt: 3000,
    updatedAt: 3500,
    nextAttemptAt: 0,
    lastError: '',
    messageId,
    deliveredAt: null,
    codes: [],
    batchId: key,
    ...extra,
  }
}

function writeOutboxLedger(dir, { runs, outbox, updatedAt = 4000 }) {
  const file = path.join(dir, 'subagent-monitor', 'ledger.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({
    schemaVersion: 1,
    updatedAt,
    revision: 1,
    runs,
    outbox,
  }, null, 2) + '\n', 'utf8')
  return file
}

function makeInboxAwareLauncher({
  dir,
  file,
  clock,
  calls,
  history = async () => [],
  inbox = () => null,
  timers = null,
  runners = {},
}) {
  return new Launcher({
    monitor: { sessionCwd: () => dir },
    config: { launchTimeoutMs: 1800000 },
    now: () => clock.value,
    ...(timers ? { timers } : {}),
    store: new LedgerStore(file, { now: () => clock.value }),
    runners,
    notifyCompletion: (sessionId, text, options = {}) => {
      calls.push({ sessionId, text, options })
      return { ok: true, messageId: options.messageId, kind: NOTIFICATION_SOURCE_KINDS.completion, accepted: true }
    },
    sessionEventsReader: history,
    sessionInboxReader: inbox,
  })
}

test('inbox-aware reload keeps a restored completion messageId (persisted sent or interrupted pending) and confirms the old id without resending', async () => {
  for (const persistedStatus of ['sent', 'pending']) {
    const dir = tempDir()
    const clock = { value: 90000 }
    const run = persistedDoneRun('run-restored', 'restored answer body')
    const entry = persistedCompletionEntry({ runId: run.id, status: persistedStatus, messageId: 'msg-restored-original', attempts: 1 })
    const file = writeOutboxLedger(dir, { runs: [run], outbox: [entry] })
    const calls = []
    const readerCalls = []
    const historyCalls = []
    const launcher = makeInboxAwareLauncher({
      dir,
      file,
      clock,
      calls,
      inbox: (sessionId) => {
        readerCalls.push(sessionId)
        return ['msg-other-pending', 'msg-restored-original']
      },
      history: async (sessionId) => {
        historyCalls.push(sessionId)
        return []
      },
    })
    try {
      let current = launcher.outbox.get(entry.key)
      assert.equal(current.status, 'sent', persistedStatus + ': persisted messageId is uncertain, never immediately retryable')
      assert.equal(current.messageId, 'msg-restored-original')
      assert.equal(current.attempts, 1)

      const result = await launcher.reconcileOutbox({ force: true })
      assert.equal(result.checked, 1)
      assert.equal(result.delivered, 0)
      assert.equal(result.attempted, 0)
      assert.equal(calls.length, 0, 'restored durable-inbox notice must not be resent')
      assert.deepEqual(readerCalls, ['sess'])
      assert.deepEqual(historyCalls, ['sess'])
      current = launcher.outbox.get(entry.key)
      assert.equal(current.status, 'sent')
      assert.equal(current.messageId, 'msg-restored-original')
      assert.equal(current.attempts, 1)
      assert.equal(current.lastError, '')
      assert.equal(current.nextAttemptAt, 0)
      let stored = readLedger(file).outbox[0]
      assert.equal(stored.status, 'sent')
      assert.equal(stored.messageId, 'msg-restored-original')
      assert.equal(stored.attempts, 1)

      await launcher.noteAgentAvailable('sess')
      assert.equal(calls.length, 0, 'agent/created reconciliation also holds the restored id')
      assert.equal(launcher.outbox.get(entry.key).messageId, 'msg-restored-original')
      assert.equal(launcher.outbox.get(entry.key).attempts, 1)

      assert.equal(launcher.noteNotificationConfirmed('sess', 'msg-restored-original', NOTIFICATION_SOURCE_KINDS.completion), true)
      current = launcher.outbox.get(entry.key)
      assert.equal(current.status, 'delivered')
      assert.equal(current.messageId, 'msg-restored-original')
      assert.equal(current.attempts, 1, 'real confirmation never increments attempts')
      stored = readLedger(file).outbox[0]
      assert.equal(stored.status, 'delivered')
      assert.equal(stored.messageId, 'msg-restored-original')
      assert.equal(stored.attempts, 1)
      assert.equal(launcher.noteNotificationConfirmed('sess', 'msg-restored-original', NOTIFICATION_SOURCE_KINDS.completion), false)

      const reloadCalls = []
      const reloaded = makeInboxAwareLauncher({
        dir,
        file,
        clock: { value: 95000 },
        calls: reloadCalls,
        inbox: () => [],
        history: async () => [],
      })
      try {
        await reloaded.reconcileOutbox({ force: true })
        assert.equal(reloadCalls.length, 0, 'delivered original id stays delivered across another reload')
        assert.equal(reloaded.outbox.get(entry.key).status, 'delivered')
        assert.equal(reloaded.outbox.get(entry.key).attempts, 1)
        assert.equal(reloaded.outbox.get(entry.key).messageId, 'msg-restored-original')
        assert.equal(readLedger(file).outbox[0].status, 'delivered')
      } finally {
        reloaded.stop()
      }
    } finally {
      launcher.stop()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

test('inbox-aware reload holds uncertain completions while the live inbox is unavailable and retries once with a fresh id only when a readable inbox no longer holds the old id', async () => {
  const dir = tempDir()
  const clock = { value: 90000 }
  const run = persistedDoneRun('run-not-restored', 'answer that needs redelivery')
  const entry = persistedCompletionEntry({ runId: run.id, status: 'sent', messageId: 'msg-old-unrestored', attempts: 1 })
  const file = writeOutboxLedger(dir, { runs: [run], outbox: [entry] })
  const calls = []
  let inboxMode = 'null'
  let readerCalls = 0
  const launcher = makeInboxAwareLauncher({
    dir,
    file,
    clock,
    calls,
    history: async () => [],
    inbox: () => {
      readerCalls += 1
      if (inboxMode === 'throw') throw new Error('live inbox unreadable')
      if (inboxMode === 'restored') return ['msg-old-unrestored']
      if (inboxMode === 'empty') return []
      return null
    },
  })
  try {
    assert.equal(launcher.outbox.get(entry.key).status, 'sent')
    assert.equal(launcher.outbox.get(entry.key).messageId, 'msg-old-unrestored')

    // Startup before the live agent/inbox is available (reader returns null): hold, never resend.
    let result = await launcher.reconcileOutbox({ force: true })
    assert.equal(result.checked, 1)
    assert.equal(result.attempted, 0)
    assert.equal(calls.length, 0)
    let current = launcher.outbox.get(entry.key)
    assert.equal(current.status, 'sent')
    assert.equal(current.messageId, 'msg-old-unrestored')
    assert.equal(current.attempts, 1)
    assert.equal(readLedger(file).outbox[0].status, 'sent')
    assert.equal(readLedger(file).outbox[0].attempts, 1)

    // Reader failure is also unknown: bounded diagnostic, entry still held.
    inboxMode = 'throw'
    result = await launcher.reconcileOutbox({ force: true })
    assert.equal(result.attempted, 0)
    assert.equal(calls.length, 0)
    current = launcher.outbox.get(entry.key)
    assert.equal(current.status, 'sent')
    assert.equal(current.messageId, 'msg-old-unrestored')
    assert.equal(current.attempts, 1)
    assert.ok(launcher.diagnostics.some((line) => line.includes('outbox inbox') && line.includes('live inbox unreadable')))

    // agent/created with the restored pending old id: still sent, no followup and no attempts increment.
    inboxMode = 'restored'
    result = await launcher.noteAgentAvailable('sess')
    assert.equal(result.attempted, 0)
    assert.equal(calls.length, 0)
    current = launcher.outbox.get(entry.key)
    assert.equal(current.status, 'sent')
    assert.equal(current.messageId, 'msg-old-unrestored')
    assert.equal(current.attempts, 1)

    // Readable live inbox no longer holds the old id: one retry with a fresh id, then normal confirmation semantics.
    inboxMode = 'empty'
    result = await launcher.noteAgentAvailable('sess')
    assert.equal(result.checked, 1)
    assert.equal(result.delivered, 0)
    assert.equal(result.attempted, 1)
    assert.equal(calls.length, 1)
    current = launcher.outbox.get(entry.key)
    assert.equal(current.status, 'sent')
    assert.equal(current.attempts, 2)
    assert.ok(current.messageId)
    assert.notEqual(current.messageId, 'msg-old-unrestored', 'retry uses an independent message id')
    assert.equal(calls[0].options.messageId, current.messageId)
    assert.equal(current.lastError, '')
    let stored = readLedger(file).outbox[0]
    assert.equal(stored.status, 'sent')
    assert.equal(stored.attempts, 2)
    assert.equal(stored.messageId, current.messageId)
    assert.ok(readerCalls >= 4)

    // The old id can never confirm the rebuilt attempt; only the new id does, without another send.
    assert.equal(launcher.noteNotificationConfirmed('sess', 'msg-old-unrestored', NOTIFICATION_SOURCE_KINDS.completion), false)
    assert.equal(current.status, 'sent')
    assert.equal(launcher.noteNotificationConfirmed('sess', current.messageId, NOTIFICATION_SOURCE_KINDS.completion), true)
    assert.equal(current.status, 'delivered')
    assert.equal(current.attempts, 2)
    assert.equal(calls.length, 1)
    stored = readLedger(file).outbox[0]
    assert.equal(stored.status, 'delivered')
    assert.equal(stored.attempts, 2)
    assert.equal(stored.messageId, current.messageId)

    const reloadCalls = []
    const reloaded = makeInboxAwareLauncher({
      dir,
      file,
      clock: { value: 96000 },
      calls: reloadCalls,
      inbox: () => [],
      history: async () => [],
    })
    try {
      await reloaded.reconcileOutbox({ force: true })
      assert.equal(reloadCalls.length, 0)
      assert.equal(reloaded.outbox.get(entry.key).status, 'delivered')
      assert.equal(reloaded.outbox.get(entry.key).attempts, 2)
    } finally {
      reloaded.stop()
    }
  } finally {
    launcher.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('history confirmation delivers an uncertain completion even when the live inbox is empty or unavailable', async () => {
  for (const inboxMode of ['empty', 'unavailable']) {
    const dir = tempDir()
    const clock = { value: 90000 }
    const run = persistedDoneRun('run-history-wins', 'history confirmed answer')
    const entry = persistedCompletionEntry({ runId: run.id, status: 'sent', messageId: 'msg-history-confirmed', attempts: 1 })
    const file = writeOutboxLedger(dir, { runs: [run], outbox: [entry] })
    const calls = []
    const launcher = makeInboxAwareLauncher({
      dir,
      file,
      clock,
      calls,
      inbox: () => (inboxMode === 'empty' ? [] : null),
      history: async () => [
        { type: 'assistant/message', data: { id: 'other' } },
        { type: 'user/message', data: { id: 'msg-history-confirmed', role: 'user', source: { kind: NOTIFICATION_SOURCE_KINDS.completion }, content: [] } },
      ],
    })
    try {
      assert.equal(launcher.outbox.get(entry.key).status, 'sent')
      const result = await launcher.reconcileOutbox({ force: true })
      assert.equal(result.checked, 1)
      assert.equal(result.delivered, 1)
      assert.equal(result.attempted, 0)
      assert.equal(calls.length, 0, inboxMode + ': persisted history confirmation prevents resend')
      const current = launcher.outbox.get(entry.key)
      assert.equal(current.status, 'delivered')
      assert.equal(current.messageId, 'msg-history-confirmed')
      assert.equal(current.attempts, 1)
      const stored = readLedger(file).outbox[0]
      assert.equal(stored.status, 'delivered')
      assert.equal(stored.messageId, 'msg-history-confirmed')
      assert.equal(stored.attempts, 1)
    } finally {
      launcher.stop()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

test('inbox-aware reload never resends already delivered Codex or Antigravity completions with attempts=1', async () => {
  const dir = tempDir()
  const clock = { value: 90000 }
  const runs = [
    persistedDoneRun('run-codex-delivered', 'codex done summary', { harness: 'codex' }),
    persistedDoneRun('run-anti-delivered', 'antigravity done summary', { harness: 'antigravity', model: 'gemini-4-neon' }),
  ]
  const outbox = [
    persistedCompletionEntry({
      key: 'completion:sess:codex-delivered',
      runId: runs[0].id,
      status: 'delivered',
      messageId: 'msg-codex-delivered',
      attempts: 1,
      extra: { deliveredAt: 3600 },
    }),
    persistedCompletionEntry({
      key: 'completion:sess:anti-delivered',
      runId: runs[1].id,
      status: 'delivered',
      messageId: 'msg-anti-delivered',
      attempts: 1,
      extra: { deliveredAt: 3700 },
    }),
  ]
  const file = writeOutboxLedger(dir, { runs, outbox })
  const calls = []
  const launcher = makeInboxAwareLauncher({
    dir,
    file,
    clock,
    calls,
    inbox: () => [],
    history: async () => [],
  })
  try {
    for (const entry of launcher.outbox.values()) {
      assert.equal(entry.status, 'delivered')
      assert.equal(entry.attempts, 1)
    }
    const result = await launcher.reconcileOutbox({ force: true })
    assert.equal(result.checked, 0, 'delivered entries are not uncertain')
    assert.equal(result.delivered, 0)
    assert.equal(result.attempted, 0)
    assert.equal(calls.length, 0)
    const stored = readLedger(file).outbox
    assert.equal(stored.length, 2)
    for (const entry of stored) {
      assert.equal(entry.status, 'delivered')
      assert.equal(entry.attempts, 1)
    }
    assert.equal(stored.find((entry) => entry.runId === runs[0].id).messageId, 'msg-codex-delivered')
    assert.equal(stored.find((entry) => entry.runId === runs[1].id).messageId, 'msg-anti-delivered')
  } finally {
    launcher.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('inbox-aware empty-inbox retry of a sent multi-run batch drops its consumed run and keeps only the remaining run', async () => {
  const dir = tempDir()
  const clock = { value: 90000 }
  const first = persistedDoneRun('run-keep-first', 'consumed first summary')
  const second = persistedDoneRun('run-keep-second', 'remaining second summary')
  const entry = persistedCompletionEntry({
    key: 'completion:sess:multi-consumed',
    runId: first.id,
    runIds: [first.id, second.id],
    status: 'sent',
    messageId: 'msg-multi-original',
    attempts: 1,
    extra: { suppressedRunIds: [first.id] },
  })
  const file = writeOutboxLedger(dir, { runs: [first, second], outbox: [entry] })
  const calls = []
  const launcher = makeInboxAwareLauncher({
    dir,
    file,
    clock,
    calls,
    inbox: () => [],
    history: async () => [],
  })
  try {
    assert.equal(launcher.outbox.get(entry.key).status, 'sent')
    const result = await launcher.reconcileOutbox({ force: true })
    assert.equal(result.attempted, 1)
    assert.equal(calls.length, 1)
    const text = calls[0].text
    assert.ok(text.includes(second.id))
    assert.ok(text.includes('remaining second summary'))
    assert.equal(text.includes(first.id), false)
    assert.equal(text.includes('consumed first summary'), false)
    let current = launcher.outbox.get(entry.key)
    assert.equal(current.status, 'sent')
    assert.equal(current.attempts, 2)
    assert.notEqual(current.messageId, 'msg-multi-original')
    assert.deepEqual(current.runIds, [second.id])
    assert.equal(current.runId, second.id)
    assert.equal((current.suppressedRunIds || []).length, 0)
    let stored = readLedger(file).outbox[0]
    assert.equal(stored.status, 'sent')
    assert.equal(stored.attempts, 2)
    assert.deepEqual(stored.runIds, [second.id])
    assert.equal(stored.suppressedRunIds ?? undefined, undefined)
    assert.equal(stored.messageId, current.messageId)
    assert.equal(launcher.noteNotificationConfirmed('sess', current.messageId, NOTIFICATION_SOURCE_KINDS.completion), true)
    current = launcher.outbox.get(entry.key)
    assert.equal(current.status, 'delivered')
    assert.deepEqual(current.runIds, [second.id])
    stored = readLedger(file).outbox[0]
    assert.equal(stored.status, 'delivered')
    assert.equal(stored.attempts, 2)
  } finally {
    launcher.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('inbox-held completions still requeue on discard or dispose and only deliver the fresh attempt', async () => {
  for (const action of ['discard', 'dispose']) {
    const dir = tempDir()
    const clock = { value: 90000 }
    const fake = createFakeTimers()
    const run = persistedDoneRun('run-' + action, action + ' answer body')
    const entry = persistedCompletionEntry({ runId: run.id, status: 'sent', messageId: 'msg-held-' + action, attempts: 1 })
    const file = writeOutboxLedger(dir, { runs: [run], outbox: [entry] })
    const calls = []
    let inboxIds = ['msg-held-' + action]
    const launcher = makeInboxAwareLauncher({
      dir,
      file,
      clock,
      calls,
      timers: fake.timers,
      inbox: () => inboxIds,
      history: async () => [],
    })
    try {
      await launcher.reconcileOutbox({ force: true })
      assert.equal(calls.length, 0)
      assert.equal(launcher.outbox.get(entry.key).status, 'sent')
      assert.equal(launcher.outbox.get(entry.key).messageId, 'msg-held-' + action)

      const requeued = action === 'discard'
        ? launcher.noteNotificationDiscarded('sess', 'msg-held-' + action, NOTIFICATION_SOURCE_KINDS.completion)
        : launcher.noteAgentDisposed('sess')
      assert.equal(requeued, true)
      let current = launcher.outbox.get(entry.key)
      assert.equal(current.status, 'pending')
      assert.equal(current.messageId, '')
      assert.equal(current.attempts, 1)
      assert.equal(current.lastError, action === 'discard' ? 'message_discarded' : 'agent_disposed')
      assert.equal(current.nextAttemptAt, clock.value + OUTBOX_RETRY_BASE_MS)
      assert.equal(fake.pendingTimeouts(OUTBOX_RETRY_BASE_MS).length, 1)
      assert.equal(readLedger(file).outbox[0].status, 'pending')

      inboxIds = []
      clock.value += OUTBOX_RETRY_BASE_MS
      assert.equal(fake.fireWhere((handle) => handle.ms === OUTBOX_RETRY_BASE_MS), 1)
      assert.equal(calls.length, 1)
      current = launcher.outbox.get(entry.key)
      assert.equal(current.status, 'sent')
      assert.equal(current.attempts, 2)
      assert.ok(current.messageId)
      assert.notEqual(current.messageId, 'msg-held-' + action)
      assert.equal(calls[0].options.messageId, current.messageId)
      assert.equal(launcher.noteNotificationConfirmed('sess', 'msg-held-' + action, NOTIFICATION_SOURCE_KINDS.completion), false)
      assert.equal(current.status, 'sent')
      assert.equal(launcher.noteNotificationConfirmed('sess', current.messageId, NOTIFICATION_SOURCE_KINDS.completion), true)
      current = launcher.outbox.get(entry.key)
      assert.equal(current.status, 'delivered')
      assert.equal(current.attempts, 2)
      assert.equal(readLedger(file).outbox[0].status, 'delivered')
    } finally {
      launcher.stop()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})
