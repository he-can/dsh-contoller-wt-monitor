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
  return {
    push(method, params) {
      if (method === 'item/agentMessage/delta' || method === 'agentMessage/delta') {
        const delta = typeof params?.delta === 'string' ? params.delta : (typeof params?.text === 'string' ? params.text : '')
        if (delta) chunks += delta
        return
      }
      if (method === 'item/completed') {
        const item = params?.item
        if (isAgentMessageItem(item)) {
          const text = codexItemText(item)
          if (text) complete = text
        }
      }
    },
    text() {
      return complete || chunks
    },
  }
}

function turnAssistantText(turn) {
  const items = Array.isArray(turn?.items) ? turn.items : []
  for (let index = items.length - 1; index >= 0; index -= 1) {
    if (isAgentMessageItem(items[index])) {
      const text = codexItemText(items[index])
      if (text) return text
    }
  }
  return ''
}

function approvalDecision(permission, params) {
  const available = Array.isArray(params?.availableDecisions) ? params.availableDecisions : null
  if (permission === 'allow') {
    if (!available) return 'accept'
    if (available.includes('accept')) return 'accept'
    if (available.includes('acceptForSession')) return 'acceptForSession'
    return available.includes('decline') ? 'decline' : 'cancel'
  }
  if (available) {
    if (available.includes('decline')) return 'decline'
    if (available.includes('cancel')) return 'cancel'
  }
  return 'decline'
}

function requestHandler(permission) {
  return (method, params) => {
    switch (method) {
      case 'item/commandExecution/requestApproval':
      case 'item/fileChange/requestApproval':
        return { decision: approvalDecision(permission, params) }
      case 'execCommandApproval':
      case 'applyPatchApproval':
        return { decision: permission === 'allow' ? 'approved' : 'abort' }
      case 'item/permissions/requestApproval':
        return { permissions: {}, scope: 'turn' }
      case 'item/tool/requestUserInput':
        return { answers: {} }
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

function openClient({ command, cwd, permission, onNotification, args = CODEX_ARGS }) {
  let child
  try {
    child = spawnRpc({ command, args, cwd })
  } catch (error) {
    throw new LaunchFailure('spawn', String(error?.message || error))
  }
  return new JsonRpcLineClient(child, { onRequest: requestHandler(permission), onNotification })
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

/** Start one app-server thread, apply model and effort, run the prompt to completion. */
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
}) {
  const allow = permission === 'allow'
  let threadId = ''
  let turnId = ''
  let completedTurn = null
  let resolveTurn = null
  let rejectTurn = null
  let settled = false
  let turnStarted = false
  const finish = (fn, value) => {
    if (settled) return
    settled = true
    fn(value)
  }
  const messages = createCodexMessageCollector()
  const onNotification = (method, params) => {
    messages.push(method, params)
    if (method !== 'turn/completed' || !threadId || params?.threadId !== threadId) return
    const turn = params.turn
    if (!turn || typeof turn !== 'object') return
    if (!turnStarted) {
      completedTurn = turn
      return
    }
    if (turnId && turn.id !== turnId) return
    completedTurn = turn
    finish(resolveTurn, turn)
  }
  const client = openClient({
    command,
    cwd,
    permission,
    onNotification,
    args: [...CODEX_ARGS, ...codexSubagentArgs(subagents), ...codexAutoCompactArgs(autoCompactThresholdTokens)],
  })
  const unlink = linkAbort(signal, () => {
    client.dispose()
    if (turnStarted) {
      finish(rejectTurn, new LaunchFailure(signal.reason === 'timeout' ? 'timeout' : 'cancelled', 'aborted'))
    }
  })
  try {
    await initialize(client, Math.min(timeoutMs, 20000))
    const threadResult = await client.request('thread/start', {
      cwd,
      ephemeral: false,
      model,
      approvalPolicy: allow ? 'on-request' : 'never',
      sandbox: allow ? 'workspace-write' : 'read-only',
    }, Math.min(timeoutMs, 60000))
    threadId = typeof threadResult?.thread?.id === 'string' ? threadResult.thread.id : ''
    if (!threadId) throw new LaunchFailure('protocol', 'thread/start returned no thread id')
    if (onStart) onStart(threadId)
    const completion = new Promise((resolve, reject) => {
      resolveTurn = resolve
      rejectTurn = reject
    })
    client.exitPromise.then(() => {
      if (turnStarted) finish(rejectTurn, new LaunchFailure('protocol', 'app-server exited before turn completed'))
    })
    const startResult = await client.request('turn/start', {
      threadId,
      input: [{ type: 'text', text: prompt, text_elements: [] }],
      model,
      effort,
    }, Math.min(timeoutMs, 60000))
    turnId = typeof startResult?.turn?.id === 'string' ? startResult.turn.id : ''
    if (!turnId) throw new LaunchFailure('protocol', 'turn/start returned no turn id')
    turnStarted = true
    if (completedTurn && completedTurn.id === turnId) finish(resolveTurn, completedTurn)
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
    unlink()
    await client.dispose()
  }
}
