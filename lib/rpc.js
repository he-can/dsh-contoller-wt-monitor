/** Minimal newline-delimited JSON-RPC client over a spawned child process. */

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'

function isFile(candidate) {
  try {
    return fs.statSync(candidate).isFile()
  } catch {
    return false
  }
}

/** Resolve a configured command through PATH, preferring real executables over shims. */
export function resolveExecutable(command, env = process.env) {
  const input = typeof command === 'string' ? command.trim() : ''
  if (!input) return null
  const suffixes = process.platform === 'win32'
    ? ['.exe', '.cmd', '.bat', '.com', '.ps1', '']
    : ['']
  if (/[\\/]/.test(input)) {
    const ext = path.extname(input).toLowerCase()
    if (ext) {
      return isFile(input) ? input : null
    }
    for (const suffix of suffixes) {
      const candidate = input + suffix
      if (isFile(candidate)) return candidate
    }
    return null
  }
  const directories = String(env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean)
  for (const directory of directories) {
    for (const suffix of suffixes) {
      const candidate = path.join(directory, input + suffix)
      if (isFile(candidate)) return candidate
    }
  }
  return null
}

const BATCH_UNSAFE_ARG = /["%!\r\n\0&|<>^()]/
const BATCH_UNSAFE_PATH = /["%!\r\n\0]/

function quoteBatchArg(value) {
  const text = String(value)
  if (BATCH_UNSAFE_ARG.test(text)) throw new Error('unsafe batch argument')
  return '"' + text + '"'
}

/** Build spawn arguments for a command; Windows batch shims run through the shell. */
export function spawnSpec(command, args = [], env = process.env) {
  const resolved = resolveExecutable(command, env)
  if (!resolved) throw new Error('executable not found')
  const lower = resolved.toLowerCase()
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    return { file: process.execPath, args: [resolved, ...args], options: {} }
  }
  if (process.platform === 'win32' && lower.endsWith('.ps1')) {
    return { file: 'powershell.exe', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolved, ...args], options: {} }
  }
  if (process.platform === 'win32' && (lower.endsWith('.cmd') || lower.endsWith('.bat'))) {
    if (BATCH_UNSAFE_PATH.test(resolved)) throw new Error('unsafe batch executable path')
    const comspec = env.ComSpec || env.COMSPEC || 'cmd.exe'
    const line = ['"' + resolved + '"', ...args.map(quoteBatchArg)].join(' ')
    return { file: comspec, args: ['/d', '/s', '/c', '"' + line + '"'], options: { windowsVerbatimArguments: true } }
  }
  return { file: resolved, args, options: {} }
}

/** Spawn a host-controlled command with piped stdio. */
export function spawnRpc({ command, args = [], cwd, env = process.env }) {
  const spec = spawnSpec(command, args, env)
  return spawn(spec.file, spec.args, {
    cwd,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    ...spec.options,
  })
}

/** Options for line-delimited JSON-RPC: correlate requests, answer server requests, ignore stray lines. */
export class JsonRpcLineClient {
  constructor(child, { onRequest, onNotification } = {}) {
    this.child = child
    this.onRequest = onRequest
    this.onNotification = onNotification
    this.nextId = 0
    this.pending = new Map()
    this.closed = false
    this.disposed = false
    this.spawnError = null
    this.stderrTail = ''
    this.exitPromise = new Promise((resolve) => {
      this.resolveExit = resolve
    })
    child.on('error', (error) => {
      this.spawnError = error
      this.closed = true
      this.rejectAll(error)
      this.resolveExit({ error })
    })
    child.on('exit', (code, signal) => {
      this.closed = true
      this.rejectAll(new Error('process exited'))
      this.resolveExit({ code, signal })
    })
    child.stdin?.on('error', () => {})
    child.stderr?.on('data', (chunk) => {
      this.stderrTail = (this.stderrTail + chunk.toString('utf8')).slice(-4096)
    })
    this.lines = createInterface({ input: child.stdout })
    this.lines.on('line', (line) => this.handleLine(line))
  }

