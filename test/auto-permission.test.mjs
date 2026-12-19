import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import vm from 'node:vm'

import { apply, DEFAULTS_PATH, OPTIONS_PATH } from '../index.js'
import {
  PERMISSIONS,
  DefaultsStore,
  isWritablePermission,
  mergeDefaults,
  normalizePermission,
  normalizeSavedDefaults,
  readDefaults,
  resolveDefaults,
  validateDefaultsInput,
  writeDefaults,
} from '../lib/defaults.js'
import { DEFAULT_CONFIG, normalizeConfig } from '../lib/monitor.js'
import { Launcher, validateLaunchInput } from '../lib/launcher.js'
import { LedgerStore, normalizeLedgerRun } from '../lib/ledger.js'
import { createExternalToolDefinitions, formatModelList } from '../lib/ai-tools.js'
import { ACP_ARGS, requestHandler as acpRequestHandler, runAntigravity } from '../lib/acp.js'
import { codexThreadPolicy, requestHandler as codexRequestHandler, runCodex } from '../lib/codex.js'
import {
  commitAll,
  createControlledRunner,
  createTempRoot,
  createWorkspaceTestHarness,
  initRepo,
  removeTree,
  writeRepoFile,
} from '../test-fixtures/workspace-test-helpers.mjs'

const rootDir = path.join(import.meta.dirname, '..')
const fakeAcpPending = path.join(rootDir, 'test-fixtures', 'fake-acp-pending.mjs')
const fakeCodexPending = path.join(rootDir, 'test-fixtures', 'fake-codex-pending.mjs')
const fakeCodexSession = path.join(rootDir, 'test-fixtures', 'fake-codex-session.mjs')
const clientSource = fs.readFileSync(path.join(rootDir, 'client.js'), 'utf8')
const flushAsync = () => new Promise((resolve) => setImmediate(resolve))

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

const LIVE_OPTIONS = {
  version: 1,
  defaultPermission: 'readonly',
  harnesses: {
    antigravity: {
      source: 'live',
      defaultModel: 'gemini-4-neon',
      defaultEffort: 'high',
      models: [{
        id: 'gemini-4-neon',
        name: 'Gemini 4 Neon',
        efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }],
        defaultEffort: 'high',
      }],
    },
    codex: {
      source: 'live',
      defaultModel: 'gpt-x',
      defaultEffort: 'high',
      models: [{
        id: 'gpt-x',
        name: 'gpt-x',
        efforts: [{ id: 'low', name: 'low' }, { id: 'high', name: 'high' }],
        defaultEffort: 'high',
      }],
    },
  },
}

test('defaults and config support auto permission while keeping readonly default and rejecting invalid values', (t) => {
  assert.deepEqual(PERMISSIONS, ['readonly', 'allow', 'auto'])
  assert.equal(normalizePermission('readonly'), 'readonly')
  assert.equal(normalizePermission('allow'), 'allow')
  assert.equal(normalizePermission('auto'), 'auto')
  assert.equal(normalizePermission('AUTO'), undefined)
  assert.equal(normalizePermission('danger-full-access'), undefined)

  assert.equal(isWritablePermission('readonly'), false)
  assert.equal(isWritablePermission('allow'), true)
  assert.equal(isWritablePermission('auto'), true)
  assert.equal(isWritablePermission('other'), false)

  assert.equal(DEFAULT_CONFIG.defaultPermission, 'readonly')
  assert.equal(normalizeConfig().defaultPermission, 'readonly')
  assert.equal(normalizeConfig({ defaultPermission: 'allow' }).defaultPermission, 'allow')
  assert.equal(normalizeConfig({ defaultPermission: 'auto' }).defaultPermission, 'auto')
  assert.equal(normalizeConfig({ defaultPermission: 'full' }).defaultPermission, 'readonly')

  const valid = validateDefaultsInput({
    harnesses: {
      antigravity: { model: 'gemini-4-neon', effort: 'high', permission: 'auto' },
      codex: { model: 'gpt-x', effort: 'high', permission: 'auto' },
    },
  })
  assert.equal(valid.error, undefined)
  assert.equal(valid.value.harnesses.antigravity.permission, 'auto')
  assert.equal(valid.value.harnesses.codex.permission, 'auto')

  const invalid = validateDefaultsInput({
    harnesses: { codex: { model: 'gpt-x', effort: 'high', permission: 'full-access' } },
  })
  assert.equal(invalid.error, 'invalidPermission')
  assert.equal(invalid.harness, 'codex')
  assert.match(invalid.message, /"readonly", "allow", or "auto"/)

  const temp = createTempRoot('agm-auto-defaults-')
  t.after(() => removeTree(temp))
  const file = path.join(temp, 'defaults.json')
  const saved = writeDefaults(file, {
    harnesses: {
      antigravity: { model: 'gemini-4-neon', effort: 'high', permission: 'auto' },
      codex: { model: 'gpt-x', effort: 'high', permission: 'invalid' },
    },
  })
  assert.equal(saved.harnesses.antigravity.permission, 'auto')
  assert.equal('permission' in saved.harnesses.codex, false)

  const read = readDefaults(file)
  assert.equal(read.harnesses.antigravity.permission, 'auto')
  const store = new DefaultsStore(file)
  assert.equal(store.read().harnesses.antigravity.permission, 'auto')

  const merged = mergeDefaults(read, {
    antigravity: { model: 'gemini-4-neon', effort: 'low' },
    codex: { model: 'gpt-x', effort: 'high', permission: 'auto' },
  })
  assert.equal(merged.harnesses.antigravity.permission, 'auto', 'model/effort-only merge keeps saved auto')
  assert.equal(merged.harnesses.codex.permission, 'auto')

  const resolvedFromSaved = resolveDefaults(LIVE_OPTIONS, merged)
  assert.equal(resolvedFromSaved.antigravity.permission, 'auto')
  assert.equal(resolvedFromSaved.codex.permission, 'auto')

  const resolvedFromConfig = resolveDefaults({ ...LIVE_OPTIONS, defaultPermission: 'auto' }, { version: 1, harnesses: {} })
  assert.equal(resolvedFromConfig.antigravity.permission, 'auto')
  assert.equal(resolvedFromConfig.codex.permission, 'auto')

  const normalized = normalizeSavedDefaults({
    harnesses: { codex: { model: 'gpt-x', effort: 'high', permission: 'auto' } },
  })
  assert.equal(normalized.harnesses.codex.permission, 'auto')
})

