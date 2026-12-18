import fs from 'node:fs'
import readline from 'node:readline'

const configFile = process.env.FAKE_ACP_CONFIG || ''
const config = configFile ? JSON.parse(fs.readFileSync(configFile, 'utf8')) : {}
const mode = config.mode || 'normal'
const logFile = config.logFile || ''
const readyFile = config.readyFile || ''
const requestId = config.requestId ?? 901
const delayMs = Number(config.delayMs || 0)
const exitAfterReadyMs = Number(config.exitAfterReadyMs || 0)

const log = (entry) => {
  if (!logFile) return
  fs.appendFileSync(logFile, JSON.stringify(entry) + '\n', 'utf8')
}

const send = (payload) => {
  process.stdout.write(JSON.stringify(payload) + '\n')
}

const markReady = () => {
  if (!readyFile) return
  fs.writeFileSync(readyFile, JSON.stringify({ sent: true, id: requestId, pid: process.pid }), 'utf8')
}

let activeSessionId = ''
let pendingPromptId = null
let pendingNewSessionId = null
let preSessionText = ''

function formatOutcome(message) {
  if (message.error) return 'ERROR:' + JSON.stringify(message.error)
  const outcome = message.result?.outcome
  if (outcome?.outcome === 'selected') return 'RESULT:' + outcome.optionId
  if (outcome?.outcome === 'cancelled') return 'CANCELLED'
  return 'UNEXPECTED:' + JSON.stringify(message.result)
}

function sendNewSessionResult(id) {
  activeSessionId = config.sessionId || 'sess-pending-1'
  send({
    jsonrpc: '2.0',
    id,
    result: {
      sessionId: activeSessionId,
      configOptions: [
        { id: 'model', category: 'model', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }] },
        { id: 'thought_level', category: 'thought_level', currentValue: 'high', options: [{ value: 'high', name: 'High' }] },
      ],
    },
  })
}

function sendPermissionRequest() {
  const params = config.params ?? {}
  log({ kind: 'sent-permission', id: requestId })
  send({ jsonrpc: '2.0', id: requestId, method: 'session/request_permission', params })
  markReady()
  if (exitAfterReadyMs > 0) {
    setTimeout(() => process.exit(2), exitAfterReadyMs)
  }
}

const rl = readline.createInterface({ input: process.stdin })
rl.on('line', (line) => {
  let message
  try {
    message = JSON.parse(line)
  } catch {
    return
  }
  if (!message || typeof message !== 'object') return

  if (message.id === requestId && typeof message.method !== 'string') {
    log({ kind: 'response', message })
    const summary = formatOutcome(message)
    if (pendingNewSessionId !== null) {
      preSessionText = summary
      const id = pendingNewSessionId
      pendingNewSessionId = null
      sendNewSessionResult(id)
      return
    }
    if (pendingPromptId !== null) {
      const id = pendingPromptId
      pendingPromptId = null
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: activeSessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: summary } } },
      })
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
    }
    return
  }

  if (message.id === 902 && typeof message.method !== 'string') {
    log({ kind: 'unsupported-response', message })
    if (pendingPromptId !== null) {
      const id = pendingPromptId
      pendingPromptId = null
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: activeSessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'UNSUPPORTED:' + (message.error?.code ?? 'none') } } },
      })
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
    }
    return
  }

  log({ kind: 'request', method: message.method, id: message.id })

  if (message.method === 'initialize') {
    send({ jsonrpc: '2.0', id: message.id, result: {} })
    return
  }

  if (message.method === 'session/new') {
    if (mode === 'pre-session') {
      pendingNewSessionId = message.id
      sendPermissionRequest()
      return
    }
    sendNewSessionResult(message.id)
    return
  }

  if (message.method === 'session/resume') {
    activeSessionId = String(message.params?.sessionId || config.sessionId || 'sess-pending-1')
    send({ jsonrpc: '2.0', id: message.id, result: { sessionId: activeSessionId } })
    return
  }

  if (message.method === 'session/set_config_option') {
    send({ jsonrpc: '2.0', id: message.id, result: {} })
    return
  }

  if (message.method === 'session/prompt') {
    if (mode === 'normal') {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: activeSessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'OK:no-permission' } } },
      })
      send({ jsonrpc: '2.0', id: message.id, result: { stopReason: 'end_turn' } })
      return
    }
    if (mode === 'pre-session') {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: activeSessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'PRE:' + preSessionText } } },
      })
      send({ jsonrpc: '2.0', id: message.id, result: { stopReason: 'end_turn' } })
      return
    }
    pendingPromptId = message.id
    if (mode === 'unsupported') {
      send({ jsonrpc: '2.0', id: 902, method: 'session/unknown_client_op', params: { x: 1 } })
      return
    }
    if (mode === 'delay-permission' && delayMs > 0) {
      setTimeout(sendPermissionRequest, delayMs)
      return
    }
    sendPermissionRequest()
    return
  }

  if (message.id !== undefined) {
    send({ jsonrpc: '2.0', id: message.id, result: {} })
  }
})

rl.on('close', () => process.exit(0))
