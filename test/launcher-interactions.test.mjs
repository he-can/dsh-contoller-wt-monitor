import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { Launcher, LaunchError } from '../lib/launcher.js'
import { InteractionError } from '../lib/interactions.js'
import { LaunchFailure } from '../lib/failure.js'

const WORK = path.join('C:', 'work-interactions')
const flush = () => new Promise((resolve) => setImmediate(resolve))

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function createScriptedRunner(onInvoke = null) {
  const calls = []
  const runner = (options) => {
    const entry = deferred()
    const call = { options, ...entry }
    calls.push(call)
    if (onInvoke) onInvoke(options, call, calls.length)
    return entry.promise
  }
  return { runner, calls }
}

const liveOptions = {
  antigravity: {
    source: 'live',
    defaultModel: 'gemini-4-neon',
    defaultEffort: 'high',
    models: [{ id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: [{ id: 'high' }], defaultEffort: 'high' }],
  },
  codex: {
    source: 'live',
    defaultModel: 'gpt-x',
    defaultEffort: 'high',
    models: [{ id: 'gpt-x', name: 'gpt-x', efforts: [{ id: 'high' }], defaultEffort: 'high' }],
  },
}

const unusedRunner = async () => { throw new Error('unexpected runner call') }

function createLauncher({ codex, antigravity, config = {}, now, timers } = {}) {
  let tick = 100000
  return new Launcher({
    monitor: { sessionCwd: () => WORK, snapshot: () => ({ runs: [] }) },
    config: { launchTimeoutMs: 60000, lookbackHours: 0.1, ...config },
    now: now || (() => { tick += 10; return tick }),
    probe: {
      antigravity: async () => liveOptions.antigravity,
      codex: async () => liveOptions.codex,
    },
    runners: {
      codex: codex || unusedRunner,
      antigravity: antigravity || unusedRunner,
    },
    ...(timers ? { timers } : {}),
  })
}

function startRun(launcher, harness, prompt = 'task', extra = {}) {
  return launcher.startBackground({
    sessionId: 'sess',
    harness,
    model: harness === 'codex' ? 'gpt-x' : 'gemini-4-neon',
    effort: 'high',
    permission: 'readonly',
    prompt,
    ...extra,
  }, { cwd: WORK })
}

function approvalDescriptor(harness, title = 'Run command') {
  return {
    harness,
    kind: 'permission',
    type: 'approval',
    title,
    summary: 'Allow running npm test',
    details: { command: 'npm test', nested: { ok: true } },
    options: [
      { id: 'allow', label: 'Allow once', kind: 'allow_once' },
      { id: 'deny', label: 'Deny', kind: 'reject_once' },
    ],
  }
}

function questionDescriptor(harness, title = 'Need input') {
  return {
    harness,
    kind: 'userInput',
    type: 'question',
    title,
    summary: 'Provide environment',
    questions: [
      {
        id: 'env',
        header: 'Environment',
        question: 'Which environment?',
        options: [{ label: 'staging', description: 'Staging' }, { label: 'prod', description: 'Prod' }],
      },
      {
        id: 'token',
        header: 'Token',
        question: 'API token?',
        isOther: true,
        isSecret: true,
      },
    ],
  }
}

const isLaunchError = (status, code) => (error) => (
  error instanceof LaunchError && error.status === status && error.code === code
)

const isInteractionError = (code) => (error) => (
  error instanceof InteractionError && error.code === code
)

