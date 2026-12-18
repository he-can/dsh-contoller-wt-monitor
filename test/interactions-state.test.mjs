import test from 'node:test'
import assert from 'node:assert/strict'
import { InteractionBroker, InteractionError } from '../lib/interactions.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function makeClock(start = 1000, step = 0) {
  let current = start
  return {
    now: () => {
      const value = current
      current += step
      return value
    },
    set: (value) => { current = value },
    advance: (delta) => { current += delta },
  }
}

function makeIds(prefix = 'req') {
  let n = 0
  return () => `${prefix}-${++n}`
}

function approvalDescriptor(overrides = {}) {
  return {
    harness: 'codex',
    kind: 'commandApproval',
    type: 'approval',
    title: 'Run shell command',
    summary: 'Execute npm test',
    details: { command: 'npm test', cwd: '/repo', flags: ['--silent'] },
    options: [
      { id: 'allow-once', label: 'Allow once', kind: 'allow' },
      { id: 'allow-session', label: 'Allow for session', kind: 'allowAlways' },
      { id: 'reject', label: 'Deny', kind: 'deny' },
    ],
    ...overrides,
  }
}

function questionDescriptor(overrides = {}) {
  return {
    harness: 'antigravity',
    kind: 'userInput',
    type: 'question',
    title: 'Clarify deployment',
    summary: 'Need details before proceeding',
    questions: [
      {
        id: 'env',
        header: 'Environment',
        question: 'Select target environment',
        options: [
          { label: 'Staging', description: 'Pre-production cluster' },
          { label: 'Production', description: 'Live customer traffic' },
        ],
        isOther: false,
        isSecret: false,
      },
      {
        id: 'note',
        question: 'Any notes?',
      },
    ],
    ...overrides,
  }
}

function isErrorCode(code) {
  return (err) => err instanceof InteractionError && err instanceof Error && err.name === 'InteractionError' && err.code === code
}

test('open registers synchronously with expected view shape, UUID default, and strips raw fields', () => {
  const clock = makeClock(5000)
  const broker = new InteractionBroker({ now: clock.now })
  const rawFn = () => 'secret-handle'

  const { request, outcome } = broker.open(
    { runId: 'run-1', sessionId: 'sess-1', generation: 1 },
    { ...approvalDescriptor(), rawParams: { token: 'leaked' }, handler: rawFn },
  )

  assert.match(request.requestId, UUID_RE)
  assert.equal(request.runId, 'run-1')
  assert.equal(request.harness, 'codex')
  assert.equal(request.kind, 'commandApproval')
  assert.equal(request.type, 'approval')
  assert.equal(request.status, 'pending')
  assert.equal(request.requestedAt, 5000)
  assert.equal(request.resolvedAt, null)
  assert.equal(request.reason, '')
  assert.equal(request.decision, null)
  assert.deepEqual(request.questions, [])
  assert.equal('rawParams' in request, false)
  assert.equal('handler' in request, false)
  assert.equal('resolve' in request, false)
  assert.equal('sessionId' in request, false)
  assert.equal(typeof outcome.then, 'function')

  // Immediately visible synchronously before awaiting anything
  assert.deepEqual(broker.get('run-1', 'sess-1', request.requestId), request)
  assert.deepEqual(broker.list('run-1', 'sess-1'), [request])
  assert.equal(broker.pendingCount('run-1'), 1)
  assert.equal(broker.size, 1)
})

