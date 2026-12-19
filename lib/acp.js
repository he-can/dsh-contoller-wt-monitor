/** Antigravity ACP client: options probe and one-shot prompted runs. */

import os from 'node:os'
import { JsonRpcLineClient, spawnRpc, linkAbort } from './rpc.js'
import { LaunchFailure } from './failure.js'
import {
  ANTIGRAVITY_SUBAGENT_POLICY_END, ANTIGRAVITY_SUBAGENT_POLICY_START, makeContext, parseAntigravityModel,
} from './parser.js'
import { normalizeSubagentSettings } from './defaults.js'

export const ACP_ARGS = Object.freeze(['acp', '--process-per-session', '--sandbox'])
export const ACP_FULL_ACCESS_ARGS = Object.freeze(['acp', '--process-per-session', '--dangerously-skip-permissions'])

/** CLI args for an ACP launch: readonly/auto keep --sandbox; allow removes it and skips permission prompts. */
export function acpArgsForPermission(permission) {
  return permission === 'allow' ? ACP_FULL_ACCESS_ARGS : ACP_ARGS
}

const CANCEL_OPTION_PREFIX = '__cancel__'
const MAX_OPTIONS = 20
const MAX_OPTION_ID_LEN = 256
const MAX_OPTION_LABEL_LEN = 200
const MAX_OPTION_KIND_LEN = 64
const TRUNCATION_MARK = '...[truncated]'
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/
const CONTROL_CHARS_GLOBAL = /[\u0000-\u001f\u007f-\u009f]+/g

const FALLBACK_EFFORTS = [
  { id: 'low', name: 'Low' },
  { id: 'medium', name: 'Medium' },
  { id: 'high', name: 'High' },
  { id: 'xhigh', name: 'Extra' },
]

const FALLBACK_MODELS = [
  ['gemini-4-neon', 'Gemini 4 Neon'],
  ['gemini-4-carbon', 'Gemini 4 Carbon'],
  ['gemini-4-hydrogen', 'Gemini 4 Hydrogen'],
  ['gemini-pro-orchestrator-neon', 'Orchestrator (Neon)'],
  ['gemini-pro-orchestrator', 'Orchestrator (Carbon)'],
  ['gemini-pro-orchestrator-argon', 'Orchestrator (Argon)'],
  ['claude-opus-5-5', 'Claude Opus 5.5'],
  ['claude-sonnet-5-5', 'Claude Sonnet 5.5'],
]

/** Static options used when the ACP probe fails. */
export function antigravityFallback() {
  return {
    models: FALLBACK_MODELS.map(([id, name]) => ({
      id,
      name,
      efforts: FALLBACK_EFFORTS.map((effort) => ({ ...effort })),
      defaultEffort: 'high',
    })),
    defaultModel: 'gemini-4-neon',
    defaultEffort: 'high',
  }
}

/** Convert an ACP session/new response into model and effort choices. */
export function extractAcpOptions(result) {
  const configOptions = Array.isArray(result?.configOptions) ? result.configOptions : []
  const modelOption = configOptions.find((option) => option && (option.id === 'model' || option.category === 'model'))
  const effortOption = configOptions.find((option) => option && (option.id === 'thought_level' || option.category === 'thought_level'))
  const efforts = effortOption && Array.isArray(effortOption.options)
    ? effortOption.options
      .filter((option) => option && typeof option.value === 'string' && option.value)
      .map((option) => ({ id: option.value, name: typeof option.name === 'string' && option.name ? option.name : option.value }))
    : []
  let models = []
  if (modelOption && Array.isArray(modelOption.options)) {
    models = modelOption.options
      .filter((option) => option && typeof option.value === 'string' && option.value)
      .map((option) => ({ id: option.value, name: typeof option.name === 'string' && option.name ? option.name : option.value }))
  }
  if (!models.length && Array.isArray(result?.models?.availableModels)) {
    const seen = new Map()
    for (const entry of result.models.availableModels) {
      if (!entry || typeof entry.modelId !== 'string') continue
      const parsed = parseAntigravityModel(entry.modelId)
      if (!parsed.modelFamily || seen.has(parsed.modelFamily)) continue
      seen.set(parsed.modelFamily, { id: parsed.modelFamily, name: typeof entry.name === 'string' && entry.name ? entry.name : parsed.modelFamily })
    }
    models = [...seen.values()]
  }
  const defaultEffort = typeof effortOption?.currentValue === 'string' ? effortOption.currentValue : ''
  const parsedCurrent = parseAntigravityModel(typeof result?.models?.currentModelId === 'string' ? result.models.currentModelId : '')
  const defaultModel = typeof modelOption?.currentValue === 'string' && modelOption.currentValue
    ? modelOption.currentValue
    : (parsedCurrent.modelFamily || models[0]?.id || '')
  return {
    models: models.map((model) => ({
      ...model,
      efforts: efforts.map((effort) => ({ ...effort })),
      defaultEffort: efforts.some((effort) => effort.id === defaultEffort) ? defaultEffort : (efforts[0]?.id || ''),
    })),
    defaultModel,
    defaultEffort,
    modelConfigId: typeof modelOption?.id === 'string' && modelOption.id ? modelOption.id : 'model',
    effortConfigId: typeof effortOption?.id === 'string' && effortOption.id ? effortOption.id : '',
  }
}

