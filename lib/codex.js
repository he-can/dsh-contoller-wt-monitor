/** Codex app-server client: model/effort probe and one-shot prompted runs. */

import { JsonRpcLineClient, spawnRpc, linkAbort } from './rpc.js'
import { LaunchFailure } from './failure.js'
import { normalizeSubagentSettings } from './defaults.js'

const CODEX_ARGS = ['app-server', '--stdio']

/** Per-launch config overrides that enforce the user's subagent policy. */
export function codexSubagentArgs(subagents) {
  const settings = normalizeSubagentSettings(subagents)
  if (!settings.allowSubagents) {
    return [
      '-c', 'features.multi_agent=false',
      '-c', 'features.multi_agent_v2=false',
      '-c', 'agents.enabled=false',
    ]
  }
  return [
    '-c', 'features.multi_agent=true',
    '-c', 'features.multi_agent_v2=false',
    '-c', 'agents.enabled=true',
    '-c', 'agents.max_depth=' + settings.maxDepth,
    '-c', 'agents.max_concurrent_threads_per_session=' + settings.maxConcurrent,
  ]
}

/** Per-launch config overrides for the native auto-compaction threshold; 0 disables. */
export function codexAutoCompactArgs(autoCompactThresholdTokens) {
  const threshold = Number(autoCompactThresholdTokens)
  if (!Number.isFinite(threshold) || threshold <= 0) return []
  return ['-c', 'model_auto_compact_token_limit=' + Math.round(threshold)]
}

/** Static options used when the app-server probe fails. */
export function codexFallback() {
  return {
    models: [{
      id: 'deepseek-v4.1-flash',
      name: 'deepseek-v4.1-flash',
      efforts: [{ id: 'low', name: 'low' }, { id: 'high', name: 'high' }, { id: 'max', name: 'max' }],
      defaultEffort: 'high',
    }],
    defaultModel: 'deepseek-v4.1-flash',
    defaultEffort: 'high',
  }
}

/** Convert model/list rows into the plugin's option shape. */
export function extractCodexModels(data) {
  const models = []
  for (const raw of Array.isArray(data) ? data : []) {
    if (!raw || typeof raw !== 'object' || raw.hidden === true) continue
    const id = typeof raw.id === 'string' && raw.id ? raw.id : (typeof raw.model === 'string' ? raw.model : '')
    if (!id) continue
    const efforts = []
    if (Array.isArray(raw.supportedReasoningEfforts)) {
      for (const item of raw.supportedReasoningEfforts) {
        const effortId = item && typeof item.reasoningEffort === 'string' ? item.reasoningEffort : ''
        if (effortId) efforts.push({ id: effortId, name: effortId })
      }
    }
    const defaultEffort = typeof raw.defaultReasoningEffort === 'string' && efforts.some((effort) => effort.id === raw.defaultReasoningEffort)
      ? raw.defaultReasoningEffort
      : (efforts[0]?.id || '')
    models.push({
      id,
      name: typeof raw.displayName === 'string' && raw.displayName.trim() ? raw.displayName.trim() : id,
      efforts,
      defaultEffort,
      isDefault: raw.isDefault === true,
    })
  }
  return models
}

function messageContentText(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map((item) => (item && typeof item.text === 'string' ? item.text : '')).join('')
  if (content && typeof content === 'object' && typeof content.text === 'string') return content.text
  return ''
}

function isAgentMessageItem(item) {
  const type = item?.type ?? item?.itemType ?? ''
  return type === 'agentMessage' || type === 'agent_message'
}

function codexItemText(item) {
  if (!item || typeof item !== 'object') return ''
  if (typeof item.text === 'string') return item.text
  return messageContentText(item.content)
}

/** Collect final assistant text from Codex app-server notifications. */
export function createCodexMessageCollector() {
  let chunks = ''
  let complete = ''
  let commentaryIds = new Set()
  return {
    push(method, params) {
      if (method === 'item/started') {
        const item = params?.item
        if (isAgentMessageItem(item) && item?.phase === 'commentary' && typeof item.id === 'string' && item.id) {
          commentaryIds.add(item.id)
        }
        return
      }
      if (method === 'item/agentMessage/delta' || method === 'agentMessage/delta') {
        const itemId = typeof params?.itemId === 'string' ? params.itemId : (typeof params?.item?.id === 'string' ? params.item.id : '')
        if (params?.phase === 'commentary' || params?.item?.phase === 'commentary' || (itemId && commentaryIds.has(itemId))) {
          return
        }
        const delta = typeof params?.delta === 'string' ? params.delta : (typeof params?.text === 'string' ? params.text : '')
        if (delta) chunks += delta
        return
      }
      if (method === 'item/completed') {
        const item = params?.item
        if (isAgentMessageItem(item)) {
          if (item?.phase === 'commentary') {
            if (typeof item.id === 'string' && item.id) commentaryIds.add(item.id)
            return
          }
          const text = codexItemText(item)
          if (text) complete = text
        }
      }
    },
    reset() {
      chunks = ''
      complete = ''
      commentaryIds = new Set()
    },
    text() {
      return complete || chunks
    },
  }
}