test('1: both harnesses receive requestDecision; open/list/get/answer completes run and preserves safe history', async () => {
  const agy = createScriptedRunner()
  const codex = createScriptedRunner()
  const launcher = createLauncher({ antigravity: agy.runner, codex: codex.runner })
  try {
    const agyRun = startRun(launcher, 'antigravity', 'agy task')
    assert.equal(typeof agy.calls[0].options.requestDecision, 'function')
    assert.deepEqual(launcher.listRequests(agyRun.id, 'sess'), [])

    const updatedBefore = agyRun.updatedAt
    const outcomePromise = agy.calls[0].options.requestDecision({
      ...approvalDescriptor('antigravity', 'Approve edit'),
      raw: { secret: 'must-not-leak' },
    })
    assert.ok(agyRun.updatedAt > updatedBefore)
    assert.equal(agyRun.lastActivityAt, agyRun.updatedAt)

    const listed = launcher.listRequests(agyRun.id, 'sess')
    assert.equal(listed.length, 1)
    const pending = listed[0]
    assert.equal(pending.runId, agyRun.id)
    assert.equal(pending.harness, 'antigravity')
    assert.equal(pending.type, 'approval')
    assert.equal(pending.kind, 'permission')
    assert.equal(pending.title, 'Approve edit')
    assert.equal(pending.status, 'pending')
    assert.equal(pending.options.length, 2)
    assert.equal('sessionId' in pending, false)
    assert.equal('resolve' in pending, false)
    assert.equal('raw' in pending, false)

    // Mutating returned view must not leak into broker state.
    pending.options[0].label = 'TAMPERED'
    const fetched = launcher.getRequest(agyRun.id, 'sess', pending.requestId)
    assert.equal(fetched.options[0].label, 'Allow once')

    const answered = launcher.answerRequest(agyRun.id, 'sess', pending.requestId, { choice: 'allow' })
    assert.equal(answered.status, 'answered')
    assert.deepEqual(answered.decision, { choice: 'allow' })
    assert.deepEqual(await outcomePromise, { status: 'answered', decision: { choice: 'allow' } })

    agy.calls[0].resolve({ stopReason: 'end_turn', finalText: 'agy done' })
    await agyRun.promise
    assert.equal(agyRun.status, 'done')
    const afterDone = launcher.listRequests(agyRun.id, 'sess')
    assert.equal(afterDone.length, 1)
    assert.equal(afterDone[0].status, 'answered')

    // Codex question descriptor with secret redaction on stored view.
    const codexRun = startRun(launcher, 'codex', 'codex task')
    assert.equal(typeof codex.calls[0].options.requestDecision, 'function')
    const qOutcome = codex.calls[0].options.requestDecision(questionDescriptor('codex'))
    const [qReq] = launcher.listRequests(codexRun.id, 'sess')
    assert.equal(qReq.type, 'question')
    const qAnswered = launcher.answerRequest(codexRun.id, 'sess', qReq.requestId, {
      answers: { env: ['staging'], token: ['s3cr3t'] },
    })
    assert.deepEqual(qAnswered.decision, { answers: { env: ['staging'], token: ['[REDACTED]'] } })
    assert.deepEqual(await qOutcome, {
      status: 'answered',
      decision: { answers: { env: ['staging'], token: ['s3cr3t'] } },
    })
    codex.calls[0].resolve({ status: 'completed', finalText: 'codex done' })
    await codexRun.promise
    assert.equal(codexRun.status, 'done')
  } finally {
    launcher.stop()
  }
})

test('2: invalid decision keeps request pending for retry and duplicate answer throws alreadyAnswered', async () => {
  const agy = createScriptedRunner()
  const launcher = createLauncher({ antigravity: agy.runner })
  try {
    const run = startRun(launcher, 'antigravity')
    const outcome = agy.calls[0].options.requestDecision(approvalDescriptor('antigravity'))
    const [req] = launcher.listRequests(run.id, 'sess')
    const revBefore = launcher.revision

    for (const bad of [{ choice: 'nope' }, { choice: 'allow', extra: 1 }, {}, null, { choice: '' }]) {
      assert.throws(
        () => launcher.answerRequest(run.id, 'sess', req.requestId, bad),
        isInteractionError('invalidDecision'),
      )
    }
    assert.equal(launcher.revision, revBefore)
    assert.equal(launcher.getRequest(run.id, 'sess', req.requestId).status, 'pending')

    const ok = launcher.answerRequest(run.id, 'sess', req.requestId, { choice: 'deny' })
    assert.equal(ok.status, 'answered')
    assert.deepEqual(await outcome, { status: 'answered', decision: { choice: 'deny' } })

    assert.throws(
      () => launcher.answerRequest(run.id, 'sess', req.requestId, { choice: 'allow' }),
      isInteractionError('alreadyAnswered'),
    )
    agy.calls[0].resolve({ stopReason: 'end_turn', finalText: 'done' })
    await run.promise
  } finally {
    launcher.stop()
  }
})

