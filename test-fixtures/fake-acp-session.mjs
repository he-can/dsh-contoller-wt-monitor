import fs from 'node:fs'
import readline from 'node:readline'

const mode = process.env.FAKE_ACP_MODE || 'resume-ok'
const logFile = process.env.FAKE_ACP_LOG_FILE || ''
const events = []
const record = (entry) => {
  events.push(entry)
  if (logFile) fs.writeFileSync(logFile, JSON.stringify(events), 'utf8')
}

const send = (payload) => process.stdout.write(JSON.stringify(payload) + '\n')
let activeSessionId = ''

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

  if (message.method === 'session/new') {
    activeSessionId = 'sess-acp-1'
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        sessionId: activeSessionId,
        configOptions: [
          { id: 'model', category: 'model', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }] },
          { id: 'thought_level', category: 'thought_level', currentValue: 'high', options: [{ value: 'high', name: 'High' }] },
        ],
      },
    })
    return
  }

  if (message.method === 'session/set_config_option') {
    send({ jsonrpc: '2.0', id: message.id, result: {} })
    return
  }

  if (message.method === 'session/resume') {
    if (mode === 'resume-fallback-load' || mode === 'load-mismatch') {
      send({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: 'session requires load' } })
      return
    }
    if (mode === 'resume-fail-both') {
      send({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: 'session requires load' } })
      return
    }
    if (mode === 'resume-mismatch') {
      activeSessionId = 'sess-wrong'
      send({ jsonrpc: '2.0', id: message.id, result: { sessionId: activeSessionId } })
      return
    }
    activeSessionId = String(message.params?.sessionId || '')
    send({ jsonrpc: '2.0', id: message.id, result: {} })
    return
  }

  if (message.method === 'session/load') {
    if (mode === 'resume-fail-both') {
      send({ jsonrpc: '2.0', id: message.id, error: { code: -32004, message: 'session not found' } })
      return
    }
    if (mode === 'load-mismatch') {
      activeSessionId = 'sess-wrong'
      send({ jsonrpc: '2.0', id: message.id, result: { sessionId: activeSessionId } })
      return
    }
    activeSessionId = String(message.params?.sessionId || '')
    // Replay old session updates that MUST be ignored by the client.
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: activeSessionId, update: { sessionUpdate: 'usage_update', used: 999999, size: 1000000 } } })
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: activeSessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'OLD REPLAY CHUNK ' } } } })
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: activeSessionId, update: { sessionUpdate: 'agent_message', content: { type: 'text', text: 'OLD REPLAY FULL' } } } })
    send({ jsonrpc: '2.0', id: message.id, result: {} })
    return
  }

  if (message.method === 'session/prompt') {
    const promptText = message.params?.prompt?.[0]?.text || ''
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: activeSessionId, update: { sessionUpdate: 'usage_update', used: 12000, size: 1048576 } } })
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: activeSessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'NEW:' + promptText } } } })
    send({ jsonrpc: '2.0', id: message.id, result: { stopReason: 'end_turn' } })
    return
  }

  if (message.id !== undefined) send({ jsonrpc: '2.0', id: message.id, result: {} })
})
rl.on('close', () => process.exit(0))
