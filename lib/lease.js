/** Durable per-workspace write leases and bounded workspace metadata normalization. */

import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export const WORKSPACE_MODES = Object.freeze(['auto', 'in-place'])
export const WORKSPACE_LEASE_SCHEMA_VERSION = 1
export const MAX_LEASE_KEY_CHARS = 4096
export const MAX_WORKSPACE_BRANCH_CHARS = 200
export const CLEANUP_WORKSPACE_TOOL_NAME = 'cleanup_external_agent_workspace'

const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/
const SHA256_RE = /^[0-9a-f]{64}$/
const COMMIT_RE = /^[0-9a-f]{7,64}$/
// Keep ownership across plugin reloads while a previous runner is winding down.
const liveLeaseInstances = process[Symbol.for('antigravity-monitor.liveLeaseInstances')] ??= new Map()

/** Error carrying a stable workspace failure code and a readable, bounded message. */
export class WorkspaceError extends Error {
  constructor(code, message, detail = '') {
    super(message || code)
    this.name = 'WorkspaceError'
    this.code = code
    if (detail) this.detail = String(detail).slice(0, 500)
  }
}

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function boundedText(value, max) {
  if (typeof value !== 'string') return ''
  return value.length <= max ? value : value.slice(0, Math.max(1, max - 1)) + '…'
}

function boundedId(value) {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  return SAFE_ID_RE.test(text) ? text : ''
}

function sha256Hex(value) {
  return createHash('sha256').update(String(value), 'utf8').digest('hex')
}

function clipPath(value, max = 240) {
  const text = String(value ?? '')
  return text.length > max ? '…' + text.slice(-(max - 1)) : text
}

/** Canonical comparison form of a workspace path: resolved, real path when known, case-folded on Windows. */
export function normalizeWorkspaceKey(value) {
  if (typeof value !== 'string' || !value.trim()) return ''
  let resolved = path.resolve(value)
  const root = path.parse(resolved).root
  if (resolved.length > root.length) resolved = resolved.replace(/[\\/]+$/, '')
  if (process.platform === 'win32') resolved = resolved.toLowerCase()
  return resolved
}

/** Normalize additive run/ledger workspace metadata to the bounded public whitelist. */
export function normalizeWorkspaceView(raw, { leased } = {}) {
  if (!isPlainObject(raw)) return null
  const mode = raw.mode === 'worktree' || raw.mode === 'in-place' ? raw.mode : ''
  if (!mode) return null
  const result = { mode, owned: mode === 'worktree' && raw.owned === true }
  if (typeof raw.branch === 'string') {
    const branch = raw.branch.trim()
    if (branch && branch.length <= MAX_WORKSPACE_BRANCH_CHARS && !/[\u0000-\u001f\u007f\s]/.test(branch)) {
      result.branch = branch
    }
  }
  if (typeof raw.baseCommit === 'string' && COMMIT_RE.test(raw.baseCommit)) result.baseCommit = raw.baseCommit
  result.writable = raw.writable === true
  result.leased = typeof leased === 'boolean' ? leased : raw.leased === true
  if (raw.degraded === 'notGit') result.degraded = 'notGit'
  if (typeof raw.workspaceId === 'string' && SAFE_ID_RE.test(raw.workspaceId)) result.workspaceId = raw.workspaceId
  return result
}

/** Default host PID liveness probe; never scans or kills processes. */
export function defaultIsPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code !== 'ESRCH'
  }
}

/** Git probes and local checkouts must use the selected directory, even inside a Git hook. */
export function workspaceGitEnv(readOnly = true) {
  const env = { ...process.env }
  for (const name of Object.keys(env)) {
    if (/^GIT_(DIR|COMMON_DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|OPTIONAL_LOCKS)$/i.test(name)) delete env[name]
  }
  return {
    ...env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1',
    GIT_ALLOW_PROTOCOL: 'file', GIT_LFS_SKIP_SMUDGE: '1',
    ...(readOnly ? { GIT_OPTIONAL_LOCKS: '0' } : {}),
  }
}

// Git also reports "not a git repository" for some damaged .git directories.
export function outsideGit(cwd, error) {
  if (!/fatal: not a git repository \(or any (?:of the )?parent/i.test(String(error?.stderr))) return false
  const ceilings = (process.env.GIT_CEILING_DIRECTORIES || '').split(path.delimiter).filter(Boolean).map(normalizeWorkspaceKey)
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    if (ceilings.includes(normalizeWorkspaceKey(dir))) return true
    try {
      fs.lstatSync(path.join(dir, '.git'))
      return false
    } catch (cause) {
      if (cause.code !== 'ENOENT') return false
    }
    if (dir === path.dirname(dir)) return true
  }
}

