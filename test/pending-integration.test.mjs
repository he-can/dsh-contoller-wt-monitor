import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { Launcher, LaunchError } from '../lib/launcher.js'
import { InteractionError } from '../lib/interactions.js'

const fakeAcpPending = path.join(import.meta.dirname, '..', 'test-fixtures', 'fake-acp-pending.mjs')
const fakeCodexPending = path.join(import.meta.dirname, '..', 'test-fixtures', 'fake-codex-pending.mjs')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const tempDir = () => fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-pending-int-'))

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

async function waitFor(predicate, timeoutMs = 8000, intervalMs = 30) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await predicate()
    if (value) return value
    await sleep(intervalMs)
  }
  throw new Error(`timed out after ${timeoutMs}ms waiting for condition`)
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

function createRealLauncher(cwd, config = {}) {
  return new Launcher({
    monitor: { sessionCwd: () => cwd },
    config: {
      agyCommand: fakeAcpPending,
      codexCommand: fakeCodexPending,
      launchTimeoutMs: 20000,
      defaultPermission: 'readonly',
      ...config,
    },
  })
}

async function settleChildren(runs) {
  await Promise.allSettled(runs.flatMap((run) => [run?.promise, run?.inFlightRound].filter(Boolean)))
}

const isInteractionError = (code) => (error) => (
  error instanceof InteractionError && error.code === code
)

const isLaunchError = (status, code) => (error) => (
  error instanceof LaunchError && error.status === status && error.code === code
)

const ACP_OPTIONS = [
  { optionId: 'opt-allow-once', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'opt-allow-always', name: 'Allow always', kind: 'allow_always' },
  { optionId: 'opt-reject-once', name: 'Reject once', kind: 'reject_once' },
  { optionId: 'opt-reject-always', name: 'Reject always', kind: 'reject_always' },
]

function writeAcpConfig(dir, config) {
  const configFile = path.join(dir, 'acp-config.json')
  const logFile = path.join(dir, 'acp-events.jsonl')
  const readyFile = path.join(dir, 'acp-ready.json')
  fs.writeFileSync(configFile, JSON.stringify({ ...config, logFile, readyFile }), 'utf8')
  return { configFile, logFile, readyFile }
}

