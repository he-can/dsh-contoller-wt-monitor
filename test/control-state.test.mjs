import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { apply, STATE_PATH } from '../index.js'
import { Launcher, mergeLauncherRuns } from '../lib/launcher.js'
import { LedgerStore, LEDGER_SCHEMA_VERSION } from '../lib/ledger.js'

const EMPTY_SNAPSHOT = (runs = [], now = 10000) => ({
  generatedAt: now,
  limits: { lookbackHours: 24, maxRuns: 50 },
  poll: { intervalMs: 1000, pollCount: 1, lastPollAt: now, lastScanAt: now },
  session: { id: 'sess-1', logFound: true, promptCount: runs.length, matchedCount: 0 },
  runs,
  totalRecent: runs.length,
  diagnostics: [],
})

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeFakeHost(routes = []) {
  const listeners = new Map()
  return {
    routes,
    logger: { warn() {}, error() {}, info() {} },
    get() { return undefined },
    on(event, fn) {
      const list = listeners.get(event) || []
      list.push(fn)
      listeners.set(event, list)
      return () => {}
    },
    effect(fn) {
      const cleanup = fn()
      return typeof cleanup === 'function' ? cleanup : () => {}
    },
    inject() {},
    webServer: {
      register(entry) {
        routes.push(entry)
        return () => {}
      },
    },
  }
}

async function invokeRoute(route, { method = 'GET', url = STATE_PATH, headers = {}, peer = { principal: { kind: 'owner' } } } = {}) {
  const req = new EventEmitter()
  req.method = method
  req.url = url
  req.headers = headers
  const resHeaders = {}
  let body = ''
  let ended = false
  const res = {
    statusCode: 200,
    setHeader(name, value) { resHeaders[name.toLowerCase()] = String(value) },
    getHeader(name) { return resHeaders[name.toLowerCase()] },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) body += String(chunk)
      ended = true
    },
  }
  await route.handler(req, res, peer)
  assert.equal(ended, true, 'response ended')
  return {
    status: res.statusCode,
    headers: resHeaders,
    rawBody: body,
    body: body ? JSON.parse(body) : null,
  }
}

