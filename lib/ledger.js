/** Versioned plugin-owned run ledger and outbox persistence with atomic writes, migration and bounded cleanup. */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { normalizeSubagentSettings, normalizePermission, HARNESSES } from './defaults.js'
import { normalizeWorkspaceView } from './lease.js'
import { clipSummary, truncateText } from './parser.js'
import { normalizeOutbox, trimOutbox, MAX_OUTBOX_ENTRIES, MAX_OUTBOX_TOMBSTONES } from './outbox.js'

export const LEDGER_SCHEMA_VERSION = 2
export const MAX_LEDGER_RUNS = 100
export const MAX_LEDGER_BYTES = 2 * 1024 * 1024
export const MAX_LEDGER_TITLE_CHARS = 110
export const MAX_LEDGER_SUMMARY_CHARS = 4000
export const MAX_LEDGER_ERROR_CHARS = 500
export const INTERRUPTED_ERROR_CODE = 'interrupted'
export const INTERRUPTED_ERROR = 'The host reloaded while this run was in progress; its outcome is unverified.'

const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/
const RUN_STATUSES = new Set(['running', 'done', 'failed', 'interrupted'])
const ROUND_SOURCES = new Set(['start', 'continue', 'steer-queue'])

/** Path of the plugin-owned ledger: $DSH_HOME/subagent-monitor/ledger.json. */
export function ledgerFilePath({ env = process.env, home = os.homedir() } = {}) {
  const root = typeof env?.DSH_HOME === 'string' && env.DSH_HOME.trim()
    ? env.DSH_HOME.trim()
    : path.join(home, '.dsh')
  return path.join(root, 'subagent-monitor', 'ledger.json')
}

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function bounded(value, max, { trim = false } = {}) {
  if (typeof value !== 'string') return ''
  const text = trim ? value.trim() : value
  if (text.length <= max) return text
  return max <= 1 ? text.slice(0, max) : text.slice(0, max - 1) + '…'
}

