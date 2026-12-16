/** Read-only monitor of Antigravity and Codex local logs, polled incrementally in memory. */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { AntigravityParser, CodexParser, LineFramer, collapse } from './parser.js'

/** Defaults for the plugin Config. */
export const DEFAULT_CONFIG = {
  pollIntervalMs: 1000,
  lookbackHours: 24,
  maxRuns: 30,
  staleAfterMs: 300000,
  watchdogIntervalMs: 30000,
  stallWarnAfterMs: 180000,
  loopWarnRepeats: 5,
  warningAutoStopAfterMs: 300000,
  agyCommand: 'agy',
  codexCommand: 'codex',
  probeTimeoutMs: 15000,
  launchTimeoutMs: 1800000,
  defaultPermission: 'readonly',
  autoCompactThresholdTokens: 320000,
}

function clampNumber(value, min, max, fallback) {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, number))
}

function cleanCommand(value, fallback) {
  if (typeof value !== 'string') return fallback
  const text = value.trim()
  return text && text.length <= 1000 ? text : fallback
}

/** Validate and clamp a raw plugin Config row. */
export function normalizeConfig(raw = {}) {
  const source = raw && typeof raw === 'object' ? raw : {}
  return {
    pollIntervalMs: Math.round(clampNumber(source.pollIntervalMs, 250, 60000, DEFAULT_CONFIG.pollIntervalMs)),
    lookbackHours: clampNumber(source.lookbackHours, 0.1, 720, DEFAULT_CONFIG.lookbackHours),
    maxRuns: Math.round(clampNumber(source.maxRuns, 1, 200, DEFAULT_CONFIG.maxRuns)),
    staleAfterMs: Math.round(clampNumber(source.staleAfterMs, 30000, 3600000, DEFAULT_CONFIG.staleAfterMs)),
    watchdogIntervalMs: Math.round(clampNumber(source.watchdogIntervalMs, 5000, 600000, DEFAULT_CONFIG.watchdogIntervalMs)),
    stallWarnAfterMs: Math.round(clampNumber(source.stallWarnAfterMs, 30000, 3600000, DEFAULT_CONFIG.stallWarnAfterMs)),
    loopWarnRepeats: Math.round(clampNumber(source.loopWarnRepeats, 2, 100, DEFAULT_CONFIG.loopWarnRepeats)),
    warningAutoStopAfterMs: Math.round(clampNumber(source.warningAutoStopAfterMs, 5000, 3600000, DEFAULT_CONFIG.warningAutoStopAfterMs)),
    agyCommand: cleanCommand(source.agyCommand, DEFAULT_CONFIG.agyCommand),
    codexCommand: cleanCommand(source.codexCommand, DEFAULT_CONFIG.codexCommand),
    probeTimeoutMs: Math.round(clampNumber(source.probeTimeoutMs, 1000, 120000, DEFAULT_CONFIG.probeTimeoutMs)),
    launchTimeoutMs: Math.round(clampNumber(source.launchTimeoutMs, 10000, 86400000, DEFAULT_CONFIG.launchTimeoutMs)),
    defaultPermission: source.defaultPermission === 'allow' ? 'allow' : 'readonly',
    autoCompactThresholdTokens: normalizeAutoCompactThreshold(source.autoCompactThresholdTokens, DEFAULT_CONFIG.autoCompactThresholdTokens),
  }
}

export function normalizeAutoCompactThreshold(value, fallback) {
  if (typeof value !== 'number' && typeof value !== 'string') return fallback
  if (typeof value === 'string' && value.trim() === '') return fallback
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  if (number === 0) return 0
  if (number < 0) return fallback
  return Math.min(10000000, Math.max(10000, Math.round(number)))
}

/** Normalize text for prompt comparison. */
export function normalizePrompt(text) {
  return collapse(text)
}

/** Whether a dispatched DSH prompt and an external run prompt describe the same task. */
export function promptsMatch(left, right) {
  const a = normalizePrompt(left)
  const b = normalizePrompt(right)
  if (!a || !b) return false
  if (a === b) return true
  const shorter = a.length <= b.length ? a : b
  const longer = shorter === a ? b : a
  return shorter.length >= 40 && longer.includes(shorter)
}

