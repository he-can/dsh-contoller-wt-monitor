import fs from 'node:fs'
import readline from 'node:readline'

const specFile = process.env.FAKE_CODEX_PENDING_SPEC_FILE || ''
const logFile = process.env.FAKE_CODEX_PENDING_LOG_FILE || ''
const markerFile = process.env.FAKE_CODEX_PENDING_MARKER_FILE || ''

const spec = specFile ? JSON.parse(fs.readFileSync(specFile, 'utf8')) : {}
const requests = Array.isArray(spec.requests) ? spec.requests : []
const failOnError = spec.failOnError !== false
const completeText = typeof spec.completeText === 'string' ? spec.completeText : 'PENDING OK'

const appendMarker = (line) => {
  if (markerFile) fs.appendFileSync(markerFile, line + '\n', 'utf8')
}

const state = {
  pid: process.pid,
  sent: [],
  responses: [],
  turnStatus: null,
}

const flushLog = () => {
  if (logFile) fs.writeFileSync(logFile, JSON.stringify(state), 'utf8')
}

appendMarker(`start:${process.pid}:${Date.now()}`)
flushLog()

const send = (payload) => process.stdout.write(JSON.stringify(payload) + '\n')

let activeThreadId = ''
let activeTurnId = ''
let pendingIndex = -1
let waitingId = null

const finishTurn = (status, text = '') => {
  state.turnStatus = status
  flushLog()
  if (status === 'completed' && text) {
    send({
      jsonrpc: '2.0',
      method: 'item/completed',
      params: {
        threadId: activeThreadId,
        item: { id: 'final-1', type: 'agentMessage', phase: 'final_answer', text },
      },
    })
  }
  send({
    jsonrpc: '2.0',
    method: 'turn/completed',
    params: {
      threadId: activeThreadId,
      turn: {
        id: activeTurnId,
        status,
        items: status === 'completed' && text
          ? [{ id: 'final-1', type: 'agentMessage', phase: 'final_answer', text }]
          : [],
      },
    },
  })
}

const sendNextRequest = () => {
  pendingIndex += 1
  if (pendingIndex >= requests.length) {
    waitingId = null
    const text = spec.echoResponses === true
      ? JSON.stringify({ completeText, responses: state.responses })
      : completeText
    finishTurn('completed', text)
    return
  }
  const req = requests[pendingIndex]
  waitingId = req.id
  state.sent.push({ id: req.id, method: req.method })
  flushLog()
  send({
    jsonrpc: '2.0',
    id: req.id,
    method: req.method,
    params: req.params,
  })
  const exitAfterSentMs = Number(spec.exitAfterSentMs || 0)
  if (pendingIndex === 0 && Number.isFinite(exitAfterSentMs) && exitAfterSentMs > 0) {
    setTimeout(() => {
      appendMarker(`exit-abrupt:${process.pid}:${Date.now()}`)
      process.exit(2)
    }, exitAfterSentMs)
  }
}

const rl = readline.createInterface({ input: process.stdin })
rl.on('line', (line) => {
  let message
  try { message = JSON.parse(line) } catch { return }
  if (!message || typeof message !== 'object') return

  if (message.method === 'initialize') {
    send({ jsonrpc: '2.0', id: message.id, result: {} })
    return
  }

  if (message.method === 'thread/start') {
    activeThreadId = 'thread-pending-1'
    send({ jsonrpc: '2.0', id: message.id, result: { thread: { id: activeThreadId } } })
    return
  }

  if (message.method === 'thread/resume') {
    activeThreadId = typeof message.params?.threadId === 'string' && message.params.threadId
      ? message.params.threadId
      : 'thread-pending-1'
    send({ jsonrpc: '2.0', id: message.id, result: { thread: { id: activeThreadId } } })
    return
  }

  if (message.method === 'turn/start') {
    activeTurnId = 'turn-pending-1'
    send({ jsonrpc: '2.0', id: message.id, result: { turn: { id: activeTurnId } } })
    sendNextRequest()
    return
  }

  if (message.id !== undefined && message.method === undefined && waitingId !== null && message.id === waitingId) {
    const entry = { id: message.id }
    if (Object.prototype.hasOwnProperty.call(message, 'result')) entry.result = message.result
    if (Object.prototype.hasOwnProperty.call(message, 'error')) entry.error = message.error
    state.responses.push(entry)
    flushLog()
    waitingId = null
    if (message.error && failOnError) {
      finishTurn('failed')
      return
    }
    sendNextRequest()
    return
  }

  if (message.id !== undefined && typeof message.method === 'string') {
    send({ jsonrpc: '2.0', id: message.id, result: {} })
  }
})

rl.on('close', () => {
  const delayMs = Number(spec.exitDelayMs || 0)
  const exitNow = () => {
    appendMarker(`exit:${process.pid}:${Date.now()}`)
    process.exit(0)
  }
  if (Number.isFinite(delayMs) && delayMs > 0) setTimeout(exitNow, delayMs)
  else exitNow()
})