test('mergeLauncherRuns builds safe control state for log-merged, synthesized, hydrated, log-only and cross-session runs', () => {
  const now = 10000
  const rawExternalMerged = 'thread-0123456789abcdef-merged'
  const rawExternalSynth = 'conv-fedcba9876543210-synth'
  const rawExternalLog = 'conv-1122334455667788-logonly'
  const rawSecretQueue = 'TOP_SECRET_QUEUED_PROMPT_XYZ'

  const snapshot = EMPTY_SNAPSHOT([
    {
      key: 'codex:merged',
      harness: 'codex',
      externalId: rawExternalMerged,
      status: 'running',
      title: 'Merged run',
      startedAt: 1000,
      updatedAt: 5000,
      matched: false,
      matchedTool: null,
      steps: [],
    },
    {
      key: 'antigravity:logonly',
      harness: 'antigravity',
      externalId: rawExternalLog,
      status: 'done',
      title: 'Log-only run',
      startedAt: 1000,
      updatedAt: 4000,
      matched: true,
      matchedTool: 'antigravity',
      steps: [],
    },
  ], now)

  const launches = [
    {
      id: 'run-merged-1',
      key: 'launch:run-merged-1',
      sessionId: 'sess-1',
      harness: 'codex',
      externalId: rawExternalMerged,
      prompt: 'Merged run',
      status: 'running',
      startedAt: 1000,
      updatedAt: 6000,
      turnCount: 2,
      continuation: { rootRunId: 'run-merged-1', round: 2, source: 'steer-queue', startedAt: 4000 },
      pendingInstructions: [rawSecretQueue, 'SECOND_SECRET_INSTRUCTION'],
      controller: { secretHandle: true },
      activeControl: { steer() {} },
    },
    {
      id: 'run-synth-1',
      key: 'launch:run-synth-1',
      sessionId: 'sess-1',
      harness: 'antigravity',
      externalId: rawExternalSynth,
      prompt: 'Synth run',
      status: 'running',
      startedAt: 2000,
      updatedAt: 7000,
      turnCount: 1,
      continuation: { rootRunId: 'run-synth-1', round: 1, source: 'start', startedAt: 2000 },
      pendingInstructions: ['SYNTH_SECRET_Q'],
    },
    {
      id: 'run-hydrated-done',
      key: 'launch:run-hydrated-done',
      sessionId: 'sess-1',
      harness: 'codex',
      externalId: 'thread-hydrated-done-123456',
      prompt: 'Hydrated done',
      status: 'done',
      startedAt: 500,
      updatedAt: 600,
      turnCount: 3,
      continuation: { rootRunId: 'run-hydrated-done', round: 3, source: 'continue', startedAt: 550 },
      pendingInstructions: ['SHOULD_NOT_COUNT'],
      _hydrated: true,
    },
    {
      id: 'run-hydrated-int',
      key: 'launch:run-hydrated-int',
      sessionId: 'sess-1',
      harness: 'antigravity',
      externalId: 'conv-hydrated-int-abcdef',
      prompt: 'Hydrated interrupted',
      status: 'interrupted',
      startedAt: 400,
      updatedAt: 450,
      turnCount: 2,
      continuation: { rootRunId: 'run-hydrated-int', round: 2, source: 'steer-queue', startedAt: 420 },
      _hydrated: true,
    },
    {
      id: 'run-other-sess',
      key: 'launch:run-other-sess',
      sessionId: 'sess-other',
      harness: 'codex',
      externalId: 'thread-other-session-999999',
      prompt: 'Other session run',
      status: 'running',
      startedAt: 3000,
      updatedAt: 8000,
      turnCount: 4,
      pendingInstructions: ['OTHER_SECRET'],
    },
  ]

  const merged = mergeLauncherRuns(snapshot, launches, 'sess-1', now)
  const byKey = key => merged.runs.find(r => r.key === key)

  // Log-merged live run
  const m = byKey('launch:run-merged-1')
  assert.deepEqual(m.control, {
    turnCount: 2,
    queuedCount: 2,
    pendingApprovalCount: 0,
    pendingQuestionCount: 0,
    continuation: { round: 2, source: 'steer-queue' },
    recovered: false,
    nativeShortId: 'thread-0…rged',
  })
  assert.equal(JSON.stringify(m.control).includes(rawExternalMerged), false)
  assert.equal(JSON.stringify(m.control).includes(rawSecretQueue), false)
  assert.equal(JSON.stringify(m).includes(rawSecretQueue), false)

  // Synthesized live run
  const s = byKey('launch:run-synth-1')
  assert.deepEqual(s.control, {
    turnCount: 1,
    queuedCount: 1,
    pendingApprovalCount: 0,
    pendingQuestionCount: 0,
    continuation: { round: 1, source: 'start' },
    recovered: false,
    nativeShortId: 'conv-fed…ynth',
  })
  assert.equal(JSON.stringify(s).includes('SYNTH_SECRET_Q'), false)

  // Hydrated done
  const hd = byKey('launch:run-hydrated-done')
  assert.deepEqual(hd.control, {
    turnCount: 3,
    queuedCount: 0,
    pendingApprovalCount: 0,
    pendingQuestionCount: 0,
    continuation: { round: 3, source: 'continue' },
    recovered: true,
    nativeShortId: 'thread-h…3456',
  })

  // Hydrated interrupted
  const hi = byKey('launch:run-hydrated-int')
  assert.deepEqual(hi.control, {
    turnCount: 2,
    queuedCount: 0,
    pendingApprovalCount: 0,
    pendingQuestionCount: 0,
    continuation: { round: 2, source: 'steer-queue' },
    recovered: true,
    nativeShortId: 'conv-hyd…cdef',
  })

  // Log-only run defaults
  const lo = byKey('antigravity:logonly')
  assert.deepEqual(lo.control, {
    turnCount: 1,
    queuedCount: 0,
    pendingApprovalCount: 0,
    pendingQuestionCount: 0,
    continuation: { round: 1, source: 'start' },
    recovered: false,
    nativeShortId: 'conv-112…only',
  })

  // Cross-session run has queuedCount: 0 and matched: false
  const other = byKey('launch:run-other-sess')
  assert.equal(other.matched, false)
  assert.equal(other.control.queuedCount, 0)
  assert.equal(JSON.stringify(other).includes('OTHER_SECRET'), false)
})

