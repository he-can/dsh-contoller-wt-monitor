import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply, COMPLETION_MESSAGE_SOURCE } from '../index.js'
import { Launcher } from '../lib/launcher.js'
import { Monitor } from '../lib/monitor.js'
import { LedgerStore } from '../lib/ledger.js'

const flush = async (turns = 12) => {
  for (let i = 0; i < turns; i += 1) await new Promise((resolve) => setImmediate(resolve))
}

function tempDir(prefix = 'agm-host-m2-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function doneRun(id, summary, title, extra = {}) {
  return {
    id,
    sessionId: 'sess',
    harness: 'codex',
    model: 'gpt-5',
    modelFamily: 'gpt-5',
    effort: 'high',
    permission: 'readonly',
    cwd: 'C:\\work',
    externalId: 'thread-' + id,
    startedAt: 1000,
    updatedAt: 2000,
    turnCount: 1,
    status: 'done',
    errorCode: '',
    error: '',
    errorDetail: '',
    summary,
    title,
    continuation: { rootRunId: id, round: 1, source: 'start', startedAt: 1000 },
    ...extra,
  }
}

function pendingCompletion(key, runId, sessionId = 'sess') {
  return {
    key,
    type: 'completion',
    status: 'pending',
    sessionId,
    runId,
    runIds: [runId],
    requestId: '',
    generation: 1,
    attempts: 0,
    createdAt: 3000,
    updatedAt: 3000,
    nextAttemptAt: 0,
    lastError: '',
    messageId: '',
    deliveredAt: null,
    codes: [],
    batchId: key,
  }
}

function writeLedger(temp, runs, outbox, updatedAt = 4000) {
  const file = path.join(temp, 'subagent-monitor', 'ledger.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({
    schemaVersion: 1,
    updatedAt,
    revision: 1,
    runs,
    outbox,
  }, null, 2) + '\n', 'utf8')
  return file
}