test('3: ownership and cross-run isolation throw notFound without leaking', async () => {
  const agy = createScriptedRunner()
  const launcher = createLauncher({ antigravity: agy.runner })
  try {
    const runA = startRun(launcher, 'antigravity', 'A', { sessionId: 'sess-a' })
    const runB = startRun(launcher, 'antigravity', 'B', { sessionId: 'sess-a' })
    const outcomeB = agy.calls[1].options.requestDecision(approvalDescriptor('antigravity', 'Only B'))
    const [reqB] = launcher.listRequests(runB.id, 'sess-a')

    // Unknown runId.
    assert.throws(() => launcher.listRequests('missing', 'sess-a'), isLaunchError(404, 'notFound'))
    assert.throws(() => launcher.getRequest('missing', 'sess-a', reqB.requestId), isLaunchError(404, 'notFound'))
    assert.throws(() => launcher.answerRequest('missing', 'sess-a', reqB.requestId, { choice: 'allow' }), isLaunchError(404, 'notFound'))

    // Wrong sessionId.
    assert.throws(() => launcher.listRequests(runB.id, 'sess-other'), isLaunchError(404, 'notFound'))
    assert.throws(() => launcher.getRequest(runB.id, 'sess-other', reqB.requestId), isLaunchError(404, 'notFound'))
    assert.throws(() => launcher.answerRequest(runB.id, 'sess-other', reqB.requestId, { choice: 'allow' }), isLaunchError(404, 'notFound'))

    // Cross-run requestId within the same session.
    assert.throws(() => launcher.getRequest(runA.id, 'sess-a', reqB.requestId), isInteractionError('notFound'))
    assert.throws(() => launcher.answerRequest(runA.id, 'sess-a', reqB.requestId, { choice: 'allow' }), isInteractionError('notFound'))
    assert.throws(() => launcher.getRequest(runB.id, 'sess-a', 'unknown-req'), isInteractionError('notFound'))

    // Run B remains untouched and pending.
    assert.equal(launcher.getRequest(runB.id, 'sess-a', reqB.requestId).status, 'pending')
    launcher.answerRequest(runB.id, 'sess-a', reqB.requestId, { choice: 'allow' })
    await outcomeB
    agy.calls[0].resolve({ finalText: 'a' })
    agy.calls[1].resolve({ finalText: 'b' })
    await Promise.all([runA.promise, runB.promise])
  } finally {
    launcher.stop()
  }
})

test('4: harness mismatch and malformed descriptors fail closed without registering or leaking raw data', async () => {
  const agy = createScriptedRunner()
  const launcher = createLauncher({ antigravity: agy.runner })
  try {
    const run = startRun(launcher, 'antigravity')
    const cb = agy.calls[0].options.requestDecision
    const revBefore = launcher.revision
    const throwingGetter = {
      get harness() { throw new Error('TOP_SECRET_GETTER_DATA') },
    }
    const invalidCases = [
      approvalDescriptor('codex', 'Wrong harness'),
      { ...approvalDescriptor('antigravity'), harness: undefined },
      null,
      undefined,
      'string',
      [],
      { ...approvalDescriptor('antigravity'), options: [], summary: 'TOP_SECRET_SUMMARY' },
      { ...approvalDescriptor('antigravity'), type: 'bogus' },
      throwingGetter,
    ]
    for (const descriptor of invalidCases) {
      const outcome = await cb(descriptor)
      assert.deepEqual(outcome, { status: 'cancelled', reason: 'invalidRequest' })
    }
    assert.deepEqual(launcher.listRequests(run.id, 'sess'), [])
    assert.equal(launcher.revision, revBefore)
    for (const line of launcher.diagnostics) {
      assert.equal(line.includes('TOP_SECRET'), false, 'diagnostics must not leak raw descriptor payload')
    }
    agy.calls[0].resolve({ finalText: 'ok' })
    await run.promise
    assert.equal(run.status, 'done')
  } finally {
    launcher.stop()
  }
})