test('validateLaunchInput, ledger, and AI tools accept auto without exposing a model permission argument', async () => {
  const valid = validateLaunchInput({
    sessionId: 's1', harness: 'codex', model: 'gpt-x', effort: 'high', permission: 'auto', prompt: 'run',
  })
  assert.equal(valid.error, undefined)
  assert.equal(valid.value.permission, 'auto')

  const fromDefault = validateLaunchInput(
    { sessionId: 's1', harness: 'codex', model: 'gpt-x', effort: 'high', prompt: 'run' },
    { defaultPermission: 'auto' },
  )
  assert.equal(fromDefault.error, undefined)
  assert.equal(fromDefault.value.permission, 'auto')

  const bad = validateLaunchInput({
    sessionId: 's1', harness: 'codex', model: 'gpt-x', effort: 'high', permission: 'yolo', prompt: 'run',
  })
  assert.equal(bad.error, 'invalidPermission')

  const ledgerRecord = normalizeLedgerRun({
    id: 'run-auto-1',
    sessionId: 's1',
    harness: 'antigravity',
    model: 'gemini-4-neon',
    effort: 'high',
    permission: 'auto',
    cwd: '/repo',
    externalId: 'sess-1',
    status: 'done',
  })
  assert.equal(ledgerRecord.permission, 'auto')

  const listText = formatModelList({
    options: LIVE_OPTIONS,
    defaults: {
      antigravity: { model: 'gemini-4-neon', effort: 'high', permission: 'auto' },
      codex: { model: 'gpt-x', effort: 'high', permission: 'readonly' },
    },
    permission: 'readonly',
  })
  assert.match(listText, /antigravity — .* · fixed permission: auto/)
  assert.match(listText, /codex — .* · fixed permission: readonly/)
  assert.match(listText, /"auto"/)
  assert.match(listText, /sandbox/i)

  const seenCalls = []
  const launcher = {
    config: normalizeConfig({ defaultPermission: 'readonly' }),
    async getOptions() { return LIVE_OPTIONS },
    async runAndWait(input) {
      seenCalls.push(input)
      return { id: 'r1', status: 'done', finalText: 'done' }
    },
  }
  const readonlyStore = { read: () => ({ version: 1, harnesses: {} }) }
  const defs = createExternalToolDefinitions({
    launcher,
    defaultsStore: readonlyStore,
    config: normalizeConfig({ defaultPermission: 'readonly' }),
    getDirectory: () => process.cwd(),
  })
  assert.equal(defs.length, 9)
  for (const def of defs) {
    assert.equal('permission' in (def.parameters?.properties || {}), false, `${def.name} exposes no permission arg`)
  }
  const runTool = defs.find((d) => d.name === 'run_external_agent')
  await runTool.execute(
    { agent: 'codex', prompt: 'attempt elevate', permission: 'auto' },
    { agent: { session: { id: 's1' } }, signal: new AbortController().signal },
  )
  assert.equal(seenCalls[0].permission, 'readonly', 'AI tool cannot elevate readonly to auto')
})