function writeCodexSpec(dir, spec, prefix = 'codex') {
  const specFile = path.join(dir, `${prefix}-spec.json`)
  const logFile = path.join(dir, `${prefix}-log.json`)
  const markerFile = path.join(dir, `${prefix}-marker.txt`)
  fs.writeFileSync(specFile, JSON.stringify(spec), 'utf8')
  return { specFile, logFile, markerFile }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

test('a) ACP allow full flow: pending inspection, invalidDecision guard, non-first option, alreadyAnswered, and cross-session isolation', async () => {
  const dir = tempDir()
  const launcher = createRealLauncher(dir)
  const trackedRuns = []
  try {
    const { configFile, logFile } = writeAcpConfig(dir, {
      mode: 'permission',
      requestId: 901,
      sessionId: 'acp-sess-a',
      params: {
        sessionId: 'acp-sess-a',
        toolCall: {
          toolCallId: 'tc-acp-1',
          title: 'Run test suite',
          kind: 'execute',
          status: 'pending',
          locations: [{ path: 'src/index.js', line: 10 }],
          rawInput: { command: 'node --test' },
        },
        options: ACP_OPTIONS,
      },
    })

    await withEnv({ FAKE_ACP_CONFIG: configFile }, async () => {
      const run = launcher.startBackground({
        sessionId: 'sess-a',
        harness: 'antigravity',
        model: 'gemini-4-neon',
        effort: 'high',
        permission: 'allow',
        prompt: 'execute tests',
      }, { cwd: dir })
      trackedRuns.push(run)

      assert.deepEqual(launcher.listRequests(run.id, 'sess-a'), [])

      const pending = await waitFor(() => {
        const list = launcher.listRequests(run.id, 'sess-a')
        return list.find((item) => item.status === 'pending')
      })

      assert.equal(run.status, 'running')
      assert.equal(run.settled, false)
      assert.equal(pending.harness, 'antigravity')
      assert.equal(pending.kind, 'permission')
      assert.equal(pending.type, 'approval')
      assert.match(pending.summary, /Run test suite/)
      assert.match(pending.summary, /node --test/)
      assert.equal(pending.options.length, 5)
      assert.equal(pending.options[4].kind, 'cancel')
      assert.ok(pending.options[4].id.startsWith('__cancel__'))

      const logsBefore = readJsonLines(logFile)
      assert.equal(logsBefore.some((e) => e.kind === 'sent-permission'), true)
      assert.equal(logsBefore.some((e) => e.kind === 'response'), false)

      for (const bad of [
        { choice: 'unknown-option' },
        { choice: 'opt-allow-always', permission: 'allow' },
        { choice: '' },
        {},
      ]) {
        assert.throws(
          () => launcher.answerRequest(run.id, 'sess-a', pending.requestId, bad),
          isInteractionError('invalidDecision'),
        )
      }
      assert.equal(launcher.getRequest(run.id, 'sess-a', pending.requestId).status, 'pending')
      assert.equal(run.status, 'running')
      assert.equal(readJsonLines(logFile).some((e) => e.kind === 'response'), false)

      // Cross-session isolation before and after answering
      assert.throws(() => launcher.listRequests(run.id, 'sess-other'), isLaunchError(404, 'notFound'))
      assert.throws(() => launcher.getRequest(run.id, 'sess-other', pending.requestId), isLaunchError(404, 'notFound'))
      assert.throws(
        () => launcher.answerRequest(run.id, 'sess-other', pending.requestId, { choice: 'opt-allow-always' }),
        isLaunchError(404, 'notFound'),
      )

      const answered = launcher.answerRequest(run.id, 'sess-a', pending.requestId, { choice: 'opt-allow-always' })
      assert.equal(answered.status, 'answered')
      assert.deepEqual(answered.decision, { choice: 'opt-allow-always' })

      const waited = await launcher.waitRuns([run.id], 'sess-a', { timeoutMs: 10000 })
      assert.equal(waited.allDone, true)
      assert.equal(waited.runs[0].status, 'done')
      assert.equal(waited.runs[0].finalText, 'RESULT:opt-allow-always')

      const history = launcher.listRequests(run.id, 'sess-a')
      assert.equal(history.length, 1)
      assert.equal(history[0].status, 'answered')
      assert.deepEqual(history[0].decision, { choice: 'opt-allow-always' })

      const responseLog = readJsonLines(logFile).find((e) => e.kind === 'response')
      assert.deepEqual(responseLog.message.result, {
        outcome: { outcome: 'selected', optionId: 'opt-allow-always' },
      })

      assert.throws(
        () => launcher.answerRequest(run.id, 'sess-a', pending.requestId, { choice: 'opt-allow-once' }),
        isInteractionError('alreadyAnswered'),
      )
      assert.throws(() => launcher.listRequests(run.id, 'sess-other'), isLaunchError(404, 'notFound'))
    })
  } finally {
    launcher.stop()
    await settleChildren(trackedRuns)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('b) ACP allow synthetic cancel returns cancelled outcome and raw reject_once selects exact optionId', async () => {
  const dir = tempDir()
  const launcher = createRealLauncher(dir)
  const trackedRuns = []
  try {
    // 1. Synthetic cancel
    const sub1 = path.join(dir, 'sub-cancel')
    fs.mkdirSync(sub1)
    const cfg1 = writeAcpConfig(sub1, {
      mode: 'permission',
      requestId: 902,
      sessionId: 'acp-sess-cancel',
      params: {
        sessionId: 'acp-sess-cancel',
        toolCall: { title: 'Write file', kind: 'edit' },
        options: ACP_OPTIONS,
      },
    })
    await withEnv({ FAKE_ACP_CONFIG: cfg1.configFile }, async () => {
      const run = launcher.startBackground({
        sessionId: 'sess-b',
        harness: 'antigravity',
        model: 'gemini-4-neon',
        effort: 'low',
        permission: 'allow',
        prompt: 'edit file',
      }, { cwd: sub1 })
      trackedRuns.push(run)

      const pending = await waitFor(() => launcher.listRequests(run.id, 'sess-b')[0])
      const cancelOpt = pending.options.find((opt) => opt.kind === 'cancel')
      assert.ok(cancelOpt && cancelOpt.id.startsWith('__cancel__'))

      const ans = launcher.answerRequest(run.id, 'sess-b', pending.requestId, { choice: cancelOpt.id })
      assert.equal(ans.status, 'answered')
      assert.deepEqual(ans.decision, { choice: cancelOpt.id })

      const settled = await run.promise
      assert.equal(settled.status, 'done')
      assert.equal(settled.finalText, 'CANCELLED')
      const resp = readJsonLines(cfg1.logFile).find((e) => e.kind === 'response')
      assert.deepEqual(resp.message.result, { outcome: { outcome: 'cancelled' } })
    })

    // 2. Raw reject_once
    const sub2 = path.join(dir, 'sub-reject')
    fs.mkdirSync(sub2)
    const cfg2 = writeAcpConfig(sub2, {
      mode: 'permission',
      requestId: 903,
      sessionId: 'acp-sess-reject',
      params: {
        sessionId: 'acp-sess-reject',
        toolCall: { title: 'Delete temp', kind: 'delete' },
        options: ACP_OPTIONS,
      },
    })
    await withEnv({ FAKE_ACP_CONFIG: cfg2.configFile }, async () => {
      const run = launcher.startBackground({
        sessionId: 'sess-b',
        harness: 'antigravity',
        model: 'gemini-4-neon',
        effort: 'high',
        permission: 'allow',
        prompt: 'delete temp',
      }, { cwd: sub2 })
      trackedRuns.push(run)

      const pending = await waitFor(() => launcher.listRequests(run.id, 'sess-b')[0])
      launcher.answerRequest(run.id, 'sess-b', pending.requestId, { choice: 'opt-reject-once' })

      const settled = await run.promise
      assert.equal(settled.status, 'done')
      assert.equal(settled.finalText, 'RESULT:opt-reject-once')
      const resp = readJsonLines(cfg2.logFile).find((e) => e.kind === 'response')
      assert.deepEqual(resp.message.result, {
        outcome: { outcome: 'selected', optionId: 'opt-reject-once' },
      })
    })
  } finally {
    launcher.stop()
    await settleChildren(trackedRuns)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('c) ACP readonly auto-cancels permission request without creating pending records', async () => {
  const dir = tempDir()
  const launcher = createRealLauncher(dir)
  const trackedRuns = []
  try {
    const { configFile, logFile } = writeAcpConfig(dir, {
      mode: 'permission',
      requestId: 904,
      sessionId: 'acp-sess-ro',
      params: {
        sessionId: 'acp-sess-ro',
        toolCall: { title: 'Run rm', kind: 'execute' },
        options: ACP_OPTIONS,
      },
    })
    await withEnv({ FAKE_ACP_CONFIG: configFile }, async () => {
      const run = launcher.startBackground({
        sessionId: 'sess-ro',
        harness: 'antigravity',
        model: 'gemini-4-neon',
        effort: 'high',
        permission: 'readonly',
        prompt: 'check readonly',
      }, { cwd: dir })
      trackedRuns.push(run)

      const settled = await run.promise
      assert.equal(settled.status, 'done')
      assert.equal(settled.finalText, 'CANCELLED')
      assert.deepEqual(launcher.listRequests(run.id, 'sess-ro'), [])
      const resp = readJsonLines(logFile).find((e) => e.kind === 'response')
      assert.deepEqual(resp.message.result, { outcome: { outcome: 'cancelled' } })
    })
  } finally {
    launcher.stop()
    await settleChildren(trackedRuns)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('d) Codex allow commandApproval & fileChangeApproval: summary/options, invalidDecision guard, and exact delivery', async () => {
  const dir = tempDir()
  const launcher = createRealLauncher(dir)
  const trackedRuns = []
  try {
    const { specFile, logFile, markerFile } = writeCodexSpec(dir, {
      requests: [
        {
          id: 'cmd-1',
          method: 'item/commandExecution/requestApproval',
          params: {
            kind: 'command',
            command: 'npm run build -- --prod',
            cwd: 'C:\\repo\\app',
            reason: 'Build production bundle',
          },
        },
        {
          id: 'fc-1',
          method: 'item/fileChange/requestApproval',
          params: {
            reason: 'Update deployment config',
            grantRoot: 'C:\\repo\\app\\config',
          },
        },
      ],
      completeText: 'CODEX APPROVALS OK',
    })

    await withEnv({
      FAKE_CODEX_PENDING_SPEC_FILE: specFile,
      FAKE_CODEX_PENDING_LOG_FILE: logFile,
      FAKE_CODEX_PENDING_MARKER_FILE: markerFile,
    }, async () => {
      const run = launcher.startBackground({
        sessionId: 'sess-d',
        harness: 'codex',
        model: 'deepseek-v4.1-flash',
        effort: 'high',
        permission: 'allow',
        prompt: 'build app',
      }, { cwd: dir })
      trackedRuns.push(run)

      const cmdReq = await waitFor(() => launcher.listRequests(run.id, 'sess-d').find((r) => r.status === 'pending'))
      assert.equal(cmdReq.harness, 'codex')
      assert.equal(cmdReq.kind, 'commandApproval')
      assert.equal(cmdReq.type, 'approval')
      assert.match(cmdReq.summary, /npm run build -- --prod/)
      assert.match(cmdReq.summary, /Build production bundle/)
      assert.match(cmdReq.summary, /C:\\repo\\app/)
      assert.equal(cmdReq.details.command, 'npm run build -- --prod')
      assert.equal(cmdReq.details.reason, 'Build production bundle')
      assert.equal(cmdReq.details.cwd, 'C:\\repo\\app')
      assert.deepEqual(
        cmdReq.options.map((o) => o.id),
        ['accept', 'acceptForSession', 'decline', 'cancel'],
      )

      for (const bad of [{ choice: 'approved' }, { choice: 'bogus' }, { choice: 'accept', extra: true }]) {
        assert.throws(
          () => launcher.answerRequest(run.id, 'sess-d', cmdReq.requestId, bad),
          isInteractionError('invalidDecision'),
        )
      }
      assert.equal(launcher.getRequest(run.id, 'sess-d', cmdReq.requestId).status, 'pending')
      assert.deepEqual(readJson(logFile).responses, [])

      launcher.answerRequest(run.id, 'sess-d', cmdReq.requestId, { choice: 'acceptForSession' })

      const fcReq = await waitFor(() => launcher.listRequests(run.id, 'sess-d').find((r) => r.status === 'pending'))
      assert.equal(fcReq.kind, 'fileChangeApproval')
      assert.match(fcReq.summary, /Update deployment config/)
      launcher.answerRequest(run.id, 'sess-d', fcReq.requestId, { choice: 'decline' })

      const waited = await launcher.waitRuns([run.id], 'sess-d', { timeoutMs: 10000 })
      assert.equal(waited.allDone, true)
      assert.equal(waited.runs[0].status, 'done')
      assert.equal(waited.runs[0].finalText, 'CODEX APPROVALS OK')

      const log = readJson(logFile)
      assert.deepEqual(log.responses, [
        { id: 'cmd-1', result: { decision: 'acceptForSession' } },
        { id: 'fc-1', result: { decision: 'decline' } },
      ])
      const list = launcher.listRequests(run.id, 'sess-d')
      assert.equal(list.length, 2)
      assert.deepEqual(list.map((r) => [r.kind, r.status, r.decision.choice]), [
        ['commandApproval', 'answered', 'acceptForSession'],
        ['fileChangeApproval', 'answered', 'decline'],
      ])
    })
  } finally {
    launcher.stop()
    await settleChildren(trackedRuns)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('e) Codex legacy allow (approved/abort) and readonly modern auto-decline + auto-handled permissions/elicitation', async () => {
  const dir = tempDir()
  const launcher = createRealLauncher(dir)
  const trackedRuns = []
  try {
    // 1. Legacy allow
    const leg = writeCodexSpec(dir, {
      requests: [
        {
          id: 'leg-exec',
          method: 'execCommandApproval',
          params: { command: ['git', 'status'], cwd: dir, reason: 'Inspect repo' },
        },
        {
          id: 'leg-patch',
          method: 'applyPatchApproval',
          params: { fileChanges: { 'a.js': { type: 'update', unified_diff: '+x\n' } }, reason: 'Patch a.js' },
        },
      ],
      completeText: 'LEGACY OK',
    }, 'legacy')

    await withEnv({
      FAKE_CODEX_PENDING_SPEC_FILE: leg.specFile,
      FAKE_CODEX_PENDING_LOG_FILE: leg.logFile,
      FAKE_CODEX_PENDING_MARKER_FILE: leg.markerFile,
    }, async () => {
      const run = launcher.startBackground({
        sessionId: 'sess-e',
        harness: 'codex',
        model: 'deepseek-v4.1-flash',
        effort: 'high',
        permission: 'allow',
        prompt: 'legacy approvals',
      }, { cwd: dir })
      trackedRuns.push(run)

      const r1 = await waitFor(() => launcher.listRequests(run.id, 'sess-e').find((r) => r.status === 'pending'))
      assert.equal(r1.kind, 'legacyCommandApproval')
      assert.deepEqual(r1.options.map((o) => o.id), ['approved', 'approved_for_session', 'abort'])
      launcher.answerRequest(run.id, 'sess-e', r1.requestId, { choice: 'approved' })

      const r2 = await waitFor(() => launcher.listRequests(run.id, 'sess-e').find((r) => r.status === 'pending'))
      assert.equal(r2.kind, 'legacyPatchApproval')
      launcher.answerRequest(run.id, 'sess-e', r2.requestId, { choice: 'abort' })

      const settled = await run.promise
      assert.equal(settled.status, 'done')
      assert.equal(settled.finalText, 'LEGACY OK')
      assert.deepEqual(readJson(leg.logFile).responses, [
        { id: 'leg-exec', result: { decision: 'approved' } },
        { id: 'leg-patch', result: { decision: 'abort' } },
      ])
    })

    // 2. Readonly modern + permissions + elicitation (never pending)
    const ro = writeCodexSpec(dir, {
      requests: [
        { id: 'ro-cmd', method: 'item/commandExecution/requestApproval', params: { command: 'rm -rf tmp' } },
        { id: 'ro-fc', method: 'item/fileChange/requestApproval', params: { reason: 'write file' } },
        { id: 'ro-perm', method: 'item/permissions/requestApproval', params: { permissions: { network: { enabled: true } }, scope: 'session' } },
        { id: 'ro-elicit', method: 'mcpServer/elicitation/request', params: { serverName: 'srv', message: 'token?' } },
      ],
      completeText: 'READONLY OK',
    }, 'ro')

    await withEnv({
      FAKE_CODEX_PENDING_SPEC_FILE: ro.specFile,
      FAKE_CODEX_PENDING_LOG_FILE: ro.logFile,
      FAKE_CODEX_PENDING_MARKER_FILE: ro.markerFile,
    }, async () => {
      const run = launcher.startBackground({
        sessionId: 'sess-e',
        harness: 'codex',
        model: 'deepseek-v4.1-flash',
        effort: 'high',
        permission: 'readonly',
        prompt: 'readonly auto decisions',
      }, { cwd: dir })
      trackedRuns.push(run)

      const settled = await run.promise
      assert.equal(settled.status, 'done')
      assert.equal(settled.finalText, 'READONLY OK')
      assert.deepEqual(launcher.listRequests(run.id, 'sess-e'), [])
      assert.deepEqual(readJson(ro.logFile).responses, [
        { id: 'ro-cmd', result: { decision: 'decline' } },
        { id: 'ro-fc', result: { decision: 'decline' } },
        { id: 'ro-perm', result: { permissions: {}, scope: 'turn' } },
        { id: 'ro-elicit', result: { action: 'decline', content: null, _meta: null } },
      ])
    })
  } finally {
    launcher.stop()
    await settleChildren(trackedRuns)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('f) Codex requestUserInput in readonly mode: multi-question validation, secret redaction in views, real secret sent to native child', async () => {
  const dir = tempDir()
  const launcher = createRealLauncher(dir)
  const trackedRuns = []
  const secretValue = 'sk-real-secret-value-789'
  try {
    const { specFile, logFile, markerFile } = writeCodexSpec(dir, {
      requests: [
        {
          id: 'ask-1',
          method: 'item/tool/requestUserInput',
          params: {
            isBlocking: true,
            questions: [
              {
                id: 'env',
                header: 'Environment',
                question: 'Select target environment',
                isOther: false,
                isSecret: false,
                options: [
                  { label: 'Staging', description: 'Staging cluster' },
                  { label: 'Production', description: 'Production cluster' },
                ],
              },
              {
                id: 'region',
                header: 'Region',
                question: 'Select or enter region',
                isOther: true,
                isSecret: false,
                options: [{ label: 'us-east', description: 'Virginia' }],
              },
              {
                id: 'apiKey',
                header: 'API Key',
                question: 'Enter temporary secret token',
                isOther: false,
                isSecret: true,
                options: [],
              },
              {
                id: 'headerOnly',
                header: 'Confirm scope',
                question: '',
                isOther: false,
                isSecret: false,
                options: [],
              },
            ],
          },
        },
      ],
      echoResponses: true,
      completeText: 'INPUT OK',
    })

    await withEnv({
      FAKE_CODEX_PENDING_SPEC_FILE: specFile,
      FAKE_CODEX_PENDING_LOG_FILE: logFile,
      FAKE_CODEX_PENDING_MARKER_FILE: markerFile,
    }, async () => {
      const run = launcher.startBackground({
        sessionId: 'sess-f',
        harness: 'codex',
        model: 'deepseek-v4.1-flash',
        effort: 'high',
        permission: 'readonly',
        prompt: 'ask user input',
      }, { cwd: dir })
      trackedRuns.push(run)

      const pending = await waitFor(() => launcher.listRequests(run.id, 'sess-f')[0])
      assert.equal(pending.status, 'pending')
      assert.equal(pending.harness, 'codex')
      assert.equal(pending.kind, 'userInput')
      assert.equal(pending.type, 'question')
      assert.equal(pending.questions.length, 4)

      const invalidDecisions = [
        // Missing question
        { answers: { env: ['Staging'], region: ['eu-west'], headerOnly: ['ok'] } },
        // Unknown question id
        { answers: { env: ['Staging'], region: ['eu-west'], apiKey: ['x'], headerOnly: ['ok'], bogus: ['y'] } },
        // Empty / whitespace string
        { answers: { env: ['Staging'], region: ['   '], apiKey: ['x'], headerOnly: ['ok'] } },
        { answers: { env: ['Staging'], region: ['eu-west'], apiKey: [''], headerOnly: ['ok'] } },
        // Bare string instead of array
        { answers: { env: 'Staging', region: ['eu-west'], apiKey: ['x'], headerOnly: ['ok'] } },
        // Unknown option when isOther=false
        { answers: { env: ['Dev'], region: ['eu-west'], apiKey: ['x'], headerOnly: ['ok'] } },
      ]
      for (const bad of invalidDecisions) {
        assert.throws(
          () => launcher.answerRequest(run.id, 'sess-f', pending.requestId, bad),
          isInteractionError('invalidDecision'),
        )
      }
      assert.equal(launcher.getRequest(run.id, 'sess-f', pending.requestId).status, 'pending')
      assert.deepEqual(readJson(logFile).responses, [])

      const view = launcher.answerRequest(run.id, 'sess-f', pending.requestId, {
        answers: {
          env: ['Production'],
          region: ['eu-central-1'],
          apiKey: [secretValue],
          headerOnly: ['workspace'],
        },
      })
      assert.equal(view.status, 'answered')
      assert.deepEqual(view.decision, {
        answers: {
          env: ['Production'],
          region: ['eu-central-1'],
          apiKey: ['[REDACTED]'],
          headerOnly: ['workspace'],
        },
      })
      assert.equal(JSON.stringify(view).includes(secretValue), false)
      assert.deepEqual(launcher.getRequest(run.id, 'sess-f', pending.requestId).decision, view.decision)
      assert.deepEqual(launcher.listRequests(run.id, 'sess-f')[0].decision, view.decision)

      const settled = await run.promise
      assert.equal(settled.status, 'done')
      const echoed = JSON.parse(settled.finalText)
      assert.equal(echoed.completeText, 'INPUT OK')
      assert.deepEqual(echoed.responses, [{
        id: 'ask-1',
        result: {
          answers: {
            env: { answers: ['Production'] },
            region: { answers: ['eu-central-1'] },
            apiKey: { answers: [secretValue] },
            headerOnly: { answers: ['workspace'] },
          },
        },
      }])
      assert.deepEqual(readJson(logFile).responses, echoed.responses)
    })
  } finally {
    launcher.stop()
    await settleChildren(trackedRuns)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('g1) stopRun while pending settles cancelled, rejects late answer, and exits child process', async () => {
  const dir = tempDir()
  const launcher = createRealLauncher(dir)
  const trackedRuns = []
  try {
    const { configFile, readyFile } = writeAcpConfig(dir, {
      mode: 'permission',
      requestId: 905,
      sessionId: 'acp-sess-stop',
      params: { sessionId: 'acp-sess-stop', options: ACP_OPTIONS },
    })

    await withEnv({ FAKE_ACP_CONFIG: configFile }, async () => {
      const run = launcher.startBackground({
        sessionId: 'sess-g1',
        harness: 'antigravity',
        model: 'gemini-4-neon',
        effort: 'high',
        permission: 'allow',
        prompt: 'stop while pending',
      }, { cwd: dir })
      trackedRuns.push(run)

      const pending = await waitFor(() => launcher.listRequests(run.id, 'sess-g1')[0])
      const ready = await waitFor(() => readJson(readyFile))

      const stopped = launcher.stopRun(run.id, 'sess-g1')
      assert.equal(stopped.status, 'failed')
      assert.equal(stopped.errorCode, 'cancelled')

      const reqView = launcher.getRequest(run.id, 'sess-g1', pending.requestId)
      assert.equal(reqView.status, 'cancelled')
      assert.equal(reqView.reason, 'cancelled')

      assert.throws(
        () => launcher.answerRequest(run.id, 'sess-g1', pending.requestId, { choice: 'opt-allow-once' }),
        isInteractionError('cancelled'),
      )

      await settleChildren([run])
      await waitFor(() => !isPidAlive(ready.pid))
    })
  } finally {
    launcher.stop()
    await settleChildren(trackedRuns)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('g2) child exit while pending expires request with protocol and rejects late answer without hanging', async () => {
  const dir = tempDir()
  const launcher = createRealLauncher(dir)
  const trackedRuns = []
  try {
    // 1. ACP child exits while pending
    const acpSub = path.join(dir, 'acp-exit')
    fs.mkdirSync(acpSub)
    const acpCfg = writeAcpConfig(acpSub, {
      mode: 'permission',
      requestId: 906,
      sessionId: 'acp-sess-exit',
      exitAfterReadyMs: 60,
      params: { sessionId: 'acp-sess-exit', options: ACP_OPTIONS },
    })
    await withEnv({ FAKE_ACP_CONFIG: acpCfg.configFile }, async () => {
      const run = launcher.startBackground({
        sessionId: 'sess-g2',
        harness: 'antigravity',
        model: 'gemini-4-neon',
        effort: 'high',
        permission: 'allow',
        prompt: 'acp abrupt exit',
      }, { cwd: acpSub })
      trackedRuns.push(run)

      const settled = await run.promise
      assert.equal(settled.status, 'failed')
      assert.equal(settled.errorCode, 'protocol')

      const [req] = launcher.listRequests(run.id, 'sess-g2')
      assert.ok(req)
      assert.equal(req.status, 'expired')
      assert.equal(req.reason, 'protocol')
      assert.throws(
        () => launcher.answerRequest(run.id, 'sess-g2', req.requestId, { choice: 'opt-allow-once' }),
        isInteractionError('expired'),
      )
    })

    // 2. Codex child exits while pending
    const codexSub = path.join(dir, 'codex-exit')
    fs.mkdirSync(codexSub)
    const codexSpec = writeCodexSpec(codexSub, {
      requests: [{
        id: 'exit-cmd',
        method: 'item/commandExecution/requestApproval',
        params: { command: 'sleep 10' },
      }],
      exitAfterSentMs: 60,
    })
    await withEnv({
      FAKE_CODEX_PENDING_SPEC_FILE: codexSpec.specFile,
      FAKE_CODEX_PENDING_LOG_FILE: codexSpec.logFile,
      FAKE_CODEX_PENDING_MARKER_FILE: codexSpec.markerFile,
    }, async () => {
      const run = launcher.startBackground({
        sessionId: 'sess-g2',
        harness: 'codex',
        model: 'deepseek-v4.1-flash',
        effort: 'high',
        permission: 'allow',
        prompt: 'codex abrupt exit',
      }, { cwd: codexSub })
      trackedRuns.push(run)

      const settled = await run.promise
      assert.equal(settled.status, 'failed')
      assert.equal(settled.errorCode, 'protocol')

      const [req] = launcher.listRequests(run.id, 'sess-g2')
      assert.ok(req)
      assert.equal(req.status, 'expired')
      assert.equal(req.reason, 'protocol')
      assert.throws(
        () => launcher.answerRequest(run.id, 'sess-g2', req.requestId, { choice: 'accept' }),
        isInteractionError('expired'),
      )
    })
  } finally {
    launcher.stop()
    await settleChildren(trackedRuns)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('g3) launcher.stop() while pending settles cancelled/shutdown and blocks answerRequest', async () => {
  const dir = tempDir()
  const launcher = createRealLauncher(dir)
  const trackedRuns = []
  try {
    const { configFile, readyFile } = writeAcpConfig(dir, {
      mode: 'permission',
      requestId: 907,
      sessionId: 'acp-sess-shutdown',
      params: { sessionId: 'acp-sess-shutdown', options: ACP_OPTIONS },
    })

    await withEnv({ FAKE_ACP_CONFIG: configFile }, async () => {
      const run = launcher.startBackground({
        sessionId: 'sess-g3',
        harness: 'antigravity',
        model: 'gemini-4-neon',
        effort: 'high',
        permission: 'allow',
        prompt: 'stop plugin while pending',
      }, { cwd: dir })
      trackedRuns.push(run)

      const pending = await waitFor(() => launcher.listRequests(run.id, 'sess-g3')[0])
      const ready = await waitFor(() => readJson(readyFile))

      launcher.stop()
      assert.equal(run.status, 'failed')
      assert.equal(run.errorCode, 'cancelled')

      const view = launcher.getRequest(run.id, 'sess-g3', pending.requestId)
      assert.equal(view.status, 'cancelled')
      assert.equal(view.reason, 'shutdown')

      assert.throws(
        () => launcher.answerRequest(run.id, 'sess-g3', pending.requestId, { choice: 'opt-allow-once' }),
        isLaunchError(503, 'unavailable'),
      )

      await settleChildren(trackedRuns)
      await waitFor(() => !isPidAlive(ready.pid))
    })
  } finally {
    launcher.stop()
    await settleChildren(trackedRuns)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('g4) real launchTimeoutMs expires pending interaction with expired/timeout', async () => {
  const dir = tempDir()
  const launcher = createRealLauncher(dir)
  launcher.config.launchTimeoutMs = 900
  const trackedRuns = []
  try {
    const { configFile } = writeAcpConfig(dir, {
      mode: 'permission',
      requestId: 908,
      sessionId: 'acp-sess-timeout',
      params: { sessionId: 'acp-sess-timeout', options: ACP_OPTIONS },
    })

    await withEnv({ FAKE_ACP_CONFIG: configFile }, async () => {
      const run = launcher.startBackground({
        sessionId: 'sess-g4',
        harness: 'antigravity',
        model: 'gemini-4-neon',
        effort: 'high',
        permission: 'allow',
        prompt: 'timeout while pending',
      }, { cwd: dir })
      trackedRuns.push(run)

      const pending = await waitFor(() => launcher.listRequests(run.id, 'sess-g4')[0], 850, 20)
      assert.equal(pending.status, 'pending')

      const settled = await run.promise
      assert.equal(settled.status, 'failed')
      assert.equal(settled.errorCode, 'timeout')

      const view = launcher.getRequest(run.id, 'sess-g4', pending.requestId)
      assert.equal(view.status, 'expired')
      assert.equal(view.reason, 'timeout')
      assert.throws(
        () => launcher.answerRequest(run.id, 'sess-g4', pending.requestId, { choice: 'opt-allow-once' }),
        isInteractionError('expired'),
      )
    })
  } finally {
    launcher.stop()
    await settleChildren(trackedRuns)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('h) concurrent ACP + Codex pending isolation and ACP continueRun second round with preserved history', async () => {
  const dir = tempDir()
  const launcher = createRealLauncher(dir)
  const trackedRuns = []
  const unhandled = []
  const onUnhandled = (reason) => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)
  try {
    const acpCfg = writeAcpConfig(dir, {
      mode: 'permission',
      requestId: 909,
      sessionId: 'acp-sess-conc',
      params: {
        sessionId: 'acp-sess-conc',
        toolCall: { title: 'Concurrent ACP', kind: 'execute' },
        options: ACP_OPTIONS,
      },
    })
    const codexSpec = writeCodexSpec(dir, {
      requests: [{
        id: 'conc-cmd',
        method: 'item/commandExecution/requestApproval',
        params: { command: 'echo concurrent' },
      }],
      completeText: 'CONC CODEX OK',
    })

    await withEnv({
      FAKE_ACP_CONFIG: acpCfg.configFile,
      FAKE_CODEX_PENDING_SPEC_FILE: codexSpec.specFile,
      FAKE_CODEX_PENDING_LOG_FILE: codexSpec.logFile,
      FAKE_CODEX_PENDING_MARKER_FILE: codexSpec.markerFile,
    }, async () => {
      const acpRun = launcher.startBackground({
        sessionId: 'sess-h1',
        harness: 'antigravity',
        model: 'gemini-4-neon',
        effort: 'high',
        permission: 'allow',
        prompt: 'concurrent acp',
      }, { cwd: dir })
      const codexRun = launcher.startBackground({
        sessionId: 'sess-h2',
        harness: 'codex',
        model: 'deepseek-v4.1-flash',
        effort: 'high',
        permission: 'allow',
        prompt: 'concurrent codex',
      }, { cwd: dir })
      trackedRuns.push(acpRun, codexRun)

      const [acpPending, codexPending] = await Promise.all([
        waitFor(() => launcher.listRequests(acpRun.id, 'sess-h1')[0]),
        waitFor(() => launcher.listRequests(codexRun.id, 'sess-h2')[0]),
      ])
      assert.notEqual(acpPending.requestId, codexPending.requestId)

      // Cross-session and cross-run isolation
      assert.throws(() => launcher.getRequest(acpRun.id, 'sess-h2', acpPending.requestId), isLaunchError(404, 'notFound'))
      assert.throws(() => launcher.answerRequest(codexRun.id, 'sess-h1', codexPending.requestId, { choice: 'accept' }), isLaunchError(404, 'notFound'))

      // Answer Codex first; ACP remains pending
      launcher.answerRequest(codexRun.id, 'sess-h2', codexPending.requestId, { choice: 'accept' })
      await codexRun.promise
      assert.equal(codexRun.status, 'done')
      assert.equal(launcher.getRequest(acpRun.id, 'sess-h1', acpPending.requestId).status, 'pending')

      // Answer ACP round 1
      launcher.answerRequest(acpRun.id, 'sess-h1', acpPending.requestId, { choice: 'opt-allow-once' })
      await acpRun.promise
      assert.equal(acpRun.status, 'done')
      assert.equal(acpRun.finalText, 'RESULT:opt-allow-once')
      assert.equal(acpRun.externalId, 'acp-sess-conc')

      // Continue ACP run into round 2 (new process via session/resume, second pending interaction)
      const continued = launcher.continueRun(acpRun.id, 'sess-h1', 'round 2 follow-up')
      assert.equal(continued.turnCount, 2)
      const secondPending = await waitFor(() => (
        launcher.listRequests(acpRun.id, 'sess-h1').find((item) => item.status === 'pending')
      ))
      assert.notEqual(secondPending.requestId, acpPending.requestId)
      launcher.answerRequest(acpRun.id, 'sess-h1', secondPending.requestId, { choice: 'opt-reject-once' })

      const waited = await launcher.waitRuns([acpRun.id], 'sess-h1', { timeoutMs: 10000 })
      assert.equal(waited.allDone, true)
      assert.equal(waited.runs[0].status, 'done')
      assert.equal(waited.runs[0].finalText, 'RESULT:opt-reject-once')
      assert.equal(waited.runs[0].turnCount, 2)

      const allHistory = launcher.listRequests(acpRun.id, 'sess-h1')
      assert.equal(allHistory.length, 2)
      assert.deepEqual(
        allHistory.map((item) => [item.status, item.decision.choice]),
        [['answered', 'opt-allow-once'], ['answered', 'opt-reject-once']],
      )
    })

    await sleep(30)
    assert.deepEqual(unhandled, [])
  } finally {
    process.off('unhandledRejection', onUnhandled)
    launcher.stop()
    await settleChildren(trackedRuns)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