test('5: runtime timeout settles pending interaction to expired/timeout and unblocks runner without abort listener', async () => {
  let capturedOutcome = null
  const launcher = createLauncher({
    antigravity: async (options) => {
      // Deliberately does NOT listen to options.signal.
      capturedOutcome = await options.requestDecision(approvalDescriptor('antigravity', 'Will timeout'))
      return { stopReason: 'end_turn', finalText: 'returned after timeout' }
    },
  })
  launcher.config.launchTimeoutMs = 50
  try {
    const run = startRun(launcher, 'antigravity')
    const settled = await run.promise
    assert.equal(settled.status, 'failed')
    assert.equal(settled.errorCode, 'timeout')
    assert.equal(run.timer, null)
    assert.deepEqual(capturedOutcome, { status: 'expired', reason: 'timeout' })

    const [req] = launcher.listRequests(run.id, 'sess')
    assert.equal(req.status, 'expired')
    assert.equal(req.reason, 'timeout')
    assert.throws(
      () => launcher.answerRequest(run.id, 'sess', req.requestId, { choice: 'allow' }),
      isInteractionError('expired'),
    )
  } finally {
    launcher.stop()
  }
})

test('6: stopRun and cancel settle pending interactions to cancelled/cancelled synchronously and reject late answers', async () => {
  const agy = createScriptedRunner()
  const codex = createScriptedRunner()
  const launcher = createLauncher({ antigravity: agy.runner, codex: codex.runner })
  try {
    const agyRun = startRun(launcher, 'antigravity')
    const agyOutcome = agy.calls[0].options.requestDecision(approvalDescriptor('antigravity'))
    const [agyReq] = launcher.listRequests(agyRun.id, 'sess')

    const stopped = launcher.stopRun(agyRun.id, 'sess')
    assert.equal(stopped.status, 'failed')
    assert.equal(stopped.errorCode, 'cancelled')
    assert.equal(launcher.getRequest(agyRun.id, 'sess', agyReq.requestId).status, 'cancelled')
    assert.equal(launcher.getRequest(agyRun.id, 'sess', agyReq.requestId).reason, 'cancelled')
    assert.deepEqual(await agyOutcome, { status: 'cancelled', reason: 'cancelled' })
    assert.throws(
      () => launcher.answerRequest(agyRun.id, 'sess', agyReq.requestId, { choice: 'allow' }),
      isInteractionError('cancelled'),
    )
    assert.deepEqual(
      await agy.calls[0].options.requestDecision(approvalDescriptor('antigravity', 'Late')),
      { status: 'cancelled', reason: 'cancelled' },
    )
    agy.calls[0].resolve({ finalText: 'ignored' })
    await agyRun.promise

    const codexRun = startRun(launcher, 'codex')
    const codexOutcome = codex.calls[0].options.requestDecision(approvalDescriptor('codex'))
    const [codexReq] = launcher.listRequests(codexRun.id, 'sess')
    launcher.cancel(codexRun.id, 'sess')
    assert.equal(launcher.getRequest(codexRun.id, 'sess', codexReq.requestId).status, 'cancelled')
    assert.deepEqual(await codexOutcome, { status: 'cancelled', reason: 'cancelled' })
    codex.calls[0].resolve({ finalText: 'ignored' })
    await codexRun.promise
  } finally {
    launcher.stop()
  }
})

test('7: caller signal abort in runAndWait unblocks pending requestDecision with cancelled/cancelled', async () => {
  let capturedOutcome = null
  const ac = new AbortController()
  const launcher = createLauncher({
    codex: async (options) => {
      const p = options.requestDecision(approvalDescriptor('codex'))
      setImmediate(() => ac.abort())
      capturedOutcome = await p
      return { status: 'completed', finalText: 'done' }
    },
  })
  try {
    const settled = await launcher.runAndWait({
      sessionId: 'sess',
      harness: 'codex',
      model: 'gpt-x',
      effort: 'high',
      permission: 'readonly',
      prompt: 'abort me',
    }, { cwd: WORK, signal: ac.signal })
    assert.equal(settled.status, 'failed')
    assert.equal(settled.errorCode, 'cancelled')
    assert.deepEqual(capturedOutcome, { status: 'cancelled', reason: 'cancelled' })
  } finally {
    launcher.stop()
  }
})