test('open validates owner and descriptor atomically without registering run on failure', () => {
  const broker = new InteractionBroker({ newId: makeIds() })
  const invalidOwners = [
    null,
    {},
    { runId: '', sessionId: 's1' },
    { runId: 'r1', sessionId: '   ' },
    { runId: 'r1', sessionId: 's1', generation: -1 },
    { runId: 'r1', sessionId: 's1', generation: 1.5 },
    { runId: 'r1', sessionId: 's1', generation: '1' },
  ]
  for (const owner of invalidOwners) {
    assert.throws(() => broker.open(owner, approvalDescriptor()), isErrorCode('invalidDescriptor'))
  }

  const secretPayload = 'SUPER_SECRET_RAW_PAYLOAD'
  const invalidDescriptors = [
    null,
    approvalDescriptor({ harness: 'other' }),
    approvalDescriptor({ kind: '' }),
    approvalDescriptor({ type: 'unknown' }),
    approvalDescriptor({ title: '   ' }),
    approvalDescriptor({ summary: 123 }),
    approvalDescriptor({ details: ['not-object'] }),
    approvalDescriptor({ details: new Date() }),
    approvalDescriptor({ options: [] }),
    approvalDescriptor({ options: [{ id: '', label: 'x' }] }),
    approvalDescriptor({ options: [{ id: 'a', label: ' ' }] }),
    approvalDescriptor({ options: [{ id: 'dup', label: 'A' }, { id: 'dup', label: 'B' }] }),
    approvalDescriptor({ questions: [{ id: 'q1', question: secretPayload }] }),
    questionDescriptor({ questions: [] }),
    questionDescriptor({ questions: [{ id: '', question: 'q' }] }),
    questionDescriptor({ questions: [{ id: '__proto__', question: 'q' }] }),
    questionDescriptor({ questions: [{ id: 'q1', question: 'a' }, { id: 'q1', question: 'b' }] }),
    questionDescriptor({ questions: [{ id: 'q1', question: '   ' }] }),
    questionDescriptor({ questions: [{ id: 'q1', question: 'q', options: [{ label: '' }] }] }),
    questionDescriptor({ questions: [{ id: 'q1', question: 'q', isOther: 'yes' }] }),
    questionDescriptor({ questions: [{ id: 'q1', question: 'q', isSecret: 1 }] }),
    questionDescriptor({ options: [{ id: 'a', label: 'Allow' }] }),
  ]
  for (const desc of invalidDescriptors) {
    assert.throws(
      () => broker.open({ runId: 'r-bad', sessionId: 's1' }, desc),
      (err) => {
        assert.ok(isErrorCode('invalidDescriptor')(err))
        assert.equal(err.message.includes(secretPayload), false)
        assert.equal(err.detail.includes(secretPayload), false)
        return true
      },
    )
  }

  assert.equal(broker.size, 0)
  assert.throws(() => broker.list('r-bad', 's1'), isErrorCode('notFound'))

  // Empty opposite array is unambiguous and allowed
  const { request: r1 } = broker.open({ runId: 'r-ok', sessionId: 's1' }, approvalDescriptor({ questions: [] }))
  const { request: r2 } = broker.open({ runId: 'r-ok', sessionId: 's1' }, questionDescriptor({ options: [] }))
  assert.equal(r1.type, 'approval')
  assert.equal(r2.type, 'question')
})

test('approval accepts first, middle, last, and non-allow kind options and resolves outcome once', async () => {
  const clock = makeClock(100, 10)
  const broker = new InteractionBroker({ now: clock.now, newId: makeIds() })
  const choices = ['allow-once', 'allow-session', 'reject']

  for (const choice of choices) {
    const { request, outcome } = broker.open({ runId: 'r1', sessionId: 's1' }, approvalDescriptor())
    let resolves = 0
    outcome.then(() => { resolves += 1 })

    const view = broker.respond('r1', 's1', request.requestId, { choice })
    assert.equal(view.status, 'answered')
    assert.equal(view.reason, '')
    assert.equal(view.resolvedAt, request.requestedAt + 10)
    assert.deepEqual(view.decision, { choice })

    const settled = await outcome
    assert.deepEqual(settled, { status: 'answered', decision: { choice } })
    assert.equal(resolves, 1)
  }

  assert.equal(broker.pendingCount('r1'), 0)
  assert.equal(broker.list('r1', 's1').length, 3)
})

test('question supports multi-options dedup, isOther, free text, and preserves header and description', async () => {
  const broker = new InteractionBroker({ newId: makeIds() })
  const { request, outcome } = broker.open({ runId: 'r1', sessionId: 's1' }, questionDescriptor({
    questions: [
      {
        id: 'envs',
        header: 'Targets',
        question: 'Pick targets',
        options: [
          { label: 'Dev', description: 'Development box' },
          { label: 'Stage', description: 'Staging cluster' },
        ],
        isOther: false,
      },
      {
        id: 'region',
        header: 'Region',
        question: 'Pick or type region',
        options: [{ label: 'us-east', description: 'Virginia' }],
        isOther: true,
      },
      {
        id: 'comment',
        question: 'Free comment',
      },
    ],
  }))

  assert.equal(request.questions[0].header, 'Targets')
  assert.equal(request.questions[0].options[1].description, 'Staging cluster')

  const view = broker.respond('r1', 's1', request.requestId, {
    answers: {
      envs: ['  Stage  ', 'Dev', 'Stage'],
      region: ['eu-central-1', 'us-east'],
      comment: ['  ship it  '],
    },
  })

  const expected = {
    answers: {
      envs: ['Stage', 'Dev'],
      region: ['eu-central-1', 'us-east'],
      comment: ['ship it'],
    },
  }
  assert.deepEqual(view.decision, expected)
  assert.deepEqual(await outcome, { status: 'answered', decision: expected })
})

