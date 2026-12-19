import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import {
  ArtifactStore,
  MAX_ARTIFACTS_PER_RUN,
  MAX_ARTIFACT_TEXT_CHARS,
  MAX_RUN_ARTIFACT_CHARS,
  MAX_DETAILS_RESPONSE_BYTES,
  sanitizeOutputText,
  isTestCommand,
  buildLineDiff,
} from '../lib/artifacts.js'
import { runAntigravity } from '../lib/acp.js'
import { runCodex } from '../lib/codex.js'
import { AntigravityParser, CodexParser } from '../lib/parser.js'
import { Launcher, runView } from '../lib/launcher.js'
import { LedgerStore, LEDGER_SCHEMA_VERSION } from '../lib/ledger.js'
import { apply, STATE_PATH, DETAILS_PATH } from '../index.js'

function makeFakeHost(routes = []) {
  const disposers = []
  return {
    routes,
    disposers,
    logger: { warn() {}, error() {}, info() {} },
    get() { return undefined },
    on() { return () => {} },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    inject() {},
    webServer: {
      register(entry) {
        routes.push(entry)
        return () => {}
      },
    },
    dispose() {
      while (disposers.length) disposers.pop()()
    },
  }
}

async function invokeRoute(route, { method = 'GET', url = DETAILS_PATH, headers = {}, peer = { principal: { kind: 'owner' } } } = {}) {
  const req = new EventEmitter()
  req.method = method
  req.url = url
  req.headers = headers
  const resHeaders = {}
  let body = ''
  let ended = false
  const res = {
    statusCode: 200,
    setHeader(name, value) { resHeaders[name.toLowerCase()] = String(value) },
    getHeader(name) { return resHeaders[name.toLowerCase()] },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) body += String(chunk)
      ended = true
    },
  }
  await route.handler(req, res, peer)
  assert.equal(ended, true, 'response ended')
  return {
    status: res.statusCode,
    headers: resHeaders,
    rawBody: body,
    body: body ? JSON.parse(body) : null,
  }
}

test('ArtifactStore normalizes Codex command streaming deltas, test pass/fail/unverified, fileChange diff, read tool, and ignores malformed events', () => {
  let clock = 1000
  const store = new ArtifactStore({ harness: 'codex', now: () => clock })

  // 1. Test command with streaming output deltas -> passed only on native exitCode === 0
  assert.equal(isTestCommand('node --test test/parser.test.mjs'), true)
  assert.equal(isTestCommand('pytest -q tests/'), true)
  assert.equal(isTestCommand('git status --short'), false)

  assert.equal(store.ingestCodexNotification('item/started', {
    item: { id: 'cmd-1', type: 'commandExecution', command: ['node', '--test', 'test/sample.test.mjs'], status: 'inProgress' },
  }), true)
  assert.equal(store.summary().running, 1)
  assert.equal(store.summary().commandCount, 1)

  clock = 1500
  store.ingestCodexNotification('item/commandExecution/outputDelta', {
    itemId: 'cmd-1',
    delta: '\x1b[32m✔ test one\x1b[0m\r\n',
  })
  store.ingestCodexNotification('item/commandExecution/outputDelta', {
    itemId: 'cmd-1',
    delta: '✔ test two\r\n',
  })
  let live = store.details().items[0]
  assert.equal(live.kind, 'test')
  assert.equal(live.status, 'running')
  assert.equal(live.text, '✔ test one\n✔ test two\n')
  assert.equal(live.exitCode, null)

  clock = 2000
  assert.equal(store.ingestCodexNotification('item/completed', {
    item: {
      id: 'cmd-1',
      type: 'commandExecution',
      command: ['node', '--test', 'test/sample.test.mjs'],
      status: 'completed',
      exitCode: 0,
      durationMs: 1000,
    },
  }), true)
  live = store.details().items[0]
  assert.equal(live.status, 'passed')
  assert.equal(live.exitCode, 0)
  assert.equal(live.durationMs, 1000)
  assert.equal(live.testBasis, 'command+exitCode')

  // 2. Test command with NO native exitCode must stay 'done', never falsely 'passed'
  store.ingestCodexNotification('item/completed', {
    item: { id: 'cmd-noexit', type: 'commandExecution', command: 'pytest -q', status: 'completed', aggregatedOutput: 'finished' },
  })
  const noExit = store.details().items.find(i => i.id === 'codex-cmd:cmd-noexit')
  assert.equal(noExit.kind, 'test')
  assert.equal(noExit.status, 'done')
  assert.equal(noExit.exitCode, null)

  // 3. Failed command with exitCode 1
  store.ingestCodexNotification('item/completed', {
    item: { id: 'cmd-fail', type: 'commandExecution', command: 'npm test', status: 'failed', exitCode: 1, aggregatedOutput: 'FAIL src/app.test.js' },
  })
  const failedCmd = store.details().items.find(i => i.id === 'codex-cmd:cmd-fail')
  assert.equal(failedCmd.kind, 'test')
  assert.equal(failedCmd.status, 'failed')
  assert.equal(failedCmd.exitCode, 1)

  // 4. Native fileChange unified diff
  store.ingestCodexNotification('item/completed', {
    item: {
      id: 'fc-1',
      type: 'fileChange',
      status: 'completed',
      changes: [
        { path: 'src/util.js', kind: 'update', diff: '@@ -1,2 +1,2 @@\n-old()\n+new()\n' },
      ],
    },
  })
  const diffItem = store.details().items.find(i => i.id === 'codex-diff:fc-1')
  assert.equal(diffItem.kind, 'diff')
  assert.equal(diffItem.path, 'src/util.js')
  assert.deepEqual(diffItem.diffStats, { added: 1, removed: 1, partial: false })
  assert.match(diffItem.diff, /\+new\(\)/)

  // 5. MCP read_file tool call
  store.ingestCodexNotification('item/completed', {
    item: {
      id: 'mcp-1',
      type: 'mcpToolCall',
      tool: 'read_file',
      arguments: { path: 'src/util.js' },
      status: 'completed',
      result: { content: [{ type: 'text', text: 'export function new() {}' }] },
    },
  })
  const readItem = store.details().items.find(i => i.id === 'codex-tool:mcp-1')
  assert.equal(readItem.kind, 'read')
  assert.equal(readItem.path, 'src/util.js')
  assert.equal(readItem.text, 'export function new() {}')

  // 6. Malformed / unknown events safely ignored
  assert.equal(store.ingestCodexNotification(null, null), false)
  assert.equal(store.ingestCodexNotification('item/completed', { item: null }), false)
  assert.equal(store.ingestCodexNotification('unknown/method', { foo: 'bar' }), false)
  assert.equal(store.summary().total, 5)
  assert.equal(store.summary().failed, 1)
  assert.equal(store.summary().diffCount, 1)
  assert.equal(store.summary().readCount, 1)
})

