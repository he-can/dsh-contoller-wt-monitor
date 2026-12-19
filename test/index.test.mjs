import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { apply, attachUserResponseListeners, createWatchdogNotifier, createCompletionNotifier, createInteractionNotifier, buildCachedStateSegments, serializeCachedState, COMPLETION_MESSAGE_SOURCE, INTERACTION_MESSAGE_SOURCE, STATE_PATH, CONVERSATIONS_PATH, OPTIONS_PATH, DEFAULTS_PATH, CANCEL_PATH, ANSWER_PATH, DETAILS_PATH } from '../index.js'
import { RUN_TOOL_NAME } from '../lib/ai-tools.js'
import { Monitor } from '../lib/monitor.js'
import { Launcher } from '../lib/launcher.js'

function createHost({ withTools = true, config = {}, workingDirectory = null, workspaceRegistry = null } = {}) {
  const previousHome = process.env.DSH_HOME
  const explicitHome = typeof previousHome === 'string' ? previousHome.trim() : ''
  const defaultRealHome = path.join(os.homedir(), '.dsh')
  const useExplicit = explicitHome && path.resolve(explicitHome).toLowerCase() !== path.resolve(defaultRealHome).toLowerCase()
  const isolatedHome = useExplicit ? explicitHome : fs.mkdtempSync(path.join(os.tmpdir(), 'agm-index-host-'))
  process.env.DSH_HOME = isolatedHome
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
  if (workspaceRegistry) services.workspaceRegistry = workspaceRegistry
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
      ...config,
    })
  } finally {
    Monitor.prototype.start = originalMonitorStart
    Launcher.prototype.startWatchdog = originalWatchdogStart
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
  }
  // Index route tests must never scan the host's real ~/.gemini, ~/.codex or ~/.dsh logs.
  if (captured.monitor) {
    captured.monitor.promptsForSession = () => ({ found: false, prompts: [], normalized: [], version: 0 })
    captured.monitor.findSessionFile = () => null
  }
  return {
    routes,
    registered,
    events,
    monitor: captured.monitor,
    launcher: captured.launcher,
    home: isolatedHome,
    dispose() {
      while (disposers.length) {
        const dispose = disposers.pop()
        try { dispose() } catch { /* cleanup must not throw in tests */ }
      }
      if (!useExplicit) {
        try { fs.rmSync(isolatedHome, { recursive: true, force: true }) } catch { /* best-effort temp cleanup */ }
      }
    },
  }
}

test('Host registers state, options, defaults, cancel and answer routes plus optional AI tools, without a launch route', () => {
  const host = createHost()
  try {
    assert.deepEqual(host.routes.map(route => route.path), [STATE_PATH, CONVERSATIONS_PATH, OPTIONS_PATH, DEFAULTS_PATH, CANCEL_PATH, ANSWER_PATH, DETAILS_PATH])
    assert.equal(host.routes.some(route => route.path.includes('launch')), false)
    assert.ok(host.routes.every(route => route.auth === 'required' && route.kind === 'exact'))
    const answerRoute = host.routes.find(route => route.path === ANSWER_PATH)
    assert.ok(answerRoute)
    assert.equal(answerRoute.auth, 'required')
    assert.equal(answerRoute.kind, 'exact')
    assert.equal(answerRoute.handler.length, 3)
    assert.equal(host.routes.find(route => route.path === OPTIONS_PATH).handler.length, 3)
    assert.equal(host.routes.find(route => route.path === DEFAULTS_PATH).handler.length, 3)
    assert.equal(host.routes.find(route => route.path === CANCEL_PATH).handler.length, 3)
    assert.deepEqual(host.registered.map(definition => definition.name), [
      'list_external_agent_models', 'run_external_agent', 'start_external_agent',
      'wait_external_agent', 'list_external_agent_runs', 'stop_external_agent',
      'steer_external_agent', 'continue_external_agent', 'cleanup_external_agent_workspace',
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
    assert.deepEqual(host.routes.map(route => route.path), [STATE_PATH, CONVERSATIONS_PATH, OPTIONS_PATH, DEFAULTS_PATH, CANCEL_PATH, ANSWER_PATH, DETAILS_PATH])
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

test('Conversations route returns only owner-visible navigation metadata and validates requests before reading it', async () => {
  const host = createHost()
  try {
    const route = host.routes.find(item => item.path === CONVERSATIONS_PATH)
    assert.equal(route.auth, 'required')
    const url = CONVERSATIONS_PATH + '?sessionId=current'
    host.launcher.now = () => 9000
    const empty = await callRoute(route, { method: 'GET', url })
    assert.deepEqual(empty.body, { generatedAt: 9000, currentSessionId: 'current', conversations: [] })
    host.launcher.runs.set('run', {
      id: 'run', externalId: 'thread-1', sessionId: 'history', status: 'done', harness: 'codex', model: 'model', effort: 'high',
      cwd: 'C:/private-parent/demo', startedAt: 100, updatedAt: 500,
      prompt: 'Safe fixture title ' + 'x'.repeat(150) + ' PROMPT_TAIL',
      summary: 'SECRET_SUMMARY', steps: ['SECRET_STEP'], requests: ['SECRET_ANSWER'],
    })
    let reads = 0
    const list = host.launcher.listConversations.bind(host.launcher)
    host.launcher.listConversations = (...args) => { reads += 1; return list(...args) }
    for (const peer of [null, { principal: { kind: 'guest' } }]) {
      const result = await callRoute(route, { method: 'GET', url, peer })
      assert.equal(result.status, 403)
      assert.deepEqual(result.body, { error: 'forbidden' })
    }
    const method = await callRoute(route, { method: 'POST', url })
    assert.equal(method.status, 405)
    assert.equal(method.headers.allow, 'GET')
    for (const suffix of ['', '?sessionId=', '?sessionId=bad%2Fpath', '?sessionId=current&sessionId=history', '?sessionId=' + 'a'.repeat(129)]) {
      const result = await callRoute(route, { method: 'GET', url: CONVERSATIONS_PATH + suffix })
      assert.equal(result.status, 400)
      assert.deepEqual(result.body, { error: 'invalidSession' })
    }
    assert.equal(reads, 0)
    const result = await callRoute(route, { method: 'GET', url })
    assert.equal(result.status, 200)
    assert.equal(result.headers['cache-control'], 'no-store')
    assert.equal(reads, 1)
    const [entry] = result.body.conversations
    assert.equal(entry.title.length, 110)
    assert.match(entry.title, /^Safe fixture title/)
    assert.deepEqual(entry, {
      conversationId: 'codex:thread-1', sessionId: 'history', isCurrent: false, title: entry.title, workspace: 'demo', worktree: false,
      harness: 'codex', model: 'model', effort: 'high', runCount: 1, runningCount: 0, updatedAt: 500, status: 'done',
    })
    assert.doesNotMatch(result.raw, /private-parent|PROMPT_TAIL|SECRET_/)
  } finally {
    host.dispose()
  }
})

test('Conversations route attaches the owning DSH workspace from the workspace registry to each conversation', async () => {
  const host = createHost({ workspaceRegistry: { list: () => [
    { id: 'ws-dsh', title: 'dsh-contoller', sessionIds: ['history', 'current'] },
    { id: 'ws-edge', title: 'edgeever', sessionIds: ['other'] },
  ] } })
  try {
    const route = host.routes.find(item => item.path === CONVERSATIONS_PATH)
    host.launcher.runs.set('run-a', {
      id: 'run-a', externalId: 'thread-a', sessionId: 'history', status: 'done', harness: 'codex',
      cwd: 'C:\\Users\\had\\Desktop\\project\\dsh-contoller-wt-context-top', startedAt: 100, updatedAt: 500,
    })
    host.launcher.runs.set('run-b', {
      id: 'run-b', externalId: 'thread-b', sessionId: 'unregistered', status: 'done', harness: 'codex',
      cwd: 'C:\\some\\folder', startedAt: 100, updatedAt: 400,
    })
    const result = await callRoute(route, { method: 'GET', url: CONVERSATIONS_PATH + '?sessionId=current' })
    assert.equal(result.status, 200)
    const byId = new Map(result.body.conversations.map(item => [item.conversationId, item]))
    assert.equal(byId.get('codex:thread-a').parentWorkspace, 'dsh-contoller')
    assert.equal(byId.get('codex:thread-a').parentWorkspaceId, 'ws-dsh')
    assert.equal(byId.get('codex:thread-a').workspace, 'dsh-contoller-wt-context-top')
    assert.equal(Object.hasOwn(byId.get('codex:thread-b'), 'parentWorkspace'), false)
    assert.equal(byId.get('codex:thread-b').workspace, 'folder')
    assert.deepEqual(result.body.currentWorkspace, { id: 'ws-dsh', title: 'dsh-contoller' })
  } finally {
    host.dispose()
  }
})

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
    assert.match(invalidPermission.body.message, /permission must be "readonly", "auto", or "allow"/)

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

function withinDeadline(promise, ms, message) {
  let timer
  return Promise.race([
    promise,
    new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error(message)), ms) }),
  ]).finally(() => clearTimeout(timer))
}

function probeQueue() {
  const queues = { antigravity: [], codex: [] }
  const calls = { antigravity: 0, codex: 0 }
  const live = (id) => ({
    models: [{ id, name: id, defaultEffort: 'low', efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] }],
    defaultModel: id,
    defaultEffort: 'low',
  })
  const entry = (kind) => {
    let resolve
    let reject
    const promise = new Promise((res, rej) => { resolve = res; reject = rej })
    const next = { kind, promise, resolve, reject }
    queues[kind].push(next)
    return next
  }
  return {
    calls,
    live,
    pair() {
      return { antigravity: entry('antigravity'), codex: entry('codex') }
    },
    actions: {
      antigravity: async () => {
        calls.antigravity += 1
        const next = queues.antigravity.shift()
        assert.ok(next, 'unexpected antigravity probe')
        return next.promise
      },
      codex: async () => {
        calls.codex += 1
        const next = queues.codex.shift()
        assert.ok(next, 'unexpected codex probe')
        return next.promise
      },
    },
  }
}

