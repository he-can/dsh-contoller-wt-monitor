import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  LEDGER_SCHEMA_VERSION,
  MAX_LEDGER_RUNS,
  MAX_LEDGER_BYTES,
  INTERRUPTED_ERROR,
  INTERRUPTED_ERROR_CODE,
  LedgerStore,
  ledgerFilePath,
  migrateLedger,
  normalizeLedgerRun,
  normalizeLedgerState,
  trimLedgerRuns,
} from '../lib/ledger.js'
import {
  MAX_OUTBOX_ENTRIES,
  MAX_OUTBOX_TOMBSTONES,
  OUTBOX_ERROR_CATEGORIES,
  classifyOutboxError,
  normalizeOutboxEntry,
  normalizeOutboxErrorCategory,
  trimOutbox,
} from '../lib/outbox.js'

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agm-ledger-test-'))
}

function runRecord(overrides = {}) {
  return {
    id: 'run-1',
    sessionId: 'sess-1',
    harness: 'codex',
    model: 'gpt-5',
    modelFamily: 'gpt-5',
    effort: 'high',
    permission: 'readonly',
    cwd: 'C:\\work',
    externalId: 'thread-1',
    startedAt: 1000,
    updatedAt: 2000,
    turnCount: 2,
    status: 'done',
    errorCode: '',
    error: '',
    errorDetail: '',
    summary: 'bounded summary',
    title: 'task title',
    continuation: { rootRunId: 'run-1', round: 2, source: 'continue', startedAt: 1500 },
    subagentSnapshot: { allowSubagents: false, maxDepth: 0, maxConcurrent: 2 },
    autoCompactThresholdTokens: 180000,
    ...overrides,
  }
}

