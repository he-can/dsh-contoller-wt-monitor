import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { apply, ANSWER_PATH, STATE_PATH } from '../index.js'
import { Monitor } from '../lib/monitor.js'
import { Launcher } from '../lib/launcher.js'

const fakeAcpPending = path.join(import.meta.dirname, '..', 'test-fixtures', 'fake-acp-pending.mjs')
const fakeCodexPending = path.join(import.meta.dirname, '..', 'test-fixtures', 'fake-codex-pending.mjs')
const OWNER = { principal: { kind: 'owner' } }
const GUEST = { principal: { kind: 'guest' } }
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function tempDir() {
  return fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-stage2-'))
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

async function waitFor(predicate, timeoutMs = 8000, intervalMs = 20) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await predicate()
    if (value) return value
    await sleep(intervalMs)
  }
  throw new Error(`timed out after ${timeoutMs}ms waiting for condition`)
}

function baseSnapshot(sessionId) {
  const now = Date.now()
  return {
    version: 1,
    generatedAt: now,
    poll: { intervalMs: 1000, pollCount: 1, lastPollAt: now, lastScanAt: now },
    session: { id: sessionId ?? null, logFound: false, promptCount: 0, matchedCount: 0 },
    limits: { lookbackHours: 24, maxRuns: 30, staleAfterMs: 300000 },
    runs: [],
    diagnostics: [],
    totalRecent: 0,
  }
}

function createHost(cwd) {
  const isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agm-stage2-host-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = isolatedHome
  const routes = []
  const disposers = []
  const delivered = []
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
    agents: {
      get(sessionId) {
        return {
          steer(message) {
            delivered.push({ sessionId, message, via: 'steer' })
            return undefined
          },
          followup() {
            throw new Error('followup must not be used when steer exists')
          },
        }
      },
    },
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
    inject() {},
    get(name) {
      return services[name]
    },
  })
  const captured = {}
  const originalMonitorStart = Monitor.prototype.start
  const originalWatchdogStart = Launcher.prototype.startWatchdog
  Monitor.prototype.start = function captureMonitor() { captured.monitor = this }
  Launcher.prototype.startWatchdog = function captureLauncher() { captured.launcher = this }
  try {
    apply(makeCtx({ webServer: services.webServer }), {
      pollIntervalMs: 1000,
      lookbackHours: 24,
      maxRuns: 30,
      staleAfterMs: 300000,
      agyCommand: fakeAcpPending,
      codexCommand: fakeCodexPending,
      probeTimeoutMs: 15000,
      launchTimeoutMs: 15000,
      defaultPermission: 'readonly',
    })
  } finally {
    Monitor.prototype.start = originalMonitorStart
    Launcher.prototype.startWatchdog = originalWatchdogStart
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
  }
  if (captured.monitor) {
    captured.monitor.promptsForSession = () => ({ found: false, prompts: [], normalized: [], version: 0 })
    captured.monitor.findSessionFile = () => null
    captured.monitor.sessionCwd = () => cwd
    captured.monitor.snapshot = (sessionId) => baseSnapshot(sessionId)
  }
  return {
    routes,
    launcher: captured.launcher,
    delivered,
    home: isolatedHome,
    dispose() {
      while (disposers.length) {
        try { disposers.pop()() } catch { /* ignore */ }
      }
      try { fs.rmSync(isolatedHome, { recursive: true, force: true }) } catch { /* temp cleanup */ }
    },
  }
}

function callRoute(route, { method = 'POST', url = '', body, peer = OWNER } = {}) {
  return new Promise((resolve) => {
    const req = new EventEmitter()
    req.method = method
    req.url = url
    req.destroy = () => {}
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
    if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body)))
    if (method === 'POST') req.emit('end')
  })
}

function readJsonLines(filePath) {
  if (!fs.existsSync(filePath)) return []
  return fs.readFileSync(filePath, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

function readJson(filePath) {
  if (!fs.existsSync(filePath)) return null
  return JSON.parse(fs.readFileSync(filePath, 'utf8'))
}

async function cleanupHost(host, temp, runs) {
  try { host.launcher.stop() } catch { /* already stopped */ }
  await Promise.allSettled(runs.flatMap((run) => [run?.promise, run?.inFlightRound].filter(Boolean)))
  try { host.dispose() } catch { /* ignore */ }
  await sleep(20)
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 40 })
}