test('8: runner failures map pending interactions to expired/<code|failed> and cancelled stays cancelled', async () => {
  const cases = [
    { harness: 'antigravity', err: new LaunchFailure('protocol', 'bad frame'), runCode: 'protocol', status: 'expired', reason: 'protocol' },
    { harness: 'codex', err: new LaunchFailure('spawn', 'ENOENT'), runCode: 'spawn', status: 'expired', reason: 'spawn' },
    { harness: 'codex', err: new Error('unexpected crash'), runCode: 'unknown', status: 'expired', reason: 'failed' },
    { harness: 'antigravity', err: new LaunchFailure('cancelled', 'peer'), runCode: 'cancelled', status: 'cancelled', reason: 'cancelled' },
  ]
  for (const item of cases) {
    const runner = createScriptedRunner()
    const launcher = createLauncher({ [item.harness]: runner.runner })
    try {
      const run = startRun(launcher, item.harness)
      const outcome = runner.calls[0].options.requestDecision(approvalDescriptor(item.harness))
      const [req] = launcher.listRequests(run.id, 'sess')
      runner.calls[0].reject(item.err)
      await run.promise
      assert.equal(run.status, 'failed')
      assert.equal(run.errorCode, item.runCode)
      assert.deepEqual(await outcome, { status: item.status, reason: item.reason })
      const view = launcher.getRequest(run.id, 'sess', req.requestId)
      assert.equal(view.status, item.status)
      assert.equal(view.reason, item.reason)
      assert.throws(
        () => launcher.answerRequest(run.id, 'sess', req.requestId, { choice: 'allow' }),
        isInteractionError(item.status),
      )
    } finally {
      launcher.stop()
    }
  }
})

test('9: normal done with un-awaited pending interaction expires it with roundEnded', async () => {
  const codex = createScriptedRunner()
  const launcher = createLauncher({ codex: codex.runner })
  try {
    const run = startRun(launcher, 'codex')
    const cb = codex.calls[0].options.requestDecision
    const outcome = cb(approvalDescriptor('codex', 'Forgotten'))
    const [req] = launcher.listRequests(run.id, 'sess')
    codex.calls[0].resolve({ status: 'completed', finalText: 'all good' })
    await run.promise
    assert.equal(run.status, 'done')
    assert.deepEqual(await outcome, { status: 'expired', reason: 'roundEnded' })
    const view = launcher.getRequest(run.id, 'sess', req.requestId)
    assert.equal(view.status, 'expired')
    assert.equal(view.reason, 'roundEnded')
    assert.throws(
      () => launcher.answerRequest(run.id, 'sess', req.requestId, { choice: 'allow' }),
      isInteractionError('expired'),
    )
    assert.deepEqual(await cb(approvalDescriptor('codex', 'After done')), { status: 'expired', reason: 'roundEnded' })
  } finally {
    launcher.stop()
  }
})

test('10: launcher.stop() cancels pending with shutdown, blocks answerRequest, keeps history, and is idempotent', async () => {
  const agy = createScriptedRunner()
  const launcher = createLauncher({ antigravity: agy.runner })
  const doneRun = startRun(launcher, 'antigravity', 'done first')
  const doneOutcome = agy.calls[0].options.requestDecision(approvalDescriptor('antigravity', 'Done req'))
  const [doneReq] = launcher.listRequests(doneRun.id, 'sess')
  launcher.answerRequest(doneRun.id, 'sess', doneReq.requestId, { choice: 'allow' })
  await doneOutcome
  agy.calls[0].resolve({ finalText: 'done' })
  await doneRun.promise

  const liveRun = startRun(launcher, 'antigravity', 'still live')
  const liveOutcome = agy.calls[1].options.requestDecision(approvalDescriptor('antigravity', 'Live req'))
  const [liveReq] = launcher.listRequests(liveRun.id, 'sess')

  launcher.stop()
  assert.equal(liveRun.status, 'failed')
  assert.equal(liveRun.errorCode, 'cancelled')
  assert.deepEqual(await liveOutcome, { status: 'cancelled', reason: 'shutdown' })
  assert.equal(launcher.getRequest(liveRun.id, 'sess', liveReq.requestId).status, 'cancelled')
  assert.equal(launcher.getRequest(liveRun.id, 'sess', liveReq.requestId).reason, 'shutdown')
  assert.equal(launcher.getRequest(doneRun.id, 'sess', doneReq.requestId).status, 'answered')
  assert.throws(
    () => launcher.answerRequest(liveRun.id, 'sess', liveReq.requestId, { choice: 'allow' }),
    isLaunchError(503, 'unavailable'),
  )

  const revAfterStop = launcher.revision
  launcher.stop()
  assert.equal(launcher.revision, revAfterStop)
  agy.calls[1].resolve({ finalText: 'late' })
  await liveRun.promise
})