test('secret question validates input, redacts all views, and delivers real value only to outcome', async () => {
  const broker = new InteractionBroker({ newId: makeIds() })
  const { request, outcome } = broker.open({ runId: 'r1', sessionId: 's1' }, questionDescriptor({
    questions: [
      { id: 'apiKey', question: 'Enter API key', isSecret: true },
      { id: 'user', question: 'Enter username', isSecret: false },
    ],
  }))

  // Still rejects invalid secret answer
  assert.throws(
    () => broker.respond('r1', 's1', request.requestId, { answers: { apiKey: ['   '], user: ['alice'] } }),
    isErrorCode('invalidDecision'),
  )

  const view = broker.respond('r1', 's1', request.requestId, {
    answers: { apiKey: ['sk-top-secret-123'], user: ['alice'] },
  })

  assert.deepEqual(view.decision, { answers: { apiKey: ['[REDACTED]'], user: ['alice'] } })
  assert.deepEqual(broker.get('r1', 's1', request.requestId).decision, { answers: { apiKey: ['[REDACTED]'], user: ['alice'] } })
  assert.deepEqual(broker.list('r1', 's1')[0].decision, { answers: { apiKey: ['[REDACTED]'], user: ['alice'] } })
  assert.equal(JSON.stringify(view).includes('sk-top-secret-123'), false)

  const settled = await outcome
  assert.deepEqual(settled, {
    status: 'answered',
    decision: { answers: { apiKey: ['sk-top-secret-123'], user: ['alice'] } },
  })

  // Mutating outcome decision does not affect stored view
  settled.decision.answers.user.push('mallory')
  assert.deepEqual(broker.get('r1', 's1', request.requestId).decision.answers.user, ['alice'])
})

test('details are deep-copied, JSON-whitelisted, circular-safe, and bounded', () => {
  const broker = new InteractionBroker({ newId: makeIds() })
  const circular = { name: 'root' }
  circular.self = circular

  let deep = { leaf: 'bottom' }
  for (let i = 0; i < 12; i += 1) deep = { child: deep }

  const huge = {}
  for (let i = 0; i < 20; i += 1) huge[`k${i}`] = 'a'.repeat(3000)

  const inputDetails = {
    cmd: 'echo hi',
    nested: { count: 2, ok: true, empty: null },
    badFn: () => 1,
    badSym: Symbol('s'),
    badUndef: undefined,
    badDate: new Date(),
    nanVal: Number.NaN,
    infVal: Number.POSITIVE_INFINITY,
    arr: [1, () => 2, 'ok', Number.NaN],
    circular,
    deep,
    huge,
    ...JSON.parse('{"__proto__":{"polluted":true}}'),
  }

  const { request } = broker.open({ runId: 'r1', sessionId: 's1' }, approvalDescriptor({ details: inputDetails }))

  // Mutating caller input does not affect stored record
  inputDetails.nested.count = 999
  const stored = broker.get('r1', 's1', request.requestId).details
  assert.equal(stored.nested.count, 2)
  assert.equal('badFn' in stored, false)
  assert.equal('badSym' in stored, false)
  assert.equal('badUndef' in stored, false)
  assert.equal('badDate' in stored, false)
  assert.equal(stored.nanVal, null)
  assert.equal(stored.infVal, null)
  assert.deepEqual(stored.arr, [1, 'ok', null])
  assert.equal(stored.circular.self, '[Truncated]')
  assert.equal(({}).polluted, undefined)

  // Depth bounded
  let cursor = stored.deep
  let depth = 0
  while (cursor && typeof cursor === 'object') {
    cursor = cursor.child
    depth += 1
  }
  assert.ok(depth <= 6)
  assert.equal(cursor, '[Truncated]')

  // Per-string and total char bounds enforced
  assert.ok(stored.huge.k0.length <= 2000)
  let totalStrings = 0
  const walk = (v) => {
    if (typeof v === 'string') totalStrings += v.length
    else if (Array.isArray(v)) v.forEach(walk)
    else if (v && typeof v === 'object') Object.values(v).forEach(walk)
  }
  walk(stored.huge)
  assert.ok(totalStrings <= 16000)
})