test('stage2 e2e: real Codex fake approval enters /state, enforces answer route guards, and unblocks via owner POST', async () => {
  const temp = tempDir()
  const host = createHost(temp)
  const runs = []
  try {
    const specFile = path.join(temp, 'codex-spec.json')
    const logFile = path.join(temp, 'codex-log.json')
    const markerFile = path.join(temp, 'codex-marker.txt')
    fs.writeFileSync(specFile, JSON.stringify({
      requests: [{
        id: 'approval-stage2',
        method: 'item/commandExecution/requestApproval',
        params: {
          kind: 'command',
          threadId: 'thread-pending-1',
          turnId: 'turn-pending-1',
          itemId: 'item-1',
          startedAtMs: 1,
          command: 'npm test -- --runInBand',
          cwd: temp,
          reason: 'Run the project test suite',
        },
      }],
      completeText: 'STAGE2 CODEX DONE',
    }), 'utf8')
    const stateRoute = host.routes.find((route) => route.path === STATE_PATH)
    const answerRoute = host.routes.find((route) => route.path === ANSWER_PATH)
    assert.ok(stateRoute && answerRoute)

    await withEnv({
      FAKE_CODEX_PENDING_SPEC_FILE: specFile,
      FAKE_CODEX_PENDING_LOG_FILE: logFile,
      FAKE_CODEX_PENDING_MARKER_FILE: markerFile,
    }, async () => {
      const run = host.launcher.startBackground({
        sessionId: 'sess-stage2',
        harness: 'codex',
        model: 'gpt-5',
        effort: 'high',
        permission: 'allow',
        prompt: 'stage2 approval',
      })
      runs.push(run)
      await waitFor(() => host.launcher.listRequests(run.id, 'sess-stage2').some((item) => item.status === 'pending'))

      const stateRes = await callRoute(stateRoute, { method: 'GET', url: STATE_PATH + '?sessionId=sess-stage2' })
      assert.equal(stateRes.status, 200)
      const stateRun = stateRes.body.runs.find((item) => item.key === run.key)
      assert.ok(stateRun)
      assert.equal(stateRun.status, 'running')
      assert.equal(stateRun.requests.length, 1)
      const request = stateRun.requests[0]
      assert.equal(request.status, 'pending')
      assert.equal(request.runId, run.id)
      assert.equal(request.type, 'approval')
      assert.equal(request.title, 'Command approval')
      assert.deepEqual(request.options.map((option) => option.id), ['accept', 'acceptForSession', 'decline', 'cancel'])
      assert.match(request.summary, /npm test -- --runInBand/)
      assert.equal(request.details.command, 'npm test -- --runInBand')
      assert.equal('sessionId' in request, false)
      assert.equal(JSON.stringify(request).includes('thread-pending-1'), false, 'safe request views exclude raw protocol params')

      const body = {
        sessionId: 'sess-stage2',
        runId: request.runId,
        requestId: request.requestId,
        decision: { choice: request.options[2].id },
      }
      const forbidden = await callRoute(answerRoute, { body, peer: GUEST })
      assert.equal(forbidden.status, 403)
      const wrongSession = await callRoute(answerRoute, { body: { ...body, sessionId: 'other-session' } })
      assert.equal(wrongSession.status, 404)
      assert.deepEqual(wrongSession.body, { error: 'notFound' })
      const extraPermission = await callRoute(answerRoute, { body: { ...body, permission: 'allow' } })
      assert.equal(extraPermission.status, 400)
      assert.deepEqual(extraPermission.body, { error: 'invalidBody' })

      assert.equal(host.launcher.getRequest(run.id, 'sess-stage2', request.requestId).status, 'pending')
      assert.deepEqual(readJson(logFile).responses, [], 'guarded requests must not reach the native child')

      const answered = await callRoute(answerRoute, { body })
      assert.equal(answered.status, 200)
      assert.equal(answered.body.ok, true)
      assert.equal(answered.body.request.status, 'answered')
      assert.deepEqual(answered.body.request.decision, { choice: 'decline' })

      const final = await run.promise
      assert.equal(final.status, 'done')
      assert.equal(final.finalText, 'STAGE2 CODEX DONE')
      assert.deepEqual(readJson(logFile).responses, [
        { id: 'approval-stage2', result: { decision: 'decline' } },
      ])

      const duplicate = await callRoute(answerRoute, { body: { ...body, decision: { choice: 'accept' } } })
      assert.equal(duplicate.status, 409)
      assert.deepEqual(duplicate.body, { error: 'alreadyAnswered' })
      assert.equal(readJson(logFile).responses.length, 1, 'duplicate answer must not be delivered')

      const doneState = await callRoute(stateRoute, { method: 'GET', url: STATE_PATH + '?sessionId=sess-stage2' })
      const doneRun = doneState.body.runs.find((item) => item.key === run.key)
      assert.equal(doneRun.status, 'done')
      assert.equal(doneRun.requests.length, 1)
      assert.equal(doneRun.requests[0].status, 'answered')
      assert.deepEqual(doneRun.requests[0].decision, { choice: 'decline' })
      assert.ok(host.delivered.some((entry) => entry.sessionId === 'sess-stage2'))
      const notices = host.delivered.map((entry) => entry.message.source?.kind)
      assert.equal(notices.includes('user'), false)
      assert.equal(host.delivered.some((entry) => entry.sessionId === 'sess-stage2' && entry.via === 'steer'), true)
      assert.equal(notices.includes('antigravity-monitor-interaction'), true)
    })
  } finally {
    await cleanupHost(host, temp, runs)
  }
})