test('11: watchdog autoStopForWarningTimeout expires pending interaction with warningTimeout', async () => {
  let clock = 100000
  const agy = createScriptedRunner()
  const launcher = createLauncher({
    antigravity: agy.runner,
    now: () => clock,
  })
  launcher.config.stallWarnAfterMs = 10000
  try {
    const run = startRun(launcher, 'antigravity')
    const outcome = agy.calls[0].options.requestDecision(approvalDescriptor('antigravity'))
    const [req] = launcher.listRequests(run.id, 'sess')
    // Unobservable stall threshold is 2x stallWarnAfterMs.
    clock += 25000
    launcher.autoStopForWarningTimeout(run)
    assert.equal(run.status, 'failed')
    assert.equal(run.errorCode, 'warningTimeout')
    assert.deepEqual(await outcome, { status: 'expired', reason: 'warningTimeout' })
    const view = launcher.getRequest(run.id, 'sess', req.requestId)
    assert.equal(view.status, 'expired')
    assert.equal(view.reason, 'warningTimeout')
    agy.calls[0].resolve({ finalText: 'late' })
    await run.promise
  } finally {
    launcher.stop()
  }
})

test('12: queued steer next round keeps run.generation, increments interactionGeneration, and isolates stale callbacks', async () => {
  const agy = createScriptedRunner()
  const launcher = createLauncher({ antigravity: agy.runner })
  try {
    const run = startRun(launcher, 'antigravity', 'round 1')
    agy.calls[0].options.onStart('conv-iso-1')
    const cb1 = agy.calls[0].options.requestDecision
    const p1 = cb1(approvalDescriptor('antigravity', 'Round 1 req'))
    const [r1] = launcher.listRequests(run.id, 'sess')
    assert.equal(run.generation, 1)
    assert.equal(run.interactionGeneration, 1)

    assert.deepEqual(await launcher.steerRun(run.id, 'sess', 'round 2'), { delivery: 'queued' })
    agy.calls[0].resolve({ stopReason: 'end_turn', finalText: 'r1 done' })
    await flush()

    assert.equal(agy.calls.length, 2)
    assert.equal(run.generation, 1)
    assert.equal(run.interactionGeneration, 2)
    assert.deepEqual(await p1, { status: 'expired', reason: 'roundEnded' })
    assert.equal(launcher.getRequest(run.id, 'sess', r1.requestId).status, 'expired')

    // Stale round 1 callback must fail closed without entering broker.
    assert.deepEqual(await cb1(approvalDescriptor('antigravity', 'Stale r1')), { status: 'expired', reason: 'staleRound' })
    assert.equal(launcher.listRequests(run.id, 'sess').length, 1)

    // Round 2 opens a distinct requestId.
    const p2 = agy.calls[1].options.requestDecision(approvalDescriptor('antigravity', 'Round 2 req'))
    const list = launcher.listRequests(run.id, 'sess')
    assert.equal(list.length, 2)
    const r2 = list[1]
    assert.notEqual(r2.requestId, r1.requestId)
    assert.equal(r2.status, 'pending')

    assert.throws(
      () => launcher.answerRequest(run.id, 'sess', r1.requestId, { choice: 'allow' }),
      isInteractionError('expired'),
    )
    launcher.answerRequest(run.id, 'sess', r2.requestId, { choice: 'allow' })
    assert.deepEqual(await p2, { status: 'answered', decision: { choice: 'allow' } })

    agy.calls[1].resolve({ stopReason: 'end_turn', finalText: 'r2 done' })
    await run.promise
    assert.equal(run.status, 'done')
    assert.deepEqual(
      launcher.listRequests(run.id, 'sess').map((item) => [item.title, item.status]),
      [['Round 1 req', 'expired'], ['Round 2 req', 'answered']],
    )
  } finally {
    launcher.stop()
  }
})