test('title, summary, and question/option texts are truncated to safe bounds', () => {
  const broker = new InteractionBroker({ newId: makeIds() })
  const { request: a } = broker.open({ runId: 'r1', sessionId: 's1' }, approvalDescriptor({
    title: 'T'.repeat(500),
    summary: 'S'.repeat(5000),
    options: [{ id: 'ok', label: 'L'.repeat(1000) }],
  }))
  assert.equal(a.title.length, 200)
  assert.equal(a.summary.length, 2000)
  assert.equal(a.options[0].label.length, 300)

  const { request: q } = broker.open({ runId: 'r1', sessionId: 's1' }, questionDescriptor({
    questions: [{
      id: 'q1',
      header: 'H'.repeat(500),
      question: 'Q'.repeat(5000),
      options: [{ label: 'O'.repeat(1000), description: 'D'.repeat(2000) }],
    }],
  }))
  assert.equal(q.questions[0].header.length, 200)
  assert.equal(q.questions[0].question.length, 2000)
  assert.equal(q.questions[0].options[0].label.length, 300)
  assert.equal(q.questions[0].options[0].description.length, 1000)
})

test('option and question ids accept 256 chars and reject 257 chars', async () => {
  const broker = new InteractionBroker({ newId: makeIds() })
  const maxId = 'a'.repeat(256)
  const overId = 'b'.repeat(257)

  const approval = broker.open({ runId: 'r1', sessionId: 's1' }, approvalDescriptor({
    options: [{ id: maxId, label: 'Allow once' }],
  }))
  assert.equal(approval.request.options[0].id, maxId)
  broker.respond('r1', 's1', approval.request.requestId, { choice: maxId })
  assert.deepEqual(await approval.outcome, { status: 'answered', decision: { choice: maxId } })

  const question = broker.open({ runId: 'r1', sessionId: 's1' }, questionDescriptor({
    questions: [{ id: maxId, question: 'Pick one' }],
  }))
  assert.equal(question.request.questions[0].id, maxId)
  broker.respond('r1', 's1', question.request.requestId, { answers: { [maxId]: ['yes'] } })
  assert.deepEqual(await question.outcome, { status: 'answered', decision: { answers: { [maxId]: ['yes'] } } })

  const sizeBefore = broker.size
  assert.throws(
    () => broker.open({ runId: 'r1', sessionId: 's1' }, approvalDescriptor({
      options: [{ id: overId, label: 'Too long' }],
    })),
    isErrorCode('invalidDescriptor'),
  )
  assert.throws(
    () => broker.open({ runId: 'r1', sessionId: 's1' }, questionDescriptor({
      questions: [{ id: overId, question: 'Too long' }],
    })),
    isErrorCode('invalidDescriptor'),
  )
  assert.equal(broker.size, sizeBefore)
})

test('notFound is indistinguishable across unknown run, wrong session, and wrong requestId', () => {
  const broker = new InteractionBroker({ newId: makeIds() })
  const { request } = broker.open({ runId: 'r1', sessionId: 's1' }, approvalDescriptor())

  const capture = (fn) => {
    try {
      fn()
      assert.fail('expected throw')
    } catch (err) {
      assert.ok(isErrorCode('notFound')(err))
      return err.message
    }
  }

  const m1 = capture(() => broker.list('unknown', 's1'))
  const m2 = capture(() => broker.list('r1', 'wrong-session'))
  const m3 = capture(() => broker.get('unknown', 's1', request.requestId))
  const m4 = capture(() => broker.get('r1', 'wrong-session', request.requestId))
  const m5 = capture(() => broker.get('r1', 's1', 'wrong-req'))
  const m6 = capture(() => broker.respond('unknown', 's1', request.requestId, { choice: 'reject' }))
  const m7 = capture(() => broker.respond('r1', 'wrong-session', request.requestId, { choice: 'reject' }))
  const m8 = capture(() => broker.respond('r1', 's1', 'wrong-req', { choice: 'reject' }))

  assert.equal(new Set([m1, m2, m3, m4, m5, m6, m7, m8]).size, 1)
  assert.equal(broker.get('r1', 's1', request.requestId).status, 'pending')
})

test('same runId cannot be taken over by another session; two runs in same session stay isolated', () => {
  const broker = new InteractionBroker({ newId: makeIds() })
  const { request: r1a } = broker.open({ runId: 'run-1', sessionId: 'sess-A' }, approvalDescriptor())

  assert.throws(
    () => broker.open({ runId: 'run-1', sessionId: 'sess-B' }, approvalDescriptor()),
    isErrorCode('notFound'),
  )
  assert.equal(broker.list('run-1', 'sess-A').length, 1)

  const { request: r2a } = broker.open({ runId: 'run-2', sessionId: 'sess-A' }, approvalDescriptor())
  assert.throws(() => broker.get('run-1', 'sess-A', r2a.requestId), isErrorCode('notFound'))
  assert.throws(() => broker.respond('run-2', 'sess-A', r1a.requestId, { choice: 'reject' }), isErrorCode('notFound'))
  assert.equal(broker.list('run-1', 'sess-A').length, 1)
  assert.equal(broker.list('run-2', 'sess-A').length, 1)
})