function turnAssistantText(turn) {
  const items = Array.isArray(turn?.items) ? turn.items : []
  for (let index = items.length - 1; index >= 0; index -= 1) {
    if (isAgentMessageItem(items[index]) && items[index]?.phase !== 'commentary') {
      const text = codexItemText(items[index])
      if (text) return text
    }
  }
  return ''
}

const TURN_ENDED_ERROR_PATTERN = /no active turn|turn(?:\s+\S+)?\s+(?:not found|already\s+(?:completed|ended|finished|interrupted)|completed|ended|finished|interrupted|closed|has ended|does not exist)|expected[\s_]?turn[\s_]?id|turn[\s_]?id\s+(?:mismatch|does not match|not match)/i

function isRpcError(error) {
  return Boolean(error && (typeof error.code === 'number' || typeof error.rpcMessage === 'string'))
}

function isTurnEndedRpcError(error) {
  if (!isRpcError(error)) return false
  const text = typeof error.rpcMessage === 'string' && error.rpcMessage ? error.rpcMessage : String(error.message || '')
  return TURN_ENDED_ERROR_PATTERN.test(text)
}

function formatSteerErrorDetail(error) {
  if (typeof error?.rpcMessage === 'string' && error.rpcMessage) return error.rpcMessage
  return String(error?.message || error || 'unknown error')
}

const MAX_COMMAND_CHARS = 4000
const MAX_ARGV_ITEMS = 60
const MAX_ARG_CHARS = 300
const MAX_REASON_CHARS = 1000
const MAX_PATH_CHARS = 500
const MAX_SUMMARY_CHARS = 2000
const MAX_HEADER_CHARS = 200
const MAX_LABEL_CHARS = 300
const MAX_QUESTION_CHARS = 2000
const MAX_QUESTION_ID_CHARS = 256
const MAX_FILES = 50
const MAX_FILE_SUMMARY_CHARS = 160
const MAX_QUESTIONS = 50
const MAX_QUESTION_OPTIONS = 50

const MODERN_APPROVAL_OPTIONS = Object.freeze([
  Object.freeze({ id: 'accept', label: 'Approve once', kind: 'allow' }),
  Object.freeze({ id: 'acceptForSession', label: 'Approve for this session', kind: 'allowSession' }),
  Object.freeze({ id: 'decline', label: 'Decline', kind: 'deny' }),
  Object.freeze({ id: 'cancel', label: 'Cancel', kind: 'cancel' }),
])

const LEGACY_APPROVAL_OPTIONS = Object.freeze([
  Object.freeze({ id: 'approved', label: 'Approve once', kind: 'allow' }),
  Object.freeze({ id: 'approved_for_session', label: 'Approve for this session', kind: 'allowSession' }),
  Object.freeze({ id: 'abort', label: 'Decline / Abort', kind: 'deny' }),
])

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function truncateText(value, maxLen) {
  if (typeof value !== 'string') return ''
  if (value.length <= maxLen) return value
  if (maxLen <= 1) return '…'
  return value.slice(0, maxLen - 1) + '…'
}

function singleLineText(value, maxLen) {
  if (typeof value !== 'string') return ''
  return truncateText(value.replace(/\s+/g, ' ').trim(), maxLen)
}

