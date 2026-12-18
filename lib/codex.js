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
  steerGraceMs = 1000,
  steerTimeoutMs = 10000,
}) {
  const allow = permission === 'allow'
  const approvalPolicy = allow ? 'on-request' : 'never'
  const sandbox = allow ? 'workspace-write' : 'read-only'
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
    scheduleCompletion(turn)
  }
  const client = openClient({
    command,
    cwd,
    permission,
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