function cancelledOutcome() {
  return { outcome: { outcome: 'cancelled' } }
}

function safeGet(object, key) {
  if (!object || (typeof object !== 'object' && typeof object !== 'function')) return undefined
  try {
    return object[key]
  } catch {
    return undefined
  }
}

function truncateText(text, maxLen) {
  if (maxLen <= 0) return ''
  if (text.length <= maxLen) return text
  if (maxLen <= TRUNCATION_MARK.length) return text.slice(0, maxLen)
  return text.slice(0, maxLen - TRUNCATION_MARK.length) + TRUNCATION_MARK
}

function cleanLine(value, maxLen) {
  if (typeof value !== 'string') return ''
  const cleaned = value.replace(CONTROL_CHARS_GLOBAL, ' ').replace(/\s+/g, ' ').trim()
  return cleaned ? truncateText(cleaned, maxLen) : ''
}

function normalizePermissionOptions(params) {
  const rawOptions = safeGet(params, 'options')
  if (!Array.isArray(rawOptions)) return { options: [], choiceMap: new Map(), cancelId: '' }
  const options = []
  const choiceMap = new Map()
  const usedIds = new Set()
  for (let i = 0; i < rawOptions.length && options.length < MAX_OPTIONS; i += 1) {
    let entry
    try {
      entry = rawOptions[i]
    } catch {
      continue
    }
    if (!entry || typeof entry !== 'object') continue
    const optionId = safeGet(entry, 'optionId')
    if (
      typeof optionId !== 'string'
      || !optionId
      || !optionId.trim()
      || optionId.length > MAX_OPTION_ID_LEN
      || CONTROL_CHARS.test(optionId)
      || usedIds.has(optionId)
    ) {
      continue
    }
    usedIds.add(optionId)
    choiceMap.set(optionId, optionId)
    const label = cleanLine(safeGet(entry, 'name'), MAX_OPTION_LABEL_LEN)
      || truncateText(optionId, MAX_OPTION_LABEL_LEN)
    const option = { id: optionId, label }
    const kind = cleanLine(safeGet(entry, 'kind'), MAX_OPTION_KIND_LEN)
    if (kind) option.kind = kind
    options.push(option)
  }
  if (!options.length) return { options: [], choiceMap, cancelId: '' }
  let cancelId = CANCEL_OPTION_PREFIX
  while (usedIds.has(cancelId)) cancelId += '_'
  options.push({ id: cancelId, label: 'Cancel', kind: 'cancel' })
  return { options, choiceMap, cancelId }
}

function selectAutoPermissionOption(normalized) {
  const options = Array.isArray(normalized?.options) ? normalized.options : []
  const choiceMap = normalized?.choiceMap
  const cancelId = normalized?.cancelId
  const findByKind = (targetKind) => {
    for (const option of options) {
      if (!option || option.id === cancelId || option.kind !== targetKind) continue
      const rawOptionId = choiceMap?.get(option.id)
      if (typeof rawOptionId === 'string') return rawOptionId
    }
    return ''
  }
  const chosen = findByKind('allow_once') || findByKind('allow_always')
  if (chosen) return { outcome: { outcome: 'selected', optionId: chosen } }
  return cancelledOutcome()
}

/** Build the JSON-RPC server-request handler for ACP sessions (exported for unit tests). */
export function requestHandler(permission, _requestDecision, context = {}) {
  return (method, params) => {
    if (method !== 'session/request_permission') throw new Error('unsupported client request')
    if (permission !== 'auto' && permission !== 'allow') {
      return cancelledOutcome()
    }
    const activeSessionId = typeof context?.getSessionId === 'function' ? context.getSessionId() : ''
    const active = typeof activeSessionId === 'string' ? activeSessionId : ''
    if (!active) return cancelledOutcome()

    const reqSessionId = safeGet(params, 'sessionId')
    if (reqSessionId !== undefined && reqSessionId !== null) {
      if (typeof reqSessionId !== 'string') return cancelledOutcome()
      if (reqSessionId && reqSessionId !== active) return cancelledOutcome()
    }

    let normalized
    try {
      normalized = normalizePermissionOptions(params)
    } catch {
      return cancelledOutcome()
    }
    if (!normalized.options.length) return cancelledOutcome()

    return selectAutoPermissionOption(normalized)
  }
}

