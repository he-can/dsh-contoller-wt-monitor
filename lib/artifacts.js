/** Bounded in-memory run activity/output/diff collector for M4-B observability. Never persisted or fed to models. */

export const MAX_ARTIFACTS_PER_RUN = 40
export const MAX_ARTIFACT_TEXT_CHARS = 16384
export const MAX_RUN_ARTIFACT_CHARS = 131072
export const MAX_DETAILS_RESPONSE_BYTES = 196608

const HEAD_KEEP_CHARS = 4096
const MAX_PRE_SANITIZE_CHARS = 262144
const MAX_TITLE_CHARS = 240
const MAX_COMMAND_CHARS = 1000
const MAX_PATH_CHARS = 500
const MAX_DIFF_LINES = 400
const MAX_SYNTHETIC_DIFF_SOURCE_CHARS = 12000

const ANSI_ESCAPE_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g
const CONTROL_CHARS_KEEP_NL_TAB_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g
const SINGLE_LINE_CTRL_RE = /[\u0000-\u001f\u007f-\u009f]+/g

const SECRET_PATTERNS = [
  /-----BEGIN [A-Z0-9 ]+ PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]+ PRIVATE KEY-----/g,
  /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{20,}\b/g,
  /\b(?:sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35})\b/g,
]

const TEST_COMMAND_RE = /(?:^|[\s&|;("'/`\\])(?:node(?:\.exe)?(?:\\?["'])?\s+(?:[^\n]*\s)?--test\b|pytest(?:\.exe)?(?:\\?["'])?(?:\s|$)|py\.test\b|vitest\b|jest\b|mocha\b|ava\b|cargo\s+test\b|go\s+test\b|dotnet\s+test\b|mvn\s+test\b|gradle\s+test\b|(?:npm|pnpm|yarn|bun)(?:\.(?:cmd|exe))?(?:\\?["'])?\s+(?:run\s+)?test\b|phpunit\b|rspec\b|ctest\b)/i

const READ_TOOL_RE = /^(?:read_file|view_file|view_file_outline|view_code_item|mcp_.*read_slices|mcp_.*quick_outline|cat|read)$/i
const COMMAND_TOOL_RE = /^(?:run_command|exec_command|shell|bash|terminal|execute_command|command_execution|mcp_.*run_checks)$/i
const DIFF_TOOL_RE = /^(?:edit_file|multi_replace_file_content|replace_file_content|write_file|write_to_file|apply_patch|file_change|patch)$/i

/** Strip ANSI sequences, normalize CRLF/CR to LF, remove unsafe control characters, and redact obvious secret tokens. */
export function sanitizeOutputText(raw) {
  if (typeof raw !== 'string' || !raw) return ''
  let text = raw
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(ANSI_ESCAPE_RE, '')
    .replace(CONTROL_CHARS_KEEP_NL_TAB_RE, '')
  for (let i = 0; i < SECRET_PATTERNS.length; i += 1) {
    const pattern = SECRET_PATTERNS[i]
    pattern.lastIndex = 0
    if (i === 1) text = text.replace(pattern, '$1[REDACTED]')
    else text = text.replace(pattern, '[REDACTED]')
  }
  return text
}

function cleanSingleLine(value, maxLen) {
  if (typeof value !== 'string') return ''
  const cleaned = sanitizeOutputText(value).replace(SINGLE_LINE_CTRL_RE, ' ').replace(/\s+/g, ' ').trim()
  if (cleaned.length <= maxLen) return cleaned
  return maxLen <= 1 ? cleaned.slice(0, maxLen) : cleaned.slice(0, maxLen - 1) + '…'
}

function formatCommand(raw) {
  if (typeof raw === 'string') return cleanSingleLine(raw, MAX_COMMAND_CHARS)
  if (Array.isArray(raw)) {
    const parts = []
    for (let i = 0; i < raw.length && i < 60; i += 1) {
      const item = raw[i]
      if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') {
        const s = String(item)
        parts.push(/[\s"'\\]/.test(s) ? JSON.stringify(s) : s)
      }
    }
    return cleanSingleLine(parts.join(' '), MAX_COMMAND_CHARS)
  }
  return ''
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function finiteInt(value) {
  return typeof value === 'number' && Number.isInteger(value) ? value : null
}

function finiteNonNeg(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

/** Parse duration in milliseconds from numeric fields, Rust-style { secs, nanos } objects, or start/end timestamps. */
function parseDurationMs(item, payload = null) {
  const direct = finiteNonNeg(item?.durationMs ?? item?.duration_ms)
  if (direct !== null) return Math.round(direct)
  const rawDuration = item?.duration
  if (typeof rawDuration === 'number' && Number.isFinite(rawDuration) && rawDuration >= 0) {
    return Math.round(rawDuration)
  }
  if (isPlainObject(rawDuration)) {
    const secs = finiteNonNeg(rawDuration.secs ?? rawDuration.seconds)
    const nanos = finiteNonNeg(rawDuration.nanos ?? rawDuration.nanoseconds)
    if (secs !== null || nanos !== null) {
      return Math.round((secs ?? 0) * 1000 + (nanos ?? 0) / 1e6)
    }
  }
  const startMs = finiteNonNeg(
    payload?.started_at_ms ?? payload?.startedAtMs ?? item?.started_at_ms ?? item?.startedAtMs,
  )
  const endMs = finiteNonNeg(
    payload?.completed_at_ms ?? payload?.completedAtMs ?? item?.completed_at_ms ?? item?.completedAtMs,
  )
  if (startMs !== null && endMs !== null && endMs >= startMs) {
    return Math.round(endMs - startMs)
  }
  return null
}

/** Sanitize and compact potentially huge single-shot text/diff strings in bounded O(1) memory/time. */
function sanitizeAndCompact(raw, maxChars, keepTail) {
  if (typeof raw !== 'string' || !raw) return { text: '', truncated: false, omitted: 0 }
  let work = raw
  let preOmitted = 0
  if (work.length > MAX_PRE_SANITIZE_CHARS) {
    preOmitted = work.length - MAX_PRE_SANITIZE_CHARS
    if (keepTail) {
      const headLen = Math.floor(MAX_PRE_SANITIZE_CHARS * 0.25)
      const tailLen = MAX_PRE_SANITIZE_CHARS - headLen - 1
      work = work.slice(0, headLen) + '\n' + work.slice(work.length - tailLen)
    } else {
      work = work.slice(0, MAX_PRE_SANITIZE_CHARS)
    }
  }
  const clean = sanitizeOutputText(work)
  const compacted = compactText(clean, maxChars, keepTail)
  return {
    text: compacted.text,
    truncated: compacted.truncated || preOmitted > 0,
    omitted: compacted.omitted + preOmitted,
  }
}

/** Extract unified diff, paths, and fallback text from Codex FileChange item (array or path-keyed map). */
function extractCodexFileChange(item) {
  const changes = item.changes
  const diffChunks = []
  const paths = []
  const summaryLines = []
  if (Array.isArray(changes)) {
    for (let i = 0; i < changes.length && i < 50; i += 1) {
      const c = changes[i]
      if (!isPlainObject(c)) continue
      const p = cleanSingleLine(c.path || c.filePath || '', MAX_PATH_CHARS)
      const moveTo = cleanSingleLine(c.move_path || c.movePath || '', MAX_PATH_CHARS)
      if (p) paths.push(moveTo && moveTo !== p ? `${p} -> ${moveTo}` : p)
      const d = typeof c.diff === 'string'
        ? c.diff
        : (typeof c.unified_diff === 'string'
            ? c.unified_diff
            : (typeof c.unifiedDiff === 'string' ? c.unifiedDiff : ''))
      if (d) {
        const header = p && !d.includes('+++') ? `--- a/${p}\n+++ b/${moveTo || p}\n` : ''
        diffChunks.push(header + d)
      } else if (p) {
        const moveSuffix = moveTo && moveTo !== p ? ` -> ${moveTo}` : ''
        summaryLines.push(`${cleanSingleLine(String(c.kind || c.type || 'change'), 32)} ${p}${moveSuffix}`)
      }
    }
  } else if (isPlainObject(changes)) {
    for (const [pKey, val] of Object.entries(changes).slice(0, 50)) {
      const p = cleanSingleLine(pKey, MAX_PATH_CHARS)
      const moveTo = isPlainObject(val) ? cleanSingleLine(val.move_path || val.movePath || '', MAX_PATH_CHARS) : ''
      if (p) paths.push(moveTo && moveTo !== p ? `${p} -> ${moveTo}` : p)
      if (isPlainObject(val)) {
        const d = typeof val.diff === 'string'
          ? val.diff
          : (typeof val.unified_diff === 'string'
              ? val.unified_diff
              : (typeof val.unifiedDiff === 'string' ? val.unifiedDiff : ''))
        if (d) {
          const header = p && !d.includes('+++') ? `--- a/${p}\n+++ b/${moveTo || p}\n` : ''
          diffChunks.push(header + d)
        } else if (p) {
          const moveSuffix = moveTo && moveTo !== p ? ` -> ${moveTo}` : ''
          summaryLines.push(`${cleanSingleLine(String(val.type || val.kind || 'change'), 32)} ${p}${moveSuffix}`)
        }
      }
    }
  }
  const combinedDiff = diffChunks.join('\n')
  const mainPath = paths.length === 1 ? paths[0] : (paths.length > 1 ? `${paths[0]} (+${paths.length - 1})` : '')
  const stdout = typeof item.stdout === 'string' ? item.stdout.trim() : ''
  const stderr = typeof item.stderr === 'string' ? item.stderr.trim() : ''
  const output = typeof item.output === 'string' ? item.output.trim() : ''
  let fallbackText = null
  if (combinedDiff) {
    fallbackText = stderr || null
  } else {
    const parts = []
    if (summaryLines.length) parts.push(summaryLines.join('\n'))
    if (stdout) parts.push(stdout)
    if (stderr) parts.push(stderr)
    if (!parts.length && output) parts.push(output)
    fallbackText = parts.length ? parts.join('\n') : null
  }
  return { combinedDiff, mainPath, paths, summaryLines, fallbackText }
}

/** Conservative test-command classifier (only classifies kind; never guesses pass/fail without native exitCode). */
export function isTestCommand(command) {
  if (typeof command !== 'string' || !command.trim()) return false
  return TEST_COMMAND_RE.test(command)
}

/** Compute +added/-removed line counts for a unified diff string. */
export function computeDiffStats(diff, partial = false) {
  if (typeof diff !== 'string' || !diff) return null
  let added = 0
  let removed = 0
  const lines = diff.split('\n')
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (line.startsWith('+') && !line.startsWith('+++')) added += 1
    else if (line.startsWith('-') && !line.startsWith('---')) removed += 1
  }
  return { added, removed, partial: Boolean(partial) }
}

/** Compact a string to maxChars, keeping head+tail for streaming outputs or head for diffs/reads. */
function compactText(text, maxChars, keepTail) {
  if (text.length <= maxChars) return { text, truncated: false, omitted: 0 }
  const omitted = text.length - maxChars
  if (!keepTail || maxChars <= HEAD_KEEP_CHARS + 32) {
    return { text: text.slice(0, maxChars), truncated: true, omitted }
  }
  const headLen = Math.min(HEAD_KEEP_CHARS, Math.floor(maxChars * 0.25))
  const tailLen = Math.max(0, maxChars - headLen - 1)
  return {
    text: text.slice(0, headLen) + '\n' + text.slice(text.length - tailLen),
    truncated: true,
    omitted,
  }
}

/** Build a bounded line diff from oldText and newText (used when ACP ToolCallContent::Diff or edit_file provides both). */
export function buildLineDiff(filePath, oldText, newText, { partial = false } = {}) {
  const safePath = cleanSingleLine(filePath || '', MAX_PATH_CHARS) || 'file'
  const oldStr = typeof oldText === 'string' ? sanitizeOutputText(oldText) : ''
  const newStr = typeof newText === 'string' ? sanitizeOutputText(newText) : ''
  if (!oldStr && !newStr) return { diff: '', stats: null, truncated: false, omitted: 0 }

  let truncated = false
  let omitted = 0
  let oldWork = oldStr
  let newWork = newStr
  if (oldWork.length > MAX_SYNTHETIC_DIFF_SOURCE_CHARS) {
    omitted += oldWork.length - MAX_SYNTHETIC_DIFF_SOURCE_CHARS
    oldWork = oldWork.slice(0, MAX_SYNTHETIC_DIFF_SOURCE_CHARS)
    truncated = true
  }
  if (newWork.length > MAX_SYNTHETIC_DIFF_SOURCE_CHARS) {
    omitted += newWork.length - MAX_SYNTHETIC_DIFF_SOURCE_CHARS
    newWork = newWork.slice(0, MAX_SYNTHETIC_DIFF_SOURCE_CHARS)
    truncated = true
  }

  const oldLines = oldWork ? oldWork.split('\n') : []
  const newLines = newWork ? newWork.split('\n') : []
  let prefix = 0
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
    prefix += 1
  }
  let suffix = 0
  while (
    suffix < oldLines.length - prefix
    && suffix < newLines.length - prefix
    && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1
  }

  const out = [`--- a/${safePath}`, `+++ b/${safePath}`]
  const ctxBefore = Math.max(0, prefix - 2)
  const oldChangedEnd = oldLines.length - suffix
  const newChangedEnd = newLines.length - suffix
  const ctxAfterEndOld = Math.min(oldLines.length, oldChangedEnd + 2)
  const oldCount = ctxAfterEndOld - ctxBefore
  const newCount = (newChangedEnd - ctxBefore) + (ctxAfterEndOld - oldChangedEnd)
  out.push(`@@ -${ctxBefore + 1},${oldCount} +${ctxBefore + 1},${newCount} @@`)

  for (let i = ctxBefore; i < prefix; i += 1) out.push(' ' + oldLines[i])
  for (let i = prefix; i < oldChangedEnd; i += 1) out.push('-' + oldLines[i])
  for (let i = prefix; i < newChangedEnd; i += 1) out.push('+' + newLines[i])
  for (let i = oldChangedEnd; i < ctxAfterEndOld; i += 1) out.push(' ' + oldLines[i])

  if (out.length > MAX_DIFF_LINES) {
    omitted += out.slice(MAX_DIFF_LINES).join('\n').length
    out.length = MAX_DIFF_LINES
    truncated = true
  }
  const rawDiff = out.join('\n')
  const compacted = compactText(rawDiff, MAX_ARTIFACT_TEXT_CHARS, false)
  const finalDiff = compacted.text
  return {
    diff: finalDiff,
    stats: computeDiffStats(finalDiff, partial),
    truncated: truncated || compacted.truncated,
    omitted: omitted + compacted.omitted,
  }
}

/** Convert Codex apply_patch custom tool input into unified-like +/- lines (only from native patch payload). */
function parseApplyPatchInput(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return { path: '', diff: '' }
  const clean = sanitizeOutputText(raw)
  const lines = clean.split('\n')
  const files = []
  const out = []
  for (let i = 0; i < lines.length && out.length < MAX_DIFF_LINES; i += 1) {
    const line = lines[i]
    const updateMatch = line.match(/^\*\*\*\s+(Update|Add|Delete)\s+File:\s*(.+)$/)
    if (updateMatch) {
      const action = updateMatch[1]
      const filePath = cleanSingleLine(updateMatch[2], MAX_PATH_CHARS)
      if (filePath) files.push(filePath)
      if (action === 'Add') {
        out.push('--- /dev/null', '+++ b/' + filePath)
      } else if (action === 'Delete') {
        out.push('--- a/' + filePath, '+++ /dev/null')
      } else {
        out.push('--- a/' + filePath, '+++ b/' + filePath)
      }
      continue
    }
    if (line.startsWith('*** Begin Patch') || line.startsWith('*** End Patch') || line.startsWith('*** End of File')) continue
    if (line.startsWith('@@') || line.startsWith('+') || line.startsWith('-') || line.startsWith(' ')) {
      out.push(line)
    }
  }
  return {
    path: files.length === 1 ? files[0] : (files.length > 1 ? `${files[0]} (+${files.length - 1})` : ''),
    diff: out.join('\n'),
  }
}

/** Parse native Codex exec_command function_call_output header strictly; never guesses exitCode if header is absent. */
function parseCodexExecLogOutput(raw) {
  if (typeof raw !== 'string') return { exitCode: null, durationMs: null, body: '', failedHeader: false }
  const text = sanitizeOutputText(raw)
  let exitCode = null
  let durationMs = null
  const exitMatch = text.match(/(?:^|\n)Process exited with code (-?\d+)(?:\n|$)/)
  if (exitMatch) {
    const n = Number(exitMatch[1])
    if (Number.isInteger(n)) exitCode = n
  }
  const wallMatch = text.match(/(?:^|\n)Wall time:\s*([0-9]+(?:\.[0-9]+)?)\s*seconds?(?:\n|$)/i)
  if (wallMatch) {
    const sec = Number(wallMatch[1])
    if (Number.isFinite(sec) && sec >= 0) durationMs = Math.round(sec * 1000)
  }
  const outIdx = text.indexOf('\nOutput:\n')
  let body = text
  if (outIdx >= 0) body = text.slice(outIdx + '\nOutput:\n'.length)
  else if (text.startsWith('Output:\n')) body = text.slice('Output:\n'.length)
  const failedHeader = /^exec_command failed:/i.test(text) || /Rejected\(/.test(text)
  return { exitCode, durationMs, body, failedHeader }
}

/** Parse native Antigravity run_command GENERIC output header strictly; never guesses exitCode if absent. */
function parseAgyCommandLogOutput(raw) {
  if (typeof raw !== 'string') return { exitCode: null, body: '' }
  const text = sanitizeOutputText(raw)
  let exitCode = null
  const exitMatch = text.match(/(?:^|\n)Command exited with code (-?\d+)\.?/i)
  if (exitMatch) {
    const n = Number(exitMatch[1])
    if (Number.isInteger(n)) exitCode = n
  }
  const marker = text.indexOf('Command output:\n')
  const body = marker >= 0 ? text.slice(marker + 'Command output:\n'.length) : text
  return { exitCode, body }
}

/** Empty bounded summary shape for /state. */
export function emptyOutputSummary(available = false) {
  return {
    available: Boolean(available),
    total: 0,
    dropped: 0,
    running: 0,
    failed: 0,
    commandCount: 0,
    diffCount: 0,
    readCount: 0,
    truncated: false,
    revision: 0,
  }
}

function summarySignature(summary) {
  return [
    summary.available ? 1 : 0,
    summary.total,
    summary.dropped,
    summary.running,
    summary.failed,
    summary.commandCount,
    summary.diffCount,
    summary.readCount,
    summary.truncated ? 1 : 0,
  ].join('|')
}

function normalizeStatus(rawStatus, { kind, exitCode, failed = false } = {}) {
  const s = typeof rawStatus === 'string' ? rawStatus.toLowerCase() : ''
  if (s === 'inprogress' || s === 'in_progress' || s === 'running' || s === 'pending') return 'running'
  if (failed || s === 'failed' || s === 'error' || s === 'declined' || s === 'cancelled') return 'failed'
  if (exitCode !== null && exitCode !== undefined) {
    if (exitCode !== 0) return 'failed'
    if (kind === 'test') return 'passed'
    return 'done'
  }
  if (s === 'passed') return kind === 'test' ? 'passed' : 'done'
  if (s === 'completed' || s === 'done' || s === 'ok') return 'done'
  return 'done'
}

/** Bounded in-memory collector for one run's live or log-derived artifacts. */
export class ArtifactStore {
  constructor({ harness = 'codex', now = () => Date.now(), available = true } = {}) {
    this.harness = harness
    this.now = typeof now === 'function' ? now : () => Date.now()
    this.available = Boolean(available)
    this._items = []
    this._byId = new Map()
    this._seq = 0
    this._dropped = 0
    this.revision = 0
    this._summarySig = ''
    this._cachedSummary = null
  }

  get size() {
    return this._items.length
  }

  has(id) {
    return this._byId.has(id)
  }

  clear({ available = this.available } = {}) {
    const hadItems = this._items.length > 0 || this._dropped > 0 || this.available !== Boolean(available)
    this._items = []
    this._byId.clear()
    this._dropped = 0
    this.available = Boolean(available)
    this._cachedSummary = null
    if (hadItems) this.revision += 1
    return hadItems
  }

  _materializeText(item) {
    if (!item._chunks || item._chunks.length === 0) return
    const keepTail = item.kind === 'command' || item.kind === 'test' || item.kind === 'tool'
    const combined = (item.text ? item.text : '') + item._chunks.join('')
    item._chunks = []
    item._bufferedChars = 0
    const compacted = compactText(combined, MAX_ARTIFACT_TEXT_CHARS, keepTail)
    item.text = compacted.text
    if (compacted.truncated) {
      item.truncated = true
      item.omittedChars += compacted.omitted
    }
  }

  _itemChars(item) {
    return (item.text ? item.text.length : 0)
      + (item._bufferedChars || 0)
      + (item.diff ? item.diff.length : 0)
  }

  _enforceLimits() {
    // 1. Cap item count, preserving running and recent failed items before dropping done items.
    while (this._items.length > MAX_ARTIFACTS_PER_RUN) {
      const idx = this._pickEvictIndex()
      if (idx < 0) break
      const [removed] = this._items.splice(idx, 1)
      if (removed) this._byId.delete(removed.id)
      this._dropped += 1
    }

    // 2. Cap total characters across all items in the run.
    let total = 0
    for (let i = 0; i < this._items.length; i += 1) total += this._itemChars(this._items[i])
    if (total <= MAX_RUN_ARTIFACT_CHARS) return

    // First trim oldest done items to a short excerpt so we keep metadata without blowing memory.
    for (let i = 0; i < this._items.length && total > MAX_RUN_ARTIFACT_CHARS; i += 1) {
      const item = this._items[i]
      if (item.status === 'running' || item.status === 'failed') continue
      this._materializeText(item)
      const before = this._itemChars(item)
      if (before <= 512) continue
      if (item.text.length > 512) {
        item.omittedChars += item.text.length - 512
        item.text = item.text.slice(0, 512)
        item.truncated = true
      }
      if (item.diff.length > 512) {
        item.omittedChars += item.diff.length - 512
        item.diff = item.diff.slice(0, 512)
        item.truncated = true
      }
      total -= (before - this._itemChars(item))
    }

    // If still over budget, evict oldest evictable items.
    while (total > MAX_RUN_ARTIFACT_CHARS && this._items.length > 1) {
      const idx = this._pickEvictIndex()
      if (idx < 0) break
      const [removed] = this._items.splice(idx, 1)
      if (removed) {
        total -= this._itemChars(removed)
        this._byId.delete(removed.id)
      }
      this._dropped += 1
    }
  }

  _pickEvictIndex() {
    // Prefer oldest non-running, non-failed item.
    for (let i = 0; i < this._items.length; i += 1) {
      const st = this._items[i].status
      if (st !== 'running' && st !== 'failed') return i
    }
    // Next, oldest failed item (keep the latest failed item if there are multiple).
    let failedCount = 0
    let firstFailed = -1
    for (let i = 0; i < this._items.length; i += 1) {
      if (this._items[i].status === 'failed') {
        if (firstFailed < 0) firstFailed = i
        failedCount += 1
      }
    }
    if (failedCount > 1 && firstFailed >= 0) return firstFailed
    // Finally, oldest item overall.
    return this._items.length > 0 ? 0 : -1
  }

  _touch(summaryMightChange = true) {
    this.revision += 1
    this._cachedSummary = null
    if (!summaryMightChange) return false
    const nextSummary = this.summary()
    const nextSig = summarySignature(nextSummary)
    const changed = nextSig !== this._summarySig
    this._summarySig = nextSig
    return changed
  }

  /** Create or update one normalized artifact. Returns true if /state summary changed. */
  upsert({
    id,
    kind = 'tool',
    title = '',
    command = '',
    path = '',
    status = 'running',
    exitCode = null,
    startedAt = null,
    updatedAt = null,
    durationMs = null,
    text = null,
    appendText = null,
    diff = null,
    diffStats = null,
    testBasis = '',
    truncated = false,
    omittedChars = 0,
  }) {
    const safeId = cleanSingleLine(String(id || ''), 128) || ('art-' + (this._seq + 1))
    const ts = finiteNonNeg(updatedAt) ?? finiteNonNeg(startedAt) ?? this.now()
    let item = this._byId.get(safeId)
    const prevStatus = item ? item.status : ''
    const prevKind = item ? item.kind : ''
    const prevTruncated = item ? item.truncated : false
    const prevDropped = this._dropped
    let isNew = false
    if (!item) {
      isNew = true
      this._seq += 1
      const safeKind = ['command', 'test', 'diff', 'read', 'tool'].includes(kind) ? kind : 'tool'
      item = {
        id: safeId,
        seq: this._seq,
        kind: safeKind,
        title: cleanSingleLine(title || command || path || safeKind, MAX_TITLE_CHARS),
        command: cleanSingleLine(command, MAX_COMMAND_CHARS),
        path: cleanSingleLine(path, MAX_PATH_CHARS),
        status: ['running', 'passed', 'failed', 'done'].includes(status) ? status : 'done',
        exitCode: finiteInt(exitCode),
        startedAt: finiteNonNeg(startedAt) ?? ts,
        updatedAt: ts,
        durationMs: finiteNonNeg(durationMs),
        text: '',
        _chunks: [],
        _bufferedChars: 0,
        diff: '',
        diffStats: null,
        testBasis: testBasis === 'command+exitCode' || testBasis === 'native' ? testBasis : '',
        truncated: Boolean(truncated),
        omittedChars: finiteNonNeg(omittedChars) ?? 0,
      }
      this._items.push(item)
      this._byId.set(safeId, item)
    } else {
      if (kind && ['command', 'test', 'diff', 'read', 'tool'].includes(kind)) {
        if (item.kind === 'tool' || (item.kind === 'command' && kind === 'test')) item.kind = kind
      }
      if (title) item.title = cleanSingleLine(title, MAX_TITLE_CHARS)
      if (command) {
        item.command = cleanSingleLine(command, MAX_COMMAND_CHARS)
        if (!item.title) item.title = cleanSingleLine(command, MAX_TITLE_CHARS)
      }
      if (path) {
        item.path = cleanSingleLine(path, MAX_PATH_CHARS)
        if (!item.title) item.title = cleanSingleLine(path, MAX_TITLE_CHARS)
      }
      if (status && ['running', 'passed', 'failed', 'done'].includes(status)) item.status = status
      if (exitCode !== undefined && exitCode !== null && finiteInt(exitCode) !== null) {
        item.exitCode = finiteInt(exitCode)
      }
      if (finiteNonNeg(durationMs) !== null) item.durationMs = finiteNonNeg(durationMs)
      item.updatedAt = Math.max(item.updatedAt ?? 0, ts)
      if (testBasis === 'command+exitCode' || testBasis === 'native') item.testBasis = testBasis
      if (truncated) item.truncated = true
      if (finiteNonNeg(omittedChars)) item.omittedChars += finiteNonNeg(omittedChars)
    }

    const keepTail = item.kind === 'command' || item.kind === 'test' || item.kind === 'tool'
    if (typeof appendText === 'string' && appendText.length > 0) {
      const cleanChunk = sanitizeOutputText(appendText)
      if (cleanChunk) {
        item._chunks.push(cleanChunk)
        item._bufferedChars += cleanChunk.length
        if (item._bufferedChars > Math.floor(MAX_ARTIFACT_TEXT_CHARS * 1.5)) {
          this._materializeText(item)
        }
      }
    }
    if (typeof text === 'string') {
      item._chunks = []
      item._bufferedChars = 0
      const compacted = sanitizeAndCompact(text, MAX_ARTIFACT_TEXT_CHARS, keepTail)
      item.text = compacted.text
      if (compacted.truncated) {
        item.truncated = true
        item.omittedChars += compacted.omitted
      }
    }
    if (typeof diff === 'string' && diff.length > 0) {
      const compacted = sanitizeAndCompact(diff, MAX_ARTIFACT_TEXT_CHARS, false)
      item.diff = compacted.text
      if (compacted.truncated) {
        item.truncated = true
        item.omittedChars += compacted.omitted
      }
      item.diffStats = diffStats || computeDiffStats(item.diff, false)
    } else if (diffStats && !item.diffStats) {
      item.diffStats = diffStats
    }

    // Re-evaluate final status if exitCode arrived on a finished command/test
    if (item.status !== 'running' && item.exitCode !== null) {
      if (item.exitCode !== 0) item.status = 'failed'
      else if (item.kind === 'test') {
        item.status = 'passed'
        if (!item.testBasis) item.testBasis = 'command+exitCode'
      }
    }

    this._enforceLimits()
    const summaryMightChange = isNew
      || item.status !== prevStatus
      || item.kind !== prevKind
      || item.truncated !== prevTruncated
      || this._dropped !== prevDropped
    return this._touch(summaryMightChange)
  }

  /** Append streaming output delta to an existing or newly tracked command/diff item in amortized O(1). */
  appendDelta(id, delta, { kind = 'command', at = null } = {}) {
    if (typeof delta !== 'string' || !delta) return false
    const safeId = cleanSingleLine(String(id || ''), 128)
    if (!safeId) return false
    const existing = this._byId.get(safeId)
    if (!existing) {
      return this.upsert({
        id: safeId,
        kind,
        title: kind === 'diff' ? 'File change' : 'Command',
        status: 'running',
        startedAt: at,
        updatedAt: at,
        appendText: delta,
      })
    }
    const clean = sanitizeOutputText(delta)
    if (!clean) return false
    existing._chunks.push(clean)
    existing._bufferedChars += clean.length
    existing.updatedAt = Math.max(existing.updatedAt ?? 0, finiteNonNeg(at) ?? this.now())
    let summaryChanged = false
    const wasTruncated = existing.truncated
    if (existing._bufferedChars > Math.floor(MAX_ARTIFACT_TEXT_CHARS * 1.5)) {
      this._materializeText(existing)
    }
    this._enforceLimits()
    if (!wasTruncated && existing.truncated) summaryChanged = true
    return this._touch(summaryChanged)
  }

  /** Settle any still-running items when a turn or run ends. Returns true if summary changed. */
  settleRunning(targetStatus = 'done') {
    const next = targetStatus === 'failed' ? 'failed' : 'done'
    let changed = false
    for (let i = 0; i < this._items.length; i += 1) {
      const item = this._items[i]
      if (item.status === 'running') {
        this._materializeText(item)
        item.status = next
        item.updatedAt = Math.max(item.updatedAt ?? 0, this.now())
        changed = true
      }
    }
    if (changed) return this._touch(true)
    return false
  }

  /** Ingest one live Codex app-server JSON-RPC notification. Returns true if /state summary changed. */
  ingestCodexNotification(method, params) {
    if (typeof method !== 'string' || !isPlainObject(params)) return false
    try {
      // Streaming deltas
      if (
        method === 'item/commandExecution/outputDelta'
        || method === 'commandExecution/outputDelta'
        || method === 'codex/event/exec_command_output_delta'
      ) {
        const id = params.itemId || params.item_id || params.call_id || params.callId || params.id || ''
        const delta = typeof params.delta === 'string'
          ? params.delta
          : (typeof params.chunk === 'string' ? params.chunk : (typeof params.output === 'string' ? params.output : ''))
        if (!id || !delta) return false
        return this.appendDelta('codex-cmd:' + id, delta, { kind: 'command' })
      }
      if (method === 'item/fileChange/outputDelta' || method === 'fileChange/outputDelta') {
        const id = params.itemId || params.item_id || params.id || ''
        const delta = typeof params.delta === 'string' ? params.delta : ''
        if (!id || !delta) return false
        return this.appendDelta('codex-diff:' + id, delta, { kind: 'diff' })
      }

      if (method !== 'item/started' && method !== 'item/completed') return false
      const item = params.item
      if (!isPlainObject(item)) return false
      const rawType = String(item.type || item.itemType || '')
      const isCompleted = method === 'item/completed'
      const itemId = typeof item.id === 'string' && item.id ? item.id : ('item-' + (this._seq + 1))

      // 1. CommandExecution
      if (rawType === 'commandExecution' || rawType === 'command_execution' || rawType === 'CommandExecution') {
        const command = formatCommand(item.command)
        const exitCode = finiteInt(item.exitCode ?? item.exit_code)
        const durationMs = parseDurationMs(item, params)
        const kind = isTestCommand(command) ? 'test' : 'command'
        const status = normalizeStatus(item.status || (isCompleted ? 'completed' : 'inProgress'), { kind, exitCode })
        const rawOut = typeof item.aggregatedOutput === 'string'
          ? item.aggregatedOutput
          : (typeof item.aggregated_output === 'string'
              ? item.aggregated_output
              : (typeof item.output === 'string' ? item.output : null))
        return this.upsert({
          id: 'codex-cmd:' + itemId,
          kind,
          title: command || 'Command',
          command,
          status,
          exitCode,
          durationMs,
          text: rawOut,
          testBasis: kind === 'test' && exitCode !== null ? 'command+exitCode' : '',
        })
      }

      // 2. FileChange
      if (rawType === 'fileChange' || rawType === 'file_change' || rawType === 'FileChange') {
        const status = normalizeStatus(item.status || (isCompleted ? 'completed' : 'inProgress'), { kind: 'diff' })
        const extracted = extractCodexFileChange(item)
        const statsSource = extracted.combinedDiff.length > MAX_PRE_SANITIZE_CHARS
          ? extracted.combinedDiff.slice(0, MAX_PRE_SANITIZE_CHARS)
          : extracted.combinedDiff
        return this.upsert({
          id: 'codex-diff:' + itemId,
          kind: 'diff',
          title: extracted.mainPath || 'File change',
          path: extracted.mainPath,
          status,
          durationMs: parseDurationMs(item, params),
          diff: extracted.combinedDiff || null,
          diffStats: extracted.combinedDiff
            ? computeDiffStats(statsSource, false)
            : (extracted.summaryLines.length ? { added: 0, removed: 0, partial: true } : null),
          text: extracted.fallbackText,
        })
      }

      // 3. MCP / dynamic tool calls (file reads or tool errors)
      if (
        rawType === 'mcpToolCall'
        || rawType === 'McpToolCall'
        || rawType === 'mcp_tool_call'
        || rawType === 'dynamicToolCall'
        || rawType === 'DynamicToolCall'
        || rawType === 'dynamic_tool_call'
        || rawType === 'toolCall'
        || rawType === 'ToolCall'
        || rawType === 'tool_call'
      ) {
        const toolName = cleanSingleLine(String(item.tool || item.name || ''), 120)
        if (!toolName) return false
        const args = isPlainObject(item.arguments) ? item.arguments : (isPlainObject(item.input) ? item.input : {})
        const filePath = cleanSingleLine(String(args.path || args.Path || args.file_path || args.filePath || ''), MAX_PATH_CHARS)
        const isRead = READ_TOOL_RE.test(toolName)
        const status = normalizeStatus(item.status || (isCompleted ? 'completed' : 'inProgress'), { kind: isRead ? 'read' : 'tool', failed: Boolean(item.error) })
        let outText = null
        if (typeof item.result === 'string') outText = item.result
        else if (isPlainObject(item.result) && Array.isArray(item.result.content)) {
          outText = item.result.content.map(c => (c && typeof c.text === 'string' ? c.text : '')).filter(Boolean).join('\n')
        } else if (typeof item.error === 'string') {
          outText = item.error
        } else if (isPlainObject(item.error) && typeof item.error.message === 'string') {
          outText = item.error.message
        }
        if (!isRead && !outText && status !== 'failed') return false
        return this.upsert({
          id: 'codex-tool:' + itemId,
          kind: isRead ? 'read' : 'tool',
          title: filePath || toolName,
          path: filePath,
          status,
          text: outText,
        })
      }
      return false
    } catch {
      return false
    }
  }

  /** Ingest one live Antigravity ACP session/update notification. Returns true if /state summary changed. */
  ingestAcpNotification(method, params) {
    if (method !== 'session/update' || !isPlainObject(params)) return false
    try {
      const update = isPlainObject(params.update) ? params.update : params
      const updateKind = String(update.sessionUpdate || update.type || '')
      if (
        updateKind !== 'tool_call'
        && updateKind !== 'tool_call_update'
        && updateKind !== 'toolCall'
        && updateKind !== 'toolCallUpdate'
      ) {
        return false
      }
      const rawId = update.toolCallId || update.tool_call_id || update.id || ''
      const id = 'acp-tool:' + (cleanSingleLine(String(rawId), 120) || ('seq-' + (this._seq + 1)))
      const acpKind = typeof update.kind === 'string' ? update.kind.toLowerCase() : ''
      const rawInput = isPlainObject(update.rawInput) ? update.rawInput : (isPlainObject(update.raw_input) ? update.raw_input : null)
      const rawOutput = update.rawOutput !== undefined ? update.rawOutput : update.raw_output
      const rawTitle = typeof update.title === 'string' ? update.title : ''
      const locations = Array.isArray(update.locations) ? update.locations : []
      const firstLocPath = locations[0] && typeof locations[0].path === 'string' ? locations[0].path : ''

      // Extract command/path hints
      const command = formatCommand(
        rawInput?.CommandLine ?? rawInput?.commandLine ?? rawInput?.command ?? rawInput?.cmd ?? '',
      )
      const filePath = cleanSingleLine(
        String(
          rawInput?.Path ?? rawInput?.path ?? rawInput?.TargetFile ?? rawInput?.file_path ?? rawInput?.filePath ?? firstLocPath ?? '',
        ),
        MAX_PATH_CHARS,
      )

      // Inspect ACP content blocks (text, diff, terminal)
      let diffText = ''
      let diffPartial = false
      let diffTruncated = false
      let diffOmitted = 0
      let diffPath = filePath
      const contentTexts = []
      let exitCode = null
      if (Array.isArray(update.content)) {
        for (let i = 0; i < update.content.length && i < 20; i += 1) {
          const block = update.content[i]
          if (!isPlainObject(block)) continue
          if (block.type === 'diff') {
            const p = cleanSingleLine(String(block.path || diffPath || ''), MAX_PATH_CHARS)
            if (p) diffPath = p
            if (typeof block.unifiedDiff === 'string' || typeof block.diff === 'string') {
              diffText += (diffText ? '\n' : '') + (block.unifiedDiff || block.diff)
            } else if (typeof block.oldText === 'string' || typeof block.newText === 'string') {
              const built = buildLineDiff(p || 'file', block.oldText ?? '', block.newText ?? '', { partial: false })
              if (built.diff) diffText += (diffText ? '\n' : '') + built.diff
              if (built.truncated) { diffTruncated = true; diffOmitted += built.omitted }
            }
          } else if (block.type === 'terminal') {
            if (typeof block.output === 'string' && block.output) contentTexts.push(block.output)
            if (finiteInt(block.exitCode ?? block.exit_code) !== null) exitCode = finiteInt(block.exitCode ?? block.exit_code)
          } else if (block.type === 'content' && isPlainObject(block.content) && typeof block.content.text === 'string') {
            contentTexts.push(block.content.text)
          } else if (block.type === 'text' && typeof block.text === 'string') {
            contentTexts.push(block.text)
          }
        }
      }

      // If edit_file rawInput provides Target + Replacement and no native diff block arrived
      if (!diffText && rawInput && typeof rawInput.Target === 'string' && typeof rawInput.Replacement === 'string') {
        const built = buildLineDiff(diffPath || 'file', rawInput.Target, rawInput.Replacement, { partial: true })
        diffText = built.diff
        diffPartial = true
        if (built.truncated) { diffTruncated = true; diffOmitted += built.omitted }
      }

      // Inspect rawOutput for stdout/stderr/output/exitCode
      let outFromRaw = ''
      if (typeof rawOutput === 'string') {
        outFromRaw = rawOutput
      } else if (isPlainObject(rawOutput)) {
        if (finiteInt(rawOutput.exitCode ?? rawOutput.exit_code) !== null) {
          exitCode = finiteInt(rawOutput.exitCode ?? rawOutput.exit_code)
        }
        const parts = []
        if (typeof rawOutput.stdout === 'string' && rawOutput.stdout) parts.push(rawOutput.stdout)
        if (typeof rawOutput.stderr === 'string' && rawOutput.stderr) parts.push(rawOutput.stderr)
        if (!parts.length && typeof rawOutput.output === 'string' && rawOutput.output) parts.push(rawOutput.output)
        if (!parts.length && typeof rawOutput.content === 'string' && rawOutput.content) parts.push(rawOutput.content)
        outFromRaw = parts.join('\n')
      }

      const existing = this._byId.get(id)
      const effectiveCommand = command || existing?.command || ''
      const effectivePath = diffPath || filePath || existing?.path || ''

      // Determine normalized artifact kind
      let kind = existing?.kind || 'tool'
      if (diffText || acpKind === 'edit' || acpKind === 'delete' || acpKind === 'move' || DIFF_TOOL_RE.test(rawTitle)) {
        kind = 'diff'
      } else if (acpKind === 'execute' || effectiveCommand || COMMAND_TOOL_RE.test(rawTitle)) {
        kind = isTestCommand(effectiveCommand || rawTitle) ? 'test' : 'command'
      } else if (acpKind === 'read' || READ_TOOL_RE.test(rawTitle)) {
        kind = 'read'
      }

      let combinedText = contentTexts.join('\n')
      if (!combinedText && outFromRaw) combinedText = outFromRaw
      if ((kind === 'command' || kind === 'test') && exitCode === null && combinedText) {
        const parsed = parseAgyCommandLogOutput(combinedText)
        if (parsed.exitCode !== null) exitCode = parsed.exitCode
      }

      const status = normalizeStatus(update.status || (updateKind === 'tool_call' || updateKind === 'toolCall' ? 'in_progress' : 'completed'), {
        kind,
        exitCode,
      })

      const isUpdateDelta = (updateKind === 'tool_call_update' || updateKind === 'toolCallUpdate')
        && status === 'running'
        && existing
        && combinedText
        && !diffText

      if (isUpdateDelta) {
        return this.appendDelta(id, combinedText, { kind })
      }

      return this.upsert({
        id,
        kind,
        title: effectiveCommand || effectivePath || rawTitle || existing?.title || kind,
        command: effectiveCommand,
        path: effectivePath,
        status,
        exitCode,
        text: combinedText || null,
        diff: diffText || null,
        diffStats: diffText ? computeDiffStats(diffText, diffPartial) : (kind === 'diff' && !existing?.diff ? { added: 0, removed: 0, partial: true } : null),
        testBasis: kind === 'test' && exitCode !== null ? 'command+exitCode' : '',
        truncated: diffTruncated,
        omittedChars: diffOmitted,
      })
    } catch {
      return false
    }
  }

  /** Ingest one Codex rollout log tool call / output pair (for log-only runs or log enrichment). */
  ingestCodexLogCall({ callId, name, args, at }) {
    const id = 'log-codex:' + (cleanSingleLine(String(callId || ''), 100) || ('seq-' + (this._seq + 1)))
    const toolName = cleanSingleLine(String(name || ''), 120)
    if (toolName === 'exec_command' || toolName === 'shell') {
      const command = formatCommand(isPlainObject(args) ? (args.cmd ?? args.command) : args)
      const kind = isTestCommand(command) ? 'test' : 'command'
      return this.upsert({ id, kind, title: command || toolName, command, status: 'running', startedAt: at, updatedAt: at })
    }
    if (toolName === 'apply_patch') {
      const rawPatch = typeof args === 'string' ? args : (isPlainObject(args) ? (args.patch ?? args.input ?? '') : '')
      const parsed = parseApplyPatchInput(String(rawPatch || ''))
      return this.upsert({
        id,
        kind: 'diff',
        title: parsed.path || 'apply_patch',
        path: parsed.path,
        status: 'running',
        startedAt: at,
        updatedAt: at,
        diff: parsed.diff || null,
        diffStats: parsed.diff ? computeDiffStats(parsed.diff, false) : { added: 0, removed: 0, partial: true },
      })
    }
    if (READ_TOOL_RE.test(toolName)) {
      const p = cleanSingleLine(String(isPlainObject(args) ? (args.path || args.Path || args.file_path || '') : ''), MAX_PATH_CHARS)
      return this.upsert({ id, kind: 'read', title: p || toolName, path: p, status: 'running', startedAt: at, updatedAt: at })
    }
    return false
  }

  ingestCodexLogOutput({ callId, artifactId = '', output, failed = false, at, durationMs = null }) {
    const id = artifactId || ('log-codex:' + cleanSingleLine(String(callId || ''), 100))
    const existing = this._byId.get(id)
    if (!existing) return false
    if (existing.kind === 'command' || existing.kind === 'test') {
      const parsed = parseCodexExecLogOutput(output)
      const hasExistingExit = existing.exitCode !== null
      const exitCode = existing._richExitCode && hasExistingExit ? existing.exitCode : parsed.exitCode
      const effectiveExit = exitCode !== null ? exitCode : existing.exitCode
      const isFail = existing._richExitCode
        ? (existing.status === 'failed')
        : (failed || parsed.failedHeader || (effectiveExit !== null && effectiveExit !== 0))
      const status = existing._richExitCode
        ? existing.status
        : normalizeStatus(isFail ? 'failed' : 'completed', { kind: existing.kind, exitCode: effectiveExit, failed: isFail })
      const nextText = (existing._richOutput && existing.text) ? null : parsed.body
      return this.upsert({
        id,
        kind: existing.kind,
        status,
        exitCode: effectiveExit,
        durationMs: existing.durationMs ?? parsed.durationMs ?? durationMs,
        updatedAt: at,
        text: nextText,
        testBasis: existing.kind === 'test' && effectiveExit !== null ? 'command+exitCode' : (existing.testBasis || ''),
      })
    }
    if (existing.kind === 'diff') {
      const keepStatus = existing._richDiff && existing.status !== 'running'
      return this.upsert({
        id,
        kind: 'diff',
        status: keepStatus ? existing.status : (failed ? 'failed' : 'done'),
        durationMs: existing.durationMs ?? durationMs,
        updatedAt: at,
        text: existing.diff ? null : String(output ?? ''),
      })
    }
    return this.upsert({
      id,
      kind: existing.kind,
      status: existing._richOutput && existing.status !== 'running' ? existing.status : (failed ? 'failed' : 'done'),
      durationMs: existing.durationMs ?? durationMs,
      updatedAt: at,
      text: (existing._richOutput && existing.text) ? null : String(output ?? ''),
    })
  }

  /** Ingest Codex rollout event_msg item_started / item_completed rich item (CommandExecution, FileChange, McpToolCall). */
  ingestCodexLogItem(payload, at = null, { started = false, aliasId = '' } = {}) {
    if (!isPlainObject(payload)) return false
    const item = payload.item
    if (!isPlainObject(item)) return false
    try {
      const rawType = String(item.type || item.itemType || '')
      const rawItemId = typeof item.id === 'string' && item.id ? item.id : ''
      const id = aliasId || ('log-codex:' + (cleanSingleLine(rawItemId, 100) || ('item-' + (this._seq + 1))))
      const startedAt = finiteNonNeg(payload.started_at_ms ?? payload.startedAtMs ?? item.started_at_ms ?? item.startedAtMs) ?? at
      const updatedAt = finiteNonNeg(payload.completed_at_ms ?? payload.completedAtMs ?? item.completed_at_ms ?? item.completedAtMs) ?? at
      const durationMs = parseDurationMs(item, payload)
      const existing = this._byId.get(id)

      // 1. CommandExecution
      if (rawType === 'CommandExecution' || rawType === 'commandExecution' || rawType === 'command_execution') {
        const command = formatCommand(item.command)
        const effectiveCommand = command || existing?.command || ''
        const exitCode = finiteInt(item.exitCode ?? item.exit_code)
        const hasExitCode = exitCode !== null
        const rawOut = typeof item.aggregatedOutput === 'string'
          ? item.aggregatedOutput
          : (typeof item.aggregated_output === 'string'
              ? item.aggregated_output
              : (typeof item.output === 'string' ? item.output : null))
        const kind = isTestCommand(effectiveCommand) ? 'test' : 'command'

        let status
        if (started) {
          status = existing && existing.status !== 'running' ? existing.status : 'running'
        } else {
          const rawStatus = typeof item.status === 'string' ? item.status : ''
          const explicitFail = /^(?:failed|error|declined|cancelled)$/i.test(rawStatus)
          if (!hasExitCode && !explicitFail && existing && existing.status !== 'running') {
            status = existing.status
          } else {
            status = normalizeStatus(rawStatus || 'completed', {
              kind,
              exitCode: hasExitCode ? exitCode : (existing?.exitCode ?? null),
            })
          }
        }

        const effectiveExit = hasExitCode ? exitCode : (existing?.exitCode ?? null)
        const changed = this.upsert({
          id,
          kind,
          title: effectiveCommand || existing?.title || 'Command',
          command: effectiveCommand,
          status,
          exitCode: effectiveExit,
          startedAt: existing?.startedAt ?? startedAt,
          updatedAt,
          durationMs: durationMs ?? existing?.durationMs ?? null,
          text: rawOut !== null ? rawOut : null,
          testBasis: kind === 'test' && effectiveExit !== null ? 'command+exitCode' : (existing?.testBasis || ''),
        })
        const stored = this._byId.get(id)
        if (stored && !started) {
          if (hasExitCode) stored._richExitCode = true
          if (rawOut !== null && rawOut.length > 0) stored._richOutput = true
        }
        return changed
      }

      // 2. FileChange
      if (rawType === 'FileChange' || rawType === 'fileChange' || rawType === 'file_change') {
        const extracted = extractCodexFileChange(item)
        const status = started
          ? (existing && existing.status !== 'running' ? existing.status : 'running')
          : normalizeStatus(item.status || 'completed', { kind: 'diff' })
        const statsSource = extracted.combinedDiff.length > MAX_PRE_SANITIZE_CHARS
          ? extracted.combinedDiff.slice(0, MAX_PRE_SANITIZE_CHARS)
          : extracted.combinedDiff
        const changed = this.upsert({
          id,
          kind: 'diff',
          title: extracted.mainPath || existing?.title || 'File change',
          path: extracted.mainPath || existing?.path || '',
          status,
          startedAt: existing?.startedAt ?? startedAt,
          updatedAt,
          durationMs: durationMs ?? existing?.durationMs ?? null,
          diff: extracted.combinedDiff || null,
          diffStats: extracted.combinedDiff
            ? computeDiffStats(statsSource, false)
            : (extracted.summaryLines.length ? { added: 0, removed: 0, partial: true } : null),
          text: extracted.fallbackText,
        })
        const stored = this._byId.get(id)
        if (stored && !started && extracted.combinedDiff) stored._richDiff = true
        return changed
      }

      // 3. McpToolCall / DynamicToolCall / ToolCall (reads or tool outputs/errors)
      if (
        rawType === 'McpToolCall'
        || rawType === 'mcpToolCall'
        || rawType === 'mcp_tool_call'
        || rawType === 'DynamicToolCall'
        || rawType === 'dynamicToolCall'
        || rawType === 'dynamic_tool_call'
        || rawType === 'ToolCall'
        || rawType === 'toolCall'
        || rawType === 'tool_call'
      ) {
        const toolName = cleanSingleLine(String(item.tool || item.name || ''), 120)
        if (!toolName) return false
        const args = isPlainObject(item.arguments) ? item.arguments : (isPlainObject(item.input) ? item.input : {})
        const filePath = cleanSingleLine(String(args.path || args.Path || args.file_path || args.filePath || ''), MAX_PATH_CHARS)
        const isRead = READ_TOOL_RE.test(toolName)
        const status = started
          ? (existing && existing.status !== 'running' ? existing.status : 'running')
          : normalizeStatus(item.status || 'completed', { kind: isRead ? 'read' : 'tool', failed: Boolean(item.error) })
        let outText = null
        if (typeof item.result === 'string') outText = item.result
        else if (isPlainObject(item.result) && Array.isArray(item.result.content)) {
          outText = item.result.content.map(c => (c && typeof c.text === 'string' ? c.text : '')).filter(Boolean).join('\n')
        } else if (typeof item.output === 'string') {
          outText = item.output
        } else if (typeof item.error === 'string') {
          outText = item.error
        } else if (isPlainObject(item.error) && typeof item.error.message === 'string') {
          outText = item.error.message
        }
        if (!isRead && !outText && status !== 'failed') return false
        const changed = this.upsert({
          id,
          kind: isRead ? 'read' : 'tool',
          title: filePath || toolName,
          path: filePath,
          status,
          startedAt: existing?.startedAt ?? startedAt,
          updatedAt,
          durationMs: durationMs ?? existing?.durationMs ?? null,
          text: outText,
        })
        const stored = this._byId.get(id)
        if (stored && !started && typeof outText === 'string' && outText.length > 0) stored._richOutput = true
        return changed
      }
      return false
    } catch {
      return false
    }
  }

  /** Ingest Antigravity transcript tool_calls + following GENERIC tool result. */
  ingestAgyLogToolCalls(toolCalls, at) {
    const ids = []
    if (!Array.isArray(toolCalls)) return ids
    for (let i = 0; i < toolCalls.length; i += 1) {
      const tc = toolCalls[i]
      if (!isPlainObject(tc) || typeof tc.name !== 'string') continue
      const name = tc.name
      const args = isPlainObject(tc.args) ? tc.args : {}
      const id = 'log-agy:' + (this._seq + 1)
      if (COMMAND_TOOL_RE.test(name)) {
        let cmd = formatCommand(args.CommandLine ?? args.command ?? '')
        if (!cmd && Array.isArray(args.commands)) {
          cmd = cleanSingleLine(args.commands.map(c => (c && typeof c.command === 'string' ? c.command : '')).filter(Boolean).join(' ; '), MAX_COMMAND_CHARS)
        }
        const kind = isTestCommand(cmd) ? 'test' : 'command'
        this.upsert({ id, kind, title: cmd || name, command: cmd, status: 'running', startedAt: at, updatedAt: at })
        ids.push(id)
      } else if (DIFF_TOOL_RE.test(name)) {
        const p = cleanSingleLine(String(args.Path || args.TargetFile || args.path || ''), MAX_PATH_CHARS).replace(/^"|"$/g, '')
        let diff = ''
        let truncated = false
        let omitted = 0
        if (typeof args.Target === 'string' && typeof args.Replacement === 'string') {
          const built = buildLineDiff(p || 'file', args.Target, args.Replacement, { partial: true })
          diff = built.diff; truncated = built.truncated; omitted = built.omitted
        } else if (Array.isArray(args.Edits)) {
          const parts = []
          for (let e = 0; e < args.Edits.length && e < 10; e += 1) {
            const edit = args.Edits[e]
            if (isPlainObject(edit) && typeof edit.Target === 'string' && typeof edit.Replacement === 'string') {
              const built = buildLineDiff(p || 'file', edit.Target, edit.Replacement, { partial: true })
              if (built.diff) parts.push(built.diff)
              if (built.truncated) { truncated = true; omitted += built.omitted }
            }
          }
          diff = parts.join('\n')
        }
        this.upsert({
          id,
          kind: 'diff',
          title: p || name,
          path: p,
          status: 'running',
          startedAt: at,
          updatedAt: at,
          diff: diff || null,
          diffStats: diff ? computeDiffStats(diff, true) : { added: 0, removed: 0, partial: true },
          truncated,
          omittedChars: omitted,
        })
        ids.push(id)
      } else if (READ_TOOL_RE.test(name)) {
        const p = cleanSingleLine(String(args.Path || args.path || ''), MAX_PATH_CHARS).replace(/^"|"$/g, '')
        this.upsert({ id, kind: 'read', title: p || name, path: p, status: 'running', startedAt: at, updatedAt: at })
        ids.push(id)
      }
    }
    return ids
  }

  ingestAgyLogResult(pendingIds, content, { failed = false, at = null } = {}) {
    if (!Array.isArray(pendingIds) || pendingIds.length === 0) return false
    const id = pendingIds.shift()
    const existing = this._byId.get(id)
    if (!existing) return false
    if (existing.kind === 'command' || existing.kind === 'test') {
      const parsed = parseAgyCommandLogOutput(typeof content === 'string' ? content : '')
      const exitCode = parsed.exitCode
      const isFail = failed || (exitCode !== null && exitCode !== 0)
      const status = normalizeStatus(isFail ? 'failed' : 'completed', { kind: existing.kind, exitCode, failed: isFail })
      return this.upsert({
        id,
        kind: existing.kind,
        status,
        exitCode,
        updatedAt: at,
        text: parsed.body,
        testBasis: existing.kind === 'test' && exitCode !== null ? 'command+exitCode' : '',
      })
    }
    return this.upsert({
      id,
      kind: existing.kind,
      status: failed ? 'failed' : 'done',
      updatedAt: at,
      text: existing.kind === 'diff' && existing.diff ? null : (typeof content === 'string' ? content : ''),
    })
  }

  /** Lightweight summary safe for /state (never includes command output or diff bodies). */
  summary() {
    if (this._cachedSummary) return { ...this._cachedSummary }
    let running = 0
    let failed = 0
    let commandCount = 0
    let diffCount = 0
    let readCount = 0
    let truncated = this._dropped > 0
    for (let i = 0; i < this._items.length; i += 1) {
      const item = this._items[i]
      if (item.status === 'running') running += 1
      if (item.status === 'failed') failed += 1
      if (item.kind === 'command' || item.kind === 'test') commandCount += 1
      else if (item.kind === 'diff') diffCount += 1
      else if (item.kind === 'read') readCount += 1
      if (item.truncated) truncated = true
    }
    this._cachedSummary = {
      available: this.available,
      total: this._items.length,
      dropped: this._dropped,
      running,
      failed,
      commandCount,
      diffCount,
      readCount,
      truncated,
      revision: this.revision,
    }
    return { ...this._cachedSummary }
  }

  /** Full bounded, read-only detail payload for GET /antigravity-monitor/details. */
  details() {
    const items = new Array(this._items.length)
    for (let i = 0; i < this._items.length; i += 1) {
      const item = this._items[i]
      this._materializeText(item)
      items[i] = {
        id: item.id,
        seq: item.seq,
        kind: item.kind,
        title: item.title,
        command: item.command,
        path: item.path,
        status: item.status,
        exitCode: item.exitCode,
        startedAt: item.startedAt,
        updatedAt: item.updatedAt,
        durationMs: item.durationMs,
        text: item.text,
        diff: item.diff,
        diffStats: item.diffStats ? { ...item.diffStats } : null,
        testBasis: item.testBasis,
        truncated: item.truncated,
        omittedChars: item.omittedChars,
      }
    }
    return {
      available: this.available,
      revision: this.revision,
      summary: this.summary(),
      items,
    }
  }
}
