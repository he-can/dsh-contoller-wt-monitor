import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  apply,
  validateAnswerInput,
  ANSWER_PATH,
  STATE_PATH,
} from '../index.js'
import { Monitor } from '../lib/monitor.js'
import { Launcher } from '../lib/launcher.js'
import { InteractionError } from '../lib/interactions.js'

const OWNER = { principal: { kind: 'owner' } }
const GUEST = { principal: { kind: 'guest' } }

function createHost({ withTools = true, runners = {} } = {}) {
  const isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agm-answer-route-host-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = isolatedHome
  const routes = []
  const disposers = []
  const registered = []
  const services = {
    webServer: {
      register(route) {
        routes.push(route)
        return () => {
          const index = routes.indexOf(route)
          if (index >= 0) routes.splice(index, 1)
        }
      },
    },
  }
  if (withTools) {
    services.tools = {
      register(definition) {
        registered.push(definition)
        return () => {
          const index = registered.indexOf(definition)
          if (index >= 0) registered.splice(index, 1)
        }
      },
    }
  }
  const makeCtx = (available) => ({
    ...available,
    on() { return () => {} },
    logger: { warn() {} },
    effect(callback) {
      const dispose = callback()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    inject(names, callback) {
      if (!names.every((n) => services[n] !== undefined)) return
      const extra = {}
      for (const n of names) extra[n] = services[n]
      callback(makeCtx({ ...available, ...extra }))
    },
    get(name) {
      return services[name]
    },
  })
  const captured = {}
  const origMonitorStart = Monitor.prototype.start
  const origWatchdogStart = Launcher.prototype.startWatchdog
  Monitor.prototype.start = function captureMonitor() { captured.monitor = this }
  Launcher.prototype.startWatchdog = function captureLauncher() { captured.launcher = this }
  try {
    apply(makeCtx({ webServer: services.webServer }), {
      pollIntervalMs: 1000,
      lookbackHours: 24,
      maxRuns: 30,
      staleAfterMs: 300000,
      agyCommand: 'agy',
      codexCommand: 'codex',
      probeTimeoutMs: 15000,
      launchTimeoutMs: 60000,
      defaultPermission: 'readonly',
    })
  } finally {
    Monitor.prototype.start = origMonitorStart
    Launcher.prototype.startWatchdog = origWatchdogStart
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
  }
  if (captured.monitor) {
    captured.monitor.promptsForSession = () => ({ found: false, prompts: [], normalized: [], version: 0 })
    captured.monitor.findSessionFile = () => null
    captured.monitor.snapshot = (sessionId) => ({
      version: 1,
      generatedAt: captured.monitor.now(),
      poll: { intervalMs: 1000, pollCount: 1, lastPollAt: 1, lastScanAt: 1 },
      session: { id: sessionId ?? null, logFound: false, promptCount: 0, matchedCount: 0 },
      limits: { lookbackHours: 24, maxRuns: 30, staleAfterMs: 300000 },
      runs: [],
      diagnostics: [],
      totalRecent: 0,
    })
  }
  if (captured.launcher && (runners.antigravity || runners.codex)) {
    captured.launcher.runActions = {
      ...captured.launcher.runActions,
      ...runners,
    }
  }
  return {
    routes,
    registered,
    monitor: captured.monitor,
    launcher: captured.launcher,
    home: isolatedHome,
    dispose() {
      while (disposers.length) {
        try { disposers.pop()() } catch { /* ignore */ }
      }
      try { fs.rmSync(isolatedHome, { recursive: true, force: true }) } catch { /* temp cleanup */ }
    },
  }
}

function callRouteRaw(route, { method = 'POST', url = ANSWER_PATH, rawBody, headers, peer = OWNER } = {}) {
  return new Promise((resolve) => {
    const req = new EventEmitter()
    req.method = method
    req.url = url
    req.destroy = () => {}
    if (headers) req.headers = headers
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(key, value) { res.headers[key] = value },
      end(payload) {
        resolve({
          status: res.statusCode,
          body: payload ? JSON.parse(payload) : null,
          raw: payload ?? null,
          headers: res.headers,
        })
      },
    }
    route.handler(req, res, peer)
    if (rawBody !== undefined) req.emit('data', Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody))
    if (method === 'POST') req.emit('end')
  })
}

function callRoute(route, { method = 'POST', url = ANSWER_PATH, body, headers, peer = OWNER } = {}) {
  return callRouteRaw(route, {
    method,
    url,
    rawBody: body === undefined ? undefined : JSON.stringify(body),
    headers,
    peer,
  })
}