test('auto permission behaves as writable for M3 worktree creation, write lease, ledger reload, and continuation', async (t) => {
  const root = createTempRoot('agm-auto-ws-')
  const launchers = []
  t.after(() => {
    for (const launcher of launchers) launcher.stop()
    removeTree(root)
  })
  const repo = initRepo(path.join(root, 'source'))
  writeRepoFile(repo, 'src/a.txt', 'hello\n')
  commitAll(repo, 'init')

  const controlled = createControlledRunner()
  const h1 = createWorkspaceTestHarness({
    root,
    sourceCwd: repo,
    permission: 'auto',
    ledger: true,
    runners: { codex: controlled.runner },
  })
  launchers.push(h1.launcher)

  const startRes = JSON.parse(await h1.tools.start.execute({ agent: 'codex', prompt: 'edit files' }, h1.execFor('s1')))
  assert.equal(startRes.workspace.mode, 'worktree')
  assert.equal(startRes.workspace.owned, true)
  assert.equal(startRes.workspace.writable, true)
  assert.equal(startRes.workspace.leased, true)
  assert.notEqual(path.resolve(startRes.directory), path.resolve(repo))

  const call0 = await controlled.waitForCall(0)
  assert.equal(call0.permission, 'auto')
  assert.equal(call0.cwd, startRes.directory)
  call0.onStart('thread-auto-1')

  // Active write lease blocks a second writer and blocks cleanup removal.
  assert.throws(
    () => h1.workspaces.leases.acquire({ cwd: startRes.directory, runId: 'other', sessionId: 's1' }),
    { code: 'workspaceBusy' },
  )
  const previewActive = JSON.parse(await h1.tools.cleanup.execute({ runId: startRes.runId }, h1.execFor('s1')))
  assert.equal(previewActive.removable, false)
  assert.equal(previewActive.reason, 'active')
  await assert.rejects(
    h1.tools.cleanup.execute({ runId: startRes.runId, confirm: true }, h1.execFor('s1')),
    /active writable/,
  )

  controlled.settleCall(0, { finalText: 'first turn done' })
  await h1.launcher.runs.get(startRes.runId).promise
  assert.equal(h1.launcher.runs.get(startRes.runId).workspace.leased, false)

  // Verify ledger persisted permission: 'auto' and reload hydrates it even if defaults change to readonly.
  const ledgerFile = path.join(h1.dataRoot, 'ledger.json')
  const persisted = JSON.parse(fs.readFileSync(ledgerFile, 'utf8'))
  assert.equal(persisted.runs[0].permission, 'auto')
  h1.launcher.stop()

  const h2 = createWorkspaceTestHarness({
    root,
    sourceCwd: repo,
    permission: 'readonly',
    ledger: true,
    runners: { codex: controlled.runner },
  })
  launchers.push(h2.launcher)
  const hydrated = h2.launcher.runs.get(startRes.runId)
  assert.equal(hydrated.permission, 'auto')

  const contRes = JSON.parse(
    await h2.tools.continue.execute({ runId: startRes.runId, prompt: 'second turn' }, h2.execFor('s1')),
  )
  assert.equal(contRes.directory, startRes.directory)
  assert.equal(contRes.workspace.writable, true)
  assert.equal(contRes.workspace.leased, true)

  const call1 = await controlled.waitForCall(1)
  assert.equal(call1.permission, 'auto', 'continuation inherits persisted auto permission')
  assert.equal(call1.cwd, startRes.directory)
  assert.equal(call1.resumeThreadId, 'thread-auto-1')
  assert.throws(
    () => h2.workspaces.leases.acquire({ cwd: startRes.directory, runId: 'other2', sessionId: 's1' }),
    { code: 'workspaceBusy' },
  )
  controlled.settleCall(1, { finalText: 'second turn done' })
  await h2.launcher.runs.get(startRes.runId).promise
  assert.equal(h2.launcher.runs.get(startRes.runId).workspace.leased, false)

  // Non-Git directory under auto permission degrades explicitly to leased in-place writable run.
  const nonGit = path.join(root, 'plain-dir')
  fs.mkdirSync(nonGit, { recursive: true })
  const h3 = createWorkspaceTestHarness({
    root: path.join(root, 'nongit-host'),
    sourceCwd: nonGit,
    permission: 'auto',
    runners: { codex: async () => ({ finalText: 'ok' }) },
  })
  launchers.push(h3.launcher)
  const plainRes = JSON.parse(await h3.tools.start.execute({ agent: 'codex', prompt: 'work outside git' }, h3.execFor('s1')))
  assert.equal(plainRes.workspace.mode, 'in-place')
  assert.equal(plainRes.workspace.writable, true)
  assert.equal(plainRes.workspace.degraded, 'notGit')
  await h3.launcher.runs.get(plainRes.runId).promise
})