function formatCommandArg(arg) {
  if (arg === '') return '""'
  return /[\s"'\\]/.test(arg) ? JSON.stringify(arg) : arg
}

function extractCommand(raw) {
  if (typeof raw === 'string') {
    return { command: truncateText(raw, MAX_COMMAND_CHARS), argv: null, argvTotal: 0 }
  }
  if (Array.isArray(raw)) {
    const items = []
    for (const entry of raw) {
      if (typeof entry === 'string' || typeof entry === 'number' || typeof entry === 'boolean') {
        items.push(String(entry))
      }
    }
    const shown = items.slice(0, MAX_ARGV_ITEMS)
    const argv = shown.map((entry) => truncateText(entry, MAX_ARG_CHARS))
    const suffix = items.length > MAX_ARGV_ITEMS ? ` … (+${items.length - MAX_ARGV_ITEMS} args)` : ''
    const command = truncateText(shown.map(formatCommandArg).join(' ') + suffix, MAX_COMMAND_CHARS)
    return { command, argv, argvTotal: items.length }
  }
  return { command: '', argv: null, argvTotal: 0 }
}

function summarizeDiff(diff) {
  if (typeof diff !== 'string' || !diff) return ''
  if (diff.length > 200000) return `${diff.length} chars`
  let added = 0
  let removed = 0
  for (const line of diff.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) added += 1
    else if (line.startsWith('-') && !line.startsWith('---')) removed += 1
  }
  return `+${added}/-${removed}, ${diff.length} chars`
}

function summarizeFileChange(change) {
  if (!isPlainObject(change)) return 'change'
  let kind = typeof change.type === 'string' ? change.type : ''
  let body = change
  if (!kind) {
    for (const key of ['add', 'delete', 'update', 'rename', 'create', 'modify']) {
      if (isPlainObject(change[key])) {
        kind = key
        body = change[key]
        break
      }
    }
  }
  const label = kind ? truncateText(kind, 32) : 'change'
  const movePath = typeof body.move_path === 'string'
    ? body.move_path
    : (typeof body.movePath === 'string' ? body.movePath : '')
  const diff = typeof body.unified_diff === 'string'
    ? body.unified_diff
    : (typeof body.unifiedDiff === 'string'
        ? body.unifiedDiff
        : (typeof body.diff === 'string' ? body.diff : ''))
  const parts = [label]
  if (movePath) parts.push(`-> ${truncateText(movePath, 80)}`)
  if (diff) parts.push(`(${summarizeDiff(diff)})`)
  else if (typeof body.content === 'string') parts.push(`(${body.content.length} chars)`)
  return truncateText(parts.join(' '), MAX_FILE_SUMMARY_CHARS)
}

function extractFileChanges(raw) {
  if (!isPlainObject(raw)) return { files: [], totalFiles: 0 }
  const entries = Object.entries(raw)
  const files = entries.slice(0, MAX_FILES).map(([filePath, change]) => ({
    path: truncateText(String(filePath), MAX_PATH_CHARS),
    summary: summarizeFileChange(change),
  }))
  return { files, totalFiles: entries.length }
}

function joinSummary(parts, fallback) {
  const joined = parts.filter(Boolean).join(' | ')
  return joined ? truncateText(joined, MAX_SUMMARY_CHARS) : fallback
}

function modernAvailableStrings(params) {
  if (!Array.isArray(params?.availableDecisions)) return null
  return new Set(params.availableDecisions.filter((item) => typeof item === 'string'))
}

function modernOptionsFor(params) {
  const available = modernAvailableStrings(params)
  if (!available) return MODERN_APPROVAL_OPTIONS.map((option) => ({ ...option }))
  return MODERN_APPROVAL_OPTIONS
    .filter((option) => available.has(option.id))
    .map((option) => ({ ...option }))
}

function readonlyModernDecision(params) {
  const available = modernAvailableStrings(params)
  if (available) {
    if (available.has('decline')) return 'decline'
    if (available.has('cancel')) return 'cancel'
  }
  return 'decline'
}

function buildModernApprovalDescriptor(method, params, options) {
  const input = isPlainObject(params) ? params : {}
  const reason = typeof input.reason === 'string' ? truncateText(input.reason, MAX_REASON_CHARS) : ''
  if (method === 'item/commandExecution/requestApproval') {
    const { command, argv, argvTotal } = extractCommand(input.command)
    const cwd = typeof input.cwd === 'string' ? truncateText(input.cwd, MAX_PATH_CHARS) : ''
    const commandKind = typeof input.kind === 'string' ? truncateText(input.kind, 64) : ''
    const details = {}
    if (command) details.command = command
    if (argv) details.argv = argv
    if (argvTotal > MAX_ARGV_ITEMS) details.argvTotal = argvTotal
    if (cwd) details.cwd = cwd
    if (reason) details.reason = reason
    if (commandKind) details.commandKind = commandKind
    if (isPlainObject(input.networkApprovalContext)) {
      const net = {}
      if (typeof input.networkApprovalContext.host === 'string') {
        net.host = truncateText(input.networkApprovalContext.host, 255)
      }
      if (typeof input.networkApprovalContext.protocol === 'string') {
        net.protocol = truncateText(input.networkApprovalContext.protocol, 32)
      }
      details.networkApprovalContext = net
    }
    return {
      harness: 'codex',
      kind: 'commandApproval',
      type: 'approval',
      title: 'Command approval',
      summary: joinSummary([
        command ? singleLineText(command, 1200) : '',
        reason ? `Reason: ${singleLineText(reason, 400)}` : '',
        cwd ? `CWD: ${singleLineText(cwd, 300)}` : '',
      ], 'Approve command execution'),
      details,
      options,
      questions: [],
    }
  }
  const grantRoot = typeof input.grantRoot === 'string' ? truncateText(input.grantRoot, MAX_PATH_CHARS) : ''
  const details = {}
  if (reason) details.reason = reason
  if (grantRoot) details.grantRoot = grantRoot
  return {
    harness: 'codex',
    kind: 'fileChangeApproval',
    type: 'approval',
    title: 'File change approval',
    summary: joinSummary([
      reason ? singleLineText(reason, 600) : '',
      grantRoot ? `Root: ${singleLineText(grantRoot, 400)}` : '',
    ], 'Approve file changes'),
    details,
    options,
    questions: [],
  }
}