test('Launcher tracks queuedCount, steer-queue turns, continueRun, pending approval/question counts, revision bumps and ledger reload without leaking secrets', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agm-control-state-'))
  try {
    const ledgerFile = path.join(dir, 'ledger.json')
    const store1 = new LedgerStore(ledgerFile)
    let clock = 10000
    let agyIdSeq = 0
    const agyTurns = []
    const codexTurns = []
    const launcher = new Launcher({
      monitor: { snapshot: () => EMPTY_SNAPSHOT([], clock), now: () => clock, sessionCwd: () => dir },
      store: store1,
      now: () => clock,
      runners: {
        antigravity: async (opts) => {
          const turn = deferred()
          agyTurns.push({ opts, turn })
          const extId = opts.resumeSessionId || (agyIdSeq++ === 0 ? 'conv-agy-live-1234567890abcdef' : 'conv-agy-cancel-9876543210fedcba')
          opts.onStart?.(extId)
          return turn.promise
        },
        codex: async (opts) => {
          const turn = deferred()
          codexTurns.push({ opts, turn })
          opts.onStart?.('thread-codex-live-abcdef1234567890')
          opts.onControl?.({
            steer: async () => ({ ok: true }),
          })
          return turn.promise
        },
      },
    })

    // 1. Antigravity steer queueing + revision bump + turn transition
    const run = launcher.startBackground({
      sessionId: 'sess-1',
      harness: 'antigravity',
      model: 'm1',
      effort: 'low',
      permission: 'readonly',
      prompt: 'first task',
      cwd: dir,
    })
    await Promise.resolve()
    assert.equal(agyTurns.length, 1)

    let snap = launcher.merge(EMPTY_SNAPSHOT([], clock), 'sess-1')
    assert.equal(snap.runs.length, 1)
    assert.deepEqual(snap.runs[0].control, {
      turnCount: 1,
      queuedCount: 0,
      pendingApprovalCount: 0,
      pendingQuestionCount: 0,
      continuation: { round: 1, source: 'start' },
      recovered: false,
      nativeShortId: 'conv-agy…cdef',
    })

    const revBeforeQueue = launcher.revision
    const SECRET_STEER = 'SECRET_STEER_PAYLOAD_DO_NOT_LEAK'
    assert.deepEqual(await launcher.steerRun(run.id, 'sess-1', SECRET_STEER), { delivery: 'queued' })
    assert.ok(launcher.revision > revBeforeQueue, 'queueing steer bumps revision')

    snap = launcher.merge(EMPTY_SNAPSHOT([], clock), 'sess-1')
    assert.equal(snap.runs[0].control.queuedCount, 1)
    assert.equal(JSON.stringify(snap).includes(SECRET_STEER), false, 'queued instruction never appears in /state')

    // Pending approval and question counted separately, then cleared on answer
    const revBeforeOpen = launcher.revision
    const approvalPromise = agyTurns[0].opts.requestDecision({
      harness: 'antigravity',
      kind: 'permission',
      type: 'approval',
      title: 'Run test',
      summary: 'npm test',
      options: [
        { id: 'allow_once', label: 'Allow once', kind: 'allow_once' },
        { id: 'reject_once', label: 'Reject once', kind: 'reject_once' },
      ],
    })
    const questionPromise = agyTurns[0].opts.requestDecision({
      harness: 'antigravity',
      kind: 'userInput',
      type: 'question',
      title: 'API key',
      questions: [{ id: 'token', header: 'Token', question: 'Enter token', options: [], isOther: false, isSecret: true }],
    })
    assert.ok(launcher.revision > revBeforeOpen, 'opening interactions bumps revision')

    snap = launcher.merge(EMPTY_SNAPSHOT([], clock), 'sess-1')
    assert.equal(snap.runs[0].control.pendingApprovalCount, 1)
    assert.equal(snap.runs[0].control.pendingQuestionCount, 1)
    // Cross-session view sees nothing
    const otherSnap = launcher.merge(EMPTY_SNAPSHOT([], clock), 'sess-other')
    assert.equal(otherSnap.runs.length, 0)

    const [approvalReq, questionReq] = snap.runs[0].requests
    const SECRET_ANSWER = 'sk-ultra-secret-answer-value'
    const revBeforeAnswer = launcher.revision
    launcher.answerRequest(run.id, 'sess-1', approvalReq.requestId, { choice: 'allow_once' })
    launcher.answerRequest(run.id, 'sess-1', questionReq.requestId, { answers: { token: [SECRET_ANSWER] } })
    assert.ok(launcher.revision > revBeforeAnswer, 'answering interactions bumps revision')
    await approvalPromise
    await questionPromise

    snap = launcher.merge(EMPTY_SNAPSHOT([], clock), 'sess-1')
    assert.equal(snap.runs[0].control.pendingApprovalCount, 0)
    assert.equal(snap.runs[0].control.pendingQuestionCount, 0)
    assert.equal(JSON.stringify(snap).includes(SECRET_ANSWER), false, 'secret answer never appears in /state')

    // Finish turn 1 -> queued prompt automatically becomes turn 2 (steer-queue)
    agyTurns[0].turn.resolve({ finalText: 'turn 1 done' })
    for (let i = 0; i < 6; i += 1) await Promise.resolve()
    assert.equal(agyTurns.length, 2)
    snap = launcher.merge(EMPTY_SNAPSHOT([], clock), 'sess-1')
    assert.equal(snap.runs[0].control.turnCount, 2)
    assert.equal(snap.runs[0].control.queuedCount, 0)
    assert.deepEqual(snap.runs[0].control.continuation, { round: 2, source: 'steer-queue' })

    // Finish turn 2 -> explicit continueRun -> turn 3 (continue)
    agyTurns[1].turn.resolve({ finalText: 'turn 2 done' })
    for (let i = 0; i < 6; i += 1) await Promise.resolve()
    launcher.continueRun(run.id, 'sess-1', 'turn 3 prompt')
    await Promise.resolve()
    assert.equal(agyTurns.length, 3)
    snap = launcher.merge(EMPTY_SNAPSHOT([], clock), 'sess-1')
    assert.equal(snap.runs[0].control.turnCount, 3)
    assert.deepEqual(snap.runs[0].control.continuation, { round: 3, source: 'continue' })
    agyTurns[2].turn.resolve({ finalText: 'turn 3 done' })
    for (let i = 0; i < 6; i += 1) await Promise.resolve()

    // 2. Codex native injected steer stays queuedCount: 0
    const codexRun = launcher.startBackground({
      sessionId: 'sess-1',
      harness: 'codex',
      model: 'gpt-5',
      effort: 'high',
      permission: 'readonly',
      prompt: 'codex task',
      cwd: dir,
    })
    await Promise.resolve()
    assert.deepEqual(await launcher.steerRun(codexRun.id, 'sess-1', 'inline steer'), { delivery: 'injected' })
    snap = launcher.merge(EMPTY_SNAPSHOT([], clock), 'sess-1')
    const codexView = snap.runs.find(r => r.key === 'launch:' + codexRun.id)
    assert.equal(codexView.control.queuedCount, 0)

    // Queue one steer on codex? Actually test cancel clears queued on a new antigravity run
    const cancelRun = launcher.startBackground({
      sessionId: 'sess-1',
      harness: 'antigravity',
      model: 'm1',
      effort: 'low',
      permission: 'readonly',
      prompt: 'will cancel',
      cwd: dir,
    })
    await Promise.resolve()
    await launcher.steerRun(cancelRun.id, 'sess-1', 'queued then cancelled')
    snap = launcher.merge(EMPTY_SNAPSHOT([], clock), 'sess-1')
    assert.equal(snap.runs.find(r => r.key === 'launch:' + cancelRun.id).control.queuedCount, 1)
    launcher.cancel(cancelRun.id, 'sess-1')
    snap = launcher.merge(EMPTY_SNAPSHOT([], clock), 'sess-1')
    assert.equal(snap.runs.find(r => r.key === 'launch:' + cancelRun.id).control.queuedCount, 0)

    // 3. Stop persists still-running codex run as interrupted; verify ledger v2 whitelist
    launcher.stop()
    const rawLedger = JSON.parse(fs.readFileSync(ledgerFile, 'utf8'))
    assert.equal(rawLedger.schemaVersion, LEDGER_SCHEMA_VERSION)
    assert.equal(rawLedger.schemaVersion, 2)
    for (const entry of rawLedger.runs) {
      assert.equal('control' in entry, false, 'live control object is not persisted in ledger')
      assert.equal('queuedCount' in entry, false)
      assert.equal('pendingApprovalCount' in entry, false)
      assert.equal('pendingQuestionCount' in entry, false)
      assert.equal('pendingInstructions' in entry, false)
    }

    // 4. Reload from ledger: done run and interrupted run are hydrated with recovered: true, queued=0, pending=0
    const store2 = new LedgerStore(ledgerFile)
    const reloaded = new Launcher({
      monitor: { snapshot: () => EMPTY_SNAPSHOT([], clock + 1000), now: () => clock + 1000, sessionCwd: () => dir },
      store: store2,
      now: () => clock + 1000,
    })
    const reloadedSnap = reloaded.merge(EMPTY_SNAPSHOT([], clock + 1000), 'sess-1')
    const rDone = reloadedSnap.runs.find(r => r.key === 'launch:' + run.id)
    assert.ok(rDone)
    assert.equal(rDone.status, 'done')
    assert.deepEqual(rDone.control, {
      turnCount: 3,
      queuedCount: 0,
      pendingApprovalCount: 0,
      pendingQuestionCount: 0,
      continuation: { round: 3, source: 'continue' },
      recovered: true,
      nativeShortId: 'conv-agy…cdef',
    })
    const rInt = reloadedSnap.runs.find(r => r.key === 'launch:' + codexRun.id)
    assert.equal(rInt.status, 'interrupted')
    assert.deepEqual(rInt.control, {
      turnCount: 1,
      queuedCount: 0,
      pendingApprovalCount: 0,
      pendingQuestionCount: 0,
      continuation: { round: 1, source: 'start' },
      recovered: true,
      nativeShortId: 'thread-c…7890',
    })
    reloaded.stop()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('/state route returns control state, honors ETag 304 when unchanged, and refreshes ETag after revision bump', async () => {
  const prevHome = process.env.DSH_HOME
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agm-state-etag-'))
  process.env.DSH_HOME = tmp
  let cleanup = () => {}
  try {
    const ledgerDir = path.join(tmp, 'subagent-monitor')
    fs.mkdirSync(ledgerDir, { recursive: true })
    fs.writeFileSync(path.join(ledgerDir, 'ledger.json'), JSON.stringify({
      schemaVersion: 2,
      updatedAt: Date.now(),
      revision: 1,
      runs: [
        {
          id: 'hist-1',
          sessionId: 'sess-etag',
          harness: 'codex',
          model: 'gpt-5',
          effort: 'high',
          permission: 'readonly',
          cwd: tmp,
          externalId: 'thread-etag-0123456789abcdef',
          startedAt: Date.now() - 5000,
          updatedAt: Date.now() - 1000,
          turnCount: 2,
          status: 'done',
          summary: 'All done',
          title: 'Initial run',
          continuation: { rootRunId: 'hist-1', round: 2, source: 'continue', startedAt: Date.now() - 3000 },
        },
      ],
      outbox: [],
    }), 'utf8')

    const routes = []
    const host = makeFakeHost(routes)
    const disposers = []
    host.effect = (fn) => {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    }
    cleanup = () => { while (disposers.length) disposers.pop()() }
    apply(host, { pollIntervalMs: 60000 })
    const stateRoute = routes.find(r => r.path === STATE_PATH)
    assert.ok(stateRoute)

    const r1 = await invokeRoute(stateRoute, { url: STATE_PATH + '?sessionId=sess-etag' })
    assert.equal(r1.status, 200)
    assert.ok(r1.headers.etag)
    assert.equal(r1.body.runs.length, 1)
    assert.deepEqual(r1.body.runs[0].control, {
      turnCount: 2,
      queuedCount: 0,
      pendingApprovalCount: 0,
      pendingQuestionCount: 0,
      continuation: { round: 2, source: 'continue' },
      recovered: true,
      nativeShortId: 'thread-e…cdef',
    })
    assert.equal(JSON.stringify(r1.body.runs[0].control).includes('thread-etag-0123456789abcdef'), false)

    // Repeat with same ETag -> 304 Not Modified
    const r2 = await invokeRoute(stateRoute, {
      url: STATE_PATH + '?sessionId=sess-etag',
      headers: { 'if-none-match': r1.headers.etag },
    })
    assert.equal(r2.status, 304)

    // Different session sees empty list with no leakage
    const rOther = await invokeRoute(stateRoute, { url: STATE_PATH + '?sessionId=sess-other' })
    assert.equal(rOther.status, 200)
    assert.equal(rOther.body.runs.length, 0)

    // Verify ledger change invalidates cache via new Host restart
    cleanup()
    disposers.length = 0
    routes.length = 0
    fs.writeFileSync(path.join(ledgerDir, 'ledger.json'), JSON.stringify({
      schemaVersion: 2,
      updatedAt: Date.now() + 1000,
      revision: 2,
      runs: [
        {
          id: 'hist-1',
          sessionId: 'sess-etag',
          harness: 'codex',
          model: 'gpt-5',
          effort: 'high',
          permission: 'readonly',
          cwd: tmp,
          externalId: 'thread-etag-0123456789abcdef',
          startedAt: Date.now() - 5000,
          updatedAt: Date.now(),
          turnCount: 3,
          status: 'done',
          summary: 'Continued done',
          title: 'Initial run',
          continuation: { rootRunId: 'hist-1', round: 3, source: 'continue', startedAt: Date.now() - 500 },
        },
      ],
      outbox: [],
    }), 'utf8')
    apply(host, { pollIntervalMs: 60000 })
    const stateRoute2 = routes.find(r => r.path === STATE_PATH)
    const r3 = await invokeRoute(stateRoute2, {
      url: STATE_PATH + '?sessionId=sess-etag',
      headers: { 'if-none-match': r1.headers.etag },
    })
    assert.equal(r3.status, 200)
    assert.equal(r3.body.runs[0].control.turnCount, 3)
  } finally {
    cleanup()
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