test('Antigravity ACP auto mode selects allow_once then allow_always without callback, fails closed otherwise, and keeps --sandbox', async (t) => {
  assert.deepEqual(ACP_ARGS, ['acp', '--process-per-session', '--sandbox'])

  let decisionCalls = 0
  const spyDecision = async () => {
    decisionCalls += 1
    return { status: 'answered', decision: { choice: 'should-not-run' } }
  }

  // Unit coverage of requestHandler('auto', ...):
  const autoHandler = acpRequestHandler('auto', spyDecision, { getSessionId: () => 'sess-1' })

  // Prefers exact allow_once even when allow_always appears first.
  assert.deepEqual(
    autoHandler('session/request_permission', {
      sessionId: 'sess-1',
      options: [
        { optionId: 'raw-always-id', name: 'Allow always', kind: 'allow_always' },
        { optionId: 'raw-once-id', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'raw-reject', name: 'Reject', kind: 'reject_once' },
      ],
    }),
    { outcome: { outcome: 'selected', optionId: 'raw-once-id' } },
  )

  // Falls back to exact allow_always when allow_once is absent.
  assert.deepEqual(
    autoHandler('session/request_permission', {
      sessionId: 'sess-1',
      options: [
        { optionId: 'raw-reject', name: 'Reject', kind: 'reject_once' },
        { optionId: 'raw-always-id', name: 'Approve forever', kind: 'allow_always' },
      ],
    }),
    { outcome: { outcome: 'selected', optionId: 'raw-always-id' } },
  )

  // Rejects/custom/unknown/label-only/synthetic cancel -> cancelled (never guesses from label or generic kind).
  for (const options of [
    [{ optionId: 'r1', name: 'Allow once', kind: 'reject_once' }],
    [{ optionId: 'r2', name: 'Allow once', kind: 'reject_always' }],
    [{ optionId: 'c1', name: 'Allow once', kind: 'allow' }],
    [{ optionId: 'c2', name: 'Allow always', kind: 'custom_allow' }],
    [{ optionId: 'c3', name: 'Allow once' }],
    [{ optionId: 'c4', name: 'Cancel', kind: 'cancel' }],
    [],
  ]) {
    assert.deepEqual(
      autoHandler('session/request_permission', { sessionId: 'sess-1', options }),
      { outcome: { outcome: 'cancelled' } },
    )
  }

  // Session scoping and malformed params -> cancelled.
  assert.deepEqual(
    autoHandler('session/request_permission', {
      sessionId: 'sess-other',
      options: [{ optionId: 'o1', kind: 'allow_once' }],
    }),
    { outcome: { outcome: 'cancelled' } },
  )
  assert.deepEqual(
    autoHandler('session/request_permission', {
      sessionId: 12345,
      options: [{ optionId: 'o1', kind: 'allow_once' }],
    }),
    { outcome: { outcome: 'cancelled' } },
  )
  const preSessionAuto = acpRequestHandler('auto', spyDecision, { getSessionId: () => '' })
  assert.deepEqual(
    preSessionAuto('session/request_permission', {
      sessionId: 'sess-1',
      options: [{ optionId: 'o1', kind: 'allow_once' }],
    }),
    { outcome: { outcome: 'cancelled' } },
  )
  assert.equal(decisionCalls, 0, 'requestDecision must never be called in auto mode')

  // Works even when requestDecision is omitted.
  const noCbAuto = acpRequestHandler('auto', undefined, { getSessionId: () => 'sess-1' })
  assert.deepEqual(
    noCbAuto('session/request_permission', {
      options: [{ optionId: 'raw-id-1', kind: 'allow_once' }],
    }),
    { outcome: { outcome: 'selected', optionId: 'raw-id-1' } },
  )

  // Real fake ACP child process tests: auto picks allow_once / allow_always / cancels without callback,
  // and passes exact ACP_ARGS including --sandbox.
  const temp = createTempRoot('agm-auto-acp-')
  t.after(() => removeTree(temp))

  const runFakeAcp = async (name, params, permission = 'auto') => {
    const dir = path.join(temp, name)
    fs.mkdirSync(dir, { recursive: true })
    const logFile = path.join(dir, 'events.jsonl')
    const configFile = path.join(dir, 'config.json')
    fs.writeFileSync(configFile, JSON.stringify({
      mode: 'permission',
      requestId: 601,
      sessionId: 'sess-auto-acp',
      logFile,
      params,
    }), 'utf8')
    let called = 0
    const result = await withEnv({ FAKE_ACP_CONFIG: configFile }, () => runAntigravity({
      command: fakeAcpPending,
      cwd: dir,
      model: 'gemini-4-neon',
      effort: 'high',
      prompt: 'test auto',
      permission,
      timeoutMs: 8000,
      requestDecision: async () => {
        called += 1
        return { status: 'answered', decision: { choice: 'opt-allow-once' } }
      },
    }))
    return { result, called }
  }

  const pickOnce = await runFakeAcp('once', {
    sessionId: 'sess-auto-acp',
    options: [
      { optionId: 'opt-always', name: 'Allow always', kind: 'allow_always' },
      { optionId: 'opt-once', name: 'Allow once', kind: 'allow_once' },
    ],
  })
  assert.equal(pickOnce.called, 0)
  assert.equal(pickOnce.result.finalText, 'RESULT:opt-once')

  const pickAlways = await runFakeAcp('always', {
    sessionId: 'sess-auto-acp',
    options: [
      { optionId: 'opt-reject', name: 'Reject', kind: 'reject_once' },
      { optionId: 'opt-always', name: 'Allow always', kind: 'allow_always' },
    ],
  })
  assert.equal(pickAlways.called, 0)
  assert.equal(pickAlways.result.finalText, 'RESULT:opt-always')

  const noAllow = await runFakeAcp('no-allow', {
    sessionId: 'sess-auto-acp',
    options: [{ optionId: 'opt-reject', name: 'Allow once', kind: 'reject_once' }],
  })
  assert.equal(noAllow.called, 0)
  assert.equal(noAllow.result.finalText, 'CANCELLED')

  // Verify spawned ACP process receives --sandbox under auto permission.
  const argvFile = path.join(temp, 'acp-argv.json')
  const argvSpyScript = path.join(temp, 'fake-acp-argv.mjs')
  fs.writeFileSync(argvSpyScript, `
import fs from 'node:fs'
import readline from 'node:readline'
fs.writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify(process.argv.slice(2)), 'utf8')
const send = (p) => process.stdout.write(JSON.stringify(p) + '\\n')
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', (line) => {
  const m = JSON.parse(line)
  if (m.method === 'initialize') return send({ jsonrpc: '2.0', id: m.id, result: {} })
  if (m.method === 'session/new') return send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 's-argv', configOptions: [] } })
  if (m.method === 'session/prompt') {
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's-argv', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'SANDBOX_OK' } } } })
    return send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } })
  }
  if (m.id !== undefined) send({ jsonrpc: '2.0', id: m.id, result: {} })
})
`, 'utf8')
  const sandboxRun = await runAntigravity({
    command: argvSpyScript,
    cwd: temp,
    model: 'gemini-4-neon',
    effort: 'high',
    prompt: 'check argv',
    permission: 'auto',
    timeoutMs: 8000,
  })
  assert.equal(sandboxRun.finalText, 'SANDBOX_OK')
  assert.deepEqual(JSON.parse(fs.readFileSync(argvFile, 'utf8')), ['acp', '--process-per-session', '--sandbox'])

  // Launcher integration: auto ACP approval creates zero pending interactions and zero interaction notices.
  const notices = []
  const launcher = new Launcher({
    monitor: { sessionCwd: () => temp },
    config: { agyCommand: fakeAcpPending, launchTimeoutMs: 8000 },
    notifyInteraction: (sessionId, text) => notices.push({ sessionId, text }),
  })
  t.after(() => launcher.stop())
  const launcherConfig = path.join(temp, 'launcher-acp.json')
  fs.writeFileSync(launcherConfig, JSON.stringify({
    mode: 'permission',
    requestId: 602,
    sessionId: 'sess-auto-launcher',
    params: {
      sessionId: 'sess-auto-launcher',
      options: [{ optionId: 'opt-auto-ok', name: 'Allow once', kind: 'allow_once' }],
    },
  }), 'utf8')
  const run = await withEnv({ FAKE_ACP_CONFIG: launcherConfig }, () => launcher.runAndWait({
    sessionId: 's1',
    harness: 'antigravity',
    model: 'gemini-4-neon',
    effort: 'high',
    permission: 'auto',
    prompt: 'run with auto',
  }, { cwd: temp }))
  assert.equal(run.status, 'done')
  assert.equal(run.finalText, 'RESULT:opt-auto-ok')
  assert.equal(launcher.listRequests(run.id, 's1').length, 0)
  assert.equal(notices.length, 0)
})

