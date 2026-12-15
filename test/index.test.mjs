import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, STATE_PATH, OPTIONS_PATH, DEFAULTS_PATH } from '../index.js'

function createHost({ withTools = true } = {}) {
  const routes = []
  const disposers = []
  const registered = []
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
  const makeCtx = (available) => ({
    ...available,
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
  })
  return {
    routes,
    registered,
    dispose() {
      while (disposers.length) {
        const dispose = disposers.pop()
        try { dispose() } catch { /* cleanup must not throw in tests */ }
      }
    },
  }
}

test('Host registers state, options and defaults routes plus optional AI tools, without a launch route', () => {
  const host = createHost()
  try {
    assert.deepEqual(host.routes.map(route => route.path), [STATE_PATH, OPTIONS_PATH, DEFAULTS_PATH])
    assert.equal(host.routes.some(route => route.path.includes('launch')), false)
    assert.ok(host.routes.every(route => route.auth === 'required' && route.kind === 'exact'))
    assert.equal(host.routes.find(route => route.path === OPTIONS_PATH).handler.length, 3)
    assert.equal(host.routes.find(route => route.path === DEFAULTS_PATH).handler.length, 3)
    assert.deepEqual(host.registered.map(definition => definition.name), ['list_external_agent_models', 'run_external_agent'])
  } finally {
    host.dispose()
  }
  assert.equal(host.registered.length, 0)
  assert.equal(host.routes.length, 0)
})

test('Host keeps monitoring and settings routes when the optional tools service is absent', () => {
  const host = createHost({ withTools: false })
  try {
    assert.deepEqual(host.routes.map(route => route.path), [STATE_PATH, OPTIONS_PATH, DEFAULTS_PATH])
    assert.equal(host.registered.length, 0)
  } finally {
    host.dispose()
  }
})
