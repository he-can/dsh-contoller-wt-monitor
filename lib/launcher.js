/** Launches external agents from the panel and merges their in-memory state into snapshots. */

import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { DEFAULT_CONFIG, normalizeConfig, normalizePrompt, promptsMatch, promptsMatchNormalized, scopeSnapshotToSession } from './monitor.js'
import { clipSummary, makeContext, MAX_PROMPT_CHARS, parseAntigravityModel, taskTextFields, truncateText } from './parser.js'
import { ArtifactStore, emptyOutputSummary } from './artifacts.js'
import { LaunchFailure } from './failure.js'
import { InteractionBroker, InteractionError } from './interactions.js'
import { buildInteractionNotice } from './interaction-notify.js'
import { probeAntigravity, runAntigravity, antigravityFallback } from './acp.js'
import { probeCodex, runCodex, codexFallback } from './codex.js'
import { isWritablePermission, normalizePermission, normalizeSubagentSettings } from './defaults.js'
import { CLEANUP_WORKSPACE_TOOL_NAME, WorkspaceError, normalizeWorkspaceView } from './lease.js'
import {
  INTERRUPTED_ERROR,
  INTERRUPTED_ERROR_CODE,
  LEDGER_SCHEMA_VERSION,
  MAX_LEDGER_ERROR_CHARS,
  MAX_LEDGER_SUMMARY_CHARS,
  MAX_LEDGER_TITLE_CHARS,
  normalizeLedgerState,
  LedgerStore,
  ledgerFilePath,
} from './ledger.js'
import {
  NOTIFICATION_SOURCE_KINDS,
  OUTBOX_RETRY_BASE_MS,
  OUTBOX_RETRY_MAX_MS,
  classifyOutboxError,
  isExplicitNotificationAck,
  isYieldableNotificationAck,
  normalizeOutboxErrorCategory,
  outboxRetryDelay,
  outboxTypeForSourceKind,
  trimOutbox,
} from './outbox.js'

export { buildInteractionNotice, INTERRUPTED_ERROR, INTERRUPTED_ERROR_CODE, LedgerStore, ledgerFilePath }
export { MAX_PROMPT_CHARS }
export const MAX_CONCURRENT_RUNS = 4
const OPTIONS_TTL_MS = 5 * 60 * 1000
const OPTIONS_FALLBACK_TTL_MS = 30 * 1000
const MAX_TRACKED_RUNS = 100
export const COMPLETION_BATCH_MS = 500
export const INTERACTION_NOTIFY_RETRY_BASE_MS = 1000
export const INTERACTION_NOTIFY_RETRY_MAX_MS = 16000

function optionsCacheTtl(value) {
  const harnesses = value?.harnesses
  const live = harnesses?.antigravity?.source === 'live' && harnesses?.codex?.source === 'live'
  return live ? OPTIONS_TTL_MS : OPTIONS_FALLBACK_TTL_MS
}

const ERROR_TEXT = {
  spawn: 'The external agent could not be started.',
  protocol: 'The external agent protocol failed.',
  timeout: 'The run timed out.',
  stopped: 'The external agent stopped before finishing.',
  turnFailed: 'The external agent reported a failed turn.',
  options: 'The selected model or effort could not be applied.',
  cancelled: 'The run was cancelled.',
  warningTimeout: 'The run was stopped automatically because no user response arrived after a warning.',
  interrupted: INTERRUPTED_ERROR,
  unknown: 'The external agent run failed.',
}

function abortInteractionOptions(reason, fallbackReason = 'cancelled') {
  if (reason === 'timeout') return { status: 'expired', reason: 'timeout' }
  if (reason === 'shutdown') return { status: 'cancelled', reason: 'shutdown' }
  if (reason === 'warningTimeout') return { status: 'expired', reason: 'warningTimeout' }
  if (reason === 'cancelled') return { status: 'cancelled', reason: 'cancelled' }
  return { status: 'cancelled', reason: fallbackReason }
}

function failureInteractionOptions(code) {
  if (code === 'cancelled') return { status: 'cancelled', reason: 'cancelled' }
  if (code === 'timeout') return { status: 'expired', reason: 'timeout' }
  return { status: 'expired', reason: code && code !== 'unknown' ? code : 'failed' }
}

/** HTTP-visible launch rejection with a stable error code. */
export class LaunchError extends Error {
  constructor(status, code, detail = '') {
    super(code)
    this.name = 'LaunchError'
    this.status = status
    this.code = code
    if (detail) this.detail = String(detail).slice(0, 500)
  }
}

const WORKSPACE_LAUNCH_CODES = new Set(['workspaceBusy', 'workspaceLeaseCorrupt', 'workspaceUnavailable'])

function workspaceLaunchError(error) {
  if (error instanceof LaunchError) return error
  if (error instanceof WorkspaceError) {
    const code = WORKSPACE_LAUNCH_CODES.has(error.code) ? error.code : 'workspaceUnavailable'
    return new LaunchError(409, code, error.message || code)
  }
  return new LaunchError(409, 'workspaceUnavailable', String(error?.message || error || 'workspace unavailable'))
}

function launchWorkspaceMeta(workspace, permission) {
  if (!isWritablePermission(permission)) return { mode: 'in-place', owned: false, writable: false, leased: false }
  const view = normalizeWorkspaceView(workspace, { leased: false })
  if (view) return { ...view, writable: true, leased: false }
  return { mode: 'in-place', owned: false, writable: true, leased: false }
}

/** Validate the POST /launch body before touching the monitor or spawning anything. */
export function validateLaunchInput(body, { defaultPermission = 'readonly' } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'invalidBody' }
  const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)) return { error: 'invalidSession' }
  if (body.harness !== 'antigravity' && body.harness !== 'codex') return { error: 'invalidHarness' }
  const model = typeof body.model === 'string' ? body.model.trim() : ''
  if (!model || model.length > 120 || !/^[A-Za-z0-9._:@/-]+$/.test(model)) return { error: 'invalidModel' }
  const effort = typeof body.effort === 'string' ? body.effort.trim().toLowerCase() : ''
  if (!effort || effort.length > 24 || !/^[a-z0-9._-]+$/.test(effort)) return { error: 'invalidEffort' }
  const permission = body.permission === undefined || body.permission === null || body.permission === ''
    ? defaultPermission
    : body.permission
  if (!normalizePermission(permission)) return { error: 'invalidPermission' }
  const prompt = typeof body.prompt === 'string' ? body.prompt : ''
  if (!prompt.trim()) return { error: 'emptyPrompt' }
  if (prompt.length > MAX_PROMPT_CHARS) return { error: 'promptTooLong' }
  return { value: { sessionId, harness: body.harness, model, effort, permission, prompt } }
}

/** Validate the POST /cancel body before looking up a launch record. */
export function validateCancelInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'invalidBody' }
  const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)) return { error: 'invalidSession' }
  const launchId = typeof body.launchId === 'string' ? body.launchId.trim() : ''
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(launchId)) return { error: 'invalidLaunch' }
  return { value: { sessionId, launchId } }
}

function normalizeHarnessOptions(options, fallback) {
  const models = (Array.isArray(options?.models) ? options.models : [])
    .filter((model) => model && typeof model.id === 'string' && model.id)
    .map((model) => {
      const efforts = (Array.isArray(model.efforts) ? model.efforts : [])
        .filter((effort) => effort && typeof effort.id === 'string' && effort.id)
        .map((effort) => ({ id: effort.id, name: typeof effort.name === 'string' && effort.name ? effort.name : effort.id }))
      const defaultEffort = typeof model.defaultEffort === 'string' && efforts.some((effort) => effort.id === model.defaultEffort)
        ? model.defaultEffort
        : (efforts[0]?.id || '')
      return {
        id: model.id,
        name: typeof model.name === 'string' && model.name ? model.name : model.id,
        efforts,
        defaultEffort,
      }
    })
  if (!models.length) return fallback
  const defaultModel = models.some((model) => model.id === options?.defaultModel) ? options.defaultModel : models[0].id
  const preferred = models.find((model) => model.id === defaultModel)
  const defaultEffort = preferred.efforts.some((effort) => effort.id === options?.defaultEffort)
    ? options.defaultEffort
    : (preferred.defaultEffort || '')
  return { models, defaultModel, defaultEffort }
}

const ROUND_SOURCES = new Set(['start', 'continue', 'steer-queue'])

function shortIdFor(run) {
  const textId = String(run.externalId || run.id || '')
  const short = run.harness === 'codex' ? textId.slice(-8) : textId.slice(0, 8)
  return short || '--------'
}

function maskedSessionId(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) return ''
  if (text.length <= 4) return '…' + text.slice(-1)
  if (text.length <= 12) return text.slice(0, 4) + '…' + text.slice(-2)
  return text.slice(0, 8) + '…' + text.slice(-4)
}

function buildControlState(launch, {
  isSessionOwner = false,
  logRun = null,
  pendingApprovalCount = 0,
  pendingQuestionCount = 0,
} = {}) {
  if (!launch) {
    return {
      turnCount: 1,
      queuedCount: 0,
      pendingApprovalCount: 0,
      pendingQuestionCount: 0,
      continuation: { round: 1, source: 'start' },
      recovered: false,
      nativeShortId: maskedSessionId(logRun?.externalId || logRun?.id || ''),
    }
  }
  const turnRaw = launch.turnCount ?? launch.continuation?.round
  const turnCount = Number.isInteger(turnRaw) && turnRaw >= 1 ? Math.min(turnRaw, 1e6) : 1
  const rawSource = launch.continuation?.source || launch.roundSource || 'start'
  const source = ROUND_SOURCES.has(rawSource) ? rawSource : 'start'
  const recovered = launch._hydrated === true
  const queuedCount = !recovered && isSessionOwner && launch.status === 'running' && Array.isArray(launch.pendingInstructions)
    ? launch.pendingInstructions.length
    : 0
  const approvals = !recovered && isSessionOwner && Number.isInteger(pendingApprovalCount) && pendingApprovalCount > 0
    ? pendingApprovalCount
    : 0
  const questions = !recovered && isSessionOwner && Number.isInteger(pendingQuestionCount) && pendingQuestionCount > 0
    ? pendingQuestionCount
    : 0
  const rawNative = launch.externalId || logRun?.externalId || launch.id || ''
  return {
    turnCount,
    queuedCount,
    pendingApprovalCount: approvals,
    pendingQuestionCount: questions,
    continuation: { round: turnCount, source },
    recovered,
    nativeShortId: maskedSessionId(rawNative),
  }
}

function mergedOutputSummary(launch, logRun, isSessionOwner = false) {
  if (!launch) {
    return logRun?.outputSummary && typeof logRun.outputSummary === 'object'
      ? { ...logRun.outputSummary }
      : emptyOutputSummary(false)
  }
  if (launch._hydrated === true || !isSessionOwner) return emptyOutputSummary(false)
  const live = launch.artifacts && typeof launch.artifacts.summary === 'function'
    ? launch.artifacts.summary()
    : null
  if (live && live.total > 0) return live
  if (logRun?.outputSummary && typeof logRun.outputSummary === 'object' && logRun.outputSummary.total > 0) {
    if (!live || live.available !== false) return { ...logRun.outputSummary }
  }
  return live || emptyOutputSummary(false)
}

function findLogRunForLaunch(launch, runs, usedLogRuns, byExternalId = null) {
  if (launch.externalId) {
    if (byExternalId) {
      const bucket = byExternalId.get(launch.harness + '\u0000' + launch.externalId)
      if (bucket) {
        for (let i = 0; i < bucket.length; i += 1) {
          const candidate = bucket[i]
          if (!usedLogRuns.has(candidate)) return candidate
        }
      }
    } else {
      const direct = runs.find((run) => run.harness === launch.harness
        && run.externalId === launch.externalId && !usedLogRuns.has(run))
      if (direct) return direct
    }
  }
  const launchNorm = normalizePrompt(launch.prompt || '')
  for (const run of runs) {
    if (run.harness !== launch.harness || usedLogRuns.has(run)) continue
    if (launch.externalId && run.externalId && run.externalId !== launch.externalId) continue
    if (run.launched) continue
    const runNorm = normalizePrompt(run.title || '')
    if (!promptsMatchNormalized(launchNorm, runNorm)) continue
    if (typeof run.startedAt === 'number' && run.startedAt + 60000 < launch.startedAt) continue
    return run
  }
  return null
}

function contextSignature(context) {
  if (!context || typeof context !== 'object') return ''
  return [context.used ?? '', context.window ?? '', context.percent ?? ''].join(',')
}

function observeLaunchProgress(launch, logRun) {
  const signature = [
    logRun.updatedAt ?? 0, logRun.stepCount ?? 0, logRun.tokens?.total ?? 0, contextSignature(logRun.context),
  ].join('|')
  if (launch.logSignature === signature) return
  launch.logSignature = signature
  const steps = Array.isArray(logRun.steps) ? logRun.steps : []
  const roundStartedAt = typeof launch.roundStartedAt === 'number' && Number.isFinite(launch.roundStartedAt)
    ? launch.roundStartedAt
    : null
  launch.observedSteps = roundStartedAt === null
    ? steps
    : steps.filter((step) => typeof step?.at === 'number' && Number.isFinite(step.at) && step.at >= roundStartedAt - 1000)
  if (typeof logRun.updatedAt === 'number') {
    launch.lastActivityAt = Math.max(launch.lastActivityAt ?? 0, logRun.updatedAt)
  }
}

function refreshLaunchObservations(launches, snapshot) {
  const runs = Array.isArray(snapshot?.runs) ? snapshot.runs : []
  const usedLogRuns = new Set()
  for (const launch of launches) {
    if (!launch) continue
    const logRun = findLogRunForLaunch(launch, runs, usedLogRuns)
    if (!logRun) continue
    usedLogRuns.add(logRun)
    observeLaunchProgress(launch, logRun)
  }
}

function recentStepView(step) {
  return {
    kind: typeof step?.kind === 'string' ? step.kind : '',
    at: typeof step?.at === 'number' && Number.isFinite(step.at) ? step.at : null,
    status: typeof step?.status === 'string' ? step.status : '',
    tools: (Array.isArray(step?.tools) ? step.tools : []).map((tool) => ({
      name: typeof tool?.name === 'string' ? tool.name : '',
      args: typeof tool?.args === 'string' ? tool.args : '',
      status: typeof tool?.status === 'string' ? tool.status : '',
    })),
    text: truncateText(step?.text, 200),
    error: truncateText(step?.error, 200),
  }
}

function formatDuration(ms) {
  const totalSeconds = Math.max(0, Math.round((Number.isFinite(ms) ? ms : 0) / 1000))
  if (totalSeconds < 60) return totalSeconds + ' 秒'
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (minutes < 60) return seconds ? (minutes + ' 分 ' + seconds + ' 秒') : (minutes + ' 分钟')
  const hours = Math.floor(minutes / 60)
  const restMinutes = minutes % 60
  return restMinutes ? (hours + ' 小时 ' + restMinutes + ' 分') : (hours + ' 小时')
}

function warningDescription(warning) {
  if (!warning || typeof warning !== 'object') return '未知警告'
  if (warning.code === 'stalled') {
    return '疑似卡住：已 ' + formatDuration(warning.inactiveMs) + ' 无进展'
  }
  if (warning.code === 'possibleLoop') {
    const tool = warning.tool || '未知工具'
    const count = Number.isFinite(warning.count) ? warning.count : 0
    const args = warning.args ? '（参数：' + truncateText(warning.args, 160) + '）' : ''
    return '疑似死循环：工具 ' + tool + ' 已连续重复 ' + count + ' 次' + args
  }
  return String(warning.code || '未知警告')
}

/** Build the Chinese reminder pushed to the initiating DSH session on new watchdog warnings. */
export function buildWatchdogNotice(run, warnings = [], options = {}) {
  const list = Array.isArray(warnings) ? warnings : []
  const harness = run?.harness || '未知'
  const shortId = shortIdFor(run || {})
  const runId = run?.id || ''
  const model = run?.model || '未知'
  const effort = run?.effort || '未知'
  const cwd = run?.cwd || run?.directory || '未知'
  const autoStopAfterMs = Number.isFinite(options?.warningAutoStopAfterMs)
    ? options.warningAutoStopAfterMs
    : DEFAULT_CONFIG.warningAutoStopAfterMs
  const autoStopAfter = formatDuration(autoStopAfterMs)
  const lines = [
    '[外部运行告警]',
    '请主会话的 AI 助手提醒用户：外部运行出现巡检警告；若用户在 ' + autoStopAfter + '内未回复，系统会自动停止该运行。',
    '- harness：' + harness,
    '- 短 id：' + shortId,
    '- 模型 / 思考强度：' + model + ' / ' + effort,
    '- 工作目录：' + cwd,
    '- runId：' + runId,
    '- 告警：',
  ]
  for (const warning of list) lines.push('  - ' + warningDescription(warning))
  lines.push('请提醒用户及时回应/确认；在 ' + autoStopAfter + '内收到用户回复后不再自动停止，运行继续；用户确认后仍可立即调用 stop_external_agent({ runId: "' + runId + '" }) 或在面板点击停止。')
  return lines.join('\n')
}

/** Safe, model-facing view of one run; never includes controller/promise/timer. */
export function runView(run, { includeFinalText = false } = {}) {
  const view = {
    runId: run.id,
    harness: run.harness,
    status: run.status,
    model: run.model || '',
    effort: run.effort || '',
    directory: run.cwd || '',
    title: truncateText(run.prompt || '', 110),
    startedAt: run.startedAt ?? 0,
    updatedAt: run.updatedAt ?? run.startedAt ?? 0,
  }
  if (run.externalId) view.externalId = run.externalId
  if ((run.turnCount || 1) > 1) view.turnCount = run.turnCount
  if (run.workspace) {
    const workspace = normalizeWorkspaceView(run.workspace, { leased: run.workspace.leased === true })
    if (workspace) view.workspace = workspace
    if (workspace?.owned) view.cleanupHint = 'Preview cleanup with ' + CLEANUP_WORKSPACE_TOOL_NAME + '({ runId: "' + run.id + '" }). Removal keeps the branch.'
  }
  if (run.status === 'done') {
    const finalText = typeof run.finalText === 'string' ? run.finalText : ''
    const summary = typeof run.summary === 'string' && run.summary ? run.summary : clipSummary(finalText)
    view.summary = summary
    if (includeFinalText) view.finalText = finalText
  } else if (run.status === 'failed' || run.status === 'interrupted') {
    view.errorCode = run.errorCode || ''
    view.error = run.error || ''
    view.errorDetail = run.errorDetail || ''
  }
  return view
}

