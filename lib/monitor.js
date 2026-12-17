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

/** Match two already-normalized prompt strings. */
export function promptsMatchNormalized(a, b) {
  if (!a || !b) return false
  if (a === b) return true
  const shorter = a.length <= b.length ? a : b
  const longer = shorter === a ? b : a
  return shorter.length >= 40 && longer.includes(shorter)
}

/** Whether a dispatched DSH prompt and an external run prompt describe the same task. */
export function promptsMatch(left, right) {
  return promptsMatchNormalized(normalizePrompt(left), normalizePrompt(right))
}

const EXTERNAL_DISPATCH_RE = /subagent_(?:antigravity|codex)|(?:run|start)_external_agent/g
const BUF_NEEDLE_SUBAGENT = Buffer.from('subagent_')
const BUF_NEEDLE_EXTERNAL = Buffer.from('_external_agent')

function parseDispatchLine(line, prompts) {
  let event
  try {
    event = JSON.parse(line)
  } catch {
    return
  }
  if (!event || (event.type !== 'tool/ptc-dispatch' && event.type !== 'tool/call')) return
  const data = event.data ?? {}
  const name = data.name
  let harness = ''
  if (name === 'subagent_antigravity') harness = 'antigravity'
  else if (name === 'subagent_codex') harness = 'codex'
  else if (name === 'run_external_agent' || name === 'start_external_agent') harness = ''
  else return
  let args = data.arguments
  if (typeof args === 'string') {
    try {
      args = JSON.parse(args)
    } catch {
      args = null
    }
  }
  if (!args || typeof args.prompt !== 'string' || !args.prompt.trim()) return
  if (name === 'run_external_agent' || name === 'start_external_agent') {
    const requested = typeof args.agent === 'string' ? args.agent : (typeof args.name === 'string' ? args.name : '')
    if (requested !== 'antigravity' && requested !== 'codex') return
    harness = requested
  }
  prompts.push({ tool: harness, prompt: args.prompt })
}

/** Extract external-agent dispatches (subagent_*, run_external_agent, start_external_agent) from decompressed session JSONL. */
export function extractSessionPrompts(jsonlText) {
  const prompts = []
  if (typeof jsonlText !== 'string' || !jsonlText) return prompts
  EXTERNAL_DISPATCH_RE.lastIndex = 0
  let lastLineStart = -1
  let match
  while ((match = EXTERNAL_DISPATCH_RE.exec(jsonlText)) !== null) {
    const pos = match.index
    const prevNl = jsonlText.lastIndexOf('\n', pos)
    const lineStart = prevNl + 1
    if (lineStart === lastLineStart) continue
    lastLineStart = lineStart
    let lineEnd = jsonlText.indexOf('\n', pos)
    if (lineEnd === -1) lineEnd = jsonlText.length
    EXTERNAL_DISPATCH_RE.lastIndex = lineEnd
    const line = jsonlText.slice(lineStart, lineEnd)
    if (line.includes('tool/')) parseDispatchLine(line, prompts)
  }
  return prompts
}

function extractSessionPromptsFromBuffer(buf) {
  const prompts = []
  if (!Buffer.isBuffer(buf) || buf.length === 0) return prompts
  const lineStarts = new Set()
  for (const needle of [BUF_NEEDLE_SUBAGENT, BUF_NEEDLE_EXTERNAL]) {
    let idx = buf.indexOf(needle, 0)
    while (idx !== -1) {
      const prevNl = buf.lastIndexOf(0x0a, idx)
      const lineStart = prevNl + 1
      let lineEnd = buf.indexOf(0x0a, idx)
      if (lineEnd === -1) lineEnd = buf.length
      if (!lineStarts.has(lineStart)) {
        lineStarts.add(lineStart)
      }
      idx = buf.indexOf(needle, lineEnd)
    }
  }
  if (lineStarts.size === 0) return prompts
  const ordered = [...lineStarts].sort((a, b) => a - b)
  for (const lineStart of ordered) {
    let lineEnd = buf.indexOf(0x0a, lineStart)
    if (lineEnd === -1) lineEnd = buf.length
    const line = buf.toString('utf8', lineStart, lineEnd)
    if (line.includes('tool/')) parseDispatchLine(line, prompts)
  }
  return prompts
}

