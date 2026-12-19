/** Pure parsers and framing helpers for Antigravity and Codex local run logs. */

import { ArtifactStore } from './artifacts.js'

/** Collapse all whitespace to one space and trim. */
export function collapse(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
}

/** Collapse whitespace and clip to max characters with an ellipsis. */
export function truncateText(value, max = 240) {
  const text = collapse(value)
  if (text.length <= max) return text
  return text.slice(0, Math.max(0, max - 1)) + '…'
}

export const MAX_SUMMARY_CHARS = 4000
export const MAX_PROMPT_CHARS = 20000

/** Display only. Attribution uses the entire normalized first prompt, even for oversized logs. */
export function taskTextFields(text) {
  if (typeof text !== 'string' || !text.trim()) return {}
  if (text.length <= MAX_PROMPT_CHARS) return { taskText: text }
  return { taskText: text.slice(0, MAX_PROMPT_CHARS), taskTextTruncated: true }
}

/** Trim a final answer and clip it to a snapshot-safe size, keeping line breaks. */
export function clipSummary(value, max = MAX_SUMMARY_CHARS) {
  if (typeof value !== 'string') return ''
  const text = value.replace(/\r\n/g, '\n').trim()
  if (text.length <= max) return text
  return text.slice(0, Math.max(0, max - 1)) + '…'
}

function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function nonNegative(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

/** Build the context-usage shape from raw token counts; null when neither value is usable. */
export function makeContext(used, window) {
  const u = nonNegative(used)
  const w = nonNegative(window)
  if (u === null && w === null) return null
  return {
    used: u,
    window: w,
    percent: u !== null && w !== null && w > 0 ? Math.round((u / w) * 100) : null,
  }
}

function epoch(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

/** Compact human-readable argument summary for tool calls. */
export function summarizeArgs(args, max = 140) {
  if (args === null || args === undefined) return ''
  if (typeof args === 'string') return truncateText(args, max)
  if (typeof args !== 'object') return truncateText(String(args), max)
  const parts = []
  let totalLen = 0
  for (const [key, raw] of Object.entries(args)) {
    let value
    try {
      value = typeof raw === 'string' ? raw : JSON.stringify(raw)
    } catch {
      value = String(raw)
    }
    value = collapse(value)
    if (/^(path|file_path|filepath|target_file)$/i.test(key)) value = value.replace(/^"|"$/g, '')
    const part = key + '=' + value
    parts.push(part)
    totalLen += (parts.length > 1 ? 1 : 0) + part.length
    if (totalLen >= max) break
  }
  return truncateText(parts.join(' '), max)
}

/**
 * Split an appended byte stream into complete lines while keeping an
 * incomplete trailing line for the next read. Buffers never split a UTF-8
 * sequence because decoding happens only on complete lines.
 */
export class LineFramer {
  constructor() {
    this.partial = Buffer.alloc(0)
  }

  reset() {
    this.partial = Buffer.alloc(0)
  }

  push(chunk) {
    if (!chunk || chunk.length === 0) return []
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    const all = this.partial.length === 0 ? buf : Buffer.concat([this.partial, buf])
    const lastNewline = all.lastIndexOf(0x0a)
    if (lastNewline === -1) {
      this.partial = all === buf ? Buffer.from(buf) : all
      return []
    }
    const complete = all.toString('utf8', 0, lastNewline)
    this.partial = lastNewline + 1 < all.length ? Buffer.from(all.subarray(lastNewline + 1)) : Buffer.alloc(0)
    const lines = []
    let start = 0
    const len = complete.length
    while (start <= len) {
      let end = complete.indexOf('\n', start)
      if (end === -1) end = len
      let lineEnd = end
      if (lineEnd > start && complete.charCodeAt(lineEnd - 1) === 13) lineEnd -= 1
      if (lineEnd > start) lines.push(complete.slice(start, lineEnd))
      start = end + 1
    }
    return lines
  }
}

/** Markers of the advisory subagent policy the launcher prepends to Antigravity prompts. */
export const ANTIGRAVITY_SUBAGENT_POLICY_START = '[Subagent policy set by the user for this task — follow these rules strictly]'
export const ANTIGRAVITY_SUBAGENT_POLICY_END = '[End of subagent policy]'

/** Drop the launcher's leading policy block so monitoring still sees the user's task text. */
function stripAntigravitySubagentPolicy(text) {
  const trimmed = text.replace(/^\s+/, '')
  if (!trimmed.startsWith(ANTIGRAVITY_SUBAGENT_POLICY_START)) return text
  const end = trimmed.indexOf(ANTIGRAVITY_SUBAGENT_POLICY_END)
  if (end < 0) return text
  return trimmed.slice(end + ANTIGRAVITY_SUBAGENT_POLICY_END.length).replace(/^\s+/, '')
}

/** Text inside Antigravity's <USER_REQUEST> wrapper, or the whole content. */
function antigravityTaskText(content) {
  if (typeof content !== 'string') return ''
  const match = content.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/)
  return stripAntigravitySubagentPolicy(match ? match[1] : content).trim()
}

export function extractAntigravityPrompt(content) {
  return collapse(antigravityTaskText(content))
}

const MODEL_EFFORT_SUFFIX = /^(.*)-(minimal|low|medium|high|xhigh)$/i

/** Split an Antigravity model id such as gemini-4-neon-high into family and effort. */
export function parseAntigravityModel(value) {
  if (typeof value !== 'string' || !value) return { modelId: '', modelFamily: '', effort: '' }
  const match = value.match(MODEL_EFFORT_SUFFIX)
  return {
    modelId: value,
    modelFamily: match ? match[1] : value,
    effort: match ? match[2].toLowerCase() : '',
  }
}

/** Join Codex message content parts and strip the environment context wrapper. */
export function extractCodexUserText(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const part of content) {
    if (part && typeof part.text === 'string') parts.push(part.text)
  }
  return parts
    .join('\n')
    .replace(/<environment_context>[\s\S]*?<\/environment_context>/g, '')
    .trim()
}