/** Extract external-agent dispatches (subagent_*, run_external_agent, start_external_agent) from decompressed session JSONL. */
export function extractSessionPrompts(jsonlText) {
  const prompts = []
  for (const line of jsonlText.split('\n')) {
    if (!line) continue
    let event
    try {
      event = JSON.parse(line)
    } catch {
      continue
    }
    if (!event || (event.type !== 'tool/ptc-dispatch' && event.type !== 'tool/call')) continue
    const data = event.data ?? {}
    const name = data.name
    let harness = ''
    if (name === 'subagent_antigravity') harness = 'antigravity'
    else if (name === 'subagent_codex') harness = 'codex'
    else if (name === 'run_external_agent' || name === 'start_external_agent') harness = ''
    else continue
    let args = data.arguments
    if (typeof args === 'string') {
      try {
        args = JSON.parse(args)
      } catch {
        args = null
      }
    }
    if (!args || typeof args.prompt !== 'string' || !args.prompt.trim()) continue
    if (name === 'run_external_agent' || name === 'start_external_agent') {
      const requested = typeof args.agent === 'string' ? args.agent : (typeof args.name === 'string' ? args.name : '')
      if (requested !== 'antigravity' && requested !== 'codex') continue
      harness = requested
    }
    prompts.push({ tool: harness, prompt: args.prompt })
  }
  return prompts
}

const SESSION_PROMPT_TTL_MS = 10000
const MAX_READ_CHUNK = 4 * 1024 * 1024
const MAX_SESSION_CWD_CACHE = 100
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/

/** Keep only runs attributed to the given DSH session and recompute its counts. */
export function scopeSnapshotToSession(snapshot, sessionId) {
  const valid = typeof sessionId === 'string' && SESSION_ID_RE.test(sessionId)
  const source = Array.isArray(snapshot?.runs) ? snapshot.runs : []
  const bound = valid
    ? source.filter(run => run && run.matched === true)
      .sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0))
    : []
  const maxRuns = snapshot?.limits?.maxRuns ?? bound.length
  const session = snapshot?.session
  return {
    ...snapshot,
    runs: bound.slice(0, maxRuns),
    session: session ? { ...session, id: valid ? sessionId : null, matchedCount: bound.length } : session,
    totalRecent: bound.length,
  }
}

/** In-memory incremental monitor; never writes to the watched directories. */
export class Monitor {
  constructor(config = {}, options = {}) {
    this.config = normalizeConfig(config)
    this.home = options.home ?? os.homedir()
    this.now = options.now ?? (() => Date.now())
    this.brainRoot = path.join(this.home, '.gemini', 'antigravity-cli', 'brain')
    this.codexRoot = path.join(this.home, '.codex', 'sessions')
    this.sessionsRoot = path.join(this.home, '.dsh', 'sessions')
    this.scanIntervalMs = Math.max(2000, this.config.pollIntervalMs * 5)
    this.entries = new Map()
    this.sessionCache = new Map()
    this.sessionFileCache = new Map()
    this.sessionCwdCache = new Map()
    this.diagnostics = []
    this.pollCount = 0
    this.lastPollAt = 0
    this.lastScanAt = 0
    this.timer = null
  }

  /** Start the polling timer and poll once immediately. */
  start() {
    this.poll()
    this.timer = setInterval(() => this.poll(), this.config.pollIntervalMs)
    this.timer.unref?.()
  }

  /** Stop the polling timer. */
  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  diag(message) {
    const text = String(message)
    if (this.diagnostics.includes(text)) return
    this.diagnostics.push(text)
    if (this.diagnostics.length > 5) this.diagnostics.shift()
  }

  poll() {
    const now = this.now()
    try {
      if (this.lastScanAt === 0 || now - this.lastScanAt >= this.scanIntervalMs) {
        this.scan(now)
        this.lastScanAt = now
      }
      for (const entry of this.entries.values()) this.refreshEntry(entry)
      this.lastPollAt = now
      this.pollCount += 1
    } catch (error) {
      this.diag('poll: ' + (error?.message ?? error))
    }
  }

  scan(now) {
    const cutoff = now - this.config.lookbackHours * 3600000
    const seen = new Set()
    const discover = (key, kind, filePath, meta) => {
      let stat
      try {
        stat = fs.statSync(filePath)
      } catch {
        return
      }
      if (!stat.isFile() || stat.mtimeMs < cutoff) return
      seen.add(key)
      let entry = this.entries.get(key)
      if (!entry) {
        entry = {
          key,
          kind,
          path: filePath,
          meta,
          offset: 0,
          size: 0,
          mtimeMs: 0,
          seenAt: now,
          framer: new LineFramer(),
          parser: kind === 'antigravity' ? new AntigravityParser() : new CodexParser(),
        }
        this.entries.set(key, entry)
      }
      entry.seenAt = now
    }

    let antigravityOk = true
    try {
      for (const dirent of fs.readdirSync(this.brainRoot, { withFileTypes: true })) {
        if (!dirent.isDirectory()) continue
        const transcript = path.join(
          this.brainRoot, dirent.name, '.system_generated', 'logs', 'transcript.jsonl',
        )
        if (!fs.existsSync(transcript)) continue
        discover('antigravity:' + dirent.name, 'antigravity', transcript, { convId: dirent.name })
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        antigravityOk = false
        this.diag('antigravity scan: ' + (error?.message ?? error))
      }
    }

    let codexOk = true
    try {
      const walk = (directory) => {
        let dirents
        try {
          dirents = fs.readdirSync(directory, { withFileTypes: true })
        } catch {
          return
        }
        for (const dirent of dirents) {
          const full = path.join(directory, dirent.name)
          if (dirent.isDirectory()) walk(full)
          else if (dirent.isFile() && dirent.name.endsWith('.jsonl')) {
            const relative = path.relative(this.codexRoot, full).split(path.sep).join('/')
            discover('codex:' + relative, 'codex', full, { relative })
          }
        }
      }
      walk(this.codexRoot)
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        codexOk = false
        this.diag('codex scan: ' + (error?.message ?? error))
      }
    }

