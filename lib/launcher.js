/** Launches external agents from the panel and merges their in-memory state into snapshots. */

import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { DEFAULT_CONFIG, normalizeConfig, normalizePrompt, promptsMatch, promptsMatchNormalized, scopeSnapshotToSession } from './monitor.js'
import { clipSummary, makeContext, parseAntigravityModel, truncateText } from './parser.js'
import { LaunchFailure } from './failure.js'
import { probeAntigravity, runAntigravity, antigravityFallback } from './acp.js'
import { probeCodex, runCodex, codexFallback } from './codex.js'
import { normalizeSubagentSettings } from './defaults.js'

export const MAX_PROMPT_CHARS = 20000
export const MAX_CONCURRENT_RUNS = 4
const OPTIONS_TTL_MS = 5 * 60 * 1000
const OPTIONS_FALLBACK_TTL_MS = 30 * 1000
const MAX_TRACKED_RUNS = 100
export const COMPLETION_BATCH_MS = 500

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
  unknown: 'The external agent run failed.',
}

/** HTTP-visible launch rejection with a stable error code. */
export class LaunchError extends Error {
  constructor(status, code) {
    super(code)
    this.name = 'LaunchError'
    this.status = status
    this.code = code
  }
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
  if (permission !== 'readonly' && permission !== 'allow') return { error: 'invalidPermission' }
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

function shortIdFor(run) {
  const textId = String(run.externalId || run.id || '')
  const short = run.harness === 'codex' ? textId.slice(-8) : textId.slice(0, 8)
  return short || '--------'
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
  launch.observedSteps = Array.isArray(logRun.steps) ? logRun.steps : []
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
  if (run.status === 'done') {
    const finalText = typeof run.finalText === 'string' ? run.finalText : ''
    view.summary = clipSummary(finalText)
    if (includeFinalText) view.finalText = finalText
  } else if (run.status === 'failed') {
    view.errorCode = run.errorCode || ''
    view.error = run.error || ''
    view.errorDetail = run.errorDetail || ''
  }
  return view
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
  for (const key of Object.keys(clone)) {
    if (key.startsWith('_')) delete clone[key]
  }
  return clone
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
    if (!launch || (launch.status !== 'running' && launch.status !== 'done' && launch.status !== 'failed')) continue
    if (launch.status !== 'running' && (launch.updatedAt ?? launch.startedAt ?? 0) < cutoff) continue
    const logRun = findLogRunForLaunch(launch, list, usedLogRuns, byExternalId)
    if (logRun) {
      usedLogRuns.add(logRun)
      logRun.key = launch.key || ('launch:' + launch.id)
      if (launch.sessionId === sessionId && !logRun.matched) {
        logRun.matched = true
        logRun.matchedTool = launch.harness
        matchedCount += 1
      }
      if (!logRun.model) logRun.model = launch.model || ''
      if (!logRun.modelFamily) logRun.modelFamily = launch.modelFamily || launch.model || ''
      if (!logRun.effort) logRun.effort = launch.effort || ''
      if (!logRun.summary && launch.finalText) logRun.summary = clipSummary(launch.finalText)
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
      observeLaunchProgress(launch, logRun)
      launchMeta.set(logRun.key, { launch, observable: true })
      continue
    }
    const matched = Boolean(sessionId) && launch.sessionId === sessionId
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
      title: truncateText(launch.prompt || '', 110),
      summary: launch.status === 'done' ? clipSummary(launch.finalText || '') : '',
      lastStep: null,
      steps: [],
      tokens: { input: 0, cacheRead: 0, output: 0, total: 0 },
      context: launch.context ? { ...launch.context } : null,
      error: launch.status === 'failed' ? (launch.error || ERROR_TEXT[launch.errorCode] || ERROR_TEXT.unknown) : '',
      errorCode: launch.errorCode || '',
      stepCount: 0,
      externalId: launch.externalId || launch.id || '',
      shortId: shortIdFor(launch),
      matched,
      matchedTool: matched ? launch.harness : null,
      launched: true,
      permission: launch.permission,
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
          steps: meta.observable ? run.steps : (launch.observedSteps || run.steps),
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
  } = {}) {
    this.monitor = monitor
    this.config = normalizeConfig(config)
    this.logger = logger
    this.now = now
    this.notify = typeof notify === 'function' ? notify : null
    this.notifyCompletion = typeof notifyCompletion === 'function' ? notifyCompletion : null
    this.runs = new Map()
    this.pendingCompletions = new Map()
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
      if (run.status !== 'running') {
        run.warnings = []
        run.notifiedWarningCodes = new Set()
        run.pendingWarningCodes = new Set()
        run.warningEpisodeSince = null
        this.clearWarningAutoStop(run, true)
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
      return
    }
    if (!this.notify) return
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
    const succeed = () => {
      for (const code of sentCodes) pending.delete(code)
      if (run.status !== 'running') return
      for (const code of sentCodes) previous.add(code)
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
    if (result && typeof result.then === 'function') {
      try {
        result.then(succeed, fail)
      } catch (error) {
        fail(error)
      }
    } else {
      succeed()
    }
  }

  prune() {
    if (this.runs.size === 0) return
    const now = this.now()
    const cutoff = now - Math.max(this.config.lookbackHours * 3600000, 3600000)
    let removed = false
    for (const [id, run] of this.runs) {
      if (run.status !== 'running' && (run.updatedAt ?? run.startedAt ?? 0) < cutoff) {
        this.runs.delete(id)
        removed = true
      }
    }
    if (this.runs.size <= MAX_TRACKED_RUNS) {
      if (removed) this.revision += 1
      return
    }
    const finished = [...this.runs.values()]
      .filter((run) => run.status !== 'running')
      .sort((left, right) => (left.updatedAt ?? 0) - (right.updatedAt ?? 0))
    let excess = this.runs.size - MAX_TRACKED_RUNS
    for (const run of finished) {
      if (excess <= 0) break
      this.runs.delete(run.id)
      excess -= 1
      removed = true
    }
    if (removed) this.revision += 1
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

  /** Start a validated run in the given workspace and wait until it settles. */
  async runAndWait(input, { cwd, signal } = {}) {
    const prepared = this.prepareRun(input, cwd)
    const run = this.start(prepared.input, prepared.cwd, { signal })
    return run.promise
  }

  /** Start a validated run without linking it to the caller's abort signal. */
  startBackground(input, { cwd } = {}) {
    const prepared = this.prepareRun(input, cwd)
    return this.start(prepared.input, prepared.cwd, { background: true })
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

  /** Wait for the listed runs to settle or the timeout to elapse; never cancels on timeout. */
  async waitRuns(runIds, sessionId, { timeoutMs = 30000 } = {}) {
    const runs = runIds.map((runId) => this.requireRun(runId, sessionId))
    const pending = Promise.all(runs.map((run) => run.promise))
    let timer = null
    let timedOut = false
    if (timeoutMs > 0) {
      await Promise.race([
        pending,
        new Promise((resolve) => {
          timer = setTimeout(() => {
            timedOut = true
            resolve()
          }, timeoutMs)
          timer.unref?.()
        }),
      ])
      if (timer) clearTimeout(timer)
    }
    const views = runs.map((run) => runView(run, { includeFinalText: true }))
    for (const run of runs) {
      if (run.status !== 'running') this.suppressCompletion(run)
    }
    const allDone = views.every((view) => view.status !== 'running')
    return { runs: views, allDone, timedOut: !allDone && (timeoutMs === 0 || timedOut) }
  }

  /** Cancel a running run owned by the session and return its safe view. */
  stopRun(runId, sessionId) {
    const run = this.requireRun(runId, sessionId)
    if (run.status !== 'running') throw new LaunchError(409, 'notRunning')
    run.suppressCompletion = true
    this.cancel(runId, sessionId)
    return runView(run)
  }

  /** Mark a finished run's result as already consumed by a tool call; its completion notice is dropped. */
  suppressCompletion(run) {
    if (!run) return
    run.suppressCompletion = true
    const entry = this.pendingCompletions.get(run.sessionId)
    if (!entry) return
    const index = entry.runs.indexOf(run)
    if (index >= 0) entry.runs.splice(index, 1)
    if (!entry.runs.length) {
      if (entry.timer !== null) this.timers.clearTimeout(entry.timer)
      entry.timer = null
      this.pendingCompletions.delete(run.sessionId)
    }
  }

  scheduleCompletion(run) {
    if (!this.notifyCompletion || !run.background || run.completionNotified || run.suppressCompletion) return
    if (this.stopping || typeof run.sessionId !== 'string' || !run.sessionId) return
    run.completionNotified = true
    let entry = this.pendingCompletions.get(run.sessionId)
    if (!entry) {
      entry = { timer: null, runs: [] }
      this.pendingCompletions.set(run.sessionId, entry)
    }
    entry.runs.push(run)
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
    if (result && typeof result.then === 'function') {
      try {
        result.then(undefined, fail)
      } catch (error) {
        fail(error)
      }
    }
  }

  start(input, cwd, { signal, background = false } = {}) {
    if (this.stopping) throw new LaunchError(503, 'unavailable')
    if (this.activeCount() >= MAX_CONCURRENT_RUNS) throw new LaunchError(429, 'tooManyRuns')
    const now = this.now()
    const id = randomUUID()
    const run = {
      id,
      key: 'launch:' + id,
      sessionId: input.sessionId,
      harness: input.harness,
      model: input.model,
      modelFamily: input.harness === 'antigravity' ? parseAntigravityModel(input.model).modelFamily : input.model,
      effort: input.effort,
      permission: input.permission,
      prompt: input.prompt,
      cwd,
      status: 'running',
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
    }
    let resolveSettled
    run.promise = new Promise((resolve) => { resolveSettled = resolve })
    run.resolveSettled = resolveSettled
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
    this.runs.set(id, run)
    this.revision += 1
    const timeoutMs = this.config.launchTimeoutMs
    run.timer = setTimeout(() => {
      if (run.status === 'running') run.controller.abort('timeout')
    }, timeoutMs)
    run.timer.unref?.()
    this.execute(run, cwd, timeoutMs)
      .finally(() => { this.finishRun(run) })
      .catch(() => {})
    this.prune()
    return run
  }

  /** Clear timers/listeners and resolve the run promise exactly once. */
  finishRun(run) {
    if (run.settled) return
    run.settled = true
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
    if (typeof run.resolveSettled === 'function') run.resolveSettled(run)
    this.scheduleCompletion(run)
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
    const onStart = (externalId) => {
      if (run.status !== 'running') return
      const value = typeof externalId === 'string' ? externalId : ''
      if (value && !run.externalId) {
        run.externalId = value
        run.updatedAt = this.now()
        run.lastActivityAt = run.updatedAt
        this.revision += 1
      }
    }
    const onContext = (context) => {
      if (run.status !== 'running' || !context || typeof context !== 'object') return
      const next = makeContext(context.used, context.window)
      if (!next) return
      run.context = next
      run.updatedAt = this.now()
      run.lastActivityAt = run.updatedAt
      this.revision += 1
    }
    try {
      const saved = this.defaultsStore?.read?.()
      const subagents = normalizeSubagentSettings(saved?.harnesses?.[run.harness])
      const savedThreshold = saved?.autoCompactThresholdTokens
      const autoCompactThresholdTokens = typeof savedThreshold === 'number' && Number.isFinite(savedThreshold)
        ? savedThreshold
        : this.config.autoCompactThresholdTokens
      const result = await this.runActions[run.harness]({
        command: run.harness === 'antigravity' ? this.config.agyCommand : this.config.codexCommand,
        cwd,
        model: run.model,
        effort: run.effort,
        prompt: run.prompt,
        permission: run.permission,
        subagents,
        autoCompactThresholdTokens,
        timeoutMs,
        signal: run.controller.signal,
        onStart,
        ...(run.harness === 'antigravity' ? { onContext } : {}),
      })
      if (run.status === 'running') {
        run.result = result && typeof result === 'object' ? result : null
        run.finalText = typeof result?.finalText === 'string' ? result.finalText : ''
        run.status = 'done'
        run.errorCode = ''
        run.error = ''
        run.updatedAt = this.now()
        run.warnings = []
        this.revision += 1
      }
    } catch (error) {
      if (run.status !== 'running') return
      const code = error instanceof LaunchFailure ? error.code : 'unknown'
      run.status = 'failed'
      run.errorCode = code
      run.error = ERROR_TEXT[code] || ERROR_TEXT.unknown
      run.updatedAt = this.now()
      run.warnings = []
      this.revision += 1
      const detail = error instanceof LaunchFailure ? error.detail : String(error?.message || error)
      run.errorDetail = detail ? String(detail).slice(0, 500) : ''
      this.diag(run.harness + ' launch ' + run.id.slice(0, 8) + ': ' + code + (detail ? ' - ' + String(detail).slice(0, 200) : ''))
    }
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
            return clone
          }),
        }
      }
    }
    const merged = mergeLauncherRuns(snapshot, [...this.runs.values()], sessionId, snapshot.generatedAt ?? this.now(), {
      stallWarnAfterMs: this.config.stallWarnAfterMs,
      loopWarnRepeats: this.config.loopWarnRepeats,
    })
    return scopeSnapshotToSession(merged, sessionId)
  }

  /** Abort probes and active runs, clear timers. Runners dispose their child processes. */
  stop() {
    if (this.stopping) return
    this.stopping = true
    this.stopWatchdog()
    for (const entry of this.pendingCompletions.values()) {
      if (entry.timer !== null) this.timers.clearTimeout(entry.timer)
    }
    this.pendingCompletions.clear()
    for (const controller of this.probeControls) controller.abort('shutdown')
    this.probeControls.clear()
    for (const run of this.runs.values()) {
      if (run.status === 'running') {
        run.status = 'failed'
        run.errorCode = 'cancelled'
        run.error = ERROR_TEXT.cancelled
        run.updatedAt = this.now()
        run.warnings = []
        try {
          run.controller.abort('shutdown')
        } catch {
          // already aborted
        }
      }
      this.finishRun(run)
    }
    this.optionsCache.promise = null
  }
}