function extractCodexAssistantText(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const part of content) {
    if (part && typeof part.text === 'string') parts.push(part.text)
  }
  return parts.join('\n').trim()
}

function codexToolFailed(output) {
  const text = typeof output === 'string' ? output : collapse(safeJson(output))
  return /^\S+ failed:/i.test(text) || /Rejected\(/.test(text) || /\berror:/i.test(text.slice(0, 200))
}

function safeJson(value) {
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

const AG_KIND = {
  USER_INPUT: 'user',
  PLANNER_RESPONSE: 'assistant',
  GENERIC: 'tool_result',
  SYSTEM_MESSAGE: 'system',
}

/** Antigravity transcript.jsonl parser: one JSON step per line. */
export class AntigravityParser {
  constructor() {
    this.harness = 'antigravity'
    this.reset()
  }

  reset() {
    this.steps = []
    this.prompt = ''
    this._task = {}
    this.normalizedPrompt = ''
    this._title = ''
    this.model = ''
    this.modelFamily = ''
    this.effort = ''
    this.usage = { input: 0, cacheRead: 0, output: 0 }
    this.context = null
    this.startedAt = null
    this.updatedAt = null
    this.failed = false
    this.error = ''
    this.lastAnswer = ''
    this._clippedSummary = ''
    this.artifacts = new ArtifactStore({ harness: 'antigravity', available: true })
    this._pendingArtifactIds = []
    this.version = (this.version ?? 0) + 1
    this._viewCache = null
  }

  ingest(obj) {
    if (!obj || typeof obj !== 'object') return
    const at = epoch(obj.created_at)
    if (at !== null) {
      if (this.startedAt === null) this.startedAt = at
      this.updatedAt = at
    }
    const previous = this.steps[this.steps.length - 1]
    if (previous && previous.tools.some(tool => tool.status === 'running')) {
      const denied = obj.status === 'ERROR' || !!obj.error
      for (const tool of previous.tools) {
        if (tool.status === 'running') tool.status = denied ? 'failed' : 'done'
      }
    }
    if (obj.type === 'USER_INPUT' && !this.prompt) {
      const text = antigravityTaskText(obj.content)
      const prompt = collapse(text)
      if (prompt) {
        this._task = taskTextFields(text)
        this.prompt = prompt
        this.normalizedPrompt = prompt
        this._title = truncateText(prompt, 110)
      }
    }
    const kind = AG_KIND[obj.type] ?? (obj.source === 'MODEL' ? 'assistant' : 'event')
    const failed = obj.status === 'ERROR' || !!obj.error
    const tools = Array.isArray(obj.tool_calls) ? obj.tool_calls.map(call => ({
      name: typeof call?.name === 'string' ? call.name : 'tool',
      args: summarizeArgs(call?.args),
      status: 'running',
    })) : []
    if (Array.isArray(obj.tool_calls) && obj.tool_calls.length > 0) {
      const added = this.artifacts.ingestAgyLogToolCalls(obj.tool_calls, at)
      if (added.length > 0) this._pendingArtifactIds.push(...added)
    } else if (obj.type === 'GENERIC' && this._pendingArtifactIds.length > 0) {
      this.artifacts.ingestAgyLogResult(this._pendingArtifactIds, obj.content, { failed, at })
    }
    const tokens = {
      input: num(obj.input_tokens),
      cacheRead: num(obj.cache_read_tokens),
      output: num(obj.output_tokens),
    }
    const durationMs = previous && at !== null && previous.at !== null
      ? Math.max(0, at - previous.at)
      : null
    const step = {
      index: this.steps.length,
      rawType: typeof obj.type === 'string' ? obj.type : '',
      kind,
      status: failed ? 'failed' : 'done',
      at,
      durationMs,
      text: kind === 'user' ? truncateText(antigravityTaskText(obj.content)) : truncateText(obj.content),
      think: truncateText(obj.thinking),
      tools,
      tokens,
      error: failed ? truncateText(obj.error || obj.content, 400) : '',
    }
    if (kind === 'assistant' && tools.length === 0 && !failed) {
      const answer = clipSummary(obj.content)
      if (answer) {
        this.lastAnswer = answer
        this._clippedSummary = answer
      }
      if (this._pendingArtifactIds.length > 0) {
        this._pendingArtifactIds = []
        this.artifacts.settleRunning('done')
      }
    }
    if (typeof obj.model === 'string' && obj.model) {
      this.model = obj.model
      const parsed = parseAntigravityModel(obj.model)
      this.modelFamily = parsed.modelFamily
      this.effort = parsed.effort
    }
    this.usage.input += tokens.input
    this.usage.cacheRead += tokens.cacheRead
    this.usage.output += tokens.output
    if (obj.type === 'PLANNER_RESPONSE'
      && [obj.input_tokens, obj.cache_read_tokens, obj.output_tokens].some(value => nonNegative(value) !== null)) {
      this.context = makeContext(tokens.input + tokens.cacheRead + tokens.output, null)
    }
    if (failed) {
      this.failed = true
      if (step.error) this.error = step.error
      if (this._pendingArtifactIds.length > 0) {
        this._pendingArtifactIds = []
        this.artifacts.settleRunning('failed')
      }
    }
    this.steps.push(step)
    if (this.steps.length > 500) this.steps.splice(0, this.steps.length - 500)
    this.version += 1
    this._viewCache = null
  }

  _computeStatus(now, staleAfterMs) {
    const last = this.steps[this.steps.length - 1]
    const lastAt = this.updatedAt ?? this.startedAt
    if (this.failed) return 'failed'
    if (last && last.kind === 'assistant' && last.tools.length === 0 && last.status === 'done') return 'done'
    if (lastAt === null || now - lastAt > staleAfterMs) return 'done'
    return 'running'
  }

  view({ now = Date.now(), staleAfterMs = 300000 } = {}) {
    const status = this._computeStatus(now, staleAfterMs)
    const cached = this._viewCache
    if (cached && cached.version === this.version && cached.status === status) {
      // tokens/context are cloned; nested steps/tools stay shared read-only cached views.
      return {
        ...cached.view,
        tokens: { ...cached.view.tokens },
        context: cached.view.context ? { ...cached.view.context } : null,
        outputSummary: cached.view.outputSummary ? { ...cached.view.outputSummary } : undefined,
      }
    }
    const totalSteps = this.steps.length
    const sliceStart = Math.max(0, totalSteps - 60)
    const visible = new Array(totalSteps - sliceStart)
    for (let i = sliceStart; i < totalSteps; i += 1) {
      const step = this.steps[i]
      const prevAt = i > 0 ? this.steps[i - 1].at : null
      const durationMs = i > 0 && step.at !== null && prevAt !== null
        ? Math.max(0, step.at - prevAt)
        : step.durationMs
      const tools = step.tools.length === 0 ? [] : step.tools.map((tool) => (
        status !== 'running' && tool.status === 'running'
          ? { ...tool, status: status === 'failed' ? 'failed' : 'done' }
          : { ...tool }
      ))
      visible[i - sliceStart] = { ...step, durationMs, tools }
    }
    let lastForSummary = null
    for (let i = totalSteps - 1; i >= 0; i -= 1) {
      if (this.steps[i].kind !== 'system') {
        lastForSummary = this.steps[i]
        break
      }
    }
    if (!lastForSummary && totalSteps > 0) lastForSummary = this.steps[totalSteps - 1]
    const baseView = {
      harness: this.harness,
      status,
      model: this.model,
      modelFamily: this.modelFamily,
      effort: this.effort,
      startedAt: this.startedAt,
      updatedAt: this.updatedAt,
      title: this._title || (this.prompt ? truncateText(this.prompt, 110) : ''),
      ...this._task,
      summary: status === 'done' ? (this._clippedSummary || clipSummary(this.lastAnswer)) : '',
      lastStep: lastForSummary ? {
        kind: lastForSummary.kind,
        rawType: lastForSummary.rawType,
        status: lastForSummary.status,
        text: lastForSummary.text,
        tools: lastForSummary.tools.map(tool => tool.name),
        at: lastForSummary.at,
      } : null,
      steps: visible,
      tokens: {
        input: this.usage.input,
        cacheRead: this.usage.cacheRead,
        output: this.usage.output,
        total: this.usage.input + this.usage.cacheRead + this.usage.output,
      },
      context: this.context ? { ...this.context } : null,
      error: this.error,
      stepCount: totalSteps,
      outputSummary: this.artifacts.summary(),
    }
    this._viewCache = { version: this.version, status, view: baseView }
    return {
      ...baseView,
      tokens: { ...baseView.tokens },
      context: baseView.context ? { ...baseView.context } : null,
      outputSummary: { ...baseView.outputSummary },
    }
  }

  artifactDetails() {
    return this.artifacts.details()
  }
}

const CODEX_CALL_TYPES = new Set(['function_call', 'custom_tool_call'])
const CODEX_OUTPUT_TYPES = new Set(['function_call_output', 'custom_tool_call_output'])

function normMatchText(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
}

function normMatchPath(value) {
  if (typeof value !== 'string') return ''
  return value.replace(/\s+\(\+\d+\)$/, '').replace(/\\/g, '/').replace(/^\.\//, '').trim()
}

function codexCommandsMatch(callCmd, rawItemCommand) {
  const a = normMatchText(callCmd)
  if (!a) return false
  if (typeof rawItemCommand === 'string') return normMatchText(rawItemCommand) === a
  if (Array.isArray(rawItemCommand) && rawItemCommand.length > 0) {
    const joined = normMatchText(rawItemCommand.map(v => String(v ?? '')).join(' '))
    if (joined === a) return true
    const last = normMatchText(String(rawItemCommand[rawItemCommand.length - 1] ?? ''))
    if (last && last === a) return true
  }
  return false
}

function codexPathsMatch(callPath, item) {
  const a = normMatchPath(callPath)
  if (!a) return true
  const changes = item?.changes
  const candidates = []
  if (Array.isArray(changes)) {
    for (let i = 0; i < changes.length && i < 20; i += 1) {
      const p = normMatchPath(changes[i]?.path || changes[i]?.filePath || '')
      if (p) candidates.push(p)
    }
  } else if (changes && typeof changes === 'object') {
    for (const key of Object.keys(changes).slice(0, 20)) {
      const p = normMatchPath(key)
      if (p) candidates.push(p)
    }
  }
  for (let i = 0; i < candidates.length; i += 1) {
    const b = candidates[i]
    if (a === b || a.endsWith('/' + b) || b.endsWith('/' + a)) return true
  }
  return false
}

function extractPatchFirstPath(args) {
  const raw = typeof args === 'string'
    ? args
    : (args && typeof args === 'object' ? String(args.patch ?? args.input ?? '') : '')
  const m = raw.match(/^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s*(.+)$/m)
  return m ? normMatchPath(m[1]) : ''
}

function extractCodexCallMeta(name, args) {
  if (name === 'exec_command' || name === 'shell') {
    const raw = args && typeof args === 'object' ? (args.cmd ?? args.command) : args
    const cmd = Array.isArray(raw) ? normMatchText(raw.map(v => String(v ?? '')).join(' ')) : normMatchText(String(raw ?? ''))
    return { kind: 'command', command: cmd, path: '' }
  }
  if (name === 'apply_patch') {
    return { kind: 'diff', command: '', path: extractPatchFirstPath(args) }
  }
  return {
    kind: 'read',
    command: '',
    path: normMatchPath(args && typeof args === 'object' ? String(args.path || args.Path || args.file_path || '') : ''),
  }
}

/** Codex rollout JSONL parser: session_meta, response_item, event_msg records. */
export class CodexParser {
  constructor() {
    this.harness = 'codex'
    this.reset()
  }

  reset() {
    this.id = ''
    this.cwd = ''
    this.model = ''
    this.effort = ''
    this.prompt = ''
    this._task = {}
    this.normalizedPrompt = ''
    this._title = ''
    this.steps = []
    this.usage = { input: 0, cacheRead: 0, output: 0 }
    this.recordedUsage = { input: 0, cacheRead: 0, output: 0 }
    this.hasTokenCount = false
    this.context = null
    this.startedAt = null
    this.updatedAt = null
    this.terminal = null
    this.error = ''
    this.lastAssistant = ''
    this._clippedSummary = ''
    this.pendingCalls = new Map()
    this._itemArtifactAliases = new Map()
    this._recentLogCalls = []
    this.artifacts = new ArtifactStore({ harness: 'codex', available: true })
    this.version = (this.version ?? 0) + 1
    this._viewCache = null
  }

  pushStep(step) {
    this.steps.push({
      index: this.steps.length,
      rawType: '',
      kind: 'event',
      status: 'done',
      at: null,
      durationMs: null,
      text: '',
      think: '',
      tools: [],
      tokens: { input: 0, cacheRead: 0, output: 0 },
      error: '',
      ...step,
    })
    if (this.steps.length > 500) this.steps.splice(0, this.steps.length - 500)
  }

  maybeAssistant(text, at) {
    const clean = typeof text === 'string' ? text.trim() : ''
    if (!clean) return
    const truncated = truncateText(clean)
    const last = this.steps[this.steps.length - 1]
    if (last && last.kind === 'assistant' && last.text === truncated) return
    this.lastAssistant = clean
    this._clippedSummary = clipSummary(clean)
    this.pushStep({ kind: 'assistant', rawType: 'message', status: 'done', at, text: truncated })
  }

  ingest(obj) {
    if (!obj || typeof obj !== 'object') return
    this.version += 1
    this._viewCache = null
    const at = epoch(obj.timestamp)
    if (at !== null) {
      if (this.startedAt === null) this.startedAt = at
      this.updatedAt = at
    }
    if (obj.type === 'session_meta') {
      const payload = obj.payload ?? {}
      if (!this.id && typeof payload.id === 'string') this.id = payload.id
      if (!this.cwd && typeof payload.cwd === 'string') this.cwd = payload.cwd
      return
    }
    if (obj.type === 'turn_context') {
      const payload = obj.payload ?? {}
      if (typeof payload.model === 'string' && payload.model) this.model = payload.model
      const effort = typeof payload.reasoning_effort === 'string' && payload.reasoning_effort
        ? payload.reasoning_effort
        : (typeof payload.effort === 'string' ? payload.effort : '')
      if (effort) this.effort = effort
      return
    }
    if (obj.type === 'token_usage_record') {
      const payload = obj.payload ?? {}
      const usage = payload.usage ?? {}
      this.recordedUsage.input += num(usage.input_tokens)
      this.recordedUsage.cacheRead += num(usage.cached_input_tokens)
      this.recordedUsage.output += num(usage.output_tokens)
      if (typeof payload.model === 'string' && payload.model) this.model = payload.model
      return
    }
    if (obj.type === 'compacted') {
      this.context = null
      return
    }
    if (obj.type === 'response_item') {
      this.ingestResponseItem(obj.payload ?? {}, at)
      return
    }
    if (obj.type === 'event_msg') {
      const payload = obj.payload ?? {}
      if (payload.type === 'thread_settings_applied' && payload.thread_settings && typeof payload.thread_settings === 'object') {
        const settings = payload.thread_settings
        if (typeof settings.model === 'string' && settings.model) this.model = settings.model
        if (typeof settings.reasoning_effort === 'string' && settings.reasoning_effort) this.effort = settings.reasoning_effort
      }
      this.ingestEvent(payload, at)
    }
  }

  ingestResponseItem(payload, at) {
    const type = payload.type
    if (type === 'message') {
      const role = payload.role
      if (role === 'user') {
        const text = extractCodexUserText(payload.content)
        if (text) {
          if (!this.prompt) {
            const collapsed = collapse(text)
            this._task = taskTextFields(text)
            this.prompt = collapsed
            this.normalizedPrompt = collapsed
            this._title = truncateText(collapsed, 110)
          }
          this.pushStep({ kind: 'user', rawType: 'message', status: 'done', at, text: truncateText(text) })
        }
      } else if (role === 'assistant') {
        const text = extractCodexAssistantText(payload.content)
        if (text) {
          this.lastAssistant = text
          this._clippedSummary = clipSummary(text)
          this.pushStep({ kind: 'assistant', rawType: 'message', status: 'done', at, text: truncateText(text) })
        }
      }
      return
    }
    if (type === 'reasoning') {
      const parts = []
      if (Array.isArray(payload.summary)) {
        for (const item of payload.summary) if (item && typeof item.text === 'string') parts.push(item.text)
      }
      if (Array.isArray(payload.content)) {
        for (const item of payload.content) if (item && typeof item.text === 'string') parts.push(item.text)
      }
      const think = parts.join(' ')
      if (think) this.pushStep({ kind: 'thinking', rawType: 'reasoning', status: 'done', at, think: truncateText(think) })
      return
    }
    if (CODEX_CALL_TYPES.has(type)) {
      const name = typeof payload.name === 'string' ? payload.name : 'tool'
      let args = payload.arguments ?? payload.input
      if (typeof args === 'string') {
        try { args = JSON.parse(args) } catch { /* keep the raw string */ }
      }
      const tool = {
        name,
        args: summarizeArgs(args, 160),
        status: 'running',
        callId: typeof payload.call_id === 'string' ? payload.call_id : '',
      }
      this.artifacts.ingestCodexLogCall({ callId: tool.callId, name, args, at })
      const artifactId = tool.callId ? 'log-codex:' + tool.callId : ''
      const hasArtifact = Boolean(artifactId && this.artifacts.has(artifactId))
      const callEntry = {
        tool,
        at,
        stepIndex: this.steps.length,
        artifactId: hasArtifact ? artifactId : '',
        matched: false,
        ...(hasArtifact ? extractCodexCallMeta(name, args) : { kind: '', command: '', path: '' }),
      }
      if (tool.callId) this.pendingCalls.set(tool.callId, callEntry)
      if (hasArtifact) {
        this._recentLogCalls.push(callEntry)
        if (this._recentLogCalls.length > 16) this._recentLogCalls.shift()
      }
      this.pushStep({
        kind: 'tool_call', rawType: type, status: 'done', at,
        tools: [{ name: tool.name, args: tool.args, status: tool.status }],
      })
      // Keep the live tool object referenced by the step so its result updates it.
      const step = this.steps[this.steps.length - 1]
      step.tools = [tool]
      return
    }
    if (CODEX_OUTPUT_TYPES.has(type)) {
      let output = payload.output ?? payload.content ?? ''
      if (typeof output !== 'string') output = safeJson(output)
      const failed = codexToolFailed(output)
      const callId = typeof payload.call_id === 'string' ? payload.call_id : ''
      const pending = callId ? this.pendingCalls.get(callId) : undefined
      let durationMs = null
      if (pending) {
        pending.tool.status = failed ? 'failed' : 'done'
        if (pending.at !== null && at !== null) durationMs = Math.max(0, at - pending.at)
        this.pendingCalls.delete(callId)
      }
      if (callId) {
        this.artifacts.ingestCodexLogOutput({
          callId,
          artifactId: pending?.artifactId || '',
          output,
          failed,
          at,
          durationMs,
        })
      }
      this.pushStep({
        kind: 'tool_result', rawType: type, status: failed ? 'failed' : 'done', at, durationMs,
        text: truncateText(output, 220), error: failed ? truncateText(output, 240) : '',
      })
    }
  }

  ingestEvent(payload, at) {
    switch (payload.type) {
      case 'task_started':
        this.terminal = null
        break
      case 'task_complete':
        this.terminal = 'done'
        this.error = ''
        this.artifacts.settleRunning('done')
        if (typeof payload.last_agent_message === 'string') this.maybeAssistant(payload.last_agent_message, at)
        break
      case 'agent_message':
        if (typeof payload.message === 'string') this.maybeAssistant(payload.message, at)
        break
      case 'error': {
        this.terminal = 'failed'
        this.artifacts.settleRunning('failed')
        const message = payload.message ?? payload.error ?? payload
        this.error = truncateText(typeof message === 'string' ? message : safeJson(message), 400)
        break
      }
      case 'turn_aborted': {
        this.terminal = 'failed'
        this.artifacts.settleRunning('failed')
        this.error = truncateText(payload.reason ?? payload.message ?? 'turn aborted', 240)
        break
      }
      case 'item_started':
      case 'item_completed': {
        const aliasId = this._resolveCodexItemAlias(payload.item, at)
        this.artifacts.ingestCodexLogItem(payload, at, {
          started: payload.type === 'item_started',
          aliasId,
        })
        break
      }
      case 'compacted':
        this.context = null
        break
      case 'token_count': {
        const info = payload.info ?? {}
        const total = info.total_token_usage
        if (total && typeof total === 'object') {
          this.hasTokenCount = true
          this.usage = {
            input: num(total.input_tokens),
            cacheRead: num(total.cached_input_tokens),
            output: num(total.output_tokens),
          }
        }
        const last = info.last_token_usage
        let used = null
        if (last && typeof last === 'object') {
          used = nonNegative(last.total_tokens)
          if (used === null) {
            const input = nonNegative(last.input_tokens)
            const output = nonNegative(last.output_tokens)
            if (input !== null || output !== null) used = (input ?? 0) + (output ?? 0)
          }
        }
        this.context = makeContext(used, info.model_context_window)
        break
      }
      default:
        break
    }
  }

  _resolveCodexItemAlias(item, at) {
    if (!item || typeof item !== 'object') return ''
    const rawItemId = typeof item.id === 'string' ? item.id : ''
    if (rawItemId && this._itemArtifactAliases.has(rawItemId)) {
      return this._itemArtifactAliases.get(rawItemId)
    }
    const directId = rawItemId ? 'log-codex:' + rawItemId : ''
    if (directId && this.artifacts.has(directId)) {
      for (let i = 0; i < this._recentLogCalls.length; i += 1) {
        if (this._recentLogCalls[i].artifactId === directId) {
          this._recentLogCalls[i].matched = true
          break
        }
      }
      return directId
    }
    if (this._recentLogCalls.length === 0) return ''
    const rawType = String(item.type || item.itemType || '')
    const isCmd = rawType === 'CommandExecution' || rawType === 'commandExecution' || rawType === 'command_execution'
    const isDiff = rawType === 'FileChange' || rawType === 'fileChange' || rawType === 'file_change'
    if (!isCmd && !isDiff) return ''
    const targetKind = isCmd ? 'command' : 'diff'
    for (let i = this._recentLogCalls.length - 1; i >= 0; i -= 1) {
      const entry = this._recentLogCalls[i]
      if (entry.matched || entry.kind !== targetKind || !entry.artifactId) continue
      const stillPending = Boolean(entry.tool?.callId && this.pendingCalls.has(entry.tool.callId))
      const withinWindow = stillPending
        || at === null
        || entry.at === null
        || Math.abs(at - entry.at) <= 60000
      if (!withinWindow) continue
      const matched = isCmd
        ? codexCommandsMatch(entry.command, item.command)
        : codexPathsMatch(entry.path, item)
      if (matched) {
        entry.matched = true
        if (rawItemId) this._itemArtifactAliases.set(rawItemId, entry.artifactId)
        return entry.artifactId
      }
    }
    return ''
  }

  _computeStatus(now, staleAfterMs) {
    const lastAt = this.updatedAt ?? this.startedAt
    if (this.terminal === 'failed') return 'failed'
    if (this.terminal === 'done') return 'done'
    if (lastAt === null || now - lastAt > staleAfterMs) return 'done'
    return 'running'
  }

  view({ now = Date.now(), staleAfterMs = 300000 } = {}) {
    const status = this._computeStatus(now, staleAfterMs)
    const cached = this._viewCache
    if (cached && cached.version === this.version && cached.status === status) {
      // tokens/context are cloned; nested steps/tools stay shared read-only cached views.
      return {
        ...cached.view,
        tokens: { ...cached.view.tokens },
        context: cached.view.context ? { ...cached.view.context } : null,
        outputSummary: cached.view.outputSummary ? { ...cached.view.outputSummary } : undefined,
      }
    }
    const totalSteps = this.steps.length
    const sliceStart = Math.max(0, totalSteps - 60)
    const visible = new Array(totalSteps - sliceStart)
    for (let i = sliceStart; i < totalSteps; i += 1) {
      const step = this.steps[i]
      const tools = step.tools.length === 0 ? [] : step.tools.map((tool) => ({
        name: tool.name,
        args: tool.args,
        status: status !== 'running' && tool.status === 'running'
          ? (status === 'failed' ? 'failed' : 'done')
          : tool.status,
      }))
      visible[i - sliceStart] = { ...step, tools }
    }
    const last = totalSteps > 0 ? visible[visible.length - 1] : null
    const usage = this.hasTokenCount ? this.usage : this.recordedUsage
    const baseView = {
      harness: this.harness,
      status,
      model: this.model,
      modelFamily: this.model,
      effort: this.effort,
      startedAt: this.startedAt,
      updatedAt: this.updatedAt,
      title: this._title || (this.prompt ? truncateText(this.prompt, 110) : ''),
      ...this._task,
      summary: status === 'done' ? (this._clippedSummary || clipSummary(this.lastAssistant)) : '',
      lastStep: last ? {
        kind: last.kind,
        rawType: last.rawType,
        status: last.status,
        // Keep line breaks for live Markdown without changing step logs or their signatures.
        text: status === 'running' && last.kind === 'assistant' && this._clippedSummary
          ? clipSummary(this._clippedSummary, 240) : last.text,
        tools: last.tools.map(tool => tool.name),
        at: last.at,
      } : null,
      steps: visible,
      tokens: {
        input: usage.input,
        cacheRead: usage.cacheRead,
        output: usage.output,
        total: usage.input + usage.cacheRead + usage.output,
      },
      context: this.context ? { ...this.context } : null,
      error: this.error,
      stepCount: totalSteps,
      outputSummary: this.artifacts.summary(),
    }
    this._viewCache = { version: this.version, status, view: baseView }
    return {
      ...baseView,
      tokens: { ...baseView.tokens },
      context: baseView.context ? { ...baseView.context } : null,
      outputSummary: { ...baseView.outputSummary },
    }
  }

  artifactDetails() {
    return this.artifacts.details()
  }
}