function ledgerRunSnapshot(run) {
  const id = run.id
  const turnCount = Number.isInteger(run.turnCount) && run.turnCount >= 1 ? run.turnCount : 1
  const startedAt = Number.isFinite(run.startedAt) ? run.startedAt : 0
  const updatedAt = Math.max(startedAt, Number.isFinite(run.updatedAt) ? run.updatedAt : startedAt)
  let status = run.status
  let errorCode = run.errorCode || ''
  let error = run.error || ''
  let errorDetail = run.errorDetail || ''
  if (run._hostInterrupted && status !== 'running') {
    status = 'interrupted'
    errorCode = INTERRUPTED_ERROR_CODE
    error = INTERRUPTED_ERROR
    errorDetail = ''
  } else if (status === 'running') {
    errorCode = ''
    error = ''
    errorDetail = ''
  } else if (!['done', 'failed', 'interrupted'].includes(status)) {
    status = 'failed'
    errorCode = errorCode || 'unknown'
    error = ERROR_TEXT[errorCode] || ERROR_TEXT.unknown
    errorDetail = ''
  }
  const record = {
    id,
    sessionId: run.sessionId,
    harness: run.harness,
    model: typeof run.model === 'string' ? run.model.slice(0, 120) : '',
    modelFamily: typeof run.modelFamily === 'string' ? run.modelFamily.slice(0, 120) : '',
    effort: typeof run.effort === 'string' ? run.effort.slice(0, 24) : '',
    permission: normalizePermission(run.permission) || 'readonly',
    cwd: typeof run.cwd === 'string' ? run.cwd.slice(0, 1024) : '',
    externalId: typeof run.externalId === 'string' ? run.externalId.slice(0, 256) : '',
    startedAt,
    updatedAt,
    turnCount,
    status,
    errorCode: status === 'done' ? '' : String(errorCode).slice(0, 64),
    error: status === 'done' ? '' : String(error).slice(0, MAX_LEDGER_ERROR_CHARS),
    errorDetail: status === 'failed' || status === 'interrupted' ? String(errorDetail).slice(0, MAX_LEDGER_ERROR_CHARS) : '',
    summary: status === 'done'
      ? clipSummary(
        typeof run.finalText === 'string' && run.finalText
          ? run.finalText
          : (typeof run.summary === 'string' ? run.summary : ''),
        MAX_LEDGER_SUMMARY_CHARS,
      )
      : '',
    title: truncateText(typeof run.prompt === 'string' && run.prompt ? run.prompt : (run.title || ''), MAX_LEDGER_TITLE_CHARS),
    continuation: {
      rootRunId: run.continuation?.rootRunId || id,
      round: run.continuation?.round || turnCount,
      source: run.continuation?.source || run.roundSource || 'start',
      startedAt: run.continuation?.startedAt ?? run.roundStartedAt ?? startedAt,
    },
  }
  if (run.subagentSnapshot && typeof run.subagentSnapshot === 'object') {
    record.subagentSnapshot = normalizeSubagentSettings(run.subagentSnapshot)
  }
  if (typeof run.autoCompactThresholdTokens === 'number' && Number.isFinite(run.autoCompactThresholdTokens)) {
    record.autoCompactThresholdTokens = Math.round(run.autoCompactThresholdTokens)
  }
  if (run.workspace) {
    const workspace = normalizeWorkspaceView(run.workspace, { leased: false })
    if (workspace) record.workspace = workspace
  }
  return record
}

/** Build the Chinese notice pushed to the initiating session when background runs finish. */
export function buildCompletionNotice(runs = []) {
  const list = (Array.isArray(runs) ? runs : [runs]).filter(Boolean)
  if (!list.length) return ''
  const lines = ['[外部运行完成]' + (list.length > 1 ? '（' + list.length + ' 个后台运行）' : '')]
  lines.push('这是插件自动发出的后台运行完成通知，不是用户回复。请主会话的 AI 助手向用户汇报以下结果。')
  list.forEach((run, index) => {
    const view = runView(run)
    lines.push('')
    lines.push('运行 ' + (index + 1) + '：')
    lines.push('- 状态：' + (run.status === 'done' ? 'done（完成）' : 'failed（失败）'))
    lines.push('- harness：' + (run.harness || '未知'))
    lines.push('- 短 id：' + shortIdFor(run))
    lines.push('- runId：' + run.id)
    lines.push('- 模型 / 思考强度：' + (run.model || '未知') + ' / ' + (run.effort || '未知'))
    lines.push('- 工作目录：' + (run.cwd || run.directory || '未知'))
    if (view.workspace?.mode === 'worktree' && view.workspace.owned) {
      lines.push('- 托管工作区：插件创建的隔离 worktree（分支 ' + (view.workspace.branch || '未知') + '）；运行结束后不会自动删除。确认工作区干净且无活动写入后，可调用 ' + CLEANUP_WORKSPACE_TOOL_NAME + '({ runId: "' + run.id + '" }) 预览并按需清理，分支会保留')
    } else if (view.workspace?.degraded === 'notGit') {
      lines.push('- 工作区模式：原地租约运行（auto 已降级：会话目录不在 Git 工作树内；插件未创建 worktree 或副本）')
    }
    lines.push('- 任务：' + (view.title || '（无）'))
    if (run.status === 'done') {
      lines.push('- 最终回答摘要：' + (view.summary ? '\n' + view.summary : '（无文本回答）'))
    } else {
      lines.push('- 错误码：' + (run.errorCode || '未知'))
      lines.push('- 错误：' + (run.error || '未知'))
      lines.push('- 错误详情：' + (run.errorDetail ? '\n' + clipSummary(run.errorDetail, 500) : '（无）'))
    }
  })
  const ids = list.map((run) => run.id).filter(Boolean)
  lines.push('')
  lines.push('完整结果可调用 wait_external_agent({ runIds: ' + JSON.stringify(ids) + ' }) 或 list_external_agent_runs 查看。')
  return lines.join('\n')
}

const ATTENTION_TYPES = new Set(['completion', 'watchdog', 'interaction'])
const ATTENTION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/
const MAX_ATTENTION_RUN_IDS = 32

/** Synchronous yield hint on a flagged steer ack or a thenable tagged by the production notifier; unflagged/legacy results are false. */
function hasYieldableNotificationHint(value) {
  if (!value || (typeof value !== 'object' && typeof value !== 'function')) return false
  try { return value.yieldable === true } catch { return false }
}

/** Bounded, content-free description of a notice accepted by the session's live Agent (never includes message text or secrets). */
function normalizeAttentionEvent(raw) {
  if (!raw || typeof raw !== 'object' || !ATTENTION_TYPES.has(raw.type)) return null
  const idOf = (value) => (typeof value === 'string' && ATTENTION_ID_RE.test(value) ? value : '')
  const ids = []
  const push = (value) => {
    const id = idOf(value)
    if (id && !ids.includes(id) && ids.length < MAX_ATTENTION_RUN_IDS) ids.push(id)
  }
  if (raw.type === 'completion' && Array.isArray(raw.runIds)) for (const value of raw.runIds) push(value)
  push(raw.runId)
  const event = { type: raw.type }
  if (ids.length) {
    event.runId = ids[0]
    if (raw.type === 'completion') event.runIds = Object.freeze(ids)
  }
  if (raw.type === 'interaction') {
    const requestId = idOf(raw.requestId)
    if (requestId) event.requestId = requestId
  }
  return Object.freeze(event)
}

/** Launcher-only runs have no log to prove progress, so warn at twice the normal threshold. */
export const UNOBSERVABLE_STALL_FACTOR = 2

/** A running tool in the last tool-bearing step extends the stall threshold to at least this long. */
export const IN_FLIGHT_STALL_WARN_MS = 15 * 60 * 1000

function hasInFlightTool(steps) {
  const list = Array.isArray(steps) ? steps : []
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const tools = Array.isArray(list[index]?.tools) ? list[index].tools : []
    if (tools.length === 0) continue
    return tools.some((tool) => tool?.status === 'running')
  }
  return false
}

function effectiveStallThreshold({ steps = [], observable = true, stallWarnAfterMs = DEFAULT_CONFIG.stallWarnAfterMs } = {}) {
  const base = stallWarnAfterMs * (observable ? 1 : UNOBSERVABLE_STALL_FACTOR)
  return hasInFlightTool(steps) ? Math.max(base, IN_FLIGHT_STALL_WARN_MS) : base
}

/** Detect when the recent steps end with consecutive repeated tool calls (same name and args). */
export function detectToolLoop(steps, threshold = DEFAULT_CONFIG.loopWarnRepeats) {
  const limit = Number.isFinite(threshold) ? Math.max(2, Math.round(threshold)) : DEFAULT_CONFIG.loopWarnRepeats
  let previous = null
  let count = 0
  let last = null
  for (const step of Array.isArray(steps) ? steps : []) {
    const tools = Array.isArray(step?.tools) ? step.tools : []
    for (const tool of tools) {
      const name = typeof tool?.name === 'string' ? tool.name : ''
      if (!name) continue
      const args = typeof tool?.args === 'string' ? tool.args : ''
      const key = name + '\u0000' + args
      if (key === previous) count += 1
      else {
        previous = key
        count = 1
      }
      last = { tool: name, args, count }
    }
  }
  return last && last.count >= limit ? last : null
}

/** Evaluate read-only run warnings; never changes status or cancels anything. */
export function evaluateRunWarnings({
  status,
  steps = [],
  now = Date.now(),
  lastProgressAt = null,
  observable = true,
  stallWarnAfterMs = DEFAULT_CONFIG.stallWarnAfterMs,
  loopWarnRepeats = DEFAULT_CONFIG.loopWarnRepeats,
} = {}) {
  if (status !== 'running') return []
  const warnings = []
  if (typeof lastProgressAt === 'number' && Number.isFinite(lastProgressAt)) {
    const threshold = effectiveStallThreshold({ steps, observable, stallWarnAfterMs })
    const inactiveMs = Math.max(0, now - lastProgressAt)
    if (inactiveMs > threshold) warnings.push({ code: 'stalled', inactiveMs })
  }
  const loop = detectToolLoop(steps, loopWarnRepeats)
  if (loop) warnings.push({ code: 'possibleLoop', tool: loop.tool, args: loop.args, count: loop.count })
  return warnings
}

/** Pick the run context: launcher-provided ACP context wins for Antigravity; otherwise log context. */
function mergedRunContext(launch, logRun) {
  const live = launch?.context && typeof launch.context === 'object' ? launch.context : null
  const logged = logRun?.context && typeof logRun.context === 'object' ? logRun.context : null
  if (launch?.harness === 'antigravity' && live) return { ...live }
  if (logged) return { ...logged }
  return live ? { ...live } : null
}

/** Clone a run view for API output; underscore-prefixed monitor/launcher internals are never public. */
function cloneStateRun(run) {
  const clone = { ...run }
  delete clone.followUps
  if (typeof clone.taskText !== 'string' || !clone.taskText.trim()) {
    delete clone.taskText
    delete clone.taskTextTruncated
  } else if (clone.taskText.length > MAX_PROMPT_CHARS) {
    Object.assign(clone, taskTextFields(clone.taskText))
  }
  for (const key of Object.keys(clone)) {
    if (key.startsWith('_')) delete clone[key]
  }
  if (clone.workspace && typeof clone.workspace === 'object') clone.workspace = { ...clone.workspace }
  if (clone.control && typeof clone.control === 'object') {
    clone.control = {
      ...clone.control,
      ...(clone.control.continuation && typeof clone.control.continuation === 'object'
        ? { continuation: { ...clone.control.continuation } }
        : {}),
    }
  }
  if (clone.outputSummary && typeof clone.outputSummary === 'object') {
    clone.outputSummary = { ...clone.outputSummary }
  }
  delete clone.artifacts
  return clone
}

function beginFollowUp(run, prompt) {
  run.turnPrompt = prompt
  run.turnCount = (run.turnCount || 1) + 1
  // Keep only started turns in memory. The original prompt stays separate.
  const prompts = run._followUps ??= []
  prompts.push({ turn: run.turnCount, ...taskTextFields(prompt) })
  if (prompts.length > 32) prompts.shift()
}

/** Merge in-memory launch records into a monitor snapshot, deduping against parsed log runs. */
export function mergeLauncherRuns(snapshot, launches, sessionId, now = Date.now(), options = {}) {
  const stallWarnAfterMs = Number.isFinite(options.stallWarnAfterMs)
    ? options.stallWarnAfterMs
    : DEFAULT_CONFIG.stallWarnAfterMs
  const loopWarnRepeats = Number.isFinite(options.loopWarnRepeats)
    ? options.loopWarnRepeats
    : DEFAULT_CONFIG.loopWarnRepeats
  // Clone each view so one merged snapshot can never leak session flags into another request.
  const list = Array.isArray(snapshot.runs) ? snapshot.runs.map(cloneStateRun) : []
  const cutoff = now - ((snapshot.limits?.lookbackHours ?? 24) * 3600000)
  const usedLogRuns = new Set()
  const launchMeta = new Map()
  let byExternalId = null
  if (launches.length > 0 && list.length > 0) {
    byExternalId = new Map()
    for (let i = 0; i < list.length; i += 1) {
      const run = list[i]
      if (!run.externalId) continue
      const key = run.harness + '\u0000' + run.externalId
      let bucket = byExternalId.get(key)
      if (!bucket) {
        bucket = []
        byExternalId.set(key, bucket)
      }
      bucket.push(run)
    }
  }
  let matchedCount = snapshot.session?.matchedCount ?? 0
  let synthesized = 0
  for (const launch of launches) {
    if (!launch || (launch.status !== 'running' && launch.status !== 'done' && launch.status !== 'failed' && launch.status !== 'interrupted')) continue
    // Hydrated ledger history stays readable through /state regardless of the live monitor lookback window.
    if (launch.status !== 'running' && !launch._hydrated && (launch.updatedAt ?? launch.startedAt ?? 0) < cutoff) continue
    const logRun = findLogRunForLaunch(launch, list, usedLogRuns, byExternalId)
    const isOwner = Boolean(sessionId) && launch.sessionId === sessionId
    const task = isOwner && !launch._hydrated && !launch._promptIsTitle
      ? taskTextFields(launch.prompt) : {}
    if (isOwner && launch._followUps?.length) {
      task.followUps = launch._followUps.map(item => ({ ...item }))
    }
    if (logRun) {
      usedLogRuns.add(logRun)
      logRun.key = launch.key || ('launch:' + launch.id)
      if (launch.sessionId === sessionId && !logRun.matched) {
        logRun.matched = true
        logRun.matchedTool = launch.harness
        matchedCount += 1
      }
      if (launch.workspace) {
        const workspace = normalizeWorkspaceView(launch.workspace, { leased: launch.workspace.leased === true })
        if (workspace) logRun.workspace = workspace
      }
      if (!logRun.model) logRun.model = launch.model || ''
      if (!logRun.modelFamily) logRun.modelFamily = launch.modelFamily || launch.model || ''
      if (!logRun.effort) logRun.effort = launch.effort || ''
      if (!logRun.summary && (launch.finalText || launch.summary)) {
        logRun.summary = launch.status === 'done'
          ? (typeof launch.summary === 'string' && launch.summary ? launch.summary : clipSummary(launch.finalText || ''))
          : ''
      }
      logRun.context = mergedRunContext(launch, logRun)
      logRun.launched = true
      logRun.status = launch.status
      if (launch.status === 'running' && launch.sessionId === sessionId) {
        logRun.launchId = launch.id
        logRun.cancellable = true
      } else {
        delete logRun.launchId
        delete logRun.cancellable
      }
      if (launch.errorCode) {
        logRun.errorCode = launch.errorCode
        if (launch.error) logRun.error = launch.error
      }
      // Only the owner can see the launch prompt or a log fallback for this launch.
      if (!isOwner || task.taskText) {
        delete logRun.taskText
        delete logRun.taskTextTruncated
      }
      if (task.taskText) {
        logRun.title = truncateText(launch.prompt, 110)
      }
      Object.assign(logRun, task)
      logRun.control = buildControlState(launch, {
        isSessionOwner: isOwner,
        logRun,
      })
      logRun.outputSummary = mergedOutputSummary(launch, logRun, isOwner)
      observeLaunchProgress(launch, logRun)
      launchMeta.set(logRun.key, { launch, observable: true })
      continue
    }
    const matched = isOwner
    if (matched) matchedCount += 1
    const runKey = launch.key || ('launch:' + launch.id)
    list.push({
      key: runKey,
      harness: launch.harness,
      status: launch.status,
      model: launch.model || '',
      modelFamily: launch.modelFamily || launch.model || '',
      effort: launch.effort || '',
      startedAt: launch.startedAt ?? now,
      updatedAt: launch.status === 'running' ? Math.max(launch.updatedAt ?? now, now) : (launch.updatedAt ?? launch.startedAt ?? now),
      title: truncateText(launch.prompt || launch.title || '', 110),
      ...task,
      summary: launch.status === 'done'
        ? (typeof launch.summary === 'string' && launch.summary ? launch.summary : clipSummary(launch.finalText || ''))
        : '',
      lastStep: null,
      steps: [],
      tokens: { input: 0, cacheRead: 0, output: 0, total: 0 },
      context: launch.context ? { ...launch.context } : null,
      error: launch.status === 'failed' || launch.status === 'interrupted'
        ? (launch.error || ERROR_TEXT[launch.errorCode] || (launch.status === 'interrupted' ? INTERRUPTED_ERROR : ERROR_TEXT.unknown))
        : '',
      errorCode: launch.errorCode || '',
      stepCount: 0,
      externalId: launch.externalId || launch.id || '',
      shortId: shortIdFor(launch),
      matched,
      matchedTool: matched ? launch.harness : null,
      launched: true,
      permission: launch.permission,
      control: buildControlState(launch, { isSessionOwner: matched }),
      outputSummary: mergedOutputSummary(launch, null, matched),
      ...(launch.workspace
        ? { workspace: normalizeWorkspaceView(launch.workspace, { leased: launch.workspace.leased === true }) }
        : {}),
      ...(launch.status === 'running' && matched ? { launchId: launch.id, cancellable: true } : {}),
    })
    launchMeta.set(runKey, { launch, observable: false })
    synthesized += 1
  }
  for (const run of list) {
    let warnings = []
    if (run.status === 'running') {
      const meta = launchMeta.get(run.key)
      if (meta?.launch) {
        const launch = meta.launch
        const lastProgressAt = meta.observable
          ? Math.max(run.updatedAt ?? run.startedAt ?? 0, launch.lastActivityAt ?? launch.startedAt ?? 0)
          : (launch.lastActivityAt ?? launch.startedAt ?? launch.updatedAt ?? run.startedAt ?? now)
        warnings = evaluateRunWarnings({
          status: run.status,
          steps: Array.isArray(launch.observedSteps) ? launch.observedSteps : run.steps,
          now,
          lastProgressAt,
          observable: meta.observable,
          stallWarnAfterMs,
          loopWarnRepeats,
        })
      } else {
        warnings = evaluateRunWarnings({
          status: run.status,
          steps: run.steps,
          now,
          lastProgressAt: run.updatedAt ?? run.startedAt ?? null,
          observable: true,
          stallWarnAfterMs,
          loopWarnRepeats,
        })
      }
    }
    run.warnings = warnings
    if (!run.control || !run.outputSummary) {
      const meta = launchMeta.get(run.key)
      const isOwner = Boolean(meta?.launch && sessionId && meta.launch.sessionId === sessionId)
      if (!run.control) {
        run.control = buildControlState(meta?.launch || null, {
          isSessionOwner: isOwner,
          logRun: run,
        })
      }
      if (!run.outputSummary) {
        run.outputSummary = mergedOutputSummary(meta?.launch || null, run, isOwner)
      }
    }
  }
  const sorted = list.sort((left, right) => (Number(right.matched) - Number(left.matched))
    || ((right.updatedAt ?? 0) - (left.updatedAt ?? 0)))
  const maxRuns = snapshot.limits?.maxRuns ?? sorted.length
  const limited = sorted.slice(0, maxRuns)
  return {
    ...snapshot,
    runs: limited,
    session: snapshot.session ? { ...snapshot.session, matchedCount } : snapshot.session,
    totalRecent: (snapshot.totalRecent ?? list.length - synthesized) + synthesized,
  }
}

/**
 * Stable identity of one external-agent conversation: the same harness plus the same native
 * external session id. A run without an external id falls back to its own id so it cannot be
 * folded into another conversation.
 */
export function conversationIdForRun(run) {
  const harness = typeof run?.harness === 'string' && run.harness ? run.harness : 'unknown'
  const externalId = typeof run?.externalId === 'string' ? run.externalId : ''
  const standalone = (typeof run?.id === 'string' && run.id) || (typeof run?.key === 'string' && run.key) || ''
  const anchor = externalId || standalone
  return anchor ? harness + ':' + anchor : ''
}

