/** Host half: polls external agent logs, serves state and launches external agents. */

import { Monitor } from './lib/monitor.js'
import { Launcher, LaunchError } from './lib/launcher.js'

/** Cordis plugin name. */
export const name = 'antigravity-monitor'

/** The HTTP route carrier. */
export const inject = ['webServer']

/** Route paths the client panel uses. */
export const STATE_PATH = '/antigravity-monitor/state'
export const OPTIONS_PATH = '/antigravity-monitor/options'
export const LAUNCH_PATH = '/antigravity-monitor/launch'

const MAX_BODY_BYTES = 64 * 1024

function sendJson(res, status, payload) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(payload))
}

function readJsonBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0
    let settled = false
    const chunks = []
    const fail = (code) => {
      if (settled) return
      settled = true
      reject(Object.assign(new Error(code), { code }))
    }
    req.on('data', (chunk) => {
      if (settled) return
      size += chunk.length
      if (size > limit) {
        fail('bodyTooLarge')
        try { req.destroy() } catch { /* request already gone */ }
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (settled) return
      settled = true
      if (!chunks.length) {
        resolve(null)
        return
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(Object.assign(new Error('invalidJson'), { code: 'invalidJson' }))
      }
    })
    req.on('error', () => fail('bodyError'))
  })
}

function isOwner(peer) {
  return peer?.principal?.kind === 'owner'
}

function methodNotAllowed(res, allow) {
  res.statusCode = 405
  res.setHeader('allow', allow)
  res.end()
}

/**
 * Register the poller, the state, options and launch routes.
 * @param ctx - Host context.
 * @param config - Plugin Config.
 */
export function apply(ctx, config = {}) {
  const monitor = new Monitor(config)
  const launcher = new Launcher({ monitor, config, logger: ctx.logger })
  ctx.effect(() => {
    monitor.start()
    return () => monitor.stop()
  }, 'antigravity-monitor: poller')
  ctx.effect(() => () => launcher.stop(), 'antigravity-monitor: launcher')

  const register = (routePath, handler, label) => {
    ctx.effect(() => ctx.webServer.register({
      kind: 'exact',
      auth: 'required',
      path: routePath,
      handler,
    }), label)
  }

  register(STATE_PATH, (req, res, peer) => {
    if (!isOwner(peer)) {
      sendJson(res, 403, { error: 'forbidden' })
      return
    }
    if (req.method !== 'GET') {
      methodNotAllowed(res, 'GET')
      return
    }
    try {
      const url = new URL(req.url ?? STATE_PATH, 'http://localhost')
      const sessionId = url.searchParams.get('sessionId') ?? undefined
      const snapshot = launcher.merge(monitor.snapshot(sessionId), sessionId)
      sendJson(res, 200, snapshot)
    } catch (error) {
      launcher.diag('state route: ' + String(error?.message ?? error).slice(0, 200))
      sendJson(res, 500, { error: 'stateUnavailable' })
    }
  }, 'antigravity-monitor: state route')

  register(OPTIONS_PATH, (req, res, peer) => {
    if (!isOwner(peer)) {
      sendJson(res, 403, { error: 'forbidden' })
      return
    }
    if (req.method !== 'GET') {
      methodNotAllowed(res, 'GET')
      return
    }
    const url = new URL(req.url ?? OPTIONS_PATH, 'http://localhost')
    const sessionId = url.searchParams.get('sessionId') ?? ''
    const cwd = sessionId ? monitor.sessionCwd(sessionId) : null
    launcher.getOptions({ cwd: cwd || undefined })
      .then((options) => sendJson(res, 200, options))
      .catch((error) => {
        launcher.diag('options route: ' + String(error?.message ?? error).slice(0, 200))
        sendJson(res, 500, { error: 'optionsUnavailable' })
      })
  }, 'antigravity-monitor: options route')

  register(LAUNCH_PATH, (req, res, peer) => {
    if (!isOwner(peer)) {
      sendJson(res, 403, { error: 'forbidden' })
      return
    }
    if (req.method !== 'POST') {
      methodNotAllowed(res, 'POST')
      return
    }
    readJsonBody(req, MAX_BODY_BYTES).then((body) => {
      try {
        sendJson(res, 200, launcher.launch(body))
      } catch (error) {
        if (error instanceof LaunchError) {
          sendJson(res, error.status, { error: error.code })
        } else {
          launcher.diag('launch route: ' + String(error?.message ?? error).slice(0, 200))
          sendJson(res, 500, { error: 'launchFailed' })
        }
      }
    }).catch((error) => {
      const code = error?.code === 'bodyTooLarge' ? 'bodyTooLarge' : 'invalidJson'
      sendJson(res, 400, { error: code })
    })
  }, 'antigravity-monitor: launch route')
}