function createScriptedRunner() {
  const calls = []
  const runner = (options) => {
    let resolve
    let reject
    const promise = new Promise((res, rej) => { resolve = res; reject = rej })
    calls.push({ options, resolve, reject })
    return promise
  }
  return { runner, calls }
}

test('validateAnswerInput enforces strict schema, rejects extra keys, and preserves decision', () => {
  const base = {
    sessionId: 'sess_1-a',
    runId: '11111111-2222-4333-8444-555555555555',
    requestId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    decision: { choice: 'allow' },
  }
  const ok = validateAnswerInput(base)
  assert.equal(ok.error, undefined)
  assert.deepEqual(ok.value, base)
  assert.equal(ok.value.decision, base.decision, 'decision object is passed without mutation')

  for (const invalid of [null, undefined, [], 'str', 123, Object.create({ sessionId: 's' })]) {
    assert.deepEqual(validateAnswerInput(invalid), { error: 'invalidBody' })
  }
  for (const extraKey of ['permission', 'permissions', 'model', 'effort', 'override', 'session', 'extra']) {
    assert.deepEqual(validateAnswerInput({ ...base, [extraKey]: 'allow' }), { error: 'invalidBody' })
  }
  const protoPayload = JSON.parse('{"sessionId":"s","runId":"r","requestId":"q","decision":{"choice":"a"},"__proto__":{"admin":true}}')
  assert.deepEqual(validateAnswerInput(protoPayload), { error: 'invalidBody' })

  for (const badSession of ['', '   ', 'bad id', 'a/b', 'x'.repeat(129), 123, null]) {
    assert.deepEqual(validateAnswerInput({ ...base, sessionId: badSession }), { error: 'invalidSession' })
  }
  for (const badRun of ['', '   ', 'bad run', 'a/b', 'x'.repeat(129), 123, null]) {
    assert.deepEqual(validateAnswerInput({ ...base, runId: badRun }), { error: 'invalidRun' })
  }
  for (const badReq of ['', '   ', 'bad req', 'a/b', 'x'.repeat(129), 123, null]) {
    assert.deepEqual(validateAnswerInput({ ...base, requestId: badReq }), { error: 'invalidRequest' })
  }
  for (const badDecision of [undefined, null, [], 'allow', 42, new Date()]) {
    assert.deepEqual(validateAnswerInput({ ...base, decision: badDecision }), { error: 'invalidDecision' })
  }
})

test('ANSWER_PATH enforces owner auth, POST method, JSON limits, and never calls answerRequest on invalid input', async () => {
  const host = createHost({ withTools: true })
  try {
    assert.equal(ANSWER_PATH, '/antigravity-monitor/answer')
    assert.equal(host.registered.length, 9, 'model-facing tools: the original eight plus explicit workspace cleanup')
    const route = host.routes.find((r) => r.path === ANSWER_PATH)
    assert.ok(route)
    assert.equal(route.kind, 'exact')
    assert.equal(route.auth, 'required')

    let answerCalls = 0
    const origAnswer = host.launcher.answerRequest.bind(host.launcher)
    host.launcher.answerRequest = (...args) => {
      answerCalls += 1
      return origAnswer(...args)
    }

    const forbidden = await callRoute(route, { method: 'POST', peer: GUEST, body: {} })
    assert.equal(forbidden.status, 403)
    assert.deepEqual(forbidden.body, { error: 'forbidden' })

    for (const method of ['GET', 'PUT', 'DELETE']) {
      const wrongMethod = await callRouteRaw(route, { method, peer: OWNER })
      assert.equal(wrongMethod.status, 405)
      assert.equal(wrongMethod.headers.allow, 'POST')
    }

    const empty = await callRouteRaw(route, { method: 'POST' })
    assert.equal(empty.status, 400)
    assert.deepEqual(empty.body, { error: 'invalidBody' })

    const badJson = await callRouteRaw(route, { method: 'POST', rawBody: '{not-json' })
    assert.equal(badJson.status, 400)
    assert.deepEqual(badJson.body, { error: 'invalidJson' })

    const tooLarge = await callRouteRaw(route, { method: 'POST', rawBody: 'x'.repeat(64 * 1024 + 1) })
    assert.equal(tooLarge.status, 400)
    assert.deepEqual(tooLarge.body, { error: 'bodyTooLarge' })

    const extraKeyCases = [
      { sessionId: 's', runId: 'r', requestId: 'q', decision: { choice: 'allow' }, permission: 'allow' },
      { sessionId: 's', runId: 'r', requestId: 'q', decision: { choice: 'allow' }, model: 'opus' },
      { sessionId: 's', runId: 'r', requestId: 'q', decision: 'allow' },
      { sessionId: 's', runId: 123, requestId: 'q', decision: { choice: 'allow' } },
      { sessionId: 's', runId: 'r', requestId: 'q' },
    ]
    for (const payload of extraKeyCases) {
      const res = await callRoute(route, { body: payload })
      assert.equal(res.status, 400)
    }
    assert.equal(answerCalls, 0, 'invalid requests must never reach launcher.answerRequest')
  } finally {
    host.dispose()
  }
})

