import readline from 'node:readline'
const send = (payload) => process.stdout.write(JSON.stringify(payload) + '\n')
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', (line) => {
  let message
  try { message = JSON.parse(line) } catch { return }
  if (!message || typeof message !== 'object') return
  if (message.method === 'initialize') { send({ jsonrpc: '2.0', id: message.id, result: {} }); return }
  if (message.method === 'session/new') {
    send({ jsonrpc: '2.0', id: message.id, result: {
      sessionId: 'sess-hang-1',
      configOptions: [
        { id: 'model', category: 'model', currentValue: 'gemini-4-hydrogen', options: [{ value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' }] },
        { id: 'thought_level', category: 'thought_level', currentValue: 'low', options: [{ value: 'low', name: 'Low' }] },
      ],
    } })
    return
  }
  if (message.method === 'session/prompt') return
  if (message.id !== undefined) send({ jsonrpc: '2.0', id: message.id, result: {} })
})
rl.on('close', () => process.exit(0))