const SESSION_PROMPT_TTL_MS = 10000
const SESSION_MISS_TTL_MS = 2000
const BRAIN_SKIP_TTL_MS = 60000
const MAX_READ_CHUNK = 4 * 1024 * 1024
const MAX_SESSION_CWD_CACHE = 100
const MAX_SNAPSHOT_CACHE = 32
const ZSTD_HEADER_CHUNK = 8 * 1024
const ZSTD_HEADER_MAX_READ = 256 * 1024
const DATE_PRUNE_MARGIN_MS = 48 * 3600000
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/
const YEAR_DIR_RE = /^\d{4}$/
const TWO_DIGIT_RE = /^\d{2}$/

/** Decompress only enough of a zstd JSONL file to extract its first line; falls back to full decompress. */
function readZstdFirstLine(file) {
  if (typeof zlib.createZstdDecompress === 'function' && zlib.constants?.ZSTD_e_flush !== undefined) {
    let fd = -1
    let dec = null
    try {
      fd = fs.openSync(file, 'r')
      dec = zlib.createZstdDecompress()
      if (typeof dec._processChunk === 'function') {
        const buf = Buffer.allocUnsafe(ZSTD_HEADER_CHUNK)
        const parts = []
        let totalRead = 0
        while (totalRead < ZSTD_HEADER_MAX_READ) {
          const n = fs.readSync(fd, buf, 0, buf.length, totalRead)
          if (n <= 0) break
          totalRead += n
          const out = dec._processChunk(buf.subarray(0, n), zlib.constants.ZSTD_e_flush)
          if (out && out.length > 0) {
            const nl = out.indexOf(0x0a)
            if (nl >= 0) {
              parts.push(out.subarray(0, nl))
              return Buffer.concat(parts).toString('utf8')
            }
            parts.push(out)
          }
        }
        if (totalRead < ZSTD_HEADER_MAX_READ) {
          const tail = dec._processChunk(Buffer.alloc(0), zlib.constants.ZSTD_e_end)
          if (tail && tail.length > 0) {
            const nl = tail.indexOf(0x0a)
            parts.push(nl >= 0 ? tail.subarray(0, nl) : tail)
          }
          if (parts.length > 0) return Buffer.concat(parts).toString('utf8')
        }
      }
    } catch {
      // Fall back to full synchronous decompression below.
    } finally {
      try { dec?.close?.() } catch { /* ignore */ }
      if (fd >= 0) {
        try { fs.closeSync(fd) } catch { /* ignore */ }
      }
    }
  }
  const jsonl = zlib.zstdDecompressSync(fs.readFileSync(file)).toString('utf8')
  const nl = jsonl.indexOf('\n')
  return nl >= 0 ? jsonl.slice(0, nl) : jsonl
}