test('Codex auto mode uses never + workspace-write on start and resume, fails closed on unexpected approvals, and keeps userInput user-only', async (t) => {
  assert.deepEqual(codexThreadPolicy('readonly'), { approvalPolicy: 'never', sandbox: 'read-only' })
  assert.deepEqual(codexThreadPolicy('allow'), { approvalPolicy: 'on-request', sandbox: 'workspace-write' })
  assert.deepEqual(codexThreadPolicy('auto'), { approvalPolicy: 'never', sandbox: 'workspace-write' })
  assert.deepEqual(codexThreadPolicy('unknown'), { approvalPolicy: 'never', sandbox: 'read-only' })

  // Unit checks on codexRequestHandler('auto', ...):
  let approvalCbCalls = 0
  const autoCodexHandler = codexRequestHandler('auto', async (descriptor) => {
    approvalCbCalls += 1
    assert.equal(descriptor.type, 'question')
    return { status: 'answered', decision: { answers: { q1: ['Yes'] } } }
  })
  assert.deepEqual(autoCodexHandler('item/commandExecution/requestApproval', { command: 'rm -rf /' }), { decision: 'decline' })
  assert.deepEqual(autoCodexHandler('item/commandExecution/requestApproval', { command: 'ls', availableDecisions: ['cancel'] }), { decision: 'cancel' })
  assert.deepEqual(autoCodexHandler('item/fileChange/requestApproval', { reason: 'outside' }), { decision: 'decline' })
  assert.deepEqual(autoCodexHandler('execCommandApproval', { command: ['ls'] }), { decision: 'abort' })
  assert.deepEqual(autoCodexHandler('applyPatchApproval', { fileChanges: {} }), { decision: 'abort' })
  assert.deepEqual(autoCodexHandler('item/permissions/requestApproval', { permissions: { network: true } }), { permissions: {}, scope: 'turn' })
  assert.deepEqual(autoCodexHandler('mcpServer/elicitation/request', {}), { action: 'decline', content: null, _meta: null })
  assert.equal(approvalCbCalls, 0, 'unexpected approvals/permissions/elicitation must not call requestDecision under auto')

  const qAnswer = await autoCodexHandler('item/tool/requestUserInput', {
    questions: [{ id: 'q1', header: 'Confirm', question: 'Proceed?', options: [{ label: 'Yes', description: 'go' }] }],
  })
  assert.equal(approvalCbCalls, 1, 'requestUserInput still requires user callback under auto')
  assert.deepEqual(qAnswer, { answers: { q1: { answers: ['Yes'] } } })

  // Real fake app-server subprocess: verify thread/start AND thread/resume params for auto, allow, readonly.
  const temp = createTempRoot('agm-auto-codex-')
  t.after(() => removeTree(temp))

  const checkThreadParams = async (label, permission, resumeThreadId) => {
    const logFile = path.join(temp, `${label}.json`)
    const result = await withEnv({ FAKE_CODEX_MODE: 'normal', FAKE_CODEX_LOG_FILE: logFile }, () => runCodex({
      command: fakeCodexSession,
      cwd: temp,
      model: 'gpt-5',
      effort: 'high',
      prompt: 'hi',
      permission,
      ...(resumeThreadId ? { resumeThreadId } : {}),
      timeoutMs: 8000,
    }))
    assert.equal(result.status, 'completed')
    const logged = JSON.parse(fs.readFileSync(logFile, 'utf8'))
    const method = resumeThreadId ? 'thread/resume' : 'thread/start'
    const entry = logged.events.find((event) => event.method === method)
    assert.ok(entry, `${method} recorded for ${label}`)
    return entry.params
  }

  const autoStart = await checkThreadParams('auto-start', 'auto')
  assert.equal(autoStart.approvalPolicy, 'never')
  assert.equal(autoStart.sandbox, 'workspace-write')
  assert.notEqual(autoStart.sandbox, 'danger-full-access')

  const autoResume = await checkThreadParams('auto-resume', 'auto', 'thread-1')
  assert.equal(autoResume.approvalPolicy, 'never')
  assert.equal(autoResume.sandbox, 'workspace-write')
  assert.notEqual(autoResume.sandbox, 'danger-full-access')

  const allowStart = await checkThreadParams('allow-start', 'allow')
  assert.equal(allowStart.approvalPolicy, 'on-request')
  assert.equal(allowStart.sandbox, 'workspace-write')

  const roStart = await checkThreadParams('ro-start', 'readonly')
  assert.equal(roStart.approvalPolicy, 'never')
  assert.equal(roStart.sandbox, 'read-only')

  // Real fake-codex-pending subprocess under auto: unexpected approvals fail closed without callback,
  // while item/tool/requestUserInput pauses and waits for user answer.
  const specFile = path.join(temp, 'codex-pending-spec.json')
  const logFile = path.join(temp, 'codex-pending-log.json')
  fs.writeFileSync(specFile, JSON.stringify({
    requests: [
      { id: 'u1', method: 'item/commandExecution/requestApproval', params: { command: 'curl example.com' } },
      { id: 'u2', method: 'item/fileChange/requestApproval', params: { reason: 'write outside' } },
      { id: 'u3', method: 'execCommandApproval', params: { command: ['id'] } },
      { id: 'u4', method: 'applyPatchApproval', params: { fileChanges: { 'a.txt': { type: 'delete' } } } },
      { id: 'u5', method: 'item/permissions/requestApproval', params: { permissions: { fs: 'all' } } },
      { id: 'u6', method: 'mcpServer/elicitation/request', params: { message: 'token?' } },
      {
        id: 'u7',
        method: 'item/tool/requestUserInput',
        params: {
          questions: [{
            id: 'env',
            header: 'Environment',
            question: 'Which target?',
            options: [{ label: 'staging', description: 'Staging env' }],
          }],
        },
      },
    ],
  }), 'utf8')

  const seenDescriptors = []
  const run = await withEnv({
    FAKE_CODEX_PENDING_SPEC_FILE: specFile,
    FAKE_CODEX_PENDING_LOG_FILE: logFile,
  }, () => runCodex({
    command: fakeCodexPending,
    cwd: temp,
    model: 'gpt-5',
    effort: 'high',
    prompt: 'mixed',
    permission: 'auto',
    timeoutMs: 8000,
    requestDecision: async (descriptor) => {
      seenDescriptors.push(descriptor)
      return { status: 'answered', decision: { answers: { env: ['staging'] } } }
    },
  }))
  assert.equal(run.status, 'completed')
  assert.equal(seenDescriptors.length, 1, 'only requestUserInput should invoke requestDecision')
  assert.equal(seenDescriptors[0].type, 'question')
  const pendingLog = JSON.parse(fs.readFileSync(logFile, 'utf8'))
  assert.deepEqual(pendingLog.responses, [
    { id: 'u1', result: { decision: 'decline' } },
    { id: 'u2', result: { decision: 'decline' } },
    { id: 'u3', result: { decision: 'abort' } },
    { id: 'u4', result: { decision: 'abort' } },
    { id: 'u5', result: { permissions: {}, scope: 'turn' } },
    { id: 'u6', result: { action: 'decline', content: null, _meta: null } },
    { id: 'u7', result: { answers: { env: { answers: ['staging'] } } } },
  ])
})