test('ledgerFilePath uses the plugin-owned directory under $DSH_HOME or the user home fallback', () => {
  const dir = tempDir()
  try {
    assert.equal(ledgerFilePath({ env: { DSH_HOME: dir } }), path.join(dir, 'subagent-monitor', 'ledger.json'))
    assert.equal(
      ledgerFilePath({ env: { DSH_HOME: '  ' }, home: dir }),
      path.join(dir, '.dsh', 'subagent-monitor', 'ledger.json'),
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('LedgerStore atomically persists versioned bounded control metadata without prompts, final text, secrets or internals', () => {
  const dir = tempDir()
  try {
    const file = path.join(dir, 'subagent-monitor', 'ledger.json')
    const store = new LedgerStore(file, { now: () => 5000 })
    const secret = 'sk-secret-should-never-persist'
    const raw = runRecord({
      prompt: 'FULL RAW PROMPT ' + secret,
      finalText: 'FULL FINAL TEXT '.repeat(80) + secret,
      pendingInstructions: ['queued secret instruction ' + secret],
      controller: { secret },
      timer: { secret },
      observedSteps: [{ text: 'secret raw log ' + secret }],
      interactions: { answer: secret },
      apiKey: secret,
      finalTextLeak: secret,
    })
    store.save({ schemaVersion: LEDGER_SCHEMA_VERSION, runs: [raw], outbox: [] })
    const text = fs.readFileSync(file, 'utf8')
    const envelope = JSON.parse(text)
    assert.equal(envelope.schemaVersion, 2)
    assert.equal(envelope.runs.length, 1)
    const saved = envelope.runs[0]
    assert.equal(saved.id, 'run-1')
    assert.equal(saved.title, 'task title')
    assert.equal(saved.summary, 'bounded summary')
    assert.equal(saved.externalId, 'thread-1')
    assert.equal(saved.turnCount, 2)
    assert.deepEqual(saved.subagentSnapshot, { allowSubagents: false, maxDepth: 0, maxConcurrent: 2 })
    assert.equal(saved.autoCompactThresholdTokens, 180000)
    assert.equal(saved.continuation.source, 'continue')
    for (const forbidden of ['prompt', 'finalText', 'pendingInstructions', 'controller', 'timer', 'observedSteps', 'interactions', 'apiKey', 'finalTextLeak']) {
      assert.equal(forbidden in saved, false, forbidden + ' must not be persisted')
    }
    assert.equal(text.includes(secret), false, 'arbitrary secret content never reaches the ledger')

    const loaded = store.load()
    assert.equal(loaded.schemaVersion, 2)
    assert.equal(loaded.runs[0].status, 'done')
    assert.equal(loaded.runs[0].summary, 'bounded summary')
    assert.equal('prompt' in loaded.runs[0], false)
    assert.equal(JSON.stringify(loaded).includes(secret), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('ledger normalization tolerates missing fields, caps strings, turns loading running into interrupted and keeps done/failed metadata', () => {
  const normalized = normalizeLedgerRun({
    id: 'r1',
    sessionId: 's1',
    harness: 'antigravity',
    status: 'running',
    finalText: 'SHOULD NOT BE USED',
    prompt: 'P'.repeat(400),
    title: 'T'.repeat(400),
    errorDetail: 'D'.repeat(2000),
  }, { now: 9000, onLoad: true })
  assert.equal(normalized.status, 'interrupted')
  assert.equal(normalized.errorCode, INTERRUPTED_ERROR_CODE)
  assert.equal(normalized.error, INTERRUPTED_ERROR)
  assert.equal(normalized.title.length, 110)
  assert.equal(normalized.permission, 'readonly')
  assert.equal('finalText' in normalized, false)
  assert.equal('prompt' in normalized, false)

  const missing = normalizeLedgerState({ runs: { legacyKey: { sessionId: 's', harness: 'codex', status: 'done', summary: 'S'.repeat(9000) } } }, { now: 1 })
  assert.equal(missing.runs.length, 1)
  assert.equal(missing.runs[0].id, 'legacyKey')
  assert.equal(missing.runs[0].summary.length <= 4000, true)
  assert.deepEqual(missing.outbox, [])
  assert.deepEqual(normalizeLedgerState(null).runs, [])
  assert.equal(normalizeLedgerRun({ id: 'bad id', sessionId: 's', harness: 'codex' }), null)
})

test('schemaVersion 0 and 1 migrate to v2 (legacy allow -> auto) while v2 allow is kept and unknown newer schema is read-only', () => {
  const dir = tempDir()
  try {
    const file = path.join(dir, 'ledger.json')
    const legacy = { schemaVersion: 0, runs: [runRecord({ status: 'running', permission: 'allow' })] }
    fs.writeFileSync(file, JSON.stringify(legacy), 'utf8')
    const store = new LedgerStore(file, { now: () => 7000 })
    const migrated = store.load()
    assert.equal(migrated.schemaVersion, 2)
    assert.equal(migrated.runs[0].status, 'interrupted')
    assert.equal(migrated.runs[0].permission, 'auto')
    assert.equal(store.migratedFrom, 0)
    assert.equal(store.readOnly, false)
    const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.equal(onDisk.schemaVersion, 2)
    assert.equal(onDisk.runs[0].status, 'interrupted')
    assert.equal(onDisk.runs[0].permission, 'auto')

    const v1 = {
      schemaVersion: 1,
      runs: [
        runRecord({ id: 'old-allow', permission: 'allow', status: 'done' }),
        runRecord({ id: 'old-auto', permission: 'auto', status: 'done' }),
        runRecord({ id: 'old-ro', permission: 'readonly', status: 'done' }),
      ],
    }
    fs.writeFileSync(file, JSON.stringify(v1), 'utf8')
    const v1Store = new LedgerStore(file, { now: () => 7500 })
    const v1Migrated = v1Store.load()
    assert.equal(v1Migrated.schemaVersion, 2)
    assert.equal(v1Store.migratedFrom, 1)
    assert.equal(v1Migrated.runs.find((r) => r.id === 'old-allow').permission, 'auto')
    assert.equal(v1Migrated.runs.find((r) => r.id === 'old-auto').permission, 'auto')
    assert.equal(v1Migrated.runs.find((r) => r.id === 'old-ro').permission, 'readonly')
    // Reloading migrated v2 is idempotent and does not trigger another migration.
    const reloaded = new LedgerStore(file, { now: () => 7600 }).load()
    assert.equal(reloaded.schemaVersion, 2)
    assert.equal(reloaded.runs.find((r) => r.id === 'old-allow').permission, 'auto')

    // v2 allow remains allow across save/load.
    v1Store.save({ schemaVersion: 2, runs: [runRecord({ id: 'new-allow', permission: 'allow', status: 'done' })], outbox: [] })
    const v2Reloaded = new LedgerStore(file, { now: () => 7700 }).load()
    assert.equal(v2Reloaded.schemaVersion, 2)
    assert.equal(v2Reloaded.runs.find((r) => r.id === 'new-allow').permission, 'allow')

    const migratedDirect = migrateLedger({ runs: [runRecord({ status: 'running', permission: 'allow' })] }, { now: 1 })
    assert.equal(migratedDirect.schemaVersion, 2)
    assert.equal(migratedDirect.runs[0].status, 'interrupted')
    assert.equal(migratedDirect.runs[0].permission, 'auto')

    const futureText = JSON.stringify({ schemaVersion: 99, futureField: { keep: 'exactly' }, runs: [runRecord()] }, null, 2) + '\n'
    fs.writeFileSync(file, futureText, 'utf8')
    const diagnostics = []
    const future = new LedgerStore(file, { diag: (line) => diagnostics.push(line), now: () => 8000 })
    const loaded = future.load()
    assert.equal(future.readOnly, true)
    assert.equal(future.degraded, 'unsupported-schema')
    assert.deepEqual(loaded.runs, [])
    assert.equal(diagnostics.some((line) => line.includes('schemaVersion 99') && line.includes('read-only')), true)
    assert.throws(() => future.save({ runs: [], outbox: [] }), /read-only/)
    assert.equal(fs.readFileSync(file, 'utf8'), futureText, 'future ledger must never be overwritten or rewritten')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('corrupt ledger is quarantined with diagnostic evidence and a fresh valid ledger can be written', () => {
  const dir = tempDir()
  try {
    const file = path.join(dir, 'ledger.json')
    fs.writeFileSync(file, '{"schemaVersion":1,"runs":[', 'utf8')
    const diagnostics = []
    const store = new LedgerStore(file, { diag: (line) => diagnostics.push(line), now: () => 123456789 })
    const loaded = store.load()
    assert.deepEqual(loaded.runs, [])
    assert.equal(store.readOnly, false)
    assert.ok(store.corruptBackup)
    assert.equal(fs.existsSync(store.corruptBackup), true)
    assert.equal(fs.readFileSync(store.corruptBackup, 'utf8'), '{"schemaVersion":1,"runs":[')
    assert.equal(diagnostics.some((line) => line.includes('ledger corrupt') && line.includes('quarantined')), true)
    store.save({ runs: [runRecord()], outbox: [] })
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).schemaVersion, 2)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('atomic write failure leaves the old ledger intact, cleans the temp file, and a retry succeeds', () => {
  const dir = tempDir()
  try {
    const file = path.join(dir, 'ledger.json')
    let faultPoint = ''
    const baseFs = fs
    const adapter = new Proxy(baseFs, {
      get(target, prop, receiver) {
        if (prop === 'writeSync') {
          return (fd, buffer, offset, length, position) => {
            if (faultPoint === 'partial-write') {
              baseFs.writeSync(fd, buffer, offset, Math.max(1, Math.floor(length / 2)), position)
              throw new Error('disk full halfway')
            }
            return baseFs.writeSync(fd, buffer, offset, length, position)
          }
        }
        return Reflect.get(target, prop, receiver)
      },
    })
    let now = 1000
    const store = new LedgerStore(file, {
      fs: adapter,
      fault: (point) => {
        if (faultPoint && faultPoint === point) throw new Error('injected fault at ' + point)
      },
      now: () => now,
    })
    store.save({ runs: [runRecord({ summary: 'old content', updatedAt: 1000 })], outbox: [] })
    const oldText = fs.readFileSync(file, 'utf8')
    const beforeTemps = fs.readdirSync(dir).filter((name) => name.includes('.tmp'))
    assert.deepEqual(beforeTemps, [])

    for (const fault of ['beforeRename', 'partial-write', 'write', 'fsync', 'beforeOpen']) {
      faultPoint = fault
      now += 1000
      assert.throws(() => store.save({ runs: [runRecord({ summary: 'new content', updatedAt: now })], outbox: [] }), new RegExp(fault === 'partial-write' ? 'disk full halfway' : 'injected fault|disk full'))
      assert.equal(fs.readFileSync(file, 'utf8'), oldText, fault + ': old ledger remains intact')
      assert.deepEqual(fs.readdirSync(dir).filter((name) => name.endsWith('.tmp')), [], fault + ': temp file cleaned')
    }
    faultPoint = ''
    now += 1000
    store.save({ runs: [runRecord({ summary: 'new content', updatedAt: now })], outbox: [] })
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).runs[0].summary, 'new content')
    assert.deepEqual(fs.readdirSync(dir).filter((name) => name.endsWith('.tmp')), [])

    const stale = path.join(dir, '.ledger.json.999.stale.tmp')
    fs.writeFileSync(stale, 'stale', 'utf8')
    store.load()
    assert.equal(fs.existsSync(stale), false, 'stale temp files in the same directory are swept on load')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('capacity cleanup bounds runs, total bytes and tombstones while never evicting running, outbox-referenced runs, or pending outbox items', () => {
  const dir = tempDir()
  try {
    const file = path.join(dir, 'ledger.json')
    const runs = []
    for (let i = 0; i < 130; i += 1) {
      runs.push(runRecord({ id: 'done-' + i, startedAt: i, updatedAt: i + 10, externalId: 'ext-' + i }))
    }
    runs.push(runRecord({ id: 'running-1', status: 'running', startedAt: 1, updatedAt: 2, summary: '' }))
    runs.push(runRecord({ id: 'pinned-1', startedAt: 0, updatedAt: 1, summary: 'pinned outbox need' }))
    const outbox = []
    for (let i = 0; i < 150; i += 1) {
      outbox.push({
        key: 'completion:old:' + i, type: 'completion', status: 'delivered', sessionId: 'sess-1', runId: 'old-' + i,
        attempts: 1, createdAt: i, updatedAt: i, deliveredAt: i + 1, messageId: 'm' + i,
      })
    }
    for (let i = 0; i < 5; i += 1) {
      outbox.push({
        key: 'completion:pending:' + i, type: 'completion', status: 'pending', sessionId: 'sess-1', runId: 'pinned-1',
        attempts: 0, createdAt: 9000, updatedAt: 9000, nextAttemptAt: 9000,
      })
      outbox.push({
        key: 'watchdog:pending:' + i, type: 'watchdog', status: 'sent', sessionId: 'sess-1', runId: 'running-1',
        attempts: 1, createdAt: 9001, updatedAt: 9001, messageId: 'msg-' + i,
      })
    }
    const store = new LedgerStore(file, { maxRuns: 100, maxBytes: 2 * 1024 * 1024, maxOutboxTombstones: 10, maxOutboxEntries: 40 })
    store.save({ runs, outbox })
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.equal(saved.runs.length <= 100, true)
    assert.ok(saved.runs.some((run) => run.id === 'running-1'), 'running run is never evicted')
    assert.ok(saved.runs.some((run) => run.id === 'pinned-1'), 'run referenced by active outbox is protected')
    assert.ok(saved.runs.some((run) => run.id === 'done-129'), 'newest terminal run retained')
    assert.equal(saved.runs.some((run) => run.id === 'done-0'), false, 'oldest terminal run evicted first')
    const active = saved.outbox.filter((entry) => entry.status === 'pending' || entry.status === 'sent')
    const tombstones = saved.outbox.filter((entry) => entry.status === 'delivered' || entry.status === 'superseded')
    assert.equal(active.length, 10, 'all pending/sent items are retained regardless of tombstone capacity')
    assert.equal(tombstones.length <= 10, true)
    assert.equal(saved.outbox.length <= 40, true)
    assert.ok(tombstones.every((entry) => Number(entry.updatedAt) >= 140), 'newest tombstones kept, oldest dropped')

    const sizeDir = tempDir()
    try {
      const sizeFile = path.join(sizeDir, 'ledger.json')
      const bigRuns = []
      for (let i = 0; i < 8; i += 1) bigRuns.push(runRecord({ id: 'big-' + i, updatedAt: i + 1, summary: 'S'.repeat(4000) }))
      const small = new LedgerStore(sizeFile, { maxBytes: 6000 })
      small.save({ runs: bigRuns, outbox: [] })
      const sizeText = fs.readFileSync(sizeFile, 'utf8')
      assert.ok(Buffer.byteLength(sizeText, 'utf8') <= 6000)
      assert.ok(JSON.parse(sizeText).runs.length < 8)
    } finally {
      fs.rmSync(sizeDir, { recursive: true, force: true })
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('outbox error categories are a fixed whitelist and never raw exception messages', () => {
  assert.equal(OUTBOX_ERROR_CATEGORIES.includes('agent_offline'), true)
  assert.equal(normalizeOutboxErrorCategory('no live agent for session SECRET_1'), 'agent_offline')
  assert.equal(normalizeOutboxErrorCategory('message discarded'), 'message_discarded')
  assert.equal(normalizeOutboxErrorCategory('agent disposed'), 'agent_disposed')
  assert.equal(normalizeOutboxErrorCategory('reconcile unavailable'), 'reconcile_unavailable')
  assert.equal(normalizeOutboxErrorCategory('SECRET_ARBITRARY_999'), 'notifier_failed')
  assert.equal(classifyOutboxError(Object.assign(new Error('SECRET_RAW'), { code: 'followup_unavailable' })), 'followup_unavailable')
  assert.equal(classifyOutboxError(new Error('no live agent for session SECRET_2')), 'agent_offline')
  assert.equal(classifyOutboxError(new Error('SECRET_RAW_2')), 'notifier_failed')
  assert.equal(classifyOutboxError(Object.assign(new Error('SECRET_RAW_3'), { code: 'SECRET_CODE' })), 'notifier_failed')
  for (const category of OUTBOX_ERROR_CATEGORIES) assert.equal(category.includes('SECRET'), false)
})

test('outbox normalization drops unknown fields/status and trim helpers protect active entries', () => {
  const entry = normalizeOutboxEntry({
    key: 'completion:s:k', type: 'completion', status: 'sent', sessionId: 's', runId: 'r', runIds: ['r'], attempts: 2,
    messageId: 'msg-1', secret: 'do-not-keep', text: 'full text do-not-keep', createdAt: 10, updatedAt: 20,
    lastError: 'E'.repeat(500), extra: { answer: 'secret' },
  }, 30)
  assert.equal(entry.status, 'sent')
  assert.equal(entry.lastError, 'notifier_failed', 'arbitrary persisted error text is replaced by a fixed safe category')
  assert.equal(entry.lastError.includes('E'), false)
  assert.equal('secret' in entry, false)
  assert.equal('text' in entry, false)
  assert.equal('extra' in entry, false)
  assert.equal(normalizeOutboxEntry({ key: 'x', type: 'completion', sessionId: 's', status: 'mystery' }, 1).status, 'superseded')
  const many = []
  for (let i = 0; i < MAX_OUTBOX_ENTRIES + 20; i += 1) {
    many.push({ key: 't' + i, type: 'completion', status: i % 2 ? 'delivered' : 'superseded', sessionId: 's', updatedAt: i })
  }
  many.push({ key: 'active', type: 'interaction', status: 'pending', sessionId: 's', updatedAt: 0 })
  const trimmed = trimOutbox(many)
  assert.equal(trimmed.some((item) => item.key === 'active'), true)
  assert.equal(trimmed.filter((item) => item.status !== 'pending' && item.status !== 'sent').length <= Math.min(MAX_OUTBOX_TOMBSTONES, MAX_OUTBOX_ENTRIES - 1), true)
  assert.equal(trimLedgerRuns([runRecord({ id: 'a', updatedAt: 1 }), runRecord({ id: 'b', updatedAt: 2 })], [], { maxRuns: 1 }).map((run) => run.id).join(','), 'b')
  assert.equal(MAX_LEDGER_RUNS, 100)
  assert.equal(MAX_LEDGER_BYTES > 0, true)
})
