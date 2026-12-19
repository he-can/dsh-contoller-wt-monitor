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
    followup(message) {
      this.messages.push(message)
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