test('respond rejects alreadyAnswered (sequential and concurrent), expired, and cancelled with reason', async () => {
  const broker = new InteractionBroker({ newId: makeIds() })

  const { request: reqA, outcome: outA } = broker.open({ runId: 'r1', sessionId: 's1' }, approvalDescriptor())
  const results = await Promise.allSettled([
    Promise.resolve().then(() => broker.respond('r1', 's1', reqA.requestId, { choice: 'allow-once' })),
    Promise.resolve().then(() => broker.respond('r1', 's1', reqA.requestId, { choice: 'reject' })),
  ])
  assert.equal(results[0].status, 'fulfilled')
  assert.equal(results[1].status, 'rejected')
  assert.ok(isErrorCode('alreadyAnswered')(results[1].reason))
  assert.deepEqual(await outA, { status: 'answered', decision: { choice: 'allow-once' } })

  assert.throws(
    () => broker.respond('r1', 's1', reqA.requestId, { choice: 'reject' }),
    isErrorCode('alreadyAnswered'),
  )

  const { request: reqE } = broker.open({ runId: 'r2', sessionId: 's1' }, approvalDescriptor())
  broker.cancelRun('r2', { status: 'expired', reason: 'timeoutExceeded' })
  assert.throws(
    () => broker.respond('r2', 's1', reqE.requestId, { choice: 'allow-once' }),
    (err) => isErrorCode('expired')(err) && err.message.includes('timeoutExceeded') && err.detail === 'timeoutExceeded',
  )

  const { request: reqC } = broker.open({ runId: 'r3', sessionId: 's1' }, approvalDescriptor())
  broker.cancelRun('r3', { status: 'cancelled', reason: 'processExit' })
  assert.throws(
    () => broker.respond('r3', 's1', reqC.requestId, { choice: 'allow-once' }),
    (err) => isErrorCode('cancelled')(err) && err.message.includes('processExit') && err.detail === 'processExit',
  )
})

test('approval respond rejects invalid decisions and remains pending until a valid choice arrives', async () => {
  const broker = new InteractionBroker({ newId: makeIds() })
  const { request, outcome } = broker.open({ runId: 'r1', sessionId: 's1' }, approvalDescriptor())

  class CustomDecision {
    choice = 'allow-once'
  }

  const badDecisions = [
    null,
    undefined,
    'allow-once',
    ['allow-once'],
    new CustomDecision(),
    {},
    { choice: '' },
    { choice: 'Allow once' }, // label, not id
    { choice: 'unknown-id' },
    { choice: 1 },
    { choice: ['allow-once'] },
    { choice: 'allow-once', permission: 'allow' },
    { choice: 'allow-once', model: 'gpt-x' },
    { choice: 'allow-once', force: true },
    { choice: 'allow-once', answers: {} },
    JSON.parse('{"choice":"allow-once","__proto__":{"polluted":true}}'),
    Object.defineProperty({ choice: 'allow-once' }, 'constructor', { value: 'x', enumerable: true }),
    { choice: 'allow-once', [Symbol('extra')]: true },
  ]

  for (const decision of badDecisions) {
    assert.throws(() => broker.respond('r1', 's1', request.requestId, decision), isErrorCode('invalidDecision'))
  }

  assert.equal(({}).polluted, undefined)
  assert.equal(broker.get('r1', 's1', request.requestId).status, 'pending')

  const view = broker.respond('r1', 's1', request.requestId, { choice: 'reject' })
  assert.equal(view.status, 'answered')
  assert.deepEqual(await outcome, { status: 'answered', decision: { choice: 'reject' } })
})