test('ArtifactStore normalizes Antigravity ACP tool_call/tool_call_update for streaming command, diff, partial edit, and read', () => {
  const store = new ArtifactStore({ harness: 'antigravity', now: () => 5000 })

  // Streaming command execution via ACP tool_call -> tool_call_update
  store.ingestAcpNotification('session/update', {
    update: {
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-1',
      kind: 'execute',
      status: 'in_progress',
      title: 'Run tests',
      rawInput: { CommandLine: 'vitest run' },
    },
  })
  store.ingestAcpNotification('session/update', {
    update: {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc-1',
      status: 'in_progress',
      content: [{ type: 'terminal', output: 'Running 2 files...\n' }],
    },
  })
  let cmd = store.details().items[0]
  assert.equal(cmd.kind, 'test')
  assert.equal(cmd.status, 'running')
  assert.equal(cmd.text, 'Running 2 files...\n')

  store.ingestAcpNotification('session/update', {
    update: {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc-1',
      status: 'completed',
      rawOutput: { stdout: 'Running 2 files...\n2 passed\n', exitCode: 0 },
    },
  })
  cmd = store.details().items[0]
  assert.equal(cmd.status, 'passed')
  assert.equal(cmd.exitCode, 0)

  // ACP native diff content block (oldText/newText)
  store.ingestAcpNotification('session/update', {
    update: {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc-diff',
      kind: 'edit',
      status: 'completed',
      content: [{ type: 'diff', path: 'lib/app.js', oldText: 'const x = 1\nconst y = 2\n', newText: 'const x = 1\nconst y = 3\n' }],
    },
  })
  const diff = store.details().items.find(i => i.id === 'acp-tool:tc-diff')
  assert.equal(diff.kind, 'diff')
  assert.equal(diff.path, 'lib/app.js')
  assert.deepEqual(diff.diffStats, { added: 1, removed: 1, partial: false })
  assert.match(diff.diff, /-const y = 2/)
  assert.match(diff.diff, /\+const y = 3/)

  // Partial edit_file via Target/Replacement marks partial: true
  store.ingestAcpNotification('session/update', {
    update: {
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-partial',
      kind: 'edit',
      status: 'completed',
      rawInput: { Path: 'lib/foo.js', Target: 'oldLine', Replacement: 'newLine' },
    },
  })
  const partial = store.details().items.find(i => i.id === 'acp-tool:tc-partial')
  assert.equal(partial.kind, 'diff')
  assert.equal(partial.diffStats.partial, true)

  // ACP read tool
  store.ingestAcpNotification('session/update', {
    update: {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc-read',
      kind: 'read',
      status: 'completed',
      locations: [{ path: 'README.md' }],
      content: [{ type: 'content', content: { type: 'text', text: '# Heading' } }],
    },
  })
  const read = store.details().items.find(i => i.id === 'acp-tool:tc-read')
  assert.equal(read.kind, 'read')
  assert.equal(read.path, 'README.md')
  assert.equal(read.text, '# Heading')

  // Malformed ACP notification safely ignored
  assert.equal(store.ingestAcpNotification('session/update', { update: 'bad' }), false)
  assert.equal(store.ingestAcpNotification('other', {}), false)
})

