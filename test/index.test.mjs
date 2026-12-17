import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { apply, attachUserResponseListeners, createWatchdogNotifier, createCompletionNotifier, COMPLETION_MESSAGE_SOURCE, STATE_PATH, OPTIONS_PATH, DEFAULTS_PATH, CANCEL_PATH } from '../index.js'
import { RUN_TOOL_NAME } from '../lib/ai-tools.js'

function createHost({ withTools = true, config = {}, workingDirectory = null } = {}) {
  const routes = []
  const disposers = []
  const registered = []
  const eventListeners = new Map()
  const events = {
    on(name, handler) {
      const list = eventListeners.get(name) || []
      list.push(handler)
      eventListeners.set(name, list)
      return () => {
        const index = list.indexOf(handler)
        if (index >= 0) list.splice(index, 1)
      }
    },
    emit(name, ...args) {
      for (const handler of [...(eventListeners.get(name) || [])]) handler(...args)
    },
    count(name) {
      return (eventListeners.get(name) || []).length
    },
  }
  const tools = {
    register(definition) {
      registered.push(definition)
      return () => {
        const index = registered.indexOf(definition)
        if (index >= 0) registered.splice(index, 1)
      }
    },
  }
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
  if (withTools) services.tools = tools
  if (workingDirectory) services.workingDirectory = { get: () => workingDirectory }
  const makeCtx = (available) => ({
    ...available,
    on: events.on,
    logger: { warn() {} },
    effect(callback) {
      const dispose = callback()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    inject(names, callback) {
      if (!names.every(name => services[name] !== undefined)) return
      const extra = {}
      for (const name of names) extra[name] = services[name]
      callback(makeCtx({ ...available, ...extra }))
    },
    get(name) {
      return services[name]
    },
  })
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
    ...config,
  })
  return {
    routes,
    registered,
    events,
    dispose() {
      while (disposers.length) {
        const dispose = disposers.pop()
        try { dispose() } catch { /* cleanup must not throw in tests */ }
      }
    },
  }
}

test('Host registers state, options, defaults and cancel routes plus optional AI tools, without a launch route', () => {
  const host = createHost()
  try {
    assert.deepEqual(host.routes.map(route => route.path), [STATE_PATH, OPTIONS_PATH, DEFAULTS_PATH, CANCEL_PATH])
    assert.equal(host.routes.some(route => route.path.includes('launch')), false)
    assert.ok(host.routes.every(route => route.auth === 'required' && route.kind === 'exact'))
    assert.equal(host.routes.find(route => route.path === OPTIONS_PATH).handler.length, 3)
    assert.equal(host.routes.find(route => route.path === DEFAULTS_PATH).handler.length, 3)
    assert.equal(host.routes.find(route => route.path === CANCEL_PATH).handler.length, 3)
    assert.deepEqual(host.registered.map(definition => definition.name), [
      'list_external_agent_models', 'run_external_agent', 'start_external_agent',
      'wait_external_agent', 'list_external_agent_runs', 'stop_external_agent',
    ])
  } finally {
    host.dispose()
  }
  assert.equal(host.registered.length, 0)
  assert.equal(host.routes.length, 0)
})

test('Host keeps monitoring and settings routes when the optional tools service is absent', () => {
  const host = createHost({ withTools: false })
  try {
    assert.deepEqual(host.routes.map(route => route.path), [STATE_PATH, OPTIONS_PATH, DEFAULTS_PATH, CANCEL_PATH])
    assert.equal(host.registered.length, 0)
  } finally {
    host.dispose()
  }
})

function callRoute(route, { method, url, body, headers, peer = { principal: { kind: 'owner' } } }) {
  return new Promise((resolve) => {
    const req = new EventEmitter()
    req.method = method
    req.url = url
    if (headers) req.headers = headers
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(key, value) { res.headers[key] = value },
      end(payload) {
        resolve({ status: res.statusCode, body: payload ? JSON.parse(payload) : null, headers: res.headers })
      },
    }
    route.handler(req, res, peer)
    if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body)))
    if (method === 'POST') req.emit('end')
  })
}