test('13: explicit continueRun after cancel isolates generations, preserves history, and blocks stale callbacks', async () => {
  const codex = createScriptedRunner()
  const launcher = createLauncher({ codex: codex.runner })
  try {
    const run = startRun(launcher, 'codex', 'turn 1')
    codex.calls[0].options.onStart('thread-iso-1')
    const cb1 = codex.calls[0].options.requestDecision
    const p1 = cb1(approvalDescriptor('codex', 'Turn 1 req'))
    const [r1] = launcher.listRequests(run.id, 'sess')

    launcher.cancel(run.id, 'sess')
    assert.deepEqual(await p1, { status: 'cancelled', reason: 'cancelled' })

    const continued = launcher.continueRun(run.id, 'sess', 'turn 2')
    assert.equal(continued, run)
    assert.equal(run.generation, 2)
    // Stale callback even before previousRound exits is rejected as staleRound.
    assert.deepEqual(await cb1(approvalDescriptor('codex', 'Late while exiting')), { status: 'expired', reason: 'staleRound' })

    codex.calls[0].resolve({ status: 'completed', finalText: 'aborted' })
    await flush()
    assert.equal(codex.calls.length, 2)
    assert.equal(run.interactionGeneration, 2)
    assert.deepEqual(await cb1(approvalDescriptor('codex', 'Late after start')), { status: 'expired', reason: 'staleRound' })

    const p2 = codex.calls[1].options.requestDecision(approvalDescriptor('codex', 'Turn 2 req'))
    const list = launcher.listRequests(run.id, 'sess')
    assert.equal(list.length, 2)
    const r2 = list[1]
    assert.notEqual(r2.requestId, r1.requestId)
    assert.throws(
      () => launcher.answerRequest(run.id, 'sess', r1.requestId, { choice: 'allow' }),
      isInteractionError('cancelled'),
    )
    launcher.answerRequest(run.id, 'sess', r2.requestId, { choice: 'deny' })
    assert.deepEqual(await p2, { status: 'answered', decision: { choice: 'deny' } })

    codex.calls[1].resolve({ status: 'completed', finalText: 'turn 2 done' })
    await run.promise
    assert.equal(run.status, 'done')
    assert.deepEqual(
      launcher.listRequests(run.id, 'sess').map((item) => [item.title, item.status]),
      [['Turn 1 req', 'cancelled'], ['Turn 2 req', 'answered']],
    )
  } finally {
    launcher.stop()
  }
})

test('14: answered requests across queued round and continueRun keep full history', async () => {
  const agy = createScriptedRunner()
  const launcher = createLauncher({ antigravity: agy.runner })
  try {
    const run = startRun(launcher, 'antigravity', 't1')
    agy.calls[0].options.onStart('conv-hist')
    const p1 = agy.calls[0].options.requestDecision(approvalDescriptor('antigravity', 'Q1'))
    const [r1] = launcher.listRequests(run.id, 'sess')
    launcher.answerRequest(run.id, 'sess', r1.requestId, { choice: 'allow' })
    await p1
    await launcher.steerRun(run.id, 'sess', 't2')
    agy.calls[0].resolve({ finalText: 'd1' })
    await flush()

    const p2 = agy.calls[1].options.requestDecision(approvalDescriptor('antigravity', 'Q2'))
    const r2 = launcher.listRequests(run.id, 'sess')[1]
    launcher.answerRequest(run.id, 'sess', r2.requestId, { choice: 'deny' })
    await p2
    agy.calls[1].resolve({ finalText: 'd2' })
    await run.promise
    assert.equal(run.status, 'done')

    launcher.continueRun(run.id, 'sess', 't3')
    await flush()
    const p3 = agy.calls[2].options.requestDecision(approvalDescriptor('antigravity', 'Q3'))
    const r3 = launcher.listRequests(run.id, 'sess')[2]
    launcher.answerRequest(run.id, 'sess', r3.requestId, { choice: 'allow' })
    await p3
    agy.calls[2].resolve({ finalText: 'd3' })
    await run.promise

    const all = launcher.listRequests(run.id, 'sess')
    assert.equal(new Set(all.map((item) => item.requestId)).size, 3)
    assert.deepEqual(
      all.map((item) => [item.title, item.status, item.decision.choice]),
      [['Q1', 'answered', 'allow'], ['Q2', 'answered', 'deny'], ['Q3', 'answered', 'allow']],
    )
    assert.equal(run.generation, 2)
    assert.equal(run.interactionGeneration, 3)
  } finally {
    launcher.stop()
  }
})