function buildLegacyApprovalDescriptor(method, params, options) {
  const input = isPlainObject(params) ? params : {}
  const reason = typeof input.reason === 'string' ? truncateText(input.reason, MAX_REASON_CHARS) : ''
  if (method === 'execCommandApproval') {
    const { command, argv, argvTotal } = extractCommand(input.command)
    const cwd = typeof input.cwd === 'string' ? truncateText(input.cwd, MAX_PATH_CHARS) : ''
    const details = {}
    if (command) details.command = command
    if (argv) details.argv = argv
    if (argvTotal > MAX_ARGV_ITEMS) details.argvTotal = argvTotal
    if (cwd) details.cwd = cwd
    if (reason) details.reason = reason
    return {
      harness: 'codex',
      kind: 'legacyCommandApproval',
      type: 'approval',
      title: 'Command approval',
      summary: joinSummary([
        command ? singleLineText(command, 1200) : '',
        reason ? `Reason: ${singleLineText(reason, 400)}` : '',
        cwd ? `CWD: ${singleLineText(cwd, 300)}` : '',
      ], 'Approve command execution'),
      details,
      options,
      questions: [],
    }
  }
  const { files, totalFiles } = extractFileChanges(input.fileChanges)
  const grantRoot = typeof input.grantRoot === 'string' ? truncateText(input.grantRoot, MAX_PATH_CHARS) : ''
  const details = { fileChanges: files, totalFiles }
  if (totalFiles > MAX_FILES) details.filesTruncated = true
  if (reason) details.reason = reason
  if (grantRoot) details.grantRoot = grantRoot
  let fileSummary = ''
  if (totalFiles > 0) {
    const preview = files.slice(0, 5).map((entry) => singleLineText(entry.path, 120)).join(', ')
    const extra = totalFiles > 5 ? ` (+${totalFiles - 5} more)` : ''
    fileSummary = `${totalFiles} file${totalFiles === 1 ? '' : 's'}: ${preview}${extra}`
  }
  return {
    harness: 'codex',
    kind: 'legacyPatchApproval',
    type: 'approval',
    title: 'Patch approval',
    summary: joinSummary([
      fileSummary,
      reason ? `Reason: ${singleLineText(reason, 400)}` : '',
      grantRoot ? `Root: ${singleLineText(grantRoot, 300)}` : '',
    ], 'Approve patch changes'),
    details,
    options,
    questions: [],
  }
}

async function resolveApprovalDecision(requestDecision, descriptor, options, fallback) {
  const allowedChoices = new Set(options.map((option) => option.id))
  let outcome
  try {
    outcome = await requestDecision(descriptor)
  } catch {
    return { decision: fallback }
  }
  if (!isPlainObject(outcome) || outcome.status !== 'answered') {
    return { decision: fallback }
  }
  const choice = isPlainObject(outcome.decision) ? outcome.decision.choice : undefined
  if (typeof choice === 'string' && allowedChoices.has(choice)) {
    return { decision: choice }
  }
  return { decision: fallback }
}