function classify(error, client, signal) {
  if (error instanceof LaunchFailure) return error
  if (signal?.aborted) return new LaunchFailure(signal.reason === 'timeout' ? 'timeout' : 'cancelled', 'aborted')
  if (client?.spawnError) return new LaunchFailure('spawn', String(client.spawnError.message || 'spawn failed'))
  if (error?.message === 'timeout') return new LaunchFailure('timeout', 'request timed out')
  return new LaunchFailure('protocol', String(error?.message || error))
}

function openClient({ command, cwd, permission, requestDecision, getSessionId, onNotification, env }) {
  let child
  try {
    child = spawnRpc({ command, args: acpArgsForPermission(permission), cwd, env })
  } catch (error) {
    throw new LaunchFailure('spawn', String(error?.message || error))
  }
  return new JsonRpcLineClient(child, {
    onRequest: requestHandler(permission, requestDecision, { getSessionId }),
    onNotification,
  })
}

/** Context usage carried by ACP session/update usage_update notifications. */
export function acpContextFromNotification(method, params) {
  if (method !== 'session/update') return null
  const update = params && typeof params === 'object' ? params.update : null
  if (!update || typeof update !== 'object' || update.sessionUpdate !== 'usage_update') return null
  return makeContext(update.used, update.size)
}

/**
 * Environment overrides for a launched Antigravity run; native auto-compaction only.
 * agy 1.5.31 in ACP mode ignores AGY_CLI_AUTO_COMPACT_OVERRIDE (only the TUI and --print modes read it,
 * and ACP has no equivalent option); kept for future agy versions.
 */
export function antigravityLaunchEnv(autoCompactThresholdTokens) {
  const threshold = Number(autoCompactThresholdTokens)
  if (!Number.isFinite(threshold) || threshold <= 0) return undefined
  return { ...process.env, AGY_CLI_AUTO_COMPACT_OVERRIDE: String(Math.round(threshold)) }
}

function contentText(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map((item) => (item && typeof item.text === 'string' ? item.text : '')).join('')
  if (content && typeof content === 'object' && typeof content.text === 'string') return content.text
  return ''
}

/**
 * Antigravity's ACP surface has no hard subagent toggle, so the policy is
 * prepended to the task as an explicit user instruction. This is advisory.
 */
export function composeAntigravityPrompt(prompt, subagents) {
  const settings = normalizeSubagentSettings(subagents)
  const lines = [ANTIGRAVITY_SUBAGENT_POLICY_START]
  if (!settings.allowSubagents) {
    lines.push('Do not start, invoke, delegate to, or define any subagents. Do not call subagent or swarm tools such as invoke_subagent, swarm, define_subagent, manage_subagents, or run_workflow. Do all work yourself.')
  } else {
    lines.push('You may use subagents only within these limits:')
    if (settings.maxDepth === 0) {
      lines.push('- Maximum nesting depth: 0. Do not start any subagents; complete the task yourself.')
    } else {
      lines.push('- Maximum nesting depth below you: ' + settings.maxDepth + ' level(s). ' + (settings.maxDepth === 1
        ? 'You may start direct subagents, but they must not start further subagents.'
        : 'Subagents at the deepest allowed level must not start further subagents.'))
    }
    lines.push('- At most ' + settings.maxConcurrent + ' subagent(s) may be running or alive at the same time.')
  }
  lines.push(ANTIGRAVITY_SUBAGENT_POLICY_END)
  return lines.join('\n') + '\n\n' + String(prompt ?? '')
}

/** Collect final assistant text from ACP session/update notifications. */
export function createAcpMessageCollector() {
  let chunks = ''
  let complete = ''
  return {
    push(method, params) {
      if (method !== 'session/update') return
      const update = params && typeof params === 'object' ? (params.update || params) : null
      if (!update || typeof update !== 'object') return
      const kind = update.sessionUpdate || update.type || ''
      if (kind === 'agent_message_chunk' || kind === 'agentMessageChunk') {
        chunks += contentText(update.content)
      } else if (kind === 'agent_message' || kind === 'agentMessage') {
        const text = contentText(update.content) || (typeof update.text === 'string' ? update.text : '')
        if (text) complete = text
      }
    },
    reset() {
      chunks = ''
      complete = ''
    },
    text() {
      return chunks || complete
    },
  }
}