function readLedger(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function fakeAgent(sessionId = 'sess') {
  return {
    id: sessionId,
    session: { id: sessionId },
    messages: [],
    followupMessages: [],
    steerCalls: 0,
    followupCalls: 0,
    steer(message) {
      this.steerCalls += 1
      this.messages.push(message)
      return undefined
    },
    followup(message) {
      this.followupCalls += 1
      this.followupMessages.push(message)
      return undefined
    },
  }
}

function createHost({ temp, agents, sessionData = null }) {
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = temp
  const routes = []
  const disposers = []
  const listeners = new Map()
  const logs = []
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
    agents,
  }
  if (sessionData) services.sessionData = sessionData
  const events = {
    on(name, handler) {
      const list = listeners.get(name) || []
      list.push(handler)
      listeners.set(name, list)
      return () => {
        const index = list.indexOf(handler)
        if (index >= 0) list.splice(index, 1)
      }
    },
    emit(name, ...args) {
      for (const handler of [...(listeners.get(name) || [])]) handler(...args)
    },
    count(name) {
      return (listeners.get(name) || []).length
    },
  }
  const makeCtx = (available) => ({
    ...available,
    on: events.on,
    logger: { warn: (message) => logs.push(String(message)) },
    effect(callback) {
      const dispose = callback()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    inject(names, callback) {
      if (!names.every((name) => services[name] !== undefined)) return
      const extra = {}
      for (const name of names) extra[name] = services[name]
      callback(makeCtx({ ...available, ...extra }))
    },
    get(name) {
      return services[name]
    },
  })
  const captured = {}
  const originalMonitorStart = Monitor.prototype.start
  const originalWatchdogStart = Launcher.prototype.startWatchdog
  Monitor.prototype.start = function captureMonitorStart() { captured.monitor = this }
  Launcher.prototype.startWatchdog = function captureWatchdogStart() { captured.launcher = this }
  try {
    apply(makeCtx({ webServer: services.webServer }), {
      pollIntervalMs: 1000,
      lookbackHours: 24,
      maxRuns: 30,
      staleAfterMs: 300000,
      agyCommand: 'agy',
      codexCommand: 'codex',
      probeTimeoutMs: 15000,
      launchTimeoutMs: 1800000,
      defaultPermission: 'readonly',
    })
  } finally {
    Monitor.prototype.start = originalMonitorStart
    Launcher.prototype.startWatchdog = originalWatchdogStart
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
  }
  return {
    routes,
    logs,
    events,
    monitor: captured.monitor,
    launcher: captured.launcher,
    dispose() {
      while (disposers.length) {
        const dispose = disposers.pop()
        try { dispose() } catch { /* cleanup */ }
      }
    },
  }
}

test('Host apply reconciles the outbox against agents.list on startup, persists confirmation only on session user/message, and isolates DSH_HOME', async () => {
  const temp = tempDir()
  const file = writeLedger(temp, [doneRun('run-boot', 'boot summary text', 'boot title')], [pendingCompletion('completion:sess:boot1', 'run-boot')])
  const agent = fakeAgent()
  const agents = {
    live: new Map([['sess', agent]]),
    listCalls: 0,
    list() { this.listCalls += 1; return [...this.live.values()] },
    get(id) { return this.live.get(id) },
  }
  const host = createHost({ temp, agents })
  try {
    assert.ok(host.launcher)
    assert.equal(path.resolve(host.launcher.store.file), path.resolve(file), 'apply injects the plugin-owned store in the isolated test home')
    assert.equal(host.launcher.store.file.startsWith(temp), true)
    await flush()
    assert.equal(agents.listCalls >= 1, true, 'apply startup uses agents.list() for reconciliation')
    assert.equal(agent.messages.length, 1, 'pending completion is delivered once to the live agent on startup')
    assert.equal(agent.steerCalls, 1, 'production delivery uses the Agent next-step steer inbox')
    assert.equal(agent.followupCalls, 0, 'followup is never used when the live Agent has steer')
    assert.equal(agent.followupMessages.length, 0)
    const message = agent.messages[0]
    assert.equal(message.role, 'user')
    assert.equal(typeof message.id, 'string')
    assert.ok(message.id.length >= 16)
    assert.deepEqual(message.source, { kind: COMPLETION_MESSAGE_SOURCE })
    assert.match(message.content[0].text, /^\[外部运行完成\]/)
    assert.ok(message.content[0].text.includes('run-boot'))
    assert.ok(message.content[0].text.includes('boot summary text'))
    let stored = readLedger(file)
    assert.equal(stored.outbox.length, 1)
    assert.equal(stored.outbox[0].status, 'sent')
    assert.equal(stored.outbox[0].attempts, 1)
    assert.equal(stored.outbox[0].messageId, message.id)
    assert.equal(agent.steerCalls, 1, 'the accepted steer handoff alone is only sent and does not resend')
    assert.equal(agent.followupCalls, 0)
    assert.equal(stored.runs[0].status, 'done')
    assert.equal(stored.runs[0].summary, 'boot summary text')

    // Insertion into the live inbox is not history confirmation.
    host.events.emit('agent/inbox/inserted', { agent, message })
    assert.equal(readLedger(file).outbox[0].status, 'sent')
    assert.equal(host.launcher.getRun('run-boot', 'sess').status, 'done')

    host.events.emit('session/event', { id: 'sess' }, {
      type: 'user/message',
      seq: 7,
      data: {
        id: message.id,
        role: 'user',
        source: { kind: COMPLETION_MESSAGE_SOURCE },
        content: message.content,
      },
    })
    stored = readLedger(file)
    assert.equal(stored.outbox[0].status, 'delivered')
    assert.equal(typeof stored.outbox[0].deliveredAt, 'number')
    assert.equal(agent.messages.length, 1, 'confirmation never causes a duplicate followup')
    assert.equal(host.events.count('agent/created'), 1)
    assert.equal(host.events.count('agent/inbox/discarded'), 1)
    assert.equal(host.events.count('agent/disposed'), 1)
  } finally {
    host.dispose()
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('Host startup reconciles a sent completion via read-only sessionData history without resending it', async () => {
  const temp = tempDir()
  const sent = pendingCompletion('completion:sess:confirm-read', 'run-read')
  sent.status = 'sent'
  sent.attempts = 1
  sent.messageId = 'msg-confirmed-by-history'
  sent.updatedAt = 3500
  const file = writeLedger(temp, [doneRun('run-read', 'history verified summary', 'history title')], [sent])
  const agent = fakeAgent()
  const agents = { live: new Map([['sess', agent]]), list() { return [...this.live.values()] }, get(id) { return this.live.get(id) } }
  const opens = []
  const reads = []
  const sessionData = {
    async open(sessionId, options) {
      opens.push({ sessionId, options })
      return {
        async readEvents() {
          reads.push(sessionId)
          return [
            { type: 'assistant/message', seq: 1, data: { id: 'other' } },
            { type: 'user/message', seq: 2, data: { id: 'msg-confirmed-by-history', role: 'user', source: { kind: COMPLETION_MESSAGE_SOURCE }, content: [{ type: 'text', text: 'old notice' }] } },
          ]
        },
      }
    },
  }
  const host = createHost({ temp, agents, sessionData })
  try {
    await flush()
    assert.deepEqual(opens, [{ sessionId: 'sess', options: { mode: 'read' } }])
    assert.deepEqual(reads, ['sess'])
    assert.equal(agent.messages.length, 0, 'history confirmation prevents duplicate delivery after restart')
    const stored = readLedger(file)
    assert.equal(stored.outbox[0].status, 'delivered')
    assert.equal(stored.outbox[0].messageId, 'msg-confirmed-by-history')
    assert.equal(stored.outbox[0].attempts, 1)
    assert.equal(stored.runs[0].status, 'done')
  } finally {
    host.dispose()
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('Host agent/created redelivers offline notices, discarded/disposed events requeue, and session events confirm with fresh message ids', async () => {
  const temp = tempDir()
  const entries = [
    pendingCompletion('completion:sess:a', 'run-a'),
    pendingCompletion('completion:sess:b', 'run-b'),
    pendingCompletion('completion:sess:c', 'run-c'),
  ]
  const file = writeLedger(temp, [
    doneRun('run-a', 'answer A', 'title A'),
    doneRun('run-b', 'answer B', 'title B'),
    doneRun('run-c', 'answer C', 'title C'),
  ], entries)
  const agent = fakeAgent()
  const agents = {
    live: new Map(),
    list() { return [...this.live.values()] },
    get(id) { return this.live.get(id) },
  }
  const host = createHost({ temp, agents })
  try {
    await flush()
    assert.equal(agent.messages.length, 0)
    let stored = readLedger(file)
    assert.equal(stored.outbox.every((entry) => entry.status === 'pending' && entry.attempts === 1), true, 'offline startup failures stay pending and persist attempt diagnostics')
    assert.equal(stored.outbox.every((entry) => entry.lastError === 'agent_offline'), true)

    // Agent comes online later: agent/created triggers immediate redelivery of all pending items.
    agents.live.set('sess', agent)
    host.events.emit('agent/created', { agent, source: 'startup' })
    await flush()
    assert.equal(agent.messages.length, 3)
    assert.equal(agent.steerCalls, 3, 'every redelivered completion uses steer')
    assert.equal(agent.followupCalls, 0)
    stored = readLedger(file)
    assert.equal(stored.outbox.every((entry) => entry.status === 'sent' && entry.attempts === 2), true)
    const byRun = new Map(stored.outbox.map((entry) => [entry.runId, entry]))
    const messageByRun = new Map()
    for (const message of agent.messages) {
      const text = message.content[0].text
      for (const runId of ['run-a', 'run-b', 'run-c']) {
        if (text.includes(runId)) messageByRun.set(runId, message)
      }
    }
    assert.equal(messageByRun.size, 3)
    for (const runId of ['run-a', 'run-b', 'run-c']) {
      assert.equal(messageByRun.get(runId).id, byRun.get(runId).messageId)
      assert.deepEqual(messageByRun.get(runId).source, { kind: COMPLETION_MESSAGE_SOURCE })
    }

    // A: real user/message event confirms by matching message id and source kind.
    const msgA = messageByRun.get('run-a')
    host.events.emit('agent/inbox/inserted', { agent, message: msgA })
    assert.equal(readLedger(file).outbox.find((entry) => entry.runId === 'run-a').status, 'sent', 'inbox insertion alone is not confirmation')
    host.events.emit('session/event', { id: 'sess' }, {
      type: 'user/message',
      data: { id: msgA.id, role: 'user', source: { kind: COMPLETION_MESSAGE_SOURCE }, content: msgA.content },
    })
    assert.equal(readLedger(file).outbox.find((entry) => entry.runId === 'run-a').status, 'delivered')
    assert.equal(readLedger(file).outbox.find((entry) => entry.runId === 'run-a').messageId, msgA.id)

    // B: inbox/discarded requeues the sent item; agent/created redelivers with a new message id.
    const msgB = messageByRun.get('run-b')
    host.events.emit('agent/inbox/discarded', {
      message: { id: msgB.id, role: 'user', source: { kind: COMPLETION_MESSAGE_SOURCE } },
    })
    let entryB = readLedger(file).outbox.find((entry) => entry.runId === 'run-b')
    assert.equal(entryB.status, 'pending')
    assert.equal(entryB.messageId, '')
    assert.equal(entryB.lastError, 'message_discarded')
    host.events.emit('agent/created', { agent, source: 'startup' })
    await flush()
    assert.equal(agent.messages.length, 4)
    entryB = readLedger(file).outbox.find((entry) => entry.runId === 'run-b')
    assert.equal(entryB.status, 'sent')
    assert.equal(entryB.attempts, 3)
    assert.notEqual(entryB.messageId, msgB.id, 'retry uses an independent message id')
    assert.equal(agent.messages[3].id, entryB.messageId)
    host.events.emit('session/event', { id: 'sess' }, {
      type: 'user/message',
      data: { id: entryB.messageId, source: { kind: COMPLETION_MESSAGE_SOURCE }, content: agent.messages[3].content },
    })
    assert.equal(readLedger(file).outbox.find((entry) => entry.runId === 'run-b').status, 'delivered')

    // C: agent/disposed requeues an unconfirmed sent item; a new agent/created brings it online again.
    const msgC = messageByRun.get('run-c')
    host.events.emit('agent/disposed', { agent })
    let entryC = readLedger(file).outbox.find((entry) => entry.runId === 'run-c')
    assert.equal(entryC.status, 'pending')
    assert.equal(entryC.messageId, '')
    assert.equal(entryC.lastError, 'agent_disposed')
    agents.live.delete('sess')
    const replacement = fakeAgent()
    agents.live.set('sess', replacement)
    host.events.emit('agent/created', { agent: replacement, source: 'resume' })
    await flush()
    entryC = readLedger(file).outbox.find((entry) => entry.runId === 'run-c')
    assert.equal(entryC.status, 'sent')
    assert.equal(entryC.attempts, 3)
    assert.equal(replacement.messages.length, 1)
    assert.notEqual(entryC.messageId, msgC.id)
    assert.equal(replacement.messages[0].id, entryC.messageId)
    host.events.emit('session/event', { id: 'sess' }, {
      type: 'user/message',
      data: { id: entryC.messageId, source: { kind: COMPLETION_MESSAGE_SOURCE }, content: replacement.messages[0].content },
    })
    stored = readLedger(file)
    assert.equal(stored.outbox.every((entry) => entry.status === 'delivered'), true)
    assert.equal(new Set([msgA.id, entryB.messageId, entryC.messageId]).size, 3)
    assert.equal(host.logs.some((line) => line.includes('outbox startup')), false)
  } finally {
    host.dispose()
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('Host apply holds completions restored in live inbox.nextTurn/nextStep, confirms the original id, and redelivers only the missing one via agent/created', async () => {
  const temp = tempDir()
  const turnId = 'msg-host-turn-restored'
  const stepId = 'msg-host-step-restored'
  const runs = [
    doneRun('run-turn-restored', 'restored turn summary', 'restored turn title'),
    doneRun('run-step-missing', 'missing step summary', 'missing step title'),
  ]
  const turnEntry = pendingCompletion('completion:sess:turn-restored', 'run-turn-restored')
  turnEntry.status = 'sent'
  turnEntry.attempts = 1
  turnEntry.messageId = turnId
  turnEntry.updatedAt = 3500
  const stepEntry = pendingCompletion('completion:sess:step-missing', 'run-step-missing')
  stepEntry.status = 'sent'
  stepEntry.attempts = 1
  stepEntry.messageId = stepId
  stepEntry.updatedAt = 3500
  const file = writeLedger(temp, runs, [turnEntry, stepEntry])
  const agent = fakeAgent()
  let nextTurn = Object.freeze([{
    id: turnId,
    role: 'user',
    content: [{ type: 'text', text: '[外部运行完成] old restored turn' }],
    source: { kind: COMPLETION_MESSAGE_SOURCE },
  }])
  let nextStep = Object.freeze([{
    id: stepId,
    role: 'user',
    content: [{ type: 'text', text: '[外部运行完成] old restored step' }],
    source: { kind: COMPLETION_MESSAGE_SOURCE },
  }])
  let inboxReads = 0
  const inbox = Object.freeze({
    get nextTurn() { inboxReads += 1; return nextTurn },
    get nextStep() { inboxReads += 1; return nextStep },
    hasPending: true,
  })
  Object.defineProperty(agent, 'inbox', { value: inbox, enumerable: true })
  const agents = {
    live: new Map([['sess', agent]]),
    list() { return [...this.live.values()] },
    get(id) { return this.live.get(id) },
  }
  const host = createHost({ temp, agents })
  try {
    await flush()
    assert.ok(inboxReads >= 2, 'startup reconciliation reads both live inbox projections')
    assert.equal(agent.messages.length, 0, 'restored pending completion ids are never resent')
    let stored = readLedger(file)
    let byRun = new Map(stored.outbox.map((entry) => [entry.runId, entry]))
    assert.equal(byRun.get('run-turn-restored').status, 'sent')
    assert.equal(byRun.get('run-turn-restored').messageId, turnId)
    assert.equal(byRun.get('run-turn-restored').attempts, 1)
    assert.equal(byRun.get('run-step-missing').status, 'sent')
    assert.equal(byRun.get('run-step-missing').messageId, stepId)
    assert.equal(byRun.get('run-step-missing').attempts, 1)

    // Resume/lifecycle reconciliation while both old ids are still restored pending must also hold them.
    host.events.emit('agent/created', { agent, source: 'resume' })
    await flush()
    assert.equal(agent.messages.length, 0)
    stored = readLedger(file)
    byRun = new Map(stored.outbox.map((entry) => [entry.runId, entry]))
    assert.equal(byRun.get('run-turn-restored').messageId, turnId)
    assert.equal(byRun.get('run-step-missing').messageId, stepId)

    // The restored turn notice is really consumed: matching user/message confirms the original id with attempts unchanged.
    host.events.emit('session/event', { id: 'sess' }, {
      type: 'user/message',
      seq: 9,
      data: { id: turnId, role: 'user', source: { kind: COMPLETION_MESSAGE_SOURCE }, content: [] },
    })
    stored = readLedger(file)
    byRun = new Map(stored.outbox.map((entry) => [entry.runId, entry]))
    assert.equal(byRun.get('run-turn-restored').status, 'delivered')
    assert.equal(byRun.get('run-turn-restored').messageId, turnId)
    assert.equal(byRun.get('run-turn-restored').attempts, 1)
    assert.equal(agent.messages.length, 0)

    // Simulate DSH not restoring the step notice: the readable live inbox no longer holds its old id.
    nextTurn = Object.freeze([])
    nextStep = Object.freeze([])
    host.events.emit('agent/created', { agent, source: 'resume' })
    await flush()
    assert.equal(agent.messages.length, 1, 'only the un-restored completion is redelivered')
    const sent = agent.messages[0]
    assert.ok(sent.id.length >= 16)
    assert.notEqual(sent.id, stepId, 'redelivery uses a fresh independent message id')
    assert.match(sent.content[0].text, /^\[外部运行完成\]/)
    assert.ok(sent.content[0].text.includes('run-step-missing'))
    assert.ok(sent.content[0].text.includes('missing step summary'))
    stored = readLedger(file)
    byRun = new Map(stored.outbox.map((entry) => [entry.runId, entry]))
    assert.equal(byRun.get('run-step-missing').status, 'sent')
    assert.equal(byRun.get('run-step-missing').messageId, sent.id)
    assert.equal(byRun.get('run-step-missing').attempts, 2)
    assert.equal(byRun.get('run-turn-restored').status, 'delivered')
    assert.equal(byRun.get('run-turn-restored').attempts, 1)

    // Inbox insertion of our own new send is not confirmation and must not trigger another reply.
    host.events.emit('agent/inbox/inserted', { agent, message: sent })
    assert.equal(readLedger(file).outbox.find((entry) => entry.runId === 'run-step-missing').status, 'sent')
    assert.equal(agent.messages.length, 1)

    host.events.emit('session/event', { id: 'sess' }, {
      type: 'user/message',
      seq: 10,
      data: { id: sent.id, role: 'user', source: { kind: COMPLETION_MESSAGE_SOURCE }, content: sent.content },
    })
    stored = readLedger(file)
    byRun = new Map(stored.outbox.map((entry) => [entry.runId, entry]))
    assert.equal(byRun.get('run-step-missing').status, 'delivered')
    assert.equal(byRun.get('run-step-missing').messageId, sent.id)
    assert.equal(byRun.get('run-step-missing').attempts, 2)
    assert.equal(agent.messages.length, 1, 'confirmation never sends another followup')
  } finally {
    host.dispose()
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('Host reload supersedes stale interaction and watchdog reminders; late user/message delivery of their old ids neither revives nor rearms them', async () => {
  const temp = tempDir()
  const runRecord = doneRun('run-reminder-old', 'old reminder summary', 'old reminder title', {
    status: 'running',
    updatedAt: 2500,
  })
  const watchdog = {
    key: 'watchdog:run-reminder-old:1',
    type: 'watchdog',
    status: 'sent',
    sessionId: 'sess',
    runId: 'run-reminder-old',
    runIds: ['run-reminder-old'],
    requestId: '',
    generation: 1,
    attempts: 1,
    createdAt: 3000,
    updatedAt: 3500,
    nextAttemptAt: 0,
    lastError: '',
    messageId: 'msg-old-watchdog-reminder',
    deliveredAt: null,
    codes: ['stalled'],
  }
  const interaction = {
    key: 'interaction:req-old-reminder',
    type: 'interaction',
    status: 'sent',
    sessionId: 'sess',
    runId: 'run-reminder-old',
    runIds: ['run-reminder-old'],
    requestId: 'req-old-reminder',
    generation: 0,
    attempts: 1,
    createdAt: 3000,
    updatedAt: 3500,
    nextAttemptAt: 0,
    lastError: '',
    messageId: 'msg-old-interaction-reminder',
    deliveredAt: null,
    codes: [],
  }
  const file = writeLedger(temp, [runRecord], [watchdog, interaction])
  const agent = fakeAgent()
  const agents = {
    live: new Map([['sess', agent]]),
    list() { return [...this.live.values()] },
    get(id) { return this.live.get(id) },
  }
  const host = createHost({ temp, agents })
  try {
    await flush()
    let stored = readLedger(file)
    assert.equal(stored.outbox.length, 2)
    for (const entry of stored.outbox) {
      assert.equal(entry.status, 'superseded')
      assert.equal(entry.reason, 'reloaded')
      assert.equal(entry.messageId, '')
      assert.equal(entry.attempts, 1)
      assert.equal(entry.deliveredAt, null)
    }
    const run = host.launcher.runs.get('run-reminder-old')
    assert.equal(run.status, 'interrupted')
    assert.equal(host.launcher.getRun('run-reminder-old', 'sess').status, 'interrupted')
    assert.equal(run.warningAutoStopTimer, null)
    assert.deepEqual(host.launcher.listRequests(run.id, 'sess'), [])
    assert.equal(agent.messages.length, 0)

    // DSH may still deliver a reminder that was already accepted into its durable inbox before reload.
    host.events.emit('session/event', { id: 'sess' }, {
      type: 'user/message',
      seq: 20,
      data: {
        id: 'msg-old-watchdog-reminder',
        role: 'user',
        source: { kind: 'antigravity-monitor' },
        content: [{ type: 'text', text: '[外部运行告警] ' + run.id }],
      },
    })
    host.events.emit('session/event', { id: 'sess' }, {
      type: 'user/message',
      seq: 21,
      data: {
        id: 'msg-old-interaction-reminder',
        role: 'user',
        source: { kind: 'antigravity-monitor-interaction' },
        content: [{ type: 'text', text: '[外部运行待决请求] ' + run.id }],
      },
    })
    assert.equal(host.launcher.noteNotificationConfirmed('sess', 'msg-old-interaction-reminder', 'antigravity-monitor-interaction'), false)
    await flush()
    stored = readLedger(file)
    for (const entry of stored.outbox) {
      assert.equal(entry.status, 'superseded')
      assert.equal(entry.reason, 'reloaded')
      assert.equal(entry.messageId, '')
      assert.equal(entry.attempts, 1)
      assert.equal(entry.deliveredAt, null)
    }
    assert.equal(run.status, 'interrupted')
    assert.equal(run.warningAutoStopTimer, null)
    assert.equal(run.warningAutoStopCanceled, false)
    assert.equal(run.notifiedWarningCodes.size, 0)
    assert.deepEqual(host.launcher.listRequests(run.id, 'sess'), [])
    assert.equal(agent.messages.length, 0, 'late old reminder delivery never triggers a new followup')
  } finally {
    host.dispose()
    fs.rmSync(temp, { recursive: true, force: true })
  }
})
