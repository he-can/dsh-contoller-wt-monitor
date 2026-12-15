import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSpec, spawnRpc, JsonRpcLineClient } from '../lib/rpc.js'

const tempDir = () => fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-rpc-'))

test('spawnSpec runs .cmd shims through cmd.exe with strict quoting on Windows', { skip: process.platform !== 'win32' }, () => {
  const temp = tempDir()
  try {
    const shim = path.join(temp, 'fake shim.cmd')
    fs.writeFileSync(shim, '@echo off\r\n')
    const env = { ...process.env, ComSpec: 'C:\\Windows\\System32\\cmd.exe' }
    const spec = spawnSpec(shim, ['app-server', '--stdio', '-c', 'features.multi_agent=true'], env)
    assert.equal(spec.file, env.ComSpec)
    assert.equal(spec.options.windowsVerbatimArguments, true)
    assert.equal(spec.options.shell, undefined)
    assert.deepEqual(spec.args.slice(0, 3), ['/d', '/s', '/c'])
    assert.equal(spec.args.length, 4)
    const line = ['"' + shim + '"', '"app-server"', '"--stdio"', '"-c"', '"features.multi_agent=true"'].join(' ')
    assert.equal(spec.args[3], '"' + line + '"')

    const spaced = spawnSpec(shim, ['with space'], env)
    assert.ok(spaced.args[3].includes('"with space"'))

    for (const bad of ['a&b', '%PATH%', 'a"b', 'line\nbreak', 'line\rbreak', 'a!b!', 'a|b', 'a>b', 'a<b', 'a^b', 'a(b)', 'a\0b']) {
      assert.throws(() => spawnSpec(shim, [bad], env), /unsafe batch argument/, JSON.stringify(bad))
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('spawnRpc completes a JSON-RPC roundtrip through a local .cmd shim', { skip: process.platform !== 'win32' }, async () => {
  const temp = tempDir()
  try {
    const script = path.join(temp, 'fake-rpc.mjs')
    fs.writeFileSync(script, [
      "import readline from 'node:readline'",
      'const rl = readline.createInterface({ input: process.stdin })',
      "rl.on('line', (line) => {",
      '  let message',
      '  try { message = JSON.parse(line) } catch { return }',
      "  if (message && message.id !== undefined && message.method === 'ping') {",
      "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { argv: process.argv.slice(2), params: message.params } }) + '\\n')",
      '  }',
      '})',
      '',
    ].join('\n'))
    const shim = path.join(temp, 'fake rpc.cmd')
    fs.writeFileSync(shim, '@echo off\r\n"' + process.execPath + '" "' + script + '" %*\r\n')
    const child = spawnRpc({ command: shim, args: ['hello world', '-c', 'a=b'], cwd: temp, env: { ...process.env } })
    const client = new JsonRpcLineClient(child)
    try {
      const result = await client.request('ping', { value: 'x' }, 5000)
      assert.deepEqual(result, { argv: ['hello world', '-c', 'a=b'], params: { value: 'x' } })
      assert.throws(() => spawnRpc({ command: shim, args: ['a&b'], cwd: temp, env: { ...process.env } }), /unsafe batch argument/)
    } finally {
      await client.dispose(200)
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})