test('client DefaultsForm renders auto option in zh/en, preserves saved auto, saves auto, and locale JSON matches', async () => {
  const zhStart = clientSource.indexOf('const zh = {')
  const enStart = clientSource.indexOf('const en = {')
  const cssStart = clientSource.indexOf('const CSS = `')
  const dictCtx = vm.createContext({})
  const zh = vm.runInContext(clientSource.slice(zhStart, enStart) + '\n;zh', dictCtx)
  const en = vm.runInContext(clientSource.slice(enStart, cssStart) + '\n;en', dictCtx)

  assert.equal(zh['defaults.permission.auto'], '自动批准')
  assert.equal(en['defaults.permission.auto'], 'Auto-approve')
  assert.match(zh['defaults.permissionNote'], /自动批准/)
  assert.match(zh['defaults.permissionNote'], /沙箱/)
  assert.match(zh['defaults.permissionNote'], /提问/)
  assert.match(en['defaults.permissionNote'], /Auto-approve/)
  assert.match(en['defaults.permissionNote'], /sandbox/i)
  assert.match(en['defaults.permissionNote'], /questions/i)

  const localeZh = JSON.parse(fs.readFileSync(path.join(rootDir, 'locale', 'zh.json'), 'utf8'))
  const localeEn = JSON.parse(fs.readFileSync(path.join(rootDir, 'locale', 'en.json'), 'utf8'))
  assert.equal(localeZh['defaults.permission.auto'], zh['defaults.permission.auto'])
  assert.equal(localeEn['defaults.permission.auto'], en['defaults.permission.auto'])
  assert.equal(localeZh['defaults.permissionNote'], zh['defaults.permissionNote'])
  assert.equal(localeEn['defaults.permissionNote'], en['defaults.permissionNote'])
  assert.match(localeZh.meta.description, /自动批准/)
  assert.match(localeEn.meta.description, /auto-approve/i)

  // Mount DefaultsForm in VM harness (same pattern as defaults-background.test.mjs).
  const start = clientSource.indexOf('    const DEFAULTS_ERROR_CODES = [')
  const end = clientSource.indexOf('    function MonitorSection(', start)
  const h = (type, props, ...children) => ({ type, props: props || {}, children })
  const findAll = (node, pred, out = []) => {
    if (!node || typeof node !== 'object') return out
    if (Array.isArray(node)) { for (const item of node) findAll(item, pred, out); return out }
    if (pred(node)) out.push(node)
    findAll(node.children || [], pred, out)
    return out
  }
  const hasClass = (node, name) => typeof node?.props?.className === 'string' && node.props.className.split(/\s+/).includes(name)
  const textOf = (node) => {
    if (node == null || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(textOf).join('')
    return textOf(node.children || [])
  }

  for (const [lang, dict, expectedLabels] of [
    ['zh', zh, ['只读', '允许', '自动批准']],
    ['en', en, ['Read-only', 'Allow', 'Auto-approve']],
  ]) {
    const requests = []
    const fetchImpl = (url, init = {}) => new Promise((resolve) => {
      requests.push({
        url,
        method: (init.method || 'GET').toUpperCase(),
        body: init.body ? JSON.parse(init.body) : null,
        respond(data, status = 200) {
          resolve({ ok: status >= 200 && status < 300, status, json: async () => data })
          return flushAsync()
        },
      })
    })
    let hookIndex = 0
    let effectIndex = 0
    const stateValues = []
    const refs = []
    const effects = []
    const React = {
      createElement: h,
      useState(initial) {
        const i = hookIndex++
        if (!(i in stateValues)) stateValues[i] = initial
        return [stateValues[i], (v) => { stateValues[i] = typeof v === 'function' ? v(stateValues[i]) : v }]
      },
      useRef(initial) {
        const i = hookIndex++
        if (!(i in refs)) refs[i] = { current: initial }
        return refs[i]
      },
      useEffect(effect, deps) {
        const i = effectIndex++
        const prev = effects[i]
        const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length
          || deps.some((v, idx) => !Object.is(v, prev.deps[idx]))
        if (changed) effects[i] = { deps, pending: effect, cleanup: prev ? prev.cleanup : null }
      },
    }
    const ctx = vm.createContext({
      React, h, console, fetch: fetchImpl, setTimeout, clearTimeout,
      AbortController: class { constructor() { this.signal = { aborted: false, addEventListener() {} } } abort() { this.signal.aborted = true } },
    })
    vm.runInContext(clientSource.slice(start, end) + '\n;globalThis.__DefaultsForm = DefaultsForm', ctx)
    const t = (key) => (Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : key)
    const render = () => {
      let tree
      for (let pass = 0; pass < 6; pass += 1) {
        hookIndex = 0
        effectIndex = 0
        tree = ctx.__DefaultsForm({ monitorSessionId: 's1', t })
        let ran = false
        for (const entry of effects) {
          if (!entry || !entry.pending) continue
          ran = true
          const fn = entry.pending
          entry.pending = null
          const cleanup = fn()
          if (typeof cleanup === 'function') entry.cleanup = cleanup
        }
        if (!ran) break
      }
      return tree
    }

    let tree = render()
    const toggle = findAll(tree, (n) => hasClass(n, 'agm-defaults-toggle'))[0]
    toggle.props.onClick()
    tree = render()
    assert.equal(requests.length, 1)
    await requests[0].respond({
      version: 1,
      pending: false,
      defaultPermission: 'readonly',
      autoCompactThresholdTokens: 320000,
      harnesses: LIVE_OPTIONS.harnesses,
      defaults: {
        antigravity: { model: 'gemini-4-neon', effort: 'high', source: 'saved', permission: 'auto', allowSubagents: true, maxDepth: 1, maxConcurrent: 4 },
        codex: { model: 'gpt-x', effort: 'high', source: 'probe', permission: 'invalid-value', allowSubagents: true, maxDepth: 1, maxConcurrent: 4 },
      },
    })
    tree = render()

    const agyRow = findAll(tree, (n) => n.props?.['data-harness'] === 'antigravity' && hasClass(n, 'agm-defaults-row'))[0]
    const codexRow = findAll(tree, (n) => n.props?.['data-harness'] === 'codex' && hasClass(n, 'agm-defaults-row'))[0]
    const agyPermSelect = findAll(agyRow, (n) => n.type === 'select' && hasClass(n, 'agm-select'))[2]
    const codexPermSelect = findAll(codexRow, (n) => n.type === 'select' && hasClass(n, 'agm-select'))[2]

    assert.equal(agyPermSelect.props.value, 'auto', `${lang}: preserves saved auto`)
    assert.equal(codexPermSelect.props.value, 'readonly', `${lang}: unknown permission falls back to readonly`)

    const options = findAll(agyPermSelect, (n) => n.type === 'option')
    assert.deepEqual(options.map((o) => o.props.value), ['readonly', 'allow', 'auto'])
    assert.deepEqual(options.map((o) => textOf(o)), expectedLabels)

    // Switch codex permission to auto and submit.
    codexPermSelect.props.onChange({ target: { value: 'auto' } })
    tree = render()
    const form = findAll(tree, (n) => n.type === 'form' && hasClass(n, 'agm-defaults-form'))[0]
    const submitPromise = form.props.onSubmit({ preventDefault() {} })
    await flushAsync()
    assert.equal(requests.length, 2)
    assert.equal(requests[1].method, 'POST')
    assert.equal(requests[1].body.harnesses.antigravity.permission, 'auto')
    assert.equal(requests[1].body.harnesses.codex.permission, 'auto')
    await requests[1].respond({
      ok: true,
      pending: false,
      defaults: {
        antigravity: { model: 'gemini-4-neon', effort: 'high', source: 'saved', permission: 'auto', allowSubagents: true, maxDepth: 1, maxConcurrent: 4 },
        codex: { model: 'gpt-x', effort: 'high', source: 'saved', permission: 'auto', allowSubagents: true, maxDepth: 1, maxConcurrent: 4 },
      },
      autoCompactThresholdTokens: 320000,
    })
    await submitPromise
  }
})

test('Host options and defaults routes round-trip auto permission and honor defaultPermission: auto', async (t) => {
  const temp = createTempRoot('agm-auto-host-')
  const previousHome = process.env.DSH_HOME
  const disposers = []
  t.after(() => {
    for (const dispose of disposers.reverse()) {
      try { dispose() } catch { /* ignore */ }
    }
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    removeTree(temp)
  })

  const bootHost = (config = {}) => {
    const routes = []
    const ctx = {
      webServer: {
        register(route) {
          routes.push(route)
          return () => {}
        },
      },
      logger: { warn() {} },
      on() { return () => {} },
      get() { return undefined },
      effect(fn) {
        const cleanup = fn()
        if (typeof cleanup === 'function') disposers.push(cleanup)
      },
      inject() {},
    }
    process.env.DSH_HOME = temp
    try {
      apply(ctx, {
        agyCommand: '__missing_agy_for_test__',
        codexCommand: '__missing_codex_for_test__',
        ...config,
      })
    } finally {
      if (previousHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previousHome
    }
    return routes
  }

  const callRoute = (route, { method = 'GET', url = route.path, body } = {}) => new Promise((resolve) => {
    const req = new EventEmitter()
    req.method = method
    req.url = url
    req.headers = {}
    req.destroy = () => {}
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(name, value) { this.headers[name.toLowerCase()] = value },
      end(chunk = '') {
        let parsed = null
        try { parsed = chunk ? JSON.parse(chunk) : null } catch { parsed = chunk }
        resolve({ status: this.statusCode, body: parsed })
      },
    }
    route.handler(req, res, { principal: { kind: 'owner' } })
    if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body), 'utf8'))
    req.emit('end')
  })

  // Default config falls back to readonly, POST /defaults saves auto per harness.
  const routes1 = bootHost()
  const opts1 = await callRoute(routes1.find((r) => r.path === OPTIONS_PATH))
  assert.equal(opts1.status, 200)
  assert.equal(opts1.body.defaultPermission, 'readonly')
  assert.equal(opts1.body.defaults.antigravity.permission, 'readonly')

  const saveRes = await callRoute(routes1.find((r) => r.path === DEFAULTS_PATH), {
    method: 'POST',
    body: {
      harnesses: {
        antigravity: { model: 'gemini-4-neon', effort: 'high', permission: 'auto' },
      },
    },
  })
  assert.equal(saveRes.status, 200)
  assert.equal(saveRes.body.defaults.antigravity.permission, 'auto')
  assert.equal(saveRes.body.defaults.codex.permission, 'readonly')
  const stored = JSON.parse(fs.readFileSync(path.join(temp, 'subagent-monitor', 'defaults.json'), 'utf8'))
  assert.equal(stored.harnesses.antigravity.permission, 'auto')

  // Config defaultPermission: 'auto' applies to unsaved harnesses while keeping saved entries.
  const routes2 = bootHost({ defaultPermission: 'auto' })
  const opts2 = await callRoute(routes2.find((r) => r.path === OPTIONS_PATH))
  assert.equal(opts2.status, 200)
  assert.equal(opts2.body.defaultPermission, 'auto')
  assert.equal(opts2.body.defaults.antigravity.permission, 'auto')
  assert.equal(opts2.body.defaults.codex.permission, 'auto')
})

