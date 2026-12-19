/** Plugin-owned Git worktree registry, isolated workspace inheritance, rollback and explicit cleanup. */

import { execFile, execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import {
  CLEANUP_WORKSPACE_TOOL_NAME,
  LeaseManager,
  MAX_WORKSPACE_BRANCH_CHARS,
  WORKSPACE_MODES,
  WorkspaceError,
  normalizeWorkspaceKey,
  normalizeWorkspaceView,
  outsideGit,
  workspaceGitEnv,
} from './lease.js'

export { CLEANUP_WORKSPACE_TOOL_NAME, LeaseManager, WORKSPACE_MODES, WorkspaceError, normalizeWorkspaceKey, normalizeWorkspaceView }

export const WORKSPACES_SCHEMA_VERSION = 1
export const MAX_WORKSPACE_RECORDS = 200
export const MAX_INHERIT_ENTRIES = 50000
export const MAX_INHERIT_BYTES = 2 * 1024 * 1024 * 1024
export const MAX_INHERIT_SUBMODULES = 100
export const MAX_WORKSPACE_PATH_CHARS = 2048
export const MAX_CLEANUP_LIST = 20

const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/
const SHA_RE = /^[0-9a-f]{8,64}$/
const COMMIT_RE = /^[0-9a-f]{7,64}$/
const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/
const REGISTRY_STATES = new Set(['creating', 'active', 'removed', 'failed'])

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function sha256Hex(value) {
  return createHash('sha256').update(String(value), 'utf8').digest('hex')
}

function clipText(value, max = 300) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text.length > max ? text.slice(0, Math.max(1, max - 1)) + '…' : text
}

function clipPath(value, max = 240) {
  return clipText(value, max)
}

function safeErrorMessage(error) {
  return clipText(String(error?.message ?? error ?? 'unknown error'), 400)
}

function fsErrorMessage(error) {
  const code = typeof error?.code === 'string' ? error.code : ''
  const text = clipText(String(error?.message ?? error ?? 'error'), 160)
  return code && !text.includes(code) ? code + ': ' + text : text
}

function splitZ(raw) {
  const text = String(raw ?? '')
  if (!text) return []
  return text.split('\0').filter((item, index, list) => item.length > 0 || index < list.length - 1)
}

/**
 * Resolve a plugin data root to its canonical physical path even when the tail does not exist yet:
 * realpath the nearest existing ancestor, then append the remaining normalized segments.
 */
export function canonicalWorkspaceRoot(root) {
  if (typeof root !== 'string' || !root.trim()) return path.resolve(root || '')
  const absolute = path.resolve(root)
  const trailing = []
  let current = absolute
  while (true) {
    try {
      const resolved = typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(current) : fs.realpathSync(current)
      const base = path.resolve(resolved)
      return trailing.length ? path.resolve(base, ...trailing.reverse()) : base
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') return absolute
      const parent = path.dirname(current)
      if (parent === current) return absolute
      trailing.push(path.basename(current))
      current = parent
    }
  }
}

function canonicalPathForCompare(value) {
  const resolved = path.resolve(value)
  try {
    const real = typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(resolved) : fs.realpathSync(resolved)
    return normalizeWorkspaceKey(real)
  } catch {
    return normalizeWorkspaceKey(resolved)
  }
}

function parseWorktreeBlocks(raw) {
  const blocks = []
  let current = null
  const flush = () => {
    if (current) blocks.push(current)
    current = null
  }
  for (const line of String(raw ?? '').split('\0')) {
    if (!line.trim()) {
      flush()
      continue
    }
    if (line.startsWith('worktree ')) {
      flush()
      current = { path: line.slice('worktree '.length), head: '', branchRef: '', bare: false, detached: false, locked: false, lockReason: '', prunable: '' }
      continue
    }
    if (!current) continue
    if (line === 'bare') current.bare = true
    else if (line === 'detached') current.detached = true
    else if (line.startsWith('HEAD ')) current.head = line.slice('HEAD '.length)
    else if (line.startsWith('branch ')) current.branchRef = line.slice('branch '.length)
    else if (line === 'locked' || line.startsWith('locked ')) {
      current.locked = true
      current.lockReason = line.slice('locked'.length).trim()
    } else if (line === 'prunable' || line.startsWith('prunable ')) {
      current.prunable = line.slice('prunable'.length).trim() || 'prunable'
    }
  }
  flush()
  return blocks
}

function splitFields(record, count) {
  const parts = []
  let start = 0
  for (let i = 0; i < count; i += 1) {
    const index = record.indexOf(' ', start)
    if (index < 0) return null
    parts.push(record.slice(start, index))
    start = index + 1
  }
  parts.push(record.slice(start))
  return parts
}

function parseIndexEntries(raw) {
  const entries = []
  for (const record of splitZ(raw)) {
    const tab = record.indexOf('\t')
    if (tab < 0) continue
    const meta = record.slice(0, tab).split(' ')
    if (meta.length < 3) continue
    const mode = meta[0]
    const oid = meta[1]
    const stage = meta[2]
    const entryPath = record.slice(tab + 1)
    if (!entryPath) continue
    entries.push({ mode, oid, stage, path: entryPath })
  }
  return entries
}

function parseTags(raw) {
  const tags = new Map()
  for (const record of splitZ(raw)) {
    if (record.length < 3 || record[1] !== ' ') continue
    tags.set(record.slice(2), record[0])
  }
  return tags
}

/** Split a Git-relative path into safe segments; rejects absolute paths, drive/colon forms and parent traversal. */
function safeRelativeSegments(relPath) {
  if (typeof relPath !== 'string' || !relPath || relPath.includes('\0')) return null
  let text = relPath
  if (text.endsWith('/')) text = text.replace(/\/+$/, '')
  if (!text) return null
  if (text.startsWith('/') || text.startsWith('\\')) return null
  if (/^[A-Za-z]:/.test(text)) return null
  if (process.platform === 'win32' && (text.includes('\\') || text.includes(':'))) return null
  const segments = text.split('/')
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..' || segment.toLowerCase() === '.git') return null
    if (process.platform === 'win32') {
      if (/[<>"|?*\u0000-\u001f]/.test(segment)) return null
      if (/[ .]$/.test(segment)) return null
    }
  }
  return segments
}

function defaultSlug(nowMs) {
  const stamp = new Date(nowMs).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
  return 'agm-' + stamp + '-' + randomUUID().replace(/-/g, '').slice(0, 8)
}

function normalizeRegistryRecord(raw) {
  if (!isPlainObject(raw)) return null
  const id = typeof raw.id === 'string' && SAFE_ID_RE.test(raw.id) ? raw.id : ''
  const sessionId = typeof raw.sessionId === 'string' && SAFE_ID_RE.test(raw.sessionId) ? raw.sessionId : ''
  const runId = typeof raw.runId === 'string' && SAFE_ID_RE.test(raw.runId) ? raw.runId : ''
  const repoFingerprint = typeof raw.repoFingerprint === 'string' && SHA_RE.test(raw.repoFingerprint) ? raw.repoFingerprint : ''
  const repoCommonDir = typeof raw.repoCommonDir === 'string' ? raw.repoCommonDir.trim() : ''
  const workspacePath = typeof raw.path === 'string' ? raw.path.trim() : ''
  const branch = typeof raw.branch === 'string' ? raw.branch.trim() : ''
  const baseCommit = typeof raw.baseCommit === 'string' && COMMIT_RE.test(raw.baseCommit) ? raw.baseCommit : ''
  const state = typeof raw.state === 'string' && REGISTRY_STATES.has(raw.state) ? raw.state : ''
  const createdAt = typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : 0
  const updatedAt = typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : createdAt
  if (!id || !sessionId || !repoFingerprint || !repoCommonDir || !workspacePath || !branch || !baseCommit || !state) return null
  if (repoCommonDir.length > MAX_WORKSPACE_PATH_CHARS || workspacePath.length > MAX_WORKSPACE_PATH_CHARS) return null
  if (branch.length > MAX_WORKSPACE_BRANCH_CHARS) return null
  return { id, runId, sessionId, repoFingerprint, repoCommonDir, path: workspacePath, branch, baseCommit, createdAt, updatedAt, state }
}

function trimRegistryList(list) {
  const active = []
  const inactive = []
  for (const record of list) {
    if (record.state === 'active' || record.state === 'creating') active.push(record)
    else inactive.push(record)
  }
  inactive.sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0))
  const room = Math.max(0, MAX_WORKSPACE_RECORDS - active.length)
  return [...active, ...inactive.slice(0, room)]
}

function parseTrackedStatusV2(raw) {
  const tracked = []
  const entries = splitZ(raw)
  for (let index = 0; index < entries.length; index += 1) {
    const record = entries[index]
    if (!record) continue
    if (record.startsWith('u ')) {
      const parts = splitFields(record, 10)
      throw new WorkspaceError(
        'workspaceConflictState',
        'The source working tree has unresolved merge conflicts' + (parts?.[10] ? ' (for example "' + clipText(parts[10], 120) + '")' : '')
          + '; resolve or abort the merge/rebase before starting an isolated worktree run.',
      )
    }
    if (record.startsWith('1 ')) {
      const parts = splitFields(record, 8)
      if (!parts) continue
      tracked.push({ path: parts[8], xy: parts[1], sub: parts[2], modes: parts.slice(3, 6) })
      continue
    }
    if (record.startsWith('2 ')) {
      const parts = splitFields(record, 9)
      if (!parts) continue
      const entryPath = parts[9]
      const originalPath = entries[index + 1] || ''
      index += 1
      tracked.push({ path: entryPath, origPath: originalPath, xy: parts[1], sub: parts[2], modes: parts.slice(3, 6) })
      continue
    }
  }
  return tracked
}

