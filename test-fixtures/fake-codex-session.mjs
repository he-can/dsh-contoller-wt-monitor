import fs from 'node:fs'
import readline from 'node:readline'

const mode = process.env.FAKE_CODEX_MODE || 'normal'
const logFile = process.env.FAKE_CODEX_LOG_FILE || ''
const markerFile = process.env.FAKE_CODEX_MARKER_FILE || ''
const appendMarker = (line) => {
  if (markerFile) fs.appendFileSync(markerFile, line + '\n', 'utf8')
}
appendMarker(`start:${process.pid}:${Date.now()}`)
const events = []
const record = (entry) => {
  events.push(entry)
  if (logFile) fs.writeFileSync(logFile, JSON.stringify({ argv: process.argv.slice(2), events }), 'utf8')
}

const send = (payload) => process.stdout.write(JSON.stringify(payload) + '\n')
let activeThreadId = ''
let activeTurnId = ''
let turnCounter = 0

const completeTurn = (text) => {
  send({
    jsonrpc: '2.0',
    method: 'item/completed',
    params: { threadId: activeThreadId, item: { id: 'final-' + turnCounter, type: 'agentMessage', phase: 'final_answer', text } },
  })
  send({
    jsonrpc: '2.0',
    method: 'turn/completed',
    params: {
      threadId: activeThreadId,
      turn: {
        id: activeTurnId,
        status: 'completed',
        items: [{ id: 'final-' + turnCounter, type: 'agentMessage', phase: 'final_answer', text }],
      },
    },
  })
}

const rl = readline.createInterface({ input: process.stdin })
rl.on('line', (line) => {
  let message
  try { message = JSON.parse(line) } catch { return }
  if (!message || typeof message !== 'object') return
  record({ method: message.method, params: message.params })

  if (message.method === 'initialize') {
    send({ jsonrpc: '2.0', id: message.id, result: {} })
    return
  }

  if (message.method === 'thread/start') {
    activeThreadId = 'thread-1'
    send({ jsonrpc: '2.0', id: message.id, result: { thread: { id: activeThreadId } } })
    return
  }

  if (message.method === 'thread/resume') {
    activeThreadId = mode === 'resume-mismatch' ? 'thread-wrong' : String(message.params?.threadId || '')
    // Emit stale replay notifications before resolving thread/resume; caller must reset them.
    send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { threadId: activeThreadId, delta: 'STALE OLD TEXT ' } })
    send({
      jsonrpc: '2.0',
      method: 'item/completed',
      params: { threadId: activeThreadId, item: { id: 'old-1', type: 'agentMessage', text: 'STALE OLD COMPLETE' } },
    })
    send({ jsonrpc: '2.0', id: message.id, result: { thread: { id: activeThreadId } } })
    return
  }

  if (message.method === 'turn/start') {
    turnCounter += 1
    activeTurnId = 'turn-' + turnCounter
    const delayStartMs = Number(process.env.FAKE_CODEX_START_DELAY_MS || 0)
    const replyStart = () => {
      if (mode === 'abort-before-turn-id') return
      send({ jsonrpc: '2.0', id: message.id, result: { turn: { id: activeTurnId } } })
      if (mode === 'resume-clean' || mode === 'normal') {
        send({
          jsonrpc: '2.0',
          method: 'item/started',
          params: { threadId: activeThreadId, item: { id: 'c-1', type: 'agentMessage', phase: 'commentary' } },
        })
        send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { itemId: 'c-1', delta: 'COMMENTARY VIA ITEMID ' } })
        send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { phase: 'commentary', delta: 'COMMENTARY DIRECT ' } })
        send({
          jsonrpc: '2.0',
          method: 'item/completed',
          params: { threadId: activeThreadId, item: { id: 'c-1', type: 'agentMessage', phase: 'commentary', text: 'COMMENTARY COMPLETE' } },
        })
        const promptText = message.params?.input?.[0]?.text || ''
        send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { itemId: 'f-1', delta: 'REPLY:' + promptText } })
        completeTurn('REPLY:' + promptText)
        return
      }
      if (mode === 'steer-wait' || mode === 'steer-grace-ok' || mode === 'steer-grace-expire' || mode === 'steer-err-ended' || mode === 'steer-err-expected' || mode === 'steer-mismatch' || mode === 'steer-err-generic' || mode === 'steer-timeout' || mode === 'abort-inflight-steer') {
        // Wait for turn/steer before completing (or aborting).
        return
      }
    }
    if (delayStartMs > 0) setTimeout(replyStart, delayStartMs).unref()
    else replyStart()
    return
  }

  if (message.method === 'turn/steer') {
    if (mode === 'steer-wait') {
      send({ jsonrpc: '2.0', id: message.id, result: { turnId: activeTurnId } })
      setTimeout(() => completeTurn('STEERED:' + (message.params?.input?.[0]?.text || '')), 15).unref()
      return
    }
    if (mode === 'steer-grace-ok') {
      // Complete turn BEFORE answering turn/steer; answer within grace period.
      completeTurn('COMPLETED BEFORE STEER ACK')
      setTimeout(() => {
        send({ jsonrpc: '2.0', id: message.id, result: { turnId: activeTurnId } })
      }, 60).unref()
      return
    }
    if (mode === 'steer-grace-expire') {
      // Complete turn and never answer turn/steer.
      completeTurn('COMPLETED WITHOUT STEER ACK')
      return
    }
    if (mode === 'steer-err-ended') {
      send({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: 'no active turn' } })
      setTimeout(() => completeTurn('DONE'), 15).unref()
      return
    }
    if (mode === 'steer-err-expected') {
      send({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: 'expectedTurnId does not match' } })
      setTimeout(() => completeTurn('DONE'), 15).unref()
      return
    }
    if (mode === 'steer-mismatch') {
      send({ jsonrpc: '2.0', id: message.id, result: { turnId: 'turn-other' } })
      setTimeout(() => completeTurn('DONE'), 15).unref()
      return
    }
    if (mode === 'steer-err-generic') {
      send({ jsonrpc: '2.0', id: message.id, error: { code: -32001, message: 'backend busy' } })
      setTimeout(() => completeTurn('STILL SUCCEEDED'), 15).unref()
      return
    }
    if (mode === 'steer-timeout') {
      // Do not answer steer quickly; let steerTimeoutMs fire, then complete main turn.
      setTimeout(() => completeTurn('MAIN TURN OK'), 180).unref()
      return
    }
    if (mode === 'abort-inflight-steer') {
      // Never answer; caller will abort.
      return
    }
  }

  if (message.id !== undefined) send({ jsonrpc: '2.0', id: message.id, result: {} })
})
rl.on('close', () => {
  const delayMs = Number(process.env.FAKE_CODEX_EXIT_DELAY_MS || 0)
  const finish = () => {
    appendMarker(`exit:${process.pid}:${Date.now()}`)
    process.exit(0)
  }
  if (Number.isFinite(delayMs) && delayMs > 0) setTimeout(finish, delayMs)
  else finish()
})