export class Launcher {
  constructor({
    monitor,
    config = {},
    logger = null,
    now = () => Date.now(),
    probe = {},
    runners = {},
    defaultsStore = null,
    timers = {},
    notify = null,
    notifyCompletion = null,
    notifyInteraction = null,
    store = null,
    sessionEventsReader = null,
    sessionInboxReader = null,
    workspaces = null,
  } = {}) {
    this.monitor = monitor
    this.config = normalizeConfig(config)
    this.logger = logger
    this.now = now
    this.notify = typeof notify === 'function' ? notify : null
    this.notifyCompletion = typeof notifyCompletion === 'function' ? notifyCompletion : null
    this.notifyInteraction = typeof notifyInteraction === 'function' ? notifyInteraction : null
    this.runs = new Map()
    this.interactions = new InteractionBroker({ now: this.now })
    this.interactionDeliveries = new Map()
    this.pendingCompletions = new Map()
    // Runtime-only notice handoffs: session-scoped sequence plus active blocking-wait listeners.
    this.attentionSeq = 0
    this.lastAttention = new Map()
    this.attentionWaiters = new Set()
    // Runtime-only: outbox entry -> delivered messageId already reported as attention, so confirmation cannot yield twice.
    this.attentionNotified = new WeakMap()
    // Runtime-only: outbox entry -> current-runtime dispatch marker { messageId, yieldable, awaiting, confirmationPending }.
    this.outboxRuntimeDispatches = new WeakMap()
    this.timers = {
      setInterval: timers.setInterval || setInterval,
      clearInterval: timers.clearInterval || clearInterval,
      setTimeout: timers.setTimeout || setTimeout,
      clearTimeout: timers.clearTimeout || clearTimeout,
    }
    this.watchdogTimer = null
    this.diagnostics = []
    this.revision = 1
    this.optionsCache = { value: null, at: 0, promise: null }
    this.probeControls = new Set()
    this.stopping = false
    this.probeActions = {
      antigravity: probe.antigravity || probeAntigravity,
      codex: probe.codex || probeCodex,
    }
    this.defaultsStore = defaultsStore
    this.runActions = {
      antigravity: runners.antigravity || runAntigravity,
      codex: runners.codex || runCodex,
    }
    this.store = store && typeof store.load === 'function' && typeof store.save === 'function' ? store : null
    this.outboxEnabled = Boolean(this.store)
    this.outbox = new Map()
    this.outboxTimers = new Map()
    // Runtime-only attempt tracking: key -> monotonic attempt token (never persisted).
    this.outboxInFlight = new Map()
    this.outboxAttemptTokens = new Map()
    this.outboxAttemptSeq = 0
    this.persistenceDisabled = false
    this.sessionEventsReader = typeof sessionEventsReader === 'function' ? sessionEventsReader : null
    // With a live-inbox reader, a persisted completion messageId may already sit in DSH's restored durable inbox.
    this.sessionInboxReader = typeof sessionInboxReader === 'function' ? sessionInboxReader : null
    this.outboxInboxAware = Boolean(this.sessionInboxReader)
    // One plugin-owned workspace/lease manager shared with the tools; omitted embedded harnesses keep legacy no-op behavior.
    this.workspaces = workspaces && typeof workspaces === 'object' ? workspaces : null
    if (this.store) this.hydrateFromLedger()
  }

  diag(message) {
    const text = String(message)
    this.diagnostics.push(text)
    if (this.diagnostics.length > 20) this.diagnostics.shift()
    try {
      this.logger?.warn?.(text)
    } catch {
      // logging must not break launches
    }
  }

  /** Current notice-handoff sequence for a session; waits capture it to ignore notices accepted before they started. */
  attentionSequence(sessionId) {
    return typeof sessionId === 'string' && sessionId ? (this.lastAttention.get(sessionId)?.seq || 0) : 0
  }

  /** Record that a live session accepted one notice and wake every active blocking wait for that session once. */
  emitAttention(raw) {
    if (this.stopping) return false
    const sessionId = typeof raw?.sessionId === 'string' ? raw.sessionId : ''
    const event = normalizeAttentionEvent(raw)
    if (!sessionId || !event) return false
    const seq = ++this.attentionSeq
    this.lastAttention.set(sessionId, { seq, event })
    for (const waiter of [...this.attentionWaiters]) {
      if (waiter.sessionId !== sessionId) continue
      this.attentionWaiters.delete(waiter)
      try {
        waiter.onAttention(event)
      } catch (error) {
        this.diag('attention waiter: ' + String(error?.message ?? error).replace(/[\r\n]+/g, ' ').slice(0, 160))
      }
    }
    return true
  }

  /** Subscribe a waiting call to notices handed to the same session; returns an idempotent unregister function. */
  addAttentionWaiter(sessionId, baselineSeq, onAttention, onCancel = null) {
    if (this.stopping || typeof sessionId !== 'string' || !sessionId || typeof onAttention !== 'function') return () => {}
    const latest = this.lastAttention.get(sessionId)
    if (latest && latest.seq > baselineSeq) {
      try {
        onAttention(latest.event)
      } catch (error) {
        this.diag('attention waiter: ' + String(error?.message ?? error).replace(/[\r\n]+/g, ' ').slice(0, 160))
      }
      return () => {}
    }
    const waiter = {
      sessionId,
      baselineSeq,
      onAttention,
      onCancel: typeof onCancel === 'function' ? onCancel : null,
    }
    this.attentionWaiters.add(waiter)
    return () => { this.attentionWaiters.delete(waiter) }
  }

  /** Wake and detach every active notice waiter during launcher disposal without reporting a notice. */
  cancelAttentionWaiters() {
    const waiters = [...this.attentionWaiters]
    this.attentionWaiters.clear()
    for (const waiter of waiters) {
      try {
        waiter.onCancel?.()
      } catch (error) {
        this.diag('attention waiter: ' + String(error?.message ?? error).replace(/[\r\n]+/g, ' ').slice(0, 160))
      }
    }
  }

  /**
   * Emit attention only after a yieldable next-step steer handoff (flagged ack, or a live
   * confirmation of a current-runtime steer dispatch that beat its async ack). One event per messageId.
   */
  emitOutboxAttention(entry, notice) {
    if (!entry || !notice) return false
    const messageId = typeof entry.messageId === 'string' ? entry.messageId : ''
    if (messageId && this.attentionNotified.get(entry) === messageId) return false
    let emitted = false
    if (entry.type === 'completion') {
      const runIds = (Array.isArray(notice.runs) ? notice.runs : []).map((run) => run?.id)
      emitted = this.emitAttention({ type: 'completion', sessionId: entry.sessionId, runIds })
    } else if (entry.type === 'watchdog') {
      emitted = this.emitAttention({ type: 'watchdog', sessionId: entry.sessionId, runId: notice.run?.id || entry.runId })
    } else if (entry.type === 'interaction') {
      emitted = this.emitAttention({
        type: 'interaction',
        sessionId: entry.sessionId,
        runId: notice.run?.id || entry.runId,
        requestId: notice.request?.requestId || entry.requestId,
      })
    }
    if (emitted && messageId) this.attentionNotified.set(entry, messageId)
    return emitted
  }

  /** Synchronously snapshot bounded run metadata and outbox metadata into the plugin-owned store. */
  persistLedger() {
    if (!this.store || this.persistenceDisabled) return false
    try {
      if (this.outbox.size > 0) {
        const trimmed = trimOutbox([...this.outbox.values()])
        if (trimmed.length !== this.outbox.size) {
          this.outbox = new Map(trimmed.map((entry) => [entry.key, entry]))
        }
      }
      const now = this.now()
      this.store.save({
        schemaVersion: LEDGER_SCHEMA_VERSION,
        updatedAt: now,
        runs: [...this.runs.values()].map(ledgerRunSnapshot),
        outbox: [...this.outbox.values()],
      })
      return true
    } catch (error) {
      if (this.store?.readOnly === true) this.persistenceDisabled = true
      this.diag('ledger write: ' + String(error?.message ?? error).replace(/[\r\n]+/g, ' ').slice(0, 200))
      return false
    }
  }

  /** Build an in-memory run record from persisted history; hydrated runs never execute, arm timers or notify. */
  createHydratedRun(record, now = this.now()) {
    const status = record.status === 'running' ? 'interrupted' : record.status
    const id = record.id
    const turnCount = Number.isInteger(record.turnCount) && record.turnCount >= 1 ? record.turnCount : 1
    const startedAt = Number.isFinite(record.startedAt) ? record.startedAt : now
    const updatedAt = Number.isFinite(record.updatedAt) ? record.updatedAt : startedAt
    const continuation = record.continuation && typeof record.continuation === 'object'
      ? { ...record.continuation }
      : { rootRunId: id, round: turnCount, source: 'start', startedAt }
    const run = {
      id,
      key: 'launch:' + id,
      sessionId: record.sessionId,
      harness: record.harness,
      model: record.model || '',
      modelFamily: record.modelFamily || record.model || '',
      effort: record.effort || '',
      permission: normalizePermission(record.permission) || 'readonly',
      prompt: record.title || '',
      // Continuation clears _hydrated, but cannot reconstruct the initial task.
      _promptIsTitle: true,
      turnPrompt: '',
      cwd: record.cwd || '',
      status,
      errorCode: status === 'done' ? '' : (record.errorCode || (status === 'interrupted' ? INTERRUPTED_ERROR_CODE : '')),
      error: status === 'done' ? '' : (record.error || (status === 'interrupted' ? INTERRUPTED_ERROR : '')),
      errorDetail: status === 'failed' || status === 'interrupted' ? (record.errorDetail || '') : '',
      result: null,
      finalText: '',
      summary: status === 'done' ? (record.summary || '') : '',
      externalId: record.externalId || '',
      startedAt,
      updatedAt,
      lastActivityAt: updatedAt,
      warnings: [],
      context: null,
      observedSteps: [],
      logSignature: '',
      roundStartedAt: null,
      notifiedWarningCodes: new Set(),
      pendingWarningCodes: new Set(),
      warningEpisodeSince: null,
      lastUserResponseAt: null,
      warningAutoStopTimer: null,
      warningAutoStopCanceled: false,
      controller: new AbortController(),
      timer: null,
      unlinkSignal: null,
      settled: true,
      background: false,
      suppressCompletion: true,
      completionNotified: true,
      turnCount,
      generation: 1,
      interactionGeneration: 0,
      pendingInstructions: [],
      activeControl: null,
      steerInFlight: new Set(),
      steerSerial: Promise.resolve(),
      steerGates: new Set(),
      steerSeq: 0,
      inFlightRound: null,
      settlementSnapshots: new Map(),
      roundSource: continuation.source || 'start',
      continuation,
      artifacts: null,
      _hydrated: true,
    }
    if (record.subagentSnapshot && typeof record.subagentSnapshot === 'object') {
      run.subagentSnapshot = normalizeSubagentSettings(record.subagentSnapshot)
    }
    if (typeof record.autoCompactThresholdTokens === 'number' && Number.isFinite(record.autoCompactThresholdTokens)) {
      run.autoCompactThresholdTokens = record.autoCompactThresholdTokens
    }
    if (record.workspace) {
      const workspace = normalizeWorkspaceView(record.workspace, { leased: false })
      if (workspace) run.workspace = { ...workspace, leased: false }
    }
    let resolveSettled
    run.promise = new Promise((resolve) => { resolveSettled = resolve })
    run.resolveSettled = resolveSettled
    resolveSettled(run)
    return run
  }

  hydrateFromLedger() {
    let loaded
    try {
      loaded = this.store.load()
    } catch (error) {
      this.persistenceDisabled = true
      this.diag('ledger load: ' + String(error?.message ?? error).replace(/[\r\n]+/g, ' ').slice(0, 200))
      return
    }
    if (this.store.readOnly === true) this.persistenceDisabled = true
    const now = this.now()
    let state
    try {
      state = normalizeLedgerState(loaded, { now, onLoad: true })
    } catch (error) {
      this.diag('ledger normalize: ' + String(error?.message ?? error).replace(/[\r\n]+/g, ' ').slice(0, 200))
      state = { runs: [], outbox: [] }
    }
    let hydratedCount = 0
    for (const record of state.runs || []) {
      if (!record || this.runs.has(record.id)) continue
      this.runs.set(record.id, this.createHydratedRun(record, now))
      hydratedCount += 1
    }
    if (hydratedCount > 0) this.revision += 1
    let changed = false
    for (const entry of state.outbox || []) {
      if (!entry || !entry.key) continue
      const current = { ...entry }
      if (current.status === 'pending' || current.status === 'sent') {
        if (current.type === 'watchdog' || current.type === 'interaction') {
          // Broker requests and warning episodes are intentionally memory-only; never deliver stale reminders.
          current.status = 'superseded'
          current.reason = 'reloaded'
          current.updatedAt = now
          current.nextAttemptAt = 0
          current.messageId = ''
          current.lastError = ''
          changed = true
        } else if (current.type === 'completion') {
          if (this.outboxInboxAware && current.messageId) {
            // An id recorded before a crash may already be in DSH's durable inbox; wait for reconciliation instead of resending.
            if (current.status !== 'sent') {
              current.status = 'sent'
              current.lastError = 'unconfirmed_on_reload'
              current.updatedAt = now
              changed = true
            }
            if (current.nextAttemptAt !== 0) {
              current.nextAttemptAt = 0
              changed = true
            }
          } else {
            if (current.status === 'sent') {
              current.status = 'pending'
              current.lastError = 'unconfirmed_on_reload'
              current.updatedAt = now
              changed = true
            }
            if (!(current.nextAttemptAt <= now)) {
              current.nextAttemptAt = now
              changed = true
            }
          }
        }
      }
      this.outbox.set(current.key, current)
    }
    if (!this.persistenceDisabled && (changed || state.runs.length > 0 || this.outbox.size > 0)) this.persistLedger()
  }

  activeOutboxRunIds() {
    const ids = new Set()
    for (const entry of this.outbox.values()) {
      if (entry.status !== 'pending' && entry.status !== 'sent') continue
      if (entry.runId) ids.add(entry.runId)
      if (Array.isArray(entry.runIds)) for (const id of entry.runIds) ids.add(id)
    }
    return ids
  }

  runHasActiveOutbox(runId) {
    if (!runId || this.outbox.size === 0) return false
    for (const entry of this.outbox.values()) {
      if (entry.status !== 'pending' && entry.status !== 'sent') continue
      if (entry.runId === runId) return true
      if (Array.isArray(entry.runIds) && entry.runIds.includes(runId)) return true
    }
    return false
  }

  clearOutboxTimer(key) {
    const timer = this.outboxTimers.get(key)
    if (timer === undefined) return
    this.outboxTimers.delete(key)
    try { this.timers.clearTimeout(timer) } catch { /* timer already fired */ }
  }

  invalidateOutboxAttempt(entry) {
    if (!entry || typeof entry.key !== 'string') return
    this.outboxAttemptTokens.delete(entry.key)
    this.outboxInFlight.delete(entry.key)
  }

  isOutboxAttemptCurrent(entry, token) {
    if (!entry || token === undefined || token === null) return false
    if (this.outbox.get(entry.key) !== entry) return false
    if (this.outboxAttemptTokens.get(entry.key) !== token) return false
    if (this.outboxInFlight.get(entry.key) !== token) return false
    return true
  }

  markOutboxSuperseded(entry, reason) {
    if (!entry || (entry.status !== 'pending' && entry.status !== 'sent')) return false
    this.invalidateOutboxAttempt(entry)
    entry.status = 'superseded'
    entry.reason = String(reason || 'superseded').slice(0, 64)
    entry.updatedAt = this.now()
    entry.nextAttemptAt = 0
    entry.messageId = ''
    entry.lastError = ''
    this.clearOutboxTimer(entry.key)
    return true
  }

  supersedeOutbox(match, reason, { persist = true } = {}) {
    if (!this.outboxEnabled || this.outbox.size === 0) return 0
    let changed = 0
    for (const entry of this.outbox.values()) {
      if (typeof match === 'function' && !match(entry)) continue
      if (this.markOutboxSuperseded(entry, reason)) changed += 1
    }
    if (changed > 0 && persist) this.persistLedger()
    return changed
  }

  supersedeRunNotifications(runId, types = null, reason = 'runEnded', options = {}) {
    if (!this.outboxEnabled || !runId) return 0
    return this.supersedeOutbox((entry) => entry.runId === runId
      && (!types || types.includes(entry.type)), reason, options)
  }

  applyOutboxDeliveredEffects(entry, { confirmed = false, legacy = false } = {}) {
    if (!entry) return
    if (entry.type === 'watchdog') {
      const run = this.runs.get(entry.runId)
      if (!run || run.status !== 'running' || !Array.isArray(run.warnings) || run.warnings.length === 0) return
      if (!(run.notifiedWarningCodes instanceof Set)) run.notifiedWarningCodes = new Set()
      if (!(run.pendingWarningCodes instanceof Set)) run.pendingWarningCodes = new Set()
      for (const code of Array.isArray(entry.codes) ? entry.codes : []) {
        run.pendingWarningCodes.delete(code)
        if (confirmed || legacy) run.notifiedWarningCodes.add(code)
      }
    }
  }

  completeOutboxDelivery(entry, { confirmed = false, legacy = false } = {}) {
    if (!entry || (entry.status !== 'pending' && entry.status !== 'sent')) return false
    this.invalidateOutboxAttempt(entry)
    const now = this.now()
    entry.status = 'delivered'
    entry.deliveredAt = now
    entry.updatedAt = now
    entry.nextAttemptAt = 0
    entry.lastError = ''
    this.clearOutboxTimer(entry.key)
    this.applyOutboxDeliveredEffects(entry, { confirmed, legacy })
    return true
  }

  outboxNoticeText(entry) {
    if (!entry) return null
    if (entry.type === 'completion') {
      const suppressed = new Set(Array.isArray(entry.suppressedRunIds) ? entry.suppressedRunIds : [])
      const allRuns = (Array.isArray(entry.runIds) ? entry.runIds : [entry.runId])
        .filter((id) => !suppressed.has(id))
        .map((id) => this.runs.get(id))
        .filter(Boolean)
      const runs = allRuns.filter((run) => run.status === 'done' || run.status === 'failed')
      if (!runs.length) return null
      return { text: buildCompletionNotice(runs), runs }
    }
    if (entry.type === 'watchdog') {
      const run = this.runs.get(entry.runId)
      if (!run || run.status !== 'running' || run.sessionId !== entry.sessionId) return null
      if (entry.generation && run.generation && entry.generation !== run.generation) return null
      const warnings = Array.isArray(run.warnings) ? run.warnings : []
      const codes = Array.isArray(entry.codes) ? entry.codes : []
      const selected = codes.length ? warnings.filter((warning) => codes.includes(warning?.code)) : warnings
      if (!selected.length) return null
      return {
        text: buildWatchdogNotice(run, selected, { warningAutoStopAfterMs: this.config.warningAutoStopAfterMs }),
        run,
        warnings: selected,
      }
    }
    if (entry.type === 'interaction') {
      const run = this.runs.get(entry.runId)
      if (!run || run.status !== 'running' || run.sessionId !== entry.sessionId) return null
      if (entry.generation && run.interactionGeneration !== entry.generation) return null
      if (!this.isInteractionStillPending(entry.runId, entry.sessionId, entry.requestId)) return null
      let request
      try {
        request = this.interactions.get(run.id, run.sessionId, entry.requestId)
      } catch {
        return null
      }
      if (!request || request.status !== 'pending') return null
      return { text: buildInteractionNotice(run, request), run, request }
    }
    return null
  }

  outboxNotifier(entry) {
    if (entry.type === 'completion') return this.notifyCompletion
    if (entry.type === 'watchdog') return this.notify
    if (entry.type === 'interaction') return this.notifyInteraction
    return null
  }

  outboxDiagPrefix(entry) {
    if (entry.type === 'completion') return 'completion notify'
    if (entry.type === 'watchdog') return 'watchdog notify'
    return 'interaction notify'
  }

  scheduleOutboxRetry(entry) {
    if (!entry || entry.status !== 'pending' || this.stopping) return
    if (this.outbox.get(entry.key) !== entry) return
    this.clearOutboxTimer(entry.key)
    const delay = Math.max(0, (entry.nextAttemptAt || 0) - this.now())
    let fired = false
    const timer = this.timers.setTimeout(() => {
      fired = true
      if (this.outboxTimers.get(entry.key) === timer) this.outboxTimers.delete(entry.key)
      if (this.stopping) return
      const current = this.outbox.get(entry.key)
      if (current !== entry || current.status !== 'pending') return
      // The retry timer itself is the due signal; deterministic tests may fire it without advancing the clock.
      this.attemptOutboxEntry(entry, { force: true })
    }, delay)
    if (!fired) {
      if (this.outbox.get(entry.key) === entry && entry.status === 'pending') {
        this.outboxTimers.set(entry.key, timer)
        timer?.unref?.()
      } else {
        try { this.timers.clearTimeout(timer) } catch { /* already fired */ }
      }
    }
  }