test('Launcher + Codex auto mode pauses and notifies for requestUserInput while failing closed on unexpected approvals', async (t) => {
  const temp = createTempRoot('agm-auto-launcher-codex-')
  t.after(() => removeTree(temp))
  const specFile = path.join(temp, 'spec.json')
  const logFile = path.join(temp, 'log.json')
  fs.writeFileSync(specFile, JSON.stringify({
    requests: [
      { id: 'unexpected-cmd', method: 'item/commandExecution/requestApproval', params: { command: 'whoami' } },
      {
        id: 'user-q',
        method: 'item/tool/requestUserInput',
        params: {
          questions: [{
            id: 'q-choice',
            header: 'Release channel',
            question: 'Which channel?',
            options: [{ label: 'canary', description: 'Canary build' }],
          }],
        },
      },
    ],
  }), 'utf8')

  const notices = []
  const launcher = new Launcher({
    monitor: { sessionCwd: () => temp },
    config: { codexCommand: fakeCodexPending, launchTimeoutMs: 8000 },
    notifyInteraction: (sessionId, text) => {
      notices.push({ sessionId, text })
    },
  })
  t.after(() => launcher.stop())

  const runPromise = withEnv({
    FAKE_CODEX_PENDING_SPEC_FILE: specFile,
    FAKE_CODEX_PENDING_LOG_FILE: logFile,
  }, () => launcher.runAndWait({
    sessionId: 's1',
    harness: 'codex',
    model: 'gpt-5',
    effort: 'high',
    permission: 'auto',
    prompt: 'ask user',
  }, { cwd: temp }))

  const deadline = Date.now() + 5000
  let pendingRequest = null
  let runId = ''
  while (Date.now() < deadline && !pendingRequest) {
    for (const run of launcher.runs.values()) {
      const list = launcher.listRequests(run.id, 's1')
      if (list.length > 0) {
        runId = run.id
        pendingRequest = list[0]
        break
      }
    }
    if (!pendingRequest) await new Promise((resolve) => setTimeout(resolve, 15))
  }
  assert.ok(pendingRequest, 'requestUserInput opened a pending interaction under auto permission')
  assert.equal(pendingRequest.type, 'question')
  assert.equal(launcher.listRequests(runId, 's1').length, 1, 'unexpected approval did not create a pending record')
  assert.equal(notices.length, 1, 'interaction reminder emitted for user question')
  assert.match(notices[0].text, /\[外部运行待决请求\]/)

  const answered = launcher.answerRequest(runId, 's1', pendingRequest.requestId, {
    answers: { 'q-choice': ['canary'] },
  })
  assert.equal(answered.status, 'answered')

  const finished = await runPromise
  assert.equal(finished.status, 'done')
  const log = JSON.parse(fs.readFileSync(logFile, 'utf8'))
  assert.deepEqual(log.responses, [
    { id: 'unexpected-cmd', result: { decision: 'decline' } },
    { id: 'user-q', result: { answers: { 'q-choice': { answers: ['canary'] } } } },
  ])
})