function normalizeUserInputQuestions(rawQuestions) {
  if (!Array.isArray(rawQuestions)) return []
  const questions = []
  const seen = new Set()
  for (const raw of rawQuestions) {
    if (questions.length >= MAX_QUESTIONS) break
    if (!isPlainObject(raw)) continue
    if (typeof raw.id !== 'string' || !raw.id.trim() || raw.id.length > MAX_QUESTION_ID_CHARS || seen.has(raw.id)) continue
    const header = typeof raw.header === 'string' ? truncateText(raw.header.trim(), MAX_HEADER_CHARS) : ''
    const question = typeof raw.question === 'string' ? truncateText(raw.question.trim(), MAX_QUESTION_CHARS) : ''
    if (!header && !question) continue
    const options = []
    if (Array.isArray(raw.options)) {
      for (const opt of raw.options) {
        if (options.length >= MAX_QUESTION_OPTIONS) break
        if (!isPlainObject(opt) || typeof opt.label !== 'string' || !opt.label.trim()) continue
        options.push({
          label: truncateText(opt.label, MAX_LABEL_CHARS),
          description: typeof opt.description === 'string' ? truncateText(opt.description, MAX_REASON_CHARS) : '',
        })
      }
    }
    seen.add(raw.id)
    questions.push({
      id: raw.id,
      header,
      question: question || header,
      options,
      isOther: raw.isOther === true,
      isSecret: raw.isSecret === true,
    })
  }
  return questions
}

async function handleUserInput(params, requestDecision) {
  const input = isPlainObject(params) ? params : {}
  const questions = normalizeUserInputQuestions(input.questions)
  if (!questions.length) {
    throw new Error('requestUserInput contained no valid questions')
  }
  if (!requestDecision) {
    throw new Error('user input handler unavailable')
  }
  const preview = questions.slice(0, 3)
    .map((item) => singleLineText(item.header || item.question, 100))
    .join(', ')
  const extra = questions.length > 3 ? ` (+${questions.length - 3} more)` : ''
  const details = {
    questionCount: questions.length,
    isBlocking: input.isBlocking === true,
    headers: questions.map((item) => singleLineText(item.header || item.question, 100)),
  }
  if (typeof input.autoResolutionMs === 'number' && Number.isFinite(input.autoResolutionMs)) {
    details.autoResolutionMs = input.autoResolutionMs
  }
  if (questions.some((item) => item.isSecret)) {
    details.hasSecret = true
  }
  const descriptor = {
    harness: 'codex',
    kind: 'userInput',
    type: 'question',
    title: 'Codex needs your input',
    summary: truncateText(
      `${questions.length} question${questions.length === 1 ? '' : 's'}: ${preview}${extra}`,
      MAX_SUMMARY_CHARS,
    ),
    details,
    options: [],
    questions,
  }
  let outcome
  try {
    outcome = await requestDecision(descriptor)
  } catch {
    throw new Error('user input request failed')
  }
  if (!isPlainObject(outcome)) {
    throw new Error('invalid user input outcome')
  }
  if (outcome.status === 'cancelled') {
    throw new Error('user input cancelled')
  }
  if (outcome.status === 'expired') {
    throw new Error('user input expired')
  }
  if (outcome.status !== 'answered' || !isPlainObject(outcome.decision) || !isPlainObject(outcome.decision.answers)) {
    throw new Error('invalid user input outcome')
  }
  const allowedIds = new Set(questions.map((item) => item.id))
  const answers = {}
  for (const [questionId, values] of Object.entries(outcome.decision.answers)) {
    if (!allowedIds.has(questionId)) {
      throw new Error('invalid user input answers')
    }
    if (
      !Array.isArray(values)
      || values.length === 0
      || values.some((entry) => typeof entry !== 'string' || !entry.trim())
    ) {
      throw new Error('invalid user input answers')
    }
    answers[questionId] = { answers: [...values] }
  }
  if (Object.keys(answers).length !== allowedIds.size) {
    throw new Error('user input returned incomplete answers')
  }
  return { answers }
}

/** Map plugin permission to Codex thread approvalPolicy and sandbox. */
export function codexThreadPolicy(permission) {
  if (permission === 'auto') return { approvalPolicy: 'on-request', sandbox: 'workspace-write' }
  if (permission === 'allow') return { approvalPolicy: 'never', sandbox: 'danger-full-access' }
  return { approvalPolicy: 'never', sandbox: 'read-only' }
}