test('ANSWER_PATH maps LaunchError, InteractionError, and unknown errors without leaking secrets', async () => {
  const host = createHost({ withTools: false })
  try {
    const route = host.routes.find((r) => r.path === ANSWER_PATH)
    const validBody = {
      sessionId: 'sess-1',
      runId: 'run-1',
      requestId: 'req-1',
      decision: { choice: 'allow' },
    }

    // Unknown run -> LaunchError(404, 'notFound')
    const missingRun = await callRoute(route, { body: validBody })
    assert.equal(missingRun.status, 404)
    assert.deepEqual(missingRun.body, { error: 'notFound' })

    // Map InteractionError codes
    const errorCases = [
      { code: 'notFound', status: 404 },
      { code: 'invalidDecision', status: 400 },
      { code: 'alreadyAnswered', status: 409 },
      { code: 'expired', status: 409 },
      { code: 'cancelled', status: 409 },
      { code: 'invalidDescriptor', status: 400 },
      { code: 'staleRound', status: 400 },
    ]
    for (const item of errorCases) {
      host.launcher.answerRequest = () => {
        throw new InteractionError(item.code, 'SECRET_ANSWER_SHOULD_NOT_ECHO', 'SECRET_DETAIL')
      }
      const res = await callRoute(route, { body: validBody })
      assert.equal(res.status, item.status)
      assert.deepEqual(res.body, { error: item.code })
      assert.equal(res.raw.includes('SECRET'), false)
    }

    // Unknown error -> 500 + short diag
    host.launcher.answerRequest = () => {
      throw new Error('SECRET_INTERNAL_CRASH_' + 'x'.repeat(300))
    }
    const diagBefore = host.launcher.diagnostics.length
    const crash = await callRoute(route, { body: validBody })
    assert.equal(crash.status, 500)
    assert.deepEqual(crash.body, { error: 'answerFailed' })
    assert.equal(crash.raw.includes('SECRET'), false)
    assert.equal(host.launcher.diagnostics.length, diagBefore + 1)
    assert.match(host.launcher.diagnostics.at(-1), /^answer route: /)
    assert.ok(host.launcher.diagnostics.at(-1).length <= 220)
  } finally {
    host.dispose()
  }
})