  finishOutboxAttempt(entry, token) {
    if (!entry || typeof entry.key !== 'string') return
    if (this.outboxAttemptTokens.get(entry.key) === token) this.outboxAttemptTokens.delete(entry.key)
    if (this.outboxInFlight.get(entry.key) === token) this.outboxInFlight.delete(entry.key)
  }

  maybeQueueWatchdogFollowup(entry) {
    if (!this.outboxEnabled || !entry || entry.type !== 'watchdog' || this.stopping) return
    const run = this.runs.get(entry.runId)
    if (!run || run.status !== 'running' || !Array.isArray(run.warnings) || !run.warnings.length) return
    this.notifyNewWarningsOutbox(run, run.warnings)
  }

  failOutboxAttempt(entry, error) {
    if (!entry || (entry.status !== 'pending' && entry.status !== 'sent')) return
    if (this.outbox.get(entry.key) !== entry) return
    this.invalidateOutboxAttempt(entry)
    const now = this.now()
    const rawMessage = String(error?.message ?? error ?? 'unknown').replace(/[\r\n]+/g, ' ')
    entry.status = 'pending'
    entry.messageId = ''
    entry.lastError = classifyOutboxError(error)
    entry.updatedAt = now
    entry.nextAttemptAt = now + outboxRetryDelay(entry.attempts)
    const run = this.runs.get(entry.runId) || { id: entry.runId }
    // Raw notifier detail may appear only in bounded in-memory diagnostics, never in persisted metadata.
    this.diag(this.outboxDiagPrefix(entry) + ' ' + shortIdFor(run) + ': ' + rawMessage.slice(0, 120))
    this.persistLedger()
    this.scheduleOutboxRetry(entry)
    this.maybeQueueWatchdogFollowup(entry)
  }

  attemptOutboxEntry(entry, { force = false, finalize = false } = {}) {
    if (!entry || entry.status !== 'pending' || this.stopping) return
    if (this.outbox.get(entry.key) !== entry) return
    if (this.outboxInFlight.has(entry.key)) return
    if (!finalize && this.isCompletionBatchOpen(entry)) return
    if (entry.type === 'completion' && !this.collapseSuppressedCompletionRuns(entry)) {
      this.markOutboxSuperseded(entry, 'suppressed')
      this.persistLedger()
      return
    }
    const now = this.now()
    if (!force && (entry.nextAttemptAt || 0) > now) {
      this.scheduleOutboxRetry(entry)
      return
    }
    if (force) entry.nextAttemptAt = 0
    this.clearOutboxTimer(entry.key)
    const notifier = this.outboxNotifier(entry)
    if (typeof notifier !== 'function') {
      this.markOutboxSuperseded(entry, 'notifierUnavailable')
      this.persistLedger()
      return
    }
    const notice = this.outboxNoticeText(entry)
    if (!notice) {
      this.markOutboxSuperseded(entry, 'stale')
      this.persistLedger()
      return
    }
    // Record the attempt and its deterministic message id before calling followup.
    entry.attempts = (entry.attempts || 0) + 1
    entry.messageId = randomUUID()
    entry.status = 'pending'
    entry.updatedAt = now
    entry.lastError = ''
    entry.nextAttemptAt = 0
    this.persistLedger()
    const token = ++this.outboxAttemptSeq
    this.outboxAttemptTokens.set(entry.key, token)
    this.outboxInFlight.set(entry.key, token)
    const isActive = () => this.isOutboxAttemptCurrent(entry, token)
    // Runtime-only proof that this attempt was dispatched now (never hydrated/persisted) and whether it can yield.
    const dispatch = {
      messageId: entry.messageId,
      yieldable: false,
      awaiting: true,
      confirmationPending: false,
    }
    this.outboxRuntimeDispatches.set(entry, dispatch)
    const settleAck = (ack) => {
      const ackYieldable = isYieldableNotificationAck(ack)
      if (!isActive()) {
        // A live confirmation may deliver this exact attempt before its async steer ack resolves.
        if (dispatch.awaiting && isExplicitNotificationAck(ack)
          && dispatch.messageId === ack.messageId && entry.messageId === ack.messageId
          && entry.status === 'delivered') {
          dispatch.awaiting = false
          dispatch.yieldable = ackYieldable
          if (dispatch.confirmationPending) {
            dispatch.confirmationPending = false
            if (ackYieldable) this.emitOutboxAttention(entry, notice)
          }
        }
        return
      }
      this.finishOutboxAttempt(entry, token)
      if (this.outbox.get(entry.key) !== entry) return
      if (entry.status === 'delivered' || entry.status === 'superseded') return
      if (entry.status !== 'pending') return
      if (isExplicitNotificationAck(ack)) {
        const previousMessageId = entry.messageId
        entry.messageId = ack.messageId
        if (dispatch.messageId === previousMessageId) dispatch.messageId = ack.messageId
        dispatch.awaiting = false
        dispatch.yieldable = ackYieldable
        entry.status = 'sent'
        entry.updatedAt = this.now()
        entry.nextAttemptAt = 0
        entry.lastError = ''
        this.clearOutboxTimer(entry.key)
        this.persistLedger()
        if (ackYieldable) this.emitOutboxAttention(entry, notice)
        this.maybeQueueWatchdogFollowup(entry)
        return
      }
      // Legacy notifiers returning undefined/thenable count as delivered without event confirmation, but never yield.
      dispatch.awaiting = false
      dispatch.yieldable = false
      if (this.completeOutboxDelivery(entry, { legacy: true })) {
        this.persistLedger()
        this.maybeQueueWatchdogFollowup(entry)
      }
    }
    const settleFailure = (error) => {
      if (dispatch.awaiting) {
        dispatch.awaiting = false
        dispatch.yieldable = false
        dispatch.confirmationPending = false
      }
      if (!isActive()) return
      this.finishOutboxAttempt(entry, token)
      if (entry.status === 'delivered' || entry.status === 'superseded') return
      this.failOutboxAttempt(entry, error)
    }
    let result
    try {
      if (entry.type === 'completion') result = notifier(entry.sessionId, notice.text, { messageId: entry.messageId })
      else if (entry.type === 'watchdog') result = notifier(notice.run, notice.warnings || [], notice.text, { messageId: entry.messageId })
      else result = notifier(entry.sessionId, notice.text, { messageId: entry.messageId })
    } catch (error) {
      settleFailure(error)
      return
    }
    if (isExplicitNotificationAck(result)) {
      settleAck(result)
      return
    }
    if (result && (typeof result === 'object' || typeof result === 'function')) {
      let thenFn
      try { thenFn = result.then } catch (error) {
        settleFailure(error)
        return
      }
      if (typeof thenFn === 'function') {
        dispatch.yieldable = hasYieldableNotificationHint(result)
        try {
          thenFn.call(result, (value) => settleAck(value), (error) => settleFailure(error))
        } catch (error) {
          settleFailure(error)
        }
        return
      }
    }
    settleAck(result)
  }

  processPendingOutbox({ sessionIds = null, force = false } = {}) {
    if (!this.outboxEnabled || this.stopping) return 0
    const now = this.now()
    const sessions = Array.isArray(sessionIds) ? new Set(sessionIds) : null
    let attempted = 0
    for (const entry of [...this.outbox.values()]) {
      if (entry.status !== 'pending') continue
      if (this.outbox.get(entry.key) !== entry || this.outboxInFlight.has(entry.key)) continue
      // Never let forced reconciliation send a completion batch before its 500ms merge window closes.
      if (this.isCompletionBatchOpen(entry)) continue
      const due = (entry.nextAttemptAt || 0) <= now
      const forced = force && (!sessions || sessions.has(entry.sessionId))
      if (!due && !forced) continue
      // Selected as due (timer/clock) or explicitly forced online: bypass the stored nextAttemptAt guard.
      this.attemptOutboxEntry(entry, { force: true })
      attempted += 1
    }
    return attempted
  }

  /** Reconcile uncertain deliveries through DSH's read-only live inbox projection and persisted event history, then retry due pending items. */
  async reconcileOutbox({ sessionIds = null, force = false } = {}) {
    if (!this.outboxEnabled) return { checked: 0, delivered: 0, attempted: 0 }
    const now = this.now()
    const sessions = Array.isArray(sessionIds) ? new Set(sessionIds) : null
    const uncertain = [...this.outbox.values()].filter((entry) => {
      if (!entry || (entry.status !== 'pending' && entry.status !== 'sent')) return false
      if (!entry.messageId) return false
      if (this.outboxInFlight.has(entry.key)) return false
      if (sessions && !sessions.has(entry.sessionId)) return false
      return true
    })
    let delivered = 0
    let checked = 0
    let changed = false
    const bySession = new Map()
    for (const entry of uncertain) {
      const list = bySession.get(entry.sessionId) || []
      list.push({ entry, messageId: entry.messageId })
      bySession.set(entry.sessionId, list)
    }
    for (const [sessionId, targets] of bySession) {
      let inboxIds = null
      let inboxFailure = ''
      if (this.sessionInboxReader) {
        try {
          const snapshot = await this.sessionInboxReader(sessionId)
          if (Array.isArray(snapshot)) {
            inboxIds = []
            for (const item of snapshot) {
              const id = typeof item === 'string' ? item : (typeof item?.id === 'string' ? item.id : '')
              if (id && !inboxIds.includes(id)) inboxIds.push(id)
            }
          } else if (snapshot?.error) {
            inboxFailure = String(snapshot.error).replace(/[\r\n]+/g, ' ').slice(0, 120)
          }
        } catch (error) {
          inboxFailure = String(error?.message ?? error ?? 'unavailable').replace(/[\r\n]+/g, ' ').slice(0, 120)
        }
      }
      let events = null
      let failure = ''
      if (this.sessionEventsReader) {
        try {
          const result = await this.sessionEventsReader(sessionId)
          if (Array.isArray(result)) events = result
          else if (Array.isArray(result?.events)) events = result.events
          else failure = typeof result?.error === 'string' && result.error ? result.error : 'unavailable'
        } catch (error) {
          failure = String(error?.message ?? error ?? 'unavailable').replace(/[\r\n]+/g, ' ').slice(0, 120)
        }
      } else {
        failure = 'unavailable'
      }
      if (inboxFailure) this.diag('outbox inbox ' + sessionId.slice(0, 32) + ': ' + inboxFailure.slice(0, 120))
      if (!events && failure) this.diag('outbox reconcile ' + sessionId.slice(0, 32) + ': ' + failure.slice(0, 120))
      checked += targets.length
      for (const { entry, messageId } of targets) {
        if (this.outbox.get(entry.key) !== entry) continue
        if (entry.status !== 'pending' && entry.status !== 'sent') continue
        if (entry.messageId !== messageId) continue
        if (this.outboxInFlight.has(entry.key)) continue
        const kind = NOTIFICATION_SOURCE_KINDS[entry.type]
        const confirmed = Boolean(events && events.some((event) => event
          && event.type === 'user/message'
          && event.data
          && event.data.id === messageId
          && event.data.source?.kind === kind))
        if (confirmed) {
          // Persisted history/read-only reconciliation can confirm old notices but never represents a live handoff now.
          if (this.completeOutboxDelivery(entry, { confirmed: true })) {
            delivered += 1
            changed = true
          }
          continue
        }
        if (this.outboxInboxAware && entry.type === 'completion') {
          if (inboxIds) {
            if (inboxIds.includes(messageId)) {
              // DSH restored this exact followup in its durable inbox: keep the original id until user/message or discard/dispose.
              if (entry.status !== 'sent') {
                entry.status = 'sent'
                entry.updatedAt = now
                changed = true
              }
              if (entry.nextAttemptAt !== 0) {
                entry.nextAttemptAt = 0
                changed = true
              }
              if (entry.lastError === 'unconfirmed_on_reload' || entry.lastError === 'reconcile_unavailable') {
                entry.lastError = ''
                changed = true
              }
              continue
            }
            // A readable live inbox no longer holds the old id, so a fresh-id attempt cannot duplicate it there.
            if (!this.collapseSuppressedCompletionRuns(entry)) {
              if (this.markOutboxSuperseded(entry, 'suppressed')) changed = true
              continue
            }
            entry.status = 'pending'
            entry.messageId = ''
            entry.lastError = events ? 'unconfirmed_on_reload' : 'reconcile_unavailable'
            entry.nextAttemptAt = now
            entry.updatedAt = now
            changed = true
            continue
          }
          // Live inbox unavailable/unreadable: never clear the id or resend before an agent/inbox snapshot is readable.
          if (entry.status !== 'sent') {
            entry.status = 'sent'
            entry.updatedAt = now
            changed = true
          }
          if (entry.nextAttemptAt !== 0) {
            entry.nextAttemptAt = 0
            changed = true
          }
          continue
        }
        // Legacy embedded callers/tests without an inbox reader (and non-completion entries) keep prior reconciliation.
        if (entry.status === 'pending') {
          if (entry.type === 'completion' && !this.collapseSuppressedCompletionRuns(entry)) {
            this.markOutboxSuperseded(entry, 'suppressed')
            changed = true
            continue
          }
          // The previous attempt is not in history; never reuse its message id for a new attempt.
          entry.messageId = ''
          entry.lastError = events ? 'unconfirmed_on_reload' : 'reconcile_unavailable'
          entry.nextAttemptAt = now
          entry.updatedAt = now
          changed = true
        }
      }
    }
    if (changed) this.persistLedger()
    const attempted = this.processPendingOutbox({ sessionIds, force })
    return { checked, delivered, attempted }
  }

  retryOutbox({ sessionId = null, force = true } = {}) {
    return this.reconcileOutbox({ sessionIds: typeof sessionId === 'string' && sessionId ? [sessionId] : null, force })
  }

  noteNotificationConfirmed(sessionId, messageId, kind) {
    if (!this.outboxEnabled || typeof sessionId !== 'string' || typeof messageId !== 'string' || !messageId) return false
    const type = outboxTypeForSourceKind(kind)
    if (!type) return false
    let changed = false
    const completed = []
    for (const entry of this.outbox.values()) {
      if (entry.sessionId !== sessionId || entry.messageId !== messageId) continue
      if (entry.type !== type) continue
      if (entry.status !== 'sent' && entry.status !== 'pending') continue
      const notice = this.outboxNoticeText(entry)
      const dispatch = this.outboxRuntimeDispatches.get(entry)
      const currentDispatch = Boolean(dispatch && dispatch.messageId === messageId && entry.messageId === messageId)
      if (this.completeOutboxDelivery(entry, { confirmed: true })) {
        changed = true
        let yieldable = false
        if (currentDispatch) {
          if (dispatch.awaiting && !dispatch.yieldable) dispatch.confirmationPending = true
          yieldable = dispatch.yieldable === true
        }
        // Only a current-runtime steer dispatch can yield; hydrated/history-only confirmations never do.
        completed.push({ entry, notice, yieldable })
      }
    }
    if (changed) this.persistLedger()
    for (const { entry, notice, yieldable } of completed) {
      if (yieldable) this.emitOutboxAttention(entry, notice)
      this.maybeQueueWatchdogFollowup(entry)
    }
    return changed
  }

  collapseSuppressedCompletionRuns(entry) {
    if (!entry || entry.type !== 'completion' || !Array.isArray(entry.suppressedRunIds) || !entry.suppressedRunIds.length) return true
    const ids = Array.isArray(entry.runIds) && entry.runIds.length ? entry.runIds : [entry.runId]
    const remaining = ids.filter((id) => id && !entry.suppressedRunIds.includes(id))
    if (!remaining.length) return false
    entry.runIds = remaining
    entry.runId = remaining[0]
    entry.suppressedRunIds = []
    return true
  }

  requeueOutboxEntry(entry, reason, { immediate = false } = {}) {
    if (!entry || (entry.status !== 'sent' && entry.status !== 'pending')) return false
    this.invalidateOutboxAttempt(entry)
    const now = this.now()
    if (entry.type === 'completion' && !this.collapseSuppressedCompletionRuns(entry)) {
      this.markOutboxSuperseded(entry, 'suppressed')
      return true
    }
    entry.status = 'pending'
    entry.messageId = ''
    entry.lastError = normalizeOutboxErrorCategory(reason) || 'notifier_failed'
    entry.updatedAt = now
    entry.nextAttemptAt = immediate ? now : now + outboxRetryDelay(entry.attempts)
    this.clearOutboxTimer(entry.key)
    return true
  }

  noteNotificationDiscarded(sessionId, messageId, kind) {
    if (!this.outboxEnabled || typeof messageId !== 'string' || !messageId) return false
    const type = outboxTypeForSourceKind(kind)
    let changed = false
    for (const entry of this.outbox.values()) {
      if ((sessionId && entry.sessionId !== sessionId) || entry.messageId !== messageId) continue
      if (type && entry.type !== type) continue
      if (entry.status !== 'sent' && entry.status !== 'pending') continue
      if (this.requeueOutboxEntry(entry, 'message_discarded')) {
        changed = true
        this.scheduleOutboxRetry(entry)
      }
    }
    if (changed) this.persistLedger()
    return changed
  }

  noteAgentDisposed(sessionId) {
    if (!this.outboxEnabled) return false
    let changed = false
    for (const entry of this.outbox.values()) {
      if (sessionId && entry.sessionId !== sessionId) continue
      if (entry.status !== 'sent' && entry.status !== 'pending') continue
      if (entry.status === 'pending' && !entry.messageId) continue
      if (this.requeueOutboxEntry(entry, 'agent_disposed')) {
        changed = true
        this.scheduleOutboxRetry(entry)
      }
    }
    if (changed) this.persistLedger()
    return changed
  }

  noteAgentAvailable(sessionId) {
    if (!this.outboxEnabled || typeof sessionId !== 'string' || !sessionId) return Promise.resolve({ checked: 0, delivered: 0, attempted: 0 })
    return this.reconcileOutbox({ sessionIds: [sessionId], force: true }).catch((error) => {
      this.diag('outbox agent available: ' + String(error?.message ?? error).replace(/[\r\n]+/g, ' ').slice(0, 160))
      return { checked: 0, delivered: 0, attempted: 0 }
    })
  }

  async probeOne(kind, cwd) {
    const controller = new AbortController()
    const timer = setTimeout(() => { controller.abort('timeout') }, this.config.probeTimeoutMs + 5000)
    timer.unref?.()
    this.probeControls.add(controller)
    try {
      return await this.probeActions[kind]({
        command: kind === 'antigravity' ? this.config.agyCommand : this.config.codexCommand,
        cwd: cwd || os.homedir(),
        timeoutMs: this.config.probeTimeoutMs,
        signal: controller.signal,
      })
    } finally {
      clearTimeout(timer)
      this.probeControls.delete(controller)
    }
  }

  async probeOptions(cwd) {
    const results = await Promise.allSettled([
      this.probeOne('antigravity', cwd),
      this.probeOne('codex', cwd),
    ])
    const pick = (result, fallbackFactory) => {
      if (result.status === 'fulfilled' && result.value) {
        const normalized = normalizeHarnessOptions(result.value, null)
        if (normalized) return { ...normalized, source: 'live' }
      }
      return { ...fallbackFactory(), source: 'fallback' }
    }
    return {
      version: 1,
      generatedAt: this.now(),
      defaultPermission: this.config.defaultPermission,
      harnesses: {
        antigravity: pick(results[0], antigravityFallback),
        codex: pick(results[1], codexFallback),
      },
    }
  }

  optionsAreFresh(now) {
    return Boolean(this.optionsCache.value) && now - this.optionsCache.at < optionsCacheTtl(this.optionsCache.value)
  }

