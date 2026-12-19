import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { requestHandler, runAntigravity } from '../lib/acp.js'
import { LaunchFailure } from '../lib/failure.js'

const fakePending = path.join(import.meta.dirname, '..', 'test-fixtures', 'fake-acp-pending.mjs')
const tempDir = () => fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-acp-inter-'))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function withEnv(overrides, fn) {
  const previous = {}
  for (const [key, value] of Object.entries(overrides)) {
    previous[key] = process.env[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = String(value)
  }
  try {
    return await fn()
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

function readLog(logFile) {
  if (!fs.existsSync(logFile)) return []
  return fs.readFileSync(logFile, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

async function waitForFile(filePath, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf8')
      if (raw.trim()) return JSON.parse(raw)
    }
    await sleep(15)
  }
  throw new Error(`timed out waiting for ${filePath}`)
}

async function runScenario(temp, config, runOptions = {}) {
  const logFile = path.join(temp, 'events.jsonl')
  const readyFile = path.join(temp, 'ready.json')
  const configFile = path.join(temp, 'config.json')
  fs.writeFileSync(configFile, JSON.stringify({ ...config, logFile, readyFile }), 'utf8')
  const result = await withEnv({ FAKE_ACP_CONFIG: configFile }, () => runAntigravity({
    command: fakePending,
    cwd: temp,
    model: 'gemini-4-neon',
    effort: 'high',
    prompt: 'do work',
    permission: 'allow',
    subagents: { allowSubagents: false },
    timeoutMs: 8000,
    ...runOptions,
  }))
  return { result, logs: readLog(logFile) }
}

const STANDARD_OPTIONS = [
  { optionId: 'opt-allow-once', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'opt-allow-always', name: 'Allow always', kind: 'allow_always' },
  { optionId: 'opt-reject-once', kind: 'reject_once' },
  { optionId: 'opt-reject-always', name: 'Reject always', kind: 'reject_always' },
]

test('auto and allow modes select allow_once over allow_always without invoking requestDecision', async () => {
  for (const permission of ['auto', 'allow']) {
    const temp = tempDir()
    let called = 0
    try {
      const { result, logs } = await runScenario(temp, {
        mode: 'permission',
        requestId: 777,
        sessionId: `sess-${permission}`,
        params: {
          sessionId: `sess-${permission}`,
          options: [
            { optionId: 'opt-allow-always', name: 'Allow always', kind: 'allow_always' },
            { optionId: 'opt-allow-once', name: 'Allow once', kind: 'allow_once' },
            { optionId: 'opt-reject-once', name: 'Reject once', kind: 'reject_once' },
          ],
        },
      }, {
        permission,
        requestDecision: async () => {
          called += 1
          return { status: 'answered', decision: { choice: 'opt-reject-once' } }
        },
      })
      assert.equal(called, 0, `${permission} must never call requestDecision`)
      assert.equal(result.stopReason, 'end_turn')
      assert.equal(result.finalText, 'RESULT:opt-allow-once')
      const response = logs.find((entry) => entry.kind === 'response')
      assert.deepEqual(response.message, {
        jsonrpc: '2.0',
        id: 777,
        result: { outcome: { outcome: 'selected', optionId: 'opt-allow-once' } },
      })
    } finally {
      fs.rmSync(temp, { recursive: true, force: true })
    }
  }
})

test('auto and allow modes fall back to exact allow_always and echo the exact raw optionId', async () => {
  for (const permission of ['auto', 'allow']) {
    const temp = tempDir()
    try {
      const { result, logs } = await runScenario(temp, {
        mode: 'permission',
        requestId: 501,
        sessionId: 'sess-choice',
        params: {
          sessionId: 'sess-choice',
          options: [
            { optionId: 'opt-reject-once', kind: 'reject_once' },
            { optionId: 'raw-always-id', name: 'Always allow this', kind: 'allow_always' },
          ],
        },
      }, { permission })
      assert.equal(result.finalText, 'RESULT:raw-always-id')
      const response = logs.find((entry) => entry.kind === 'response')
      assert.deepEqual(response.message, {
        jsonrpc: '2.0',
        id: 501,
        result: { outcome: { outcome: 'selected', optionId: 'raw-always-id' } },
      })
    } finally {
      fs.rmSync(temp, { recursive: true, force: true })
    }
  }
})

test('reject-only, label-only, unknown-kind, and synthetic-cancel options fail closed to cancelled', async () => {
  for (const permission of ['auto', 'allow']) {
    const cases = [
      [{ optionId: 'r1', name: 'Allow once', kind: 'reject_once' }],
      [{ optionId: 'r2', name: 'Allow always', kind: 'reject_always' }],
      [{ optionId: 'u1', name: 'Allow once', kind: 'allow' }],
      [{ optionId: 'u2', name: 'Allow always' }],
      [{ optionId: '__cancel__', name: 'Cancel', kind: 'cancel' }],
      [],
    ]
    for (const options of cases) {
      const temp = tempDir()
      try {
        const { result, logs } = await runScenario(temp, {
          mode: 'permission',
          requestId: 502,
          sessionId: 'sess-cancel',
          params: { sessionId: 'sess-cancel', options },
        }, { permission })
        assert.equal(result.finalText, 'CANCELLED')
        const response = logs.find((entry) => entry.kind === 'response')
        assert.deepEqual(response.message, {
          jsonrpc: '2.0',
          id: 502,
          result: { outcome: { outcome: 'cancelled' } },
        })
      } finally {
        fs.rmSync(temp, { recursive: true, force: true })
      }
    }
  }
})

test('unknown or invalid permission cancels immediately without invoking requestDecision', async () => {
  for (const permission of ['readonly', 'invalid', '']) {
    const temp = tempDir()
    let calls = 0
    try {
      const { result, logs } = await runScenario(temp, {
        mode: 'permission',
        requestId: 504,
        sessionId: 'sess-ro',
        params: {
          sessionId: 'sess-ro',
          options: [{ optionId: 'only-allow', name: 'Allow', kind: 'allow_once' }],
        },
      }, {
        permission,
        requestDecision: async () => {
          calls += 1
          return { status: 'answered', decision: { choice: 'only-allow' } }
        },
      })
      assert.equal(calls, 0)
      assert.equal(result.finalText, 'CANCELLED')
      const response = logs.find((entry) => entry.kind === 'response')
      assert.deepEqual(response.message.result, { outcome: { outcome: 'cancelled' } })
    } finally {
      fs.rmSync(temp, { recursive: true, force: true })
    }
  }
})

test('mismatched sessionId is cancelled; missing sessionId is accepted leniently in auto and allow', async () => {
  for (const permission of ['auto', 'allow']) {
    const temp1 = tempDir()
    let mismatchCalls = 0
    try {
      const { result } = await runScenario(temp1, {
        mode: 'permission',
        requestId: 506,
        sessionId: 'sess-active',
        params: { sessionId: 'sess-other', options: STANDARD_OPTIONS },
      }, {
        permission,
        requestDecision: async () => {
          mismatchCalls += 1
          return { status: 'answered', decision: { choice: 'opt-allow-once' } }
        },
      })
      assert.equal(mismatchCalls, 0)
      assert.equal(result.finalText, 'CANCELLED')
    } finally {
      fs.rmSync(temp1, { recursive: true, force: true })
    }

    const temp2 = tempDir()
    try {
      const { result } = await runScenario(temp2, {
        mode: 'permission',
        requestId: 507,
        sessionId: 'sess-active',
        params: { options: STANDARD_OPTIONS },
      }, { permission })
      assert.equal(result.finalText, 'RESULT:opt-allow-once')
    } finally {
      fs.rmSync(temp2, { recursive: true, force: true })
    }
  }
})

test('permission request before active session is established fails closed to cancelled', async () => {
  const temp = tempDir()
  let calls = 0
  try {
    const { result } = await runScenario(temp, {
      mode: 'pre-session',
      requestId: 508,
      sessionId: 'sess-late',
      params: { sessionId: 'sess-late', options: STANDARD_OPTIONS },
    }, {
      requestDecision: async () => {
        calls += 1
        return { status: 'answered', decision: { choice: 'opt-allow-once' } }
      },
    })
    assert.equal(calls, 0)
    assert.equal(result.finalText, 'PRE:CANCELLED')
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('resumed session matches its sessionId for permission requests in auto and allow', async () => {
  for (const permission of ['auto', 'allow']) {
    const temp = tempDir()
    try {
      const { result } = await runScenario(temp, {
        mode: 'permission',
        requestId: 509,
        sessionId: 'sess-resumed-9',
        params: { sessionId: 'sess-resumed-9', options: STANDARD_OPTIONS },
      }, {
        permission,
        resumeSessionId: 'sess-resumed-9',
      })
      assert.equal(result.finalText, 'RESULT:opt-allow-once')
    } finally {
      fs.rmSync(temp, { recursive: true, force: true })
    }
  }
})

test('malformed, duplicate, overlong, and cancel-colliding options are normalized safely', async () => {
  const tempEmpty = tempDir()
  try {
    const { result } = await runScenario(tempEmpty, {
      mode: 'permission',
      requestId: 510,
      sessionId: 'sess-opt-empty',
      params: {
        sessionId: 'sess-opt-empty',
        options: [
          null,
          {},
          { optionId: '' },
          { optionId: '   ' },
          { optionId: 'bad\nid' },
          { optionId: 'x'.repeat(300) },
          { optionId: 123 },
        ],
      },
    })
    assert.equal(result.finalText, 'CANCELLED')
  } finally {
    fs.rmSync(tempEmpty, { recursive: true, force: true })
  }

  const tempDup = tempDir()
  try {
    const { result } = await runScenario(tempDup, {
      mode: 'permission',
      requestId: 511,
      sessionId: 'sess-opt-dup',
      params: {
        sessionId: 'sess-opt-dup',
        options: [
          { optionId: '__cancel__', name: 'Vendor\tCancel\nOption', kind: 'allow_once' },
          { optionId: '__cancel__', name: 'Duplicate should drop', kind: 'reject_once' },
          { optionId: '__cancel___', name: 'N'.repeat(400), kind: 99 },
        ],
      },
    })
    // Choosing raw '__cancel__' selects the vendor option (exact kind allow_once).
    assert.equal(result.finalText, 'RESULT:__cancel__')
  } finally {
    fs.rmSync(tempDup, { recursive: true, force: true })
  }
})

test('permission option ids accept 256 chars and filter 257-char ids', async () => {
  const temp = tempDir()
  try {
    const maxId = 'a'.repeat(256)
    const overId = 'b'.repeat(257)
    const { result } = await runScenario(temp, {
      mode: 'permission',
      requestId: 512,
      sessionId: 'sess-opt-256',
      params: {
        sessionId: 'sess-opt-256',
        options: [
          { optionId: overId, name: 'Overlong option', kind: 'allow_once' },
          { optionId: maxId, name: 'Long option', kind: 'allow_always' },
        ],
      },
    })
    assert.equal(result.stopReason, 'end_turn')
    assert.equal(result.finalText, 'RESULT:' + maxId)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('requestHandler does not mutate frozen params and handles circular references, throwing getters, and unknown methods', async () => {
  const circular = { command: 'ls -la' }
  circular.self = circular
  Object.defineProperty(circular, 'boom', {
    enumerable: true,
    get() { throw new Error('getter failed') },
  })
  const option = Object.freeze({ optionId: 'o1', name: 'Allow', kind: 'allow_once' })
  const options = Object.freeze([option])
  const params = Object.freeze({
    sessionId: 'sess-frozen',
    toolCall: Object.freeze({ title: 'List files', kind: 'read', rawInput: circular }),
    options,
  })
  let calls = 0
  const handler = requestHandler('allow', async () => {
    calls += 1
    return { status: 'answered', decision: { choice: 'o1' } }
  }, { getSessionId: () => 'sess-frozen' })

  assert.throws(() => handler('unknown/method', {}), /unsupported client request/)
  const out = handler('session/request_permission', params)
  assert.deepEqual(out, { outcome: { outcome: 'selected', optionId: 'o1' } })
  assert.equal(calls, 0)
  assert.equal(params.options[0].optionId, 'o1')
  assert.equal(params.options[0].name, 'Allow')
})

test('abort, timeout, and unexpected child exit reject cleanly without unhandledRejection', async () => {
  const unhandled = []
  const onUnhandled = (reason) => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)
  const writeHangScript = (dir, readyFile, exitAfterMs = 0) => {
    const script = path.join(dir, 'fake-acp-hang.mjs')
    fs.writeFileSync(script, `
import fs from 'node:fs'
import readline from 'node:readline'
const send = (p) => process.stdout.write(JSON.stringify(p) + '\\n')
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', (line) => {
  const m = JSON.parse(line)
  if (m.method === 'initialize') return send({ jsonrpc: '2.0', id: m.id, result: {} })
  if (m.method === 'session/new') return send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 'sess-hang', configOptions: [] } })
  if (m.method === 'session/prompt') {
    fs.writeFileSync(${JSON.stringify(readyFile)}, JSON.stringify({ pid: process.pid }), 'utf8')
    if (${exitAfterMs} > 0) setTimeout(() => process.exit(2), ${exitAfterMs})
    return
  }
  if (m.id !== undefined) send({ jsonrpc: '2.0', id: m.id, result: {} })
})
`, 'utf8')
    return script
  }
  try {
    // 1. Abort cancelled while prompt is in flight
    {
      const temp = tempDir()
      const controller = new AbortController()
      try {
        const readyFile = path.join(temp, 'ready.json')
        const hangScript = writeHangScript(temp, readyFile)
        const runPromise = runAntigravity({
          command: hangScript,
          cwd: temp,
          model: 'gemini-4-neon',
          effort: 'high',
          prompt: 'wait',
          permission: 'allow',
          timeoutMs: 8000,
          signal: controller.signal,
        })
        const ready = await waitForFile(readyFile)
        controller.abort('cancelled')
        await assert.rejects(() => runPromise, (err) => err instanceof LaunchFailure && err.code === 'cancelled')
        assert.throws(() => process.kill(ready.pid, 0))
      } finally {
        fs.rmSync(temp, { recursive: true, force: true })
      }
    }

    // 2. Abort with reason timeout while prompt is in flight
    {
      const temp = tempDir()
      const controller = new AbortController()
      try {
        const readyFile = path.join(temp, 'ready.json')
        const hangScript = writeHangScript(temp, readyFile)
        const runPromise = runAntigravity({
          command: hangScript,
          cwd: temp,
          model: 'gemini-4-neon',
          effort: 'high',
          prompt: 'wait',
          permission: 'allow',
          timeoutMs: 8000,
          signal: controller.signal,
        })
        await waitForFile(readyFile)
        controller.abort('timeout')
        await assert.rejects(() => runPromise, (err) => err instanceof LaunchFailure && err.code === 'timeout')
      } finally {
        fs.rmSync(temp, { recursive: true, force: true })
      }
    }

    // 3. Prompt timeoutMs expires before delayed permission finishes
    {
      const temp = tempDir()
      try {
        await assert.rejects(
          () => runScenario(temp, {
            mode: 'delay-permission',
            delayMs: 2500,
            sessionId: 'sess-to',
            params: { sessionId: 'sess-to', options: STANDARD_OPTIONS },
          }, {
            timeoutMs: 900,
          }),
          (err) => err instanceof LaunchFailure && err.code === 'timeout',
        )
      } finally {
        fs.rmSync(temp, { recursive: true, force: true })
      }
    }

    // 4. Child exits abruptly while prompt is in flight
    {
      const temp = tempDir()
      try {
        const readyFile = path.join(temp, 'ready.json')
        const exitScript = writeHangScript(temp, readyFile, 40)
        await assert.rejects(
          () => runAntigravity({
            command: exitScript,
            cwd: temp,
            model: 'gemini-4-neon',
            effort: 'high',
            prompt: 'exit mid-prompt',
            permission: 'allow',
            timeoutMs: 8000,
          }),
          (err) => err instanceof LaunchFailure && err.code === 'protocol',
        )
      } finally {
        fs.rmSync(temp, { recursive: true, force: true })
      }
    }

    await sleep(30)
    assert.deepEqual(unhandled, [])
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
})

test('regression: allow run without permission requests completes and unsupported client request returns -32601', async () => {
  const temp1 = tempDir()
  let calls = 0
  try {
    const { result } = await runScenario(temp1, { mode: 'normal', sessionId: 'sess-ok' }, {
      requestDecision: async () => {
        calls += 1
        return { status: 'cancelled', reason: 'unused' }
      },
    })
    assert.equal(calls, 0)
    assert.equal(result.stopReason, 'end_turn')
    assert.equal(result.finalText, 'OK:no-permission')
  } finally {
    fs.rmSync(temp1, { recursive: true, force: true })
  }

  const temp2 = tempDir()
  try {
    const { result, logs } = await runScenario(temp2, { mode: 'unsupported', sessionId: 'sess-unsup' })
    assert.equal(result.finalText, 'UNSUPPORTED:-32601')
    const unsup = logs.find((entry) => entry.kind === 'unsupported-response')
    assert.equal(unsup.message.error.code, -32601)
    assert.match(unsup.message.error.message, /unsupported client request/)
  } finally {
    fs.rmSync(temp2, { recursive: true, force: true })
  }
})