/** Build the JSON-RPC server-request handler for Codex app-server sessions (exported for unit tests). */
export function requestHandler(permission, requestDecision) {
  const ask = typeof requestDecision === 'function' ? requestDecision : null
  const interactive = permission === 'auto'
  return (method, params) => {
    switch (method) {
      case 'item/commandExecution/requestApproval':
      case 'item/fileChange/requestApproval': {
        if (!interactive || !ask) return { decision: readonlyModernDecision(params) }
        const options = modernOptionsFor(params)
        if (!options.length) return { decision: 'cancel' }
        const fallback = options.some((option) => option.id === 'cancel')
          ? 'cancel'
          : (options.some((option) => option.id === 'decline') ? 'decline' : 'cancel')
        const descriptor = buildModernApprovalDescriptor(method, params, options)
        return resolveApprovalDecision(ask, descriptor, options, fallback)
      }
      case 'execCommandApproval':
      case 'applyPatchApproval': {
        if (!interactive || !ask) return { decision: 'abort' }
        const options = LEGACY_APPROVAL_OPTIONS.map((option) => ({ ...option }))
        const descriptor = buildLegacyApprovalDescriptor(method, params, options)
        return resolveApprovalDecision(ask, descriptor, options, 'abort')
      }
      case 'item/permissions/requestApproval':
        return { permissions: {}, scope: 'turn' }
      case 'item/tool/requestUserInput':
        return handleUserInput(params, ask)
      case 'mcpServer/elicitation/request':
        return { action: 'decline', content: null, _meta: null }
      default:
        throw new Error('unsupported server request')
    }
  }
}

function classify(error, client, signal) {
  if (error instanceof LaunchFailure) return error
  if (signal?.aborted) return new LaunchFailure(signal.reason === 'timeout' ? 'timeout' : 'cancelled', 'aborted')
  if (client?.spawnError) return new LaunchFailure('spawn', String(client.spawnError.message || 'spawn failed'))
  if (error?.message === 'timeout') return new LaunchFailure('timeout', 'request timed out')
  return new LaunchFailure('protocol', String(error?.message || error))
}

function openClient({ command, cwd, permission, requestDecision, onNotification, args = CODEX_ARGS }) {
  let child
  try {
    child = spawnRpc({ command, args, cwd })
  } catch (error) {
    throw new LaunchFailure('spawn', String(error?.message || error))
  }
  return new JsonRpcLineClient(child, { onRequest: requestHandler(permission, requestDecision), onNotification })
}

async function initialize(client, timeoutMs) {
  await client.request('initialize', {
    clientInfo: { name: 'deepseek-harness', title: 'DeepSeek Harness', version: '0.0.1' },
    capabilities: { experimentalApi: false, requestAttestation: false },
  }, timeoutMs)
  client.notify('initialized')
}

/** Ask the app-server for visible models and their reasoning efforts. */
export async function probeCodex({ command, cwd, timeoutMs = 15000, signal }) {
  const client = openClient({ command, cwd, permission: 'readonly' })
  const unlink = linkAbort(signal, () => { client.dispose() })
  try {
    await initialize(client, timeoutMs)
    const rows = []
    let cursor = null
    for (let page = 0; page < 10; page += 1) {
      const result = await client.request('model/list', {
        includeHidden: false,
        ...(cursor ? { cursor } : {}),
      }, timeoutMs)
      if (Array.isArray(result?.data)) rows.push(...result.data)
      cursor = typeof result?.nextCursor === 'string' && result.nextCursor ? result.nextCursor : null
      if (!cursor) break
    }
    const models = extractCodexModels(rows)
    if (!models.length) throw new LaunchFailure('protocol', 'model/list returned no models')
    const preferred = models.find((model) => model.isDefault) || models[0]
    return {
      models: models.map(({ isDefault, ...model }) => model),
      defaultModel: preferred.id,
      defaultEffort: preferred.defaultEffort || '',
    }
  } catch (error) {
    throw classify(error, client, signal)
  } finally {
    unlink()
    await client.dispose()
  }
}