test('question respond rejects invalid decisions and remains pending until valid answers arrive', async () => {
  const broker = new InteractionBroker({ newId: makeIds() })
  const { request, outcome } = broker.open({ runId: 'r1', sessionId: 's1' }, questionDescriptor())

  const badDecisions = [
    null,
    [],
    {},
    { answers: null },
    { answers: [] },
    { answers: { env: ['Staging'], note: ['ok'] }, extra: 1 },
    { answers: { env: ['Staging'] } }, // missing note
    { answers: { env: ['Staging'], note: ['ok'], ghost: ['x'] } }, // unknown question
    { answers: { env: [], note: ['ok'] } }, // empty array
    { answers: { env: ['Staging'], note: [''] } }, // empty string
    { answers: { env: ['Staging'], note: ['   '] } }, // whitespace string
    { answers: { env: 'Staging', note: ['ok'] } }, // bare string
    { answers: { env: ['Staging'], note: [123] } }, // number
    { answers: { env: ['Staging'], note: [true] } }, // boolean
    { answers: { env: ['Staging'], note: [null] } }, // null
    { answers: { env: ['staging'], note: ['ok'] } }, // wrong case
    { answers: { env: ['Custom'], note: ['ok'] } }, // unknown non-isOther label
    { answers: { env: ['Staging'], note: ['x'.repeat(4001)] } }, // per-answer too long
    { answers: { env: ['Staging'], note: ['a'.repeat(4000), 'b'.repeat(4000), 'c'.repeat(4000), 'd'.repeat(4000)] } }, // total too long
    { answers: JSON.parse('{"env":["Staging"],"note":["ok"],"__proto__":{"polluted":true}}') },
    { answers: { env: ['Staging'], note: ['ok'], [Symbol('k')]: ['v'] } },
  ]

  for (const decision of badDecisions) {
    assert.throws(() => broker.respond('r1', 's1', request.requestId, decision), isErrorCode('invalidDecision'))
  }

  assert.equal(({}).polluted, undefined)
  assert.equal(broker.get('r1', 's1', request.requestId).status, 'pending')

  const view = broker.respond('r1', 's1', request.requestId, {
    answers: { env: ['Production'], note: ['approved'] },
  })
  assert.equal(view.status, 'answered')
  assert.deepEqual(await outcome, {
    status: 'answered',
    decision: { answers: { env: ['Production'], note: ['approved'] } },
  })
})

test('cancelRun handles cancelled/expired, idempotency, isolation, and preserves terminal records', async () => {
  const clock = makeClock(1000)
  const broker = new InteractionBroker({ now: clock.now, newId: makeIds() })

  const { request: r1Done, outcome: o1Done } = broker.open({ runId: 'r1', sessionId: 's1' }, approvalDescriptor())
  const { request: r1Pending, outcome: o1Pending } = broker.open({ runId: 'r1', sessionId: 's1' }, approvalDescriptor())
  const { request: r2Pending } = broker.open({ runId: 'r2', sessionId: 's1' }, approvalDescriptor())

  broker.respond('r1', 's1', r1Done.requestId, { choice: 'allow-once' })

  clock.set(2500)
  assert.throws(() => broker.cancelRun('r1', { status: 'answered' }), isErrorCode('invalidDescriptor'))
  assert.equal(broker.cancelRun('unknown-run'), 0)
  assert.equal(broker.cancelRun('r1', { status: 'expired', reason: 'runTimeout' }), 1)
  assert.equal(broker.cancelRun('r1', { status: 'cancelled', reason: 'again' }), 0)

  assert.deepEqual(await o1Done, { status: 'answered', decision: { choice: 'allow-once' } })
  assert.deepEqual(await o1Pending, { status: 'expired', reason: 'runTimeout' })

  const doneView = broker.get('r1', 's1', r1Done.requestId)
  const expiredView = broker.get('r1', 's1', r1Pending.requestId)
  assert.equal(doneView.status, 'answered')
  assert.equal(doneView.resolvedAt, 1000)
  assert.equal(expiredView.status, 'expired')
  assert.equal(expiredView.resolvedAt, 2500)
  assert.equal(expiredView.reason, 'runTimeout')
  assert.equal(expiredView.decision, null)

  // Other run untouched
  assert.equal(broker.get('r2', 's1', r2Pending.requestId).status, 'pending')
})

test('same-tick respond and cancelRun race settles strictly once with first-in winning', async () => {
  const broker = new InteractionBroker({ newId: makeIds() })

  const { request: r1, outcome: o1 } = broker.open({ runId: 'r1', sessionId: 's1' }, approvalDescriptor())
  let count1 = 0
  o1.then(() => { count1 += 1 })
  broker.respond('r1', 's1', r1.requestId, { choice: 'allow-once' })
  assert.equal(broker.cancelRun('r1'), 0)
  assert.deepEqual(await o1, { status: 'answered', decision: { choice: 'allow-once' } })
  assert.equal(count1, 1)

  const { request: r2, outcome: o2 } = broker.open({ runId: 'r2', sessionId: 's1' }, approvalDescriptor())
  let count2 = 0
  o2.then(() => { count2 += 1 })
  assert.equal(broker.cancelRun('r2', { reason: 'userAbort' }), 1)
  assert.throws(() => broker.respond('r2', 's1', r2.requestId, { choice: 'allow-once' }), isErrorCode('cancelled'))
  assert.deepEqual(await o2, { status: 'cancelled', reason: 'userAbort' })
  assert.equal(count2, 1)
})