function isDateDirBeforeCutoff(year, month, day, cutoff) {
  if (month === null) {
    const endOfYear = Date.UTC(year + 1, 0, 1) + DATE_PRUNE_MARGIN_MS
    return endOfYear < cutoff
  }
  if (day === null) {
    const endOfMonth = Date.UTC(year, month, 1) + DATE_PRUNE_MARGIN_MS
    return endOfMonth < cutoff
  }
  const endOfDay = Date.UTC(year, month - 1, day + 1) + DATE_PRUNE_MARGIN_MS
  return endOfDay < cutoff
}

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
    this.sessionMissCache = new Map()
    this.sessionCwdCache = new Map()
    this.snapshotCache = new Map()
    this.brainSkipCache = new Map()
    this.diagnostics = []
    this.revision = 1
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
    this.revision += 1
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
        this.revision += 1
      }
      entry.seenAt = now
    }

    let antigravityOk = true
    try {
      for (const dirent of fs.readdirSync(this.brainRoot, { withFileTypes: true })) {
        if (!dirent.isDirectory()) continue
        const key = 'antigravity:' + dirent.name
        if (!this.entries.has(key)) {
          const skipAt = this.brainSkipCache.get(dirent.name)
          if (skipAt !== undefined && now - skipAt < BRAIN_SKIP_TTL_MS) continue
        }
        const transcript = path.join(
          this.brainRoot, dirent.name, '.system_generated', 'logs', 'transcript.jsonl',
        )
        discover(key, 'antigravity', transcript, { convId: dirent.name })
        if (seen.has(key)) this.brainSkipCache.delete(dirent.name)
        else this.brainSkipCache.set(dirent.name, now)
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        antigravityOk = false
        this.diag('antigravity scan: ' + (error?.message ?? error))
      }
    }

    let codexOk = true
    try {
      const walk = (directory, depth, year, month) => {
        let dirents
        try {
          dirents = fs.readdirSync(directory, { withFileTypes: true })
        } catch {
          return
        }
        for (const dirent of dirents) {
          const full = path.join(directory, dirent.name)
          if (dirent.isDirectory()) {
            if (depth === 0 && YEAR_DIR_RE.test(dirent.name)) {
              const y = Number(dirent.name)
              if (isDateDirBeforeCutoff(y, null, null, cutoff)) continue
              walk(full, 1, y, null)
            } else if (depth === 1 && year !== null && TWO_DIGIT_RE.test(dirent.name)) {
              const m = Number(dirent.name)
              if (m >= 1 && m <= 12 && isDateDirBeforeCutoff(year, m, null, cutoff)) continue
              walk(full, 2, year, m)
            } else if (depth === 2 && year !== null && month !== null && TWO_DIGIT_RE.test(dirent.name)) {
              const d = Number(dirent.name)
              if (d >= 1 && d <= 31 && isDateDirBeforeCutoff(year, month, d, cutoff)) continue
              walk(full, 3, year, month)
            } else {
              walk(full, depth + 1, null, null)
            }
          } else if (dirent.isFile() && dirent.name.endsWith('.jsonl')) {
            const relative = path.relative(this.codexRoot, full).split(path.sep).join('/')
            discover('codex:' + relative, 'codex', full, { relative })
          }
        }
      }
      walk(this.codexRoot, 0, null, null)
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
      this.revision += 1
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
    let changed = false
    if (stat.size < entry.offset) {
      entry.offset = 0
      entry.framer.reset()
      entry.parser.reset()
      changed = true
    }
    if (stat.size > entry.offset) {
      const before = entry.offset
      try {
        this.readAppended(entry, stat.size)
      } catch (error) {
        this.diag('read ' + path.basename(entry.path) + ': ' + (error?.message ?? error))
      }
      if (entry.offset !== before) changed = true
    }
    if (entry.size !== stat.size || entry.mtimeMs !== stat.mtimeMs) changed = true
    entry.size = stat.size
    entry.mtimeMs = stat.mtimeMs
    if (changed) this.revision += 1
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

  findSessionFile(sessionId, now = this.now()) {
    const cached = this.sessionFileCache.get(sessionId)
    if (cached && fs.existsSync(cached)) return cached
    if (cached) this.sessionFileCache.delete(sessionId)
    const missedAt = this.sessionMissCache.get(sessionId)
    if (missedAt !== undefined && now - missedAt < SESSION_MISS_TTL_MS) return null
    for (const name of [sessionId, 'session-' + sessionId]) {
      const direct = path.join(this.sessionsRoot, name, 'session.v4.jsonl.zstd')
      if (fs.existsSync(direct)) {
        this.sessionMissCache.delete(sessionId)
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
            this.sessionMissCache.delete(sessionId)
            this.sessionFileCache.set(sessionId, candidate)
            return candidate
          }
        }
      }
    } catch {
      // Missing sessions root means no attribution; the global list still works.
    }
    this.sessionMissCache.set(sessionId, now)
    if (this.sessionMissCache.size > MAX_SESSION_CWD_CACHE) {
      const oldest = this.sessionMissCache.keys().next().value
      if (oldest !== undefined) this.sessionMissCache.delete(oldest)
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
      const header = readZstdFirstLine(file)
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
    if (!sessionId || !/^[A-Za-z0-9_-]+$/.test(sessionId)) return { found: false, prompts: [], normalized: [], version: 0 }
    const cached = this.sessionCache.get(sessionId)
    if (cached && now - cached.readAt < SESSION_PROMPT_TTL_MS) {
      return { found: true, prompts: cached.prompts, normalized: cached.normalized, version: cached.version }
    }
    let file = cached?.file || this.sessionFileCache.get(sessionId) || null
    let stat = null
    if (file) {
      try {
        stat = fs.statSync(file)
      } catch {
        stat = null
        file = null
        this.sessionFileCache.delete(sessionId)
      }
    }
    if (!file) {
      file = this.findSessionFile(sessionId, now)
      if (!file) {
        this.sessionFileCache.delete(sessionId)
        this.sessionCache.delete(sessionId)
        return { found: false, prompts: [], normalized: [], version: 0 }
      }
      try {
        stat = fs.statSync(file)
      } catch {
        return { found: false, prompts: [], normalized: [], version: 0 }
      }
    }
    if (cached && cached.file === file && cached.mtimeMs === stat.mtimeMs) {
      cached.readAt = now
      return { found: true, prompts: cached.prompts, normalized: cached.normalized, version: cached.version }
    }
    let prompts
    try {
      const rawBuf = zlib.zstdDecompressSync(fs.readFileSync(file))
      prompts = extractSessionPromptsFromBuffer(rawBuf)
    } catch (error) {
      this.diag('session log: ' + (error?.message ?? error))
      prompts = cached?.prompts ?? []
    }
    const normalized = prompts.map((item) => ({ tool: item.tool, normalized: normalizePrompt(item.prompt) }))
    const version = (cached?.version ?? 0) + 1
    this.sessionCache.set(sessionId, { file, mtimeMs: stat.mtimeMs, readAt: now, prompts, normalized, version })
    return { found: true, prompts, normalized, version }
  }

  /** Lightweight check of the session prompt cache version without building a snapshot. */
  sessionAttributionVersion(sessionId) {
    if (!sessionId) return 'none'
    const now = this.now()
    const attribution = this.promptsForSession(sessionId, now)
    return (attribution.found ? '1:' : '0:') + attribution.version
  }

  snapshot(sessionId) {
    const now = this.now()
    const attribution = sessionId
      ? this.promptsForSession(sessionId, now)
      : { found: false, prompts: [], normalized: [], version: 0 }
    const cacheKey = sessionId ?? ''
    const cached = this.snapshotCache.get(cacheKey)
    if (
      cached
      && cached.revision === this.revision
      && cached.sessionFound === attribution.found
      && cached.sessionVersion === attribution.version
      && now >= cached.validFrom
      && now <= cached.validUntil
    ) {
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
          matchedCount: cached.matchedCount,
        },
        limits: {
          lookbackHours: this.config.lookbackHours,
          maxRuns: this.config.maxRuns,
          staleAfterMs: this.config.staleAfterMs,
        },
        runs: cached.runs.map((run) => ({ ...run })),
        diagnostics: cached.diagnostics.slice(),
        totalRecent: cached.totalRecent,
      }
    }
    const lookbackMs = this.config.lookbackHours * 3600000
    const cutoff = now - lookbackMs
    const all = []
    let validUntil = Number.POSITIVE_INFINITY
    const candidates = attribution.normalized
    for (const entry of this.entries.values()) {
      const view = this.viewOf(entry, now)
      if (view.updatedAt < cutoff) continue
      const entryCutoffExpiry = view.updatedAt + lookbackMs
      if (entryCutoffExpiry < validUntil) validUntil = entryCutoffExpiry
      if (view.status === 'running') {
        const lastAt = entry.parser.updatedAt ?? entry.parser.startedAt
        if (lastAt !== null) {
          const staleExpiry = lastAt + this.config.staleAfterMs
          if (staleExpiry < validUntil) validUntil = staleExpiry
        }
      }
      const normPrompt = entry.parser.normalizedPrompt || normalizePrompt(entry.parser.prompt ?? '')
      let matchedTool = null
      let isMatched = false
      if (candidates.length > 0 && normPrompt) {
        for (let i = 0; i < candidates.length; i += 1) {
          if (promptsMatchNormalized(candidates[i].normalized, normPrompt)) {
            isMatched = true
            matchedTool = candidates[i].tool ?? null
            break
          }
        }
      }
      view.matched = isMatched
      view.matchedTool = matchedTool
      all.push(view)
    }
    const byUpdated = (a, b) => b.updatedAt - a.updatedAt
    const matched = all.filter(view => view.matched).sort(byUpdated)
    const others = all.filter(view => !view.matched).sort(byUpdated)
    const runs = matched.concat(others).slice(0, this.config.maxRuns)
    const diagnostics = this.diagnostics.slice(0, 5)
    this.snapshotCache.delete(cacheKey)
    this.snapshotCache.set(cacheKey, {
      revision: this.revision,
      sessionFound: attribution.found,
      sessionVersion: attribution.version,
      validFrom: now,
      validUntil,
      runs,
      matchedCount: matched.length,
      totalRecent: all.length,
      diagnostics,
    })
    while (this.snapshotCache.size > MAX_SNAPSHOT_CACHE) {
      const oldest = this.snapshotCache.keys().next().value
      if (oldest === undefined) break
      this.snapshotCache.delete(oldest)
    }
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
      runs: runs.map((run) => ({ ...run })),
      diagnostics: diagnostics.slice(),
      totalRecent: all.length,
    }
  }
}