/** Connect once, create a session, read its config options, then close it. */
export async function probeAntigravity({ command, cwd, timeoutMs = 15000, signal }) {
  const workdir = cwd || os.homedir()
  const client = openClient({ command, cwd: workdir, permission: 'readonly' })
  const unlink = linkAbort(signal, () => { client.dispose() })
  try {
    await client.request('initialize', { protocolVersion: 1, clientCapabilities: {} }, timeoutMs)
    const session = await client.request('session/new', { cwd: workdir, mcpServers: [] }, timeoutMs)
    const options = extractAcpOptions(session)
    if (!options.models.length) throw new LaunchFailure('protocol', 'session/new returned no models')
    if (typeof session?.sessionId === 'string' && session.sessionId) {
      try {
        await client.request('session/close', { sessionId: session.sessionId }, Math.min(timeoutMs, 3000))
      } catch {
        // Closing the probe session is best effort.
      }
    }
    return options
  } catch (error) {
    throw classify(error, client, signal)
  } finally {
    unlink()
    await client.dispose()
  }
}

/** Start or resume one ACP session, apply model and thought level for new sessions, run the prompt. */
export async function runAntigravity({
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
  onContext,
  onEvent,
  resumeSessionId,
  requestDecision,
}) {
  const targetSessionId = typeof resumeSessionId === 'string' ? resumeSessionId.trim() : ''
  const resuming = targetSessionId.length > 0
  const effectivePrompt = resuming ? String(prompt ?? '') : composeAntigravityPrompt(prompt, subagents)
  const messages = createAcpMessageCollector()
  let ignoreUpdates = false
  let sessionId = ''
  const client = openClient({
    command, cwd, permission, requestDecision,
    getSessionId: () => sessionId,
    env: antigravityLaunchEnv(autoCompactThresholdTokens),
    onNotification: (method, params) => {
      if (ignoreUpdates && method === 'session/update') return
      messages.push(method, params)
      if (typeof onContext === 'function') {
        const context = acpContextFromNotification(method, params)
        if (context) onContext(context)
      }
      if (typeof onEvent === 'function') {
        try { onEvent(method, params) } catch { /* observer failures must not break runs */ }
      }
    },
  })
  const unlink = linkAbort(signal, () => { client.dispose() })
  try {
    await client.request('initialize', { protocolVersion: 1, clientCapabilities: {} }, Math.min(timeoutMs, 20000))
    if (resuming) {
      let resumed
      let resumeMethod = 'session/resume'
      ignoreUpdates = true
      try {
        try {
          resumed = await client.request('session/resume', { sessionId: targetSessionId, cwd, mcpServers: [] }, Math.min(timeoutMs, 60000))
        } catch (error) {
          const isRpcError = Boolean(error && (typeof error.code === 'number' || typeof error.rpcMessage === 'string'))
          if (!isRpcError || signal?.aborted || client.closed || error?.message === 'timeout') throw error
          resumeMethod = 'session/load'
          resumed = await client.request('session/load', { sessionId: targetSessionId, cwd, mcpServers: [] }, Math.min(timeoutMs, 60000))
        }
      } finally {
        messages.reset()
        ignoreUpdates = false
      }
      const returnedSessionId = typeof resumed?.sessionId === 'string' && resumed.sessionId ? resumed.sessionId : ''
      if (returnedSessionId && returnedSessionId !== targetSessionId) {
        throw new LaunchFailure('protocol', `${resumeMethod} returned mismatched session id`)
      }
      sessionId = returnedSessionId || targetSessionId
      if (onStart) onStart(sessionId)
    } else {
      const session = await client.request('session/new', { cwd, mcpServers: [] }, Math.min(timeoutMs, 60000))
      sessionId = typeof session?.sessionId === 'string' ? session.sessionId : ''
      if (!sessionId) throw new LaunchFailure('protocol', 'session/new returned no session id')
      if (onStart) onStart(sessionId)
      const configOptions = Array.isArray(session?.configOptions) ? session.configOptions : []
      const modelOption = configOptions.find((option) => option && (option.id === 'model' || option.category === 'model'))
      const effortOption = configOptions.find((option) => option && (option.id === 'thought_level' || option.category === 'thought_level'))
      try {
        if (modelOption) {
          await client.request('session/set_config_option', {
            sessionId,
            configId: typeof modelOption.id === 'string' && modelOption.id ? modelOption.id : 'model',
            value: model,
          }, Math.min(timeoutMs, 20000))
        }
        if (effortOption) {
          await client.request('session/set_config_option', {
            sessionId,
            configId: typeof effortOption.id === 'string' && effortOption.id ? effortOption.id : 'thought_level',
            value: effort,
          }, Math.min(timeoutMs, 20000))
        }
      } catch (error) {
        throw new LaunchFailure('options', String(error?.message || error))
      }
    }
    const result = await client.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: effectivePrompt }],
    }, timeoutMs)
    const stopReason = typeof result?.stopReason === 'string' ? result.stopReason : ''
    if (stopReason === 'end_turn' || stopReason === 'max_tokens' || stopReason === '') {
      return { stopReason, finalText: messages.text() }
    }
    throw new LaunchFailure('stopped', 'stop reason ' + stopReason)
  } catch (error) {
    throw classify(error, client, signal)
  } finally {
    unlink()
    await client.dispose()
  }
}