test('dropRun settles pending requests, deletes owner and history, and is idempotent', async () => {
  const broker = new InteractionBroker({ newId: makeIds() })
  const { request, outcome } = broker.open({ runId: 'r1', sessionId: 's1' }, approvalDescriptor())

  assert.equal(broker.dropRun('r1'), true)
  assert.equal(broker.dropRun('r1'), false)
  assert.equal(broker.size, 0)
  assert.equal(broker.pendingCount('r1'), 0)
  assert.deepEqual(await outcome, { status: 'cancelled', reason: 'runDropped' })

  assert.throws(() => broker.list('r1', 's1'), isErrorCode('notFound'))
  assert.throws(() => broker.get('r1', 's1', request.requestId), isErrorCode('notFound'))
  assert.throws(() => broker.respond('r1', 's1', request.requestId, { choice: 'allow-once' }), isErrorCode('notFound'))
})

test('advanceGeneration expires older pending requests, rejects stale open, and ignores stale advance', async () => {
  const broker = new InteractionBroker({ newId: makeIds() })
  const { request: g1, outcome: o1 } = broker.open({ runId: 'r1', sessionId: 's1', generation: 1 }, approvalDescriptor())

  assert.equal(broker.advanceGeneration('unknown', 2), 0)
  assert.equal(broker.advanceGeneration('r1', 2), 1)
  assert.deepEqual(await o1, { status: 'expired', reason: 'roundEnded' })
  assert.equal(broker.get('r1', 's1', g1.requestId).status, 'expired')

  // Stale open fails closed and does not affect pending count
  assert.throws(
    () => broker.open({ runId: 'r1', sessionId: 's1', generation: 1 }, approvalDescriptor()),
    isErrorCode('staleRound'),
  )
  assert.throws(
    () => broker.open({ runId: 'r1', sessionId: 's1' }, approvalDescriptor()), // omitted generation -> 0 < 2
    isErrorCode('staleRound'),
  )
  assert.equal(broker.pendingCount('r1'), 0)

  const { request: g2 } = broker.open({ runId: 'r1', sessionId: 's1', generation: 2 }, approvalDescriptor())
  assert.notEqual(g2.requestId, g1.requestId)

  // Stale advanceGeneration cannot regress or expire current round
  assert.equal(broker.advanceGeneration('r1', 1), 0)
  assert.equal(broker.advanceGeneration('r1', 2), 0)
  assert.equal(broker.get('r1', 's1', g2.requestId).status, 'pending')

  // Stale generation answer to g1 cannot hit g2
  assert.throws(() => broker.respond('r1', 's1', g1.requestId, { choice: 'allow-once' }), isErrorCode('expired'))
  assert.equal(broker.get('r1', 's1', g2.requestId).status, 'pending')
})

test('cancelRound settles only the targeted generation without affecting other generations', async () => {
  const broker = new InteractionBroker({ newId: makeIds() })
  const { request: g1, outcome: o1 } = broker.open({ runId: 'r1', sessionId: 's1', generation: 1 }, approvalDescriptor())
  const { request: g2 } = broker.open({ runId: 'r1', sessionId: 's1', generation: 2 }, approvalDescriptor())

  assert.equal(broker.cancelRound('unknown', 1), 0)
  assert.equal(broker.cancelRound('r1', 1, { status: 'cancelled', reason: 'superseded' }), 1)
  assert.equal(broker.cancelRound('r1', 1), 0)
  assert.deepEqual(await o1, { status: 'cancelled', reason: 'superseded' })
  assert.equal(broker.get('r1', 's1', g1.requestId).status, 'cancelled')
  assert.equal(broker.get('r1', 's1', g2.requestId).status, 'pending')
})

test('returned views are isolated snapshots; external mutation never affects broker state', () => {
  const broker = new InteractionBroker({ newId: makeIds() })
  const { request } = broker.open({ runId: 'r1', sessionId: 's1' }, questionDescriptor({
    details: { nested: { items: ['a'] } },
  }))

  request.title = 'hacked'
  request.details.nested.items.push('b')
  request.questions[0].options[0].label = 'tampered'

  const fetched = broker.get('r1', 's1', request.requestId)
  assert.equal(fetched.title, 'Clarify deployment')
  assert.deepEqual(fetched.details.nested.items, ['a'])
  assert.equal(fetched.questions[0].options[0].label, 'Staging')

  const answered = broker.respond('r1', 's1', request.requestId, {
    answers: { env: ['Staging'], note: ['ok'] },
  })
  answered.decision.answers.env.push('Production')
  assert.deepEqual(broker.list('r1', 's1')[0].decision.answers.env, ['Staging'])
})

