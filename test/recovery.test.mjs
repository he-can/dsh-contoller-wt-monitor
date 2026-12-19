import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Launcher, LaunchError, INTERRUPTED_ERROR, INTERRUPTED_ERROR_CODE } from '../lib/launcher.js'
import { LedgerStore, ledgerFilePath, MAX_LEDGER_SUMMARY_CHARS } from '../lib/ledger.js'
import { LaunchFailure } from '../lib/failure.js'
import {
  createExternalToolDefinitions, CONTINUE_TOOL_NAME, LIST_TOOL_NAME, LIST_RUNS_TOOL_NAME, WAIT_TOOL_NAME,
} from '../lib/ai-tools.js'

const fakeCodex = path.join(import.meta.dirname, '..', 'test-fixtures', 'fake-codex-session.mjs')
const fakeAcp = path.join(import.meta.dirname, '..', 'test-fixtures', 'fake-acp-session.mjs')

function tempDir(prefix = 'agm-recovery-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

async function withEnv(values, callback) {
  const previous = {}
  for (const [key, value] of Object.entries(values)) {
    previous[key] = process.env[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  try {
    return await callback()
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

function emptySnapshot(now) {
  return {
    version: 1,
    generatedAt: now,
    poll: { intervalMs: 1000, pollCount: 1, lastPollAt: now, lastScanAt: now },
    session: { id: 'sess', logFound: false, promptCount: 0, matchedCount: 0 },
    limits: { lookbackHours: 24, maxRuns: 30, staleAfterMs: 300000 },
    runs: [],
    diagnostics: [],
    totalRecent: 0,
  }
}

function readLedger(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function savedDefaults({ allowSubagents = false, maxDepth = 0, maxConcurrent = 2, threshold = 120000 } = {}) {
  return {
    read: () => ({
      version: 1,
      harnesses: {
        codex: { model: 'gpt-5', effort: 'high', allowSubagents, maxDepth, maxConcurrent, permission: 'readonly' },
        antigravity: { model: 'gemini-4-neon', effort: 'high', allowSubagents, maxDepth, maxConcurrent, permission: 'readonly' },
      },
      autoCompactThresholdTokens: threshold,
    }),
  }
}

test('conversation listing groups runs by external conversation (harness + externalId) without mixing harnesses or writing state', () => {
  const now = 9000
  const archived = (id, sessionId, updatedAt, extra = {}) => ({
    id, sessionId, harness: 'codex', status: 'done', startedAt: updatedAt - 10, updatedAt, title: id, ...extra,
  })
  let writes = 0
  const launcher = new Launcher({
    now: () => now,
    store: {
      load: () => ({ schemaVersion: 2, outbox: [], runs: [
        archived('current-old', 'current', 20, { externalId: 'ext-current', prompt: 'SECRET_PROMPT' }),
        archived('current-earlier', 'current', 15, { externalId: 'ext-current' }),
        archived('current-agy', 'current', 30, { harness: 'antigravity', externalId: 'agy-current' }),
        archived('project-first', 'project', 80, { externalId: 'thread-a' }),
        archived('project-latest', 'project', 200, { externalId: 'thread-a', cwd: 'C:\\private\\client-worktree\\', workspace: { mode: 'worktree' } }),
        archived('restarted', 'other', 90, { status: 'running', cwd: '/private/repo/', externalId: 'ext-other' }),
      ] }),
      save: () => { writes += 1 },
    },
  })
  // Hydration can reconcile a stale running record once. Listing is strictly read-only.
  const previousWrites = writes
  const previousRevision = launcher.revision
  launcher.runs.set('project-live', archived('project-live', 'project', 100, { status: 'running', externalId: 'thread-a' }))
  launcher.runs.set('project-other', archived('project-other', 'project', 60, { externalId: 'thread-b' }))
  launcher.runs.set('project-agy', archived('project-agy', 'project', 70, { harness: 'antigravity', externalId: 'thread-a' }))
  launcher.runs.set('new-live', archived('new-live', 'fresh', 100, { status: 'failed', cwd: '/', lastActivityAt: 240 }))

  const rows = launcher.listConversations('current').conversations.map(item => ({
    conversationId: item.conversationId, session: item.sessionId, title: item.title, workspace: item.workspace,
    count: item.runCount, running: item.runningCount, status: item.status, current: item.isCurrent,
    harness: item.harness, model: item.model, worktree: item.worktree,
  }))
  assert.deepEqual(rows.map(item => item.conversationId), [
    'antigravity:agy-current', 'codex:ext-current', 'codex:new-live', 'codex:thread-a',
    'codex:ext-other', 'antigravity:thread-a', 'codex:thread-b',
  ])
  assert.deepEqual(rows, [
    { conversationId: 'antigravity:agy-current', session: 'current', title: 'current-agy', workspace: '', count: 1, running: 0, status: 'done', current: true, harness: 'antigravity', model: '', worktree: false },
    { conversationId: 'codex:ext-current', session: 'current', title: 'current-earlier', workspace: '', count: 2, running: 0, status: 'done', current: true, harness: 'codex', model: '', worktree: false },
    { conversationId: 'codex:new-live', session: 'fresh', title: 'new-live', workspace: '', count: 1, running: 0, status: 'failed', current: false, harness: 'codex', model: '', worktree: false },
    { conversationId: 'codex:thread-a', session: 'project', title: 'project-first', workspace: 'client-worktree', count: 3, running: 1, status: 'running', current: false, harness: 'codex', model: '', worktree: true },
    { conversationId: 'codex:ext-other', session: 'other', title: 'restarted', workspace: 'repo', count: 1, running: 0, status: 'interrupted', current: false, harness: 'codex', model: '', worktree: false },
    { conversationId: 'antigravity:thread-a', session: 'project', title: 'project-agy', workspace: '', count: 1, running: 0, status: 'done', current: false, harness: 'antigravity', model: '', worktree: false },
    { conversationId: 'codex:thread-b', session: 'project', title: 'project-other', workspace: '', count: 1, running: 0, status: 'done', current: false, harness: 'codex', model: '', worktree: false },
  ])
  assert.equal(rows.filter(item => item.session === 'current').every(item => item.current), true)
  assert.equal(rows.filter(item => item.session !== 'current').some(item => item.current), false)
  assert.doesNotMatch(JSON.stringify(rows), /SECRET_PROMPT/)
  assert.equal(writes, previousWrites)
  assert.equal(launcher.revision, previousRevision)
  assert.deepEqual(new Launcher({ now: () => now }).listConversations('current'), {
    generatedAt: now, currentSessionId: 'current', conversations: [],
  })
})

test('Launcher persists start snapshot, native id, terminal summary and reloads hydrated metadata without rerunning or timers', async () => {
  const dir = tempDir()
  const file = ledgerFilePath({ env: { DSH_HOME: dir } })
  let clock = 1000
  let runnerCalls = 0
  let runnerOptions = null
  let resolveRunner
  const monitor = { sessionCwd: () => dir, snapshot: () => emptySnapshot(clock) }
  const store = new LedgerStore(file, { now: () => clock })
  const launcher = new Launcher({
    monitor,
    now: () => clock,
    store,
    defaultsStore: savedDefaults(),
    runners: {
      codex: (options) => {
        runnerCalls += 1
        runnerOptions = options
        return new Promise((resolve) => { resolveRunner = resolve })
      },
    },
  })
  const rawPrompt = 'RAW PROMPT START ' + 'p'.repeat(160) + ' RAW_SECRET_PROMPT_MARKER'
  let run
  try {
    run = launcher.startBackground({
      sessionId: 'sess', harness: 'codex', model: 'gpt-5', effort: 'high', permission: 'readonly', prompt: rawPrompt,
    }, { cwd: dir })
    assert.equal(runnerCalls, 1)
    assert.equal(runnerOptions.model, 'gpt-5')
    assert.equal(runnerOptions.effort, 'high')
    assert.equal(runnerOptions.permission, 'readonly')
    assert.deepEqual(runnerOptions.subagents, { allowSubagents: false, maxDepth: 0, maxConcurrent: 2 })
    assert.equal(runnerOptions.autoCompactThresholdTokens, 120000)
    assert.equal(run.continuation.source, 'start')
    const started = readLedger(file)
    assert.equal(started.schemaVersion, 2)
    assert.equal(started.runs.length, 1)
    assert.equal(started.runs[0].status, 'running')
    assert.equal(started.runs[0].externalId, '')
    assert.equal(started.runs[0].title.length, 110)
    assert.equal(JSON.stringify(started).includes('RAW_SECRET_PROMPT_MARKER'), false)
    assert.deepEqual(started.runs[0].subagentSnapshot, { allowSubagents: false, maxDepth: 0, maxConcurrent: 2 })
    assert.equal(started.runs[0].autoCompactThresholdTokens, 120000)
    assert.equal(started.runs[0].continuation.source, 'start')
    assert.equal('prompt' in started.runs[0], false)
    assert.equal('finalText' in started.runs[0], false)

    clock = 1500
    runnerOptions.onStart('thread-native-1')
    assert.equal(readLedger(file).runs[0].externalId, 'thread-native-1', 'onStart native id is persisted promptly')

    clock = 2000
    const fullFinal = 'F'.repeat(MAX_LEDGER_SUMMARY_CHARS + 800) + ' FINAL_SECRET_TAIL_MARKER'
    resolveRunner({ status: 'completed', finalText: fullFinal })
    await run.promise
    const doneLedger = readLedger(file)
    assert.equal(doneLedger.runs[0].status, 'done')
    assert.equal(doneLedger.runs[0].externalId, 'thread-native-1')
    assert.equal(doneLedger.runs[0].summary.length <= MAX_LEDGER_SUMMARY_CHARS, true)
    assert.equal(JSON.stringify(doneLedger).includes('FINAL_SECRET_TAIL_MARKER'), false)
    assert.equal('finalText' in doneLedger.runs[0], false)
    const rawLedgerText = fs.readFileSync(file, 'utf8')
    assert.equal(rawLedgerText.includes('RAW_SECRET_PROMPT_MARKER'), false)
    assert.equal(rawLedgerText.includes('FINAL_SECRET_TAIL_MARKER'), false)
  } finally {
    launcher.stop()
  }

  const hydratedStore = new LedgerStore(file, { now: () => clock })
  let reloadRunnerCalls = 0
  const hydrated = new Launcher({
    monitor,
    now: () => clock,
    store: hydratedStore,
    runners: { codex: () => { reloadRunnerCalls += 1; throw new Error('must not run') } },
  })
  try {
    assert.equal(reloadRunnerCalls, 0)
    assert.equal(hydrated.activeCount(), 0)
    assert.equal(hydrated.runs.size, 1)
    const record = hydrated.runs.get(run.id)
    assert.equal(record.settled, true)
    let resolvedImmediate = false
    record.promise.then(() => { resolvedImmediate = true })
    await Promise.resolve()
    assert.equal(resolvedImmediate, true, 'hydrated terminal run.promise resolves immediately')
    assert.equal(record.externalId, 'thread-native-1')
    assert.equal(record.subagentSnapshot.allowSubagents, false)
    assert.equal(record.autoCompactThresholdTokens, 120000)
    assert.equal(record.turnCount, 1)
    const view = hydrated.getRun(run.id, 'sess')
    assert.equal(view.status, 'done')
    assert.equal(view.summary, record.summary)
    assert.equal(view.model, 'gpt-5')
    assert.equal(view.effort, 'high')
    assert.equal(view.directory, dir)
    assert.equal(view.externalId, 'thread-native-1')
    assert.equal(view.title.length, 110)
    for (const key of ['sessionId', 'prompt', 'finalText', 'controller', 'promise', 'settled', 'hydrated']) {
      assert.equal(key in view, false, key + ' is not exposed in the safe run view')
    }
    assert.equal(view.summary.includes('FINAL_SECRET_TAIL_MARKER'), false)
    const listed = hydrated.listRuns('sess')
    assert.equal(listed.length, 1)
    assert.equal(listed[0].runId, run.id)
    assert.deepEqual(hydrated.listRuns('other'), [])
    assert.throws(() => hydrated.getRun(run.id, 'other'), (error) => error instanceof LaunchError && error.status === 404 && error.code === 'notFound')
    const waited = await hydrated.waitRuns([run.id], 'sess', { timeoutMs: 5 })
    assert.equal(waited.allDone, true)
    assert.equal(waited.timedOut, false)
    assert.equal(waited.runs[0].status, 'done')
    assert.equal(waited.runs[0].summary, record.summary)
    assert.equal(waited.runs[0].finalText, '', 'full final text is intentionally not restored after reload')
    const merged = hydrated.merge(emptySnapshot(clock), 'sess')
    const mergedRun = merged.runs.find((item) => item.launched === true)
    assert.ok(mergedRun, 'hydrated history is readable through merge /state')
    assert.equal(mergedRun.status, 'done')
    assert.equal(mergedRun.summary, record.summary)
    assert.equal(mergedRun.externalId, 'thread-native-1')
    assert.equal(hydrated.activeCount(), 0)
    assert.equal(reloadRunnerCalls, 0)
  } finally {
    hydrated.stop()
  }
  assert.equal(readLedger(file).runs[0].status, 'done', 'stopping a hydrated terminal launcher preserves done in the ledger')
})

test('Launcher.stop persists running runs as interrupted while keeping the legacy in-memory failed/cancelled stop contract', async () => {
  const dir = tempDir()
  const file = path.join(dir, 'subagent-monitor', 'ledger.json')
  let resolveRunner
  let onStart
  const launcher = new Launcher({
    monitor: { sessionCwd: () => dir },
    store: new LedgerStore(file),
    defaultsStore: savedDefaults(),
    runners: {
      antigravity: (options) => {
        onStart = options.onStart
        return new Promise((resolve) => { resolveRunner = resolve })
      },
    },
  })
  const run = launcher.startBackground({
    sessionId: 'sess', harness: 'antigravity', model: 'gemini-4-neon', effort: 'high', permission: 'readonly', prompt: 'live at shutdown',
  }, { cwd: dir })
  onStart('sess-acp-live')
  assert.equal(readLedger(file).runs[0].status, 'running')
  const inMemory = launcher.stop()
  assert.equal(inMemory, undefined)
  assert.equal(run.status, 'failed')
  assert.equal(run.errorCode, 'cancelled')
  assert.equal(run.error, 'The run was cancelled.')
  const stoppedLedger = readLedger(file).runs[0]
  assert.equal(stoppedLedger.status, 'interrupted')
  assert.equal(stoppedLedger.errorCode, INTERRUPTED_ERROR_CODE)
  assert.equal(stoppedLedger.error, INTERRUPTED_ERROR)
  assert.equal(stoppedLedger.externalId, 'sess-acp-live')

  const reloaded = new Launcher({
    monitor: { sessionCwd: () => dir },
    store: new LedgerStore(file),
    runners: { antigravity: () => { throw new Error('must not auto resume') } },
  })
  try {
    const record = reloaded.runs.get(run.id)
    assert.equal(record.status, 'interrupted')
    assert.equal(record.errorCode, 'interrupted')
    assert.equal(record.externalId, 'sess-acp-live')
    assert.equal(reloaded.activeCount(), 0)
    const view = reloaded.getRun(run.id, 'sess')
    assert.equal(view.status, 'interrupted')
    assert.equal(view.errorCode, 'interrupted')
    assert.match(view.error, /reloaded/i)
    assert.equal(view.externalId, 'sess-acp-live')
    assert.throws(
      () => reloaded.continueRun(run.id, 'sess', 'try to resume'),
      (error) => error instanceof LaunchError && error.status === 409 && error.code === 'interrupted' && /verify/i.test(error.detail),
    )
    assert.equal(reloaded.activeCount(), 0)
    assert.equal(reloaded.runs.get(run.id).turnCount, 1)
  } finally {
    reloaded.stop()
  }
  resolveRunner({ status: 'completed', finalText: 'late' })
})

test('raw running records on disk hydrate as interrupted without automatic replay or queued instructions', () => {
  const dir = tempDir()
  const file = path.join(dir, 'subagent-monitor', 'ledger.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({
    schemaVersion: 1,
    runs: [{
      id: 'crashed-run', sessionId: 'sess', harness: 'codex', model: 'gpt-5', modelFamily: 'gpt-5', effort: 'high',
      permission: 'allow', cwd: dir, externalId: 'thread-crashed', startedAt: 10, updatedAt: 20, turnCount: 1,
      status: 'running', errorCode: '', error: '', errorDetail: '', summary: '', title: 'crashed while running',
      pendingInstructions: ['do not restore this queued instruction'],
    }],
    outbox: [],
  }), 'utf8')
  const launcher = new Launcher({
    monitor: { sessionCwd: () => dir },
    store: new LedgerStore(file),
    runners: { codex: () => { throw new Error('must not replay prompts') } },
  })
  try {
    const record = launcher.runs.get('crashed-run')
    assert.equal(record.status, 'interrupted')
    assert.equal(record.errorCode, 'interrupted')
    assert.equal(record.error, INTERRUPTED_ERROR)
    assert.deepEqual(record.pendingInstructions, [])
    assert.equal(record.activeControl, null)
    assert.equal(record.watchdogTimer ?? null, null)
    assert.equal(record.timer, null)
    assert.equal(launcher.activeCount(), 0)
    assert.deepEqual(launcher.merge(emptySnapshot(20), 'sess').runs.map((item) => item.status), ['interrupted'])
    assert.throws(
      () => launcher.continueRun('crashed-run', 'sess', 'resume after crash'),
      (error) => error instanceof LaunchError && error.status === 409 && error.code === 'interrupted',
    )
    const ledgerText = fs.readFileSync(file, 'utf8')
    assert.equal(ledgerText.includes('do not restore this queued instruction'), false)
  } finally {
    launcher.stop()
  }
})

test('prune deletes expired live runs from the ledger but does not immediately discard hydrated history on startup', async () => {
  const dir = tempDir()
  const file = path.join(dir, 'subagent-monitor', 'ledger.json')
  let clock = 1000
  const launcher = new Launcher({
    monitor: { sessionCwd: () => dir },
    config: { lookbackHours: 1 },
    now: () => clock,
    store: new LedgerStore(file, { now: () => clock }),
    defaultsStore: savedDefaults(),
    runners: { codex: () => Promise.resolve({ status: 'completed', finalText: 'pruned result' }) },
  })
  let run
  try {
    run = launcher.startBackground({
      sessionId: 'sess', harness: 'codex', model: 'gpt-5', effort: 'high', permission: 'readonly', prompt: 'will expire',
    }, { cwd: dir })
    await run.promise
    assert.equal(readLedger(file).runs.length, 1)
    clock += 2 * 3600000
    launcher.prune()
    assert.equal(launcher.runs.size, 0)
    assert.equal(readLedger(file).runs.length, 0, 'pruning live history also shrinks the persisted ledger')
  } finally {
    launcher.stop()
  }

  const oldFile = path.join(dir, 'old', 'subagent-monitor', 'ledger.json')
  fs.mkdirSync(path.dirname(oldFile), { recursive: true })
  fs.writeFileSync(oldFile, JSON.stringify({
    schemaVersion: 1,
    runs: [{
      id: 'old-hydrated', sessionId: 'sess', harness: 'codex', model: 'gpt-5', modelFamily: 'gpt-5', effort: 'high',
      permission: 'readonly', cwd: dir, externalId: 'thread-old', startedAt: 10, updatedAt: 20, turnCount: 1,
      status: 'done', errorCode: '', error: '', errorDetail: '', summary: 'old but retained', title: 'old run',
    }],
    outbox: [],
  }), 'utf8')
  const hugeNow = 20 + 365 * 24 * 3600000
  const hydrated = new Launcher({
    monitor: { sessionCwd: () => dir },
    config: { lookbackHours: 1 },
    now: () => hugeNow,
    store: new LedgerStore(oldFile, { now: () => hugeNow }),
    runners: { codex: () => { throw new Error('must not run') } },
  })
  try {
    const listed = hydrated.listRuns('sess')
    assert.equal(listed.length, 1, 'hydration does not prune every historical record at startup')
    assert.equal(listed[0].runId, 'old-hydrated')
    assert.equal(listed[0].summary, 'old but retained')
    const merged = hydrated.merge(emptySnapshot(hugeNow), 'sess')
    const found = merged.runs.find((item) => item.launched === true)
    assert.ok(found, 'hydrated history remains readable through merge /state even outside the live lookback window')
    assert.equal(found.status, 'done')
    assert.equal(found.summary, 'old but retained')
    assert.equal(found.externalId, 'thread-old')
  } finally {
    hydrated.stop()
  }
})

test('hydrated done without a native session id remains notResumable; cross-session and ownership checks still apply', () => {
  const dir = tempDir()
  const file = path.join(dir, 'subagent-monitor', 'ledger.json')
  const store = new LedgerStore(file)
  store.save({
    runs: [{
      id: 'no-native', sessionId: 'sess', harness: 'codex', model: 'gpt-5', modelFamily: 'gpt-5', effort: 'high',
      permission: 'readonly', cwd: dir, externalId: '', startedAt: 10, updatedAt: 20, turnCount: 1,
      status: 'done', errorCode: '', error: '', errorDetail: '', summary: 'done without native id', title: 'no native',
    }],
    outbox: [],
  })
  const launcher = new Launcher({ monitor: { sessionCwd: () => dir }, store: new LedgerStore(file), runners: {} })
  try {
    assert.throws(
      () => launcher.continueRun('no-native', 'sess', 'continue'),
      (error) => error instanceof LaunchError && error.status === 409 && error.code === 'notResumable',
    )
    assert.throws(
      () => launcher.continueRun('no-native', 'other', 'continue'),
      (error) => error instanceof LaunchError && error.status === 404 && error.code === 'notFound',
    )
  } finally {
    launcher.stop()
  }
})

test('hydrated failed runs with a native id can continue on the same runId and inherit the persisted settings snapshot', async () => {
  const dir = tempDir()
  const file = path.join(dir, 'subagent-monitor', 'ledger.json')
  const store = new LedgerStore(file)
  store.save({
    runs: [{
      id: 'failed-hydrated', sessionId: 'sess', harness: 'codex', model: 'gpt-5', modelFamily: 'gpt-5', effort: 'high',
      permission: 'readonly', cwd: dir, externalId: 'thread-failed', startedAt: 10, updatedAt: 20, turnCount: 1,
      status: 'failed', errorCode: 'turnFailed', error: 'The external agent reported a failed turn.', errorDetail: 'old failure',
      summary: '', title: 'failed hydrated task',
      subagentSnapshot: { allowSubagents: false, maxDepth: 1, maxConcurrent: 3 },
      autoCompactThresholdTokens: 150000,
      continuation: { rootRunId: 'failed-hydrated', round: 1, source: 'start', startedAt: 10 },
    }],
    outbox: [],
  })
  let captured = null
  const launcher = new Launcher({
    monitor: { sessionCwd: () => dir },
    config: { defaultPermission: 'allow', autoCompactThresholdTokens: 999000 },
    store: new LedgerStore(file),
    defaultsStore: savedDefaults({ allowSubagents: true, maxDepth: 5, maxConcurrent: 7, threshold: 777000 }),
    runners: {
      codex: (options) => {
        captured = options
        options.onStart('thread-failed')
        return Promise.resolve({ status: 'completed', finalText: 'recovered after reload' })
      },
    },
  })
  try {
    const continued = launcher.continueRun('failed-hydrated', 'sess', 'retry after failure')
    assert.equal(continued.id, 'failed-hydrated')
    assert.equal(continued.status, 'running')
    assert.equal(continued.turnCount, 2)
    const waited = await launcher.waitRuns(['failed-hydrated'], 'sess', { timeoutMs: 1000 })
    assert.equal(waited.allDone, true)
    assert.equal(waited.runs[0].status, 'done')
    assert.equal(waited.runs[0].finalText, 'recovered after reload')
    assert.equal(waited.runs[0].errorCode, undefined)
    assert.equal(waited.runs[0].turnCount, 2)
    assert.equal(captured.resumeThreadId, 'thread-failed')
    assert.equal(captured.model, 'gpt-5')
    assert.equal(captured.effort, 'high')
    assert.equal(captured.permission, 'readonly')
    assert.equal(captured.cwd, dir)
    assert.deepEqual(captured.subagents, { allowSubagents: false, maxDepth: 1, maxConcurrent: 3 })
    assert.equal(captured.autoCompactThresholdTokens, 150000)
    assert.equal(continued.externalId, 'thread-failed')
    const ledger = readLedger(file).runs[0]
    assert.equal(ledger.status, 'done')
    assert.equal(ledger.turnCount, 2)
    assert.equal(ledger.continuation.source, 'continue')
    assert.equal(ledger.errorCode, '')
    assert.equal(ledger.externalId, 'thread-failed')
  } finally {
    launcher.stop()
  }
})

test('model tools list/wait an interrupted hydrated run and refuse explicit continue with an independent readable diagnostic', async () => {
  const dir = tempDir()
  const file = path.join(dir, 'subagent-monitor', 'ledger.json')
  const store = new LedgerStore(file)
  store.save({
    runs: [{
      id: 'interrupted-run', sessionId: 'sess', harness: 'codex', model: 'gpt-5', modelFamily: 'gpt-5', effort: 'high',
      permission: 'allow', cwd: dir, externalId: 'thread-interrupted', startedAt: 10, updatedAt: 20, turnCount: 2,
      status: 'interrupted', errorCode: 'interrupted', error: INTERRUPTED_ERROR, errorDetail: '', summary: '',
      title: 'interrupted task', continuation: { rootRunId: 'interrupted-run', round: 2, source: 'continue', startedAt: 15 },
    }],
    outbox: [],
  })
  const launcher = new Launcher({ monitor: { sessionCwd: () => dir }, store: new LedgerStore(file), runners: {} })
  try {
    const definitions = createExternalToolDefinitions({
      launcher,
      defaultsStore: { read: () => ({ version: 1, harnesses: {} }) },
      monitor: { sessionCwd: () => dir },
      config: { defaultPermission: 'readonly', launchTimeoutMs: 60000, agtCommand: 'agy', codexCommand: 'codex' },
      getDirectory: () => dir,
    })
    assert.equal(definitions.length, 9)
    const byName = (name) => definitions.find((definition) => definition.name === name)
    assert.match(byName(LIST_TOOL_NAME).description, /persistent ledger/)
    assert.match(byName(LIST_TOOL_NAME).description, /interrupted/)
    assert.match(byName(CONTINUE_TOOL_NAME).description, /interrupted/)
    assert.match(byName(CONTINUE_TOOL_NAME).description, /persistent ledger/)
    const exec = { agent: { session: { id: 'sess' } } }
    const listed = JSON.parse(await byName(LIST_RUNS_TOOL_NAME).execute({}, exec))
    assert.equal(listed.runs.length, 1)
    assert.equal(listed.runs[0].runId, 'interrupted-run')
    assert.equal(listed.runs[0].status, 'interrupted')
    assert.equal(listed.runs[0].errorCode, 'interrupted')
    assert.equal(listed.runs[0].externalId, 'thread-interrupted')
    assert.equal(listed.runs[0].turnCount, 2)
    const waited = JSON.parse(await byName(WAIT_TOOL_NAME).execute({ runIds: ['interrupted-run'], timeoutMs: 0 }, exec))
    assert.equal(waited.allDone, true)
    assert.equal(waited.runs[0].status, 'interrupted')
    await assert.rejects(
      () => byName(CONTINUE_TOOL_NAME).execute({ runId: 'interrupted-run', prompt: 'resume' }, exec),
      (error) => /interrupted by a host\/plugin reload/i.test(error.message)
        && /outcome is unverified/i.test(error.message)
        && /Verify the original native session and task state/i.test(error.message),
    )
    assert.equal(launcher.runs.get('interrupted-run').status, 'interrupted')
  } finally {
    launcher.stop()
  }
})

test('write failures never break start, completion, answer or stop and are diagnosed with a bounded message', async () => {
  const dir = tempDir()
  const diagnostics = []
  const failingStore = {
    readOnly: false,
    load: () => ({ schemaVersion: 1, runs: [], outbox: [] }),
    save: () => { throw new Error('disk full'.repeat(60)) },
  }
  let resolveRunner
  let approveOutcome
  const launcher = new Launcher({
    monitor: { sessionCwd: () => dir },
    store: failingStore,
    defaultsStore: savedDefaults(),
    logger: { warn: (line) => diagnostics.push(line) },
    runners: {
      codex: (options) => new Promise((resolve) => {
        resolveRunner = (value) => resolve({ status: 'completed', finalText: value?.finalText ?? 'ok' })
        approveOutcome = options.requestDecision
      }),
    },
  })
  const originalDiag = launcher.diag.bind(launcher)
  launcher.diag = (message) => {
    diagnostics.push(String(message))
    originalDiag(message)
  }
  try {
    const run = launcher.startBackground({
      sessionId: 'sess', harness: 'codex', model: 'gpt-5', effort: 'high', permission: 'readonly', prompt: 'still runs',
    }, { cwd: dir })
    assert.equal(run.status, 'running')
    resolveRunner({ finalText: 'completed despite disk failure' })
    await run.promise
    assert.equal(run.status, 'done')
    assert.equal(run.finalText, 'completed despite disk failure')
    assert.doesNotThrow(() => launcher.stop())
    assert.ok(diagnostics.some((line) => line.includes('ledger write') && line.includes('disk full')))
    assert.ok(diagnostics.every((line) => line.length <= 260), 'diagnostics stay bounded')
  } finally {
    launcher.stop()
  }
})

test('real Codex adapter resumes a hydrated done run with same runId/native thread and inherited persisted snapshot', async () => {
  const dir = tempDir('agm-recovery-codex-')
  const file = path.join(dir, 'subagent-monitor', 'ledger.json')
  const logFile = path.join(dir, 'codex-resume-log.json')
  try {
    await withEnv({ FAKE_CODEX_MODE: 'normal', FAKE_CODEX_LOG_FILE: logFile, FAKE_CODEX_START_DELAY_MS: undefined }, async () => {
      const first = new Launcher({
        monitor: { sessionCwd: () => dir },
        config: { codexCommand: fakeCodex, agyCommand: fakeAcp, launchTimeoutMs: 20000, defaultPermission: 'readonly' },
        store: new LedgerStore(file),
        defaultsStore: savedDefaults({ allowSubagents: false, maxDepth: 0, maxConcurrent: 2, threshold: 120000 }),
      })
      let run
      try {
        run = first.startBackground({
          sessionId: 'sess', harness: 'codex', model: 'gpt-5', effort: 'high', permission: 'readonly', prompt: 'first native turn',
        }, { cwd: dir })
        const settled = await first.waitRuns([run.id], 'sess', { timeoutMs: 15000 })
        assert.equal(settled.allDone, true)
        assert.equal(settled.runs[0].status, 'done')
        assert.equal(settled.runs[0].externalId, 'thread-1')
        assert.equal(run.externalId, 'thread-1')
      } finally {
        first.stop()
      }
      assert.equal(readLedger(file).runs[0].status, 'done')
      assert.equal(readLedger(file).runs[0].externalId, 'thread-1')

      // New launcher, new defaults: the continued turn must use the persisted snapshot, not these newer defaults.
      const second = new Launcher({
        monitor: { sessionCwd: () => dir },
        config: { codexCommand: fakeCodex, agyCommand: fakeAcp, launchTimeoutMs: 20000, defaultPermission: 'allow' },
        store: new LedgerStore(file),
        defaultsStore: savedDefaults({ allowSubagents: true, maxDepth: 3, maxConcurrent: 6, threshold: 900000 }),
      })
      try {
        const hydrated = second.runs.get(run.id)
        assert.equal(hydrated.status, 'done')
        assert.equal(hydrated.turnCount, 1)
        const continued = second.continueRun(run.id, 'sess', 'second native turn')
        assert.equal(continued.id, run.id)
        assert.equal(continued.status, 'running')
        assert.equal(continued.turnCount, 2)
        assert.equal(continued.permission, 'readonly')
        assert.equal(continued.model, 'gpt-5')
        assert.equal(continued.effort, 'high')
        assert.equal(continued.cwd, dir)
        assert.equal(continued.continuation.source, 'continue')
        assert.equal(continued.continuation.round, 2)
        const waited = await second.waitRuns([run.id], 'sess', { timeoutMs: 15000 })
        assert.equal(waited.allDone, true)
        assert.equal(waited.runs[0].status, 'done', JSON.stringify(waited.runs[0]))
        assert.equal(waited.runs[0].finalText, 'REPLY:second native turn')
        assert.equal(waited.runs[0].turnCount, 2)
        assert.equal(continued.externalId, 'thread-1')
        const ledger = readLedger(file)
        assert.equal(ledger.runs[0].status, 'done')
        assert.equal(ledger.runs[0].turnCount, 2)
        assert.equal(ledger.runs[0].externalId, 'thread-1')
        assert.equal(ledger.runs[0].continuation.source, 'continue')
        assert.equal(ledger.runs[0].continuation.round, 2)
        assert.equal(ledger.runs[0].title, 'first native turn', 'the title remains the initial prompt, not the continuation prompt')
        for (const key of ['prompt', 'turnPrompt', 'finalText']) assert.equal(key in ledger.runs[0], false, key + ' is never persisted')
        const secondLog = JSON.parse(fs.readFileSync(logFile, 'utf8'))
        const resume = secondLog.events.find((event) => event.method === 'thread/resume')
        assert.ok(resume, 'thread/resume was sent to the real Codex adapter fake')
        assert.equal(resume.params.threadId, 'thread-1')
        assert.equal(resume.params.excludeTurns, true)
        assert.equal(resume.params.cwd, dir)
        assert.equal(resume.params.model, 'gpt-5')
        assert.equal(secondLog.events.some((event) => event.method === 'thread/start'), false)
        const turnStart = secondLog.events.find((event) => event.method === 'turn/start')
        assert.equal(turnStart.params.threadId, 'thread-1')
        assert.equal(turnStart.params.input[0].text, 'second native turn')
        assert.ok(secondLog.argv.includes('features.multi_agent=false'), 'inherited disabled subagents')
        assert.ok(secondLog.argv.includes('model_auto_compact_token_limit=120000'), 'inherited old compaction threshold')
        assert.equal(secondLog.argv.includes('agents.max_depth=3'), false, 'new saved defaults do not override the snapshot')
        assert.equal(secondLog.argv.includes('model_auto_compact_token_limit=900000'), false)
      } finally {
        second.stop()
      }
    })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('real Antigravity ACP adapter resumes a hydrated done run with session/resume and no new prompt policy header', async () => {
  const dir = tempDir('agm-recovery-acp-')
  const file = path.join(dir, 'subagent-monitor', 'ledger.json')
  const logFile = path.join(dir, 'acp-resume-log.json')
  try {
    await withEnv({ FAKE_ACP_MODE: 'resume-ok', FAKE_ACP_LOG_FILE: logFile }, async () => {
      const first = new Launcher({
        monitor: { sessionCwd: () => dir },
        config: { codexCommand: fakeCodex, agyCommand: fakeAcp, launchTimeoutMs: 20000, defaultPermission: 'readonly' },
        store: new LedgerStore(file),
        defaultsStore: savedDefaults({ allowSubagents: false, maxDepth: 0, maxConcurrent: 2, threshold: 120000 }),
      })
      let run
      try {
        run = first.startBackground({
          sessionId: 'sess', harness: 'antigravity', model: 'gemini-4-neon', effort: 'high', permission: 'readonly', prompt: 'first acp turn',
        }, { cwd: dir })
        const waited = await first.waitRuns([run.id], 'sess', { timeoutMs: 15000 })
        assert.equal(waited.runs[0].status, 'done')
        assert.equal(run.externalId, 'sess-acp-1')
      } finally {
        first.stop()
      }
      const second = new Launcher({
        monitor: { sessionCwd: () => dir },
        config: { codexCommand: fakeCodex, agyCommand: fakeAcp, launchTimeoutMs: 20000, defaultPermission: 'allow' },
        store: new LedgerStore(file),
        defaultsStore: savedDefaults({ allowSubagents: true, maxDepth: 5, maxConcurrent: 8, threshold: 800000 }),
      })
      try {
        const hydrated = second.runs.get(run.id)
        assert.equal(hydrated.status, 'done')
        assert.equal(hydrated.permission, 'readonly')
        assert.deepEqual(hydrated.subagentSnapshot, { allowSubagents: false, maxDepth: 0, maxConcurrent: 2 })
        assert.equal(hydrated.autoCompactThresholdTokens, 120000)
        const continued = second.continueRun(run.id, 'sess', 'second acp turn')
        assert.equal(continued.id, run.id)
        assert.equal(continued.turnCount, 2)
        assert.equal(continued.permission, 'readonly')
        const resumed = await second.waitRuns([run.id], 'sess', { timeoutMs: 15000 })
        assert.equal(resumed.allDone, true)
        assert.equal(resumed.runs[0].status, 'done', JSON.stringify(resumed.runs[0]))
        assert.equal(resumed.runs[0].finalText, 'NEW:second acp turn')
        assert.equal(continued.externalId, 'sess-acp-1')
        const log = JSON.parse(fs.readFileSync(logFile, 'utf8'))
        const resume = log.find((event) => event.method === 'session/resume')
        assert.ok(resume, 'session/resume was sent to the real ACP adapter fake')
        assert.deepEqual(resume.params, { sessionId: 'sess-acp-1', cwd: dir, mcpServers: [] })
        assert.equal(log.some((event) => event.method === 'session/new'), false)
        assert.equal(log.some((event) => event.method === 'session/set_config_option'), false)
        const prompt = log.find((event) => event.method === 'session/prompt')
        assert.equal(prompt.params.sessionId, 'sess-acp-1')
        assert.equal(prompt.params.prompt[0].text, 'second acp turn', 'resumed turns do not prepend subagent policy again')
      } finally {
        second.stop()
      }
    })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('real native resume failures keep the original external id and persist readable failed protocol diagnostics', async () => {
  const dir = tempDir('agm-recovery-fail-')
  try {
    await withEnv({ FAKE_CODEX_MODE: 'normal', FAKE_CODEX_LOG_FILE: path.join(dir, 'codex-log.json') }, async () => {
      const codexFile = path.join(dir, 'codex', 'ledger.json')
      const first = new Launcher({
        monitor: { sessionCwd: () => dir },
        config: { codexCommand: fakeCodex, agyCommand: fakeAcp, launchTimeoutMs: 20000 },
        store: new LedgerStore(codexFile),
        defaultsStore: savedDefaults(),
      })
      let run
      try {
        run = first.startBackground({
          sessionId: 'sess', harness: 'codex', model: 'gpt-5', effort: 'high', permission: 'readonly', prompt: 'codex first',
        }, { cwd: dir })
        await first.waitRuns([run.id], 'sess', { timeoutMs: 15000 })
        assert.equal(run.externalId, 'thread-1')
      } finally {
        first.stop()
      }
      await withEnv({ FAKE_CODEX_MODE: 'resume-mismatch' }, async () => {
        const second = new Launcher({
          monitor: { sessionCwd: () => dir },
          config: { codexCommand: fakeCodex, agyCommand: fakeAcp, launchTimeoutMs: 20000 },
          store: new LedgerStore(codexFile),
          defaultsStore: savedDefaults({ allowSubagents: true, maxDepth: 3, maxConcurrent: 4, threshold: 900000 }),
        })
        try {
          second.continueRun(run.id, 'sess', 'codex resume failing')
          const waited = await second.waitRuns([run.id], 'sess', { timeoutMs: 15000 })
          assert.equal(waited.allDone, true)
          assert.equal(waited.runs[0].status, 'failed')
          assert.equal(waited.runs[0].errorCode, 'protocol')
          assert.match(waited.runs[0].errorDetail, /mismatched thread id/i)
          assert.equal(second.runs.get(run.id).externalId, 'thread-1', 'failed resume preserves the original native id')
          const ledger = readLedger(codexFile).runs[0]
          assert.equal(ledger.status, 'failed')
          assert.equal(ledger.errorCode, 'protocol')
          assert.match(ledger.errorDetail, /mismatched thread id/i)
          assert.equal(ledger.externalId, 'thread-1')
        } finally {
          second.stop()
        }
      })
    })

    await withEnv({ FAKE_ACP_MODE: 'resume-ok', FAKE_ACP_LOG_FILE: path.join(dir, 'acp-log.json') }, async () => {
      const acpFile = path.join(dir, 'acp', 'ledger.json')
      const first = new Launcher({
        monitor: { sessionCwd: () => dir },
        config: { codexCommand: fakeCodex, agyCommand: fakeAcp, launchTimeoutMs: 20000 },
        store: new LedgerStore(acpFile),
        defaultsStore: savedDefaults(),
      })
      let run
      try {
        run = first.startBackground({
          sessionId: 'sess', harness: 'antigravity', model: 'gemini-4-neon', effort: 'high', permission: 'readonly', prompt: 'acp first',
        }, { cwd: dir })
        await first.waitRuns([run.id], 'sess', { timeoutMs: 15000 })
        assert.equal(run.externalId, 'sess-acp-1')
      } finally {
        first.stop()
      }
      await withEnv({ FAKE_ACP_MODE: 'resume-mismatch' }, async () => {
        const second = new Launcher({
          monitor: { sessionCwd: () => dir },
          config: { codexCommand: fakeCodex, agyCommand: fakeAcp, launchTimeoutMs: 20000 },
          store: new LedgerStore(acpFile),
          defaultsStore: savedDefaults(),
        })
        try {
          second.continueRun(run.id, 'sess', 'acp resume failing')
          const waited = await second.waitRuns([run.id], 'sess', { timeoutMs: 15000 })
          assert.equal(waited.runs[0].status, 'failed')
          assert.equal(waited.runs[0].errorCode, 'protocol')
          assert.match(waited.runs[0].errorDetail, /mismatched session id/i)
          assert.equal(second.runs.get(run.id).externalId, 'sess-acp-1')
          const ledger = readLedger(acpFile).runs[0]
          assert.equal(ledger.status, 'failed')
          assert.equal(ledger.errorCode, 'protocol')
          assert.equal(ledger.externalId, 'sess-acp-1')
        } finally {
          second.stop()
        }
      })
    })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