function finite(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function idValue(value, fallback = '') {
  if (typeof value !== 'string') return fallback
  const text = value.trim()
  return SAFE_ID_RE.test(text) ? text : fallback
}

function normalizeContinuation(raw, runId, turnCount, startedAt) {
  const source = isPlainObject(raw) && ROUND_SOURCES.has(raw.source) ? raw.source : 'start'
  const roundRaw = isPlainObject(raw) ? finite(raw.round, turnCount) : turnCount
  const round = Number.isInteger(roundRaw) && roundRaw >= 1 ? Math.min(roundRaw, 1e6) : Math.max(1, turnCount)
  return {
    rootRunId: isPlainObject(raw) ? idValue(raw.rootRunId, runId) : runId,
    round,
    source,
    startedAt: Math.max(0, finite(isPlainObject(raw) ? raw.startedAt : startedAt, startedAt)),
  }
}

/** Normalize one persisted run record; only bounded control metadata is kept (never prompts, final text, steps or secrets). */
export function normalizeLedgerRun(raw, { now = Date.now(), onLoad = false, migrateLegacyPermissions = false } = {}) {
  if (!isPlainObject(raw)) return null
  const id = idValue(raw.id ?? raw.runId)
  if (!id) return null
  const sessionId = idValue(raw.sessionId)
  if (!sessionId) return null
  if (!HARNESSES.includes(raw.harness)) return null
  let status = typeof raw.status === 'string' && RUN_STATUSES.has(raw.status) ? raw.status : 'failed'
  let errorCode = bounded(raw.errorCode, 64, { trim: true })
  let error = bounded(raw.error, MAX_LEDGER_ERROR_CHARS)
  let errorDetail = bounded(raw.errorDetail, MAX_LEDGER_ERROR_CHARS)
  if (status === 'running' && onLoad) {
    status = 'interrupted'
    errorCode = INTERRUPTED_ERROR_CODE
    error = INTERRUPTED_ERROR
    errorDetail = ''
  } else if (status === 'running' && (errorCode || error)) {
    errorCode = ''
    error = ''
    errorDetail = ''
  }
  const startedAt = Math.max(0, finite(raw.startedAt, finite(raw.updatedAt, now)))
  const updatedAt = Math.max(startedAt, finite(raw.updatedAt, startedAt))
  const turnRaw = finite(raw.turnCount, 1)
  const turnCount = Number.isInteger(turnRaw) && turnRaw >= 1 ? Math.min(turnRaw, 1e6) : 1
  const model = bounded(raw.model, 120, { trim: true })
  const modelFamily = bounded(raw.modelFamily, 120, { trim: true }) || model
  const effort = bounded(raw.effort, 24, { trim: true })
  let permission = normalizePermission(raw.permission) || 'readonly'
  if (migrateLegacyPermissions && permission === 'allow') permission = 'auto'
  const cwd = bounded(raw.cwd, 1024)
  const externalId = bounded(raw.externalId, 256, { trim: true })
  const title = truncateText(bounded(raw.title ?? raw.prompt, MAX_LEDGER_TITLE_CHARS), MAX_LEDGER_TITLE_CHARS)
  const summary = status === 'done'
    ? clipSummary(bounded(raw.summary, MAX_LEDGER_SUMMARY_CHARS, { trim: true }), MAX_LEDGER_SUMMARY_CHARS)
    : ''
  const run = {
    id,
    sessionId,
    harness: raw.harness,
    model,
    modelFamily,
    effort,
    permission,
    cwd,
    externalId,
    startedAt,
    updatedAt,
    turnCount,
    status,
    errorCode: status === 'done' ? '' : errorCode,
    error: status === 'done' ? '' : error,
    errorDetail: status === 'failed' || status === 'interrupted' ? errorDetail : '',
    summary,
    title,
    continuation: normalizeContinuation(raw.continuation, id, turnCount, startedAt),
  }
  if (status === 'failed' && !run.error) run.error = run.errorCode || 'unknown'
  if (isPlainObject(raw.subagentSnapshot)) {
    run.subagentSnapshot = normalizeSubagentSettings(raw.subagentSnapshot)
  }
  const threshold = finite(raw.autoCompactThresholdTokens, Number.NaN)
  if (Number.isFinite(threshold) && threshold >= 0) run.autoCompactThresholdTokens = Math.round(threshold)
  if (raw.workspace !== undefined) {
    const workspace = normalizeWorkspaceView(raw.workspace, { leased: false })
    if (workspace) run.workspace = { ...workspace, leased: false }
  }
  return run
}

function rawRunList(rawRuns) {
  if (Array.isArray(rawRuns)) return rawRuns
  if (isPlainObject(rawRuns)) {
    const list = []
    for (const [key, value] of Object.entries(rawRuns)) {
      if (!isPlainObject(value)) continue
      list.push(value.id || value.runId ? value : { ...value, id: key })
    }
    return list
  }
  return []
}

function activeOutboxRunIds(outbox) {
  const ids = new Set()
  for (const entry of Array.isArray(outbox) ? outbox : []) {
    if (!entry || (entry.status !== 'pending' && entry.status !== 'sent')) continue
    if (typeof entry.runId === 'string' && entry.runId) ids.add(entry.runId)
    if (Array.isArray(entry.runIds)) {
      for (const id of entry.runIds) if (typeof id === 'string' && id) ids.add(id)
    }
  }
  return ids
}

/** Bound run history: never evict running runs or runs referenced by pending/sent outbox entries. */
export function trimLedgerRuns(runs, outbox = [], { maxRuns = MAX_LEDGER_RUNS } = {}) {
  const list = Array.isArray(runs) ? runs.filter(Boolean) : []
  if (list.length <= maxRuns) return list
  const protectedIds = activeOutboxRunIds(outbox)
  const evictable = list
    .filter((run) => run.status !== 'running' && !protectedIds.has(run.id))
    .sort((left, right) => (left.updatedAt ?? left.startedAt ?? 0) - (right.updatedAt ?? right.startedAt ?? 0))
  const remove = new Set()
  let excess = list.length - maxRuns
  for (const run of evictable) {
    if (excess <= 0) break
    remove.add(run.id)
    excess -= 1
  }
  return list.filter((run) => !remove.has(run.id))
}

/** Migrate a legacy schemaVersion 0/1 (or schemaVersion-less) ledger envelope to v2. */
export function migrateLedger(raw, { now = Date.now() } = {}) {
  if (!isPlainObject(raw)) return { schemaVersion: LEDGER_SCHEMA_VERSION, runs: [], outbox: [] }
  const fromVersion = raw.schemaVersion === undefined ? 0 : raw.schemaVersion
  const state = normalizeLedgerState(raw, { now, onLoad: true, sourceSchemaVersion: fromVersion })
  state.migratedFrom = fromVersion
  return state
}

/** Normalize a ledger state (v2 shape). `onLoad` turns any stale running status into interrupted. */
export function normalizeLedgerState(raw, {
  now = Date.now(),
  onLoad = false,
  maxRuns = MAX_LEDGER_RUNS,
  maxOutboxEntries = MAX_OUTBOX_ENTRIES,
  maxOutboxTombstones = MAX_OUTBOX_TOMBSTONES,
  sourceSchemaVersion,
} = {}) {
  const source = isPlainObject(raw) ? raw : {}
  let migrateLegacyPermissions = false
  if (sourceSchemaVersion !== undefined) {
    migrateLegacyPermissions = !(Number.isInteger(sourceSchemaVersion) && sourceSchemaVersion >= LEDGER_SCHEMA_VERSION)
  } else if (source.schemaVersion !== undefined) {
    migrateLegacyPermissions = !(Number.isInteger(source.schemaVersion) && source.schemaVersion >= LEDGER_SCHEMA_VERSION)
  } else if (onLoad) {
    migrateLegacyPermissions = true
  }
  const seen = new Map()
  for (const item of rawRunList(source.runs)) {
    const run = normalizeLedgerRun(item, { now, onLoad, migrateLegacyPermissions })
    if (!run) continue
    seen.set(run.id, run)
  }
  let outbox = normalizeOutbox(source.outbox, now)
  outbox = trimOutbox(outbox, { maxEntries: maxOutboxEntries, maxTombstones: maxOutboxTombstones })
  let runs = [...seen.values()]
  runs = trimLedgerRuns(runs, outbox, { maxRuns })
  const state = {
    schemaVersion: LEDGER_SCHEMA_VERSION,
    updatedAt: Math.max(0, finite(source.updatedAt, now)),
    runs,
    outbox,
  }
  const revision = finite(source.revision, 0)
  if (revision > 0) state.revision = Math.floor(revision)
  if (typeof source.migratedFrom === 'number') state.migratedFrom = source.migratedFrom
  return state
}

function buildEnvelope(state, now) {
  const envelope = {
    schemaVersion: LEDGER_SCHEMA_VERSION,
    updatedAt: Math.max(0, finite(state.updatedAt, now)),
    revision: Number.isInteger(state.revision) && state.revision >= 0 ? state.revision : 1,
    runs: Array.isArray(state.runs) ? state.runs : [],
    outbox: Array.isArray(state.outbox) ? state.outbox : [],
  }
  return envelope
}

function safeDirEntries(fsys, dir) {
  try {
    return fsys.readdirSync(dir)
  } catch {
    return []
  }
}

/** File-backed atomic ledger store. Default is writable unless the on-disk schema is newer/unsupported or unreadable. */
export class LedgerStore {
  constructor(file, {
    fs: fsAdapter = fs,
    fault = null,
    now = () => Date.now(),
    diag = () => {},
    maxRuns = MAX_LEDGER_RUNS,
    maxBytes = MAX_LEDGER_BYTES,
    maxOutboxEntries = MAX_OUTBOX_ENTRIES,
    maxOutboxTombstones = MAX_OUTBOX_TOMBSTONES,
  } = {}) {
    this.file = file
    this.fs = fsAdapter || fs
    this.fault = typeof fault === 'function' ? fault : null
    this.now = now
    this.diag = diag
    this.maxRuns = maxRuns
    this.maxBytes = maxBytes
    this.maxOutboxEntries = maxOutboxEntries
    this.maxOutboxTombstones = maxOutboxTombstones
    this.readOnly = false
    this.degraded = null
    this.corruptBackup = null
    this.migratedFrom = null
    this.lastError = ''
    this.revision = 0
  }

  _warn(message) {
    try { this.diag(message) } catch { /* diagnostics must never break load/save */ }
  }

  _cleanupTemps() {
    const dir = path.dirname(this.file)
    const prefix = '.' + path.basename(this.file) + '.'
    for (const name of safeDirEntries(this.fs, dir)) {
      if (typeof name !== 'string' || !name.startsWith(prefix) || !name.endsWith('.tmp')) continue
      try { this.fs.unlinkSync(path.join(dir, name)) } catch { /* another process may own or have removed it */ }
    }
  }

  _quarantineCorrupt(reason) {
    const dir = path.dirname(this.file)
    const base = path.basename(this.file)
    const stamp = new Date(this.now()).toISOString().replace(/[:.]/g, '-')
    const backup = path.join(dir, base + '.corrupt-' + stamp + '-' + randomUUID().slice(0, 8))
    try {
      this.fs.renameSync(this.file, backup)
      this.corruptBackup = backup
      this._warn('ledger corrupt: ' + reason + '; quarantined as ' + path.basename(backup))
      return true
    } catch (error) {
      this.readOnly = true
      this.degraded = 'corrupt'
      this._warn('ledger corrupt: ' + reason + '; quarantine failed: ' + bounded(String(error?.message ?? error), 160))
      return false
    }
  }

  /** Read and normalize the ledger. Older versions migrate; newer/unknown versions stay untouched and make the store read-only. */
  load() {
    this.readOnly = false
    this.degraded = null
    this.corruptBackup = null
    this.migratedFrom = null
    this.lastError = ''
    this._cleanupTemps()
    let text
    try {
      text = this.fs.readFileSync(this.file, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') {
        return { schemaVersion: LEDGER_SCHEMA_VERSION, runs: [], outbox: [] }
      }
      this.readOnly = true
      this.degraded = 'read-failed'
      this.lastError = bounded(String(error?.message ?? error), 200)
      this._warn('ledger read: ' + this.lastError + '; running without persistence')
      return { schemaVersion: LEDGER_SCHEMA_VERSION, runs: [], outbox: [] }
    }
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch (error) {
      const reason = bounded(String(error?.message ?? error), 160)
      if (!this._quarantineCorrupt(reason)) return { schemaVersion: LEDGER_SCHEMA_VERSION, runs: [], outbox: [] }
      return { schemaVersion: LEDGER_SCHEMA_VERSION, runs: [], outbox: [] }
    }
    if (!isPlainObject(parsed)) {
      if (!this._quarantineCorrupt('ledger root is not a JSON object')) {
        return { schemaVersion: LEDGER_SCHEMA_VERSION, runs: [], outbox: [] }
      }
      return { schemaVersion: LEDGER_SCHEMA_VERSION, runs: [], outbox: [] }
    }
    const version = parsed.schemaVersion
    if (version === undefined || version === 0 || version === 1) {
      const fromVersion = version === undefined ? 0 : version
      try {
        const migrated = migrateLedger(parsed, { now: this.now() })
        this.migratedFrom = fromVersion
        const saved = this.save(migrated)
        return saved
      } catch (error) {
        // A failed upgrade must not throw at startup; keep what we could normalize in memory.
        this.lastError = bounded(String(error?.message ?? error), 200)
        this._warn('ledger migrate v' + fromVersion + ': ' + this.lastError)
        return normalizeLedgerState(parsed, {
          now: this.now(),
          onLoad: true,
          sourceSchemaVersion: fromVersion,
          maxRuns: this.maxRuns,
          maxOutboxEntries: this.maxOutboxEntries,
          maxOutboxTombstones: this.maxOutboxTombstones,
        })
      }
    }
    if (!Number.isInteger(version) || version < 0) {
      this.readOnly = true
      this.degraded = 'unsupported-schema'
      this.lastError = 'invalid schemaVersion'
      this._warn('ledger: unsupported schemaVersion ' + JSON.stringify(version) + '; preserving file and running read-only')
      return { schemaVersion: LEDGER_SCHEMA_VERSION, runs: [], outbox: [] }
    }
    if (version > LEDGER_SCHEMA_VERSION) {
      this.readOnly = true
      this.degraded = 'unsupported-schema'
      this.lastError = 'unsupported schemaVersion ' + version
      this._warn('ledger: schemaVersion ' + version + ' is newer than supported ' + LEDGER_SCHEMA_VERSION + '; preserving file and running read-only')
      return { schemaVersion: LEDGER_SCHEMA_VERSION, runs: [], outbox: [] }
    }
    const normalized = normalizeLedgerState(parsed, {
      now: this.now(),
      onLoad: true,
      sourceSchemaVersion: version,
      maxRuns: this.maxRuns,
      maxOutboxEntries: this.maxOutboxEntries,
      maxOutboxTombstones: this.maxOutboxTombstones,
    })
    this.revision = normalized.revision ?? 0
    return normalized
  }

  _serialize(state) {
    const normalized = normalizeLedgerState(state, {
      now: this.now(),
      onLoad: false,
      maxRuns: this.maxRuns,
      maxOutboxEntries: this.maxOutboxEntries,
      maxOutboxTombstones: this.maxOutboxTombstones,
    })
    this.revision = Math.max(this.revision + 1, normalized.revision ?? 0, 1)
    normalized.revision = this.revision
    normalized.updatedAt = this.now()
    const protectedIds = activeOutboxRunIds(normalized.outbox)
    let envelope = buildEnvelope(normalized, this.now())
    let data = JSON.stringify(envelope, null, 2) + '\n'
    // Bound total serialized bytes by dropping the oldest evictable terminal runs, never pending outbox or running runs.
    while (Buffer.byteLength(data, 'utf8') > this.maxBytes) {
      const candidates = envelope.runs
        .filter((run) => run.status !== 'running' && !protectedIds.has(run.id))
        .sort((left, right) => (left.updatedAt ?? left.startedAt ?? 0) - (right.updatedAt ?? right.startedAt ?? 0))
      if (!candidates.length) break
      const drop = candidates[0]
      envelope = { ...envelope, runs: envelope.runs.filter((run) => run.id !== drop.id) }
      data = JSON.stringify(envelope, null, 2) + '\n'
    }
    return { envelope, data }
  }

  /** Atomically persist the ledger: temp file in the same directory -> write/fsync/close -> replace. */
  save(state) {
    if (this.readOnly) throw new Error('ledger is read-only: ' + (this.degraded || 'unsupported schema'))
    const { envelope, data } = this._serialize(state)
    const directory = path.dirname(this.file)
    const temp = path.join(directory, '.' + path.basename(this.file) + '.' + process.pid + '.' + randomUUID() + '.tmp')
    let fd = null
    const hook = (point) => {
      if (this.fault) this.fault(point, { file: this.file, temp, bytes: Buffer.byteLength(data, 'utf8') })
    }
    try {
      this.fs.mkdirSync(directory, { recursive: true })
      this._cleanupTemps()
      hook('beforeOpen')
      fd = this.fs.openSync(temp, 'wx', 0o600)
      const buffer = Buffer.from(data, 'utf8')
      let offset = 0
      while (offset < buffer.length) {
        hook('write')
        const written = this.fs.writeSync(fd, buffer, offset, buffer.length - offset, offset)
        if (!Number.isInteger(written) || written <= 0) throw new Error('short write')
        offset += written
      }
      hook('fsync')
      this.fs.fsyncSync(fd)
      hook('close')
      this.fs.closeSync(fd)
      fd = null
      hook('beforeRename')
      this.fs.renameSync(temp, this.file)
    } catch (error) {
      if (fd !== null && fd !== undefined) {
        try { this.fs.closeSync(fd) } catch { /* descriptor already closed */ }
      }
      try { this.fs.unlinkSync(temp) } catch { /* temp may never have been created or already renamed */ }
      this.lastError = bounded(String(error?.message ?? error), 200)
      throw error
    }
    this._cleanupTemps()
    this.lastError = ''
    return envelope
  }
}

export { normalizeOutbox, trimOutbox }