test('ANSWER_PATH end-to-end with Launcher: approval, secret question redaction, /state, and stopping 503', async () => {
  const agy = createScriptedRunner()
  const codex = createScriptedRunner()
  const host = createHost({ runners: { antigravity: agy.runner, codex: codex.runner } })
  try {
    const answerRoute = host.routes.find((r) => r.path === ANSWER_PATH)
    const stateRoute = host.routes.find((r) => r.path === STATE_PATH)

    // 1. Approval flow
    const run1 = host.launcher.startBackground({
      sessionId: 'sess-e2e',
      harness: 'antigravity',
      model: 'gemini-4-neon',
      effort: 'high',
      permission: 'allow',
      prompt: 'approve command',
    }, { cwd: 'C:\\work' })

    const outcome1 = agy.calls[0].options.requestDecision({
      harness: 'antigravity',
      kind: 'permission',
      type: 'approval',
      title: 'Run tests',
      summary: 'npm test',
      options: [
        { id: 'opt-once', label: 'Allow once', kind: 'allow_once' },
        { id: 'opt-deny', label: 'Deny', kind: 'reject_once' },
      ],
    })

    const state1 = await callRoute(stateRoute, { method: 'GET', url: STATE_PATH + '?sessionId=sess-e2e' })
    assert.equal(state1.status, 200)
    assert.equal(state1.body.runs.length, 1)
    assert.equal(state1.body.runs[0].requests.length, 1)
    const req1 = state1.body.runs[0].requests[0]
    assert.equal(req1.status, 'pending')

    // Wrong session / wrong requestId -> 404
    const wrongSess = await callRoute(answerRoute, {
      body: { sessionId: 'other-sess', runId: run1.id, requestId: req1.requestId, decision: { choice: 'opt-deny' } },
    })
    assert.equal(wrongSess.status, 404)
    assert.deepEqual(wrongSess.body, { error: 'notFound' })

    const wrongReq = await callRoute(answerRoute, {
      body: { sessionId: 'sess-e2e', runId: run1.id, requestId: 'unknown-req-id', decision: { choice: 'opt-deny' } },
    })
    assert.equal(wrongReq.status, 404)
    assert.deepEqual(wrongReq.body, { error: 'notFound' })

    // Invalid decision -> 400 and still pending
    const badChoice = await callRoute(answerRoute, {
      body: { sessionId: 'sess-e2e', runId: run1.id, requestId: req1.requestId, decision: { choice: 'nonexistent' } },
    })
    assert.equal(badChoice.status, 400)
    assert.deepEqual(badChoice.body, { error: 'invalidDecision' })

    // Valid non-first choice -> 200 and settles outcome with exact decision
    const ok1 = await callRoute(answerRoute, {
      body: { sessionId: 'sess-e2e', runId: run1.id, requestId: req1.requestId, decision: { choice: 'opt-deny' } },
    })
    assert.equal(ok1.status, 200)
    assert.equal(ok1.body.ok, true)
    assert.equal(ok1.body.request.status, 'answered')
    assert.deepEqual(ok1.body.request.decision, { choice: 'opt-deny' })
    assert.deepEqual(await outcome1, { status: 'answered', decision: { choice: 'opt-deny' } })

    // Re-answering -> 409 alreadyAnswered
    const dup = await callRoute(answerRoute, {
      body: { sessionId: 'sess-e2e', runId: run1.id, requestId: req1.requestId, decision: { choice: 'opt-once' } },
    })
    assert.equal(dup.status, 409)
    assert.deepEqual(dup.body, { error: 'alreadyAnswered' })

    agy.calls[0].resolve({ stopReason: 'end_turn', finalText: 'done 1' })
    await run1.promise

    // 2. Question flow with secret redaction
    const run2 = host.launcher.startBackground({
      sessionId: 'sess-q',
      harness: 'codex',
      model: 'deepseek-v4.1-flash',
      effort: 'high',
      permission: 'readonly',
      prompt: 'ask token',
    }, { cwd: 'C:\\work' })

    const outcome2 = codex.calls[0].options.requestDecision({
      harness: 'codex',
      kind: 'userInput',
      type: 'question',
      title: 'Need secret',
      questions: [
        { id: 'env', header: 'Env', question: 'Env?', options: [{ label: 'prod', description: 'Prod' }] },
        { id: 'tok', header: 'Token', question: 'Token?', isSecret: true },
      ],
    })
    const [req2] = host.launcher.listRequests(run2.id, 'sess-q')
    const secretVal = 'super-secret-api-token-999'
    const ok2 = await callRoute(answerRoute, {
      body: {
        sessionId: 'sess-q',
        runId: run2.id,
        requestId: req2.requestId,
        decision: { answers: { env: ['prod'], tok: [secretVal] } },
      },
    })
    assert.equal(ok2.status, 200)
    assert.equal(ok2.body.ok, true)
    assert.deepEqual(ok2.body.request.decision, { answers: { env: ['prod'], tok: ['[REDACTED]'] } })
    assert.equal(ok2.raw.includes(secretVal), false)
    assert.deepEqual(await outcome2, {
      status: 'answered',
      decision: { answers: { env: ['prod'], tok: [secretVal] } },
    })

    const stateQ = await callRoute(stateRoute, { method: 'GET', url: STATE_PATH + '?sessionId=sess-q' })
    assert.equal(stateQ.raw.includes(secretVal), false)
    assert.deepEqual(stateQ.body.runs[0].requests[0].decision, {
      answers: { env: ['prod'], tok: ['[REDACTED]'] },
    })

    codex.calls[0].resolve({ status: 'completed', finalText: 'done 2' })
    await run2.promise

    // 3. Stopping -> 503 unavailable
    host.launcher.stop()
    const afterStop = await callRoute(answerRoute, {
      body: { sessionId: 'sess-e2e', runId: run1.id, requestId: req1.requestId, decision: { choice: 'opt-deny' } },
    })
    assert.equal(afterStop.status, 503)
    assert.deepEqual(afterStop.body, { error: 'unavailable' })
  } finally {
    host.dispose()
  }
})