test('stage2 e2e: real ACP fake permission pending flows through /state and /answer to the chosen non-first option', async () => {
  const temp = tempDir()
  const host = createHost(temp)
  const runs = []
  try {
    const configFile = path.join(temp, 'acp-config.json')
    const logFile = path.join(temp, 'acp-events.jsonl')
    fs.writeFileSync(configFile, JSON.stringify({
      mode: 'permission',
      requestId: 911,
      sessionId: 'sess-acp-stage2',
      logFile,
      readyFile: path.join(temp, 'acp-ready.json'),
      params: {
        sessionId: 'sess-acp-stage2',
        toolCall: {
          toolCallId: 'tc-stage2',
          title: 'Run build',
          kind: 'execute',
          status: 'pending',
          rawInput: { command: 'npm run build' },
        },
        options: [
          { optionId: 'opt-allow-once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'opt-allow-always', name: 'Allow always', kind: 'allow_always' },
          { optionId: 'opt-reject-once', name: 'Reject once', kind: 'reject_once' },
        ],
      },
    }), 'utf8')
    const stateRoute = host.routes.find((route) => route.path === STATE_PATH)
    const answerRoute = host.routes.find((route) => route.path === ANSWER_PATH)

    await withEnv({ FAKE_ACP_CONFIG: configFile }, async () => {
      const run = host.launcher.startBackground({
        sessionId: 'sess-acp-stage2',
        harness: 'antigravity',
        model: 'gemini-4-neon',
        effort: 'high',
        permission: 'allow',
        prompt: 'stage2 acp',
      })
      runs.push(run)
      await waitFor(() => host.launcher.listRequests(run.id, 'sess-acp-stage2').some((item) => item.status === 'pending'))

      const stateRes = await callRoute(stateRoute, { method: 'GET', url: STATE_PATH + '?sessionId=sess-acp-stage2' })
      const stateRun = stateRes.body.runs.find((item) => item.key === run.key)
      assert.equal(stateRun.status, 'running')
      const request = stateRun.requests[0]
      assert.equal(request.type, 'approval')
      assert.equal(request.title, 'Antigravity permission: execute - Run build')
      assert.match(request.summary, /Command: npm run build/)
      assert.deepEqual(request.options.map((option) => option.id), ['opt-allow-once', 'opt-allow-always', 'opt-reject-once', '__cancel__'])

      const chosen = request.options.find((option) => option.id === 'opt-allow-always')
      const answered = await callRoute(answerRoute, {
        body: {
          sessionId: 'sess-acp-stage2',
          runId: request.runId,
          requestId: request.requestId,
          decision: { choice: chosen.id },
        },
      })
      assert.equal(answered.status, 200)
      assert.equal(answered.body.request.status, 'answered')
      assert.deepEqual(answered.body.request.decision, { choice: 'opt-allow-always' })

      const final = await run.promise
      assert.equal(final.status, 'done')
      assert.equal(final.finalText, 'RESULT:opt-allow-always')
      const responses = readJsonLines(logFile).filter((entry) => entry.kind === 'response')
      assert.equal(responses.length, 1)
      assert.deepEqual(responses[0].message.result, { outcome: { outcome: 'selected', optionId: 'opt-allow-always' } })
    })
  } finally {
    await cleanupHost(host, temp, runs)
  }
})

test('stage2 e2e: readonly ACP permission auto-cancels in the real child and leaves no requests in /state', async () => {
  const temp = tempDir()
  const host = createHost(temp)
  const runs = []
  try {
    const configFile = path.join(temp, 'acp-ro-config.json')
    const logFile = path.join(temp, 'acp-ro-events.jsonl')
    fs.writeFileSync(configFile, JSON.stringify({
      mode: 'permission',
      requestId: 912,
      sessionId: 'sess-acp-ro',
      logFile,
      readyFile: path.join(temp, 'acp-ro-ready.json'),
      params: {
        sessionId: 'sess-acp-ro',
        toolCall: { toolCallId: 'tc-ro', title: 'Write file', kind: 'edit', status: 'pending' },
        options: [{ optionId: 'opt-allow-once', name: 'Allow once', kind: 'allow_once' }],
      },
    }), 'utf8')
    const stateRoute = host.routes.find((route) => route.path === STATE_PATH)

    await withEnv({ FAKE_ACP_CONFIG: configFile }, async () => {
      const run = host.launcher.startBackground({
        sessionId: 'sess-acp-ro',
        harness: 'antigravity',
        model: 'gemini-4-neon',
        effort: 'high',
        permission: 'readonly',
        prompt: 'stage2 readonly',
      })
      runs.push(run)
      const final = await run.promise
      assert.equal(final.status, 'done')
      assert.equal(final.finalText, 'CANCELLED')
      assert.deepEqual(host.launcher.listRequests(run.id, 'sess-acp-ro'), [])
      const responses = readJsonLines(logFile).filter((entry) => entry.kind === 'response')
      assert.equal(responses.length, 1)
      assert.deepEqual(responses[0].message.result, { outcome: { outcome: 'cancelled' } })

      const stateRes = await callRoute(stateRoute, { method: 'GET', url: STATE_PATH + '?sessionId=sess-acp-ro' })
      const stateRun = stateRes.body.runs.find((item) => item.key === run.key)
      assert.equal(stateRun.status, 'done')
      assert.equal('requests' in stateRun, false)
      assert.equal(host.delivered.some((entry) => entry.message.source?.kind === 'antigravity-monitor-interaction'), false)
    })
  } finally {
    await cleanupHost(host, temp, runs)
  }
})

test('stage2 e2e: readonly Codex modern approval auto-declines in the real child and leaves no pending state records', async () => {
  const temp = tempDir()
  const host = createHost(temp)
  const runs = []
  try {
    const specFile = path.join(temp, 'codex-ro-spec.json')
    const logFile = path.join(temp, 'codex-ro-log.json')
    const markerFile = path.join(temp, 'codex-ro-marker.txt')
    fs.writeFileSync(specFile, JSON.stringify({
      requests: [{
        id: 'ro-approval-stage2',
        method: 'item/commandExecution/requestApproval',
        params: { kind: 'command', threadId: 't', turnId: 'u', itemId: 'i', startedAtMs: 1, command: 'rm -rf tmp', cwd: temp },
      }],
      completeText: 'STAGE2 RO CODEX DONE',
    }), 'utf8')
    const stateRoute = host.routes.find((route) => route.path === STATE_PATH)

    await withEnv({
      FAKE_CODEX_PENDING_SPEC_FILE: specFile,
      FAKE_CODEX_PENDING_LOG_FILE: logFile,
      FAKE_CODEX_PENDING_MARKER_FILE: markerFile,
    }, async () => {
      const run = host.launcher.startBackground({
        sessionId: 'sess-codex-ro',
        harness: 'codex',
        model: 'gpt-5',
        effort: 'high',
        permission: 'readonly',
        prompt: 'stage2 codex readonly',
      })
      runs.push(run)
      const final = await run.promise
      assert.equal(final.status, 'done')
      assert.equal(final.finalText, 'STAGE2 RO CODEX DONE')
      assert.deepEqual(host.launcher.listRequests(run.id, 'sess-codex-ro'), [])
      assert.deepEqual(readJson(logFile).responses, [
        { id: 'ro-approval-stage2', result: { decision: 'decline' } },
      ])

      const stateRes = await callRoute(stateRoute, { method: 'GET', url: STATE_PATH + '?sessionId=sess-codex-ro' })
      const stateRun = stateRes.body.runs.find((item) => item.key === run.key)
      assert.equal(stateRun.status, 'done')
      assert.equal('requests' in stateRun, false)
    })
  } finally {
    await cleanupHost(host, temp, runs)
  }
})
