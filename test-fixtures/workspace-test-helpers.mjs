import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createExternalToolDefinitions } from '../lib/ai-tools.js'
import { Launcher } from '../lib/launcher.js'
import { LedgerStore } from '../lib/ledger.js'
import { WorkspaceManager } from '../lib/workspace.js'

export function createTempRoot(prefix = 'agm-ws-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

export function removeTree(target) {
  try { fs.rmSync(target, { recursive: true, force: true }) } catch { /* best-effort temp cleanup */ }
}

export function runGit(cwd, args, { input, env, allowFailure = false } = {}) {
  try {
    return execFileSync('git', cwd ? ['-C', cwd, ...args] : args, {
      encoding: 'utf8',
      input,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'file', ...env },
      maxBuffer: 32 * 1024 * 1024,
    })
  } catch (error) {
    if (allowFailure) return String(error.stdout || '')
    const detail = String(error.stderr || error.message || error).trim().slice(0, 500)
    throw new Error('git ' + args[0] + ' failed: ' + detail)
  }
}

export function runGitResult(cwd, args, options = {}) {
  try {
    const stdout = execFileSync('git', cwd ? ['-C', cwd, ...args] : args, {
      encoding: 'utf8',
      input: options.input,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'file', ...(options.env || {}) },
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    return { status: 0, stdout }
  } catch (error) {
    return { status: error.status ?? 1, stdout: String(error.stdout || ''), stderr: String(error.stderr || '') }
  }
}

export function initRepo(dir, { branch = 'main' } = {}) {
  fs.mkdirSync(dir, { recursive: true })
  runGit(dir, ['init', '-q', '-b', branch])
  runGit(dir, ['config', 'commit.gpgsign', 'false'])
  runGit(dir, ['config', 'core.autocrlf', 'false'])
  runGit(dir, ['config', 'user.name', 'Test User'])
  runGit(dir, ['config', 'user.email', 'test@example.invalid'])
  return dir
}

export function writeRepoFile(repo, rel, content) {
  const target = path.join(repo, ...rel.split('/'))
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, content)
  return target
}

export function commitAll(repo, message) {
  runGit(repo, ['add', '-A'])
  runGit(repo, ['commit', '-q', '-m', message])
  return runGit(repo, ['rev-parse', 'HEAD']).trim()
}

export function statusV2(repo, extra = []) {
  return runGit(repo, ['status', '--porcelain=v2', '-z', '--untracked-files=all', '--no-renames', ...extra])
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function waitFor(predicate, { timeoutMs = 4000, intervalMs = 10 } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() <= deadline) {
    const value = await predicate()
    if (value) return value
    await sleep(intervalMs)
  }
  throw new Error('timed out waiting for condition')
}

export function symlinkCapable() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agm-symlink-check-'))
  try {
    fs.writeFileSync(path.join(dir, 'target.txt'), 'x')
    try {
      fs.symlinkSync('target.txt', path.join(dir, 'link.txt'), 'file')
      return fs.lstatSync(path.join(dir, 'link.txt')).isSymbolicLink()
    } catch {
      return false
    }
  } finally {
    removeTree(dir)
  }
}

export const LIVE_OPTIONS = {
  generatedAt: 1,
  defaultPermission: 'readonly',
  harnesses: {
    antigravity: {
      source: 'live',
      defaultModel: 'gemini-4-neon',
      defaultEffort: 'high',
      models: [
        { id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'high' },
        { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'low' },
      ],
    },
    codex: {
      source: 'live',
      defaultModel: 'gpt-x',
      defaultEffort: 'high',
      models: [
        { id: 'gpt-x', name: 'gpt-x', efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'high' },
        { id: 'gpt-y', name: 'gpt-y', efforts: [{ id: 'medium' }], defaultEffort: 'medium' },
      ],
    },
  },
}

export function makeOptions(permission = 'allow') {
  const cloned = JSON.parse(JSON.stringify(LIVE_OPTIONS))
  cloned.defaultPermission = permission
  return cloned
}