test('Options and defaults routes expose and persist subagent settings', async () => {
  const temp = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-index-'))
  const previousHome = process.env.DSH_HOME
  let host
  try {
    process.env.DSH_HOME = temp
    host = createHost({ config: {
      agyCommand: '__missing_agy_for_test__',
      codexCommand: '__missing_codex_for_test__',
    } })
    process.env.DSH_HOME = previousHome
    const optionsRoute = host.routes.find(route => route.path === OPTIONS_PATH)
    const defaultsRoute = host.routes.find(route => route.path === DEFAULTS_PATH)

    const options = await callRoute(optionsRoute, { method: 'GET', url: OPTIONS_PATH })
    assert.equal(options.status, 200)
    assert.equal(options.body.defaultPermission, 'readonly')
    assert.deepEqual(options.body.defaults.antigravity, {
      model: 'gemini-4-neon', effort: 'high', source: 'probe',
      allowSubagents: true, maxDepth: 1, maxConcurrent: 4, permission: 'readonly',
    })
    assert.equal(options.body.defaults.codex.allowSubagents, true)
    assert.equal(options.body.defaults.codex.maxDepth, 1)
    assert.equal(options.body.defaults.codex.maxConcurrent, 4)
    assert.equal(options.body.defaults.codex.permission, 'readonly')

    const invalidPermission = await callRoute(defaultsRoute, {
      method: 'POST',
      url: DEFAULTS_PATH,
      body: { harnesses: { antigravity: {
        model: 'gemini-4-neon', effort: 'high', permission: 'admin',
      } } },
    })
    assert.equal(invalidPermission.status, 400)
    assert.equal(invalidPermission.body.error, 'invalidPermission')
    assert.equal(invalidPermission.body.harness, 'antigravity')
    assert.match(invalidPermission.body.message, /permission must be "readonly" or "allow"/)

    const invalid = await callRoute(defaultsRoute, {
      method: 'POST',
      url: DEFAULTS_PATH,
      body: { harnesses: { antigravity: {
        model: 'gemini-4-neon', effort: 'high', allowSubagents: true, maxDepth: 9, maxConcurrent: 4,
      } } },
    })
    assert.equal(invalid.status, 400)
    assert.equal(invalid.body.error, 'invalidMaxDepth')
    assert.equal(invalid.body.harness, 'antigravity')
    assert.match(invalid.body.message, /maxDepth must be an integer between 0 and 8/)

    const saved = await callRoute(defaultsRoute, {
      method: 'POST',
      url: DEFAULTS_PATH,
      body: { harnesses: { antigravity: {
        model: 'gemini-4-neon', effort: 'high', allowSubagents: false, maxDepth: 0, maxConcurrent: 2,
      } } },
    })
    assert.equal(saved.status, 200)
    assert.equal(saved.body.defaults.antigravity.allowSubagents, false)
    assert.equal(saved.body.defaults.antigravity.maxDepth, 0)
    assert.equal(saved.body.defaults.antigravity.maxConcurrent, 2)
    assert.equal(saved.body.defaults.antigravity.permission, 'readonly')
    const file = path.join(temp, 'subagent-monitor', 'defaults.json')
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.equal(stored.harnesses.antigravity.allowSubagents, false)
    assert.equal(stored.harnesses.antigravity.maxDepth, 0)
    assert.equal(stored.harnesses.antigravity.maxConcurrent, 2)
    assert.equal('permission' in stored.harnesses.antigravity, false)

    const savedPermission = await callRoute(defaultsRoute, {
      method: 'POST',
      url: DEFAULTS_PATH,
      body: { harnesses: { antigravity: {
        model: 'gemini-4-neon', effort: 'high', permission: 'allow',
      } } },
    })
    assert.equal(savedPermission.status, 200)
    assert.equal(savedPermission.body.defaults.antigravity.permission, 'allow')
    assert.equal(savedPermission.body.defaults.antigravity.allowSubagents, false)
    assert.equal(savedPermission.body.defaults.antigravity.maxDepth, 0)
    assert.equal(savedPermission.body.defaults.antigravity.maxConcurrent, 2)
    assert.equal(savedPermission.body.defaults.codex.permission, 'readonly')
    const storedPermission = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.equal(storedPermission.harnesses.antigravity.permission, 'allow')

    const reloaded = await callRoute(optionsRoute, { method: 'GET', url: OPTIONS_PATH })
    assert.equal(reloaded.status, 200)
    assert.equal(reloaded.body.defaults.antigravity.allowSubagents, false)
    assert.equal(reloaded.body.defaults.antigravity.maxDepth, 0)
    assert.equal(reloaded.body.defaults.antigravity.maxConcurrent, 2)
    assert.equal(reloaded.body.defaults.antigravity.permission, 'allow')
    assert.equal(reloaded.body.defaults.codex.permission, 'readonly')

    const forbidden = await callRoute(optionsRoute, {
      method: 'GET', url: OPTIONS_PATH, peer: { principal: { kind: 'guest' } },
    })
    assert.equal(forbidden.status, 403)
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    host?.dispose()
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('Options permissions fall back to config defaultPermission and saved values win per harness', async () => {
  const temp = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-index-'))
  const previousHome = process.env.DSH_HOME
  let host
  try {
    process.env.DSH_HOME = temp
    host = createHost({ config: {
      agyCommand: '__missing_agy_for_test__',
      codexCommand: '__missing_codex_for_test__',
      defaultPermission: 'allow',
    } })
    process.env.DSH_HOME = previousHome
    const optionsRoute = host.routes.find(route => route.path === OPTIONS_PATH)
    const defaultsRoute = host.routes.find(route => route.path === DEFAULTS_PATH)

    const options = await callRoute(optionsRoute, { method: 'GET', url: OPTIONS_PATH })
    assert.equal(options.status, 200)
    assert.equal(options.body.defaultPermission, 'allow')
    assert.equal(options.body.defaults.antigravity.permission, 'allow')
    assert.equal(options.body.defaults.codex.permission, 'allow')

    const saved = await callRoute(defaultsRoute, {
      method: 'POST',
      url: DEFAULTS_PATH,
      body: { harnesses: { antigravity: {
        model: 'gemini-4-neon', effort: 'high', permission: 'readonly',
      } } },
    })
    assert.equal(saved.status, 200)
    assert.equal(saved.body.defaults.antigravity.permission, 'readonly')
    assert.equal(saved.body.defaults.codex.permission, 'allow')

    const reloaded = await callRoute(optionsRoute, { method: 'GET', url: OPTIONS_PATH })
    assert.equal(reloaded.status, 200)
    assert.equal(reloaded.body.defaults.antigravity.permission, 'readonly')
    assert.equal(reloaded.body.defaults.codex.permission, 'allow')
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    host?.dispose()
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('Options and defaults routes expose and persist the effective auto-compaction threshold', async () => {
  const temp = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-index-'))
  const previousHome = process.env.DSH_HOME
  let host
  try {
    process.env.DSH_HOME = temp
    host = createHost({ config: {
      agyCommand: '__missing_agy_for_test__',
      codexCommand: '__missing_codex_for_test__',
      autoCompactThresholdTokens: 250000,
    } })
    process.env.DSH_HOME = previousHome
    const optionsRoute = host.routes.find(route => route.path === OPTIONS_PATH)
    const defaultsRoute = host.routes.find(route => route.path === DEFAULTS_PATH)

    const options = await callRoute(optionsRoute, { method: 'GET', url: OPTIONS_PATH })
    assert.equal(options.status, 200)
    assert.equal(options.body.autoCompactThresholdTokens, 250000)

    const invalid = await callRoute(defaultsRoute, {
      method: 'POST',
      url: DEFAULTS_PATH,
      body: { autoCompactThresholdTokens: 'abc', harnesses: { antigravity: { model: 'gemini-4-neon', effort: 'high' } } },
    })
    assert.equal(invalid.status, 400)
    assert.equal(invalid.body.error, 'invalidAutoCompactThreshold')
    assert.match(invalid.body.message, /autoCompactThresholdTokens/)

    const negative = await callRoute(defaultsRoute, {
      method: 'POST',
      url: DEFAULTS_PATH,
      body: { autoCompactThresholdTokens: -5, harnesses: { antigravity: { model: 'gemini-4-neon', effort: 'high' } } },
    })
    assert.equal(negative.status, 400)
    assert.equal(negative.body.error, 'invalidAutoCompactThreshold')

    const disabled = await callRoute(defaultsRoute, {
      method: 'POST',
      url: DEFAULTS_PATH,
      body: { autoCompactThresholdTokens: 0, harnesses: { antigravity: { model: 'gemini-4-neon', effort: 'high' } } },
    })
    assert.equal(disabled.status, 200)
    assert.equal(disabled.body.autoCompactThresholdTokens, 0)
    const file = path.join(temp, 'subagent-monitor', 'defaults.json')
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).autoCompactThresholdTokens, 0)

    const reloaded = await callRoute(optionsRoute, { method: 'GET', url: OPTIONS_PATH })
    assert.equal(reloaded.status, 200)
    assert.equal(reloaded.body.autoCompactThresholdTokens, 0)

    const kept = await callRoute(defaultsRoute, {
      method: 'POST',
      url: DEFAULTS_PATH,
      body: { harnesses: { antigravity: { model: 'gemini-4-neon', effort: 'high' } } },
    })
    assert.equal(kept.status, 200)
    assert.equal(kept.body.autoCompactThresholdTokens, 0)
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).autoCompactThresholdTokens, 0)

    const changed = await callRoute(defaultsRoute, {
      method: 'POST',
      url: DEFAULTS_PATH,
      body: { autoCompactThresholdTokens: 180000 },
    })
    assert.equal(changed.status, 200)
    assert.equal(changed.body.autoCompactThresholdTokens, 180000)
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.equal(stored.autoCompactThresholdTokens, 180000)
    assert.equal(stored.harnesses.antigravity.model, 'gemini-4-neon')
    const finalOptions = await callRoute(optionsRoute, { method: 'GET', url: OPTIONS_PATH })
    assert.equal(finalOptions.body.autoCompactThresholdTokens, 180000)
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    host?.dispose()
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('watchdog notifier follows only the owning session live agent with a user-visible message', () => {
  const calls = { 'sess-a': [], 'sess-b': [] }
  const agents = {
    'sess-a': { followup(message) { calls['sess-a'].push(message) } },
    'sess-b': { followup(message) { calls['sess-b'].push(message) } },
  }
  const ctx = {
    get(name) {
      return name === 'agents' ? { get: (id) => agents[id] } : undefined
    },
  }
  const notify = createWatchdogNotifier(ctx)
  const run = { id: 'run-1', sessionId: 'sess-a', harness: 'codex', model: 'm', effort: 'high', cwd: 'C:\\work' }

  notify(run, [{ code: 'stalled', inactiveMs: 30001 }], '提醒内容')
  assert.equal(calls['sess-a'].length, 1)
  assert.equal(calls['sess-b'].length, 0)
  const message = calls['sess-a'][0]
  assert.equal(message.role, 'user')
  assert.equal(typeof message.id, 'string')
  assert.ok(message.id.length >= 16)
  assert.deepEqual(message.content, [{ type: 'text', text: '提醒内容' }])
  assert.deepEqual(message.source, { kind: 'antigravity-monitor' })

  notify(run, [], '第二条')
  assert.equal(calls['sess-a'].length, 2)
  assert.notEqual(calls['sess-a'][1].id, message.id)
  assert.equal(calls['sess-b'].length, 0)

  assert.throws(() => notify({ ...run, sessionId: 'sess-missing' }, [], 'x'), /no live agent/)
  assert.throws(() => notify({ ...run, sessionId: '' }, [], 'x'), /missing session id/)
  assert.equal(calls['sess-a'].length, 2)
  assert.equal(calls['sess-b'].length, 0)

  assert.throws(() => createWatchdogNotifier({ get: () => undefined })(run, [], 'x'), /no live agent/)

  const failing = createWatchdogNotifier({ get: () => ({ get: () => ({ followup() { throw new Error('queue failed') } }) }) })
  assert.throws(() => failing(run, [], 'x'), /queue failed/)
})

test('completion notifier follows only the owning session live agent with a distinct non-user source', () => {
  const calls = { 'sess-a': [], 'sess-b': [] }
  const agents = {
    'sess-a': { followup(message) { calls['sess-a'].push(message) } },
    'sess-b': { followup(message) { calls['sess-b'].push(message) } },
  }
  const ctx = {
    get(name) {
      return name === 'agents' ? { get: (id) => agents[id] } : undefined
    },
  }
  const notify = createCompletionNotifier(ctx)
  notify('sess-a', '完成内容')

  assert.equal(calls['sess-a'].length, 1)
  assert.equal(calls['sess-b'].length, 0)
  const message = calls['sess-a'][0]
  assert.equal(message.role, 'user')
  assert.equal(typeof message.id, 'string')
  assert.ok(message.id.length >= 16)
  assert.deepEqual(message.content, [{ type: 'text', text: '完成内容' }])
  assert.deepEqual(message.source, { kind: COMPLETION_MESSAGE_SOURCE })
  assert.notEqual(COMPLETION_MESSAGE_SOURCE, 'user')
  assert.notEqual(COMPLETION_MESSAGE_SOURCE, 'antigravity-monitor')

  notify('sess-b', '第二条')
  assert.equal(calls['sess-b'].length, 1)
  assert.notEqual(calls['sess-b'][0].id, message.id)

  assert.throws(() => notify('', 'x'), /missing session id/)
  assert.throws(() => notify('sess-missing', 'x'), /no live agent/)
  assert.throws(() => createCompletionNotifier({ get: () => undefined })('sess-a', 'x'), /no live agent/)
  assert.throws(() => createCompletionNotifier({ get: () => ({ get: () => ({}) }) })('sess-a', 'x'), /agent followup unavailable/)
  const failing = createCompletionNotifier({ get: () => ({ get: () => ({ followup() { throw new Error('queue failed') } }) }) })
  assert.throws(() => failing('sess-a', 'x'), /queue failed/)
  assert.equal(calls['sess-a'].length, 1)
  assert.equal(calls['sess-b'].length, 1)
})

test('completion notices are neither user responses nor delivered reminders', () => {
  const calls = []
  const reminders = []
  const listeners = new Map()
  const ctx = {
    on(name, handler) {
      const list = listeners.get(name) || []
      list.push(handler)
      listeners.set(name, list)
      return () => {
        const index = list.indexOf(handler)
        if (index >= 0) list.splice(index, 1)
      }
    },
  }
  const detach = attachUserResponseListeners(ctx, {
    noteUserResponse: (sessionId) => { calls.push(sessionId); return true },
    noteReminderDelivered: (sessionId, text) => { reminders.push({ sessionId, text }); return true },
  })
  const emit = (name, ...args) => {
    for (const handler of [...(listeners.get(name) || [])]) handler(...args)
  }

  emit('agent/inbox/inserted', {
    agent: { id: 'sess-a' },
    message: { id: 'm1', role: 'user', content: [], source: { kind: COMPLETION_MESSAGE_SOURCE } },
  })
  emit('session/event', { id: 'sess-a' }, {
    type: 'user/message',
    data: {
      id: 'm2', role: 'user', source: { kind: COMPLETION_MESSAGE_SOURCE },
      content: [{ type: 'text', text: '[外部运行完成]\n- runId：run-xyz' }],
    },
  })
  assert.deepEqual(calls, [], 'completion notices are not treated as real user responses')
  assert.deepEqual(reminders, [], 'completion notices do not arm warning auto-stop')

  emit('agent/inbox/inserted', {
    agent: { id: 'sess-a' },
    message: { id: 'm3', role: 'user', content: [], source: { kind: 'user' } },
  })
  assert.deepEqual(calls, ['sess-a'])
  detach()
})

test('Host wires real user-message events and delivered reminders to launcher tracking and cleans up on dispose', () => {
  const calls = []
  const reminders = []
  const launcher = {
    noteUserResponse: (sessionId) => { calls.push(sessionId); return true },
    noteReminderDelivered: (sessionId, text) => { reminders.push({ sessionId, text }); return true },
  }
  const removers = []
  const listeners = new Map()
  const ctx = {
    on(name, handler) {
      const list = listeners.get(name) || []
      list.push(handler)
      listeners.set(name, list)
      const remove = () => {
        const index = list.indexOf(handler)
        if (index >= 0) list.splice(index, 1)
      }
      removers.push(remove)
      return remove
    },
  }
  const detach = attachUserResponseListeners(ctx, launcher)
  const emit = (name, ...args) => {
    for (const handler of [...(listeners.get(name) || [])]) handler(...args)
  }

  emit('agent/inbox/inserted', {
    agent: { id: 'sess-a' },
    message: { id: 'm1', role: 'user', content: [], source: { kind: 'user' } },
  })
  assert.deepEqual(calls, ['sess-a'])

  emit('agent/inbox/inserted', {
    agent: { id: 'sess-a' },
    message: { id: 'm2', role: 'user', content: [], source: { kind: 'antigravity-monitor' } },
  })
  emit('agent/inbox/inserted', {
    agent: { id: 'sess-a' },
    message: { id: 'm3', role: 'user', content: [], source: { kind: 'schedule' } },
  })
  assert.deepEqual(calls, ['sess-a'], 'plugin reminders and other non-user sources are ignored')
  assert.deepEqual(reminders, [], 'queued reminders in the inbox do not arm auto-stop')

  emit('agent/inbox/inserted', {
    agent: { id: 'sess-b' },
    message: { id: 'm4', role: 'user', content: [], source: { kind: 'user' } },
  })
  assert.deepEqual(calls, ['sess-a', 'sess-b'])

  emit('session/event', { id: 'sess-c' }, {
    type: 'user/message',
    data: { id: 'm5', role: 'user', content: [], source: { kind: 'user' } },
  })
  emit('session/event', { id: 'sess-c' }, {
    type: 'user/message',
    data: {
      id: 'm6', role: 'user', source: { kind: 'antigravity-monitor' },
      content: [{ type: 'image', text: 'ignored' }, { type: 'text', text: '[外部运行告警]' }, { type: 'text', text: '- runId：run-xyz' }],
    },
  })
  emit('session/event', { id: 'sess-c' }, { type: 'assistant/message', data: {} })
  assert.deepEqual(calls, ['sess-a', 'sess-b', 'sess-c'], 'plugin reminders are not treated as user responses')
  assert.deepEqual(reminders, [{ sessionId: 'sess-c', text: '[外部运行告警]\n- runId：run-xyz' }])

  detach()
  assert.ok(removers.every(remove => typeof remove === 'function'))
  assert.equal([...listeners.values()].every(list => list.length === 0), true)
  emit('agent/inbox/inserted', {
    agent: { id: 'sess-d' },
    message: { id: 'm7', role: 'user', content: [], source: { kind: 'user' } },
  })
  emit('session/event', { id: 'sess-d' }, {
    type: 'user/message',
    data: { id: 'm8', role: 'user', content: [{ type: 'text', text: '- runId：run-other' }], source: { kind: 'antigravity-monitor' } },
  })
  assert.deepEqual(calls, ['sess-a', 'sess-b', 'sess-c'], 'listeners are removed after dispose')
  assert.equal(reminders.length, 1)
})

test('Host registers and disposes the user-response event listeners through ctx.effect', () => {
  const host = createHost({ withTools: false })
  try {
    assert.equal(host.events.count('agent/inbox/inserted'), 1)
    assert.equal(host.events.count('session/event'), 1)
  } finally {
    host.dispose()
  }
  assert.equal(host.events.count('agent/inbox/inserted'), 0)
  assert.equal(host.events.count('session/event'), 0)
})

test('Cancel route enforces owner, method, body format and missing-run responses', async () => {
  const host = createHost({ withTools: false })
  try {
    const route = host.routes.find(item => item.path === CANCEL_PATH)
    const owner = { principal: { kind: 'owner' } }
    const forbidden = await callRoute(route, { method: 'GET', url: CANCEL_PATH, peer: { principal: { kind: 'guest' } } })
    assert.equal(forbidden.status, 403)
    assert.equal(forbidden.body.error, 'forbidden')

    const wrongMethod = await callRoute(route, { method: 'GET', url: CANCEL_PATH, peer: owner })
    assert.equal(wrongMethod.status, 405)
    assert.equal(wrongMethod.headers.allow, 'POST')

    const emptyBody = await callRoute(route, { method: 'POST', url: CANCEL_PATH, peer: owner })
    assert.equal(emptyBody.status, 400)
    assert.equal(emptyBody.body.error, 'invalidBody')

    const invalidBody = await callRoute(route, { method: 'POST', url: CANCEL_PATH, body: [], peer: owner })
    assert.equal(invalidBody.status, 400)
    assert.equal(invalidBody.body.error, 'invalidBody')

    const invalidSession = await callRoute(route, {
      method: 'POST', url: CANCEL_PATH, body: { sessionId: 'bad id', launchId: 'l1' }, peer: owner,
    })
    assert.equal(invalidSession.status, 400)
    assert.equal(invalidSession.body.error, 'invalidSession')

    const invalidLaunch = await callRoute(route, {
      method: 'POST', url: CANCEL_PATH, body: { sessionId: 'sess', launchId: '' }, peer: owner,
    })
    assert.equal(invalidLaunch.status, 400)
    assert.equal(invalidLaunch.body.error, 'invalidLaunch')

    const missing = await callRoute(route, {
      method: 'POST', url: CANCEL_PATH, body: { sessionId: 'sess', launchId: 'unknown-launch' }, peer: owner,
    })
    assert.equal(missing.status, 404)
    assert.equal(missing.body.error, 'notFound')
  } finally {
    host.dispose()
  }
})

test('Cancel route stops a running launcher run, releases listeners and reports notRunning afterwards', async () => {
  const temp = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-cancel-'))
  const previousHome = process.env.DSH_HOME
  let host
  try {
    process.env.DSH_HOME = temp
    const fakeAcp = path.join(import.meta.dirname, '..', 'test-fixtures', 'fake-hanging-acp.mjs')
    host = createHost({
      config: { agyCommand: fakeAcp, codexCommand: '__missing_codex_for_test__', probeTimeoutMs: 5000 },
      workingDirectory: temp,
    })
    process.env.DSH_HOME = previousHome
    const stateRoute = host.routes.find(route => route.path === STATE_PATH)
    const cancelRoute = host.routes.find(route => route.path === CANCEL_PATH)
    const runTool = host.registered.find(definition => definition.name === RUN_TOOL_NAME)
    const exec = { agent: { session: { id: 'cancel-session' } }, signal: new AbortController().signal }
    const runPromise = runTool.execute({ agent: 'antigravity', prompt: 'Hang until cancelled' }, exec)
    runPromise.catch(() => {})
    let running = null
    for (let attempt = 0; attempt < 200 && !running; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 25))
      const state = await callRoute(stateRoute, { method: 'GET', url: STATE_PATH + '?sessionId=cancel-session' })
      running = state.body.runs.find(run => run.status === 'running')
    }
    assert.ok(running, 'running run appears in session state')
    assert.equal(running.cancellable, true)
    assert.ok(running.launchId)

    const cancelled = await callRoute(cancelRoute, {
      method: 'POST', url: CANCEL_PATH, body: { sessionId: 'cancel-session', launchId: running.launchId },
    })
    assert.equal(cancelled.status, 200)
    assert.deepEqual(cancelled.body, { ok: true })

    const again = await callRoute(cancelRoute, {
      method: 'POST', url: CANCEL_PATH, body: { sessionId: 'cancel-session', launchId: running.launchId },
    })
    assert.equal(again.status, 409)
    assert.equal(again.body.error, 'notRunning')

    const snapshot = await callRoute(stateRoute, { method: 'GET', url: STATE_PATH + '?sessionId=cancel-session' })
    const ended = snapshot.body.runs.find(run => run.key === running.key)
    assert.equal(ended.status, 'failed')
    assert.equal(ended.errorCode, 'cancelled')
    assert.equal(ended.cancellable, undefined)
    assert.equal(ended.launchId, undefined)

    await assert.rejects(runPromise, /cancelled/)
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    host?.dispose()
    for (let attempt = 0; attempt < 50; attempt += 1) {
      try {
        fs.rmSync(temp, { recursive: true, force: true })
        break
      } catch (error) {
        if (attempt === 49) throw error
        await new Promise(resolve => setTimeout(resolve, 100))
      }
    }
  }
})

test('State route returns weak ETag and responds with 304 Not Modified when unchanged', async () => {
  const host = createHost({ withTools: false })
  try {
    const stateRoute = host.routes.find(item => item.path === STATE_PATH)
    const first = await callRoute(stateRoute, { method: 'GET', url: STATE_PATH + '?sessionId=etag-session' })
    assert.equal(first.status, 200)
    assert.ok(typeof first.headers.etag === 'string' && first.headers.etag.startsWith('W/"'))
    assert.deepEqual(first.body.runs, [])

    const second = await callRoute(stateRoute, {
      method: 'GET',
      url: STATE_PATH + '?sessionId=etag-session',
      headers: { 'if-none-match': first.headers.etag },
    })
    assert.equal(second.status, 304)
    assert.equal(second.body, null)
    assert.equal(second.headers.etag, first.headers.etag)

    const uncached = await callRoute(stateRoute, {
      method: 'GET',
      url: STATE_PATH + '?sessionId=etag-session',
    })
    assert.equal(uncached.status, 200)
    assert.deepEqual(uncached.body.runs, [])
    assert.equal(uncached.headers.etag, first.headers.etag)
  } finally {
    host.dispose()
  }
})