test('Options and defaults routes return prompt pending snapshots and save without waiting for background probes', async () => {
  const temp = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-index-'))
  const previousHome = process.env.DSH_HOME
  const pending = {}
  pending.antigravity = new Promise(resolve => { pending.resolveAntigravity = resolve })
  pending.codex = new Promise(resolve => { pending.resolveCodex = resolve })
  let host
  try {
    process.env.DSH_HOME = temp
    host = createHost({ config: { agyCommand: 'agy', codexCommand: 'codex' } })
    process.env.DSH_HOME = previousHome
    let agyCalls = 0
    let codexCalls = 0
    host.launcher.probeActions = {
      antigravity: async () => { agyCalls += 1; return pending.antigravity },
      codex: async () => { codexCalls += 1; return pending.codex },
    }
    const optionsRoute = host.routes.find(route => route.path === OPTIONS_PATH)
    const defaultsRoute = host.routes.find(route => route.path === DEFAULTS_PATH)

    const first = await withinDeadline(callRoute(optionsRoute, { method: 'GET', url: OPTIONS_PATH }), 300, 'options snapshot waited for the slow probes')
    assert.equal(first.status, 200)
    assert.equal(first.body.pending, true)
    assert.equal(first.body.harnesses.antigravity.source, 'pending')
    assert.equal(first.body.harnesses.codex.source, 'pending')
    assert.equal(first.body.harnesses.antigravity.defaultModel, 'gemini-4-neon')
    assert.equal(first.body.harnesses.codex.defaultModel, 'deepseek-v4.1-flash')
    assert.equal(first.body.defaults.antigravity.model, 'gemini-4-neon')
    assert.equal(first.body.defaults.codex.model, 'deepseek-v4.1-flash')
    assert.equal(agyCalls, 1)
    assert.equal(codexCalls, 1)

    const second = await withinDeadline(callRoute(optionsRoute, { method: 'GET', url: OPTIONS_PATH }), 300, 'repeated snapshot waited for the slow probes')
    assert.equal(second.status, 200)
    assert.equal(second.body.pending, true)
    assert.equal(agyCalls, 1, 'polling pending snapshots does not start another probe')
    assert.equal(codexCalls, 1)

    const saved = await withinDeadline(callRoute(defaultsRoute, {
      method: 'POST',
      url: DEFAULTS_PATH,
      body: {
        autoCompactThresholdTokens: 180000,
        harnesses: {
          antigravity: { model: 'agy-live-model', effort: 'low', permission: 'allow', allowSubagents: false, maxDepth: 0, maxConcurrent: 2 },
          codex: { model: 'codex-live-model', effort: 'low', permission: 'readonly' },
        },
      },
    }), 300, 'pending save waited for the slow probes')
    assert.equal(saved.status, 200, 'pending placeholder skips live-list validation and does not await probes')
    assert.equal(saved.body.pending, true)
    assert.equal(saved.body.defaults.antigravity.model, 'agy-live-model')
    assert.equal(saved.body.defaults.antigravity.effort, 'low')
    assert.equal(saved.body.defaults.antigravity.source, 'saved')
    assert.equal(saved.body.defaults.antigravity.permission, 'allow')
    assert.equal(saved.body.defaults.antigravity.allowSubagents, false)
    assert.equal(saved.body.defaults.antigravity.maxDepth, 0)
    assert.equal(saved.body.defaults.antigravity.maxConcurrent, 2)
    assert.equal(saved.body.defaults.codex.model, 'codex-live-model')
    assert.equal(saved.body.defaults.codex.source, 'saved')
    assert.equal(saved.body.autoCompactThresholdTokens, 180000)
    assert.equal(agyCalls, 1)
    assert.equal(codexCalls, 1)
    const file = path.join(temp, 'subagent-monitor', 'defaults.json')
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.equal(stored.harnesses.antigravity.model, 'agy-live-model')
    assert.equal(stored.harnesses.antigravity.permission, 'allow')
    assert.equal(stored.harnesses.antigravity.maxDepth, 0)
    assert.equal(stored.harnesses.codex.model, 'codex-live-model')
    assert.equal(stored.autoCompactThresholdTokens, 180000, 'pending save is already on disk before either probe resolves')

    pending.resolveAntigravity({
      models: [{ id: 'agy-live-model', name: 'Agy Live', defaultEffort: 'low', efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] }],
      defaultModel: 'agy-live-model',
      defaultEffort: 'low',
    })
    pending.resolveCodex({
      models: [{ id: 'codex-live-model', name: 'Codex Live', defaultEffort: 'low', efforts: [{ id: 'low', name: 'low' }, { id: 'high', name: 'high' }] }],
      defaultModel: 'codex-live-model',
      defaultEffort: 'low',
    })
    await new Promise(resolve => setImmediate(resolve))
    const final = await callRoute(optionsRoute, { method: 'GET', url: OPTIONS_PATH })
    assert.equal(final.status, 200)
    assert.equal(final.body.pending, false)
    assert.equal(final.body.harnesses.antigravity.source, 'live')
    assert.equal(final.body.harnesses.codex.source, 'live')
    assert.deepEqual(final.body.harnesses.antigravity.models.map(model => model.id), ['agy-live-model'])
    assert.deepEqual(final.body.harnesses.codex.models.map(model => model.id), ['codex-live-model'])
    assert.equal(final.body.defaults.antigravity.model, 'agy-live-model')
    assert.equal(final.body.defaults.antigravity.permission, 'allow')
    assert.equal(final.body.defaults.antigravity.allowSubagents, false)
    assert.equal(final.body.defaults.codex.model, 'codex-live-model')
    assert.equal(final.body.autoCompactThresholdTokens, 180000)
    assert.equal(agyCalls, 1)
    assert.equal(codexCalls, 1)

    const invalidLive = await callRoute(defaultsRoute, {
      method: 'POST',
      url: DEFAULTS_PATH,
      body: { harnesses: { antigravity: { model: 'agy-live-model', effort: 'max' } } },
    })
    assert.equal(invalidLive.status, 400, 'once final live options exist the existing list validation applies again')
    assert.equal(invalidLive.body.error, 'invalidEffort')
    assert.equal(agyCalls, 1)
    assert.equal(codexCalls, 1)
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    host?.dispose()
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('Options snapshots settle to pending:false fallback only after probes actually fail', async () => {
  const temp = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-index-'))
  const previousHome = process.env.DSH_HOME
  let host
  try {
    process.env.DSH_HOME = temp
    host = createHost({ config: { agyCommand: 'agy', codexCommand: 'codex' } })
    process.env.DSH_HOME = previousHome
    let agyCalls = 0
    let codexCalls = 0
    host.launcher.probeActions = {
      antigravity: async () => { agyCalls += 1; throw new Error('agy unavailable') },
      codex: async () => { codexCalls += 1; throw new Error('codex unavailable') },
    }
    const optionsRoute = host.routes.find(route => route.path === OPTIONS_PATH)
    const first = await callRoute(optionsRoute, { method: 'GET', url: OPTIONS_PATH })
    assert.equal(first.status, 200)
    assert.equal(first.body.pending, true)
    assert.equal(first.body.harnesses.antigravity.source, 'pending')
    await new Promise(resolve => setImmediate(resolve))
    const final = await callRoute(optionsRoute, { method: 'GET', url: OPTIONS_PATH })
    assert.equal(final.status, 200)
    assert.equal(final.body.pending, false)
    assert.equal(final.body.harnesses.antigravity.source, 'fallback')
    assert.equal(final.body.harnesses.codex.source, 'fallback')
    assert.equal(agyCalls, 1)
    assert.equal(codexCalls, 1)

    const saved = await callRoute(host.routes.find(route => route.path === DEFAULTS_PATH), {
      method: 'POST',
      url: DEFAULTS_PATH,
      body: { harnesses: { antigravity: { model: 'saved-after-failed-probe', effort: 'custom' } } },
    })
    assert.equal(saved.status, 200)
    assert.equal(saved.body.pending, false)
    assert.equal(saved.body.defaults.antigravity.model, 'saved-after-failed-probe')
    assert.equal(saved.body.defaults.antigravity.source, 'saved')
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    host?.dispose()
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('Options route refresh=1 bypasses a fresh live cache, keeps normal polls pending during the forced probe, and shares one probe', async () => {
  const temp = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-index-'))
  const previousHome = process.env.DSH_HOME
  let host
  try {
    process.env.DSH_HOME = temp
    host = createHost({ config: { agyCommand: 'agy', codexCommand: 'codex' } })
    process.env.DSH_HOME = previousHome
    const probes = probeQueue()
    host.launcher.probeActions = probes.actions
    const optionsRoute = host.routes.find(route => route.path === OPTIONS_PATH)
    const getOptions = (url = OPTIONS_PATH) => withinDeadline(callRoute(optionsRoute, { method: 'GET', url }), 300, 'options snapshot waited for the slow probes')

    const firstRound = probes.pair()
    const cold = await getOptions()
    assert.equal(cold.status, 200)
    assert.equal(cold.body.pending, true)
    assert.equal(cold.body.harnesses.antigravity.source, 'pending')
    assert.equal(probes.calls.antigravity, 1)
    assert.equal(probes.calls.codex, 1)
    firstRound.antigravity.resolve(probes.live('agy-v1'))
    firstRound.codex.resolve(probes.live('codex-v1'))
    await new Promise(resolve => setImmediate(resolve))

    const cached = await getOptions()
    assert.equal(cached.status, 200)
    assert.equal(cached.body.pending, false)
    assert.equal(cached.body.harnesses.antigravity.source, 'live')
    assert.equal(cached.body.harnesses.codex.source, 'live')
    assert.deepEqual(cached.body.harnesses.antigravity.models.map(model => model.id), ['agy-v1'])
    assert.equal(probes.calls.antigravity, 1)
    assert.equal(probes.calls.codex, 1)

    for (const query of ['?refresh=true', '?refresh=0', '?refresh=01', '?refresh=', '?refresh=1x', '?refresh=yes']) {
      const ignored = await getOptions(OPTIONS_PATH + query)
      assert.equal(ignored.status, 200, query)
      assert.equal(ignored.body.pending, false, query + ' does not force a probe')
      assert.equal(ignored.body.harnesses.antigravity.source, 'live', query)
      assert.deepEqual(ignored.body.harnesses.antigravity.models.map(model => model.id), ['agy-v1'], query)
      assert.equal(probes.calls.antigravity, 1, query)
      assert.equal(probes.calls.codex, 1, query)
    }

    const secondRound = probes.pair()
    const refresh = await getOptions(OPTIONS_PATH + '?refresh=1')
    assert.equal(refresh.status, 200)
    assert.equal(refresh.body.pending, true, 'refresh=1 answers immediately while the forced probe is slow')
    assert.equal(refresh.body.harnesses.antigravity.source, 'live', 'cached live options are returned as provisional data')
    assert.equal(refresh.body.harnesses.codex.source, 'live')
    assert.deepEqual(refresh.body.harnesses.antigravity.models.map(model => model.id), ['agy-v1'])
    assert.equal(refresh.body.defaults.antigravity.model, 'agy-v1')
    assert.equal(probes.calls.antigravity, 2, 'refresh=1 bypasses the fresh live cache and starts one probe')
    assert.equal(probes.calls.codex, 2)

    const repeated = await getOptions(OPTIONS_PATH + '?refresh=1')
    assert.equal(repeated.status, 200)
    assert.equal(repeated.body.pending, true)
    assert.equal(repeated.body.harnesses.antigravity.source, 'live')
    assert.equal(probes.calls.antigravity, 2, 'repeated refresh shares the in-flight forced probe')
    assert.equal(probes.calls.codex, 2)

    const pollWhileForced = await getOptions()
    assert.equal(pollWhileForced.status, 200)
    assert.equal(pollWhileForced.body.pending, true, 'an ordinary poll stays pending while the forced probe is in flight even though the old live cache is fresh')
    assert.equal(pollWhileForced.body.harnesses.antigravity.source, 'live')
    assert.deepEqual(pollWhileForced.body.harnesses.antigravity.models.map(model => model.id), ['agy-v1'])
    assert.equal(probes.calls.antigravity, 2)
    assert.equal(probes.calls.codex, 2)

    secondRound.antigravity.resolve(probes.live('agy-v2'))
    secondRound.codex.resolve(probes.live('codex-v2'))
    await new Promise(resolve => setImmediate(resolve))
    const final = await getOptions()
    assert.equal(final.status, 200)
    assert.equal(final.body.pending, false)
    assert.equal(final.body.harnesses.antigravity.source, 'live')
    assert.equal(final.body.harnesses.codex.source, 'live')
    assert.deepEqual(final.body.harnesses.antigravity.models.map(model => model.id), ['agy-v2'])
    assert.deepEqual(final.body.harnesses.codex.models.map(model => model.id), ['codex-v2'])
    assert.equal(final.body.defaults.antigravity.model, 'agy-v2')
    assert.equal(probes.calls.antigravity, 2)
    assert.equal(probes.calls.codex, 2)

    const cachedAgain = await getOptions()
    assert.equal(cachedAgain.body.pending, false)
    assert.deepEqual(cachedAgain.body.harnesses.antigravity.models.map(model => model.id), ['agy-v2'])
    assert.equal(probes.calls.antigravity, 2, 'normal GET after the forced probe settles reuses the refreshed cache')
    assert.equal(probes.calls.codex, 2)
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    host?.dispose()
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('Options route refresh=1 retries after final fallback even while the fallback cache is fresh, then polls ordinary GETs to the new result', async () => {
  const temp = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-index-'))
  const previousHome = process.env.DSH_HOME
  let host
  try {
    process.env.DSH_HOME = temp
    host = createHost({ config: { agyCommand: 'agy', codexCommand: 'codex' } })
    process.env.DSH_HOME = previousHome
    const probes = probeQueue()
    host.launcher.probeActions = probes.actions
    const optionsRoute = host.routes.find(route => route.path === OPTIONS_PATH)
    const getOptions = (url = OPTIONS_PATH) => withinDeadline(callRoute(optionsRoute, { method: 'GET', url }), 300, 'options snapshot waited for the slow probes')

    const firstRound = probes.pair()
    const cold = await getOptions()
    assert.equal(cold.body.pending, true)
    assert.equal(probes.calls.antigravity, 1)
    assert.equal(probes.calls.codex, 1)
    firstRound.antigravity.reject(new Error('agy unavailable'))
    firstRound.codex.reject(new Error('codex unavailable'))
    await new Promise(resolve => setImmediate(resolve))

    const fallback = await getOptions()
    assert.equal(fallback.status, 200)
    assert.equal(fallback.body.pending, false)
    assert.equal(fallback.body.harnesses.antigravity.source, 'fallback')
    assert.equal(fallback.body.harnesses.codex.source, 'fallback')
    assert.equal(probes.calls.antigravity, 1)
    assert.equal(probes.calls.codex, 1)

    const freshFallback = await getOptions()
    assert.equal(freshFallback.body.pending, false)
    assert.equal(freshFallback.body.harnesses.antigravity.source, 'fallback')
    assert.equal(probes.calls.antigravity, 1, 'normal GET reuses the fresh fallback cache')
    const ignored = await getOptions(OPTIONS_PATH + '?refresh=true')
    assert.equal(ignored.body.pending, false)
    assert.equal(ignored.body.harnesses.antigravity.source, 'fallback')
    assert.equal(probes.calls.antigravity, 1, 'only refresh=1 bypasses the cache')

    const secondRound = probes.pair()
    const refresh = await getOptions(OPTIONS_PATH + '?refresh=1')
    assert.equal(refresh.status, 200)
    assert.equal(refresh.body.pending, true, 'refresh after final fallback returns pending immediately')
    assert.equal(refresh.body.harnesses.antigravity.source, 'fallback', 'the old fallback options are provisional while pending')
    assert.equal(refresh.body.harnesses.codex.source, 'fallback')
    assert.equal(probes.calls.antigravity, 2, 'refresh=1 starts a real retry probe despite the fresh fallback cache')
    assert.equal(probes.calls.codex, 2)

    const pollWhileForced = await getOptions()
    assert.equal(pollWhileForced.body.pending, true, 'ordinary polling stays pending instead of settling on the fresh fallback cache')
    assert.equal(pollWhileForced.body.harnesses.antigravity.source, 'fallback')
    assert.equal(probes.calls.antigravity, 2)
    const repeated = await getOptions(OPTIONS_PATH + '?refresh=1')
    assert.equal(repeated.body.pending, true)
    assert.equal(probes.calls.antigravity, 2, 'repeated refresh=1 shares the same retry probe')
    assert.equal(probes.calls.codex, 2)

    secondRound.antigravity.resolve(probes.live('agy-recovered'))
    secondRound.codex.resolve(probes.live('codex-recovered'))
    await new Promise(resolve => setImmediate(resolve))
    const recovered = await getOptions()
    assert.equal(recovered.status, 200)
    assert.equal(recovered.body.pending, false)
    assert.equal(recovered.body.harnesses.antigravity.source, 'live')
    assert.equal(recovered.body.harnesses.codex.source, 'live')
    assert.deepEqual(recovered.body.harnesses.antigravity.models.map(model => model.id), ['agy-recovered'])
    assert.deepEqual(recovered.body.harnesses.codex.models.map(model => model.id), ['codex-recovered'])
    assert.equal(probes.calls.antigravity, 2)
    assert.equal(probes.calls.codex, 2)

    const thirdRound = probes.pair()
    const retryFails = await getOptions(OPTIONS_PATH + '?refresh=1')
    assert.equal(retryFails.status, 200)
    assert.equal(retryFails.body.pending, true)
    assert.equal(retryFails.body.harnesses.antigravity.source, 'live', 'fresh live cache is returned provisionally while retrying')
    assert.equal(probes.calls.antigravity, 3)
    thirdRound.antigravity.reject(new Error('agy still unavailable'))
    thirdRound.codex.reject(new Error('codex still unavailable'))
    await new Promise(resolve => setImmediate(resolve))
    const fallbackAgain = await getOptions()
    assert.equal(fallbackAgain.body.pending, false)
    assert.equal(fallbackAgain.body.harnesses.antigravity.source, 'fallback')
    assert.equal(fallbackAgain.body.harnesses.codex.source, 'fallback')
    assert.equal(probes.calls.antigravity, 3)

    const fourthRound = probes.pair()
    const retryAgain = await getOptions(OPTIONS_PATH + '?refresh=1')
    assert.equal(retryAgain.body.pending, true, 'a later refresh can probe again after another final fallback')
    assert.equal(retryAgain.body.harnesses.antigravity.source, 'fallback')
    assert.equal(probes.calls.antigravity, 4)
    assert.equal(probes.calls.codex, 4)
    fourthRound.antigravity.resolve(probes.live('agy-final'))
    fourthRound.codex.resolve(probes.live('codex-final'))
    await new Promise(resolve => setImmediate(resolve))
    const finalLive = await getOptions()
    assert.equal(finalLive.body.pending, false)
    assert.equal(finalLive.body.harnesses.antigravity.source, 'live')
    assert.deepEqual(finalLive.body.harnesses.antigravity.models.map(model => model.id), ['agy-final'])
    assert.deepEqual(finalLive.body.harnesses.codex.models.map(model => model.id), ['codex-final'])
    assert.equal(probes.calls.antigravity, 4)
    assert.equal(probes.calls.codex, 4)
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    host?.dispose()
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('watchdog notifier steers only the owning session live agent with a user-visible next-step message', () => {
  const calls = { 'sess-a': [], 'sess-b': [] }
  let followupCalls = 0
  const agents = {
    'sess-a': {
      steer(message) { calls['sess-a'].push(message) },
      followup() { followupCalls += 1; throw new Error('followup must not be used when steer exists') },
    },
    'sess-b': {
      steer(message) { calls['sess-b'].push(message) },
      followup() { followupCalls += 1; throw new Error('followup must not be used when steer exists') },
    },
  }
  const ctx = {
    get(name) {
      return name === 'agents' ? { get: (id) => agents[id] } : undefined
    },
  }
  const notify = createWatchdogNotifier(ctx)
  const run = { id: 'run-1', sessionId: 'sess-a', harness: 'codex', model: 'm', effort: 'high', cwd: 'C:\\work' }

  const ack = notify(run, [{ code: 'stalled', inactiveMs: 30001 }], '提醒内容')
  assert.equal(calls['sess-a'].length, 1)
  assert.equal(calls['sess-b'].length, 0)
  assert.equal(followupCalls, 0)
  const message = calls['sess-a'][0]
  assert.equal(message.role, 'user')
  assert.equal(typeof message.id, 'string')
  assert.ok(message.id.length >= 16)
  assert.deepEqual(message.content, [{ type: 'text', text: '提醒内容' }])
  assert.deepEqual(message.source, { kind: 'antigravity-monitor' })
  assert.deepEqual(ack, { ok: true, messageId: message.id, kind: 'antigravity-monitor', accepted: true, yieldable: true })

  notify(run, [], '第二条')
  assert.equal(calls['sess-a'].length, 2)
  assert.notEqual(calls['sess-a'][1].id, message.id)
  assert.equal(calls['sess-b'].length, 0)
  const stable = notify(run, [], '固定编号', { messageId: 'watchdog_fixed-1' })
  assert.equal(calls['sess-a'].length, 3)
  assert.equal(calls['sess-a'][2].id, 'watchdog_fixed-1')
  assert.deepEqual(calls['sess-a'][2].content, [{ type: 'text', text: '固定编号' }])
  assert.deepEqual(calls['sess-a'][2].source, { kind: 'antigravity-monitor' })
  assert.deepEqual(stable, { ok: true, messageId: 'watchdog_fixed-1', kind: 'antigravity-monitor', accepted: true, yieldable: true })
  assert.equal(followupCalls, 0)

  assert.throws(() => notify({ ...run, sessionId: 'sess-missing' }, [], 'x'), /no live agent/)
  assert.throws(() => notify({ ...run, sessionId: '' }, [], 'x'), /missing session id/)
  assert.equal(calls['sess-a'].length, 3)
  assert.equal(calls['sess-b'].length, 0)

  assert.throws(() => createWatchdogNotifier({ get: () => undefined })(run, [], 'x'), /no live agent/)

  const failing = createWatchdogNotifier({ get: () => ({ get: () => ({ steer() { throw new Error('steer failed') } }) }) })
  assert.throws(() => failing(run, [], 'x'), /steer failed/)
})

test('completion notifier steers only the owning session live agent with a distinct non-user source', () => {
  const calls = { 'sess-a': [], 'sess-b': [] }
  let followupCalls = 0
  const agents = {
    'sess-a': {
      steer(message) { calls['sess-a'].push(message) },
      followup() { followupCalls += 1; throw new Error('followup must not be used when steer exists') },
    },
    'sess-b': {
      steer(message) { calls['sess-b'].push(message) },
      followup() { followupCalls += 1; throw new Error('followup must not be used when steer exists') },
    },
  }
  const ctx = {
    get(name) {
      return name === 'agents' ? { get: (id) => agents[id] } : undefined
    },
  }
  const notify = createCompletionNotifier(ctx)
  const ack = notify('sess-a', '完成内容')

  assert.equal(calls['sess-a'].length, 1)
  assert.equal(calls['sess-b'].length, 0)
  assert.equal(followupCalls, 0)
  const message = calls['sess-a'][0]
  assert.equal(message.role, 'user')
  assert.equal(typeof message.id, 'string')
  assert.ok(message.id.length >= 16)
  assert.deepEqual(message.content, [{ type: 'text', text: '完成内容' }])
  assert.deepEqual(message.source, { kind: COMPLETION_MESSAGE_SOURCE })
  assert.deepEqual(ack, { ok: true, messageId: message.id, kind: COMPLETION_MESSAGE_SOURCE, accepted: true, yieldable: true })
  assert.notEqual(COMPLETION_MESSAGE_SOURCE, 'user')
  assert.notEqual(COMPLETION_MESSAGE_SOURCE, 'antigravity-monitor')

  notify('sess-b', '第二条')
  assert.equal(calls['sess-b'].length, 1)
  assert.notEqual(calls['sess-b'][0].id, message.id)
  const stable = notify('sess-a', '固定编号', { messageId: 'completion_fixed-1' })
  assert.equal(calls['sess-a'].length, 2)
  assert.equal(calls['sess-a'][1].id, 'completion_fixed-1')
  assert.deepEqual(calls['sess-a'][1].source, { kind: COMPLETION_MESSAGE_SOURCE })
  assert.deepEqual(stable, { ok: true, messageId: 'completion_fixed-1', kind: COMPLETION_MESSAGE_SOURCE, accepted: true, yieldable: true })
  assert.equal(followupCalls, 0)

  assert.throws(() => notify('', 'x'), /missing session id/)
  assert.throws(() => notify('sess-missing', 'x'), /no live agent/)
  assert.throws(() => createCompletionNotifier({ get: () => undefined })('sess-a', 'x'), /no live agent/)
  assert.throws(() => createCompletionNotifier({ get: () => ({ get: () => ({}) }) })('sess-a', 'x'), /agent followup unavailable/)
  const failing = createCompletionNotifier({ get: () => ({ get: () => ({ steer() { throw new Error('steer failed') } }) }) })
  assert.throws(() => failing('sess-a', 'x'), /steer failed/)
  assert.equal(calls['sess-a'].length, 2)
  assert.equal(calls['sess-b'].length, 1)
})

test('notifier keeps bounded ids, propagates steer thenables, and falls back to followup only when steer is absent', async () => {
  const steered = []
  const both = {
    steer(message) { steered.push(message); return Promise.resolve({ accepted: true }) },
    followup() { throw new Error('followup must not be used when steer exists') },
  }
  const ctxFor = (agent) => ({ get: (name) => (name === 'agents' ? { get: () => agent } : undefined) })
  for (const [create, kind, text, invoke] of [
    [createWatchdogNotifier, 'antigravity-monitor', '提醒', (notify) => notify({ id: 'run-1', sessionId: 'sess-a' }, [], '提醒')],
    [createCompletionNotifier, COMPLETION_MESSAGE_SOURCE, '完成', (notify) => notify('sess-a', '完成')],
    [createInteractionNotifier, INTERACTION_MESSAGE_SOURCE, '待决', (notify) => notify('sess-a', '待决')],
  ]) {
    const ack = await invoke(create(ctxFor(both)))
    const message = steered.at(-1)
    assert.equal(message.role, 'user')
    assert.deepEqual(message.content, [{ type: 'text', text }])
    assert.deepEqual(message.source, { kind })
    assert.equal(typeof message.id, 'string')
    assert.ok(message.id.length >= 16)
    assert.deepEqual(ack, { ok: true, messageId: message.id, kind, accepted: true, yieldable: true })
  }
  const asyncSteer = createCompletionNotifier(ctxFor({ steer() { return Promise.resolve() } }))('sess-a', '异步 steer')
  assert.equal(asyncSteer.yieldable, true, 'an async steer thenable is tagged for synchronous yield eligibility')
  const asyncSteerAck = await asyncSteer
  assert.equal(asyncSteerAck.yieldable, true)
  assert.equal(asyncSteerAck.accepted, true)
  const asyncFollowup = createInteractionNotifier(ctxFor({ followup() { return Promise.resolve() } }))('sess-a', '异步 followup')
  assert.equal(Object.hasOwn(asyncFollowup, 'yieldable'), false, 'followup thenables are never tagged yieldable')
  const asyncFollowupAck = await asyncFollowup
  assert.equal(Object.hasOwn(asyncFollowupAck, 'yieldable'), false)
  assert.equal(asyncFollowupAck.accepted, true)

  const fixed = await createInteractionNotifier(ctxFor(both))('sess-a', '固定', { messageId: 'interaction_fixed-1' })
  assert.equal(fixed.messageId, 'interaction_fixed-1')
  assert.equal(steered.at(-1).id, 'interaction_fixed-1')
  assert.deepEqual(steered.at(-1).source, { kind: INTERACTION_MESSAGE_SOURCE })
  const invalid = await createInteractionNotifier(ctxFor(both))('sess-a', 'x', { messageId: '../not a safe id' })
  assert.notEqual(invalid.messageId, '../not a safe id')
  assert.equal(steered.at(-1).id, invalid.messageId)

  const fallback = []
  let followupThis = null
  const legacyAgent = {
    followup(message) { followupThis = this; fallback.push(message) },
  }
  const legacyAck = createInteractionNotifier(ctxFor(legacyAgent))('sess-a', '旧宿主', { messageId: 'legacy-followup-id' })
  assert.equal(followupThis, legacyAgent, 'fallback preserves the Agent method receiver')
  assert.equal(fallback.length, 1)
  assert.equal(fallback[0].id, 'legacy-followup-id')
  assert.equal(fallback[0].role, 'user')
  assert.deepEqual(fallback[0].content, [{ type: 'text', text: '旧宿主' }])
  assert.deepEqual(fallback[0].source, { kind: INTERACTION_MESSAGE_SOURCE })
  assert.deepEqual(legacyAck, { ok: true, messageId: 'legacy-followup-id', kind: INTERACTION_MESSAGE_SOURCE, accepted: true })
  assert.equal(Object.hasOwn(legacyAck, 'yieldable'), false, 'followup fallback is never yieldable')

  const throws = []
  let fallbackAfterSteerError = 0
  const broken = {
    steer() { throws.push('steer'); throw Object.assign(new Error('steer transport failed'), { code: 'notifier_failed' }) },
    followup() { fallbackAfterSteerError += 1 },
  }
  assert.throws(() => createCompletionNotifier(ctxFor(broken))('sess-a', 'x'), (error) => error.code === 'notifier_failed' && /steer transport failed/.test(error.message))
  assert.equal(fallbackAfterSteerError, 0, 'a failing steer never falls back or duplicates the notice')
  assert.equal(throws.length, 1)

  const unavailable = {}
  for (const [create, invoke] of [
    [createWatchdogNotifier, (notify) => notify({ id: 'run-1', sessionId: 'sess-a' }, [], 'x')],
    [createCompletionNotifier, (notify) => notify('sess-a', 'x')],
    [createInteractionNotifier, (notify) => notify('sess-a', 'x')],
  ]) {
    assert.throws(
      () => invoke(create(ctxFor(unavailable))),
      (error) => error.code === 'followup_unavailable' && error.message === 'agent followup unavailable',
    )
  }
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

function controlledSnapshot({ now, monitor, sessionId, runs = [] }) {
  return {
    version: 1,
    generatedAt: now,
    poll: {
      intervalMs: 1000,
      pollCount: monitor.pollCount,
      lastPollAt: monitor.lastPollAt,
      lastScanAt: monitor.lastScanAt,
    },
    session: { id: sessionId ?? null, logFound: false, promptCount: 0, matchedCount: runs.length },
    limits: { lookbackHours: 24, maxRuns: 30, staleAfterMs: 300000 },
    runs,
    diagnostics: monitor.diagnostics.slice(),
    totalRecent: runs.length,
  }
}

test('State route returns weak ETag, refreshes poll fields on cache hits and 304s only with the matching ETag', async () => {
  const host = createHost({ withTools: false, config: { lookbackHours: 24, pollIntervalMs: 1000 } })
  try {
    const monitor = host.monitor
    let now = 1_000_000
    monitor.now = () => now
    monitor.revision = 5
    monitor.pollCount = 1
    monitor.lastPollAt = 900
    monitor.lastScanAt = 800
    monitor.sessionAttributionVersion = () => '1:1'
    let snapshotCalls = 0
    monitor.snapshot = (sessionId) => {
      snapshotCalls += 1
      return controlledSnapshot({ now, monitor, sessionId })
    }

    const stateRoute = host.routes.find(item => item.path === STATE_PATH)
    const first = await callRoute(stateRoute, { method: 'GET', url: STATE_PATH + '?sessionId=etag-session' })
    assert.equal(first.status, 200)
    assert.equal(first.headers.etag, 'W/"1-5-1-1:1"')
    assert.deepEqual(first.body.runs, [])
    assert.deepEqual(first.body.poll, { intervalMs: 1000, pollCount: 1, lastPollAt: 900, lastScanAt: 800 })
    assert.equal(snapshotCalls, 1)

    now += 1500
    monitor.pollCount = 9
    monitor.lastPollAt = now - 10
    monitor.lastScanAt = now - 20
    const latestPoll = { intervalMs: 1000, pollCount: 9, lastPollAt: now - 10, lastScanAt: now - 20 }
    const second = await callRoute(stateRoute, {
      method: 'GET',
      url: STATE_PATH + '?sessionId=etag-session',
      headers: { 'if-none-match': first.headers.etag },
    })
    assert.equal(second.status, 304)
    assert.equal(second.body, null)
    assert.equal(second.headers.etag, first.headers.etag)
    assert.equal(snapshotCalls, 1)

    const third = await callRoute(stateRoute, {
      method: 'GET',
      url: STATE_PATH + '?sessionId=etag-session',
    })
    assert.equal(third.status, 200)
    assert.equal(third.headers.etag, first.headers.etag)
    assert.equal(snapshotCalls, 1)
    assert.equal(third.body.generatedAt, now)
    assert.deepEqual(third.body.poll, latestPoll, 'cache hit reads current monitor poll fields')
    assert.equal(third.raw, JSON.stringify({ ...first.body, generatedAt: now, poll: latestPoll }))

    const staleHeader = await callRoute(stateRoute, {
      method: 'GET',
      url: STATE_PATH + '?sessionId=etag-session',
      headers: { 'if-none-match': 'W/"stale"' },
    })
    assert.equal(staleHeader.status, 200)
    assert.equal(staleHeader.headers.etag, first.headers.etag)
    assert.equal(snapshotCalls, 1)
  } finally {
    host.dispose()
  }
})

test('Cached state segments serialize identically to full JSON regardless of key order, missing keys or extra fields', () => {
  const oldPoll = { intervalMs: 1000, pollCount: 1, lastPollAt: 100, lastScanAt: 90 }
  const poll = { intervalMs: 1000, pollCount: 9, lastPollAt: 250, lastScanAt: 240 }
  const base = {
    version: 1,
    generatedAt: 100,
    poll: oldPoll,
    session: { id: 'sess', logFound: true, promptCount: 1, matchedCount: 1 },
    limits: { lookbackHours: 24, maxRuns: 30, staleAfterMs: 300000 },
    runs: [{ key: 'codex:a', status: 'done', updatedAt: 110, steps: [{ text: '含 "引号" 与\n换行' }] }],
    diagnostics: [],
    totalRecent: 1,
  }
  const { session, ...withoutSession } = base
  const variants = [
    base,
    {
      session: base.session,
      version: base.version,
      generatedAt: base.generatedAt,
      poll: base.poll,
      limits: base.limits,
      runs: base.runs,
      diagnostics: base.diagnostics,
      totalRecent: base.totalRecent,
    },
    { ...withoutSession, version: 2, futureField: { added: ['later'] } },
    { ...base, version: 2, diagnostics: ['diag'], extraSection: null, updatedAtField: 123 },
    { session: base.session, version: 1, runs: base.runs, limits: base.limits, totalRecent: 1 },
    { session: base.session, version: 1, generatedAt: undefined, runs: base.runs, totalRecent: 1 },
  ]
  for (const variant of variants) {
    const before = JSON.stringify(variant)
    const segments = buildCachedStateSegments(variant)
    const body = serializeCachedState(segments, 500, poll)
    const expected = { ...variant }
    if (variant.generatedAt !== undefined) expected.generatedAt = 500
    if (variant.poll !== undefined) expected.poll = poll
    assert.equal(body, JSON.stringify(expected), 'segments match full JSON bytes and never add absent keys')
    assert.deepEqual(JSON.parse(body), JSON.parse(JSON.stringify(expected)))
    assert.equal(JSON.stringify(variant), before, 'cached snapshot is not mutated')
    const parsed = JSON.parse(body)
    if (variant.generatedAt === undefined) assert.equal('generatedAt' in parsed, false, 'absent generatedAt is not invented')
    else assert.equal(parsed.generatedAt, 500)
    if (variant.poll === undefined) assert.equal('poll' in parsed, false, 'absent poll is not invented')
    else assert.deepEqual(parsed.poll, poll, 'fresh poll data replaces the cached section')
    if (!('session' in variant)) assert.equal('session' in parsed, false, 'missing session stays absent')
    if (variant.extraSection === null) assert.equal(parsed.extraSection, null, 'extra sections are preserved')
    if (variant.futureField) assert.deepEqual(parsed.futureField, variant.futureField, 'new fields are preserved')
    assert.equal(Object.keys(parsed)[0], Object.keys(expected)[0])
  }
})

test('State route cache hits rebuild structured snapshots once and refresh latest poll values', async () => {
  const host = createHost({ withTools: false, config: { lookbackHours: 24, pollIntervalMs: 1000 } })
  try {
    const monitor = host.monitor
    let now = 2_000_000
    monitor.now = () => now
    monitor.revision = 4
    monitor.pollCount = 1
    monitor.lastPollAt = now - 100
    monitor.lastScanAt = now - 200
    monitor.sessionAttributionVersion = () => '1:1'
    let mode = 'normal'
    let snapshotCalls = 0
    monitor.snapshot = (sessionId) => {
      snapshotCalls += 1
      const base = controlledSnapshot({ now, monitor, sessionId })
      if (mode === 'reordered') {
        return {
          session: base.session,
          version: base.version,
          generatedAt: base.generatedAt,
          poll: base.poll,
          limits: base.limits,
          runs: base.runs,
          diagnostics: base.diagnostics,
          totalRecent: base.totalRecent,
          extra: { added: true },
        }
      }
      if (mode === 'no-session') {
        const { session, ...rest } = base
        return rest
      }
      return base
    }

    const stateRoute = host.routes.find(item => item.path === STATE_PATH)
    for (const scenario of [
      { id: 'order-session', mode: 'reordered' },
      { id: 'no-session-case', mode: 'no-session' },
      { id: 'plain-session', mode: 'normal' },
    ]) {
      mode = scenario.mode
      const callsBefore = snapshotCalls
      const first = await callRoute(stateRoute, { method: 'GET', url: STATE_PATH + '?sessionId=' + scenario.id })
      assert.equal(first.status, 200)
      assert.ok(first.headers.etag.startsWith('W/"'), scenario.id + ' caches even without a session section')
      assert.equal(snapshotCalls, callsBefore + 1)
      if (scenario.mode === 'reordered') {
        assert.deepEqual(first.body.extra, { added: true })
        assert.equal(Object.keys(first.body)[0], 'session')
      }
      if (scenario.mode === 'no-session') assert.equal('session' in first.body, false)

      now += 1500
      monitor.pollCount += 5
      monitor.lastPollAt = now - 11
      monitor.lastScanAt = now - 22
      const latestPoll = { intervalMs: 1000, pollCount: monitor.pollCount, lastPollAt: now - 11, lastScanAt: now - 22 }
      const notModified = await callRoute(stateRoute, {
        method: 'GET',
        url: STATE_PATH + '?sessionId=' + scenario.id,
        headers: { 'if-none-match': first.headers.etag },
      })
      assert.equal(notModified.status, 304, scenario.mode + ' hits the 304 cache path')
      assert.equal(notModified.headers.etag, first.headers.etag)
      assert.equal(snapshotCalls, callsBefore + 1)

      const hit = await callRoute(stateRoute, { method: 'GET', url: STATE_PATH + '?sessionId=' + scenario.id })
      assert.equal(hit.status, 200, scenario.mode + ' cache hit does not recompute the snapshot')
      assert.equal(hit.headers.etag, first.headers.etag)
      assert.equal(snapshotCalls, callsBefore + 1)
      assert.equal(hit.body.generatedAt, now)
      assert.deepEqual(hit.body.poll, latestPoll)
      assert.equal(hit.body.generatedAt, now, 'cache hit uses the fresh generatedAt')
      assert.equal(hit.raw, JSON.stringify({ ...first.body, generatedAt: now, poll: latestPoll }))
      assert.deepEqual(hit.body, { ...first.body, generatedAt: now, poll: latestPoll })
      if (scenario.mode === 'reordered') {
        assert.deepEqual(hit.body.extra, { added: true })
        assert.equal(Object.keys(hit.body)[0], 'session', 'key order follows the cached snapshot')
      }
      if (scenario.mode === 'no-session') assert.equal('session' in hit.body, false, 'missing session is not reintroduced')
    }
  } finally {
    host.dispose()
  }
})

test('State route issues a fresh ETag when an expired cache rebuild changes run content with unchanged revisions', async () => {
  const host = createHost({ withTools: false, config: { lookbackHours: 1, pollIntervalMs: 1000 } })
  try {
    const monitor = host.monitor
    const launcher = host.launcher
    const t0 = 5_000_000
    let now = t0
    monitor.now = () => now
    monitor.revision = 11
    monitor.pollCount = 3
    monitor.lastPollAt = t0 - 100
    monitor.lastScanAt = t0 - 200
    launcher.revision = 7
    monitor.sessionAttributionVersion = () => '1:2'
    let snapshotCalls = 0
    monitor.snapshot = (sessionId) => {
      snapshotCalls += 1
      const runs = now <= t0 ? [{
        key: 'codex:old-run', harness: 'codex', externalId: 'ext-old', status: 'done', model: 'm', modelFamily: 'm',
        effort: 'high', title: 'Old finished run', summary: '', startedAt: t0 - 2000, updatedAt: t0 - 1000,
        matched: true, matchedTool: 'codex', steps: [], tokens: { input: 0, cacheRead: 0, output: 0, total: 0 }, context: null,
      }] : []
      return {
        version: 1,
        generatedAt: now,
        poll: {
          intervalMs: 1000, pollCount: monitor.pollCount, lastPollAt: monitor.lastPollAt, lastScanAt: monitor.lastScanAt,
        },
        session: { id: sessionId, logFound: false, promptCount: 0, matchedCount: runs.length },
        limits: { lookbackHours: 1, maxRuns: 30, staleAfterMs: 300000 },
        runs,
        diagnostics: [],
        totalRecent: runs.length,
      }
    }

    const stateRoute = host.routes.find(item => item.path === STATE_PATH)
    const first = await callRoute(stateRoute, { method: 'GET', url: STATE_PATH + '?sessionId=expiry-session' })
    assert.equal(first.status, 200)
    assert.equal(first.headers.etag, 'W/"1-11-7-1:2"')
    assert.equal(first.body.runs.length, 1)
    assert.equal(snapshotCalls, 1)

    const validUntil = t0 - 1000 + 3600000
    now = validUntil + 1
    const rebuilt = await callRoute(stateRoute, {
      method: 'GET',
      url: STATE_PATH + '?sessionId=expiry-session',
      headers: { 'if-none-match': first.headers.etag },
    })
    assert.equal(rebuilt.status, 200, 'a stale ETag must not 304 when the rebuilt cache content changed')
    assert.equal(snapshotCalls, 2)
    assert.equal(rebuilt.headers.etag, 'W/"2-11-7-1:2"')
    assert.notEqual(rebuilt.headers.etag, first.headers.etag)
    assert.deepEqual(rebuilt.body.runs, [])
    assert.equal(rebuilt.body.generatedAt, now)

    const oldAgain = await callRoute(stateRoute, {
      method: 'GET',
      url: STATE_PATH + '?sessionId=expiry-session',
      headers: { 'if-none-match': first.headers.etag },
    })
    assert.equal(oldAgain.status, 200, 'only the freshly generated ETag may 304 the rebuilt cache')
    assert.equal(oldAgain.headers.etag, rebuilt.headers.etag)
    assert.equal(snapshotCalls, 2)

    const fresh = await callRoute(stateRoute, {
      method: 'GET',
      url: STATE_PATH + '?sessionId=expiry-session',
      headers: { 'if-none-match': rebuilt.headers.etag },
    })
    assert.equal(fresh.status, 304)
    assert.equal(fresh.body, null)
    assert.equal(fresh.headers.etag, rebuilt.headers.etag)
    assert.equal(snapshotCalls, 2)
  } finally {
    host.dispose()
  }
})

test('State route samples monitor revision after attribution diagnostics before checking or storing cache', async () => {
  const host = createHost({ withTools: false, config: { lookbackHours: 24, pollIntervalMs: 1000 } })
  try {
    const monitor = host.monitor
    const launcher = host.launcher
    let now = 3_000_000
    monitor.now = () => now
    monitor.revision = 10
    monitor.pollCount = 2
    monitor.lastPollAt = now - 50
    monitor.lastScanAt = now - 60
    launcher.revision = 4
    monitor.sessionAttributionVersion = () => {
      monitor.diag('session cwd: damaged attribution log')
      return '1:1'
    }
    monitor.snapshot = (sessionId) => controlledSnapshot({ now, monitor, sessionId })

    const stateRoute = host.routes.find(item => item.path === STATE_PATH)
    const first = await callRoute(stateRoute, { method: 'GET', url: STATE_PATH + '?sessionId=diag-session' })
    assert.equal(first.status, 200)
    assert.equal(monitor.revision, 11, 'attribution diagnostic bumps monitor revision')
    assert.equal(first.headers.etag, 'W/"1-11-4-1:1"', 'first ETag uses the revision after attribution')
    assert.deepEqual(first.body.diagnostics, ['session cwd: damaged attribution log'])

    const second = await callRoute(stateRoute, {
      method: 'GET',
      url: STATE_PATH + '?sessionId=diag-session',
      headers: { 'if-none-match': first.headers.etag },
    })
    assert.equal(second.status, 304, 'cached entry stores the post-attribution revision')
    assert.equal(second.headers.etag, first.headers.etag)
  } finally {
    host.dispose()
  }
})

test('State route caches launcher revision after merge-time pruning and 304s immediately', async () => {
  const host = createHost({ withTools: false, config: { lookbackHours: 1, pollIntervalMs: 1000 } })
  try {
    const monitor = host.monitor
    const launcher = host.launcher
    const now = 4_000_000
    monitor.now = () => now
    monitor.revision = 3
    monitor.pollCount = 1
    monitor.lastPollAt = now - 10
    monitor.lastScanAt = now - 20
    launcher.now = () => now
    launcher.revision = 1
    monitor.sessionAttributionVersion = () => '0:0'
    monitor.snapshot = (sessionId) => controlledSnapshot({ now, monitor, sessionId })
    launcher.runs.set('expired-launch', {
      id: 'expired-launch', key: 'launch:expired-launch', sessionId: 's', harness: 'codex', status: 'done',
      updatedAt: now - 7200000,
    })

    const stateRoute = host.routes.find(item => item.path === STATE_PATH)
    const first = await callRoute(stateRoute, { method: 'GET', url: STATE_PATH + '?sessionId=prune-session' })
    assert.equal(first.status, 200)
    assert.equal(launcher.runs.size, 0, 'merge pruned the expired tracked launch')
    assert.equal(launcher.revision, 2)
    assert.equal(first.headers.etag, 'W/"1-3-2-0:0"', 'first ETag uses the post-prune launcher revision')

    const second = await callRoute(stateRoute, {
      method: 'GET',
      url: STATE_PATH + '?sessionId=prune-session',
      headers: { 'if-none-match': first.headers.etag },
    })
    assert.equal(second.status, 304, 'cached entry stores the post-merge launcher revision')
    assert.equal(second.headers.etag, first.headers.etag)
  } finally {
    host.dispose()
  }
})

test('State route serializes a non-running snapshot once per rebuild and reuses segments on hits', async () => {
  const host = createHost({ withTools: false, config: { lookbackHours: 24, pollIntervalMs: 1000 } })
  try {
    const monitor = host.monitor
    const now = 6_000_000
    monitor.now = () => now
    monitor.revision = 2
    monitor.pollCount = 1
    monitor.lastPollAt = now - 10
    monitor.lastScanAt = now - 20
    monitor.sessionAttributionVersion = () => '0:0'
    let runToJSONCalls = 0
    const measuredRun = {
      key: 'codex:measure', harness: 'codex', externalId: 'ext-measure', status: 'done', title: 'Measure serialization',
      startedAt: now - 200, updatedAt: now - 100, matched: true, matchedTool: 'codex', warnings: [], steps: [],
      tokens: { input: 0, cacheRead: 0, output: 0, total: 0 },
      toJSON() {
        runToJSONCalls += 1
        return {
          key: this.key, harness: this.harness, externalId: this.externalId, status: this.status, title: this.title,
          startedAt: this.startedAt, updatedAt: this.updatedAt, matched: this.matched, matchedTool: this.matchedTool,
          warnings: this.warnings, steps: this.steps, tokens: this.tokens,
        }
      },
    }
    monitor.snapshot = (sessionId) => ({ ...controlledSnapshot({ now, monitor, sessionId, runs: [measuredRun] }) })

    const stateRoute = host.routes.find(item => item.path === STATE_PATH)
    const first = await callRoute(stateRoute, { method: 'GET', url: STATE_PATH + '?sessionId=serialize-session' })
    assert.equal(first.status, 200)
    assert.equal(runToJSONCalls, 1, 'non-running rebuild serializes the run once, not once per output and cache')
    assert.equal(first.body.runs.length, 1)

    const second = await callRoute(stateRoute, { method: 'GET', url: STATE_PATH + '?sessionId=serialize-session' })
    assert.equal(second.status, 200)
    assert.equal(runToJSONCalls, 1, 'cache hits reuse pre-serialized run segments')
    assert.deepEqual(second.body.runs, first.body.runs)
    assert.equal(second.headers.etag, first.headers.etag)
  } finally {
    host.dispose()
  }
})

test('Conversations route splits one DSH session by external conversation and state runs carry the matching conversationId', async () => {
  const host = createHost({ withTools: false })
  try {
    host.monitor.now = () => 9000
    host.launcher.now = () => 9000
    const base = {
      sessionId: 'current', status: 'done', harness: 'codex', model: 'gpt-5.4', effort: 'high',
      cwd: '/repo', startedAt: 100, updatedAt: 500, prompt: 'Codex task', title: 'Codex task',
      externalId: 'thread-codex',
    }
    host.launcher.runs.set('codex-1', { ...base, id: 'codex-1' })
    host.launcher.runs.set('codex-2', { ...base, id: 'codex-2', prompt: 'Codex follow-up', title: 'Codex follow-up', updatedAt: 600 })
    host.launcher.runs.set('agy-1', {
      ...base, id: 'agy-1', harness: 'antigravity', model: 'Gemini 3.1 Pro', externalId: 'thread-agy', title: 'Antigravity task',
    })
    const conversationsRoute = host.routes.find(route => route.path === CONVERSATIONS_PATH)
    const result = await callRoute(conversationsRoute, { method: 'GET', url: CONVERSATIONS_PATH + '?sessionId=current' })
    assert.equal(result.status, 200)
    const entries = result.body.conversations
    assert.equal(entries.length, 2)
    assert.deepEqual(entries.map(entry => entry.harness).sort(), ['antigravity', 'codex'])
    assert.deepEqual(entries.map(entry => entry.conversationId).sort(), ['antigravity:thread-agy', 'codex:thread-codex'])
    assert.deepEqual(entries.map(entry => entry.runCount).sort(), [1, 2])
    assert.ok(entries.every(entry => entry.isCurrent === true && entry.sessionId === 'current'))
    assert.equal(new Set(entries.map(entry => entry.model)).size, 2)

    const stateRoute = host.routes.find(route => route.path === STATE_PATH)
    const state = await callRoute(stateRoute, { method: 'GET', url: STATE_PATH + '?sessionId=current' })
    assert.equal(state.status, 200)
    assert.deepEqual([...new Set(state.body.runs.map(run => run.conversationId))].sort(), entries.map(entry => entry.conversationId).sort())
    assert.ok(state.body.runs.every(run => entries.some(entry => entry.conversationId === run.conversationId && entry.harness === run.harness)))
    assert.ok(state.body.runs.every(run => run.harness === 'codex' || run.harness === 'antigravity'))
    assert.equal(state.body.runs.some(run => run.conversationId === 'antigravity:thread-agy'), true)
  } finally {
    host.dispose()
  }
})