test('15: prune() drops evicted run interactions from broker memory', async () => {
  let clock = 1000000
  const agy = createScriptedRunner()
  const launcher = createLauncher({ antigravity: agy.runner, now: () => clock })
  try {
    const run1 = startRun(launcher, 'antigravity', 'old')
    const p1 = agy.calls[0].options.requestDecision(approvalDescriptor('antigravity', 'Old req'))
    const [r1] = launcher.listRequests(run1.id, 'sess')
    launcher.answerRequest(run1.id, 'sess', r1.requestId, { choice: 'allow' })
    await p1
    agy.calls[0].resolve({ finalText: 'old done' })
    await run1.promise

    clock += 10000
    const run2 = startRun(launcher, 'antigravity', 'new')
    const p2 = agy.calls[1].options.requestDecision(approvalDescriptor('antigravity', 'New req'))
    const [r2] = launcher.listRequests(run2.id, 'sess')
    launcher.answerRequest(run2.id, 'sess', r2.requestId, { choice: 'allow' })
    await p2
    agy.calls[1].resolve({ finalText: 'new done' })
    await run2.promise

    assert.equal(launcher.interactions.size, 2)
    clock = run1.updatedAt + 3600001
    launcher.prune()
    assert.equal(launcher.runs.has(run1.id), false)
    assert.equal(launcher.runs.has(run2.id), true)
    assert.equal(launcher.interactions.size, 1)
    assert.throws(() => launcher.listRequests(run1.id, 'sess'), isLaunchError(404, 'notFound'))
    assert.equal(launcher.listRequests(run2.id, 'sess').length, 1)

    clock = run2.updatedAt + 3600001
    launcher.prune()
    assert.equal(launcher.interactions.size, 0)
  } finally {
    launcher.stop()
  }
})

test('16: revision advances on open, answer, expire, and cancel, and stays stable on no-ops', async () => {
  const agy = createScriptedRunner()
  const launcher = createLauncher({ antigravity: agy.runner })
  try {
    const run1 = startRun(launcher, 'antigravity', 'r1')
    const rAfterStart = launcher.revision
    const p1 = agy.calls[0].options.requestDecision(approvalDescriptor('antigravity', 'One'))
    assert.equal(launcher.revision, rAfterStart + 1)
    const [req1] = launcher.listRequests(run1.id, 'sess')
    launcher.answerRequest(run1.id, 'sess', req1.requestId, { choice: 'allow' })
    assert.equal(launcher.revision, rAfterStart + 2)
    await p1
    agy.calls[0].resolve({ finalText: 'done' })
    await run1.promise

    const run2 = startRun(launcher, 'antigravity', 'r2')
    const r2Start = launcher.revision
    const p2 = agy.calls[1].options.requestDecision(approvalDescriptor('antigravity', 'Two'))
    assert.equal(launcher.revision, r2Start + 1)
    const rBeforeCancel = launcher.revision
    launcher.cancel(run2.id, 'sess')
    assert.ok(launcher.revision > rBeforeCancel)
    await p2
    const rAfterCancel = launcher.revision
    launcher.clearPendingTurn(run2)
    assert.equal(launcher.revision, rAfterCancel, 'no-op clearPendingTurn keeps revision stable')
    agy.calls[1].resolve({ finalText: 'ignored' })
    await run2.promise

    const run3 = startRun(launcher, 'antigravity', 'r3')
    const p3 = agy.calls[2].options.requestDecision(approvalDescriptor('antigravity', 'Three'))
    const rBeforeExpire = launcher.revision
    launcher.settleRunInteractions(run3.id, { status: 'expired', reason: 'roundEnded' })
    assert.equal(launcher.revision, rBeforeExpire + 1)
    assert.deepEqual(await p3, { status: 'expired', reason: 'roundEnded' })
    agy.calls[2].resolve({ finalText: 'done' })
    await run3.promise
  } finally {
    launcher.stop()
  }
})
