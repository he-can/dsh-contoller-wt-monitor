/** Host half: polls Antigravity and Codex logs and serves one read-only state route. */

import { Monitor } from './lib/monitor.js'

/** Cordis plugin name. */
export const name = 'antigravity-monitor'

/** The HTTP route carrier. */
export const inject = ['webServer']

/** Route path the client panel polls. */
export const STATE_PATH = '/antigravity-monitor/state'

function sendJson(res, status, payload) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(payload))
}

/**
 * Register the poller and the owner-only state route.
 * @param ctx - Host context.
 * @param config - Plugin Config (pollIntervalMs, lookbackHours, maxRuns, staleAfterMs).
 */
export function apply(ctx, config = {}) {
  const monitor = new Monitor(config)
  ctx.effect(() => {
    monitor.start()
    return () => monitor.stop()
  }, 'antigravity-monitor: poller')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    auth: 'required',
    path: STATE_PATH,
    handler(req, res, peer) {
      if (peer?.principal.kind !== 'owner') {
        sendJson(res, 403, { error: 'forbidden' })
        return
      }
      if (req.method !== 'GET') {
        res.statusCode = 405
        res.setHeader('allow', 'GET')
        res.end()
        return
      }
      try {
        const url = new URL(req.url ?? STATE_PATH, 'http://localhost')
        const sessionId = url.searchParams.get('sessionId') ?? undefined
        sendJson(res, 200, monitor.snapshot(sessionId))
      } catch (error) {
        sendJson(res, 500, { error: String(error?.message ?? error) })
      }
    },
  }), 'antigravity-monitor: state route')
}