  pendingOptions() {
    return {
      version: 1,
      generatedAt: this.now(),
      defaultPermission: this.config.defaultPermission,
      harnesses: {
        antigravity: { ...antigravityFallback(), source: 'pending' },
        codex: { ...codexFallback(), source: 'pending' },
      },
    }
  }

  startOptionsProbe(cwd) {
    if (this.optionsCache.promise) return this.optionsCache.promise
    const promise = this.probeOptions(cwd)
      .then((value) => {
        if (!this.stopping) {
          this.optionsCache.value = value
          this.optionsCache.at = this.now()
        }
        return value
      })
      .finally(() => {
        if (this.optionsCache.promise === promise) this.optionsCache.promise = null
      })
    this.optionsCache.promise = promise
    return promise
  }

  getOptions({ cwd, force = false } = {}) {
    if (!force && this.optionsAreFresh(this.now())) return Promise.resolve(this.optionsCache.value)
    return this.startOptionsProbe(cwd)
  }

  getOptionsSnapshot({ cwd, force = false } = {}) {
    const cached = this.optionsCache.value
    // A forced probe over a fresh cache keeps snapshots pending until the shared probe settles.
    if (!force && !this.optionsCache.promise && this.optionsAreFresh(this.now())) return { options: cached, pending: false }
    if (!this.optionsCache.promise) this.startOptionsProbe(cwd).catch(() => {})
    return { options: cached || this.pendingOptions(), pending: true }
  }

  activeCount() {
    let count = 0
    for (const run of this.runs.values()) {
      if (run.status === 'running') count += 1
    }
    return count
  }

  /** Start the periodic read-only warning check; never cancels runs. */
  startWatchdog() {
    if (this.watchdogTimer || this.stopping) return
    this.watchdogTimer = this.timers.setInterval(() => {
      try {
        this.checkWatchdog()
      } catch (error) {
        this.diag('watchdog: ' + (error?.message ?? error))
      }
    }, this.config.watchdogIntervalMs)
    this.watchdogTimer.unref?.()
  }

  stopWatchdog() {
    if (!this.watchdogTimer) return
    this.timers.clearInterval(this.watchdogTimer)
    this.watchdogTimer = null
  }

  /** Recompute warnings for tracked launch runs without touching status or processes. */
  checkWatchdog() {
    const now = this.now()
    const runs = [...this.runs.values()]
    if (typeof this.monitor?.snapshot === 'function') {
      try {
        refreshLaunchObservations(runs, this.monitor.snapshot())
      } catch (error) {
        this.diag('watchdog snapshot: ' + String(error?.message ?? error).slice(0, 200))
      }
    }
    for (const run of runs) {
      if (run.status !== 'running' || this.interactions.pendingCount(run.id) > 0) {
        this.clearWarningEpisodeForInteraction(run)
        continue
      }
      run.warnings = this.evaluateLaunchWarnings(run, now)
      this.noteWarningEpisode(run, now)
      this.notifyNewWarnings(run)
    }
  }

  /** Evaluate read-only warnings for one tracked launch run. */
  evaluateLaunchWarnings(run, now = this.now()) {
    return evaluateRunWarnings({
      status: run.status,
      steps: run.observedSteps || [],
      now,
      lastProgressAt: run.lastActivityAt ?? run.startedAt ?? now,
      observable: run.logSignature !== '' && run.logSignature !== undefined,
      stallWarnAfterMs: this.config.stallWarnAfterMs,
      loopWarnRepeats: this.config.loopWarnRepeats,
    })
  }

  /** Record when the current warning episode began so earlier user replies suppress auto-stop. */
  noteWarningEpisode(run, now = this.now()) {
    const warnings = Array.isArray(run.warnings) ? run.warnings : []
    if (warnings.length === 0) {
      run.warningEpisodeSince = null
      return
    }
    if (typeof run.warningEpisodeSince === 'number') return
    const observable = run.logSignature !== '' && run.logSignature !== undefined
    const lastProgressAt = run.lastActivityAt ?? run.startedAt ?? now
    const threshold = effectiveStallThreshold({
      steps: run.observedSteps || [],
      observable,
      stallWarnAfterMs: this.config.stallWarnAfterMs,
    })
    let since = now
    for (const warning of warnings) {
      if (warning?.code === 'stalled') {
        since = Math.min(since, lastProgressAt + threshold)
      }
    }
    run.warningEpisodeSince = since
  }

  /** Refresh log observations and recompute warnings for one run (used at auto-stop expiry). */
  refreshRunWarnings(run, now = this.now()) {
    if (typeof this.monitor?.snapshot === 'function') {
      try {
        refreshLaunchObservations([run], this.monitor.snapshot())
      } catch (error) {
        this.diag('watchdog snapshot: ' + String(error?.message ?? error).slice(0, 200))
      }
    }
    run.warnings = this.evaluateLaunchWarnings(run, now)
    if (run.warnings.length === 0) run.warningEpisodeSince = null
    return run.warnings
  }

  /** Clear active warning state without forgetting when the user last replied in the session. */
  clearWarningEpisodeForInteraction(run) {
    if (!run) return
    run.warnings = []
    run.notifiedWarningCodes = new Set()
    run.pendingWarningCodes = new Set()
    run.warningEpisodeSince = null
    this.clearWarningAutoStop(run, true)
    if (this.outboxEnabled) this.supersedeRunNotifications(run.id, ['watchdog'], 'interaction')
  }

  /** Clear a run's pending warning auto-stop timer, optionally ending the episode's user-response suppression. */
  clearWarningAutoStop(run, resetResponse = false) {
    if (!run) return
    if (run.warningAutoStopTimer !== null && run.warningAutoStopTimer !== undefined) {
      this.timers.clearTimeout(run.warningAutoStopTimer)
      run.warningAutoStopTimer = null
    }
    if (resetResponse) run.warningAutoStopCanceled = false
  }

  /** Arm the one-shot warning auto-stop only after a warning episode has been delivered to the session. */
  armWarningAutoStop(run) {
    if (!run || run.status !== 'running') return false
    if (!Array.isArray(run.warnings) || run.warnings.length === 0) return false
    if (run.warningAutoStopCanceled || (run.warningAutoStopTimer !== null && run.warningAutoStopTimer !== undefined)) return false
    if (typeof run.lastUserResponseAt === 'number' && typeof run.warningEpisodeSince === 'number'
      && run.lastUserResponseAt >= run.warningEpisodeSince) {
      run.warningAutoStopCanceled = true
      return false
    }
    const handle = this.timers.setTimeout(() => {
      run.warningAutoStopTimer = null
      this.autoStopForWarningTimeout(run)
    }, this.config.warningAutoStopAfterMs)
    run.warningAutoStopTimer = handle
    handle?.unref?.()
    return true
  }

  /** Stop a warned run once its response timeout expires without a real user reply. */
  autoStopForWarningTimeout(run) {
    if (!run || run.status !== 'running') return
    if (run.warningAutoStopCanceled) return
    const warnings = this.refreshRunWarnings(run)
    if (warnings.length === 0) {
      run.notifiedWarningCodes = new Set()
      run.pendingWarningCodes = new Set()
      run.warningEpisodeSince = null
      this.clearWarningAutoStop(run, true)
      return
    }
    if (run.warningAutoStopCanceled) return
    run.status = 'failed'
    run.errorCode = 'warningTimeout'
    run.error = ERROR_TEXT.warningTimeout
    run.errorDetail = ''
    run.updatedAt = this.now()
    run.warnings = []
    run.artifacts?.clear({ available: false })
    this.clearPendingTurn(run, { status: 'expired', reason: 'warningTimeout' })
    this.revision += 1
    run.notifiedWarningCodes = new Set()
    this.clearWarningAutoStop(run, true)
    try {
      run.controller.abort('warningTimeout')
    } catch {
      // already aborted
    }
    this.diag('watchdog auto-stop ' + shortIdFor(run) + ': warningTimeout (no user response within ' + formatDuration(this.config.warningAutoStopAfterMs) + ')')
    this.finishRun(run)
  }