test('list preserves stable oldest-to-newest order even on identical timestamps', () => {
  const clock = makeClock(1000)
  const broker = new InteractionBroker({ now: clock.now, newId: makeIds() })

  const { request: r1 } = broker.open({ runId: 'r1', sessionId: 's1' }, approvalDescriptor({ title: 'first' }))
  const { request: r2 } = broker.open({ runId: 'r1', sessionId: 's1' }, approvalDescriptor({ title: 'second' }))
  const { request: r3 } = broker.open({ runId: 'r1', sessionId: 's1' }, approvalDescriptor({ title: 'third' }))

  clock.set(900)
  const { request: r0 } = broker.open({ runId: 'r1', sessionId: 's1' }, approvalDescriptor({ title: 'earlier-clock' }))

  assert.deepEqual(
    broker.list('r1', 's1').map((item) => item.requestId),
    [r0.requestId, r1.requestId, r2.requestId, r3.requestId],
  )
})

test('historyLimit evicts only oldest terminal records and never evicts pending records', () => {
  const broker = new InteractionBroker({ newId: makeIds(), historyLimit: 2 })
  const { request: r1 } = broker.open({ runId: 'r1', sessionId: 's1' }, approvalDescriptor())
  const { request: r2 } = broker.open({ runId: 'r1', sessionId: 's1' }, approvalDescriptor())
  const { request: r3 } = broker.open({ runId: 'r1', sessionId: 's1' }, approvalDescriptor())

  // All 3 pending exceed historyLimit=2, none evicted
  assert.equal(broker.list('r1', 's1').length, 3)

  // Answer r1 -> r1 is oldest terminal and gets evicted immediately (2 pending remain)
  broker.respond('r1', 's1', r1.requestId, { choice: 'allow-once' })
  assert.deepEqual(broker.list('r1', 's1').map((x) => x.requestId), [r2.requestId, r3.requestId])

  // Answer r2 -> r2 stays (size 2 <= limit 2)
  broker.respond('r1', 's1', r2.requestId, { choice: 'reject' })
  assert.deepEqual(broker.list('r1', 's1').map((x) => x.requestId), [r2.requestId, r3.requestId])

  // Open r4 -> r2 (oldest terminal) evicted, pending r3 and r4 remain
  const { request: r4 } = broker.open({ runId: 'r1', sessionId: 's1' }, approvalDescriptor())
  assert.deepEqual(broker.list('r1', 's1').map((x) => x.requestId), [r3.requestId, r4.requestId])

  // historyLimit=0 keeps pending, evicts terminal immediately, and list returns [] for registered owner
  const zeroBroker = new InteractionBroker({ newId: makeIds('z'), historyLimit: 0 })
  const { request: z1 } = zeroBroker.open({ runId: 'rz', sessionId: 'sz' }, approvalDescriptor())
  assert.equal(zeroBroker.list('rz', 'sz').length, 1)
  const zView = zeroBroker.respond('rz', 'sz', z1.requestId, { choice: 'allow-once' })
  assert.equal(zView.status, 'answered')
  assert.deepEqual(zeroBroker.list('rz', 'sz'), [])
})

test('pendingCount, size, duplicate custom id, and constructor option validation', () => {
  assert.throws(() => new InteractionBroker({ historyLimit: -1 }), isErrorCode('invalidDescriptor'))
  assert.throws(() => new InteractionBroker({ now: 'nope' }), isErrorCode('invalidDescriptor'))
  assert.throws(() => new InteractionBroker({ newId: 123 }), isErrorCode('invalidDescriptor'))

  const dupBroker = new InteractionBroker({ newId: () => 'same-id' })
  dupBroker.open({ runId: 'r1', sessionId: 's1' }, approvalDescriptor())
  assert.throws(() => dupBroker.open({ runId: 'r1', sessionId: 's1' }, approvalDescriptor()), isErrorCode('invalidDescriptor'))

  const broker = new InteractionBroker({ newId: makeIds() })
  assert.equal(broker.size, 0)
  assert.equal(broker.pendingCount(), 0)
  assert.equal(broker.pendingCount('missing'), 0)

  const { request: a } = broker.open({ runId: 'r1', sessionId: 's1' }, approvalDescriptor())
  broker.open({ runId: 'r2', sessionId: 's2' }, approvalDescriptor())
  assert.equal(broker.size, 2)
  assert.equal(broker.pendingCount(), 2)
  assert.equal(broker.pendingCount('r1'), 1)

  broker.respond('r1', 's1', a.requestId, { choice: 'allow-once' })
  assert.equal(broker.pendingCount(), 1)
  assert.equal(broker.pendingCount('r1'), 0)
  assert.equal(broker.size, 2)
})