function parseCleanupStatus(raw) {
  const changes = []
  const entries = splitZ(raw)
  for (let index = 0; index < entries.length; index += 1) {
    const record = entries[index]
    if (!record) continue
    if (record.startsWith('1 ')) {
      const parts = splitFields(record, 8)
      if (!parts) continue
      const modes = parts.slice(3, 6)
      const sub = parts[2]
      const category = modes.includes('160000') || sub.startsWith('S') ? 'submodule' : 'modified'
      changes.push({ category, path: parts[8] })
      continue
    }
    if (record.startsWith('2 ')) {
      const parts = splitFields(record, 9)
      if (!parts) continue
      const originalPath = entries[index + 1] || ''
      index += 1
      const modes = parts.slice(3, 6)
      const sub = parts[2]
      const category = modes.includes('160000') || sub.startsWith('S') ? 'submodule' : 'modified'
      changes.push({ category, path: parts[9] })
      if (originalPath) changes.push({ category, path: originalPath })
      continue
    }
    if (record.startsWith('u ')) {
      const parts = splitFields(record, 10)
      if (parts?.[10]) changes.push({ category: 'conflicted', path: parts[10] })
      continue
    }
    if (record.startsWith('? ')) {
      changes.push({ category: 'untracked', path: record.slice(2) })
      continue
    }
    if (record.startsWith('! ')) {
      changes.push({ category: 'ignored', path: record.slice(2) })
    }
  }
  return changes
}

/**
 * Plugin-owned workspace lifecycle manager: durable ownership registry, Git worktree creation with
 * inherited working state, write-lease integration, rollback and explicit preview-first cleanup.
 */
export class WorkspaceManager {
  constructor({
    root,
    git = 'git',
    now = () => Date.now(),
    diag = () => {},
    fault = null,
    slugGenerator = null,
    gitTimeoutMs = 60000,
    gitMaxBuffer = 32 * 1024 * 1024,
    pid,
    instanceId,
    isPidAlive,
  } = {}) {
    if (typeof root !== 'string' || !root.trim()) throw new Error('WorkspaceManager requires a plugin data root directory')
    // Canonicalize aliases (junctions/symlinks/8.3 short paths) before deriving the registry, leases and target layout.
    this.root = canonicalWorkspaceRoot(root)
    this.git = git
    this.now = now
    this.diag = typeof diag === 'function' ? diag : () => {}
    this.fault = typeof fault === 'function' ? fault : null
    this.slugGenerator = typeof slugGenerator === 'function' ? slugGenerator : null
    this.gitTimeoutMs = Number.isFinite(gitTimeoutMs) && gitTimeoutMs > 0 ? gitTimeoutMs : 60000
    this.gitMaxBuffer = Number.isFinite(gitMaxBuffer) && gitMaxBuffer > 0 ? gitMaxBuffer : 32 * 1024 * 1024
    this.pendingCreations = new Map()
    this.noHooksPath = path.join(this.root, '.hooks-disabled')
    this.registryFile = path.join(this.root, 'workspaces.json')
    this.leases = new LeaseManager({
      root: path.join(this.root, 'leases'),
      git,
      pid,
      instanceId,
      isPidAlive,
      now,
      diag: this.diag,
    })
  }

  _emitDiag(message) {
    try { this.diag(message) } catch { /* diagnostics must not break workspace operations */ }
  }

  async _maybeFault(point, context) {
    if (!this.fault) return
    await this.fault(point, context)
  }

  _git(args, { cwd, input, timeoutMs, maxBuffer, readOnly = false } = {}) {
    const fullArgs = []
    if (cwd) fullArgs.push('-C', cwd)
    fullArgs.push('-c', 'core.longpaths=true', '-c', 'core.fsmonitor=false', '-c', 'submodule.recurse=false', '-c', 'core.hooksPath=' + this.noHooksPath, ...args)
    return new Promise((resolve, reject) => {
      let child
      try {
        child = execFile(this.git, fullArgs, {
          encoding: 'utf8',
          timeout: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : this.gitTimeoutMs,
          maxBuffer: Number.isFinite(maxBuffer) && maxBuffer > 0 ? maxBuffer : this.gitMaxBuffer,
          windowsHide: true,
          env: workspaceGitEnv(readOnly),
        }, (error, stdout, stderr) => {
          if (error) {
            // Git stderr may echo credentials, hook output or file contents.
            const detail = error.killed ? 'timed out' : 'exit ' + String(error.code ?? 'unknown')
            const wrapped = new Error('git ' + String(args[0] || '') + ' failed: ' + detail)
            wrapped.name = 'WorkspaceGitError'
            wrapped.exitCode = typeof error.code === 'number' ? error.code : null
            wrapped.stderr = String(stderr ?? '').slice(0, 500)
            reject(wrapped)
            return
          }
          resolve(String(stdout ?? ''))
        })
      } catch (error) {
        reject(new WorkspaceError('workspaceGitUnavailable', 'Could not run git: ' + fsErrorMessage(error)))
        return
      }
      try { child.stdin?.on?.('error', () => {}) } catch { /* stdin already closed */ }
      if (input !== undefined && child.stdin) {
        try { child.stdin.end(String(input)) } catch { /* git exited before reading input */ }
      }
    })
  }

  _gitSync(args, { cwd, timeoutMs, maxBuffer } = {}) {
    const fullArgs = []
    if (cwd) fullArgs.push('-C', cwd)
    fullArgs.push('-c', 'core.longpaths=true', '-c', 'core.fsmonitor=false', '-c', 'submodule.recurse=false', '-c', 'core.hooksPath=' + this.noHooksPath, ...args)
    try {
      return String(execFileSync(this.git, fullArgs, {
        encoding: 'utf8',
        timeout: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : this.gitTimeoutMs,
        maxBuffer: Number.isFinite(maxBuffer) && maxBuffer > 0 ? maxBuffer : this.gitMaxBuffer,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        env: workspaceGitEnv(true),
      }) ?? '')
    } catch (error) {
      const wrapped = new Error('git ' + String(args[0] || '') + ' failed')
      wrapped.name = 'WorkspaceGitError'
      wrapped.exitCode = typeof error?.status === 'number' ? error.status : (typeof error?.code === 'number' ? error.code : null)
      throw wrapped
    }
  }