  /** Cancel warning auto-stop for the given session's warned runs after a real human user message. */
  noteUserResponse(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) return false
    const now = this.now()
    let noted = false
    for (const run of this.runs.values()) {
      if (run.sessionId !== sessionId || run.status !== 'running') continue
      run.lastUserResponseAt = now
      const warningActive = (Array.isArray(run.warnings) && run.warnings.length > 0)
        || (run.notifiedWarningCodes instanceof Set && run.notifiedWarningCodes.size > 0)
        || run.warningAutoStopTimer !== null
      if (!warningActive) continue
      run.warningAutoStopCanceled = true
      this.clearWarningAutoStop(run)
      noted = true
    }
    return noted
  }

  /** Arm auto-stop only for the warned run identified by a reminder actually entering the session. */
  noteReminderDelivered(sessionId, text) {
    if (typeof sessionId !== 'string' || !sessionId) return false
    if (typeof text !== 'string' || !text) return false
    let armed = false
    for (const run of this.runs.values()) {
      if (run.sessionId !== sessionId || run.status !== 'running') continue
      if (!Array.isArray(run.warnings) || run.warnings.length === 0) continue
      if (!run.id || !text.includes(run.id)) continue
      if (this.armWarningAutoStop(run)) armed = true
    }
    return armed
  }

  /** Push one reminder per newly appeared warning code; failed sends retry until success or clearing. */
  notifyNewWarnings(run) {
    const warnings = Array.isArray(run.warnings) ? run.warnings : []
    if (warnings.length === 0) {
      this.clearWarningAutoStop(run, true)
      run.notifiedWarningCodes = new Set()
      run.pendingWarningCodes = new Set()
      if (this.outboxEnabled) this.supersedeRunNotifications(run.id, ['watchdog'], 'warningsCleared')
      return
    }
    if (!this.notify) return
    if (this.outboxEnabled) {
      this.notifyNewWarningsOutbox(run, warnings)
      return
    }
    const previous = run.notifiedWarningCodes instanceof Set ? run.notifiedWarningCodes : new Set()
    run.notifiedWarningCodes = previous
    const pending = run.pendingWarningCodes instanceof Set ? run.pendingWarningCodes : new Set()
    run.pendingWarningCodes = pending
    const codes = [...new Set(warnings.map((warning) => warning?.code).filter((code) => typeof code === 'string' && code))]
    const current = new Set(codes)
    for (const code of [...previous]) {
      if (!current.has(code)) previous.delete(code)
    }
    const hasNew = codes.some((code) => !previous.has(code) && !pending.has(code))
    if (!hasNew) return
    let text
    try {
      text = buildWatchdogNotice(run, warnings, { warningAutoStopAfterMs: this.config.warningAutoStopAfterMs })
    } catch (error) {
      this.diag('watchdog notify ' + shortIdFor(run) + ': ' + String(error?.message ?? error).slice(0, 200))
      return
    }
    const sentCodes = codes.slice()
    for (const code of sentCodes) pending.add(code)
    const succeed = (value) => {
      for (const code of sentCodes) pending.delete(code)
      if (run.status !== 'running') return
      const stillActive = Array.isArray(run.warnings) && run.warnings.some((warning) => sentCodes.includes(warning?.code))
      for (const code of sentCodes) previous.add(code)
      if (stillActive && (hinted || isYieldableNotificationAck(value))) {
        this.emitAttention({ type: 'watchdog', sessionId: run.sessionId, runId: run.id })
      }
    }
    const fail = (error) => {
      for (const code of sentCodes) pending.delete(code)
      this.diag('watchdog notify ' + shortIdFor(run) + ': ' + String(error?.message ?? error).slice(0, 200))
    }
    let result
    try {
      result = this.notify(run, warnings.slice(), text)
    } catch (error) {
      fail(error)
      return
    }
    const hinted = Boolean(result && (typeof result === 'object' || typeof result === 'function')
      && typeof result.then === 'function' && hasYieldableNotificationHint(result))
    if (result && typeof result.then === 'function') {
      try {
        result.then(succeed, fail)
      } catch (error) {
        fail(error)
      }
    } else {
      succeed(result)
    }
  }

  notifyNewWarningsOutbox(run, warnings) {
    if (!run || !run.id) return
    const previous = run.notifiedWarningCodes instanceof Set ? run.notifiedWarningCodes : new Set()
    run.notifiedWarningCodes = previous
    if (!(run.pendingWarningCodes instanceof Set)) run.pendingWarningCodes = new Set()
    const now = this.now()
    const codes = [...new Set(warnings.map((warning) => warning?.code).filter((code) => typeof code === 'string' && code))]
    const current = new Set(codes)
    for (const code of [...previous]) {
      if (!current.has(code)) previous.delete(code)
    }
    for (const code of [...run.pendingWarningCodes]) {
      if (!current.has(code)) run.pendingWarningCodes.delete(code)
    }
    let changed = false
    const active = []
    for (const entry of this.outbox.values()) {
      if (entry.type !== 'watchdog' || entry.runId !== run.id || entry.status === 'delivered' || entry.status === 'superseded') continue
      const original = Array.isArray(entry.codes) ? entry.codes : []
      const filtered = original.filter((code) => current.has(code))
      if (!filtered.length) {
        if (this.markOutboxSuperseded(entry, 'warningsCleared')) changed = true
        continue
      }
      if (filtered.length !== original.length) {
        if (entry.status === 'pending' && this.outboxInFlight.has(entry.key)) {
          // The in-flight message already carries a warning that disappeared; invalidate it and replace below.
          if (this.markOutboxSuperseded(entry, 'warningsChanged')) changed = true
          continue
        }
        entry.codes = filtered
        entry.updatedAt = now
        changed = true
      }
      active.push(entry)
    }
    if (changed) this.persistLedger()
    const covered = new Set(active.flatMap((entry) => entry.codes || []))
    const uncovered = codes.filter((code) => !previous.has(code) && !covered.has(code))
    if (!uncovered.length) return
    for (const code of uncovered) run.pendingWarningCodes.add(code)
    const pendingActive = active.filter((entry) => entry.status === 'pending')
    const mergeable = pendingActive.filter((entry) => !this.outboxInFlight.has(entry.key))
    if (mergeable.length > 0) {
      // Fold newly appeared codes only into a pending notice that has not started sending or is waiting for retry.
      const entry = mergeable[0]
      const merged = [...new Set([...(entry.codes || []), ...uncovered])]
      if (merged.length !== (entry.codes || []).length) {
        entry.codes = merged
        entry.updatedAt = now
        this.persistLedger()
      }
      return
    }
    if (pendingActive.length > 0) {
      // A send with the old codes is already in flight; its settle/failure hook queues uncovered codes next.
      return
    }
    run.warningNoticeSeq = (run.warningNoticeSeq || 0) + 1
    const key = 'watchdog:' + run.id + ':' + run.warningNoticeSeq
    const entry = {
      key,
      type: 'watchdog',
      status: 'pending',
      sessionId: run.sessionId,
      runId: run.id,
      runIds: [run.id],
      requestId: '',
      generation: run.generation || 0,
      attempts: 0,
      createdAt: now,
      updatedAt: now,
      nextAttemptAt: 0,
      lastError: '',
      messageId: '',
      deliveredAt: null,
      codes: uncovered.slice(),
      batchId: '',
    }
    this.outbox.set(key, entry)
    this.attemptOutboxEntry(entry)
  }

  prune() {
    if (this.runs.size === 0) return
    const now = this.now()
    const cutoff = now - Math.max(this.config.lookbackHours * 3600000, 3600000)
    let removed = false
    for (const [id, run] of this.runs) {
      // Hydrated historical runs are retained across restarts by the ledger capacity rules, not the live lookback window.
      if (run.status !== 'running' && !run._hydrated && (run.updatedAt ?? run.startedAt ?? 0) < cutoff) {
        if (this.runHasActiveOutbox(id)) continue
        run.artifacts?.clear({ available: false })
        this.runs.delete(id)
        this.dropRunInteractions(id)
        if (this.outboxEnabled) this.supersedeRunNotifications(id, ['watchdog', 'interaction'], 'runDropped', { persist: false })
        removed = true
      }
    }
    if (this.runs.size <= MAX_TRACKED_RUNS) {
      if (removed) {
        this.revision += 1
        this.persistLedger()
      }
      return
    }
    const finished = [...this.runs.values()]
      .filter((run) => run.status !== 'running' && !this.runHasActiveOutbox(run.id))
      .sort((left, right) => (left.updatedAt ?? 0) - (right.updatedAt ?? 0))
    let excess = this.runs.size - MAX_TRACKED_RUNS
    for (const run of finished) {
      if (excess <= 0) break
      run.artifacts?.clear({ available: false })
      this.runs.delete(run.id)
      this.dropRunInteractions(run.id)
      if (this.outboxEnabled) this.supersedeRunNotifications(run.id, ['watchdog', 'interaction'], 'runDropped', { persist: false })
      excess -= 1
      removed = true
    }
    if (removed) {
      this.revision += 1
      this.persistLedger()
    }
  }

  /** Validate, resolve the session cwd, track the run and start it asynchronously. */
  launch(body) {
    if (this.stopping) throw new LaunchError(503, 'unavailable')
    const parsed = validateLaunchInput(body, { defaultPermission: this.config.defaultPermission })
    if (parsed.error) throw new LaunchError(400, parsed.error)
    const input = parsed.value
    const cwd = this.monitor.sessionCwd(input.sessionId)
    if (!cwd) throw new LaunchError(400, 'sessionNotFound')
    this.checkCachedOptions(input)
    const run = this.start(input, cwd)
    return { runId: run.id, key: run.key, status: 'running' }
  }

  /** Reject a launch against cached live options; failed probes skip list checks. */
  checkCachedOptions(input) {
    const cached = this.optionsCache.value
    const harnessOptions = cached?.harnesses?.[input.harness]
    if (!harnessOptions || harnessOptions.source !== 'live') return
    const models = Array.isArray(harnessOptions.models) ? harnessOptions.models : []
    if (!models.length) return
    const modelOption = models.find((model) => model.id === input.model)
    if (!modelOption) throw new LaunchError(400, 'invalidModel')
    const efforts = Array.isArray(modelOption.efforts) ? modelOption.efforts : []
    if (efforts.length && !efforts.some((effort) => effort.id === input.effort)) {
      throw new LaunchError(400, 'invalidEffort')
    }
  }

  prepareRun(input, cwd) {
    if (this.stopping) throw new LaunchError(503, 'unavailable')
    const parsed = validateLaunchInput(input, { defaultPermission: this.config.defaultPermission })
    if (parsed.error) throw new LaunchError(400, parsed.error)
    const resolvedCwd = cwd || this.monitor.sessionCwd(parsed.value.sessionId)
    if (!resolvedCwd) throw new LaunchError(400, 'sessionNotFound')
    return { input: parsed.value, cwd: resolvedCwd }
  }

  /**
   * Start a validated run in the given workspace and wait until it settles.
   * A notice handed to the same live session yields early: the still-running run is detached
   * from the caller's abort signal and promoted to background so it keeps running and can
   * send its normal completion notice later. Yielding never cancels or settles the run.
   */
  async runAndWait(input, { cwd, signal, workspace } = {}) {
    const prepared = this.prepareRun(input, cwd)
    const attentionBaseline = this.attentionSequence(prepared.input.sessionId)
    const run = this.start(prepared.input, prepared.cwd, { signal, workspace })
    const generation = run.generation
    let done = false
    let wake
    const settledOrAttention = new Promise((resolve) => { wake = resolve })
    let attention = null
    const pending = run.promise.then((value) => {
      if (!done) {
        done = true
        wake()
      }
      return value
    })
    const unregister = this.addAttentionWaiter(run.sessionId, attentionBaseline, (event) => {
      if (done) return
      done = true
      attention = event
      wake()
    }, () => {
      if (done) return
      done = true
      wake()
    })
    try {
      // A notice accepted during start() is surfaced immediately by addAttentionWaiter.
      if (!done) await settledOrAttention
    } finally {
      unregister()
    }
    if (attention && run.status === 'running' && run.generation === generation && !run.controller.signal.aborted) {
      if (run.unlinkSignal) {
        try { run.unlinkSignal() } catch { /* listener already removed */ }
        run.unlinkSignal = null
      }
      run.background = true
      this.persistLedger()
      return { ...runView(run, { includeFinalText: true }), attention, continuedInBackground: true }
    }
    const settled = await pending
    if (run.generation !== generation) {
      const snapshot = this.settlementSnapshot(run, generation)
      if (snapshot) return snapshot
    }
    return settled
  }

  /** Start a validated run without linking it to the caller's abort signal. */
  startBackground(input, { cwd, workspace } = {}) {
    const prepared = this.prepareRun(input, cwd)
    return this.start(prepared.input, prepared.cwd, { background: true, workspace })
  }

  /** Release a generation's write lease after its runner settled; token-checked by the lease manager. */
  releaseRunLease(run, lease) {
    if (!lease || lease.released) return
    try {
      this.workspaces?.leases?.release?.(lease)
    } catch (error) {
      this.diag('lease release: ' + String(error?.message ?? error).replace(/[\r\n]+/g, ' ').slice(0, 160))
    }
    if (run?.workspace?.leased) {
      run.workspace = { ...run.workspace, leased: false }
      this.revision += 1
    }
  }

  /** Internal lookup that enforces strict session ownership. */
  requireRun(runId, sessionId) {
    const run = typeof runId === 'string' ? this.runs.get(runId) : undefined
    if (!run || typeof sessionId !== 'string' || !sessionId || run.sessionId !== sessionId) {
      throw new LaunchError(404, 'notFound')
    }
    return run
  }

  /** Safe view of one run owned by the session; throws notFound otherwise. */
  getRun(runId, sessionId) {
    return runView(this.requireRun(runId, sessionId))
  }

  settleRunInteractions(runId, options) {
    try {
      const settled = this.interactions.cancelRun(runId, options)
      if (settled > 0) {
        this.revision += 1
        this.clearRunInteractionDeliveries(runId)
      }
      return settled
    } catch (error) {
      this.diag('interactions cancelRun: ' + String(error?.message ?? error).slice(0, 200))
      return 0
    }
  }

  settleRoundInteractions(runId, generation, options) {
    try {
      const settled = this.interactions.cancelRound(runId, generation, options)
      if (settled > 0) {
        this.revision += 1
        this.clearRunInteractionDeliveries(runId, { keepStillPending: true })
      }
      return settled
    } catch (error) {
      this.diag('interactions cancelRound: ' + String(error?.message ?? error).slice(0, 200))
      return 0
    }
  }

  advanceInteractionGeneration(runId, generation, options = { status: 'expired', reason: 'roundEnded' }) {
    try {
      const settled = this.interactions.advanceGeneration(runId, generation, options)
      if (settled > 0) {
        this.revision += 1
        this.clearRunInteractionDeliveries(runId, { keepStillPending: true })
      }
      return settled
    } catch (error) {
      this.diag('interactions advanceGeneration: ' + String(error?.message ?? error).slice(0, 200))
      return 0
    }
  }

  dropRunInteractions(runId) {
    try {
      const hadPending = this.interactions.pendingCount(runId) > 0
      const dropped = this.interactions.dropRun(runId)
      if (hadPending) this.revision += 1
      this.clearRunInteractionDeliveries(runId)
      return dropped
    } catch (error) {
      this.diag('interactions dropRun: ' + String(error?.message ?? error).slice(0, 200))
      return false
    }
  }

  /** Answer one pending interaction for a tracked run owned by the session. */
  answerRequest(runId, sessionId, requestId, decision) {
    if (this.stopping) throw new LaunchError(503, 'unavailable')
    const run = this.requireRun(runId, sessionId)
    const view = this.interactions.respond(run.id, run.sessionId, requestId, decision)
    this.clearInteractionDelivery(requestId)
    const now = this.now()
    run.updatedAt = now
    run.lastActivityAt = now
    this.revision += 1
    if (this.outboxEnabled) this.persistLedger()
    return view
  }

  isInteractionStillPending(runId, sessionId, requestId) {
    if (this.stopping) return false
    const run = this.runs.get(runId)
    if (!run || run.status !== 'running' || run.sessionId !== sessionId) return false
    try {
      const view = this.interactions.get(run.id, run.sessionId, requestId)
      return view?.status === 'pending'
    } catch {
      return false
    }
  }

  clearInteractionDelivery(requestId) {
    if (typeof requestId !== 'string' || !requestId) return
    const entry = this.interactionDeliveries.get(requestId)
    if (entry) {
      entry.cancelled = true
      if (entry.timer !== null && entry.timer !== undefined) {
        this.timers.clearTimeout(entry.timer)
        entry.timer = null
      }
      this.interactionDeliveries.delete(requestId)
    }
    if (this.outboxEnabled) {
      this.supersedeOutbox((item) => item.type === 'interaction' && item.requestId === requestId, 'interactionSettled')
    }
  }

  clearRunInteractionDeliveries(runId, { keepStillPending = false } = {}) {
    if (typeof runId !== 'string' || !runId) return
    if (this.interactionDeliveries.size > 0) {
      for (const [requestId, entry] of [...this.interactionDeliveries.entries()]) {
        if (entry.runId !== runId) continue
        if (keepStillPending && this.isInteractionStillPending(runId, entry.sessionId, requestId)) continue
        this.clearInteractionDelivery(requestId)
      }
    }
    if (this.outboxEnabled) {
      this.supersedeOutbox((item) => item.type === 'interaction' && item.runId === runId
        && !(keepStillPending && this.isInteractionStillPending(runId, item.sessionId, item.requestId)), 'interactionSettled')
    }
  }

  clearAllInteractionDeliveries() {
    if (this.interactionDeliveries.size > 0) {
      for (const requestId of [...this.interactionDeliveries.keys()]) {
        this.clearInteractionDelivery(requestId)
      }
    }
    if (this.outboxEnabled) {
      this.supersedeOutbox((item) => item.type === 'interaction', 'shutdown')
    }
  }

  /** Deliver a pending-interaction reminder once, retrying with backoff while still pending. */
  queueInteractionNotification(run, request) {
    if (!this.notifyInteraction || this.stopping) return
    if (!run || typeof run.id !== 'string' || typeof run.sessionId !== 'string' || !run.sessionId) return
    const requestId = request?.requestId
    if (typeof requestId !== 'string' || !requestId) return
    if (this.outboxEnabled) {
      const key = 'interaction:' + requestId
      const existing = this.outbox.get(key)
      if (existing) return
      const now = this.now()
      const entry = {
        key,
        type: 'interaction',
        status: 'pending',
        sessionId: run.sessionId,
        runId: run.id,
        runIds: [run.id],
        requestId,
        generation: run.interactionGeneration || 0,
        attempts: 0,
        createdAt: now,
        updatedAt: now,
        nextAttemptAt: 0,
        lastError: '',
        messageId: '',
        deliveredAt: null,
        codes: [],
        batchId: '',
      }
      this.outbox.set(key, entry)
      this.attemptOutboxEntry(entry)
      return
    }
    const existing = this.interactionDeliveries.get(requestId)
    if (existing && (existing.delivered || existing.inFlight || existing.timer !== null)) return
    const entry = {
      requestId,
      runId: run.id,
      sessionId: run.sessionId,
      request,
      attempts: 0,
      inFlight: false,
      delivered: false,
      cancelled: false,
      timer: null,
    }
    this.interactionDeliveries.set(requestId, entry)
    this.attemptInteractionDelivery(entry)
  }

  attemptInteractionDelivery(entry) {
    if (!this.notifyInteraction || entry.cancelled || entry.delivered || entry.inFlight) return
    if (this.interactionDeliveries.get(entry.requestId) !== entry) return
    if (!this.isInteractionStillPending(entry.runId, entry.sessionId, entry.requestId)) {
      this.clearInteractionDelivery(entry.requestId)
      return
    }
    const run = this.runs.get(entry.runId)
    let text
    try {
      text = buildInteractionNotice(run, entry.request)
    } catch (error) {
      const msg = String(error?.message ?? error ?? 'unknown').replace(/[\r\n]+/g, ' ').slice(0, 120)
      this.diag('interaction notify ' + shortIdFor(run || { id: entry.runId }) + ': ' + msg)
      this.clearInteractionDelivery(entry.requestId)
      return
    }
    entry.inFlight = true
    entry.attempts += 1
    let hinted = false
    const onSuccess = (value) => {
      entry.inFlight = false
      entry.delivered = true
      const yieldable = hinted || isYieldableNotificationAck(value)
      if (entry.cancelled || this.interactionDeliveries.get(entry.requestId) !== entry) return
      if (!this.isInteractionStillPending(entry.runId, entry.sessionId, entry.requestId)) return
      if (yieldable) {
        this.emitAttention({
          type: 'interaction',
          sessionId: entry.sessionId,
          runId: entry.runId,
          requestId: entry.requestId,
        })
      }
    }
    const onFailure = (error) => {
      entry.inFlight = false
      if (entry.cancelled || !this.isInteractionStillPending(entry.runId, entry.sessionId, entry.requestId)) {
        this.clearInteractionDelivery(entry.requestId)
        return
      }
      const msg = String(error?.message ?? error ?? 'unknown').replace(/[\r\n]+/g, ' ').slice(0, 120)
      this.diag('interaction notify ' + shortIdFor(run || { id: entry.runId }) + ': ' + msg)
      this.scheduleInteractionRetry(entry)
    }
    let result
    try {
      result = this.notifyInteraction(entry.sessionId, text)
    } catch (error) {
      onFailure(error)
      return
    }
    if (result && (typeof result === 'object' || typeof result === 'function')) {
      let thenFn
      try {
        thenFn = result.then
      } catch (error) {
        onFailure(error)
        return
      }
      if (typeof thenFn === 'function') {
        hinted = hasYieldableNotificationHint(result)
        try {
          thenFn.call(result, onSuccess, onFailure)
        } catch (error) {
          onFailure(error)
        }
        return
      }
    }
    onSuccess(result)
  }

  scheduleInteractionRetry(entry) {
    if (entry.cancelled || entry.delivered || entry.inFlight || entry.timer !== null) return
    if (this.interactionDeliveries.get(entry.requestId) !== entry) return
    if (!this.notifyInteraction || !this.isInteractionStillPending(entry.runId, entry.sessionId, entry.requestId)) {
      this.clearInteractionDelivery(entry.requestId)
      return
    }
    const exponent = Math.min(Math.max(0, entry.attempts - 1), 10)
    const delay = Math.min(INTERACTION_NOTIFY_RETRY_BASE_MS * (2 ** exponent), INTERACTION_NOTIFY_RETRY_MAX_MS)
    let fired = false
    const timer = this.timers.setTimeout(() => {
      fired = true
      if (entry.timer === timer) entry.timer = null
      if (entry.cancelled || entry.delivered || entry.inFlight) return
      if (this.interactionDeliveries.get(entry.requestId) !== entry) return
      if (!this.isInteractionStillPending(entry.runId, entry.sessionId, entry.requestId)) {
        this.clearInteractionDelivery(entry.requestId)
        return
      }
      this.attemptInteractionDelivery(entry)
    }, delay)
    if (!fired && !entry.cancelled) {
      entry.timer = timer
      timer?.unref?.()
    }
  }

  /** List all interaction records (pending and settled) for a tracked run owned by the session. */
  listRequests(runId, sessionId) {
    const run = this.requireRun(runId, sessionId)
    try {
      return this.interactions.list(run.id, run.sessionId)
    } catch (error) {
      if (error instanceof InteractionError && error.code === 'notFound') return []
      throw error
    }
  }

  /** Fetch one interaction record for a tracked run owned by the session. */
  getRequest(runId, sessionId, requestId) {
    const run = this.requireRun(runId, sessionId)
    return this.interactions.get(run.id, run.sessionId, requestId)
  }

  /** Safe views of the session's remembered runs, newest first; with runId returns that one run. */
  listRuns(sessionId, { limit = 20, runId, recentSteps = 0 } = {}) {
    if (typeof sessionId !== 'string' || !sessionId) return []
    this.prune()
    if (runId !== undefined) {
      const run = this.requireRun(runId, sessionId)
      const view = runView(run)
      const count = Number.isFinite(recentSteps) ? Math.min(Math.max(Math.floor(recentSteps), 0), 20) : 0
      if (count > 0) {
        const observed = Array.isArray(run.observedSteps) ? run.observedSteps : []
        const steps = observed.slice(-count).map(recentStepView)
        view.steps = steps
        view.totalSteps = observed.length
        view.stepsTruncated = observed.length > steps.length
      }
      return [view]
    }
    const max = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 50) : 20
    return [...this.runs.values()]
      .filter((run) => run.sessionId === sessionId)
      .sort((left, right) => ((right.startedAt ?? 0) - (left.startedAt ?? 0))
        || ((right.updatedAt ?? 0) - (left.updatedAt ?? 0)))
      .slice(0, max)
      .map((run) => runView(run))
  }

  /**
   * Wait for the listed runs to settle, the timeout to elapse, or a plugin notice to be
   * handed to the same live session. Attention yields early without cancelling or settling
   * any run; timeout, completion, attention and launcher disposal all remove the waiter.
   */
  async waitRuns(runIds, sessionId, { timeoutMs = 30000 } = {}) {
    const runs = runIds.map((runId) => this.requireRun(runId, sessionId))
    const generations = runs.map((run) => run.generation)
    const pending = Promise.all(runs.map((run) => run.promise))
    let timer = null
    let timedOut = false
    let attention = null
    if (timeoutMs > 0) {
      const baseline = this.attentionSequence(sessionId)
      let done = false
      let wake
      const settledOrAttention = new Promise((resolve) => { wake = resolve })
      pending.then(() => {
        if (done) return
        done = true
        wake()
      }, () => {
        if (done) return
        done = true
        wake()
      })
      const unregister = this.addAttentionWaiter(sessionId, baseline, (event) => {
        if (done) return
        done = true
        attention = event
        wake()
      }, () => {
        if (done) return
        done = true
        wake()
      })
      try {
        if (!done) {
          await Promise.race([
            settledOrAttention,
            new Promise((resolve) => {
              timer = setTimeout(() => {
                if (!done) {
                  done = true
                  timedOut = true
                }
                resolve()
              }, timeoutMs)
              timer.unref?.()
            }),
          ])
        }
      } finally {
        unregister()
        if (timer) {
          clearTimeout(timer)
          timer = null
        }
      }
    }
    const views = runs.map((run, index) => {
      const generation = generations[index]
      const source = run.generation !== generation
        ? (this.settlementSnapshot(run, generation) || run)
        : run
      return runView(source, { includeFinalText: true })
    })
    for (let index = 0; index < runs.length; index += 1) {
      const run = runs[index]
      if (run.generation === generations[index] && run.status !== 'running') this.suppressCompletion(run)
    }
    const allDone = views.every((view) => view.status !== 'running')
    const yielded = Boolean(attention) && !allDone
    const result = { runs: views, allDone, timedOut: !allDone && !yielded && (timeoutMs === 0 || timedOut) }
    if (yielded) result.attention = attention
    return result
  }

  /** Cancel a running run owned by the session and return its safe view. */
  stopRun(runId, sessionId) {
    const run = this.requireRun(runId, sessionId)
    if (run.status !== 'running') throw new LaunchError(409, 'notRunning')
    run.suppressCompletion = true
    this.cancel(runId, sessionId)
    return runView(run)
  }

  detachPendingCompletion(run) {
    const entry = this.pendingCompletions.get(run.sessionId)
    if (!entry) return false
    const index = entry.runs.indexOf(run)
    if (index >= 0) entry.runs.splice(index, 1)
    if (!entry.runs.length) {
      if (entry.timer !== null) this.timers.clearTimeout(entry.timer)
      entry.timer = null
      this.pendingCompletions.delete(run.sessionId)
    }
    return true
  }

  isCompletionBatchOpen(entry) {
    if (!entry || entry.type !== 'completion' || typeof entry.key !== 'string') return false
    for (const batch of this.pendingCompletions.values()) {
      if (!batch || batch.outboxKey !== entry.key) continue
      if (batch.timer !== null && Array.isArray(batch.runs) && batch.runs.length > 0) return true
    }
    return false
  }

  removeRunFromCompletionOutbox(runId, reason) {
    if (!this.outboxEnabled || typeof runId !== 'string' || !runId) return false
    let changed = false
    for (const entry of this.outbox.values()) {
      if (entry.type !== 'completion') continue
      if (entry.status !== 'pending' && entry.status !== 'sent') continue
      const ids = Array.isArray(entry.runIds) && entry.runIds.length ? entry.runIds : [entry.runId]
      if (!ids.includes(runId) && entry.runId !== runId) continue
      const suppressed = Array.isArray(entry.suppressedRunIds) ? entry.suppressedRunIds : []
      if (entry.status === 'sent') {
        if (ids.length <= 1) {
          // Single-run sent notice can still be superseded before confirmation.
          if (this.markOutboxSuperseded(entry, reason)) changed = true
          continue
        }
        // A multi-run merged notice was already accepted into the live inbox as one atomic batch.
        // Keep its confirmation/requeue lifecycle for the other runs; only rebuild without consumed runs on retry.
        const nextSuppressed = [...new Set([...suppressed, runId])]
        const remaining = ids.filter((id) => id && !nextSuppressed.includes(id))
        if (!remaining.length) {
          if (this.markOutboxSuperseded(entry, reason)) changed = true
        } else if (nextSuppressed.length !== suppressed.length) {
          entry.suppressedRunIds = nextSuppressed
          entry.updatedAt = this.now()
          changed = true
        }
        continue
      }
      const remaining = ids.filter((id) => id && id !== runId && !suppressed.includes(id))
      if (!remaining.length) {
        if (this.markOutboxSuperseded(entry, reason)) changed = true
      } else {
        entry.runIds = remaining
        entry.runId = remaining[0]
        if (suppressed.length) entry.suppressedRunIds = suppressed.filter((id) => remaining.includes(id))
        entry.updatedAt = this.now()
        changed = true
      }
    }
    if (changed) this.persistLedger()
    return changed
  }

  /** Mark a finished run's result as already consumed by a tool call; its completion notice is dropped. */
  suppressCompletion(run) {
    if (!run) return
    run.suppressCompletion = true
    this.detachPendingCompletion(run)
    this.removeRunFromCompletionOutbox(run.id, 'suppressed')
  }

  scheduleCompletion(run) {
    if (!this.notifyCompletion || !run.background || run.completionNotified || run.suppressCompletion) return
    if (this.stopping || typeof run.sessionId !== 'string' || !run.sessionId) return
    run.completionNotified = true
    let entry = this.pendingCompletions.get(run.sessionId)
    if (entry && this.outboxEnabled) {
      const existing = entry.outboxKey ? this.outbox.get(entry.outboxKey) : null
      const open = existing && existing.status === 'pending'
        && (existing.attempts || 0) === 0 && !existing.messageId && !this.outboxInFlight.has(existing.key)
      if (!open) {
        // A batch that was already finalized/sent/delivered/superseded can never accept new runs.
        if (entry.timer !== null) this.timers.clearTimeout(entry.timer)
        entry.timer = null
        this.pendingCompletions.delete(run.sessionId)
        if (existing && existing.status === 'pending' && (existing.attempts || 0) === 0) {
          this.markOutboxSuperseded(existing, 'batchClosed')
        }
        entry = null
      }
    }
    if (!entry) {
      entry = { timer: null, runs: [], outboxKey: '' }
      this.pendingCompletions.set(run.sessionId, entry)
    }
    entry.runs.push(run)
    if (this.outboxEnabled) {
      const now = this.now()
      const outboxEntry = entry.outboxKey ? this.outbox.get(entry.outboxKey) : null
      if (!entry.outboxKey || !outboxEntry || outboxEntry.status !== 'pending') {
        const batchId = randomUUID()
        entry.outboxKey = 'completion:' + run.sessionId + ':' + batchId
        this.outbox.set(entry.outboxKey, {
          key: entry.outboxKey,
          type: 'completion',
          status: 'pending',
          sessionId: run.sessionId,
          runId: run.id,
          runIds: [run.id],
          requestId: '',
          generation: run.generation || 0,
          attempts: 0,
          createdAt: now,
          updatedAt: now,
          nextAttemptAt: now,
          lastError: '',
          messageId: '',
          deliveredAt: null,
          codes: [],
          batchId,
        })
      } else {
        if (!Array.isArray(outboxEntry.runIds)) outboxEntry.runIds = []
        if (!outboxEntry.runIds.includes(run.id)) {
          outboxEntry.runIds.push(run.id)
          outboxEntry.updatedAt = now
        }
        if (!outboxEntry.runId) outboxEntry.runId = run.id
      }
      // Persist terminal state + outbox intake before the 500ms merge window closes.
      this.persistLedger()
    }
    if (entry.timer !== null) return
    entry.timer = this.timers.setTimeout(() => {
      entry.timer = null
      this.flushCompletion(run.sessionId)
    }, COMPLETION_BATCH_MS)
    entry.timer?.unref?.()
  }

  flushCompletion(sessionId) {
    const entry = this.pendingCompletions.get(sessionId)
    if (!entry) return
    this.pendingCompletions.delete(sessionId)
    if (this.stopping || !this.notifyCompletion) return
    const runs = entry.runs.filter((run) => !run.suppressCompletion)
    if (!runs.length) return
    if (this.outboxEnabled) {
      if (!entry.outboxKey) return
      const outboxEntry = this.outbox.get(entry.outboxKey)
      if (!outboxEntry || outboxEntry.status !== 'pending') return
      const ids = runs.map((run) => run.id)
      if (outboxEntry.runIds.length !== ids.length || outboxEntry.runIds.some((id) => !ids.includes(id))) {
        outboxEntry.runIds = ids.slice()
        outboxEntry.runId = ids[0] || outboxEntry.runId
        outboxEntry.updatedAt = this.now()
      }
      outboxEntry.nextAttemptAt = 0
      this.attemptOutboxEntry(outboxEntry, { force: true, finalize: true })
      return
    }
    const fail = (error) => this.diag('completion notify ' + shortIdFor(runs[0]) + ': ' + String(error?.message ?? error).slice(0, 200))
    let text
    try {
      text = buildCompletionNotice(runs)
    } catch (error) {
      fail(error)
      return
    }
    let result
    try {
      result = this.notifyCompletion(sessionId, text)
    } catch (error) {
      fail(error)
      return
    }
    const hinted = Boolean(result && (typeof result === 'object' || typeof result === 'function')
      && typeof result.then === 'function' && hasYieldableNotificationHint(result))
    const notified = (value) => {
      if (!hinted && !isYieldableNotificationAck(value)) return
      const active = runs.filter((run) => !run.suppressCompletion
        && run.sessionId === sessionId
        && (run.status === 'done' || run.status === 'failed'))
      if (!active.length) return
      this.emitAttention({ type: 'completion', sessionId, runIds: active.map((run) => run.id) })
    }
    if (result && typeof result.then === 'function') {
      try {
        result.then(notified, fail)
      } catch (error) {
        fail(error)
      }
    } else {
      notified(result)
    }
  }

  start(input, cwd, { signal, background = false, workspace } = {}) {
    if (this.stopping) throw new LaunchError(503, 'unavailable')
    if (this.activeCount() >= MAX_CONCURRENT_RUNS) throw new LaunchError(429, 'tooManyRuns')
    const now = this.now()
    const id = randomUUID()
    const managed = Boolean(this.workspaces)
    const workspaceMeta = managed ? launchWorkspaceMeta(workspace, input.permission) : null
    let lease = null
    if (managed && workspaceMeta.writable) {
      try {
        lease = this.workspaces.leases.acquire({ cwd, runId: id, sessionId: input.sessionId })
      } catch (error) {
        throw workspaceLaunchError(error)
      }
      workspaceMeta.leased = true
    }
    let run
    try {
      run = {
        id,
        key: 'launch:' + id,
        sessionId: input.sessionId,
        harness: input.harness,
        model: input.model,
        modelFamily: input.harness === 'antigravity' ? parseAntigravityModel(input.model).modelFamily : input.model,
        effort: input.effort,
        permission: input.permission,
        prompt: input.prompt,
        turnPrompt: input.prompt,
        cwd,
        status: 'running',
        roundSource: 'start',
        continuation: { rootRunId: id, round: 1, source: 'start', startedAt: now },
        errorCode: '',
        error: '',
        errorDetail: '',
        result: null,
        finalText: '',
        externalId: '',
        startedAt: now,
        updatedAt: now,
        lastActivityAt: now,
        warnings: [],
        context: null,
        observedSteps: [],
        logSignature: '',
        roundStartedAt: null,
        notifiedWarningCodes: new Set(),
        pendingWarningCodes: new Set(),
        warningEpisodeSince: null,
        lastUserResponseAt: null,
        warningAutoStopTimer: null,
        warningAutoStopCanceled: false,
        controller: new AbortController(),
        timer: null,
        unlinkSignal: null,
        settled: false,
        background,
        suppressCompletion: false,
        completionNotified: false,
        turnCount: 1,
        generation: 1,
        interactionGeneration: 0,
        pendingInstructions: [],
        activeControl: null,
        steerInFlight: new Set(),
        steerSerial: Promise.resolve(),
        steerGates: new Set(),
        steerSeq: 0,
        inFlightRound: null,
        settlementSnapshots: new Map(),
        artifacts: new ArtifactStore({ harness: input.harness, now: () => this.now(), available: true }),
        ...(workspaceMeta ? { workspace: workspaceMeta } : {}),
      }
      let resolveSettled
      run.promise = new Promise((resolve) => { resolveSettled = resolve })
      run.resolveSettled = resolveSettled
      if (workspaceMeta?.mode === 'worktree' && workspaceMeta.workspaceId && typeof this.workspaces.bindRun === 'function') {
        this.workspaces.bindRun(workspaceMeta.workspaceId, id)
      }
      if (signal) {
        const cancel = () => {
          if (run.status === 'running') {
            try { run.controller.abort('cancelled') } catch { /* already aborted */ }
          }
        }
        if (signal.aborted) cancel()
        else {
          signal.addEventListener('abort', cancel, { once: true })
          run.unlinkSignal = () => signal.removeEventListener('abort', cancel)
        }
      }
    } catch (error) {
      if (lease) {
        try { this.workspaces?.leases?.release?.(lease) } catch (releaseError) {
          this.diag('lease release: ' + String(releaseError?.message ?? releaseError).replace(/[\r\n]+/g, ' ').slice(0, 160))
        }
      }
      throw error instanceof WorkspaceError ? workspaceLaunchError(error) : error
    }
    this.runs.set(id, run)
    this.revision += 1
    const timeoutMs = this.config.launchTimeoutMs
    this.armRunTimeout(run, timeoutMs)
    const generation = run.generation
    this.execute(run, cwd, timeoutMs)
      .finally(() => {
        this.releaseRunLease(run, lease)
        if (run.generation === generation) this.finishRun(run)
      })
      .catch(() => {})
    this.prune()
    this.persistLedger()
    return run
  }

  /** Replace the current turn's timeout timer so every turn gets its own deadline. */
  armRunTimeout(run, timeoutMs) {
    if (run.timer !== null && run.timer !== undefined) clearTimeout(run.timer)
    run.timer = null
    const controller = run.controller
    const generation = run.generation
    const timer = setTimeout(() => {
      if (run.controller === controller && run.generation === generation && run.status === 'running') {
        try { controller.abort('timeout') } catch { /* already aborted */ }
      }
    }, timeoutMs)
    timer.unref?.()
    run.timer = timer
  }

  /** Isolate a fresh steer chain and release gates still held by the old generation. */
  resetSteerChain(run) {
    if (!run) return
    run.steerSerial = Promise.resolve()
    const gates = run.steerGates
    run.steerGates = new Set()
    if (gates) {
      for (const gate of [...gates]) {
        try { gate.release() } catch { /* already released */ }
      }
      gates.clear()
    }
  }

  /** Drop queued instructions and the active control handle; release in-flight steer barriers. */
  clearPendingTurn(run, options) {
    if (!run) return
    const status = options?.status ?? 'cancelled'
    const reason = options?.reason ?? 'cancelled'
    this.settleRunInteractions(run.id, { status, reason })
    const hadQueued = Array.isArray(run.pendingInstructions) && run.pendingInstructions.length > 0
    run.pendingInstructions = []
    if (hadQueued) this.revision += 1
    run.activeControl = null
    this.resetSteerChain(run)
    const attempts = run.steerInFlight
    run.steerInFlight = new Set()
    if (attempts) {
      for (const attempt of [...attempts]) {
        try { attempt.release() } catch { /* already released */ }
      }
      attempts.clear()
    }
  }

  /** Clear warning episode state for a new turn without touching the run's status. */
  resetRoundWarnings(run) {
    run.warnings = []
    run.notifiedWarningCodes = new Set()
    run.pendingWarningCodes = new Set()
    run.warningEpisodeSince = null
    run.lastUserResponseAt = null
    this.clearWarningAutoStop(run, true)
    if (this.outboxEnabled) this.supersedeRunNotifications(run.id, ['watchdog'], 'roundChanged')
  }

  /** Ignore log steps from earlier turns when observing a newly started round. */
  resetRoundObservation(run) {
    run.observedSteps = []
    run.logSignature = ''
  }

  /** Immutable terminal snapshot for one generation, kept so stale waiters never observe a continued run. */
  captureSettlement(run) {
    const warnings = Array.isArray(run.warnings) ? [...run.warnings] : []
    const snapshot = { ...run, warnings }
    delete snapshot.settlementSnapshots
    Object.freeze(warnings)
    return Object.freeze(snapshot)
  }

  settlementSnapshot(run, generation) {
    const snapshots = run?.settlementSnapshots
    if (!snapshots || typeof snapshots.get !== 'function') return null
    return snapshots.get(generation) || null
  }

  /** Wait until in-flight steer attempts and the serialized steer chain have stabilized. */
  async waitForSteerAttempts(run) {
    while (true) {
      if (run.steerInFlight && run.steerInFlight.size > 0) {
        await Promise.all([...run.steerInFlight].map((attempt) => attempt.promise))
        continue
      }
      const serial = run.steerSerial
      if (serial && typeof serial.then === 'function') {
        await serial.catch(() => {})
        if (run.steerSerial === serial && !(run.steerInFlight && run.steerInFlight.size > 0)) break
        continue
      }
      break
    }
  }

  /** Remove a finished run from the pending completion batch before it is continued. */
  unscheduleCompletion(run) {
    const entry = this.pendingCompletions.get(run.sessionId)
    if (entry) {
      const index = entry.runs.indexOf(run)
      if (index >= 0) entry.runs.splice(index, 1)
      if (!entry.runs.length) {
        if (entry.timer !== null) this.timers.clearTimeout(entry.timer)
        entry.timer = null
        this.pendingCompletions.delete(run.sessionId)
      }
    }
    this.removeRunFromCompletionOutbox(run.id, 'continued')
  }

  /** Send one instruction to a live run owned by the session; calls for the same run are serialized in arrival order. */
  async steerRun(runId, sessionId, prompt) {
    const run = this.requireRun(runId, sessionId)
    run.steerSeq = (run.steerSeq || 0) + 1
    const generation = run.generation
    if (!run.steerSerial || typeof run.steerSerial.then !== 'function') run.steerSerial = Promise.resolve()
    const previous = run.steerSerial
    let release
    const gate = new Promise((resolve) => { release = resolve })
    if (!(run.steerGates instanceof Set)) run.steerGates = new Set()
    const gateEntry = { promise: gate, release: () => release() }
    const gates = run.steerGates
    gates.add(gateEntry)
    run.steerSerial = gate
    try {
      await previous.catch(() => {})
      return await this.steerRunSerialized(run, generation, prompt)
    } finally {
      gates.delete(gateEntry)
      release()
    }
  }

  async steerRunSerialized(run, generation, prompt) {
    const isLive = () => run.generation === generation && run.status === 'running'
    if (!isLive()) throw new LaunchError(409, 'notRunning')
    if (!Array.isArray(run.pendingInstructions)) run.pendingInstructions = []
    const control = run.pendingInstructions.length === 0 && run.harness === 'codex'
      && run.activeControl && typeof run.activeControl.steer === 'function'
      ? run.activeControl
      : null
    if (!control) {
      run.pendingInstructions.push(prompt)
      this.revision += 1
      return { delivery: 'queued' }
    }
    if (!run.steerInFlight) run.steerInFlight = new Set()
    const attempts = run.steerInFlight
    let release
    const attempt = { promise: new Promise((resolve) => { release = resolve }), release: () => release() }
    attempts.add(attempt)
    let outcome = null
    let failure = null
    try {
      outcome = await control.steer(prompt)
    } catch (error) {
      failure = error
    } finally {
      attempts.delete(attempt)
      release()
    }
    if (!isLive()) throw new LaunchError(409, 'notRunning')
    if (!failure && outcome && outcome.ok === true) {
      const now = this.now()
      run.updatedAt = now
      run.lastActivityAt = now
      this.revision += 1
      return { delivery: 'injected' }
    }
    if (!failure && outcome && outcome.reason === 'turnEnded') {
      if (!Array.isArray(run.pendingInstructions)) run.pendingInstructions = []
      run.pendingInstructions.push(prompt)
      this.revision += 1
      return { delivery: 'queued' }
    }
    const detail = failure
      ? String(failure?.message || failure || 'steer failed')
      : String(outcome?.detail || 'the external agent rejected the steer request')
    throw new LaunchError(502, 'steerFailed', detail)
  }

  /** Reopen a finished run's native session for another turn on the same run record. */
  continueRun(runId, sessionId, prompt) {
    const run = this.requireRun(runId, sessionId)
    if (run.status === 'running') throw new LaunchError(409, 'stillRunning')
    if (this.stopping) throw new LaunchError(503, 'unavailable')
    if (run.status === 'interrupted') {
      throw new LaunchError(409, 'interrupted', 'The run was interrupted by a host reload; verify the original native session and task state before starting a new run.')
    }
    if (this.activeCount() >= MAX_CONCURRENT_RUNS) throw new LaunchError(429, 'tooManyRuns')
    if (!run.externalId) throw new LaunchError(409, 'notResumable')
    const now = this.now()
    let lease = null
    let workspaceMeta = null
    if (this.workspaces && isWritablePermission(run.permission)) {
      try {
        const expectedCommonDir = this.workspaces.continuationRepository?.(run)
        lease = this.workspaces.leases.acquire({ cwd: run.cwd, runId: run.id, sessionId: run.sessionId, expectedCommonDir })
        // Verify the managed worktree registration/branch while the write lease is held, before any run state changes.
        this.workspaces.verifyContinuationWorktree?.(run)
      } catch (error) {
        if (lease) {
          try {
            this.workspaces.leases.release(lease)
          } catch (releaseError) {
            this.diag('lease release: ' + String(releaseError?.message ?? releaseError).replace(/[\r\n]+/g, ' ').slice(0, 160))
          }
          lease = null
        }
        throw workspaceLaunchError(error)
      }
      const base = normalizeWorkspaceView(run.workspace, { leased: true }) || { mode: 'in-place', owned: false, writable: true, leased: true }
      workspaceMeta = { ...base, writable: true, leased: true }
    } else if (this.workspaces && run.workspace) {
      workspaceMeta = { ...normalizeWorkspaceView(run.workspace, { leased: false }), leased: false }
    }
    try {
      // A terminal state set by execute may still be waiting for its microtask finalizer.
      if (!run.settled) this.finishRun(run)
      this.unscheduleCompletion(run)
      if (run.unlinkSignal) {
        run.unlinkSignal()
        run.unlinkSignal = null
      }
      run.status = 'running'
      run.errorCode = ''
      run.error = ''
      run.errorDetail = ''
      run.result = null
      run.finalText = ''
      run.warnings = []
      run.notifiedWarningCodes = new Set()
      run.pendingWarningCodes = new Set()
      run.warningEpisodeSince = null
      run.lastUserResponseAt = null
      this.clearWarningAutoStop(run, true)
      run.pendingInstructions = []
      run.activeControl = null
      run.steerInFlight = new Set()
      this.resetSteerChain(run)
      run.summary = ''
      beginFollowUp(run, prompt)
      run.roundSource = 'continue'
      run.continuation = {
        rootRunId: run.continuation?.rootRunId || run.id,
        round: run.turnCount,
        source: 'continue',
        startedAt: now,
      }
      run.startedAt = run.startedAt ?? now
      run.updatedAt = now
      run.lastActivityAt = now
      run.roundStartedAt = now
      run._hydrated = false
      run._hostInterrupted = false
      if (!run.artifacts) {
        run.artifacts = new ArtifactStore({ harness: run.harness, now: () => this.now(), available: true })
      } else {
        run.artifacts.available = true
        run.artifacts.settleRunning('done')
      }
      if (workspaceMeta) run.workspace = workspaceMeta
      this.resetRoundObservation(run)
      run.background = true
      run.completionNotified = false
      run.suppressCompletion = false
      run.settled = false
      run.generation = (run.generation || 0) + 1
      const generation = run.generation
      run.controller = new AbortController()
      let resolveSettled
      run.promise = new Promise((resolve) => { resolveSettled = resolve })
      run.resolveSettled = resolveSettled
      this.revision += 1
      this.persistLedger()
      const timeoutMs = this.config.launchTimeoutMs
      this.armRunTimeout(run, timeoutMs)
      this.execute(run, run.cwd, timeoutMs)
        .finally(() => {
          this.releaseRunLease(run, lease)
          if (run.generation === generation) this.finishRun(run)
        })
        .catch(() => {})
      return run
    } catch (error) {
      if (lease) {
        try { this.workspaces?.leases?.release?.(lease) } catch (releaseError) {
          this.diag('lease release: ' + String(releaseError?.message ?? releaseError).replace(/[\r\n]+/g, ' ').slice(0, 160))
        }
      }
      throw error
    }
  }

  /** Clear timers/listeners and resolve the run promise exactly once. */
  finishRun(run) {
    if (run.settled) return
    run.settled = true
    const clearOpts = run.status === 'done'
      ? { status: 'expired', reason: 'roundEnded' }
      : run.errorCode
        ? failureInteractionOptions(run.errorCode)
        : { status: 'cancelled', reason: 'cancelled' }
    this.clearPendingTurn(run, clearOpts)
    this.clearRunInteractionDeliveries(run.id)
    run.notifiedWarningCodes = new Set()
    run.pendingWarningCodes = new Set()
    run.warningEpisodeSince = null
    this.clearWarningAutoStop(run, true)
    if (run.timer) clearTimeout(run.timer)
    run.timer = null
    if (run.unlinkSignal) {
      run.unlinkSignal()
      run.unlinkSignal = null
    }
    if (!(run.settlementSnapshots instanceof Map)) run.settlementSnapshots = new Map()
    run.settlementSnapshots.set(run.generation, this.captureSettlement(run))
    if (this.outboxEnabled) this.supersedeRunNotifications(run.id, ['watchdog'], 'runEnded', { persist: false })
    if (typeof run.resolveSettled === 'function') run.resolveSettled(run)
    this.scheduleCompletion(run)
    if (this.outboxEnabled) this.persistLedger()
  }

  /** Cancel one running launch owned by the session without waiting for runner cleanup. */
  cancel(runId, sessionId) {
    const run = typeof runId === 'string' ? this.runs.get(runId) : undefined
    if (!run || (sessionId !== undefined && run.sessionId !== sessionId)) throw new LaunchError(404, 'notFound')
    if (run.status !== 'running') throw new LaunchError(409, 'notRunning')
    run.status = 'failed'
    run.errorCode = 'cancelled'
    run.error = ERROR_TEXT.cancelled
    run.errorDetail = ''
    run.updatedAt = this.now()
    run.warnings = []
    run.artifacts?.clear({ available: false })
    this.clearPendingTurn(run, { status: 'cancelled', reason: 'cancelled' })
    this.revision += 1
    try {
      run.controller.abort('cancelled')
    } catch {
      // already aborted
    }
    this.finishRun(run)
    return { runId: run.id, status: run.status, errorCode: run.errorCode }
  }

  async execute(run, cwd, timeoutMs) {
    const generation = run.generation
    const isCurrent = () => run.generation === generation
    const abortFailure = (signal) => new LaunchFailure(signal?.reason === 'timeout' ? 'timeout' : 'cancelled', 'aborted')
    const onStart = (externalId) => {
      if (!isCurrent() || run.status !== 'running') return
      const value = typeof externalId === 'string' ? externalId : ''
      if (!value) return
      if (!run.externalId) {
        run.externalId = value
        run.updatedAt = this.now()
        run.lastActivityAt = run.updatedAt
        this.revision += 1
      } else if (value === run.externalId) {
        run.updatedAt = this.now()
        run.lastActivityAt = run.updatedAt
        this.revision += 1
      }
      this.persistLedger()
    }
    const onContext = (context) => {
      if (!isCurrent() || run.status !== 'running' || !context || typeof context !== 'object') return
      const next = makeContext(context.used, context.window)
      if (!next) return
      run.context = next
      run.updatedAt = this.now()
      run.lastActivityAt = run.updatedAt
      this.revision += 1
    }
    const onEvent = (method, params) => {
      if (!isCurrent() || run.status !== 'running' || !run.artifacts) return
      const summaryChanged = run.harness === 'codex'
        ? run.artifacts.ingestCodexNotification(method, params)
        : run.artifacts.ingestAcpNotification(method, params)
      const now = this.now()
      run.lastActivityAt = Math.max(run.lastActivityAt ?? 0, now)
      if (summaryChanged) {
        run.updatedAt = now
        this.revision += 1
      }
    }
    try {
      if (run.subagentSnapshot === undefined) {
        const saved = this.defaultsStore?.read?.()
        run.subagentSnapshot = normalizeSubagentSettings(saved?.harnesses?.[run.harness])
        const savedThreshold = saved?.autoCompactThresholdTokens
        run.autoCompactThresholdTokens = typeof savedThreshold === 'number' && Number.isFinite(savedThreshold)
          ? savedThreshold
          : this.config.autoCompactThresholdTokens
      }
      const subagents = run.subagentSnapshot
      const autoCompactThresholdTokens = run.autoCompactThresholdTokens
      let prompt = typeof run.turnPrompt === 'string' ? run.turnPrompt : run.prompt
      while (true) {
        if (!isCurrent() || run.status !== 'running') return
        const previousRound = run.inFlightRound
        if (previousRound && typeof previousRound.then === 'function') {
          try { await previousRound } catch { /* previous round already reported through execute */ }
          if (!isCurrent() || run.status !== 'running') return
        }
        const resuming = (run.turnCount || 1) > 1
        const signal = run.controller.signal
        if (signal.aborted) throw abortFailure(signal)
        run.interactionGeneration = (run.interactionGeneration || 0) + 1
        const interactionGeneration = run.interactionGeneration
        this.advanceInteractionGeneration(run.id, interactionGeneration, { status: 'expired', reason: 'roundEnded' })
        let roundActive = true
        let roundHandle = null
        const onAbort = () => {
          if (!roundActive || !isCurrent()) return
          this.settleRoundInteractions(run.id, interactionGeneration, abortInteractionOptions(signal.reason, 'cancelled'))
        }
        signal.addEventListener('abort', onAbort, { once: true })
        const roundDecision = (descriptor) => {
          if (!isCurrent() || run.interactionGeneration !== interactionGeneration) {
            return Promise.resolve({ status: 'expired', reason: 'staleRound' })
          }
          if (!roundActive) {
            return Promise.resolve({ status: 'expired', reason: 'roundEnded' })
          }
          if (signal.aborted) {
            return Promise.resolve(abortInteractionOptions(signal.reason, 'aborted'))
          }
          if (run.status !== 'running') {
            if (this.stopping) return Promise.resolve({ status: 'cancelled', reason: 'shutdown' })
            if (run.status === 'done') return Promise.resolve({ status: 'expired', reason: 'roundEnded' })
            return Promise.resolve(failureInteractionOptions(run.errorCode))
          }
          try {
            if (!descriptor || typeof descriptor !== 'object' || Array.isArray(descriptor) || descriptor.harness !== run.harness) {
              this.diag('interaction rejected ' + shortIdFor(run) + ': invalidRequest')
              return Promise.resolve({ status: 'cancelled', reason: 'invalidRequest' })
            }
            const opened = this.interactions.open({
              runId: run.id,
              sessionId: run.sessionId,
              generation: interactionGeneration,
            }, descriptor)
            const now = this.now()
            run.updatedAt = now
            run.lastActivityAt = now
            this.revision += 1
            this.clearWarningEpisodeForInteraction(run)
            this.queueInteractionNotification(run, opened.request)
            return opened.outcome
          } catch (error) {
            const code = error instanceof InteractionError ? error.code : 'invalidRequest'
            if (code === 'staleRound') {
              return Promise.resolve({ status: 'expired', reason: 'staleRound' })
            }
            this.diag('interaction rejected ' + shortIdFor(run) + ': ' + code)
            return Promise.resolve({ status: 'cancelled', reason: 'invalidRequest' })
          }
        }
        const onControl = run.harness === 'codex'
          ? (handle) => {
              if (!roundActive || !isCurrent() || run.status !== 'running') return
              if (!handle || typeof handle.steer !== 'function') return
              roundHandle = handle
              run.activeControl = handle
            }
          : null
        const options = {
          command: run.harness === 'antigravity' ? this.config.agyCommand : this.config.codexCommand,
          cwd,
          model: run.model,
          effort: run.effort,
          prompt,
          permission: run.permission,
          subagents,
          autoCompactThresholdTokens,
          timeoutMs,
          signal,
          onStart,
          onEvent,
          requestDecision: roundDecision,
          ...(resuming
            ? (run.harness === 'codex'
                ? { resumeThreadId: run.externalId || '' }
                : { resumeSessionId: run.externalId || '' })
            : {}),
          ...(run.harness === 'antigravity' ? { onContext } : {}),
          ...(run.harness === 'codex' ? { onControl } : {}),
        }
        let result
        try {
          let runnerPromise
          try {
            runnerPromise = Promise.resolve(this.runActions[run.harness](options))
          } catch (error) {
            runnerPromise = Promise.reject(error)
          }
          run.inFlightRound = runnerPromise
          result = await runnerPromise
        } finally {
          roundActive = false
          signal.removeEventListener('abort', onAbort)
          if (roundHandle && run.activeControl === roundHandle) run.activeControl = null
          roundHandle = null
        }
        if (!isCurrent()) return
        if (signal.aborted && run.status === 'running') throw abortFailure(signal)
        if (run.status === 'running') {
          this.settleRoundInteractions(run.id, interactionGeneration, { status: 'expired', reason: 'roundEnded' })
          if (run.artifacts?.settleRunning('done')) this.revision += 1
        }
        while (true) {
          const steerSeq = run.steerSeq || 0
          await this.waitForSteerAttempts(run)
          if (!isCurrent() || run.status !== 'running') return
          if (signal.aborted) throw abortFailure(signal)
          if ((run.steerSeq || 0) === steerSeq) break
        }
        const queue = Array.isArray(run.pendingInstructions) ? run.pendingInstructions : []
        if (queue.length > 0) {
          prompt = queue.shift()
          run.pendingInstructions = queue
          beginFollowUp(run, prompt)
          run.roundSource = 'steer-queue'
          run.continuation = {
            rootRunId: run.continuation?.rootRunId || run.id,
            round: run.turnCount,
            source: 'steer-queue',
            startedAt: this.now(),
          }
          run.updatedAt = this.now()
          run.lastActivityAt = run.updatedAt
          run.roundStartedAt = run.updatedAt
          this.resetRoundObservation(run)
          this.resetRoundWarnings(run)
          run.controller = new AbortController()
          this.armRunTimeout(run, timeoutMs)
          this.revision += 1
          this.persistLedger()
          continue
        }
        run.result = result && typeof result === 'object' ? result : null
        run.finalText = typeof result?.finalText === 'string' ? result.finalText : ''
        run.status = 'done'
        run.errorCode = ''
        run.error = ''
        run.updatedAt = this.now()
        run.warnings = []
        this.revision += 1
        this.persistLedger()
        return
      }
    } catch (error) {
      if (!isCurrent()) return
      const code = error instanceof LaunchFailure ? error.code : 'unknown'
      if (code === 'cancelled' || code === 'timeout' || code === 'warningTimeout') {
        run.artifacts?.clear({ available: false })
      } else {
        run.artifacts?.settleRunning('failed')
      }
      this.clearPendingTurn(run, failureInteractionOptions(code))
      if (run.status !== 'running') return
      run.status = 'failed'
      run.errorCode = code
      run.error = ERROR_TEXT[code] || ERROR_TEXT.unknown
      run.updatedAt = this.now()
      run.warnings = []
      this.revision += 1
      const detail = error instanceof LaunchFailure ? error.detail : String(error?.message || error)
      run.errorDetail = detail ? String(detail).slice(0, 500) : ''
      this.diag(run.harness + ' launch ' + run.id.slice(0, 8) + ': ' + code + (detail ? ' - ' + String(detail).slice(0, 200) : ''))
      this.persistLedger()
    }
  }

  /** Project the live and hydrated records already in memory into owner navigation metadata. */
  listConversations(currentSessionId) {
    const byConversation = new Map()
    for (const run of this.runs.values()) {
      const { sessionId } = run
      if (typeof sessionId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)) continue
      const conversationId = conversationIdForRun(run)
      if (!conversationId) continue
      const updatedAt = Math.max(run.startedAt || 0, run.updatedAt || 0, run.lastActivityAt || 0)
      const entry = byConversation.get(conversationId) || { runs: [], updatedAt: 0, runningCount: 0 }
      entry.runs.push(run)
      if (updatedAt > entry.updatedAt) entry.updatedAt = updatedAt
      if (run.status === 'running') entry.runningCount += 1
      byConversation.set(conversationId, entry)
    }
    const conversations = Array.from(byConversation, ([conversationId, { runs, updatedAt, runningCount }]) => {
      let earliest = runs[0]
      let latest = runs[0]
      let latestAt = Math.max(latest.startedAt || 0, latest.updatedAt || 0, latest.lastActivityAt || 0)
      for (const run of runs) {
        const at = Math.max(run.startedAt || 0, run.updatedAt || 0, run.lastActivityAt || 0)
        if (at > latestAt) {
          latest = run
          latestAt = at
        }
        if ((run.startedAt ?? 0) < (earliest.startedAt ?? 0)) earliest = run
      }
      const sessionId = latest.sessionId
      const workspace = typeof latest.cwd === 'string' ? latest.cwd.split(/[\\/]+/).filter(Boolean).at(-1) : ''
      return {
        conversationId,
        sessionId,
        isCurrent: sessionId === currentSessionId,
        title: truncateText(earliest.title || earliest.prompt, MAX_LEDGER_TITLE_CHARS),
        workspace: /^[A-Za-z]:$/.test(workspace || '') ? '' : truncateText(workspace, 128),
        worktree: latest.workspace?.mode === 'worktree',
        harness: latest.harness === 'codex' || latest.harness === 'antigravity' ? latest.harness : '',
        model: truncateText(latest.model, 128),
        effort: truncateText(latest.effort, 48),
        runCount: runs.length,
        runningCount,
        updatedAt,
        status: runningCount ? 'running' : latest.status,
      }
    })
    conversations.sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent)
      || b.updatedAt - a.updatedAt || a.conversationId.localeCompare(b.conversationId))
    return { generatedAt: this.now(), currentSessionId, conversations }
  }

  /** Stable external-conversation id for one `/state` run, sharing the list grouping identity. */
  conversationIdForStateRun(run) {
    if (!run || typeof run !== 'object') return ''
    let launch = null
    if (typeof run.launchId === 'string' && run.launchId) launch = this.runs.get(run.launchId) || null
    if (!launch && typeof run.key === 'string' && run.key.startsWith('launch:')) {
      launch = this.runs.get(run.key.slice('launch:'.length)) || null
    }
    return conversationIdForRun(launch || run)
  }

  /** Merge tracked launches into a monitor snapshot for one DSH session id. */
  merge(snapshot, sessionId) {
    this.prune()
    if (this.runs.size === 0) {
      const source = Array.isArray(snapshot?.runs) ? snapshot.runs : []
      let hasRunning = false
      for (let i = 0; i < source.length; i += 1) {
        if (source[i] && source[i].status === 'running') {
          hasRunning = true
          break
        }
      }
      if (!hasRunning) {
        const scoped = scopeSnapshotToSession(snapshot, sessionId)
        return {
          ...scoped,
          runs: scoped.runs.map((run) => {
            const clone = cloneStateRun(run)
            if (!Array.isArray(clone.warnings)) clone.warnings = []
            if (!clone.control) clone.control = buildControlState(null, { logRun: clone })
            if (!clone.outputSummary) clone.outputSummary = mergedOutputSummary(null, clone, false)
            return clone
          }),
        }
      }
    }
    const merged = mergeLauncherRuns(snapshot, [...this.runs.values()], sessionId, snapshot.generatedAt ?? this.now(), {
      stallWarnAfterMs: this.config.stallWarnAfterMs,
      loopWarnRepeats: this.config.loopWarnRepeats,
    })
    const scoped = scopeSnapshotToSession(merged, sessionId)
    if (typeof sessionId === 'string' && sessionId && this.runs.size > 0 && Array.isArray(scoped.runs) && scoped.runs.length > 0) {
      const sessionLaunches = new Map()
      for (const launch of this.runs.values()) {
        if (!launch || launch.sessionId !== sessionId) continue
        sessionLaunches.set(launch.key || ('launch:' + launch.id), launch)
      }
      if (sessionLaunches.size > 0) {
        for (const run of scoped.runs) {
          if (!run || !run.launched || typeof run.key !== 'string') continue
          const launch = sessionLaunches.get(run.key)
          if (!launch || launch.sessionId !== sessionId) continue
          if (run.status === 'running' && this.interactions.pendingCount(launch.id) > 0) {
            run.warnings = []
          }
          try {
            const requests = this.interactions.list(launch.id, launch.sessionId)
            if (Array.isArray(requests) && requests.length > 0) {
              run.requests = requests
              let pendingApprovalCount = 0
              let pendingQuestionCount = 0
              for (const req of requests) {
                if (!req || req.status !== 'pending') continue
                if (req.type === 'question') pendingQuestionCount += 1
                else pendingApprovalCount += 1
              }
              if (run.control) {
                run.control = {
                  ...run.control,
                  pendingApprovalCount,
                  pendingQuestionCount,
                }
              }
            }
          } catch (error) {
            if (!(error instanceof InteractionError && error.code === 'notFound')) {
              this.diag('interactions list ' + shortIdFor(launch) + ': ' + String(error?.code || error?.message || error).slice(0, 120))
            }
          }
        }
      }
    }
    return scoped
  }

  /** Return bounded in-memory output/diff details for one run owned by the requested session. */
  getRunDetails(runId, sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) throw new LaunchError(400, 'invalidSession')
    if (typeof runId !== 'string' || !runId || runId.includes('..') || /[\\/]/.test(runId)) {
      throw new LaunchError(400, 'invalidRun')
    }
    let matchedLaunch = this.runs.get(runId) || null
    if (!matchedLaunch) {
      for (const candidate of this.runs.values()) {
        if (candidate && (candidate.key === runId || candidate.id === runId)) {
          matchedLaunch = candidate
          break
        }
      }
    }
    if (matchedLaunch) {
      if (matchedLaunch.sessionId !== sessionId) throw new LaunchError(404, 'notFound')
      if (matchedLaunch._hydrated) {
        return {
          runKey: matchedLaunch.key,
          harness: matchedLaunch.harness,
          status: matchedLaunch.status,
          available: false,
          reason: 'hydrated',
          revision: 0,
          summary: emptyOutputSummary(false),
          items: [],
        }
      }
      if (matchedLaunch.artifacts && matchedLaunch.artifacts.size > 0) {
        return {
          runKey: matchedLaunch.key,
          harness: matchedLaunch.harness,
          status: matchedLaunch.status,
          ...matchedLaunch.artifacts.details(),
        }
      }
      if (matchedLaunch.artifacts && matchedLaunch.artifacts.available === false) {
        return {
          runKey: matchedLaunch.key,
          harness: matchedLaunch.harness,
          status: matchedLaunch.status,
          available: false,
          reason: 'cleared',
          revision: matchedLaunch.artifacts.revision,
          summary: matchedLaunch.artifacts.summary(),
          items: [],
        }
      }
      const logDetails = matchedLaunch.externalId && typeof this.monitor?.detailsForExternalId === 'function'
        ? this.monitor.detailsForExternalId(matchedLaunch.harness, matchedLaunch.externalId)
        : null
      if (logDetails && logDetails.items.length > 0) {
        return {
          runKey: matchedLaunch.key,
          harness: matchedLaunch.harness,
          status: matchedLaunch.status,
          ...logDetails,
        }
      }
      const fallback = matchedLaunch.artifacts
        ? matchedLaunch.artifacts.details()
        : { available: false, revision: 0, summary: emptyOutputSummary(false), items: [] }
      return {
        runKey: matchedLaunch.key,
        harness: matchedLaunch.harness,
        status: matchedLaunch.status,
        ...fallback,
      }
    }

    // Check session-attributed log-only runs (strictly scoped to the requesting session).
    if (this.monitor && typeof this.monitor.snapshot === 'function') {
      const scoped = scopeSnapshotToSession(this.monitor.snapshot(sessionId), sessionId)
      const logRun = Array.isArray(scoped.runs)
        ? scoped.runs.find((item) => item && item.key === runId)
        : null
      if (logRun) {
        const logDetails = typeof this.monitor.detailsForKey === 'function'
          ? this.monitor.detailsForKey(logRun.key)
          : null
        return {
          runKey: logRun.key,
          harness: logRun.harness,
          status: logRun.status,
          ...(logDetails || { available: false, revision: 0, summary: emptyOutputSummary(false), items: [] }),
        }
      }
    }
    throw new LaunchError(404, 'notFound')
  }

  /** Abort probes and active runs, clear timers. Runners dispose their child processes. */
  stop() {
    if (this.stopping) return
    this.stopping = true
    this.stopWatchdog()
    this.clearAllInteractionDeliveries()
    for (const entry of this.pendingCompletions.values()) {
      if (entry.timer !== null) this.timers.clearTimeout(entry.timer)
    }
    this.pendingCompletions.clear()
    for (const controller of this.probeControls) controller.abort('shutdown')
    this.probeControls.clear()
    for (const run of this.runs.values()) {
      if (run.status === 'running' && this.outboxEnabled) run._hostInterrupted = true
    }
    // Persist still-running runs as interrupted before the in-memory legacy stop contract mutates them to failed/cancelled.
    if (this.outboxEnabled) this.persistLedger()
    for (const run of this.runs.values()) {
      run.artifacts?.clear({ available: false })
      this.clearPendingTurn(run, { status: 'cancelled', reason: 'shutdown' })
      if (run.status === 'running') {
        run.status = 'failed'
        run.errorCode = 'cancelled'
        run.error = ERROR_TEXT.cancelled
        run.updatedAt = this.now()
        run.warnings = []
        this.revision += 1
        try {
          run.controller.abort('shutdown')
        } catch {
          // already aborted
        }
      }
      if (this.outboxEnabled) this.supersedeRunNotifications(run.id, ['watchdog', 'interaction'], 'shutdown', { persist: false })
      this.finishRun(run)
    }
    this.cancelAttentionWaiters()
    if (this.outboxEnabled) {
      for (const key of [...this.outboxTimers.keys()]) this.clearOutboxTimer(key)
      // Pending completion items stay in the ledger for offline redelivery after the next startup.
      this.persistLedger()
    }
    this.optionsCache.promise = null
    try {
      this.workspaces?.dispose?.()
    } catch (error) {
      this.diag('workspace dispose: ' + String(error?.message ?? error).replace(/[\r\n]+/g, ' ').slice(0, 160))
    }
  }
}