test('ArtifactStore enforces per-item cap, per-run count/char budgets, eviction priority, ANSI stripping, and secret redaction', () => {
  // Sanitization & conservative secret redaction
  const dirty = '\x1b[31mERROR\x1b[0m\r\nToken: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig\r\nKey: sk-live-1234567890abcdefghij123456\x00\x07\n'
  const clean = sanitizeOutputText(dirty)
  assert.equal(clean.includes('\x1b'), false)
  assert.equal(clean.includes('\r'), false)
  assert.equal(clean.includes('\x00'), false)
  assert.equal(clean.includes('eyJhbGci'), false)
  assert.equal(clean.includes('sk-live-123456'), false)
  assert.match(clean, /Bearer \[REDACTED\]/)
  assert.match(clean, /Key: \[REDACTED\]/)

  // Large streaming deltas compact cleanly keeping head + tail
  const store = new ArtifactStore({ harness: 'codex', now: () => 1000 })
  store.upsert({ id: 'stream-1', kind: 'command', command: 'echo big', status: 'running' })
  store.appendDelta('stream-1', 'HEAD_MARKER_LINE\n')
  const chunk = 'x'.repeat(2000) + '\n'
  for (let i = 0; i < 20; i += 1) store.appendDelta('stream-1', chunk)
  store.appendDelta('stream-1', 'TAIL_MARKER_LINE\n')
  const item = store.details().items[0]
  assert.equal(item.truncated, true)
  assert.ok(item.omittedChars > 0)
  assert.ok(item.text.length <= MAX_ARTIFACT_TEXT_CHARS)
  assert.match(item.text, /^HEAD_MARKER_LINE/)
  assert.match(item.text, /TAIL_MARKER_LINE\n$/)

  // Eviction preserves running and latest failed items over older done items
  const bounded = new ArtifactStore({ harness: 'codex', now: () => 2000 })
  bounded.upsert({ id: 'keep-running', kind: 'command', command: 'watch', status: 'running', text: 'alive' })
  bounded.upsert({ id: 'keep-failed', kind: 'test', command: 'npm test', status: 'failed', exitCode: 1, text: 'FAIL important' })
  for (let i = 0; i < MAX_ARTIFACTS_PER_RUN + 15; i += 1) {
    bounded.upsert({ id: 'done-' + i, kind: 'command', command: 'echo ' + i, status: 'done', text: 'y'.repeat(6000) })
  }
  const snap = bounded.details()
  assert.ok(snap.items.length <= MAX_ARTIFACTS_PER_RUN)
  assert.ok(snap.summary.dropped >= 15)
  assert.ok(snap.items.some(i => i.id === 'keep-running'), 'running item preserved')
  assert.ok(snap.items.some(i => i.id === 'keep-failed'), 'failed item preserved')
  const totalChars = snap.items.reduce((sum, x) => sum + x.text.length + x.diff.length, 0)
  assert.ok(totalChars <= MAX_RUN_ARTIFACT_CHARS, `total chars ${totalChars} <= ${MAX_RUN_ARTIFACT_CHARS}`)
})

test('CodexParser and AntigravityParser extract bounded log-derived artifacts for log-only runs', () => {
  // Synthetic samples matching native Codex rollout & Antigravity transcript shapes (no real log contents).
  const codex = new CodexParser()
  codex.ingest({ timestamp: '2026-12-19T08:00:00Z', type: 'session_meta', payload: { id: 'c-log-1', cwd: 'C:\\repo' } })
  codex.ingest({
    timestamp: '2026-12-19T08:00:01Z',
    type: 'response_item',
    payload: { type: 'function_call', name: 'exec_command', call_id: 'call-1', arguments: JSON.stringify({ cmd: 'node --test test/a.test.mjs' }) },
  })
  codex.ingest({
    timestamp: '2026-12-19T08:00:02Z',
    type: 'response_item',
    payload: {
      type: 'function_call_output',
      call_id: 'call-1',
      output: 'Chunk ID: abc\nWall time: 0.42 seconds\nProcess exited with code 1\nOutput:\n✖ failed assertion\n',
    },
  })
  codex.ingest({
    timestamp: '2026-12-19T08:00:03Z',
    type: 'response_item',
    payload: {
      type: 'custom_tool_call',
      name: 'apply_patch',
      call_id: 'call-2',
      input: '*** Begin Patch\n*** Update File: src/index.js\n@@ -1,1 +1,1 @@\n-old\n+new\n*** End Patch',
    },
  })
  codex.ingest({
    timestamp: '2026-12-19T08:00:04Z',
    type: 'response_item',
    payload: { type: 'custom_tool_call_output', call_id: 'call-2', output: 'Success' },
  })

  const cView = codex.view()
  assert.equal(cView.outputSummary.total, 2)
  assert.equal(cView.outputSummary.failed, 1)
  assert.equal(cView.outputSummary.diffCount, 1)
  const cDetails = codex.artifactDetails()
  assert.equal(cDetails.items[0].kind, 'test')
  assert.equal(cDetails.items[0].status, 'failed')
  assert.equal(cDetails.items[0].exitCode, 1)
  assert.equal(cDetails.items[0].durationMs, 420)
  assert.equal(cDetails.items[1].kind, 'diff')
  assert.deepEqual(cDetails.items[1].diffStats, { added: 1, removed: 1, partial: false })

  const agy = new AntigravityParser()
  agy.ingest({
    step_index: 0, type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-19T08:00:00Z',
    tool_calls: [
      { name: 'run_command', args: { CommandLine: 'node --test test/b.test.mjs' } },
      { name: 'edit_file', args: { Path: 'src/b.js', Target: 'a = 1', Replacement: 'a = 2' } },
      { name: 'read_file', args: { Path: 'src/c.js' } },
    ],
  })
  agy.ingest({ step_index: 1, type: 'GENERIC', status: 'DONE', created_at: '2026-12-19T08:00:01Z', content: 'Command exited with code 0.\n\nCommand output:\n✔ ok\n' })
  agy.ingest({ step_index: 2, type: 'GENERIC', status: 'DONE', created_at: '2026-12-19T08:00:02Z', content: 'Edited src/b.js' })
  agy.ingest({ step_index: 3, type: 'GENERIC', status: 'DONE', created_at: '2026-12-19T08:00:03Z', content: 'export const c = 3' })

  const aDetails = agy.artifactDetails()
  assert.equal(aDetails.items.length, 3)
  assert.equal(aDetails.items[0].kind, 'test')
  assert.equal(aDetails.items[0].status, 'passed')
  assert.equal(aDetails.items[0].exitCode, 0)
  assert.equal(aDetails.items[1].kind, 'diff')
  assert.equal(aDetails.items[1].diffStats.partial, true)
  assert.equal(aDetails.items[2].kind, 'read')
  assert.equal(aDetails.items[2].text, 'export const c = 3')
})

