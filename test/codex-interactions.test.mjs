import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { runCodex } from '../lib/codex.js'
import { LaunchFailure } from '../lib/failure.js'

const fakePending = path.join(import.meta.dirname, '..', 'test-fixtures', 'fake-codex-pending.mjs')
const tempDir = () => fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-codex-interactions-'))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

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

async function runScenario({ spec, permission = 'auto', requestDecision, signal, timeoutMs = 10000 }) {
  const dir = tempDir()
  const specFile = path.join(dir, 'spec.json')
  const logFile = path.join(dir, 'log.json')
  const markerFile = path.join(dir, 'marker.txt')
  fs.writeFileSync(specFile, JSON.stringify(spec), 'utf8')
  const readLog = () => JSON.parse(fs.readFileSync(logFile, 'utf8'))
  const readMarkers = () => (fs.existsSync(markerFile)
    ? fs.readFileSync(markerFile, 'utf8').trim().split(/\r?\n/).filter(Boolean)
    : [])
  try {
    return await withEnv({
      FAKE_CODEX_PENDING_SPEC_FILE: specFile,
      FAKE_CODEX_PENDING_LOG_FILE: logFile,
      FAKE_CODEX_PENDING_MARKER_FILE: markerFile,
    }, async () => {
      const wrappedDecision = typeof requestDecision === 'function'
        ? (descriptor) => requestDecision(descriptor, { readLog, readMarkers })
        : requestDecision
      try {
        const result = await runCodex({
          command: fakePending,
          cwd: dir,
          model: 'gpt-5',
          effort: 'high',
          prompt: 'run',
          permission,
          timeoutMs,
          signal,
          requestDecision: wrappedDecision,
        })
        return { result, error: null, log: readLog(), markers: readMarkers() }
      } catch (error) {
        return { result: null, error, log: fs.existsSync(logFile) ? readLog() : null, markers: readMarkers() }
      }
    })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

test('auto commandApproval waits before answering and encodes decline/accept/acceptForSession/cancel with matching id', async () => {
  const choices = ['decline', 'accept', 'acceptForSession', 'cancel']
  for (const [index, choice] of choices.entries()) {
    const rpcId = `cmd-req-${index}`
    const seen = []
    let midState = null
    const { result, error, log } = await runScenario({
      spec: {
        requests: [{
          id: rpcId,
          method: 'item/commandExecution/requestApproval',
          params: {
            kind: 'command',
            threadId: 'thread-secret-id',
            turnId: 'turn-secret-id',
            itemId: 'item-1',
            command: 'npm run build -- --prod',
            cwd: 'C:\\repo\\app',
            reason: 'Verify production bundle',
            networkApprovalContext: { host: 'registry.npmjs.org', protocol: 'https', extra: 'ignore' },
            proposedExecpolicyAmendment: { rules: ['allow-all'] },
            proposedNetworkPolicyAmendments: [{ allow: '*' }],
          },
        }],
      },
      permission: 'auto',
      requestDecision: async (descriptor, { readLog }) => {
        seen.push(descriptor)
        if (choice === 'decline') {
          await sleep(40)
          midState = readLog()
        }
        return { status: 'answered', decision: { choice } }
      },
    })
    assert.equal(error, null)
    assert.equal(result.status, 'completed')
    assert.equal(seen.length, 1)
    assert.deepEqual(log.responses, [{ id: rpcId, result: { decision: choice } }])

    if (choice === 'decline') {
      assert.equal(midState.sent.length, 1)
      assert.equal(midState.responses.length, 0)
      assert.equal(midState.turnStatus, null)

      const d = seen[0]
      assert.equal(d.harness, 'codex')
      assert.equal(d.kind, 'commandApproval')
      assert.equal(d.type, 'approval')
      assert.equal(d.title, 'Command approval')
      assert.ok(d.summary.includes('npm run build -- --prod'))
      assert.ok(d.summary.includes('Verify production bundle'))
      assert.ok(d.summary.includes('C:\\repo\\app'))
      assert.equal(d.details.command, 'npm run build -- --prod')
      assert.equal(d.details.cwd, 'C:\\repo\\app')
      assert.equal(d.details.reason, 'Verify production bundle')
      assert.equal(d.details.commandKind, 'command')
      assert.deepEqual(d.details.networkApprovalContext, { host: 'registry.npmjs.org', protocol: 'https' })
      assert.equal('threadId' in d.details, false)
      assert.equal('turnId' in d.details, false)
      assert.equal('proposedExecpolicyAmendment' in d.details, false)
      assert.deepEqual(d.options, [
        { id: 'accept', label: 'Approve once', kind: 'allow' },
        { id: 'acceptForSession', label: 'Approve for this session', kind: 'allowSession' },
        { id: 'decline', label: 'Decline', kind: 'deny' },
        { id: 'cancel', label: 'Cancel', kind: 'cancel' },
      ])
      assert.deepEqual(d.questions, [])
    }
  }
})

test('auto commandApproval intersects availableDecisions strings and fails closed on empty intersection', async () => {
  const seen = []
  const { result, log } = await runScenario({
    spec: {
      requests: [
        {
          id: 'avail-1',
          method: 'item/commandExecution/requestApproval',
          params: {
            command: 'echo hi',
            availableDecisions: [
              'accept',
              { acceptWithExecpolicyAmendment: { prefix: ['echo'] } },
              'decline',
              'unknownValue',
            ],
          },
        },
        {
          id: 'avail-empty',
          method: 'item/commandExecution/requestApproval',
          params: {
            command: 'rm -rf /',
            availableDecisions: [{ acceptWithExecpolicyAmendment: { prefix: ['rm'] } }],
          },
        },
      ],
    },
    permission: 'auto',
    requestDecision: async (descriptor) => {
      seen.push(descriptor)
      return { status: 'answered', decision: { choice: 'decline' } }
    },
  })
  assert.equal(result.status, 'completed')
  assert.equal(seen.length, 1)
  assert.deepEqual(seen[0].options.map((o) => o.id), ['accept', 'decline'])
  assert.deepEqual(log.responses, [
    { id: 'avail-1', result: { decision: 'decline' } },
    { id: 'avail-empty', result: { decision: 'cancel' } },
  ])
})

test('auto fileChangeApproval builds descriptor with reason and grantRoot and encodes choice', async () => {
  const seen = []
  const { result, log } = await runScenario({
    spec: {
      requests: [
        {
          id: 'fc-1',
          method: 'item/fileChange/requestApproval',
          params: { reason: 'Write generated config', grantRoot: 'C:\\repo\\config' },
        },
        {
          id: 'fc-2',
          method: 'item/fileChange/requestApproval',
          params: { reason: 'Edit README' },
        },
      ],
    },
    permission: 'auto',
    requestDecision: async (descriptor) => {
      seen.push(descriptor)
      return { status: 'answered', decision: { choice: seen.length === 1 ? 'accept' : 'decline' } }
    },
  })
  assert.equal(result.status, 'completed')
  assert.equal(seen[0].kind, 'fileChangeApproval')
  assert.equal(seen[0].type, 'approval')
  assert.equal(seen[0].title, 'File change approval')
  assert.ok(seen[0].summary.includes('Write generated config'))
  assert.ok(seen[0].summary.includes('C:\\repo\\config'))
  assert.deepEqual(seen[0].details, { reason: 'Write generated config', grantRoot: 'C:\\repo\\config' })
  assert.deepEqual(log.responses, [
    { id: 'fc-1', result: { decision: 'accept' } },
    { id: 'fc-2', result: { decision: 'decline' } },
  ])
})

test('legacy execCommandApproval waits in auto mode, encodes safe subset, and auto-aborts in readonly and allow', async () => {
  const seen = []
  const choices = ['approved', 'approved_for_session', 'abort']
  const autoRun = await runScenario({
    spec: {
      requests: choices.map((c, i) => ({
        id: `leg-cmd-${i}`,
        method: 'execCommandApproval',
        params: {
          conversationId: 'conv-1',
          callId: `call-${i}`,
          command: ['git', 'status', '--short', 'my file.txt'],
          cwd: '/workspace',
          reason: `Check ${c}`,
        },
      })),
    },
    permission: 'auto',
    requestDecision: async (descriptor) => {
      seen.push(descriptor)
      return { status: 'answered', decision: { choice: choices[seen.length - 1] } }
    },
  })
  assert.equal(autoRun.result.status, 'completed')
  assert.equal(seen.length, 3)
  assert.equal(seen[0].kind, 'legacyCommandApproval')
  assert.equal(seen[0].title, 'Command approval')
  assert.equal(seen[0].details.command, 'git status --short "my file.txt"')
  assert.deepEqual(seen[0].details.argv, ['git', 'status', '--short', 'my file.txt'])
  assert.deepEqual(seen[0].options, [
    { id: 'approved', label: 'Approve once', kind: 'allow' },
    { id: 'approved_for_session', label: 'Approve for this session', kind: 'allowSession' },
    { id: 'abort', label: 'Decline / Abort', kind: 'deny' },
  ])
  assert.deepEqual(autoRun.log.responses, [
    { id: 'leg-cmd-0', result: { decision: 'approved' } },
    { id: 'leg-cmd-1', result: { decision: 'approved_for_session' } },
    { id: 'leg-cmd-2', result: { decision: 'abort' } },
  ])

  for (const permission of ['readonly', 'allow']) {
    let called = false
    const nonInteractive = await runScenario({
      spec: {
        requests: [{
          id: `leg-cmd-${permission}`,
          method: 'execCommandApproval',
          params: { command: ['ls'], cwd: '/workspace', reason: null },
        }],
      },
      permission,
      requestDecision: async () => {
        called = true
        return { status: 'answered', decision: { choice: 'approved' } }
      },
    })
    assert.equal(nonInteractive.result.status, 'completed')
    assert.equal(called, false)
    assert.deepEqual(nonInteractive.log.responses, [{ id: `leg-cmd-${permission}`, result: { decision: 'abort' } }])
  }
})

test('legacy applyPatchApproval and commandApproval bound oversized fields without leaking raw diffs', async () => {
  const hugeDiffMarker = 'HUGE_DIFF_SECRET_MARKER'
  const hugeDiff = '@@ -1 +1 @@\n+' + hugeDiffMarker + '\n+' + 'x'.repeat(20000)
  const fileChanges = {}
  for (let i = 0; i < 65; i += 1) {
    const key = i === 0 ? `src/${'a'.repeat(700)}.js` : `src/file-${i}.js`
    if (i === 0) fileChanges[key] = { type: 'update', unified_diff: hugeDiff }
    else if (i === 1) fileChanges[key] = { add: { content: 'hello world' } }
    else if (i === 2) fileChanges[key] = { update: { move_path: 'src/moved.js', unified_diff: '+a\n-b\n' } }
    else fileChanges[key] = { type: 'delete', content: 'old' }
  }
  const longArgv = Array.from({ length: 80 }, (_, i) => `arg-${i}-${'z'.repeat(400)}`)
  const seen = []
  const { result, log } = await runScenario({
    spec: {
      requests: [
        {
          id: 'patch-big',
          method: 'applyPatchApproval',
          params: {
            conversationId: 'c1',
            callId: 'k1',
            fileChanges,
            reason: 'r'.repeat(2000),
            grantRoot: '/root/' + 'p'.repeat(800),
          },
        },
        {
          id: 'cmd-big',
          method: 'item/commandExecution/requestApproval',
          params: {
            command: longArgv,
            reason: 'q'.repeat(2000),
            cwd: '/cwd/' + 'w'.repeat(800),
          },
        },
      ],
    },
    permission: 'auto',
    requestDecision: async (descriptor) => {
      seen.push(descriptor)
      return { status: 'answered', decision: { choice: descriptor.kind === 'legacyPatchApproval' ? 'approved' : 'accept' } }
    },
  })
  assert.equal(result.status, 'completed')
  assert.equal(seen.length, 2)

  const patch = seen[0]
  assert.equal(patch.kind, 'legacyPatchApproval')
  assert.equal(patch.title, 'Patch approval')
  assert.equal(patch.details.totalFiles, 65)
  assert.equal(patch.details.fileChanges.length, 50)
  assert.equal(patch.details.filesTruncated, true)
  assert.ok(patch.details.fileChanges[0].path.length <= 500)
  assert.ok(patch.details.fileChanges[0].path.endsWith('…'))
  assert.ok(patch.details.fileChanges[0].summary.includes('+2/-0'))
  assert.ok(patch.details.fileChanges[1].summary.includes('add (11 chars)'))
  assert.ok(patch.details.fileChanges[2].summary.includes('-> src/moved.js'))
  assert.equal(JSON.stringify(patch).includes(hugeDiffMarker), false)
  assert.ok(patch.details.reason.length <= 1000)
  assert.ok(patch.details.grantRoot.length <= 500)
  assert.ok(patch.summary.includes('65 files:'))
  assert.ok(patch.summary.includes('(+60 more)'))
  assert.ok(patch.summary.length <= 2000)

  const cmd = seen[1]
  assert.ok(cmd.details.command.length <= 4000)
  assert.ok(cmd.details.argv.length <= 60)
  assert.equal(cmd.details.argvTotal, 80)
  assert.ok(cmd.details.argv.every((a) => a.length <= 300))
  assert.ok(cmd.details.reason.length <= 1000)
  assert.ok(cmd.details.cwd.length <= 500)
  assert.deepEqual(log.responses, [
    { id: 'patch-big', result: { decision: 'approved' } },
    { id: 'cmd-big', result: { decision: 'accept' } },
  ])
})

test('readonly and allow modern approvals and legacy patch auto-reject without callback; auto without callback fails closed', async () => {
  for (const permission of ['readonly', 'allow']) {
    let called = false
    const res = await runScenario({
      spec: {
        requests: [
          { id: 'r1', method: 'item/commandExecution/requestApproval', params: { command: 'ls' } },
          { id: 'r2', method: 'item/fileChange/requestApproval', params: { reason: 'write' } },
          { id: 'r3', method: 'item/commandExecution/requestApproval', params: { command: 'ls', availableDecisions: ['cancel'] } },
          { id: 'r4', method: 'applyPatchApproval', params: { fileChanges: { 'a.txt': { type: 'delete' } } } },
        ],
      },
      permission,
      requestDecision: async () => {
        called = true
        return { status: 'answered', decision: { choice: 'accept' } }
      },
    })
    assert.equal(res.result.status, 'completed')
    assert.equal(called, false)
    assert.deepEqual(res.log.responses, [
      { id: 'r1', result: { decision: 'decline' } },
      { id: 'r2', result: { decision: 'decline' } },
      { id: 'r3', result: { decision: 'cancel' } },
      { id: 'r4', result: { decision: 'abort' } },
    ])
  }

  const noCb = await runScenario({
    spec: {
      requests: [
        { id: 'n1', method: 'item/commandExecution/requestApproval', params: { command: 'ls' } },
        { id: 'n2', method: 'execCommandApproval', params: { command: ['ls'] } },
      ],
    },
    permission: 'auto',
  })
  assert.equal(noCb.result.status, 'completed')
  assert.deepEqual(noCb.log.responses, [
    { id: 'n1', result: { decision: 'decline' } },
    { id: 'n2', result: { decision: 'abort' } },
  ])
})

test('approvals fail closed on cancelled, expired, unknown choice, malformed outcome, throw, and mutated options', async () => {
  const outcomes = [
    () => ({ status: 'cancelled', reason: 'stopped' }),
    () => ({ status: 'expired', reason: 'timeout' }),
    () => ({ status: 'answered', decision: { choice: 'approved_mcp_policy_amendment' } }),
    () => ({ status: 'answered', decision: { choice: 'acceptWithExecpolicyAmendment' } }),
    () => null,
    () => { throw new Error('boom') },
    (descriptor) => {
      descriptor.options.push({ id: 'accept', label: 'Injected', kind: 'allow' })
      return { status: 'answered', decision: { choice: 'accept' } }
    },
    () => ({ status: 'cancelled', reason: 'stopped' }),
  ]
  const requests = [
    { id: 'm1', method: 'item/commandExecution/requestApproval', params: { command: 'echo 1' } },
    { id: 'm2', method: 'item/fileChange/requestApproval', params: { reason: 'x' } },
    { id: 'm3', method: 'execCommandApproval', params: { command: ['echo'] } },
    { id: 'm4', method: 'item/commandExecution/requestApproval', params: { command: 'echo 2' } },
    { id: 'm5', method: 'item/commandExecution/requestApproval', params: { command: 'echo 3' } },
    { id: 'm6', method: 'item/commandExecution/requestApproval', params: { command: 'echo 4' } },
    { id: 'm7', method: 'item/commandExecution/requestApproval', params: { command: 'echo 5', availableDecisions: ['decline'] } },
    { id: 'm8', method: 'applyPatchApproval', params: { fileChanges: {} } },
  ]
  let idx = 0
  const { result, log } = await runScenario({
    spec: { requests },
    permission: 'auto',
    requestDecision: async (descriptor) => outcomes[idx++](descriptor),
  })
  assert.equal(result.status, 'completed')
  assert.deepEqual(log.responses, [
    { id: 'm1', result: { decision: 'cancel' } },
    { id: 'm2', result: { decision: 'cancel' } },
    { id: 'm3', result: { decision: 'abort' } },
    { id: 'm4', result: { decision: 'cancel' } },
    { id: 'm5', result: { decision: 'cancel' } },
    { id: 'm6', result: { decision: 'cancel' } },
    { id: 'm7', result: { decision: 'decline' } },
    { id: 'm8', result: { decision: 'abort' } },
  ])
})

test('requestUserInput waits in readonly, auto, and allow modes and preserves options, flags, and exact answers', async () => {
  const secretValue = 'sk-super-secret-token-999'
  const params = {
    threadId: 't1',
    turnId: 'u1',
    itemId: 'i1',
    isBlocking: true,
    autoResolutionMs: 30000,
    questions: [
      {
        id: 'env',
        header: 'Target environment',
        question: 'Which environment should be inspected?',
        isOther: true,
        isSecret: false,
        options: [
          { label: 'Staging', description: 'Pre-production' },
          { label: 'Production', description: 'Live traffic' },
        ],
      },
      {
        id: 'token',
        header: 'API Token',
        question: 'Provide the temporary read-only token',
        isOther: false,
        isSecret: true,
        options: null,
      },
      {
        id: 'note',
        header: 'Note',
        question: 'Any extra context?',
        isOther: false,
        isSecret: false,
        options: [],
      },
      { id: '', header: 'Invalid empty id', question: 'drop me' },
      { id: 'empty-text', header: '   ', question: '' },
    ],
  }

  for (const permission of ['readonly', 'auto', 'allow']) {
    const seen = []
    const { result, log } = await runScenario({
      spec: {
        requests: [{ id: `ask-${permission}`, method: 'item/tool/requestUserInput', params }],
      },
      permission,
      requestDecision: async (descriptor) => {
        seen.push(descriptor)
        return {
          status: 'answered',
          decision: {
            answers: {
              env: [permission === 'readonly' ? 'Staging' : 'Custom QA'],
              token: [secretValue],
              note: ['Check logs only'],
            },
          },
        }
      },
    })
    assert.equal(result.status, 'completed')
    assert.equal(seen.length, 1)
    const d = seen[0]
    assert.equal(d.harness, 'codex')
    assert.equal(d.kind, 'userInput')
    assert.equal(d.type, 'question')
    assert.equal(d.title, 'Codex needs your input')
    assert.ok(d.summary.includes('3 questions:'))
    assert.equal(d.details.questionCount, 3)
    assert.equal(d.details.isBlocking, true)
    assert.equal(d.details.autoResolutionMs, 30000)
    assert.equal(d.details.hasSecret, true)
    assert.deepEqual(d.options, [])
    assert.equal(d.questions.length, 3)
    assert.deepEqual(d.questions[0], {
      id: 'env',
      header: 'Target environment',
      question: 'Which environment should be inspected?',
      isOther: true,
      isSecret: false,
      options: [
        { label: 'Staging', description: 'Pre-production' },
        { label: 'Production', description: 'Live traffic' },
      ],
    })
    assert.equal(d.questions[1].isSecret, true)
    assert.equal(d.questions[1].isOther, false)
    assert.deepEqual(d.questions[1].options, [])
    assert.equal(JSON.stringify(d).includes(secretValue), false)

    assert.deepEqual(log.responses, [{
      id: `ask-${permission}`,
      result: {
        answers: {
          env: { answers: [permission === 'readonly' ? 'Staging' : 'Custom QA'] },
          token: { answers: [secretValue] },
          note: { answers: ['Check logs only'] },
        },
      },
    }])
  }
})

test('requestUserInput fails closed with JSON-RPC error on invalid/non-answered outcomes, missing callback, or empty questions', async () => {
  const validParams = {
    questions: [{ id: 'q1', header: 'Q1', question: 'Pick one', isOther: false, isSecret: false, options: null }],
  }
  const cases = [
    { name: 'cancelled', params: validParams, outcome: () => ({ status: 'cancelled', reason: 'stop' }) },
    { name: 'expired', params: validParams, outcome: () => ({ status: 'expired', reason: 'ttl' }) },
    { name: 'empty answers', params: validParams, outcome: () => ({ status: 'answered', decision: { answers: {} } }) },
    { name: 'unknown only', params: validParams, outcome: () => ({ status: 'answered', decision: { answers: { nope: ['x'] } } }) },
    { name: 'unknown extra key', params: validParams, outcome: () => ({ status: 'answered', decision: { answers: { q1: ['ok'], nope: ['x'] } } }) },
    { name: 'empty array', params: validParams, outcome: () => ({ status: 'answered', decision: { answers: { q1: [] } } }) },
    { name: 'blank answer', params: validParams, outcome: () => ({ status: 'answered', decision: { answers: { q1: ['   '] } } }) },
    {
      name: 'missing question',
      params: {
        questions: [
          { id: 'q1', header: 'Q1', question: 'First?' },
          { id: 'q2', header: 'Q2', question: 'Second?' },
        ],
      },
      outcome: () => ({ status: 'answered', decision: { answers: { q1: ['ok'] } } }),
    },
    { name: 'non-array answer', params: validParams, outcome: () => ({ status: 'answered', decision: { answers: { q1: 'yes' } } }) },
    { name: 'non-string item', params: validParams, outcome: () => ({ status: 'answered', decision: { answers: { q1: [123] } } }) },
    { name: 'malformed outcome', params: validParams, outcome: () => 'bad' },
    { name: 'callback throws secret', params: validParams, outcome: () => { throw new Error('LEAK_ME_NOT') } },
    { name: 'no callback', params: validParams, outcome: undefined },
    { name: 'empty questions', params: { questions: [{ id: '', question: '' }] }, outcome: () => ({ status: 'answered', decision: { answers: { q1: ['x'] } } }) },
  ]
  for (const item of cases) {
    const { result, error, log } = await runScenario({
      spec: {
        requests: [{ id: `err-${item.name}`, method: 'item/tool/requestUserInput', params: item.params }],
        failOnError: true,
      },
      permission: 'allow',
      requestDecision: item.outcome ? async () => item.outcome() : undefined,
    })
    assert.equal(result, null, item.name)
    assert.ok(error instanceof LaunchFailure && error.code === 'turnFailed', item.name)
    assert.equal(log.responses.length, 1, item.name)
    assert.equal(log.responses[0].result, undefined, item.name)
    assert.equal(log.responses[0].error.code, -32603, item.name)
    assert.equal(log.responses[0].error.message.includes('LEAK_ME_NOT'), false, item.name)
  }
})

test('requestUserInput keeps 256-char ids, skips 257-char ids, and truncates option labels to 300', async () => {
  const maxId = 'q'.repeat(256)
  const overId = 'z'.repeat(257)
  const longLabel = 'L'.repeat(400)
  let seen = null
  const { result, log } = await runScenario({
    spec: {
      requests: [{
        id: 'ask-bounds',
        method: 'item/tool/requestUserInput',
        params: {
          questions: [
            { id: overId, header: 'Too long', question: 'Drop this question', options: null },
            {
              id: maxId,
              header: 'Keep me',
              question: 'Pick a value',
              isOther: false,
              isSecret: false,
              options: [{ label: longLabel, description: 'Long label option' }],
            },
          ],
        },
      }],
    },
    permission: 'readonly',
    requestDecision: async (descriptor) => {
      seen = descriptor
      return { status: 'answered', decision: { answers: { [maxId]: ['Choice'] } } }
    },
  })
  assert.equal(result.status, 'completed')
  assert.deepEqual(seen.questions.map((question) => question.id), [maxId])
  assert.equal(seen.questions[0].options[0].label.length, 300)
  assert.deepEqual(log.responses, [{
    id: 'ask-bounds',
    result: { answers: { [maxId]: { answers: ['Choice'] } } },
  }])
})

test('permissions requestApproval and mcpServer elicitation auto-handle fail-closed without calling requestDecision', async () => {
  let called = false
  const { result, log } = await runScenario({
    spec: {
      requests: [
        {
          id: 'perm-1',
          method: 'item/permissions/requestApproval',
          params: {
            permissions: { network: { enabled: true }, fileSystem: { write: ['/etc'] } },
            scope: 'session',
          },
        },
        {
          id: 'elicit-1',
          method: 'mcpServer/elicitation/request',
          params: { serverName: 'demo', message: 'Enter creds' },
        },
      ],
    },
    permission: 'allow',
    requestDecision: async () => {
      called = true
      return { status: 'answered', decision: { choice: 'accept' } }
    },
  })
  assert.equal(result.status, 'completed')
  assert.equal(called, false)
  assert.deepEqual(log.responses, [
    { id: 'perm-1', result: { permissions: {}, scope: 'turn' } },
    { id: 'elicit-1', result: { action: 'decline', content: null, _meta: null } },
  ])
})

test('unknown server request returns -32601 without calling requestDecision', async () => {
  let called = false
  const { result, error, log } = await runScenario({
    spec: {
      requests: [{ id: 'unk-1', method: 'codex/doesNotExist', params: {} }],
      failOnError: true,
    },
    permission: 'allow',
    requestDecision: async () => {
      called = true
      return { status: 'answered', decision: { choice: 'accept' } }
    },
  })
  assert.equal(result, null)
  assert.ok(error instanceof LaunchFailure && error.code === 'turnFailed')
  assert.equal(called, false)
  assert.equal(log.responses[0].error.code, -32601)
  assert.ok(log.responses[0].error.message.includes('unsupported server request'))
})

test('aborting signal while awaiting requestDecision rejects as cancelled, disposes child, and emits no unhandledRejection', async () => {
  const unhandled = []
  const onUnhandled = (reason) => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)
  try {
    for (const req of [
      { id: 'hang-1', method: 'item/commandExecution/requestApproval', params: { command: 'sleep 999' } },
      { id: 'hang-2', method: 'item/tool/requestUserInput', params: { questions: [{ id: 'q', header: 'Q', question: 'Wait?' }] } },
    ]) {
      const controller = new AbortController()
      let rejectPending = null
      const { result, error, markers } = await runScenario({
        spec: { requests: [req] },
        permission: 'auto',
        signal: controller.signal,
        requestDecision: () => new Promise((_, reject) => {
          rejectPending = reject
          setTimeout(() => controller.abort('user-stop'), 30)
        }),
      })
      assert.equal(result, null)
      assert.ok(error instanceof LaunchFailure && error.code === 'cancelled')
      assert.ok(markers.some((line) => line.startsWith('start:')))
      assert.ok(markers.some((line) => line.startsWith('exit:')))

      // Late rejection after dispose must be consumed cleanly.
      rejectPending?.(new Error('late reject'))
    }
    await sleep(30)
    assert.deepEqual(unhandled, [])
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
})

test('normal readonly, auto, and allow runs without server requests complete without calling requestDecision', async () => {
  for (const permission of ['readonly', 'auto', 'allow']) {
    let called = false
    const { result, error } = await runScenario({
      spec: { requests: [], completeText: `OK:${permission}` },
      permission,
      requestDecision: async () => {
        called = true
        return { status: 'answered', decision: { choice: 'accept' } }
      },
    })
    assert.equal(error, null)
    assert.deepEqual(result, { status: 'completed', finalText: `OK:${permission}` })
    assert.equal(called, false)
  }
})
