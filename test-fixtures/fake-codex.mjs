import fs from 'node:fs'
import readline from 'node:readline'
const record = process.env.FAKE_CODEX_ARGS_FILE
if (record) fs.writeFileSync(record, JSON.stringify(process.argv.slice(2)), 'utf8')
const send = (payload) => process.stdout.write(JSON.stringify(payload) + '\n')
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', (line) => {
  let message
  try { message = JSON.parse(line) } catch { return }
  if (!message || typeof message !== 'object') return
  if (message.method === 'initialize') { send({ jsonrpc: '2.0', id: message.id, result: {} }); return }
  if (message.method === 'thread/start') { send({ jsonrpc: '2.0', id: message.id, result: { thread: { id: 'thread-1' } } }); return }
  if (message.method === 'turn/start') {
    send({ jsonrpc: '2.0', id: message.id, result: { turn: { id: 'turn-1' } } })
    send({ jsonrpc: '2.0', method: 'item/completed', params: { threadId: 'thread-1', item: { id: 'i1', type: 'agentMessage', text: 'FAKE CODEX OK' } } })
    send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed', items: [{ id: 'i1', type: 'agentMessage', text: 'FAKE CODEX OK' }] } } })
    return
  }
  if (message.id !== undefined) send({ jsonrpc: '2.0', id: message.id, result: {} })
})
rl.on('close', () => process.exit(0))
