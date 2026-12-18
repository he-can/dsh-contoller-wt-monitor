import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { JsonRpcLineClient } from '../lib/rpc.js'
import { createCodexMessageCollector, runCodex } from '../lib/codex.js'
import { createAcpMessageCollector, runAntigravity } from '../lib/acp.js'
import { LaunchFailure } from '../lib/failure.js'

const tempDir = () => fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-session-proto-'))
const fakeCodex = path.join(import.meta.dirname, '..', 'test-fixtures', 'fake-codex-session.mjs')
const fakeAcp = path.join(import.meta.dirname, '..', 'test-fixtures', 'fake-acp-session.mjs')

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

test('JsonRpcLineClient preserves JSON-RPC error code, rpcMessage and rpc error prefix', async () => {
  const temp = tempDir()
  try {
    const script = path.join(temp, 'err-rpc.mjs')
    fs.writeFileSync(script, [
      "import readline from 'node:readline'",
      'const rl = readline.createInterface({ input: process.stdin })',
      'const send = (p) => process.stdout.write(JSON.stringify(p) + "\\n")',
      "rl.on('line', (line) => {",
      '  const msg = JSON.parse(line)',
      "  if (msg.method === 'full') send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: 'session requires load' } })",
      "  if (msg.method === 'zero') send({ jsonrpc: '2.0', id: msg.id, error: { code: 0, message: 'zero code' } })",
      "  if (msg.method === 'codeOnly') send({ jsonrpc: '2.0', id: msg.id, error: { code: -32000 } })",
      "  if (msg.method === 'msgOnly') send({ jsonrpc: '2.0', id: msg.id, error: { message: 'only msg' } })",
      '})',
      '',
    ].join('\n'))
    const child = spawn(process.execPath, [script], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    const client = new JsonRpcLineClient(child)
    try {
      await assert.rejects(
        () => client.request('full', {}, 5000),
        (err) => err instanceof Error
          && err.code === -32603
          && err.rpcMessage === 'session requires load'
          && err.message.includes('rpc error')
          && err.message.includes('-32603')
          && err.message.includes('session requires load'),
      )
      await assert.rejects(
        () => client.request('zero', {}, 5000),
        (err) => err.code === 0 && err.rpcMessage === 'zero code' && err.message.includes('rpc error'),
      )
      await assert.rejects(
        () => client.request('codeOnly', {}, 5000),
        (err) => err.code === -32000 && err.rpcMessage === '' && err.message.includes('rpc error'),
      )
      await assert.rejects(
        () => client.request('msgOnly', {}, 5000),
        (err) => err.code === undefined && err.rpcMessage === 'only msg' && err.message.includes('rpc error'),
      )
      const hang = client.request('hang', {}, 10000)
      const start = Date.now()
      const disposePromise = client.dispose(1500)
      await assert.rejects(() => hang, /disposed/)
      assert.ok(Date.now() - start < 800, 'dispose rejects pending requests promptly')
      await disposePromise
    } finally {
      await client.dispose(200)
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('createCodexMessageCollector reset and commentary filtering', () => {
  const collector = createCodexMessageCollector()
  collector.push('item/started', { item: { id: 'c1', type: 'agentMessage', phase: 'commentary' } })
  collector.push('item/agentMessage/delta', { itemId: 'c1', delta: 'thinking ' })
  collector.push('agentMessage/delta', { phase: 'commentary', delta: 'more thinking ' })
  collector.push('item/completed', { item: { id: 'c1', type: 'agentMessage', phase: 'commentary', text: 'thinking complete' } })
  collector.push('item/agentMessage/delta', { itemId: 'f1', delta: 'Hello' })
  assert.equal(collector.text(), 'Hello')
  collector.push('item/completed', { item: { id: 'f1', type: 'agentMessage', text: 'Hello world' } })
  assert.equal(collector.text(), 'Hello world')

  collector.reset()
  assert.equal(collector.text(), '')
  collector.push('item/agentMessage/delta', { delta: 'Second' })
  assert.equal(collector.text(), 'Second')
})

test('runCodex supports thread/resume with excludeTurns, resets stale text, ignores commentary, and validates thread id', async () => {
  const temp = tempDir()
  const logFile = path.join(temp, 'codex-log.json')
  try {
    let startedId = ''
    await withEnv({ FAKE_CODEX_MODE: 'normal', FAKE_CODEX_LOG_FILE: logFile, FAKE_CODEX_START_DELAY_MS: undefined }, async () => {
      const first = await runCodex({
        command: fakeCodex, cwd: temp, model: 'gpt-5', effort: 'high', prompt: 'turn one',
        permission: 'readonly', subagents: { allowSubagents: false }, autoCompactThresholdTokens: 200000,
        timeoutMs: 10000, onStart: (id) => { startedId = id },
      })
      assert.equal(startedId, 'thread-1')
      assert.equal(first.status, 'completed')
      assert.equal(first.finalText, 'REPLY:turn one')
    })

    let resumedId = ''
    await withEnv({ FAKE_CODEX_MODE: 'resume-clean', FAKE_CODEX_LOG_FILE: logFile, FAKE_CODEX_START_DELAY_MS: undefined }, async () => {
      const second = await runCodex({
        command: fakeCodex, cwd: temp, model: 'gpt-5', effort: 'medium', prompt: 'turn two',
        permission: 'allow', resumeThreadId: startedId,
        subagents: { allowSubagents: true, maxDepth: 2, maxConcurrent: 3 }, autoCompactThresholdTokens: 250000,
        timeoutMs: 10000, onStart: (id) => { resumedId = id },
      })
      assert.equal(resumedId, 'thread-1')
      assert.equal(second.status, 'completed')
      assert.equal(second.finalText, 'REPLY:turn two')
      assert.equal(second.finalText.includes('STALE'), false)
      assert.equal(second.finalText.includes('COMMENTARY'), false)
    })

    const log = JSON.parse(fs.readFileSync(logFile, 'utf8'))
    assert.ok(log.argv.includes('features.multi_agent=true'))
    assert.ok(log.argv.includes('agents.max_depth=2'))
    assert.ok(log.argv.includes('model_auto_compact_token_limit=250000'))
    const resumeCall = log.events.find((e) => e.method === 'thread/resume')
    assert.ok(resumeCall)
    assert.equal(log.events.some((e) => e.method === 'thread/start'), false)
    assert.deepEqual(resumeCall.params, {
      threadId: 'thread-1',
      cwd: temp,
      model: 'gpt-5',
      approvalPolicy: 'on-request',
      sandbox: 'workspace-write',
      excludeTurns: true,
    })

    await withEnv({ FAKE_CODEX_MODE: 'resume-mismatch', FAKE_CODEX_LOG_FILE: logFile }, async () => {
      await assert.rejects(
        () => runCodex({
          command: fakeCodex, cwd: temp, model: 'gpt-5', effort: 'high', prompt: 'bad',
          permission: 'readonly', resumeThreadId: 'thread-1', timeoutMs: 10000,
        }),
        (err) => err instanceof LaunchFailure && err.code === 'protocol' && err.detail.includes('mismatched'),
      )
    })
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('runCodex onControl handle waits for turnId, sends exact turn/steer params, and respects post-completion steer', async () => {
  const temp = tempDir()
  const logFile = path.join(temp, 'steer-log.json')
  try {
    let savedHandle = null
    let initialTurnId = 'unset'
    let steerPromise = null
    await withEnv({ FAKE_CODEX_MODE: 'steer-wait', FAKE_CODEX_LOG_FILE: logFile, FAKE_CODEX_START_DELAY_MS: '40' }, async () => {
      const result = await runCodex({
        command: fakeCodex, cwd: temp, model: 'gpt-5', effort: 'high', prompt: 'initial',
        permission: 'readonly', timeoutMs: 10000,
        onControl: (handle) => {
          savedHandle = handle
          initialTurnId = handle.turnId
          steerPromise = handle.steer('change course')
        },
      })
      assert.equal(initialTurnId, '')
      assert.equal(savedHandle.turnId, 'turn-1')
      assert.deepEqual(await steerPromise, { ok: true })
      assert.equal(result.status, 'completed')
      assert.equal(result.finalText, 'STEERED:change course')
    })

    const log = JSON.parse(fs.readFileSync(logFile, 'utf8'))
    const steerCall = log.events.find((e) => e.method === 'turn/steer')
    assert.deepEqual(steerCall.params, {
      threadId: 'thread-1',
      expectedTurnId: 'turn-1',
      input: [{ type: 'text', text: 'change course', text_elements: [] }],
    })

    const late = await savedHandle.steer('too late')
    assert.equal(late.ok, false)
    assert.equal(late.reason, 'turnEnded')
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('runCodex steer grace period waits for in-flight steer ack and resolves failed (not turnEnded) on expiry', async () => {
  const temp = tempDir()
  try {
    await withEnv({ FAKE_CODEX_MODE: 'steer-grace-ok', FAKE_CODEX_LOG_FILE: undefined, FAKE_CODEX_START_DELAY_MS: undefined }, async () => {
      const order = []
      let steerPromise = null
      const result = await runCodex({
        command: fakeCodex, cwd: temp, model: 'gpt-5', effort: 'high', prompt: 'race ok',
        permission: 'readonly', timeoutMs: 10000, steerGraceMs: 500,
        onControl: (handle) => {
          steerPromise = handle.steer('just in time').then((res) => {
            order.push('steer')
            return res
          })
        },
      })
      order.push('run')
      assert.deepEqual(await steerPromise, { ok: true })
      assert.equal(result.status, 'completed')
      assert.equal(result.finalText, 'COMPLETED BEFORE STEER ACK')
      assert.deepEqual(order, ['steer', 'run'])
    })

    await withEnv({ FAKE_CODEX_MODE: 'steer-grace-expire', FAKE_CODEX_LOG_FILE: undefined, FAKE_CODEX_START_DELAY_MS: undefined }, async () => {
      let steerPromise = null
      const start = Date.now()
      const result = await runCodex({
        command: fakeCodex, cwd: temp, model: 'gpt-5', effort: 'high', prompt: 'race expire',
        permission: 'readonly', timeoutMs: 10000, steerGraceMs: 100,
        onControl: (handle) => {
          steerPromise = handle.steer('hung steer')
        },
      })
      const elapsed = Date.now() - start
      const steerResult = await steerPromise
      assert.equal(steerResult.ok, false)
      assert.equal(steerResult.reason, 'failed')
      assert.equal(result.status, 'completed')
      assert.equal(result.finalText, 'COMPLETED WITHOUT STEER ACK')
      assert.ok(elapsed >= 80 && elapsed < 1000, `expected bounded grace wait, got ${elapsed}ms`)
    })
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('runCodex steer classifies turnEnded, mismatch, generic RPC error, timeout, and abort without unhandled rejections', async () => {
  const temp = tempDir()
  const unhandled = []
  const onUnhandled = (reason) => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)
  try {
    const runWithMode = async (mode, extra = {}) => {
      let steerPromise = null
      return withEnv({ FAKE_CODEX_MODE: mode, FAKE_CODEX_LOG_FILE: undefined, FAKE_CODEX_START_DELAY_MS: undefined }, async () => {
        const result = await runCodex({
          command: fakeCodex, cwd: temp, model: 'gpt-5', effort: 'high', prompt: 'p',
          permission: 'readonly', timeoutMs: 10000,
          onControl: (handle) => { steerPromise = handle.steer('s') },
          ...extra,
        })
        return { result, steer: await steerPromise }
      })
    }

    const ended = await runWithMode('steer-err-ended')
    assert.equal(ended.steer.ok, false)
    assert.equal(ended.steer.reason, 'turnEnded')
    assert.equal(ended.result.status, 'completed')

    const expected = await runWithMode('steer-err-expected')
    assert.equal(expected.steer.ok, false)
    assert.equal(expected.steer.reason, 'turnEnded')
    assert.equal(expected.result.status, 'completed')

    const mismatch = await runWithMode('steer-mismatch')
    assert.equal(mismatch.steer.ok, false)
    assert.equal(mismatch.steer.reason, 'failed')
    assert.match(mismatch.steer.detail, /turn id mismatch: expected turn-1, got turn-other/)
    assert.equal(mismatch.result.status, 'completed')

    const generic = await runWithMode('steer-err-generic')
    assert.equal(generic.steer.ok, false)
    assert.equal(generic.steer.reason, 'failed')
    assert.equal(generic.steer.rpcCode, -32001)
    assert.equal(generic.result.status, 'completed')
    assert.equal(generic.result.finalText, 'STILL SUCCEEDED')

    const timedOut = await runWithMode('steer-timeout', { steerTimeoutMs: 60 })
    assert.equal(timedOut.steer.ok, false)
    assert.equal(timedOut.steer.reason, 'failed')
    assert.match(timedOut.steer.detail, /timed out/)
    assert.equal(timedOut.result.status, 'completed')
    assert.equal(timedOut.result.finalText, 'MAIN TURN OK')

    // Abort while waiting for turnId
    await withEnv({ FAKE_CODEX_MODE: 'abort-before-turn-id' }, async () => {
      const controller = new AbortController()
      let steerPromise = null
      const runPromise = runCodex({
        command: fakeCodex, cwd: temp, model: 'gpt-5', effort: 'high', prompt: 'p',
        permission: 'readonly', timeoutMs: 10000, signal: controller.signal,
        onControl: (handle) => {
          steerPromise = handle.steer('waiting')
          setTimeout(() => controller.abort('cancelled'), 30).unref()
        },
      })
      await assert.rejects(() => runPromise, (err) => err instanceof LaunchFailure && err.code === 'cancelled')
      const steerRes = await steerPromise
      assert.equal(steerRes.ok, false)
      assert.equal(steerRes.reason, 'failed')
    })

    // Abort while turn/steer RPC is in flight
    await withEnv({ FAKE_CODEX_MODE: 'abort-inflight-steer' }, async () => {
      const controller = new AbortController()
      let steerPromise = null
      const runPromise = runCodex({
        command: fakeCodex, cwd: temp, model: 'gpt-5', effort: 'high', prompt: 'p',
        permission: 'readonly', timeoutMs: 10000, signal: controller.signal,
        onControl: (handle) => {
          steerPromise = handle.steer('inflight')
          setTimeout(() => controller.abort('cancelled'), 50).unref()
        },
      })
      await assert.rejects(() => runPromise, (err) => err instanceof LaunchFailure && err.code === 'cancelled')
      const steerRes = await steerPromise
      assert.equal(steerRes.ok, false)
      assert.equal(steerRes.reason, 'failed')
    })

    await new Promise((r) => setTimeout(r, 20))
    assert.deepEqual(unhandled, [])
  } finally {
    process.off('unhandledRejection', onUnhandled)
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('runAntigravity supports session/resume without policy header or config_option, and falls back to session/load ignoring replay', async () => {
  const temp = tempDir()
  const logFile = path.join(temp, 'acp-log.json')
  try {
    const acpCollector = createAcpMessageCollector()
    acpCollector.push('session/update', { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'old' } } })
    acpCollector.reset()
    assert.equal(acpCollector.text(), '')

    // First run: session/new
    let firstSessionId = ''
    await withEnv({ FAKE_ACP_MODE: 'resume-ok', FAKE_ACP_LOG_FILE: logFile }, async () => {
      const res = await runAntigravity({
        command: fakeAcp, cwd: temp, model: 'gemini-4-neon', effort: 'high', prompt: 'hello one',
        permission: 'readonly', subagents: { allowSubagents: false }, timeoutMs: 10000,
        onStart: (id) => { firstSessionId = id },
      })
      assert.equal(firstSessionId, 'sess-acp-1')
      assert.equal(res.stopReason, 'end_turn')
      assert.match(res.finalText, /\[Subagent policy set by the user/)
    })
    let events = JSON.parse(fs.readFileSync(logFile, 'utf8'))
    assert.ok(events.some((e) => e.method === 'session/new'))
    assert.equal(events.filter((e) => e.method === 'session/set_config_option').length, 2)

    // Second run: session/resume
    let resumedId = ''
    const resumeContexts = []
    await withEnv({ FAKE_ACP_MODE: 'resume-ok', FAKE_ACP_LOG_FILE: logFile }, async () => {
      const res = await runAntigravity({
        command: fakeAcp, cwd: temp, model: 'gemini-4-neon', effort: 'high', prompt: 'hello two',
        permission: 'readonly', subagents: { allowSubagents: false }, resumeSessionId: firstSessionId, timeoutMs: 10000,
        onStart: (id) => { resumedId = id },
        onContext: (ctx) => resumeContexts.push(ctx),
      })
      assert.equal(resumedId, 'sess-acp-1')
      assert.equal(res.stopReason, 'end_turn')
      assert.equal(res.finalText, 'NEW:hello two')
      assert.deepEqual(resumeContexts, [{ used: 12000, window: 1048576, percent: 1 }])
    })
    events = JSON.parse(fs.readFileSync(logFile, 'utf8'))
    assert.equal(events.some((e) => e.method === 'session/new'), false)
    assert.equal(events.some((e) => e.method === 'session/set_config_option'), false)
    const resumeCall = events.find((e) => e.method === 'session/resume')
    assert.deepEqual(resumeCall.params, { sessionId: 'sess-acp-1', cwd: temp, mcpServers: [] })
    const promptCall = events.find((e) => e.method === 'session/prompt')
    assert.equal(promptCall.params.prompt[0].text, 'hello two')

    // Third run: session/resume fails -> fallback to session/load, ignoring replayed history and usage_update
    let loadedId = ''
    const loadContexts = []
    await withEnv({ FAKE_ACP_MODE: 'resume-fallback-load', FAKE_ACP_LOG_FILE: logFile }, async () => {
      const res = await runAntigravity({
        command: fakeAcp, cwd: temp, model: 'gemini-4-neon', effort: 'high', prompt: 'hello three',
        permission: 'readonly', subagents: { allowSubagents: false }, resumeSessionId: firstSessionId, timeoutMs: 10000,
        onStart: (id) => { loadedId = id },
        onContext: (ctx) => loadContexts.push(ctx),
      })
      assert.equal(loadedId, 'sess-acp-1')
      assert.equal(res.stopReason, 'end_turn')
      assert.equal(res.finalText, 'NEW:hello three')
      assert.equal(res.finalText.includes('OLD REPLAY'), false)
      assert.deepEqual(loadContexts, [{ used: 12000, window: 1048576, percent: 1 }])
    })
    events = JSON.parse(fs.readFileSync(logFile, 'utf8'))
    assert.equal(events.some((e) => e.method === 'session/resume'), true)
    const loadCall = events.find((e) => e.method === 'session/load')
    assert.deepEqual(loadCall.params, { sessionId: 'sess-acp-1', cwd: temp, mcpServers: [] })
    assert.equal(events.some((e) => e.method === 'session/set_config_option'), false)
    assert.equal(events.some((e) => e.method === 'session/new'), false)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('runAntigravity rejects a mismatched sessionId returned by session/resume or session/load fallback', async () => {
  const temp = tempDir()
  const logFile = path.join(temp, 'acp-mismatch-log.json')
  const request = {
    command: fakeAcp, cwd: temp, model: 'gemini-4-neon', effort: 'high', prompt: 'hello again',
    permission: 'readonly', subagents: { allowSubagents: false }, resumeSessionId: 'sess-acp-1', timeoutMs: 10000,
  }
  try {
    await withEnv({ FAKE_ACP_MODE: 'resume-mismatch', FAKE_ACP_LOG_FILE: logFile }, async () => {
      let started = false
      await assert.rejects(
        () => runAntigravity({ ...request, onStart: () => { started = true } }),
        (error) => error instanceof LaunchFailure && error.code === 'protocol'
          && error.detail === 'session/resume returned mismatched session id',
      )
      assert.equal(started, false, 'a mismatched resume must not report the wrong session as started')
      const events = JSON.parse(fs.readFileSync(logFile, 'utf8'))
      assert.equal(events.some((event) => event.method === 'session/load'), false)
      assert.equal(events.some((event) => event.method === 'session/prompt'), false)
    })

    await withEnv({ FAKE_ACP_MODE: 'load-mismatch', FAKE_ACP_LOG_FILE: logFile }, async () => {
      let started = false
      await assert.rejects(
        () => runAntigravity({ ...request, onStart: () => { started = true } }),
        (error) => error instanceof LaunchFailure && error.code === 'protocol'
          && error.detail === 'session/load returned mismatched session id',
      )
      assert.equal(started, false)
      const events = JSON.parse(fs.readFileSync(logFile, 'utf8'))
      assert.equal(events.some((event) => event.method === 'session/resume'), true)
      assert.equal(events.some((event) => event.method === 'session/load'), true)
      assert.equal(events.some((event) => event.method === 'session/prompt'), false)
    })
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})