test('runCodex and runAntigravity stream onEvent live and ignore pre-resume replay notifications', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agm-live-events-'))
  try {
    const codexScript = path.join(tmp, 'fake-codex-events.mjs')
    fs.writeFileSync(codexScript, `
      import readline from 'node:readline'
      const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
      const rl = readline.createInterface({ input: process.stdin })
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.method === 'initialize') return send({ jsonrpc: '2.0', id: msg.id, result: {} })
        if (msg.method === 'thread/start') return send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr-ev-1' } } })
        if (msg.method === 'turn/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn-1' } } })
          send({ jsonrpc: '2.0', method: 'item/started', params: { threadId: 'thr-ev-1', item: { id: 'c1', type: 'commandExecution', command: 'node --test', status: 'inProgress' } } })
          send({ jsonrpc: '2.0', method: 'item/commandExecution/outputDelta', params: { itemId: 'c1', delta: 'LIVE_CHUNK_1\\n' } })
          send({ jsonrpc: '2.0', method: 'item/completed', params: { threadId: 'thr-ev-1', item: { id: 'c1', type: 'commandExecution', command: 'node --test', status: 'completed', exitCode: 0 } } })
          send({ jsonrpc: '2.0', method: 'item/completed', params: { threadId: 'thr-ev-1', item: { id: 'f1', type: 'fileChange', status: 'completed', changes: [{ path: 'a.js', kind: 'update', diff: '@@ -1 +1 @@\\n-a\\n+b\\n' }] } } })
          send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'thr-ev-1', turn: { id: 'turn-1', status: 'completed', items: [{ id: 'm1', type: 'agentMessage', text: 'DONE' }] } } })
        }
      })
    `, 'utf8')
    const codexCmd = codexScript
    const codexStore = new ArtifactStore({ harness: 'codex' })
    const resC = await runCodex({
      command: codexCmd,
      cwd: tmp,
      model: 'm1',
      effort: 'low',
      prompt: 'run',
      permission: 'readonly',
      onEvent: (method, params) => codexStore.ingestCodexNotification(method, params),
    })
    assert.equal(resC.finalText, 'DONE')
    const cItems = codexStore.details().items
    assert.equal(cItems.length, 2)
    assert.equal(cItems[0].status, 'passed')
    assert.match(cItems[0].text, /LIVE_CHUNK_1/)
    assert.equal(cItems[1].kind, 'diff')

    const acpScript = path.join(tmp, 'fake-acp-events.mjs')
    fs.writeFileSync(acpScript, `
      import readline from 'node:readline'
      const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
      const rl = readline.createInterface({ input: process.stdin })
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.method === 'initialize') return send({ jsonrpc: '2.0', id: msg.id, result: {} })
        if (msg.method === 'session/resume') {
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's-1', update: { sessionUpdate: 'tool_call', toolCallId: 'stale', kind: 'execute', rawInput: { CommandLine: 'stale-cmd' } } } })
          return send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's-1' } })
        }
        if (msg.method === 'session/prompt') {
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's-1', update: { sessionUpdate: 'tool_call', toolCallId: 'live-1', kind: 'execute', status: 'in_progress', rawInput: { CommandLine: 'pytest -q' } } } })
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's-1', update: { sessionUpdate: 'tool_call_update', toolCallId: 'live-1', status: 'completed', rawOutput: { stdout: '1 passed\\n', exitCode: 0 } } } })
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ACP_DONE' } } } })
          return send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
        }
      })
    `, 'utf8')
    const acpCmd = acpScript
    const acpStore = new ArtifactStore({ harness: 'antigravity' })
    const resA = await runAntigravity({
      command: acpCmd,
      cwd: tmp,
      model: 'm1',
      effort: 'low',
      prompt: 'resume',
      permission: 'readonly',
      resumeSessionId: 's-1',
      onEvent: (method, params) => acpStore.ingestAcpNotification(method, params),
    })
    assert.equal(resA.finalText, 'ACP_DONE')
    const aItems = acpStore.details().items
    assert.equal(aItems.length, 1, 'stale replay tool_call before resume completed was ignored')
    assert.equal(aItems[0].id, 'acp-tool:live-1')
    assert.equal(aItems[0].status, 'passed')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('Launcher + /details & /state enforce owner/session isolation, live streaming, ETag 304, stop cleanup, and zero leakage into ledger/runView', async () => {
  const prevHome = process.env.DSH_HOME
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agm-details-route-'))
  process.env.DSH_HOME = tmp
  try {
    const ledgerFile = path.join(tmp, 'subagent-monitor', 'ledger.json')
    const store = new LedgerStore(ledgerFile)
    let resolveRunner
    let emitEvent
    const launcher = new Launcher({
      monitor: {
        snapshot: () => ({
          generatedAt: Date.now(),
          limits: { lookbackHours: 24, maxRuns: 50 },
          poll: { intervalMs: 1000, pollCount: 1, lastPollAt: Date.now(), lastScanAt: Date.now() },
          session: { id: 'sess-a', logFound: true, promptCount: 0, matchedCount: 0 },
          runs: [],
          totalRecent: 0,
          diagnostics: [],
        }),
        now: () => Date.now(),
        sessionCwd: () => tmp,
      },
      store,
      runners: {
        codex: async (opts) => {
          opts.onStart?.('thread-details-0123456789abcdef')
          emitEvent = opts.onEvent
          return new Promise((resolve) => { resolveRunner = resolve })
        },
      },
    })

    const run = launcher.startBackground({
      sessionId: 'sess-a',
      harness: 'codex',
      model: 'gpt-5',
      effort: 'high',
      permission: 'readonly',
      prompt: 'run tests',
      cwd: tmp,
    })
    await Promise.resolve()

    const SECRET_OUT = 'UNIQUE_OUTPUT_BODY_MARKER_998877'
    emitEvent('item/started', { item: { id: 'c1', type: 'commandExecution', command: 'node --test', status: 'inProgress' } })
    emitEvent('item/commandExecution/outputDelta', { itemId: 'c1', delta: SECRET_OUT + '\n' })

    // 1. /state carries lightweight outputSummary only, NEVER output text
    const stateSnap = launcher.merge(launcher.monitor.snapshot('sess-a'), 'sess-a')
    assert.equal(stateSnap.runs.length, 1)
    assert.equal(stateSnap.runs[0].outputSummary.available, true)
    assert.equal(stateSnap.runs[0].outputSummary.total, 1)
    assert.equal(stateSnap.runs[0].outputSummary.running, 1)
    assert.equal(JSON.stringify(stateSnap).includes(SECRET_OUT), false, '/state must not embed command output')

    // 2. runView & ledger NEVER contain output or artifacts
    const rv = runView(run)
    assert.equal('artifacts' in rv, false)
    assert.equal('outputSummary' in rv, false)
    assert.equal(JSON.stringify(rv).includes(SECRET_OUT), false)
    const rawLedger = fs.readFileSync(ledgerFile, 'utf8')
    assert.equal(JSON.parse(rawLedger).schemaVersion, LEDGER_SCHEMA_VERSION)
    assert.equal(rawLedger.includes(SECRET_OUT), false, 'ledger never persists output')
    assert.equal(rawLedger.includes('artifacts'), false)

    // 3. getRunDetails enforces session isolation and path safety
    const liveDetails = launcher.getRunDetails(run.key, 'sess-a')
    assert.equal(liveDetails.available, true)
    assert.equal(liveDetails.items.length, 1)
    assert.match(liveDetails.items[0].text, /UNIQUE_OUTPUT_BODY_MARKER_998877/)
    assert.throws(() => launcher.getRunDetails(run.key, 'sess-b'), { code: 'notFound', status: 404 })
    assert.throws(() => launcher.getRunDetails('../etc/passwd', 'sess-a'), { code: 'invalidRun', status: 400 })
    assert.throws(() => launcher.getRunDetails('a/b', 'sess-a'), { code: 'invalidRun', status: 400 })

    // 4. Stop (cancel) immediately clears live artifacts
    launcher.cancel(run.id, 'sess-a')
    const afterCancel = launcher.getRunDetails(run.key, 'sess-a')
    assert.equal(afterCancel.available, false)
    assert.equal(afterCancel.reason, 'cleared')
    assert.deepEqual(afterCancel.items, [])
    launcher.stop()

    // 5. HTTP route /antigravity-monitor/details auth, method, param validation, ETag 304, hydrated unavailable
    const host = makeFakeHost()
    apply(host, { pollIntervalMs: 60000 })
    try {
      const detailsRoute = host.routes.find(r => r.path === DETAILS_PATH)
      assert.ok(detailsRoute)
      assert.equal(detailsRoute.auth, 'required')

      // Non-owner -> 403
      const forbidden = await invokeRoute(detailsRoute, {
        url: DETAILS_PATH + '?sessionId=sess-a&runId=' + encodeURIComponent(run.key),
        peer: { principal: { kind: 'guest' } },
      })
      assert.equal(forbidden.status, 403)

      // POST -> 405
      const badMethod = await invokeRoute(detailsRoute, {
        method: 'POST',
        url: DETAILS_PATH + '?sessionId=sess-a&runId=' + encodeURIComponent(run.key),
      })
      assert.equal(badMethod.status, 405)

      // Invalid params / path traversal -> 400
      assert.equal((await invokeRoute(detailsRoute, { url: DETAILS_PATH + '?sessionId=bad/id&runId=x' })).status, 400)
      assert.equal((await invokeRoute(detailsRoute, { url: DETAILS_PATH + '?sessionId=sess-a&runId=..%2Fsecret' })).status, 400)

      // Unknown or cross-session -> 404
      assert.equal((await invokeRoute(detailsRoute, { url: DETAILS_PATH + '?sessionId=sess-b&runId=' + encodeURIComponent(run.key) })).status, 404)
      assert.equal((await invokeRoute(detailsRoute, { url: DETAILS_PATH + '?sessionId=sess-a&runId=launch:missing' })).status, 404)

      // Hydrated run returns available: false, reason: 'hydrated', and honors ETag 304
      const hydratedRes = await invokeRoute(detailsRoute, {
        url: DETAILS_PATH + '?sessionId=sess-a&runId=' + encodeURIComponent(run.key),
      })
      assert.equal(hydratedRes.status, 200)
      assert.equal(hydratedRes.body.available, false)
      assert.equal(hydratedRes.body.reason, 'hydrated')
      assert.deepEqual(hydratedRes.body.items, [])
      assert.ok(hydratedRes.headers.etag)

      const notModified = await invokeRoute(detailsRoute, {
        url: DETAILS_PATH + '?sessionId=sess-a&runId=' + encodeURIComponent(run.key),
        headers: { 'if-none-match': hydratedRes.headers.etag },
      })
      assert.equal(notModified.status, 304)
    } finally {
      host.dispose()
    }
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('buildLineDiff computes bounded +/- hunks safely for oversized inputs', () => {
  const big = 'line\n'.repeat(5000)
  const res = buildLineDiff('src/big.js', big, big + 'added\n', { partial: true })
  assert.equal(res.truncated, true)
  assert.ok(res.omitted > 0)
  assert.ok(res.diff.length <= MAX_ARTIFACT_TEXT_CHARS)
  assert.ok(res.stats.partial)
  assert.ok(MAX_DETAILS_RESPONSE_BYTES >= MAX_RUN_ARTIFACT_CHARS)
})

test('CodexParser ingests event_msg.item_completed rich CommandExecution, FileChange, and McpToolCall without exec/wait noise', () => {
  // Synthetic same-shape fixture mirroring native exec/wait + event_msg.item_completed Codex rollouts.
  const parser = new CodexParser()
  const hugeOut = 'HEAD_MARKER\n' + 'x'.repeat(65400) + '\nsk-proj-secret1234567890abcdef123456\nTAIL_MARKER\n'
  const events = [
    { type: 'session_meta', timestamp: '2026-04-01T10:00:00.000Z', payload: { id: 'thr-rich-1', cwd: '/repo' } },
    // Native exec/wait wrapper calls must NOT create fake artifacts
    {
      type: 'response_item',
      timestamp: '2026-04-01T10:00:01.000Z',
      payload: { type: 'custom_tool_call', name: 'exec', call_id: 'call_exec_1', input: '{"cmd":"run"}' },
    },
    {
      type: 'event_msg',
      timestamp: '2026-04-01T10:00:02.000Z',
      payload: {
        type: 'item_completed',
        thread_id: 'thr-rich-1',
        turn_id: 'turn-1',
        started_at_ms: 1700000001000,
        completed_at_ms: 1700000002250,
        item: {
          type: 'CommandExecution',
          id: 'exec-cmd-1',
          process_id: 'p1',
          command: ['powershell', '-Command', '& "C:\\tools\\node.exe" --test test/demo.test.mjs'],
          cwd: '/repo',
          source: 'agent',
          status: 'completed',
          exit_code: 0,
          duration: { secs: 1, nanos: 250000000 },
          aggregated_output: 'ok 1 - sample\n# pass 1\n',
        },
      },
    },
    {
      type: 'response_item',
      timestamp: '2026-04-01T10:00:02.100Z',
      payload: { type: 'custom_tool_call_output', call_id: 'call_exec_1', output: 'ok' },
    },
    {
      type: 'response_item',
      timestamp: '2026-04-01T10:00:02.200Z',
      payload: { type: 'function_call', name: 'wait', call_id: 'call_wait_1', arguments: '{}' },
    },
    {
      type: 'response_item',
      timestamp: '2026-04-01T10:00:02.300Z',
      payload: { type: 'function_call_output', call_id: 'call_wait_1', output: 'done' },
    },
    // Failed CommandExecution with exit_code=1 and 65k+ aggregated_output
    {
      type: 'event_msg',
      timestamp: '2026-04-01T10:00:04.000Z',
      payload: {
        type: 'item_completed',
        started_at_ms: 1700000003000,
        completed_at_ms: 1700000003450,
        item: {
          type: 'CommandExecution',
          id: 'exec-cmd-2',
          command: ['pytest', '-q'],
          status: 'failed',
          exit_code: 1,
          duration: { secs: 0, nanos: 450000000 },
          aggregated_output: hugeOut,
        },
      },
    },
    // Test command WITHOUT exit_code must NOT guess passed
    {
      type: 'event_msg',
      timestamp: '2026-04-01T10:00:05.000Z',
      payload: {
        type: 'item_completed',
        item: {
          type: 'CommandExecution',
          id: 'exec-cmd-3',
          command: ['vitest', 'run'],
          status: 'completed',
          aggregated_output: 'finished',
        },
      },
    },
    // FileChange with path-keyed changes object map and unified_diff
    {
      type: 'event_msg',
      timestamp: '2026-04-01T10:00:06.000Z',
      payload: {
        type: 'item_completed',
        started_at_ms: 1700000005000,
        completed_at_ms: 1700000005180,
        item: {
          type: 'FileChange',
          id: 'fc-1',
          status: 'completed',
          changes: {
            '/repo/src/app.js': {
              type: 'update',
              unified_diff: '@@ -1,2 +1,3 @@\n-const a = 1\n+const a = 2\n+const b = 3\n',
              move_path: null,
            },
          },
          stdout: 'Updated /repo/src/app.js',
          stderr: '',
        },
      },
    },
    // McpToolCall read + non-artifact AgentMessage ignored
    {
      type: 'event_msg',
      timestamp: '2026-04-01T10:00:07.000Z',
      payload: {
        type: 'item_completed',
        item: {
          type: 'McpToolCall',
          id: 'mcp-1',
          tool: 'read_file',
          arguments: { path: 'src/app.js' },
          status: 'completed',
          result: 'const a = 2\n',
        },
      },
    },
    {
      type: 'event_msg',
      timestamp: '2026-04-01T10:00:07.500Z',
      payload: { type: 'item_completed', item: { type: 'AgentMessage', id: 'am-1', text: 'Done' } },
    },
  ]
  for (const ev of events) parser.ingest(ev)

  const summary = parser.view().outputSummary
  const items = parser.artifactDetails().items
  assert.equal(summary.total, 5, 'only real CommandExecution/FileChange/McpToolCall items; no exec/wait/AgentMessage noise')
  assert.equal(summary.commandCount, 3)
  assert.equal(summary.diffCount, 1)
  assert.equal(summary.readCount, 1)
  assert.equal(summary.failed, 1)
  assert.equal(summary.truncated, true)

  // 1. Quoted Windows node.exe --test recognized as passed test with {secs,nanos} duration
  assert.equal(items[0].kind, 'test')
  assert.equal(items[0].status, 'passed')
  assert.equal(items[0].exitCode, 0)
  assert.equal(items[0].durationMs, 1250)
  assert.equal(items[0].testBasis, 'command+exitCode')

  // 2. Failed 65k+ output bounded, redacted, head+tail preserved
  assert.equal(items[1].kind, 'test')
  assert.equal(items[1].status, 'failed')
  assert.equal(items[1].exitCode, 1)
  assert.equal(items[1].durationMs, 450)
  assert.equal(items[1].truncated, true)
  assert.ok(items[1].omittedChars > 40000)
  assert.ok(items[1].text.length <= MAX_ARTIFACT_TEXT_CHARS)
  assert.match(items[1].text, /HEAD_MARKER/)
  assert.match(items[1].text, /TAIL_MARKER/)
  assert.doesNotMatch(items[1].text, /sk-proj-secret/)
  assert.match(items[1].text, /\[REDACTED\]/)

  // 3. No exit_code -> conservative done, not passed
  assert.equal(items[2].kind, 'test')
  assert.equal(items[2].status, 'done')
  assert.equal(items[2].exitCode, null)
  assert.equal(items[2].testBasis, '')

  // 4. FileChange object map -> unified diff + stats + duration from started_at_ms/completed_at_ms
  assert.equal(items[3].kind, 'diff')
  assert.equal(items[3].path, '/repo/src/app.js')
  assert.equal(items[3].durationMs, 180)
  assert.deepEqual(items[3].diffStats, { added: 2, removed: 1, partial: false })
  assert.match(items[3].diff, /\+const a = 2/)
  assert.match(items[3].diff, /-const a = 1/)

  // 5. McpToolCall read
  assert.equal(items[4].kind, 'read')
  assert.equal(items[4].path, 'src/app.js')
  assert.match(items[4].text, /const a = 2/)
})

test('CodexParser deduplicates mixed response_item and event_msg.item_started/item_completed without loss or clobbering', () => {
  // Case A: same call_id where item_completed has NO aggregated_output/exit_code, while function_call_output does
  const pSameEmpty = new CodexParser()
  pSameEmpty.ingest({
    type: 'response_item',
    timestamp: '2026-04-01T11:00:00.000Z',
    payload: { type: 'function_call', name: 'exec_command', call_id: 'call_same_1', arguments: '{"cmd":"npm test"}' },
  })
  pSameEmpty.ingest({
    type: 'event_msg',
    timestamp: '2026-04-01T11:00:00.500Z',
    payload: { type: 'item_completed', item: { type: 'CommandExecution', id: 'call_same_1', command: ['npm', 'test'], status: 'completed' } },
  })
  pSameEmpty.ingest({
    type: 'response_item',
    timestamp: '2026-04-01T11:00:01.000Z',
    payload: { type: 'function_call_output', call_id: 'call_same_1', output: 'Process exited with code 0\nWall time: 0.9 seconds\nOutput:\nALL_GREEN\n' },
  })
  const sameEmptyItems = pSameEmpty.artifactDetails().items
  assert.equal(sameEmptyItems.length, 1, 'same-id response_item + empty item_completed must produce 1 artifact')
  assert.equal(sameEmptyItems[0].status, 'passed')
  assert.equal(sameEmptyItems[0].exitCode, 0)
  assert.match(sameEmptyItems[0].text, /ALL_GREEN/)

  // Case B: same call_id where item_completed HAS rich output/exit_code arriving BEFORE function_call_output
  const pSameRich = new CodexParser()
  pSameRich.ingest({
    type: 'response_item',
    timestamp: '2026-04-01T11:01:00.000Z',
    payload: { type: 'function_call', name: 'exec_command', call_id: 'call_same_2', arguments: '{"cmd":"pytest -q"}' },
  })
  pSameRich.ingest({
    type: 'event_msg',
    timestamp: '2026-04-01T11:01:01.000Z',
    payload: {
      type: 'item_completed',
      item: {
        type: 'CommandExecution',
        id: 'call_same_2',
        command: ['pytest', '-q'],
        status: 'failed',
        exit_code: 2,
        duration: { secs: 2, nanos: 0 },
        aggregated_output: 'RICH_ITEM_OUTPUT\n',
      },
    },
  })
  pSameRich.ingest({
    type: 'response_item',
    timestamp: '2026-04-01T11:01:01.200Z',
    payload: { type: 'function_call_output', call_id: 'call_same_2', output: 'weaker wrapper output' },
  })
  const sameRichItems = pSameRich.artifactDetails().items
  assert.equal(sameRichItems.length, 1)
  assert.equal(sameRichItems[0].status, 'failed')
  assert.equal(sameRichItems[0].exitCode, 2)
  assert.equal(sameRichItems[0].durationMs, 2000)
  assert.equal(sameRichItems[0].text, 'RICH_ITEM_OUTPUT\n', 'weaker function_call_output must not clobber rich item_completed output')

  // Case C: different IDs in mixed rollout (exec_command call_x + shell-wrapped item_started/item_completed exec-y, and apply_patch + FileChange)
  const pMixedDiffId = new CodexParser()
  pMixedDiffId.ingest({
    type: 'response_item',
    timestamp: '2026-04-01T11:02:00.000Z',
    payload: { type: 'function_call', name: 'exec_command', call_id: 'call_x', arguments: '{"cmd":"npm test"}' },
  })
  pMixedDiffId.ingest({
    type: 'event_msg',
    timestamp: '2026-04-01T11:02:00.100Z',
    payload: { type: 'item_started', item: { type: 'CommandExecution', id: 'exec-y', command: ['/bin/bash', '-lc', 'npm test'], status: 'inProgress' } },
  })
  assert.equal(pMixedDiffId.artifactDetails().items.length, 1)
  assert.equal(pMixedDiffId.artifactDetails().items[0].status, 'running')

  pMixedDiffId.ingest({
    type: 'event_msg',
    timestamp: '2026-04-01T11:02:01.000Z',
    payload: {
      type: 'item_completed',
      item: {
        type: 'CommandExecution',
        id: 'exec-y',
        command: ['/bin/bash', '-lc', 'npm test'],
        status: 'completed',
        exit_code: 0,
        duration: { secs: 0, nanos: 800000000 },
        aggregated_output: 'MIXED_PASS\n',
      },
    },
  })
  pMixedDiffId.ingest({
    type: 'response_item',
    timestamp: '2026-04-01T11:02:01.100Z',
    payload: { type: 'function_call_output', call_id: 'call_x', output: 'Process exited with code 0\nOutput:\nwrapper\n' },
  })
  // apply_patch + FileChange with different IDs and relative vs absolute path
  pMixedDiffId.ingest({
    type: 'response_item',
    timestamp: '2026-04-01T11:02:02.000Z',
    payload: {
      type: 'custom_tool_call',
      name: 'apply_patch',
      call_id: 'call_patch_1',
      input: '*** Begin Patch\n*** Update File: src/x.js\n@@\n-old\n+new\n*** End Patch',
    },
  })
  pMixedDiffId.ingest({
    type: 'event_msg',
    timestamp: '2026-04-01T11:02:02.200Z',
    payload: {
      type: 'item_completed',
      item: {
        type: 'FileChange',
        id: 'fc-different-id',
        status: 'completed',
        changes: {
          '/abs/repo/src/x.js': { type: 'update', unified_diff: '@@ -1 +1 @@\n-old\n+new\n', move_path: null },
        },
      },
    },
  })
  pMixedDiffId.ingest({
    type: 'response_item',
    timestamp: '2026-04-01T11:02:02.300Z',
    payload: { type: 'custom_tool_call_output', call_id: 'call_patch_1', output: 'Success.' },
  })

  const mixedItems = pMixedDiffId.artifactDetails().items
  assert.equal(mixedItems.length, 2, 'different-id exec_command+CommandExecution and apply_patch+FileChange must dedupe to 2 items')
  assert.equal(mixedItems[0].kind, 'test')
  assert.equal(mixedItems[0].status, 'passed')
  assert.equal(mixedItems[0].durationMs, 800)
  assert.equal(mixedItems[0].text, 'MIXED_PASS\n')
  assert.equal(mixedItems[1].kind, 'diff')
  assert.equal(mixedItems[1].status, 'done')
  assert.deepEqual(mixedItems[1].diffStats, { added: 1, removed: 1, partial: false })

  // Case D: incremental item_started -> item_completed without any response_item call
  const pInc = new CodexParser()
  pInc.ingest({
    type: 'event_msg',
    timestamp: '2026-04-01T11:03:00.000Z',
    payload: { type: 'item_started', item: { type: 'CommandExecution', id: 'exec-inc-1', command: ['go', 'test', './...'] } },
  })
  assert.equal(pInc.view().outputSummary.running, 1)
  pInc.ingest({
    type: 'event_msg',
    timestamp: '2026-04-01T11:03:02.000Z',
    payload: {
      type: 'item_completed',
      item: {
        type: 'CommandExecution',
        id: 'exec-inc-1',
        command: ['go', 'test', './...'],
        status: 'completed',
        exit_code: 0,
        duration: { secs: 2, nanos: 10000000 },
        aggregated_output: 'ok pkg/demo 2.01s\n',
      },
    },
  })
  const incItems = pInc.artifactDetails().items
  assert.equal(incItems.length, 1)
  assert.equal(incItems[0].kind, 'test')
  assert.equal(incItems[0].status, 'passed')
  assert.equal(incItems[0].durationMs, 2010)
})

test('ingestCodexNotification also accepts Rust-style duration { secs, nanos } objects', () => {
  const store = new ArtifactStore({ harness: 'codex' })
  store.ingestCodexNotification('item/completed', {
    item: {
      id: 'cmd-dur-obj',
      type: 'commandExecution',
      command: ['cargo', 'test'],
      status: 'completed',
      exitCode: 0,
      duration: { secs: 3, nanos: 500000000 },
      aggregatedOutput: 'test result: ok.\n',
    },
  })
  const [item] = store.details().items
  assert.equal(item.kind, 'test')
  assert.equal(item.status, 'passed')
  assert.equal(item.durationMs, 3500)
})
