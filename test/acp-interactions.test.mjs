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

test('allow mode holds permission pending until requestDecision resolves and sends selected option', async () => {
  const temp = tempDir()
  const logFile = path.join(temp, 'events.jsonl')
  const readyFile = path.join(temp, 'ready.json')
  const configFile = path.join(temp, 'config.json')
  const gate = deferred()
  let receivedDescriptor = null
  let settled = false
  try {
    fs.writeFileSync(configFile, JSON.stringify({
      mode: 'permission',
      requestId: 777,
      sessionId: 'sess-pend-1',
      logFile,
      readyFile,
      params: {
        sessionId: 'sess-pend-1',
        toolCall: {
          toolCallId: 'tc-42',
          title: 'Run shell command',
          kind: 'execute',
          status: 'pending',
          locations: [{ path: 'src/app.js', line: 12 }],
          rawInput: { command: 'npm test', cwd: '/repo' },
          content: [{ type: 'content', content: { type: 'text', text: 'Execute unit tests' } }],
        },
        options: STANDARD_OPTIONS,
      },
    }), 'utf8')

    const runPromise = withEnv({ FAKE_ACP_CONFIG: configFile }, () => runAntigravity({
      command: fakePending,
      cwd: temp,
      model: 'gemini-4-neon',
      effort: 'high',
      prompt: 'run tests',
      permission: 'allow',
      timeoutMs: 8000,
      requestDecision: async (descriptor) => {
        receivedDescriptor = descriptor
        return gate.promise
      },
    })).finally(() => { settled = true })

    await waitForFile(readyFile)
    await sleep(60)
    assert.ok(receivedDescriptor, 'requestDecision should be invoked while pending')
    assert.equal(settled, false, 'runAntigravity must remain pending before decision')
    assert.equal(readLog(logFile).some((entry) => entry.kind === 'response'), false, 'no protocol response before user decision')

    assert.equal(receivedDescriptor.harness, 'antigravity')
    assert.equal(receivedDescriptor.kind, 'permission')
    assert.equal(receivedDescriptor.type, 'approval')
    assert.match(receivedDescriptor.title, /execute/i)
    assert.match(receivedDescriptor.title, /Run shell command/)
    assert.match(receivedDescriptor.summary, /npm test/)
    assert.match(receivedDescriptor.summary, /src\/app\.js/)
    assert.equal(receivedDescriptor.details.toolCallId, 'tc-42')
    assert.equal(receivedDescriptor.details.kind, 'execute')
    assert.deepEqual(receivedDescriptor.questions, [])
    assert.deepEqual(receivedDescriptor.options, [
      { id: 'opt-allow-once', label: 'Allow once', kind: 'allow_once' },
      { id: 'opt-allow-always', label: 'Allow always', kind: 'allow_always' },
      { id: 'opt-reject-once', label: 'opt-reject-once', kind: 'reject_once' },
      { id: 'opt-reject-always', label: 'Reject always', kind: 'reject_always' },
      { id: '__cancel__', label: 'Cancel', kind: 'cancel' },
    ])

    gate.resolve({ status: 'answered', decision: { choice: 'opt-allow-once' } })
    const result = await runPromise
    assert.equal(result.stopReason, 'end_turn')
    assert.equal(result.finalText, 'RESULT:opt-allow-once')

    const response = readLog(logFile).find((entry) => entry.kind === 'response')
    assert.deepEqual(response.message, {
      jsonrpc: '2.0',
      id: 777,
      result: { outcome: { outcome: 'selected', optionId: 'opt-allow-once' } },
    })
  } finally {
    gate.resolve({ status: 'cancelled', reason: 'cleanup' })
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('selecting middle or last raw options sends the exact raw optionId', async () => {
  for (const choice of ['opt-allow-always', 'opt-reject-once', 'opt-reject-always']) {
    const temp = tempDir()
    try {
      const { result, logs } = await runScenario(temp, {
        mode: 'permission',
        requestId: 501,
        sessionId: 'sess-choice',
        params: { sessionId: 'sess-choice', options: STANDARD_OPTIONS },
      }, {
        requestDecision: async () => ({ status: 'answered', decision: { choice } }),
      })
      assert.equal(result.finalText, `RESULT:${choice}`)
      const response = logs.find((entry) => entry.kind === 'response')
      assert.deepEqual(response.message, {
        jsonrpc: '2.0',
        id: 501,
        result: { outcome: { outcome: 'selected', optionId: choice } },
      })
    } finally {
      fs.rmSync(temp, { recursive: true, force: true })
    }
  }
})

test('selecting synthetic cancel option responds with cancelled and never echoes synthetic id', async () => {
  const temp = tempDir()
  try {
    const { result, logs } = await runScenario(temp, {
      mode: 'permission',
      requestId: 502,
      sessionId: 'sess-cancel',
      params: {
        sessionId: 'sess-cancel',
        options: [{ optionId: 'only-allow', name: 'Allow', kind: 'allow_once' }],
      },
    }, {
      requestDecision: async (descriptor) => {
        const cancelOption = descriptor.options.find((opt) => opt.kind === 'cancel')
        assert.ok(cancelOption)
        return { status: 'answered', decision: { choice: cancelOption.id } }
      },
    })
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
})

test('cancelled, expired, unknown, malformed, throwing, and rejecting outcomes fail closed to cancelled', async () => {
  const cases = [
    () => Promise.resolve({ status: 'cancelled', reason: 'stopped' }),
    () => Promise.resolve({ status: 'expired', reason: 'timeout' }),
    () => Promise.resolve({ status: 'answered', decision: { choice: 'non-existent' } }),
    () => Promise.resolve({ status: 'answered', decision: { choice: 'toString' } }),
    () => Promise.resolve({ status: 'answered', decision: null }),
    () => Promise.resolve(undefined),
    () => { throw new Error('sync boom') },
    () => Promise.reject(new Error('async boom')),
  ]
  for (const stub of cases) {
    const temp = tempDir()
    try {
      const { result, logs } = await runScenario(temp, {
        mode: 'permission',
        requestId: 503,
        sessionId: 'sess-fail',
        params: { sessionId: 'sess-fail', options: STANDARD_OPTIONS },
      }, { requestDecision: stub })
      assert.equal(result.finalText, 'CANCELLED')
      const response = logs.find((entry) => entry.kind === 'response')
      assert.deepEqual(response.message.result, { outcome: { outcome: 'cancelled' } })
    } finally {
      fs.rmSync(temp, { recursive: true, force: true })
    }
  }
})

test('readonly permission cancels immediately without invoking requestDecision', async () => {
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
      permission: 'readonly',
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
})

test('allow mode without requestDecision fails closed to cancelled', async () => {
  const temp = tempDir()
  try {
    const { result, logs } = await runScenario(temp, {
      mode: 'permission',
      requestId: 505,
      sessionId: 'sess-nocb',
      params: { sessionId: 'sess-nocb', options: STANDARD_OPTIONS },
    })
    assert.equal(result.finalText, 'CANCELLED')
    const response = logs.find((entry) => entry.kind === 'response')
    assert.deepEqual(response.message.result, { outcome: { outcome: 'cancelled' } })
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('mismatched sessionId is cancelled without calling stub; missing sessionId is accepted leniently', async () => {
  const temp1 = tempDir()
  let mismatchCalls = 0
  try {
    const { result } = await runScenario(temp1, {
      mode: 'permission',
      requestId: 506,
      sessionId: 'sess-active',
      params: { sessionId: 'sess-other', options: STANDARD_OPTIONS },
    }, {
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
  let missingCalls = 0
  try {
    const { result } = await runScenario(temp2, {
      mode: 'permission',
      requestId: 507,
      sessionId: 'sess-active',
      params: { options: STANDARD_OPTIONS },
    }, {
      requestDecision: async () => {
        missingCalls += 1
        return { status: 'answered', decision: { choice: 'opt-allow-once' } }
      },
    })
    assert.equal(missingCalls, 1)
    assert.equal(result.finalText, 'RESULT:opt-allow-once')
  } finally {
    fs.rmSync(temp2, { recursive: true, force: true })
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

test('resumed session matches its sessionId for permission requests', async () => {
  const temp = tempDir()
  try {
    const { result } = await runScenario(temp, {
      mode: 'permission',
      requestId: 509,
      sessionId: 'sess-resumed-9',
      params: { sessionId: 'sess-resumed-9', options: STANDARD_OPTIONS },
    }, {
      resumeSessionId: 'sess-resumed-9',
      requestDecision: async () => ({ status: 'answered', decision: { choice: 'opt-allow-always' } }),
    })
    assert.equal(result.finalText, 'RESULT:opt-allow-always')
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('malformed, duplicate, overlong, and cancel-colliding options are normalized safely', async () => {
  const tempEmpty = tempDir()
  let emptyCalls = 0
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
    }, {
      requestDecision: async () => {
        emptyCalls += 1
        return { status: 'answered', decision: { choice: '__cancel__' } }
      },
    })
    assert.equal(emptyCalls, 0)
    assert.equal(result.finalText, 'CANCELLED')
  } finally {
    fs.rmSync(tempEmpty, { recursive: true, force: true })
  }

  const tempDup = tempDir()
  try {
    let seenOptions = null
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
    }, {
      requestDecision: async (descriptor) => {
        seenOptions = descriptor.options
        return { status: 'answered', decision: { choice: '__cancel__' } }
      },
    })
    assert.equal(seenOptions.length, 3)
    assert.equal(seenOptions[0].id, '__cancel__')
    assert.equal(seenOptions[0].label, 'Vendor Cancel Option')
    assert.equal(seenOptions[0].kind, 'allow_once')
    assert.equal(seenOptions[1].id, '__cancel___')
    assert.ok(seenOptions[1].label.length <= 200)
    assert.equal('kind' in seenOptions[1], false)
    assert.deepEqual(seenOptions[2], { id: '__cancel____', label: 'Cancel', kind: 'cancel' })
    assert.equal(new Set(seenOptions.map((o) => o.id)).size, 3)
    // Choosing raw '__cancel__' selects the vendor option; synthetic cancel is '__cancel____'.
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
    let seenOptions = null
    const { result } = await runScenario(temp, {
      mode: 'permission',
      requestId: 512,
      sessionId: 'sess-opt-256',
      params: {
        sessionId: 'sess-opt-256',
        options: [
          { optionId: maxId, name: 'Long option', kind: 'allow_once' },
          { optionId: overId, name: 'Overlong option', kind: 'allow_once' },
        ],
      },
    }, {
      requestDecision: async (descriptor) => {
        seenOptions = descriptor.options
        return { status: 'answered', decision: { choice: maxId } }
      },
    })
    assert.deepEqual(seenOptions.map((option) => option.id), [maxId, '__cancel__'])
    assert.equal(result.stopReason, 'end_turn')
    assert.equal(result.finalText, 'RESULT:' + maxId)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('oversized toolCall payloads produce bounded JSON-safe summaries and details', async () => {
  const temp = tempDir()
  try {
    const deep = { level: 0, next: { level: 1, next: { level: 2, next: { level: 3, next: { level: 4, secret: 'DEEP_SECRET' } } } } }
    const wide = { command: 'rm -rf ./tmp-build && echo DONE' }
    for (let i = 0; i < 40; i += 1) wide[`field_${i}`] = `VAL_${i}_` + 'Z'.repeat(500)
    wide.deep = deep
    const hugeSecret = 'TOP_SECRET_PAYLOAD_END_MARKER'
    let captured = null
    const { result } = await runScenario(temp, {
      mode: 'permission',
      requestId: 512,
      sessionId: 'sess-big',
      params: {
        sessionId: 'sess-big',
        toolCall: {
          toolCallId: 'tc-' + 'a'.repeat(500),
          title: 'Edit critical file ' + 'T'.repeat(500),
          kind: 'edit',
          status: 'pending',
          content: [
            { type: 'diff', path: 'src/secret.js', oldText: 'A'.repeat(20000) + hugeSecret, newText: 'B'.repeat(20000) + hugeSecret },
            { type: 'text', text: 'C'.repeat(10000) + hugeSecret },
          ],
          rawInput: wide,
        },
        options: STANDARD_OPTIONS,
      },
    }, {
      requestDecision: async (descriptor) => {
        captured = descriptor
        return { status: 'answered', decision: { choice: '__cancel__' } }
      },
    })
    assert.equal(result.finalText, 'CANCELLED')
    assert.ok(captured.title.length <= 160)
    assert.ok(captured.summary.length <= 2000)
    assert.match(captured.summary, /rm -rf \.\/tmp-build/)
    assert.match(captured.summary, /edit/i)
    const serialized = JSON.stringify(captured.details)
    assert.ok(serialized.length <= 7000, `details too large: ${serialized.length}`)
    assert.equal(serialized.includes(hugeSecret), false)
    assert.equal(serialized.includes('DEEP_SECRET'), false)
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
  const handler = requestHandler('allow', async (descriptor) => {
    assert.notEqual(descriptor.options, options)
    assert.notEqual(descriptor.options[0], option)
    assert.doesNotThrow(() => JSON.stringify(descriptor))
    assert.equal(descriptor.details.rawInput.self, '[Circular]')
    assert.equal(descriptor.details.rawInput.boom, '[Unreadable]')
    return { status: 'answered', decision: { choice: 'o1' } }
  }, { getSessionId: () => 'sess-frozen' })

  assert.throws(() => handler('unknown/method', {}), /unsupported client request/)
  const out = await handler('session/request_permission', params)
  assert.deepEqual(out, { outcome: { outcome: 'selected', optionId: 'o1' } })
  assert.equal(params.options[0].optionId, 'o1')
  assert.equal(params.options[0].name, 'Allow')
})

test('abort, timeout, and unexpected child exit while pending reject cleanly without unhandledRejection', async () => {
  const unhandled = []
  const onUnhandled = (reason) => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)
  try {
    // 1. Abort cancelled while pending
    {
      const temp = tempDir()
      const gate = deferred()
      const controller = new AbortController()
      try {
        const readyFile = path.join(temp, 'ready.json')
        const configFile = path.join(temp, 'config.json')
        fs.writeFileSync(configFile, JSON.stringify({
          mode: 'permission',
          sessionId: 'sess-abort',
          readyFile,
          params: { sessionId: 'sess-abort', options: STANDARD_OPTIONS },
        }), 'utf8')
        const runPromise = withEnv({ FAKE_ACP_CONFIG: configFile }, () => runAntigravity({
          command: fakePending,
          cwd: temp,
          model: 'gemini-4-neon',
          effort: 'high',
          prompt: 'wait',
          permission: 'allow',
          timeoutMs: 8000,
          signal: controller.signal,
          requestDecision: () => gate.promise,
        }))
        const ready = await waitForFile(readyFile)
        controller.abort('cancelled')
        await assert.rejects(() => runPromise, (err) => err instanceof LaunchFailure && err.code === 'cancelled')
        assert.throws(() => process.kill(ready.pid, 0))
      } finally {
        gate.resolve({ status: 'cancelled', reason: 'cleanup' })
        fs.rmSync(temp, { recursive: true, force: true })
      }
    }

    // 2. Abort with reason timeout while pending
    {
      const temp = tempDir()
      const gate = deferred()
      const controller = new AbortController()
      try {
        const readyFile = path.join(temp, 'ready.json')
        const configFile = path.join(temp, 'config.json')
        fs.writeFileSync(configFile, JSON.stringify({
          mode: 'permission',
          sessionId: 'sess-abort-to',
          readyFile,
          params: { sessionId: 'sess-abort-to', options: STANDARD_OPTIONS },
        }), 'utf8')
        const runPromise = withEnv({ FAKE_ACP_CONFIG: configFile }, () => runAntigravity({
          command: fakePending,
          cwd: temp,
          model: 'gemini-4-neon',
          effort: 'high',
          prompt: 'wait',
          permission: 'allow',
          timeoutMs: 8000,
          signal: controller.signal,
          requestDecision: () => gate.promise,
        }))
        await waitForFile(readyFile)
        controller.abort('timeout')
        await assert.rejects(() => runPromise, (err) => err instanceof LaunchFailure && err.code === 'timeout')
      } finally {
        gate.resolve({ status: 'expired', reason: 'cleanup' })
        fs.rmSync(temp, { recursive: true, force: true })
      }
    }

    // 3. Prompt timeoutMs expires while permission request is pending
    {
      const temp = tempDir()
      const gate = deferred()
      try {
        await assert.rejects(
          () => runScenario(temp, {
            mode: 'delay-permission',
            delayMs: 2500,
            sessionId: 'sess-to',
            params: { sessionId: 'sess-to', options: STANDARD_OPTIONS },
          }, {
            timeoutMs: 900,
            requestDecision: () => gate.promise,
          }),
          (err) => err instanceof LaunchFailure && err.code === 'timeout',
        )
      } finally {
        gate.resolve({ status: 'expired', reason: 'cleanup' })
        fs.rmSync(temp, { recursive: true, force: true })
      }
    }

    // 4. Child exits abruptly while pending
    {
      const temp = tempDir()
      const gate = deferred()
      try {
        await assert.rejects(
          () => runScenario(temp, {
            mode: 'permission',
            exitAfterReadyMs: 60,
            sessionId: 'sess-exit',
            params: { sessionId: 'sess-exit', options: STANDARD_OPTIONS },
          }, {
            requestDecision: () => gate.promise,
          }),
          (err) => err instanceof LaunchFailure && err.code === 'protocol',
        )
      } finally {
        gate.resolve({ status: 'cancelled', reason: 'cleanup' })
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