  async _probeSource(realCwd) {
    let inside = ''
    try {
      inside = (await this._git(['rev-parse', '--is-inside-work-tree'], { cwd: realCwd })).trim()
    } catch (error) {
      if (outsideGit(realCwd, error)) return { git: false }
      throw new WorkspaceError('workspaceCreateFailed', 'Could not determine whether the session directory is a Git working tree. Check Git, repository ownership and .git metadata. No in-place run was started.')
    }
    if (inside !== 'true') {
      let bare = false
      try {
        bare = (await this._git(['rev-parse', '--is-bare-repository'], { cwd: realCwd })).trim() === 'true'
      } catch {
        bare = false
      }
      if (bare) {
        throw new WorkspaceError('workspaceBare', 'The session working directory is inside a bare Git repository with no working tree; an isolated worktree cannot be created there. Use a normal working tree or pass workspace "in-place".')
      }
      throw new WorkspaceError('workspaceCreateFailed', 'The session is inside Git metadata, outside its working tree. Select a working directory before starting a run.')
    }
    let toplevel
    let commonDir
    let gitDir
    try {
      toplevel = await fsp.realpath((await this._git(['rev-parse', '--show-toplevel'], { cwd: realCwd })).trim())
      const commonRaw = (await this._git(['rev-parse', '--git-common-dir'], { cwd: realCwd })).trim()
      commonDir = await fsp.realpath(path.resolve(realCwd, commonRaw))
      gitDir = await fsp.realpath((await this._git(['rev-parse', '--absolute-git-dir'], { cwd: realCwd })).trim())
    } catch (error) {
      throw new WorkspaceError('workspaceCreateFailed', 'Could not inspect the source Git working tree: ' + clipText(safeErrorMessage(error), 240))
    }
    let baseCommit = ''
    try {
      baseCommit = (await this._git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], { cwd: toplevel })).trim()
    } catch {
      baseCommit = ''
    }
    if (!baseCommit || !COMMIT_RE.test(baseCommit)) {
      throw new WorkspaceError('workspaceUnborn', 'The session Git working tree has no commits yet (unborn HEAD); make an initial commit before starting an isolated writable run, or pass workspace "in-place" explicitly.')
    }
    await this._rejectInProgress(gitDir)
    return {
      git: true,
      toplevel,
      commonDir,
      gitDir,
      baseCommit,
      fingerprint: sha256Hex(normalizeWorkspaceKey(commonDir)).slice(0, 16),
    }
  }

  async _rejectInProgress(gitDir) {
    const markers = [
      ['MERGE_HEAD', 'merge'],
      ['CHERRY_PICK_HEAD', 'cherry-pick'],
      ['REVERT_HEAD', 'revert'],
      ['REBASE_HEAD', 'rebase'],
      ['rebase-merge', 'rebase'],
      ['rebase-apply', 'rebase or am'],
      ['sequencer', 'sequencer operation'],
      ['BISECT_LOG', 'bisect'],
    ]
    for (const [marker, label] of markers) {
      try {
        await fsp.lstat(path.join(gitDir, marker))
      } catch {
        continue
      }
      throw new WorkspaceError('workspaceConflictState', 'The source working tree has an in-progress Git ' + label + '; finish or abort it before starting an isolated worktree run.')
    }
  }

  async _readSparse(toplevel) {
    let enabled = false
    try {
      enabled = (await this._git(['config', '--type=bool', '--get', 'core.sparseCheckout'], { cwd: toplevel })).trim() === 'true'
    } catch (error) {
      if (error?.exitCode !== 1) throw new WorkspaceError('workspaceCreateFailed', 'Could not read the source sparse-checkout setting: ' + clipText(safeErrorMessage(error), 240))
      enabled = false
    }
    if (!enabled) return null
    let cone = true
    try {
      const value = (await this._git(['config', '--type=bool', '--get', 'core.sparseCheckoutCone'], { cwd: toplevel })).trim()
      cone = value !== 'false'
    } catch (error) {
      if (error?.exitCode !== 1) throw new WorkspaceError('workspaceCreateFailed', 'Could not read the source sparse-checkout cone setting: ' + clipText(safeErrorMessage(error), 240))
      cone = true
    }
    let patternText = ''
    if (cone) {
      try {
        patternText = await this._git(['sparse-checkout', 'list'], { cwd: toplevel, readOnly: true })
      } catch (error) {
        throw new WorkspaceError('workspaceCreateFailed', 'Could not read the source sparse-checkout patterns: ' + clipText(safeErrorMessage(error), 240))
      }
    } else {
      try {
        const relative = (await this._git(['rev-parse', '--git-path', 'info/sparse-checkout'], { cwd: toplevel })).trim()
        patternText = await fsp.readFile(path.resolve(toplevel, relative), 'utf8')
      } catch (error) {
        if (error?.code !== 'ENOENT') {
          throw new WorkspaceError('workspaceCreateFailed', 'Could not read the source sparse-checkout patterns: ' + fsErrorMessage(error))
        }
        patternText = ''
      }
    }
    return { cone, patternText }
  }

  async _readSourceState(repo) {
    let lsIndex
    let lsTags
    let untrackedRaw
    let statusRaw
    try {
      ;[lsIndex, lsTags, untrackedRaw, statusRaw] = await Promise.all([
        this._git(['ls-files', '-s', '-z'], { cwd: repo.toplevel, readOnly: true }),
        this._git(['ls-files', '-t', '-z'], { cwd: repo.toplevel, readOnly: true }),
        this._git(['ls-files', '--others', '--exclude-standard', '-z'], { cwd: repo.toplevel, readOnly: true }),
        this._git(['status', '--porcelain=v2', '-z', '--untracked-files=no', '--no-renames'], { cwd: repo.toplevel, readOnly: true }),
      ])
    } catch (error) {
      throw new WorkspaceError('workspaceCreateFailed', 'Could not read the source working state: ' + clipText(safeErrorMessage(error), 300))
    }
    const indexEntries = parseIndexEntries(lsIndex)
    const indexMap = new Map()
    for (const entry of indexEntries) {
      if (entry.stage !== '0') {
        throw new WorkspaceError('workspaceConflictState', 'The source index has unmerged entries; resolve the conflict before starting an isolated worktree run.')
      }
      if (!indexMap.has(entry.path)) indexMap.set(entry.path, entry)
    }
    const skipSet = new Set()
    for (const [entryPath, tag] of parseTags(lsTags)) {
      if (tag === 'S') skipSet.add(entryPath)
    }
    const tracker = parseTrackedStatusV2(statusRaw)
    // Only copy files Git enumerated. A deleted tracked path may now be an
    // ignored file or a directory with ignored children.
    const deleted = new Set()
    const copy = new Set()
    for (const item of tracker) {
      if (item.origPath) deleted.add(item.origPath)
      if (item.xy.includes('D')) deleted.add(item.path)
      else if (item.modes[2] !== '160000') copy.add(item.path)
    }
    for (const rel of splitZ(untrackedRaw)) {
      if (rel.endsWith('/')) {
        throw new WorkspaceError('workspaceUnsafePath', 'Cannot safely inherit an untracked nested repository at "' + clipText(rel, 160) + '".')
      }
      copy.add(rel)
    }
    const sparse = await this._readSparse(repo.toplevel)
    return { indexEntries, indexMap, skipSet, deleted, copy, sparse }
  }

  async _syncTargetIndex(targetRoot, state) {
    let targetIndexRaw
    let targetTagsRaw
    try {
      targetIndexRaw = await this._git(['ls-files', '-s', '-z'], { cwd: targetRoot, readOnly: true })
      targetTagsRaw = await this._git(['ls-files', '-t', '-z'], { cwd: targetRoot, readOnly: true })
    } catch (error) {
      throw new WorkspaceError('workspaceCreateFailed', 'Could not read the new worktree index: ' + clipText(safeErrorMessage(error), 240))
    }
    const targetMap = new Map()
    for (const entry of parseIndexEntries(targetIndexRaw)) {
      if (entry.stage === '0' && !targetMap.has(entry.path)) targetMap.set(entry.path, entry)
    }
    const chunks = []
    for (const [entryPath, current] of targetMap) {
      if (!state.indexMap.has(entryPath)) chunks.push('0 ' + '0'.repeat(current.oid.length) + '\t' + entryPath + '\0')
    }
    for (const [entryPath, source] of state.indexMap) {
      const current = targetMap.get(entryPath)
      if (current && current.mode === source.mode && current.oid === source.oid && current.stage === source.stage) continue
      chunks.push(source.mode + ' ' + source.oid + ' ' + source.stage + '\t' + entryPath + '\0')
    }

    try {
      if (chunks.length) await this._git(['update-index', '-z', '--index-info'], { cwd: targetRoot, input: chunks.join('') })
    } catch (error) {
      throw new WorkspaceError('workspaceCreateFailed', 'Could not recreate the source index state in the new worktree: ' + clipText(safeErrorMessage(error), 240))
    }
    const targetTags = parseTags(targetTagsRaw)
    const toSet = []
    const toClear = []
    for (const entryPath of state.skipSet) {
      if (targetTags.get(entryPath) !== 'S') toSet.push(entryPath)
    }
    for (const [entryPath, tag] of targetTags) {
      if (tag === 'S' && !state.skipSet.has(entryPath)) toClear.push(entryPath)
    }
    try {
      if (toSet.length) {
        await this._git(['update-index', '--skip-worktree', '-z', '--stdin'], { cwd: targetRoot, input: toSet.map((item) => item + '\0').join('') })
      }
      if (toClear.length) {
        await this._git(['update-index', '--no-skip-worktree', '-z', '--stdin'], { cwd: targetRoot, input: toClear.map((item) => item + '\0').join('') })
      }
    } catch (error) {
      throw new WorkspaceError('workspaceCreateFailed', 'Could not preserve sparse-checkout index flags in the new worktree: ' + clipText(safeErrorMessage(error), 240))
    }
  }

  _assertInside(root, segments) {
    const joined = path.resolve(root, ...segments)
    const relative = path.relative(path.resolve(root), joined)
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
      throw new WorkspaceError('workspaceUnsafePath', 'Refusing to inherit an unsafe path that escapes the new worktree: "' + clipText(segments.join('/'), 160) + '".')
    }
    return joined
  }

  _ensureSafeParents(targetRoot, segments) {
    this._assertInside(targetRoot, segments)
    let current = path.resolve(targetRoot)
    for (let index = 0; index < segments.length - 1; index += 1) {
      current = path.join(current, segments[index])
      let stat
      try {
        stat = fs.lstatSync(current)
      } catch (error) {
        if (error?.code === 'ENOENT') {
          try {
            fs.mkdirSync(current)
          } catch (mkdirError) {
            throw new WorkspaceError('workspaceCreateFailed', 'Could not create a directory while inheriting "' + clipText(segments.slice(0, index + 1).join('/'), 160) + '": ' + fsErrorMessage(mkdirError))
          }
          continue
        }
        throw new WorkspaceError('workspaceCreateFailed', 'Could not inspect target directory "' + clipText(segments.slice(0, index + 1).join('/'), 160) + '": ' + fsErrorMessage(error))
      }
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new WorkspaceError('workspaceUnsafePath', 'Refusing to write through a non-directory or symlink ancestor "' + clipText(segments.slice(0, index + 1).join('/'), 160) + '" in the new worktree.')
      }
    }
  }

  _removeTargetEntry(targetRoot, segments, destAbs) {
    this._assertInside(targetRoot, segments)
    let stat
    try {
      stat = fs.lstatSync(destAbs)
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return
      throw new WorkspaceError('workspaceCreateFailed', 'Could not inspect target path "' + clipText(segments.join('/'), 160) + '": ' + fsErrorMessage(error))
    }
    if (stat) {
      try {
        if (stat.isDirectory()) fs.rmdirSync(destAbs)
        else fs.unlinkSync(destAbs)
      } catch (error) {
        throw new WorkspaceError('workspaceCreateFailed', 'Could not replace target path "' + clipText(segments.join('/'), 160) + '": ' + fsErrorMessage(error))
      }
    }
  }

  _copyError(relText, error) {
    return new WorkspaceError('workspaceCreateFailed', 'Could not inherit source path "' + clipText(relText, 160) + '": ' + fsErrorMessage(error))
  }

  _mirrorSourceEntry(targetRoot, segments, srcAbs, srcStat, budget) {
    const relText = segments.join('/')
    budget.entries += 1
    if (budget.entries > MAX_INHERIT_ENTRIES) {
      throw new WorkspaceError('workspaceTooLarge', 'Inheriting the source working state exceeds ' + MAX_INHERIT_ENTRIES + ' entries; commit, stash or remove untracked files, or pass workspace "in-place".')
    }
    const destAbs = path.join(targetRoot, ...segments)
    if (srcStat.isSymbolicLink()) {
      let link
      try {
        link = fs.readlinkSync(srcAbs)
      } catch (error) {
        throw this._copyError(relText, error)
      }
      budget.bytes += Buffer.byteLength(link)
      if (budget.bytes > MAX_INHERIT_BYTES) {
        throw new WorkspaceError('workspaceTooLarge', 'Inheriting the source working state exceeds ' + MAX_INHERIT_BYTES + ' bytes; commit, stash or remove untracked files, or pass workspace "in-place".')
      }
      this._ensureSafeParents(targetRoot, segments)
      this._removeTargetEntry(targetRoot, segments, destAbs)
      let type = 'file'
      if (process.platform === 'win32') {
        try { if (fs.statSync(srcAbs).isDirectory()) type = 'dir' } catch { type = 'file' }
      }
      try {
        fs.symlinkSync(link, destAbs, type)
      } catch (error) {
        throw new WorkspaceError('workspaceCreateFailed', 'Could not recreate symlink "' + clipText(relText, 160) + '" in the new worktree: ' + fsErrorMessage(error) + (process.platform === 'win32' ? ' (Windows symlink creation may require Developer Mode or elevation).' : ''))
      }
      return
    }
    if (!srcStat.isFile()) {
      throw new WorkspaceError('workspaceCreateFailed', 'The source path "' + clipText(relText, 160) + '" is not a regular file, directory or symlink; it cannot be inherited safely.')
    }
    budget.bytes += srcStat.size
    if (budget.bytes > MAX_INHERIT_BYTES) {
      throw new WorkspaceError('workspaceTooLarge', 'Inheriting the source working state exceeds ' + MAX_INHERIT_BYTES + ' bytes; commit, stash or remove untracked files, or pass workspace "in-place".')
    }
    this._ensureSafeParents(targetRoot, segments)
    let destStat = null
    try {
      destStat = fs.lstatSync(destAbs)
    } catch (error) {
      if (error?.code !== 'ENOENT') throw this._copyError(relText, error)
    }
    if (destStat) this._removeTargetEntry(targetRoot, segments, destAbs)
    try {
      this._ensureSafeParents(targetRoot, segments)
      fs.copyFileSync(srcAbs, destAbs)
      if (process.platform !== 'win32') fs.chmodSync(destAbs, srcStat.mode & 0o777)
    } catch (error) {
      throw this._copyError(relText, error)
    }
  }

  async _mirrorWorkingState({ sourceRoot, targetRoot, state }) {
    const budget = { entries: 0, bytes: 0 }
    for (const rel of state.deleted) {
      const segments = safeRelativeSegments(rel)
      if (!segments) throw new WorkspaceError('workspaceUnsafePath', 'Unsafe deleted path in the source index.')
      this._removeTargetEntry(targetRoot, segments, path.join(targetRoot, ...segments))
      // Git leaves empty parent directories after a directory-to-file change.
      for (let i = segments.length - 1; i > 0; i--) {
        try { fs.rmdirSync(path.join(targetRoot, ...segments.slice(0, i))) } catch { break }
      }
    }
    for (const rel of state.copy) {
      const segments = safeRelativeSegments(rel)
      if (!segments) throw new WorkspaceError('workspaceUnsafePath', 'Unsafe source path: "' + clipText(rel, 160) + '".')
      const srcAbs = path.join(sourceRoot, ...segments)
      try {
        const parent = await fsp.realpath(path.dirname(srcAbs))
        if (normalizeWorkspaceKey(parent) !== normalizeWorkspaceKey(path.dirname(srcAbs))) {
          throw new WorkspaceError('workspaceUnsafePath', 'Source path traverses a symlink: "' + clipText(rel, 160) + '".')
        }
        this._mirrorSourceEntry(targetRoot, segments, srcAbs, fs.lstatSync(srcAbs), budget)
      } catch (error) {
        if (error instanceof WorkspaceError) throw error
        throw this._copyError(rel, error)
      }
    }
  }

  async _probeInitializedSubmodule(sourcePath) {
    let stat
    try {
      stat = await fsp.lstat(sourcePath)
    } catch {
      return null
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) return null
    try {
      await fsp.lstat(path.join(sourcePath, '.git'))
    } catch {
      return null
    }
    try {
      const inside = (await this._git(['rev-parse', '--is-inside-work-tree'], { cwd: sourcePath })).trim()
      if (inside !== 'true') return null
      const top = await fsp.realpath((await this._git(['rev-parse', '--show-toplevel'], { cwd: sourcePath })).trim())
      const self = await fsp.realpath(sourcePath)
      if (normalizeWorkspaceKey(top) !== normalizeWorkspaceKey(self)) return null
      const head = (await this._git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], { cwd: sourcePath })).trim()
      if (!head || !COMMIT_RE.test(head)) {
        throw new WorkspaceError('workspaceSubmoduleFailed', 'The initialized submodule at "' + clipPath(sourcePath) + '" has no readable HEAD commit.')
      }
      return { head }
    } catch (error) {
      if (error instanceof WorkspaceError) throw error
      throw new WorkspaceError('workspaceSubmoduleFailed', 'Could not inspect the initialized submodule at "' + clipPath(sourcePath) + '": ' + clipText(safeErrorMessage(error), 200))
    }
  }

  async _inheritSubmodule({ sourceRoot, targetRoot, targetGitDir, relSegments, signal, budget, depth }) {
    if (depth > 10) {
      throw new WorkspaceError('workspaceSubmoduleFailed', 'Initialized submodules are nested deeper than the supported depth (10).')
    }
    const rel = relSegments.join('/')
    const sourcePath = path.join(sourceRoot, ...relSegments)
    const info = await this._probeInitializedSubmodule(sourcePath)
    if (!info) return
    budget.count += 1
    if (budget.count > MAX_INHERIT_SUBMODULES) {
      throw new WorkspaceError('workspaceSubmoduleFailed', 'Too many initialized submodules to inherit (limit ' + MAX_INHERIT_SUBMODULES + ').')
    }
    if (signal?.aborted) throw new WorkspaceError('workspaceAborted', 'Workspace creation was cancelled.')
    this._ensureSafeParents(targetRoot, relSegments)
    const destPath = path.join(targetRoot, ...relSegments)
    const targetSubGitDir = path.join(targetGitDir, 'modules', 'sub-' + sha256Hex(rel).slice(0, 10))
    try {
      let destStat = null
      try {
        destStat = await fsp.lstat(destPath)
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error
      }
      if (destStat) {
        if (!destStat.isDirectory() || destStat.isSymbolicLink()) {
          throw new WorkspaceError('workspaceSubmoduleFailed', 'The target submodule path "' + clipText(rel, 160) + '" is occupied by a non-directory.')
        }
        const existing = await fsp.readdir(destPath)
        if (existing.length) {
          throw new WorkspaceError('workspaceSubmoduleFailed', 'The target submodule path "' + clipText(rel, 160) + '" is not empty.')
        }
      } else {
        await fsp.mkdir(destPath, { recursive: true })
      }
      await fsp.mkdir(path.dirname(targetSubGitDir), { recursive: true })
    } catch (error) {
      if (error instanceof WorkspaceError) throw error
      throw new WorkspaceError('workspaceSubmoduleFailed', 'Could not prepare the target submodule path "' + clipText(rel, 160) + '": ' + fsErrorMessage(error))
    }
    try {
      await this._git(['clone', '--local', '--no-hardlinks', '--no-checkout', '--separate-git-dir=' + targetSubGitDir, sourcePath, destPath], {
        timeoutMs: Math.max(this.gitTimeoutMs, 120000),
      })
      await this._git(['-c', 'advice.detachedHead=false', 'checkout', '--quiet', '--detach', info.head], { cwd: destPath })
      await this._git(['update-index', '-q', '--refresh'], { cwd: destPath })
    } catch (error) {
      throw new WorkspaceError('workspaceSubmoduleFailed', 'Could not initialize submodule "' + clipText(rel, 160) + '" at its source commit from local objects: ' + clipText(safeErrorMessage(error), 240))
    }
    let nestedRaw
    try {
      nestedRaw = await this._git(['ls-files', '-s', '-z'], { cwd: sourcePath, readOnly: true })
    } catch (error) {
      throw new WorkspaceError('workspaceSubmoduleFailed', 'Could not inspect nested submodules of "' + clipText(rel, 160) + '": ' + clipText(safeErrorMessage(error), 200))
    }
    const nestedGitlinks = parseIndexEntries(nestedRaw).filter((entry) => entry.mode === '160000').sort((left, right) => left.path.localeCompare(right.path))
    for (const nested of nestedGitlinks) {
      const nestedSegments = safeRelativeSegments(nested.path)
      if (!nestedSegments) {
        throw new WorkspaceError('workspaceUnsafePath', 'Refusing to inherit an unsafe submodule path: "' + clipText(nested.path, 160) + '".')
      }
      await this._inheritSubmodule({
        sourceRoot: sourcePath,
        targetRoot: destPath,
        targetGitDir: targetSubGitDir,
        relSegments: nestedSegments,
        signal,
        budget,
        depth: depth + 1,
      })
    }
  }

  async _initializeSubmodules({ state, targetRoot, targetGitDir, signal }) {
    const budget = { count: 0 }
    const gitlinks = state.indexEntries.filter((entry) => entry.mode === '160000').sort((left, right) => left.path.localeCompare(right.path))
    for (const entry of gitlinks) {
      const segments = safeRelativeSegments(entry.path)
      if (!segments) {
        throw new WorkspaceError('workspaceUnsafePath', 'Refusing to inherit an unsafe submodule path: "' + clipText(entry.path, 160) + '".')
      }
      await this._inheritSubmodule({
        sourceRoot: state.sourceRoot,
        targetRoot,
        targetGitDir,
        relSegments: segments,
        signal,
        budget,
        depth: 0,
      })
    }
  }

  // Registry -----------------------------------------------------------------

  _loadRegistry({ quarantine = true } = {}) {
    let text
    try {
      const stat = fs.lstatSync(this.registryFile)
      if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw new Error('Invalid workspace registry file')
      text = fs.readFileSync(this.registryFile, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') return { workspaces: [], degraded: '', readOnly: false, corruptBackup: '', lastError: '' }
      this._emitDiag('workspace registry read: ' + fsErrorMessage(error))
      return { workspaces: [], degraded: 'unreadable', readOnly: true, corruptBackup: '', lastError: 'unreadable (' + String(error?.code || 'error').slice(0, 40) + ')' }
    }
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch {
      return this._registryCorrupt('invalid JSON', quarantine)
    }
    if (!isPlainObject(parsed)) return this._registryCorrupt('root is not a JSON object', quarantine)
    if (parsed.schemaVersion !== WORKSPACES_SCHEMA_VERSION) {
      this._emitDiag('workspace registry: unsupported schemaVersion; preserving file and running read-only')
      return { workspaces: [], degraded: 'unsupported-schema', readOnly: true, corruptBackup: '', lastError: 'unsupported schemaVersion' }
    }
    const workspaces = []
    const seen = new Set()
    if (!Array.isArray(parsed.workspaces)) return this._registryCorrupt('missing workspace list', quarantine)
    const boundRuns = new Set()
    for (const raw of parsed.workspaces) {
      const record = normalizeRegistryRecord(raw)
      if (!record || seen.has(record.id) || raw.runId !== record.runId || (record.runId && boundRuns.has(record.runId))) {
        return this._registryCorrupt('invalid or duplicate workspace record', quarantine)
      }
      seen.add(record.id)
      if (record.runId) boundRuns.add(record.runId)
      workspaces.push(record)
    }
    return { workspaces, degraded: '', readOnly: false, corruptBackup: '', lastError: '' }
  }

  _registryCorrupt(reason, quarantine) {
    const file = this.registryFile
    if (!quarantine) {
      this._emitDiag('workspace registry corrupt: ' + reason + '; inspect ' + clipPath(file))
      return { workspaces: [], degraded: 'corrupt', readOnly: true, corruptBackup: '', lastError: reason }
    }
    const stamp = new Date(this.now()).toISOString().replace(/[:.]/g, '-')
    const backup = file + '.corrupt-' + stamp + '-' + randomUUID().slice(0, 8)
    try {
      fs.renameSync(file, backup)
      this._emitDiag('workspace registry corrupt: ' + reason + '; quarantined as ' + path.basename(backup))
      return { workspaces: [], degraded: 'corrupt-quarantined', readOnly: false, corruptBackup: backup, lastError: reason }
    } catch (error) {
      this._emitDiag('workspace registry corrupt: ' + reason + '; quarantine failed: ' + fsErrorMessage(error))
      return { workspaces: [], degraded: 'corrupt', readOnly: true, corruptBackup: '', lastError: reason }
    }
  }

  _saveRegistry(workspaces) {
    const normalized = trimRegistryList(workspaces)
    if (normalized.length > MAX_WORKSPACE_RECORDS || normalized.some(item => !normalizeRegistryRecord(item))) {
      throw new WorkspaceError('workspaceRegistryUnavailable', 'Workspace registry capacity or path length exceeded. Clean up unused worktrees or use a shorter path.')
    }
    const data = JSON.stringify({ schemaVersion: WORKSPACES_SCHEMA_VERSION, updatedAt: this.now(), workspaces: normalized }, null, 2) + '\n'
    const directory = path.dirname(this.registryFile)
    let temp = ''
    let fd = null
    try {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
      temp = path.join(directory, '.' + path.basename(this.registryFile) + '.' + process.pid + '.' + randomUUID() + '.tmp')
      fd = fs.openSync(temp, 'wx', 0o600)
      fs.writeFileSync(fd, data, 'utf8')
      try { fs.fsyncSync(fd) } catch { /* best-effort durability */ }
      fs.closeSync(fd)
      fd = null
      fs.renameSync(temp, this.registryFile)
      temp = ''
    } catch (error) {
      if (fd !== null) {
        try { fs.closeSync(fd) } catch { /* already closed */ }
      }
      if (temp) {
        try { fs.unlinkSync(temp) } catch { /* temp may not exist */ }
      }
      throw new WorkspaceError('workspaceRegistryWriteFailed', 'Could not write the plugin workspace registry "' + clipPath(this.registryFile) + '": ' + fsErrorMessage(error))
    }
  }

  _mutateRegistry(mutator) {
    // The rename is atomic, but the preceding read/modify/write also needs
    // exclusion when separate Desktop hosts share the same plugin data root.
    const guard = this.leases.acquire({ key: this.registryFile })
    try {
      const state = this._loadRegistry({ quarantine: true })
      if (state.degraded || state.readOnly) {
        throw new WorkspaceError('workspaceRegistryUnavailable', 'The plugin workspace registry is unavailable (' + (state.lastError || 'read-only') + '). Inspect the registry before retrying.')
      }
      const result = mutator(state.workspaces)
      this._saveRegistry(state.workspaces)
      return result
    } finally {
      this.leases.release(guard)
    }
  }

  /** Bind the plugin-generated runId to its management record synchronously. */
  bindRun(workspaceId, runId) {
    if (typeof workspaceId !== 'string' || !workspaceId || typeof runId !== 'string' || !runId) {
      throw new WorkspaceError('workspaceRegistryUnavailable', 'Cannot bind a run to its managed workspace without both ids.')
    }
    this._mutateRegistry((list) => {
      const record = list.find((item) => item.id === workspaceId)
      if (!record || record.state !== 'active' || record.runId || !SAFE_ID_RE.test(runId)) {
        throw new WorkspaceError('workspaceRegistryUnavailable', 'The plugin workspace registry entry for "' + clipText(workspaceId, 80) + '" is missing; cannot bind the run to its managed worktree.')
      }
      record.runId = runId
      record.updatedAt = this.now()
    })
    this.pendingCreations.delete(workspaceId)
    return true
  }

  // Creation -----------------------------------------------------------------

  /**
   * Create a plugin-owned linked worktree from the source worktree's HEAD and uncommitted working state.
   * Returns { degraded: 'notGit' } when the source is outside Git; throws WorkspaceError on real failures.
   */
  async createForRun({ sourceCwd, sessionId, signal } = {}) {
    if (typeof sessionId !== 'string' || !SAFE_ID_RE.test(sessionId)) {
      throw new WorkspaceError('workspaceInvalidSession', 'A valid calling session id is required to create a plugin-managed workspace.')
    }
    const checkAborted = () => {
      if (signal?.aborted) throw new WorkspaceError('workspaceAborted', 'Workspace creation was cancelled.')
    }
    checkAborted()
    let realCwd
    try {
      const stat = await fsp.stat(sourceCwd)
      if (!stat.isDirectory()) throw Object.assign(new Error('not a directory'), { code: 'ENOTDIR' })
      realCwd = await fsp.realpath(sourceCwd)
    } catch {
      throw new WorkspaceError('workspaceUnavailable', 'The session working directory "' + clipPath(sourceCwd) + '" does not exist or is not a directory; cannot create an isolated worktree.')
    }
    const repo = await this._probeSource(realCwd)
    if (!repo.git) return { degraded: 'notGit' }
    const relative = path.relative(repo.toplevel, this.root)
    if (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) {
      throw new WorkspaceError('workspaceUnsafePath', 'The source repository contains the plugin data directory. Cannot safely copy it into a managed worktree.')
    }
    checkAborted()
    const state = await this._readSourceState(repo)
    state.sourceRoot = repo.toplevel
    checkAborted()
    const workspaceId = 'ws_' + randomUUID().replace(/-/g, '')
    let branch = ''
    let targetPath = ''
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const generated = this.slugGenerator ? this.slugGenerator(attempt) : defaultSlug(this.now())
      const candidate = String(generated ?? '').trim()
      if (!SLUG_RE.test(candidate)) {
        throw new WorkspaceError('workspaceInvalidName', 'Could not allocate a valid workspace branch/path name from "' + clipText(candidate, 40) + '".')
      }
      const candidateBranch = 'agm/' + candidate
      const candidatePath = path.join(this.root, 'worktrees', repo.fingerprint, candidate)
      try {
        await this._git(['check-ref-format', '--branch', candidateBranch], { cwd: repo.toplevel })
      } catch {
        throw new WorkspaceError('workspaceInvalidName', 'Could not allocate a valid workspace branch name "' + clipText(candidateBranch, 120) + '".')
      }
      let pathFree = false
      try {
        await fsp.lstat(candidatePath)
        pathFree = false
      } catch (error) {
        pathFree = error?.code === 'ENOENT'
      }
      if (!pathFree) continue
      let branchFree = false
      try {
        await this._git(['show-ref', '--verify', '--quiet', 'refs/heads/' + candidateBranch], { cwd: repo.toplevel })
        branchFree = false
      } catch (error) {
        branchFree = error?.exitCode === 1
      }
      if (!branchFree) continue
      branch = candidateBranch
      targetPath = candidatePath
      break
    }
    if (!targetPath) {
      throw new WorkspaceError('workspaceCollision', 'Could not allocate a unique plugin-managed workspace path and branch after repeated collisions; no worktree was created. Retry the run.')
    }
    const now = this.now()
    const record = {
      id: workspaceId,
      runId: '',
      sessionId,
      repoFingerprint: repo.fingerprint,
      repoCommonDir: repo.commonDir,
      path: path.resolve(targetPath),
      branch,
      baseCommit: repo.baseCommit,
      createdAt: now,
      updatedAt: now,
      state: 'creating',
    }
    this._mutateRegistry((list) => { list.push(record) })
    let branchCreated = false
    let worktreeAdded = false
    let targetReal = ''
    try {
      await this._maybeFault('before-branch', { record })
      checkAborted()
      await this._git(['branch', '--no-track', branch, repo.baseCommit], { cwd: repo.toplevel })
      branchCreated = true
      await this._maybeFault('after-branch', { record })
      checkAborted()
      await this._git(['worktree', 'add', targetPath, branch], { cwd: repo.toplevel })
      worktreeAdded = true
      targetReal = await fsp.realpath(targetPath)
      await this._maybeFault('after-worktree', { record })
      checkAborted()
      const targetGitDir = await fsp.realpath((await this._git(['rev-parse', '--absolute-git-dir'], { cwd: targetReal })).trim())
      if (state.sparse) {
        const modeFlag = state.sparse.cone ? '--cone' : '--no-cone'
        if (state.sparse.patternText.length > 0) {
          await this._git(['sparse-checkout', 'set', modeFlag, '--skip-checks', '--stdin'], { cwd: targetReal, input: state.sparse.patternText })
        } else {
          await this._git(['sparse-checkout', 'set', modeFlag, '--skip-checks'], { cwd: targetReal })
        }
      } else {
        let targetSparse = null
        try {
          targetSparse = await this._readSparse(targetReal)
        } catch {
          targetSparse = null
        }
        if (targetSparse) await this._git(['sparse-checkout', 'disable'], { cwd: targetReal })
      }
      checkAborted()
      await this._syncTargetIndex(targetReal, state)
      await this._maybeFault('after-index', { record })
      checkAborted()
      await this._mirrorWorkingState({ sourceRoot: repo.toplevel, targetRoot: targetReal, state })
      await this._maybeFault('after-copy', { record })
      checkAborted()
      await this._initializeSubmodules({ state, targetRoot: targetReal, targetGitDir, signal })
      await this._maybeFault('after-submodules', { record })
      checkAborted()
      this._mutateRegistry((list) => {
        const entry = list.find((item) => item.id === workspaceId)
        if (!entry) throw new WorkspaceError('workspaceRegistryWriteFailed', 'The workspace registry entry disappeared during creation; no worktree was kept.')
        entry.path = targetReal
        entry.state = 'active'
        entry.updatedAt = this.now()
      })
      this.pendingCreations.set(workspaceId, { repo, targetPath, targetReal, branch, branchCreated, worktreeAdded, workspaceId })
      return {
        workspaceId,
        mode: 'worktree',
        owned: true,
        writable: true,
        leased: false,
        path: targetReal,
        branch,
        baseCommit: repo.baseCommit,
        repoCommonDir: repo.commonDir,
        repoFingerprint: repo.fingerprint,
      }
    } catch (error) {
      const rollback = await this._rollbackCreation({
        repo,
        targetPath,
        targetReal,
        branch,
        branchCreated,
        worktreeAdded,
        workspaceId,
        record,
      })
      let message = error instanceof WorkspaceError
        ? error.message
        : 'Could not create an isolated plugin-managed worktree: ' + safeErrorMessage(error)
      if (rollback.ok) {
        message += ' The newly created worktree/branch resources were rolled back; no run was started.'
        throw error instanceof WorkspaceError ? new WorkspaceError(error.code, message, error.detail || '') : new WorkspaceError('workspaceCreateFailed', message)
      }
      message += ' Automatic rollback could not fully remove the new resources (' + rollback.problems.join('; ') + '). Manual recovery: inspect "git -C ' + clipPath(repo.toplevel, 160) + ' worktree list", then remove the worktree at "' + clipPath(targetPath, 180) + '" and delete only the branch "' + branch + '" after confirming it holds no wanted commits.'
      throw new WorkspaceError(error instanceof WorkspaceError ? error.code : 'workspaceCreateFailed', clipText(message, 1200))
    }
  }

  async _rollbackCreation({ repo, targetPath, targetReal, branch, branchCreated, worktreeAdded, workspaceId }) {
    const problems = []
    // An add failure can be a race with an existing directory or worktree.
    // Never clean, reset, prune or recursively unlink an unverified path.
    if (worktreeAdded) {
      let lease
      try {
        await this._maybeFault('rollback', { workspaceId, targetPath, branch, stage: 'remove-worktree' })
        const key = normalizeWorkspaceKey(targetReal)
        if (!key || normalizeWorkspaceKey(await fsp.realpath(targetPath)) !== key) throw new Error('target path changed')
        lease = this.leases.acquire({ key })
        const blocks = await this._readWorktreeList(repo.toplevel)
        const block = blocks.find(item => normalizeWorkspaceKey(item.path) === key)
        if (!block || block.locked || block.prunable || block.branchRef !== 'refs/heads/' + branch || block.head !== repo.baseCommit) {
          throw new Error('new worktree registration, lock, branch or HEAD changed')
        }
        await this._checkIndexVisibility(targetReal)
        const status = await this._cleanupStatus(targetReal)
        const args = ['worktree', 'remove']
        if (status) {
          // Only discard known duplicates of the source before a run was bound.
          // Status alone cannot distinguish two edits of the same path.
          const sourceStatus = await this._cleanupStatus(repo.toplevel)
          const visible = splitZ(sourceStatus).filter(entry => !entry.startsWith('! '))
          if (status !== visible.map(entry => entry + '\0').join('')) throw new Error('new worktree has independent changes')
          const files = parseCleanupStatus(status)
          for (const item of files) {
            if (item.category === 'ignored' || item.category === 'submodule' || !safeRelativeSegments(item.path)) {
              throw new Error('new worktree contains ignored or submodule changes')
            }
            const local = path.join(targetReal, item.path)
            const source = path.join(repo.toplevel, item.path)
            if (!fs.existsSync(local) && !fs.existsSync(source)) continue
            const stat = await fsp.lstat(local)
            if (!stat.isFile() || !(await fsp.lstat(source)).isFile() || stat.size > 16 * 1024 * 1024 ||
              !(await fsp.readFile(local)).equals(await fsp.readFile(source))) throw new Error('new worktree has independent changes')
          }
          args.push('--force')
        }
        await this._git([...args, targetReal], { cwd: repo.toplevel })
      } catch (error) {
        problems.push('worktree rollback failed: ' + clipText(safeErrorMessage(error), 160))
      } finally {
        if (lease) this.leases.release(lease)
      }
    } else if (fs.existsSync(targetPath)) {
      problems.push('unverified target path left intact at ' + clipPath(targetPath))
    }
    if (branchCreated && !problems.length) {
      try {
        let tip = ''
        try {
          tip = (await this._git(['rev-parse', '--verify', '--quiet', 'refs/heads/' + branch], { cwd: repo.toplevel })).trim()
        } catch (error) {
          if (error?.exitCode === 1) tip = ''
          else throw error
        }
        if (tip) {
          if (tip === repo.baseCommit) {
            await this._git(['branch', '-D', branch], { cwd: repo.toplevel })
          } else {
            problems.push('branch ' + branch + ' moved from its base commit; left intact')
          }
        }
      } catch (error) {
        problems.push('branch cleanup failed: ' + clipText(safeErrorMessage(error), 120))
      }
    }
    try {
      this._mutateRegistry((list) => {
        const index = list.findIndex((item) => item.id === workspaceId)
        if (index < 0) return
        if (problems.length === 0) list.splice(index, 1)
        else {
          list[index].state = 'failed'
          list[index].updatedAt = this.now()
        }
      })
    } catch (error) {
      problems.push('workspace registry update failed: ' + clipText(safeErrorMessage(error), 100))
    }
    if (problems.length === 0) {
      try { await fsp.rmdir(path.dirname(targetPath)) } catch { /* not empty or absent */ }
      try { await fsp.rmdir(path.join(this.root, 'worktrees')) } catch { /* not empty or absent */ }
    }
    return { ok: problems.length === 0, problems }
  }

  /** Only an unbound creation from this instance can be rolled back. */
  async discardCreated(workspaceId) {
    const pending = this.pendingCreations.get(workspaceId)
    if (!pending) return { ok: false, problems: ['workspace is already bound or not newly created'] }
    this.pendingCreations.delete(workspaceId)
    return this._rollbackCreation(pending)
  }

  // Cleanup ------------------------------------------------------------------

  async _readWorktreeList(cwd) {
    const raw = await this._git(['worktree', 'list', '--porcelain', '-z'], { cwd, readOnly: true })
    return parseWorktreeBlocks(raw)
  }

  async _checkIndexVisibility(cwd) {
    // Git status and non-force removal can both overlook tracked edits
    // hidden by assume-unchanged or manually set skip-worktree bits.
    const tags = parseTags(await this._git(['ls-files', '-v', '-z'], { cwd, readOnly: true }))
    for (const [rel, tag] of tags) {
      if (tag === 'S' && safeRelativeSegments(rel)) {
        try { await fsp.lstat(path.join(cwd, rel)) } catch (error) {
          if (error.code === 'ENOENT') continue
          throw error
        }
      } else if (!/[a-z]/.test(tag)) continue
      throw new WorkspaceError('workspaceInconsistent', 'Git index flags may hide edits to "' + clipText(rel, 120) + '". Inspect the index before cleanup.')
    }
  }

  _cleanupStatus(cwd) {
    return this._git(['status', '--porcelain=v2', '-z', '--untracked-files=all', '--ignored=traditional', '--no-renames', '--ignore-submodules=none'], { cwd, readOnly: true })
  }

  _continuationRecord(run) {
    if (!run.workspace?.owned) return null
    const registry = this._loadRegistry({ quarantine: false })
    if (registry.degraded || registry.readOnly) {
      throw new WorkspaceError('workspaceUnavailable', 'The plugin workspace registry is unavailable, so ownership of the original managed worktree cannot be verified. No continuation was started.')
    }
    const rec = registry.workspaces.find(item => item.id === run.workspace.workspaceId)
    if (!rec || rec.state !== 'active' || rec.runId !== run.id || rec.sessionId !== run.sessionId ||
        !this._matchesRecord(rec) || normalizeWorkspaceKey(rec.path) !== normalizeWorkspaceKey(run.cwd)) {
      throw new WorkspaceError('workspaceUnavailable', 'The original managed worktree was removed or its ownership cannot be verified. No continuation was started.')
    }
    return rec
  }

  continuationRepository(run) {
    const rec = this._continuationRecord(run)
    return rec ? rec.repoCommonDir : undefined
  }

  /**
   * Synchronously verify (while the write lease is held) that the recorded managed path is still
   * the registered, non-prunable Git worktree on exactly the recorded branch and checked-out branch.
   */
  verifyContinuationWorktree(run) {
    const rec = this._continuationRecord(run)
    if (!rec) return
    const refuse = (reason) => {
      throw new WorkspaceError('workspaceUnavailable', 'The original plugin-managed worktree "' + clipPath(rec.path, 180) + '" no longer matches its recorded Git registration (' + reason + '). No continuation was started.')
    }
    const recordedKey = normalizeWorkspaceKey(rec.path)
    const nativeRealpath = (value) => (typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(value) : fs.realpathSync(value))
    let realPath
    let isDirectory = false
    try {
      realPath = nativeRealpath(rec.path)
      isDirectory = fs.lstatSync(rec.path).isDirectory()
    } catch {
      refuse('the recorded worktree directory is missing or unreadable')
    }
    if (!isDirectory) refuse('the recorded path is not a directory')
    if (normalizeWorkspaceKey(realPath) !== recordedKey) refuse('the recorded path resolves to a different physical location')
    let top
    let common
    let branchActual
    let rawList
    try {
      top = nativeRealpath(this._gitSync(['rev-parse', '--show-toplevel'], { cwd: rec.path }).trim())
      common = nativeRealpath(path.resolve(rec.path, this._gitSync(['rev-parse', '--git-common-dir'], { cwd: rec.path }).trim()))
      branchActual = this._gitSync(['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: rec.path }).trim()
      rawList = this._gitSync(['worktree', 'list', '--porcelain', '-z'], { cwd: rec.path })
    } catch {
      refuse('Git could not verify the worktree registration or checked-out branch')
    }
    if (normalizeWorkspaceKey(top) !== recordedKey || normalizeWorkspaceKey(common) !== normalizeWorkspaceKey(rec.repoCommonDir)) {
      refuse('the repository or worktree root identity changed')
    }
    const matches = parseWorktreeBlocks(rawList).filter(item => canonicalPathForCompare(item.path) === recordedKey)
    if (matches.length !== 1) refuse('Git does not list the recorded path as a single registered worktree')
    const block = matches[0]
    if (block.bare || block.prunable || block.detached) refuse('Git marks the worktree as bare, detached or prunable')
    if (block.branchRef !== 'refs/heads/' + rec.branch) {
      refuse('the registered worktree branch is "' + clipText(block.branchRef || '(detached)', 120) + '" instead of "refs/heads/' + rec.branch + '"')
    }
    if (branchActual !== rec.branch) {
      refuse('the checked-out branch is "' + clipText(branchActual || '(detached)', 120) + '" instead of "' + rec.branch + '"')
    }
  }

  _matchesRecord(rec) {
    const slug = rec.branch.slice(4)
    const expected = path.join(this.root, 'worktrees', rec.repoFingerprint, slug)
    return rec.branch.startsWith('agm/') && SLUG_RE.test(slug)
      && path.isAbsolute(rec.repoCommonDir) && path.isAbsolute(rec.path)
      && rec.repoFingerprint === sha256Hex(normalizeWorkspaceKey(rec.repoCommonDir)).slice(0, 16)
      && normalizeWorkspaceKey(expected) === normalizeWorkspaceKey(rec.path)
  }

  _cleanupRefusalMessage(report) {
    const changes = report.changes
    let detail = ''
    switch (report.reason) {
      case 'active':
        detail = 'another active writable run currently holds this workspace write lease'
        break
      case 'lease-corrupt':
        detail = 'the workspace write lease record is corrupt or unreadable; inspect it before retrying'
        break
      case 'locked':
        detail = 'the worktree is locked in Git'
        break
      case 'submodule':
      case 'submodulePresent':
        detail = report.reason === 'submodulePresent'
          ? 'it contains initialized submodule(s) (' + report.initializedSubmodules.slice(0, 8).join(', ') + '); git worktree remove without --force refuses such worktrees and this cleanup never force-removes'
          : 'its submodule state has changes'
        break
      case 'alreadyRemoved':
        detail = 'it was already removed earlier'
        break
      case 'missing':
        detail = 'the recorded worktree path no longer exists'
        break
      case 'inconsistent':
      case 'inconsistentState':
        detail = 'the recorded workspace metadata no longer matches the directory or Git state'
        break
      default:
        detail = 'the worktree is not clean according to Git (modified: ' + changes.modifiedCount + ', untracked: ' + changes.untrackedCount + ', ignored: ' + changes.ignoredCount + ', conflicted: ' + changes.conflictedCount + ', submodule: ' + changes.submoduleCount + ')'
    }
    const extras = []
    if (report.diagnostics.length) extras.push(report.diagnostics.slice(0, 3).join(' '))
    const sample = []
    for (const category of ['modified', 'untracked', 'ignored', 'conflicted', 'submodule']) {
      for (const item of (changes[category] || []).slice(0, 3)) sample.push(category + ': ' + clipText(item, 120))
    }
    if (sample.length) extras.push('Sample changes: ' + sample.slice(0, 6).join('; ') + '.')
    const text = 'Refusing to remove plugin-managed worktree "' + clipPath(report.workspace.path, 220) + '" (branch "' + report.workspace.branch + '"): '
      + detail + (extras.length ? ' ' + extras.join(' ') : '') + ' Nothing was deleted; the worktree and branch were left untouched.'
    return clipText(text, 900)
  }

  /**
   * Preview (confirm false/omitted) or explicitly remove one plugin-owned, currently clean worktree.
   * Cleanup never force-removes and never deletes branches.
   */
  async cleanup({ runId, sessionId, confirm = false } = {}) {
    if (typeof runId !== 'string' || !runId.trim()) throw new WorkspaceError('workspaceNotFound', 'runId must be a non-empty string.')
    if (typeof sessionId !== 'string' || !sessionId.trim()) throw new WorkspaceError('workspaceNotFound', 'A calling session is required to clean up a managed workspace.')
    const registry = this._loadRegistry({ quarantine: false })
    if (registry.degraded || registry.readOnly) {
      throw new WorkspaceError('workspaceRegistryUnavailable', 'The plugin workspace registry at "' + clipPath(this.registryFile) + '" is unavailable (' + clipText(registry.lastError || registry.degraded, 120) + '); cannot verify workspace ownership, so nothing was removed. Inspect that file before retrying.')
    }
    const candidates = registry.workspaces.filter((item) => item.runId === runId && item.sessionId === sessionId)
    if (!candidates.length) {
      throw new WorkspaceError('workspaceNotFound', 'No plugin-managed workspace is recorded for external agent run "' + clipText(runId, 80) + '" in the current session. Only worktrees created by this plugin for this session\'s writable runs can be cleaned up; runs that executed in place are never deleted.')
    }
    const rec = candidates.find((item) => item.state !== 'removed') || candidates[0]
    if (confirm !== true || rec.state !== 'active' || !this._matchesRecord(rec)) {
      return this._inspectWorkspace(rec, confirm === true)
    }
    // Hold the same exclusive lease as a writable run throughout verification
    // and removal, closing the gap between the status check and Git's unlink.
    let guard
    try {
      guard = this.leases.acquire({ key: rec.path, runId, sessionId })
      return await this._inspectWorkspace(rec, true, guard)
    } catch (error) {
      if (error.code === 'workspaceBusy') throw new WorkspaceError('workspaceActive', error.message + ' Nothing was removed.')
      throw error
    } finally {
      if (guard) this.leases.release(guard)
    }
  }

  async _inspectWorkspace(rec, confirm, guard) {
    const changes = {
      modified: [], modifiedCount: 0,
      untracked: [], untrackedCount: 0,
      ignored: [], ignoredCount: 0,
      conflicted: [], conflictedCount: 0,
      submodule: [], submoduleCount: 0,
    }
    const diagnostics = []
    const report = {
      runId: rec.runId,
      workspace: {
        workspaceId: rec.id,
        owned: true,
        mode: 'worktree',
        path: rec.path,
        branch: rec.branch,
        baseCommit: rec.baseCommit,
        state: rec.state,
        repoFingerprint: rec.repoFingerprint,
        createdAt: rec.createdAt,
        updatedAt: rec.updatedAt,
      },
      preview: !confirm,
      exists: false,
      active: false,
      locked: false,
      clean: false,
      removable: false,
      reason: '',
      lease: 'none',
      initializedSubmodules: [],
      changes,
      diagnostics,
    }
    const refuseOrPreview = (code) => {
      if (confirm) throw new WorkspaceError(code, this._cleanupRefusalMessage(report))
      return report
    }
    if (rec.state === 'removed') {
      report.reason = 'alreadyRemoved'
      diagnostics.push('The plugin registry records this managed worktree as already removed; its branch "' + rec.branch + '" was kept.')
      if (confirm) {
        report.removed = true
        report.alreadyRemoved = true
        return report
      }
      return report
    }
    if (rec.state !== 'active') {
      report.reason = 'inconsistentState'
      diagnostics.push('The workspace registry record is in state "' + rec.state + '" (creation may have been interrupted); inspect the worktree and branch manually before removing anything.')
      return refuseOrPreview('workspaceInconsistent')
    }
    if (!this._matchesRecord(rec)) {
      report.reason = 'inconsistent'
      diagnostics.push('Recorded path, repository fingerprint or branch is outside the plugin workspace layout.')
      return refuseOrPreview('workspaceInconsistent')
    }
    let pathStat = null
    try {
      pathStat = await fsp.lstat(rec.path)
    } catch (error) {
      if (error?.code !== 'ENOENT') diagnostics.push('Could not inspect the recorded workspace path: ' + fsErrorMessage(error))
    }
    if (!pathStat) {
      report.reason = 'missing'
      diagnostics.push('The recorded worktree path no longer exists; the branch "' + rec.branch + '" is kept. If Git still lists a prunable worktree, inspect "git -C <repo> worktree list" and "git worktree prune" manually.')
      return refuseOrPreview('workspaceMissing')
    }
    report.exists = true
    if (!pathStat.isDirectory() || pathStat.isSymbolicLink()) {
      report.reason = 'inconsistent'
      diagnostics.push('The recorded workspace path is not a real directory; refusing to delete it.')
      return refuseOrPreview('workspaceInconsistent')
    }
    let realPath
    try {
      realPath = await fsp.realpath(rec.path)
    } catch (error) {
      report.reason = 'inconsistent'
      diagnostics.push('Could not resolve the recorded workspace path: ' + fsErrorMessage(error))
      return refuseOrPreview('workspaceInconsistent')
    }
    if (normalizeWorkspaceKey(realPath) !== normalizeWorkspaceKey(rec.path)) {
      report.reason = 'inconsistent'
      diagnostics.push('The recorded workspace path resolves to a different physical location; refusing to delete it.')
      return refuseOrPreview('workspaceInconsistent')
    }
    let top
    let common
    let branchActual
    let blocks
    try {
      top = await fsp.realpath((await this._git(['rev-parse', '--show-toplevel'], { cwd: realPath })).trim())
      common = await fsp.realpath(path.resolve(realPath, (await this._git(['rev-parse', '--git-common-dir'], { cwd: realPath })).trim()))
      branchActual = (await this._git(['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: realPath })).trim()
      blocks = await this._readWorktreeList(realPath)
    } catch (error) {
      report.reason = 'inconsistent'
      diagnostics.push('Could not verify the managed worktree with Git: ' + clipText(safeErrorMessage(error), 200))
      return refuseOrPreview('workspaceInconsistent')
    }
    if (normalizeWorkspaceKey(top) !== normalizeWorkspaceKey(realPath) || normalizeWorkspaceKey(common) !== normalizeWorkspaceKey(rec.repoCommonDir)) {
      report.reason = 'inconsistent'
      diagnostics.push('The directory at the recorded path no longer matches the recorded repository/worktree identity; refusing to delete it.')
      return refuseOrPreview('workspaceInconsistent')
    }
    if (branchActual !== rec.branch) {
      report.reason = 'inconsistent'
      diagnostics.push('The worktree is on branch "' + clipText(branchActual || '(detached)', 80) + '" instead of the recorded branch "' + rec.branch + '"; refusing to delete it.')
      return refuseOrPreview('workspaceInconsistent')
    }
    const key = normalizeWorkspaceKey(realPath)
    const block = blocks.find((item) => normalizeWorkspaceKey(path.resolve(item.path)) === key)
    if (!block || block.prunable || block.branchRef !== 'refs/heads/' + rec.branch || !COMMIT_RE.test(block.head)) {
      report.reason = 'inconsistent'
      diagnostics.push('Git no longer lists this path as a registered worktree of the recorded repository; refusing to delete it.')
      return refuseOrPreview('workspaceInconsistent')
    }
    report.workspace.head = block.head
    report.locked = Boolean(block.locked)
    if (block.locked) {
      diagnostics.push('The worktree is locked in Git.')
    }
    const lease = guard ? { state: 'none' } : this.leases.inspectKey(key)
    report.lease = lease.state
    if (lease.state === 'active') report.active = true
    if (lease.state === 'corrupt') {
      diagnostics.push('The workspace write lease record at "' + clipPath(lease.file) + '" is corrupt (' + lease.reason + '); inspect that file and, only if sure no DSH process uses this workspace, delete it before retrying.')
    }
    let indexRaw = ''
    try {
      indexRaw = await this._git(['ls-files', '-s', '-z'], { cwd: realPath, readOnly: true })
    } catch (error) {
      report.reason = 'inconsistent'
      diagnostics.push('Could not inspect indexed submodules: ' + clipText(safeErrorMessage(error), 160))
      return refuseOrPreview('workspaceInconsistent')
    }
    const gitlinks = parseIndexEntries(indexRaw).filter((entry) => entry.mode === '160000').map((entry) => entry.path).sort()
    for (const rel of gitlinks) {
      const segments = safeRelativeSegments(rel)
      try {
        if (!segments) throw new Error('invalid submodule path')
        await fsp.lstat(path.join(realPath, ...segments, '.git'))
        report.initializedSubmodules.push(clipText(rel, 240))
      } catch (error) {
        if (error.code === 'ENOENT') continue
        report.reason = 'inconsistent'
        diagnostics.push('Could not verify the state of a submodule.')
        return refuseOrPreview('workspaceInconsistent')
      }
    }
    if (report.initializedSubmodules.length > MAX_CLEANUP_LIST) {
      diagnostics.push('Only the first ' + MAX_CLEANUP_LIST + ' initialized submodules are listed (' + report.initializedSubmodules.length + ' total).')
      report.initializedSubmodules = report.initializedSubmodules.slice(0, MAX_CLEANUP_LIST)
    }
    let statusRaw = ''
    try {
      await this._checkIndexVisibility(realPath)
      statusRaw = await this._cleanupStatus(realPath)
    } catch (error) {
      report.reason = 'inconsistent'
      diagnostics.push('Could not read the managed worktree status: ' + clipText(safeErrorMessage(error), 200))
      return refuseOrPreview('workspaceInconsistent')
    }
    const changesList = parseCleanupStatus(statusRaw)
    for (const item of changesList) {
      const listKey = item.category
      const countKey = item.category + 'Count'
      changes[countKey] += 1
      if (changes[listKey].length < MAX_CLEANUP_LIST) changes[listKey].push(clipText(item.path, 240))
    }
    report.clean = changesList.length === 0
    let refusalCode = null
    let reason = ''
    if (report.active) {
      reason = 'active'
      refusalCode = 'workspaceActive'
      diagnostics.push('Another active writable run currently holds this workspace write lease.')
    } else if (lease.state === 'corrupt') {
      reason = 'lease-corrupt'
      refusalCode = 'workspaceLeaseCorrupt'
    } else if (report.locked) {
      reason = 'locked'
      refusalCode = 'workspaceLocked'
    } else if (changes.conflictedCount || changes.submoduleCount || changes.modifiedCount || changes.untrackedCount || changes.ignoredCount) {
      if (changes.conflictedCount) reason = 'conflicted'
      else if (changes.submoduleCount) reason = 'submodule'
      else if (changes.modifiedCount) reason = 'modified'
      else if (changes.untrackedCount) reason = 'untracked'
      else reason = 'ignored'
      refusalCode = 'workspaceDirty'
      diagnostics.push('The managed worktree is not clean according to Git (modified: ' + changes.modifiedCount + ', untracked: ' + changes.untrackedCount + ', ignored: ' + changes.ignoredCount + ', conflicted: ' + changes.conflictedCount + ', submodule: ' + changes.submoduleCount + ').')
    } else if (report.initializedSubmodules.length) {
      reason = 'submodulePresent'
      refusalCode = 'workspaceSubmodulePresent'
      diagnostics.push('The worktree contains initialized submodule(s): ' + report.initializedSubmodules.slice(0, 3).join(', ') + '. git worktree remove without --force refuses worktrees containing initialized submodules; this cleanup never force-removes.')
    }
    if (refusalCode) {
      report.reason = reason
      return refuseOrPreview(refusalCode)
    }
    report.removable = true
    if (!confirm) return report
    try {
      await this._git(['worktree', 'remove', rec.path], { cwd: common, timeoutMs: Math.max(this.gitTimeoutMs, 60000) })
    } catch (error) {
      const detail = clipText(safeErrorMessage(error), 260)
      report.removable = false
      report.reason = 'removeFailed'
      diagnostics.push('git worktree remove (without --force) refused: ' + detail)
      if (/submodule/i.test(detail)) throw new WorkspaceError('workspaceSubmodulePresent', this._cleanupRefusalMessage(report) + ' Git reported: ' + detail)
      throw new WorkspaceError('workspaceRemoveFailed', this._cleanupRefusalMessage(report) + ' Git reported: ' + detail)
    }
    let stillExists = true
    try {
      await fsp.lstat(rec.path)
    } catch (error) {
      if (error?.code === 'ENOENT') stillExists = false
    }
    if (stillExists) throw new WorkspaceError('workspaceRemoveFailed', 'Git reported success but the recorded worktree path still exists. Inspect it manually. The registry was left unchanged.')
    let registryUpdated = true
    try {
      this._mutateRegistry((list) => {
        const target = list.find((item) => item.id === rec.id)
        if (!target) throw new Error('managed workspace record missing')
        target.state = 'removed'
        target.updatedAt = this.now()
      })
    } catch (error) {
      registryUpdated = false
      diagnostics.push('The worktree was removed but the plugin registry update failed: ' + clipText(safeErrorMessage(error), 160))
    }

    report.removed = true
    report.exists = false
    if (registryUpdated) report.workspace.state = 'removed'
    report.registryUpdated = registryUpdated
    report.removal = { removed: true, branchKept: true, branch: rec.branch }
    report.clean = true
    report.removable = false
    report.reason = ''
    return report
  }

  /** Mark this manager's lease owner instance disposed; outstanding leases stay held until released. */
  dispose() {
    this.leases.dispose()
  }
}