  send(payload) {
    if (this.closed || this.disposed) return
    try {
      this.child.stdin.write(JSON.stringify(payload) + '\n')
    } catch {
      // The exit handler rejects pending requests.
    }
  }

  handleLine(line) {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    if (!message || typeof message !== 'object') return
    if (message.id !== undefined && typeof message.method === 'string') {
      const id = message.id
      let result
      try {
        result = this.onRequest ? this.onRequest(message.method, message.params) : null
      } catch (error) {
        this.send({ jsonrpc: '2.0', id, error: { code: -32601, message: shortMessage(error) } })
        return
      }
      Promise.resolve(result).then(
        (value) => this.send({ jsonrpc: '2.0', id, result: value === undefined ? null : value }),
        (error) => this.send({ jsonrpc: '2.0', id, error: { code: -32603, message: shortMessage(error) } }),
      )
      return
    }
    if (message.id !== undefined && this.pending.has(message.id)) {
      const pending = this.pending.get(message.id)
      this.pending.delete(message.id)
      clearTimeout(pending.timer)
      if (message.error) pending.reject(createRpcError(message.error))
      else pending.resolve(message.result)
      return
    }
    if (typeof message.method === 'string') {
      try {
        this.onNotification?.(message.method, message.params)
      } catch {
        // Notifications never break the transport.
      }
    }
  }

  request(method, params, timeoutMs = 15000) {
    if (this.closed) return Promise.reject(new Error('process is closed'))
    return new Promise((resolve, reject) => {
      const id = ++this.nextId
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return
        this.pending.delete(id)
        reject(new Error('timeout'))
      }, timeoutMs)
      timer.unref?.()
      this.pending.set(id, { resolve, reject, timer })
      this.send({ jsonrpc: '2.0', id, method, params })
    })
  }

  notify(method, params) {
    this.send(params === undefined ? { jsonrpc: '2.0', method } : { jsonrpc: '2.0', method, params })
  }

  rejectAll(error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
  }

  /** End stdin, give the child a grace period, then terminate its whole process tree. */
  dispose(graceMs = 1500) {
    if (this.disposePromise) return this.disposePromise
    this.disposed = true
    this.closed = true
    this.rejectAll(new Error('disposed'))
    this.disposePromise = (async () => {
      try {
        this.child.stdin.end()
      } catch {
        // stdin may already be closed
      }
      const exited = await Promise.race([
        this.exitPromise.then(() => true),
        delay(graceMs).then(() => false),
      ])
      if (!exited) terminateTree(this.child)
      await Promise.race([this.exitPromise, delay(1500)])
      try {
        this.lines?.close()
      } catch {
        // reader already closed
      }
      this.rejectAll(new Error('disposed'))
    })()
    return this.disposePromise
  }
}

function createRpcError(raw) {
  const code = raw && typeof raw === 'object' && typeof raw.code === 'number' && Number.isFinite(raw.code)
    ? raw.code
    : undefined
  const rpcMessage = raw && typeof raw === 'object' && typeof raw.message === 'string'
    ? raw.message
    : (typeof raw === 'string' ? raw : '')
  const prefix = code !== undefined ? `rpc error (${code})` : 'rpc error'
  const error = new Error(rpcMessage ? `${prefix}: ${rpcMessage}` : prefix)
  if (code !== undefined) error.code = code
  error.rpcMessage = rpcMessage
  return error
}

function shortMessage(error) {
  const text = error instanceof Error ? error.message : String(error ?? '')
  return text.slice(0, 200)
}

export function delay(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

export function terminateTree(child) {
  if (!child || child.exitCode !== null) return
  if (process.platform === 'win32' && child.pid) {
    try {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 5000,
      })
    } catch {
      // fall back to child.kill below
    }
  }
  try {
    child.kill('SIGKILL')
  } catch {
    // already gone
  }
}

/** Run a callback when an AbortSignal aborts; returns its disposer. */
export function linkAbort(signal, onAbort) {
  if (!signal) return () => {}
  if (signal.aborted) {
    onAbort()
    return () => {}
  }
  signal.addEventListener('abort', onAbort, { once: true })
  return () => signal.removeEventListener('abort', onAbort)
}