function validateLeaseRecord(parsed, canonicalKey) {
  if (!isPlainObject(parsed)) return { ok: false, reason: 'not an object' }
  if (parsed.schemaVersion !== WORKSPACE_LEASE_SCHEMA_VERSION) return { ok: false, reason: 'unsupported schemaVersion' }
  const leaseId = boundedId(parsed.leaseId)
  const tokenHash = typeof parsed.tokenHash === 'string' && SHA256_RE.test(parsed.tokenHash) ? parsed.tokenHash : ''
  const key = typeof parsed.key === 'string' && parsed.key.length > 0 && parsed.key.length <= MAX_LEASE_KEY_CHARS ? parsed.key : ''
  const instanceId = boundedId(parsed.instanceId)
  const runId = typeof parsed.runId === 'string' ? parsed.runId.slice(0, 128) : null
  const sessionId = typeof parsed.sessionId === 'string' ? parsed.sessionId.slice(0, 128) : null
  const pid = Number.isInteger(parsed.pid) && parsed.pid > 0 ? parsed.pid : 0
  const createdAt = typeof parsed.createdAt === 'number' && Number.isFinite(parsed.createdAt) ? parsed.createdAt : NaN
  const updatedAt = typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : NaN
  if (!leaseId || !tokenHash || !key || !instanceId || runId === null || sessionId === null || !pid
    || !Number.isFinite(createdAt) || !Number.isFinite(updatedAt)) {
    return { ok: false, reason: 'missing or invalid lease fields' }
  }
  if (canonicalKey && key !== canonicalKey) return { ok: false, reason: 'lease key does not match this workspace' }
  return {
    ok: true,
    record: { schemaVersion: WORKSPACE_LEASE_SCHEMA_VERSION, leaseId, tokenHash, key, runId, sessionId, instanceId, pid, createdAt, updatedAt },
  }
}

/**
 * Durable write-lease manager. One lease file per canonical physical workspace key;
 * created atomically with O_EXCL and released only with the owning token.
 */
export class LeaseManager {
  constructor({
    root,
    git = 'git',
    pid,
    instanceId,
    isPidAlive = defaultIsPidAlive,
    now = () => Date.now(),
    diag = () => {},
    gitTimeoutMs = 5000,
  } = {}) {
    if (typeof root !== 'string' || !root.trim()) throw new Error('LeaseManager requires a lease directory root')
    this.dir = root
    this.git = git
    this.pid = Number.isInteger(pid) ? pid : process.pid
    this.instanceId = typeof instanceId === 'string' && SAFE_ID_RE.test(instanceId)
      ? instanceId
      : 'leaseinst_' + randomUUID().replace(/-/g, '')
    this.isPidAlive = typeof isPidAlive === 'function' ? isPidAlive : defaultIsPidAlive
    this.now = now
    this.diag = typeof diag === 'function' ? diag : () => {}
    this.gitTimeoutMs = gitTimeoutMs
    this.disposed = false
    this.handles = new WeakSet()
    liveLeaseInstances.set(this.instanceId, { pid: this.pid, outstanding: 0, disposed: false })
  }

  _emitDiag(message) {
    try { this.diag(message) } catch { /* diagnostics must not break lease operations */ }
  }

  /** Resolve the canonical physical workspace identity: real path, Git worktree top-level when inside Git, case-folded on Windows. */
  canonicalKey(cwd, expectedCommonDir) {
    if (typeof cwd !== 'string' || !cwd.trim()) {
      throw new WorkspaceError('workspaceUnavailable', 'The run working directory is missing; cannot resolve the workspace write lease.')
    }
    let real
    try {
      real = fs.realpathSync(path.resolve(cwd))
    } catch {
      throw new WorkspaceError('workspaceUnavailable', 'The run working directory "' + clipPath(cwd) + '" does not exist or cannot be resolved; a writable run needs an existing directory.')
    }
    let stat
    try {
      stat = fs.statSync(real)
    } catch {
      throw new WorkspaceError('workspaceUnavailable', 'The run working directory "' + clipPath(cwd) + '" cannot be read; a writable run needs an existing directory.')
    }
    if (!stat.isDirectory()) {
      throw new WorkspaceError('workspaceUnavailable', 'The run working directory "' + clipPath(cwd) + '" is not a directory.')
    }
    let top = real
    try {
      const output = execFileSync(this.git, ['-C', real, '-c', 'core.longpaths=true', 'rev-parse', '--show-toplevel', ...(expectedCommonDir ? ['--git-common-dir'] : [])], {
        encoding: 'utf8',
        timeout: this.gitTimeoutMs,
        maxBuffer: 64 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        env: workspaceGitEnv(),
      })
      const trimmed = String(output ?? '').trim()
      if (expectedCommonDir) {
        const [root, common] = trimmed.split(/\r?\n/)
        top = fs.realpathSync(root)
        if (normalizeWorkspaceKey(top) !== normalizeWorkspaceKey(cwd) ||
          normalizeWorkspaceKey(fs.realpathSync(path.resolve(real, common))) !== normalizeWorkspaceKey(expectedCommonDir)) {
          throw new Error('managed worktree identity changed')
        }
      } else if (trimmed) top = fs.realpathSync(trimmed)
    } catch (error) {
      if (expectedCommonDir || !outsideGit(real, error)) {
        throw new WorkspaceError('workspaceUnavailable', 'Could not determine the Git worktree root for the write lease. Check Git and the repository before retrying.')
      }
    }
    return normalizeWorkspaceKey(top)
  }