/** Start or resume one app-server thread, apply model and effort, run the prompt to completion. */
export async function runCodex({
  command,
  cwd,
  model,
  effort,
  prompt,
  permission,
  subagents,
  autoCompactThresholdTokens,
  timeoutMs = 1800000,
  signal,
  onStart,
  resumeThreadId,
  onControl,
  onEvent,
  steerGraceMs = 1000,
  steerTimeoutMs = 10000,
  requestDecision,
}) {
  const { approvalPolicy, sandbox } = codexThreadPolicy(permission)
  const targetThreadId = typeof resumeThreadId === 'string' ? resumeThreadId.trim() : ''
  const resuming = targetThreadId.length > 0
  const graceMs = Number.isFinite(Number(steerGraceMs)) && Number(steerGraceMs) >= 0 ? Number(steerGraceMs) : 1000
  const effectiveSteerTimeoutMs = Number.isFinite(Number(steerTimeoutMs)) && Number(steerTimeoutMs) > 0
    ? Math.min(timeoutMs, Number(steerTimeoutMs))
    : Math.min(timeoutMs, 10000)

  let threadId = ''
  let turnId = ''
  let completedTurn = null
  let pendingCompletionTurn = null
  let resolveTurn = null
  let rejectTurn = null
  let settled = false
  let turnStarted = false
  let turnEnded = false
  let closed = false
  let closedDetail = ''
  let activeSteers = 0
  let graceTimer = null
  const pendingSteers = new Set()

  let turnReadySettled = false
  let resolveTurnReadyFn = null
  const turnReady = new Promise((resolve) => {
    resolveTurnReadyFn = resolve
  })
  const settleTurnReady = (id) => {
    if (turnReadySettled) return
    turnReadySettled = true
    resolveTurnReadyFn(id || '')
  }

  const clearGraceTimer = () => {
    if (graceTimer !== null) {
      clearTimeout(graceTimer)
      graceTimer = null
    }
  }

  const finish = (fn, value) => {
    if (settled) return
    settled = true
    clearGraceTimer()
    fn(value)
  }

  const cancelPendingSteers = (detail) => {
    if (detail && !closedDetail) closedDetail = detail
    for (const cancel of [...pendingSteers]) {
      cancel({ ok: false, reason: 'failed', detail: detail || 'turn is closed' })
    }
  }

  const maybeFinishCompleted = () => {
    if (pendingCompletionTurn && activeSteers <= 0) {
      finish(resolveTurn, pendingCompletionTurn)
    }
  }

  const scheduleCompletion = (turn) => {
    if (turnEnded) return
    turnEnded = true
    completedTurn = turn
    if (settled) return
    if (activeSteers <= 0) {
      finish(resolveTurn, turn)
      return
    }
    pendingCompletionTurn = turn
    if (graceMs === 0) {
      cancelPendingSteers('steer did not finish before turn completed')
      finish(resolveTurn, turn)
      return
    }
    graceTimer = setTimeout(() => {
      graceTimer = null
      cancelPendingSteers('steer did not finish before turn completion grace period expired')
      finish(resolveTurn, pendingCompletionTurn)
    }, graceMs)
    graceTimer.unref?.()
  }

  const messages = createCodexMessageCollector()
  let forwardEvents = false
  const onNotification = (method, params) => {
    messages.push(method, params)
    if (forwardEvents && typeof onEvent === 'function') {
      try { onEvent(method, params) } catch { /* observer failures must not break runs */ }
    }
    if (method !== 'turn/completed' || !threadId || params?.threadId !== threadId) return
    const turn = params.turn
    if (!turn || typeof turn !== 'object') return
    if (!turnStarted) {
      completedTurn = turn
      return
    }
    if (turnId && turn.id !== turnId) return
    scheduleCompletion(turn)
  }
  const client = openClient({
    command,
    cwd,
    permission,
    requestDecision,
    onNotification,
    args: [...CODEX_ARGS, ...codexSubagentArgs(subagents), ...codexAutoCompactArgs(autoCompactThresholdTokens)],
  })

  const steer = (text) => new Promise((resolve) => {
    if (turnEnded) {
      resolve({ ok: false, reason: 'turnEnded', detail: 'turn already completed' })
      return
    }
    if (closed || signal?.aborted || client.closed || client.disposed) {
      resolve({ ok: false, reason: 'failed', detail: closedDetail || (signal?.aborted ? 'aborted' : 'turn is closed') })
      return
    }
    let done = false
    let dispatched = false
    const settle = (result) => {
      if (done) return
      done = true
      pendingSteers.delete(settle)
      resolve(result)
      if (dispatched) {
        dispatched = false
        activeSteers -= 1
        maybeFinishCompleted()
      }
    }
    pendingSteers.add(settle)
    const dispatch = (currentTurnId) => {
      if (done) return
      if (turnEnded) {
        settle({ ok: false, reason: 'turnEnded', detail: 'turn already completed' })
        return
      }
      if (!currentTurnId || closed || signal?.aborted || client.closed || client.disposed) {
        settle({ ok: false, reason: 'failed', detail: closedDetail || (signal?.aborted ? 'aborted' : 'turn is not active') })
        return
      }
      dispatched = true
      activeSteers += 1
      client.request('turn/steer', {
        threadId,
        expectedTurnId: currentTurnId,
        input: [{ type: 'text', text: String(text ?? ''), text_elements: [] }],
      }, effectiveSteerTimeoutMs).then(
        (result) => {
          const returnedTurnId = typeof result?.turnId === 'string' ? result.turnId : ''
          if (returnedTurnId === currentTurnId) {
            settle({ ok: true })
            return
          }
          if (returnedTurnId) {
            settle({ ok: false, reason: 'failed', detail: `turn id mismatch: expected ${currentTurnId}, got ${returnedTurnId}` })
            return
          }
          settle({ ok: false, reason: 'failed', detail: 'turn/steer returned invalid turnId' })
        },
        (error) => {
          if (error?.message === 'timeout') {
            settle({ ok: false, reason: 'failed', detail: 'turn/steer timed out' })
            return
          }
          if (isTurnEndedRpcError(error)) {
            settle({ ok: false, reason: 'turnEnded', detail: formatSteerErrorDetail(error) })
            return
          }
          const result = { ok: false, reason: 'failed', detail: formatSteerErrorDetail(error) }
          if (typeof error?.code === 'number') result.rpcCode = error.code
          settle(result)
        },
      )
    }
    if (turnId) dispatch(turnId)
    else turnReady.then(dispatch)
  })

  const unlink = linkAbort(signal, () => {
    const detail = signal.reason === 'timeout' ? 'timeout' : 'aborted'
    closed = true
    if (!closedDetail) closedDetail = detail
    settleTurnReady('')
    cancelPendingSteers(detail)
    client.dispose()
    if (turnStarted) {
      finish(rejectTurn, new LaunchFailure(signal.reason === 'timeout' ? 'timeout' : 'cancelled', 'aborted'))
    }
  })
  try {
    await initialize(client, Math.min(timeoutMs, 20000))
    const threadResult = resuming
      ? await client.request('thread/resume', {
          threadId: targetThreadId,
          cwd,
          model,
          approvalPolicy,
          sandbox,
          excludeTurns: true,
        }, Math.min(timeoutMs, 60000))
      : await client.request('thread/start', {
          cwd,
          ephemeral: false,
          model,
          approvalPolicy,
          sandbox,
        }, Math.min(timeoutMs, 60000))
    threadId = typeof threadResult?.thread?.id === 'string' ? threadResult.thread.id : ''
    if (!threadId) throw new LaunchFailure('protocol', `${resuming ? 'thread/resume' : 'thread/start'} returned no thread id`)
    if (resuming && threadId !== targetThreadId) {
      throw new LaunchFailure('protocol', 'thread/resume returned mismatched thread id')
    }
    if (onStart) onStart(threadId)
    if (typeof onControl === 'function') {
      onControl({
        get turnId() { return turnId },
        steer,
      })
    }
    messages.reset()
    forwardEvents = true
    completedTurn = null
    const completion = new Promise((resolve, reject) => {
      resolveTurn = resolve
      rejectTurn = reject
    })
    client.exitPromise.then(() => {
      if (pendingCompletionTurn) {
        cancelPendingSteers('app-server exited while steer was pending')
        finish(resolveTurn, pendingCompletionTurn)
        return
      }
      closed = true
      settleTurnReady('')
      cancelPendingSteers('app-server exited before turn completed')
      if (turnStarted) finish(rejectTurn, new LaunchFailure('protocol', 'app-server exited before turn completed'))
    })
    const startResult = await client.request('turn/start', {
      threadId,
      input: [{ type: 'text', text: prompt, text_elements: [] }],
      model,
      effort,
    }, Math.min(timeoutMs, 60000))
    if (signal?.aborted) {
      throw new LaunchFailure(signal.reason === 'timeout' ? 'timeout' : 'cancelled', 'aborted')
    }
    turnId = typeof startResult?.turn?.id === 'string' ? startResult.turn.id : ''
    if (!turnId) throw new LaunchFailure('protocol', 'turn/start returned no turn id')
    turnStarted = true
    if (completedTurn && completedTurn.id === turnId) scheduleCompletion(completedTurn)
    settleTurnReady(turnId)
    if (closed) {
      throw new LaunchFailure('protocol', closedDetail || 'app-server exited before turn completed')
    }
    const turn = await completion
    const status = typeof turn?.status === 'string' ? turn.status : ''
    if (status === 'completed') {
      return { status, finalText: messages.text() || turnAssistantText(turn) }
    }
    if (status === 'interrupted') throw new LaunchFailure('stopped', 'turn interrupted')
    throw new LaunchFailure('turnFailed', 'turn status ' + (status || 'unknown'))
  } catch (error) {
    throw classify(error, client, signal)
  } finally {
    closed = true
    clearGraceTimer()
    settleTurnReady('')
    cancelPendingSteers(closedDetail || (signal?.aborted ? 'aborted' : 'turn is closed'))
    unlink()
    await client.dispose()
  }
}
