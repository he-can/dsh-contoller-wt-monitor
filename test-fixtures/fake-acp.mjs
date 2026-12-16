import fs from 'node:fs'
import readline from 'node:readline'
const record = process.env.FAKE_ACP_PROMPT_FILE
const envRecord = process.env.FAKE_ACP_ENV_FILE
if (envRecord) {
  fs.writeFileSync(envRecord, JSON.stringify({
    autoCompactOverride: process.env.AGY_CLI_AUTO_COMPACT_OVERRIDE ?? null,
  }), 'utf8')
}
const send = (payload) => process.stdout.write(JSON.stringify(payload) + '\n')
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', (line) => {
  let message
  try { message = JSON.parse(line) } catch { return }
  if (!message || typeof message !== 'object') return
  if (message.method === 'initialize') { send({ jsonrpc: '2.0', id: message.id, result: {} }); return }
  if (message.method === 'session/new') {
    send({ jsonrpc: '2.0', id: message.id, result: {
      sessionId: 'sess-acp-1',
      configOptions: [
        { id: 'model', category: 'model', currentValue: 'gemini-4-hydrogen', options: [{ value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' }] },
        { id: 'thought_level', category: 'thought_level', currentValue: 'low', options: [{ value: 'low', name: 'Low' }] },
      ],
    } })
    return
  }
  if (message.method === 'session/prompt') {
    if (record) fs.writeFileSync(record, JSON.stringify(message.params), 'utf8')
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-acp-1', update: { sessionUpdate: 'usage_update', used: -5, size: 'bad' } } })
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-acp-1', update: { sessionUpdate: 'usage_update', used: 35483, size: 1048576 } } })
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-acp-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'FAKE ACP OK' } } } })
    send({ jsonrpc: '2.0', id: message.id, result: { stopReason: 'end_turn' } })
    return
  }
  if (message.id !== undefined) send({ jsonrpc: '2.0', id: message.id, result: {} })
})
rl.on('close', () => process.exit(0))