  _fileFor(canonicalKey) {
    return path.join(this.dir, sha256Hex(canonicalKey) + '.json')
  }

  _readRecordFor(file, canonicalKey) {
    let text
    try {
      const stat = fs.lstatSync(file)
      if (!stat.isFile() || stat.size > 32 * 1024) return { status: 'corrupt', reason: 'invalid lease file' }
      text = fs.readFileSync(file, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') return { status: 'missing' }
      return { status: 'corrupt', reason: 'unreadable (' + String(error?.code || 'error').slice(0, 40) + ')' }
    }
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch {
      return { status: 'corrupt', reason: 'invalid JSON' }
    }
    const validated = validateLeaseRecord(parsed, canonicalKey)
    if (!validated.ok) return { status: 'corrupt', reason: validated.reason }
    return { status: 'ok', record: validated.record }
  }

  _isStale(record) {
    if (record.pid === this.pid) return !liveLeaseInstances.has(record.instanceId)
    let alive = true
    try {
      alive = this.isPidAlive(record.pid) !== false
    } catch {
      alive = true
    }
    return !alive
  }

  _corruptError(file, reason) {
    return new WorkspaceError(
      'workspaceLeaseCorrupt',
      'The workspace write lease record at "' + clipPath(file) + '" is corrupt or unreadable (' + reason
        + '); refusing to start a writable run or overwrite it. Inspect that file and, only after confirming no DSH process is using this workspace, delete it and retry.',
    )
  }

  _busyError(canonicalKey) {
    return new WorkspaceError(
      'workspaceBusy',
      'Another active writable external agent run is already using this workspace (' + clipPath(canonicalKey)
        + '). Wait for it to finish before starting another writable run there. Read-only runs are not blocked.',
    )
  }

  /** Acquire the exclusive writable lease for a workspace; throws WorkspaceError workspaceBusy/corrupt/unavailable. */
  acquire({ cwd, key, expectedCommonDir, runId = '', sessionId = '' } = {}) {
    if (this.disposed) {
      throw new WorkspaceError('workspaceUnavailable', 'The workspace lease manager has been disposed; the plugin is stopping.')
    }
    const canonicalKey = typeof key === 'string' && key ? normalizeWorkspaceKey(key) : this.canonicalKey(cwd, expectedCommonDir)
    if (!canonicalKey || canonicalKey.length > MAX_LEASE_KEY_CHARS) throw new WorkspaceError('workspaceUnavailable', 'Could not resolve the canonical workspace path for the write lease.')
    const file = this._fileFor(canonicalKey)
    const token = randomUUID()
    const tokenHash = sha256Hex(token)
    const leaseId = 'lease_' + randomUUID().replace(/-/g, '')
    const runText = typeof runId === 'string' && runId ? boundedText(runId.trim(), 128) : ''
    const sessionText = typeof sessionId === 'string' && sessionId ? boundedText(sessionId.trim(), 128) : ''
    const now = this.now()
    const record = {
      schemaVersion: WORKSPACE_LEASE_SCHEMA_VERSION,
      leaseId,
      tokenHash,
      key: canonicalKey,
      runId: runText,
      sessionId: sessionText,
      instanceId: this.instanceId,
      pid: this.pid,
      createdAt: now,
      updatedAt: now,
    }
    const serialized = JSON.stringify(record) + '\n'
    let dirReady = false
    for (let attempt = 0; attempt < 8; attempt += 1) {
      if (!dirReady) {
        try {
          fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 })
          dirReady = true
        } catch (error) {
          throw new WorkspaceError('workspaceUnavailable', 'Could not create the lease directory "' + clipPath(this.dir) + '": ' + String(error?.code || 'error'))
        }
      }
      let fd = null
      try {
        fd = fs.openSync(file, 'wx', 0o600)
        fs.writeFileSync(fd, serialized, 'utf8')
        try { fs.fsyncSync(fd) } catch { /* best-effort durability */ }
        fs.closeSync(fd)
        fd = null
        const inst = liveLeaseInstances.get(this.instanceId)
        if (inst) inst.outstanding += 1
        const handle = { leaseId, token, key: canonicalKey, file, released: false }
        this.handles.add(handle)
        return handle
      } catch (error) {
        if (fd !== null) {
          try { fs.closeSync(fd) } catch { /* already closed */ }
          try { fs.unlinkSync(file) } catch { /* our partial file may not exist */ }
        }
        if (error?.code !== 'EEXIST') {
          throw new WorkspaceError('workspaceUnavailable', 'Could not write the workspace write lease at "' + clipPath(file) + '": ' + String(error?.code || 'error'))
        }
      }
      const existing = this._readRecordFor(file, canonicalKey)
      if (existing.status === 'missing') continue
      if (existing.status === 'corrupt') throw this._corruptError(file, existing.reason)
      if (!this._isStale(existing.record)) throw this._busyError(canonicalKey)
      // Serialize competing reclaimers of this exact stale owner. Never rename a
      // potentially newer lease out of the way, even briefly.
      const claim = file + '.reclaim-' + existing.record.leaseId
      try {
        fs.writeFileSync(claim, '', { flag: 'wx', mode: 0o600 })
      } catch {
        throw new WorkspaceError('workspaceBusy', 'A stale lease is being reclaimed. Retry or inspect "' + clipPath(claim) + '" if the problem persists.')
      }
      try {
        const current = this._readRecordFor(file, canonicalKey)
        if (current.status === 'ok' && current.record.leaseId === existing.record.leaseId
          && current.record.tokenHash === existing.record.tokenHash && this._isStale(current.record)) fs.unlinkSync(file)
      } catch {
        throw new WorkspaceError('workspaceBusy', 'Could not reclaim the stale workspace lease. Inspect "' + clipPath(file) + '".')
      } finally {
        try { fs.unlinkSync(claim) } catch { /* unique to the stale owner */ }
      }
    }
    throw this._busyError(canonicalKey)
  }

  /** Release a held lease; token-checked so a stale handle never deletes a newer owner's record. */
  release(handle) {
    if (!handle || typeof handle !== 'object' || typeof handle.file !== 'string' || !handle.file) return false
    if (handle.released || !this.handles.delete(handle)) return false
    handle.released = true
    const inst = liveLeaseInstances.get(this.instanceId)
    if (inst && inst.outstanding > 0) inst.outstanding -= 1
    if (inst && inst.disposed && inst.outstanding === 0) liveLeaseInstances.delete(this.instanceId)
    let removed = false
    try {
      const existing = this._readRecordFor(handle.file, handle.key)
      if (existing.status === 'ok') {
        if (existing.record.leaseId === handle.leaseId && existing.record.tokenHash === sha256Hex(handle.token)) {
          try {
            fs.unlinkSync(handle.file)
            removed = true
          } catch (error) {
            if (error?.code !== 'ENOENT') this._emitDiag('lease release: ' + String(error?.code || 'error'))
          }
        } else {
          this._emitDiag('lease release: token mismatch; preserved newer lease record')
        }
      } else if (existing.status === 'corrupt') {
        this._emitDiag('lease release: lease record unreadable; left untouched')
      }
    } catch (error) {
      this._emitDiag('lease release: ' + String(error?.code || error).slice(0, 80))
    }
    return removed
  }

  /** Read-only lease inspection for previews and cleanup. */
  inspectKey(key) {
    const canonicalKey = normalizeWorkspaceKey(key)
    const file = this._fileFor(canonicalKey)
    const existing = this._readRecordFor(file, canonicalKey)
    if (existing.status === 'missing') return { state: 'none', key: canonicalKey, file }
    if (existing.status === 'corrupt') return { state: 'corrupt', key: canonicalKey, file, reason: existing.reason }
    if (!this._isStale(existing.record)) {
      return {
        state: 'active',
        key: canonicalKey,
        file,
        owner: { leaseId: existing.record.leaseId, runId: existing.record.runId, pid: existing.record.pid, createdAt: existing.record.createdAt },
      }
    }
    return { state: 'stale', key: canonicalKey, file, owner: { leaseId: existing.record.leaseId, runId: existing.record.runId, pid: existing.record.pid, createdAt: existing.record.createdAt } }
  }

  /** Mark this owner instance disposed; outstanding leases keep it live until their runners settle and release. */
  dispose() {
    this.disposed = true
    const inst = liveLeaseInstances.get(this.instanceId)
    if (inst) {
      inst.disposed = true
      if (inst.outstanding === 0) liveLeaseInstances.delete(this.instanceId)
    }
  }
}