    for (const [key, entry] of this.entries) {
      if (seen.has(key)) continue
      if (entry.kind === 'antigravity' && !antigravityOk) continue
      if (entry.kind === 'codex' && !codexOk) continue
      this.entries.delete(key)
    }
  }

  refreshEntry(entry) {
    let stat
    try {
      stat = fs.statSync(entry.path)
    } catch {
      return
    }
    if (!stat.isFile()) return
    if (stat.size < entry.offset) {
      entry.offset = 0
      entry.framer.reset()
      entry.parser.reset()
    }
    if (stat.size > entry.offset) {
      try {
        this.readAppended(entry, stat.size)
      } catch (error) {
        this.diag('read ' + path.basename(entry.path) + ': ' + (error?.message ?? error))
      }
    }
    entry.size = stat.size
    entry.mtimeMs = stat.mtimeMs
  }

  readAppended(entry, targetSize) {
    const fd = fs.openSync(entry.path, 'r')
    try {
      let position = entry.offset
      while (position < targetSize) {
        const length = Math.min(MAX_READ_CHUNK, targetSize - position)
        const buffer = Buffer.allocUnsafe(length)
        const read = fs.readSync(fd, buffer, 0, length, position)
        if (read <= 0) break
        position += read
        const lines = entry.framer.push(buffer.subarray(0, read))
        for (const line of lines) {
          let parsed
          try {
            parsed = JSON.parse(line)
          } catch {
            continue
          }
          try {
            entry.parser.ingest(parsed)
          } catch (error) {
            this.diag('parse ' + path.basename(entry.path) + ': ' + (error?.message ?? error))
          }
        }
      }
      entry.offset = position
    } finally {
      fs.closeSync(fd)
    }
  }

  externalIdOf(entry) {
    if (entry.kind === 'antigravity') return entry.meta.convId
    if (entry.parser.id) return entry.parser.id
    const base = path.basename(entry.path).replace(/\.jsonl$/, '')
    const match = base.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i)
    return match ? match[1] : base
  }

  viewOf(entry, now) {
    const view = entry.parser.view({ now, staleAfterMs: this.config.staleAfterMs })
    const externalId = this.externalIdOf(entry)
    view.key = entry.key
    view.externalId = externalId
    const textId = String(externalId || '')
    view.shortId = entry.kind === 'codex' ? (textId.slice(-8) || '--------') : (textId.slice(0, 8) || '--------')
    view.updatedAt = Math.max(view.updatedAt ?? 0, entry.mtimeMs || 0)
    return view
  }

  findSessionFile(sessionId) {
    const cached = this.sessionFileCache.get(sessionId)
    if (cached && fs.existsSync(cached)) return cached
    for (const name of [sessionId, 'session-' + sessionId]) {
      const direct = path.join(this.sessionsRoot, name, 'session.v4.jsonl.zstd')
      if (fs.existsSync(direct)) {
        this.sessionFileCache.set(sessionId, direct)
        return direct
      }
    }
    try {
      for (const workspace of fs.readdirSync(this.sessionsRoot, { withFileTypes: true })) {
        if (!workspace.isDirectory()) continue
        const base = path.join(this.sessionsRoot, workspace.name)
        for (const name of [sessionId, 'session-' + sessionId]) {
          const candidate = path.join(base, name, 'session.v4.jsonl.zstd')
          if (fs.existsSync(candidate)) {
            this.sessionFileCache.set(sessionId, candidate)
            return candidate
          }
        }
      }
    } catch {
      // Missing sessions root means no attribution; the global list still works.
    }
    return null
  }

  /** Read the working directory recorded in a DSH session log header. */
  sessionCwd(sessionId) {
    if (!sessionId || !/^[A-Za-z0-9_-]+$/.test(sessionId)) return null
    const cached = this.sessionCwdCache.get(sessionId)
    if (cached) {
      let stat = null
      try {
        stat = fs.statSync(cached.file)
      } catch {
        stat = null
      }
      if (stat && stat.isFile() && stat.mtimeMs === cached.mtimeMs && stat.size === cached.size) return cached.cwd
      this.sessionCwdCache.delete(sessionId)
    }
    const file = this.findSessionFile(sessionId)
    if (!file) return null
    let stat
    try {
      stat = fs.statSync(file)
    } catch {
      return null
    }
    try {
      const jsonl = zlib.zstdDecompressSync(fs.readFileSync(file)).toString('utf8')
      const header = jsonl.split('\n', 1)[0]
      const event = JSON.parse(header)
      if (!event || event.type !== 'session' || typeof event.cwd !== 'string') return null
      if (!path.isAbsolute(event.cwd)) return null
      const cwd = fs.statSync(event.cwd).isDirectory() ? event.cwd : null
      this.sessionCwdCache.delete(sessionId)
      this.sessionCwdCache.set(sessionId, { file, mtimeMs: stat.mtimeMs, size: stat.size, cwd })
      while (this.sessionCwdCache.size > MAX_SESSION_CWD_CACHE) {
        const oldest = this.sessionCwdCache.keys().next().value
        if (oldest === undefined) break
        this.sessionCwdCache.delete(oldest)
      }
      return cwd
    } catch (error) {
      this.diag('session cwd: ' + (error?.message ?? error))
      return null
    }
  }

  promptsForSession(sessionId, now) {
    if (!sessionId || !/^[A-Za-z0-9_-]+$/.test(sessionId)) return { found: false, prompts: [] }
    const file = this.findSessionFile(sessionId)
    if (!file) {
      this.sessionFileCache.delete(sessionId)
      return { found: false, prompts: [] }
    }
    let stat
    try {
      stat = fs.statSync(file)
    } catch {
      return { found: false, prompts: [] }
    }
    const cached = this.sessionCache.get(sessionId)
    if (cached && cached.file === file) {
      if (cached.mtimeMs === stat.mtimeMs) return { found: true, prompts: cached.prompts }
      if (now - cached.readAt < SESSION_PROMPT_TTL_MS) return { found: true, prompts: cached.prompts }
    }
    let prompts
    try {
      const jsonl = zlib.zstdDecompressSync(fs.readFileSync(file)).toString('utf8')
      prompts = extractSessionPrompts(jsonl)
    } catch (error) {
      this.diag('session log: ' + (error?.message ?? error))
      prompts = cached?.prompts ?? []
    }
    this.sessionCache.set(sessionId, { file, mtimeMs: stat.mtimeMs, readAt: now, prompts })
    return { found: true, prompts }
  }

  snapshot(sessionId) {
    const now = this.now()
    const attribution = sessionId
      ? this.promptsForSession(sessionId, now)
      : { found: false, prompts: [] }
    const cutoff = now - this.config.lookbackHours * 3600000
    const all = []
    for (const entry of this.entries.values()) {
      const view = this.viewOf(entry, now)
      if (view.updatedAt < cutoff) continue
      const prompt = entry.parser.prompt ?? ''
      view.matched = attribution.prompts.some(candidate => promptsMatch(candidate.prompt, prompt))
      if (view.matched) {
        const matched = attribution.prompts.find(candidate => promptsMatch(candidate.prompt, prompt))
        view.matchedTool = matched?.tool ?? null
      } else {
        view.matchedTool = null
      }
      all.push(view)
    }
    const byUpdated = (a, b) => b.updatedAt - a.updatedAt
    const matched = all.filter(view => view.matched).sort(byUpdated)
    const others = all.filter(view => !view.matched).sort(byUpdated)
    const runs = matched.concat(others).slice(0, this.config.maxRuns)
    return {
      version: 1,
      generatedAt: now,
      poll: {
        intervalMs: this.config.pollIntervalMs,
        pollCount: this.pollCount,
        lastPollAt: this.lastPollAt,
        lastScanAt: this.lastScanAt,
      },
      session: {
        id: sessionId ?? null,
        logFound: attribution.found,
        promptCount: attribution.prompts.length,
        matchedCount: matched.length,
      },
      limits: {
        lookbackHours: this.config.lookbackHours,
        maxRuns: this.config.maxRuns,
        staleAfterMs: this.config.staleAfterMs,
      },
      runs,
      diagnostics: this.diagnostics.slice(0, 5),
      totalRecent: all.length,
    }
  }
}