export function makeDefaultsStore({ permission = 'allow', harness = 'codex' } = {}) {
  const value = { version: 1, harnesses: {} }
  if (permission) value.harnesses[harness] = { model: harness === 'codex' ? 'gpt-x' : 'gemini-4-neon', effort: 'high', permission }
  return {
    value,
    read() { return this.value },
    write(next) { this.value = next; return next },
  }
}

export function createControlledRunner() {
  const pending = new Map()
  const calls = []
  const runner = (options) => {
    calls.push(options)
    return new Promise((resolve, reject) => {
      const key = calls.length - 1
      pending.set(key, { resolve, reject, options })
      options.__pendingKey = key
    })
  }
  const waitForCall = async (index, timeoutMs = 3000) => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() <= deadline) {
      if (calls[index]) return calls[index]
      await sleep(5)
    }
    throw new Error('runner call ' + index + ' did not happen')
  }
  const settleCall = (index, outcome) => {
    const options = calls[index]
    if (!options) throw new Error('runner call ' + index + ' missing')
    const entry = pending.get(options.__pendingKey)
    if (!entry) throw new Error('runner call ' + index + ' already settled')
    pending.delete(options.__pendingKey)
    if (outcome && outcome.reject) entry.reject(outcome.reject)
    else entry.resolve(outcome ?? { finalText: 'ok' })
  }
  return { runner, calls, pending, waitForCall, settleCall }
}

export function createWorkspaceTestHarness({
  root,
  sourceCwd,
  permission = 'allow',
  runners = {},
  manager = null,
  slugGenerator = null,
  fault = null,
  ledger = false,
  notifyCompletion = null,
  config = {},
  getDirectory = null,
  sessionCwd = null,
} = {}) {
  const dataRoot = path.join(root, 'data')
  const workspaces = manager || new WorkspaceManager({ root: dataRoot, slugGenerator, fault, diag: () => {} })
  const options = makeOptions(permission)
  const store = makeDefaultsStore({ permission })
  const ledgerStore = ledger ? new LedgerStore(path.join(dataRoot, 'ledger.json')) : null
  const cwdValue = sourceCwd || path.join(root, 'work')
  const launcher = new Launcher({
    monitor: { sessionCwd: sessionCwd || (() => cwdValue) },
    config: { defaultPermission: permission, launchTimeoutMs: 30000, ...config },
    defaultsStore: store,
    ...(ledgerStore ? { store: ledgerStore } : {}),
    workspaces,
    probe: {
      antigravity: async () => options.harnesses.antigravity,
      codex: async () => options.harnesses.codex,
    },
    runners: {
      codex: runners.codex || (async () => ({ finalText: 'codex-ok' })),
      antigravity: runners.antigravity || (async () => ({ finalText: 'agy-ok' })),
    },
    ...(notifyCompletion ? { notifyCompletion } : {}),
  })
  const definitions = createExternalToolDefinitions({
    launcher,
    defaultsStore: store,
    monitor: { sessionCwd: sessionCwd || (() => cwdValue) },
    config: { defaultPermission: permission, launchTimeoutMs: 30000, ...config },
    getDirectory: getDirectory || (() => cwdValue),
    workspaces,
  })
  const byName = (name) => definitions.find((definition) => definition.name === name)
  const execFor = (sessionId = 'session-1', extra = {}) => ({
    agent: { session: { id: sessionId } },
    signal: new AbortController().signal,
    ...extra,
  })
  return {
    dataRoot,
    workspaces,
    options,
    store,
    ledgerStore,
    launcher,
    definitions,
    tools: {
      list: byName('list_external_agent_models'),
      run: byName('run_external_agent'),
      start: byName('start_external_agent'),
      wait: byName('wait_external_agent'),
      listRuns: byName('list_external_agent_runs'),
      stop: byName('stop_external_agent'),
      steer: byName('steer_external_agent'),
      continue: byName('continue_external_agent'),
      cleanup: byName('cleanup_external_agent_workspace'),
    },
    execFor,
  }
}

export function snapshot(now = Date.now()) {
  return {
    runs: [],
    session: { id: 'session-1', matchedCount: 0 },
    limits: { maxRuns: 30, lookbackHours: 24 },
    totalRecent: 0,
    generatedAt: now,
  }
}
