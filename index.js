/** Host half: polls external agent logs, serves monitor and model-default state, and exposes AI tools. */

import { randomUUID } from 'node:crypto'
import { Monitor, normalizeConfig } from './lib/monitor.js'
import { Launcher, LaunchError, validateCancelInput } from './lib/launcher.js'
import { InteractionError } from './lib/interactions.js'
import {
  DefaultsStore, defaultsFilePath, resolveDefaults, validateDefaultsInput, validateSelections, mergeDefaults,
} from './lib/defaults.js'
import { createExternalToolDefinitions } from './lib/ai-tools.js'

/** Cordis plugin name. */
export const name = 'antigravity-monitor'

/** The HTTP route carrier. */
export const inject = ['webServer']

/** Route paths the client panel uses. */
export const STATE_PATH = '/antigravity-monitor/state'
export const OPTIONS_PATH = '/antigravity-monitor/options'
export const DEFAULTS_PATH = '/antigravity-monitor/defaults'
export const CANCEL_PATH = '/antigravity-monitor/cancel'
export const ANSWER_PATH = '/antigravity-monitor/answer'

const MAX_BODY_BYTES = 64 * 1024
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/
const ANSWER_ALLOWED_KEYS = new Set(['sessionId', 'runId', 'requestId', 'decision'])
const WATCHDOG_MESSAGE_SOURCE = 'antigravity-monitor'
export const COMPLETION_MESSAGE_SOURCE = 'antigravity-monitor-completion'
export const INTERACTION_MESSAGE_SOURCE = 'antigravity-monitor-interaction'

function followupToSession(ctx, sessionId, text, kind) {
  if (typeof sessionId !== 'string' || !sessionId) throw new Error('missing session id')
  let agents
  try {
    agents = typeof ctx?.get === 'function' ? ctx.get('agents') : undefined
  } catch {
    agents = undefined
  }
  const agent = typeof agents?.get === 'function' ? agents.get(sessionId) : undefined
  if (!agent) throw new Error('no live agent for session ' + sessionId)
  if (typeof agent.followup !== 'function') throw new Error('agent followup unavailable')
  const result = agent.followup({
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: String(text ?? '') }],
    source: { kind },
  })
  return result
}

/** Queue a user-visible reminder in the session that started the warned run. */
export function createWatchdogNotifier(ctx) {
  return (run, warnings, text) => {
    const sessionId = typeof run?.sessionId === 'string' ? run.sessionId : ''
    return followupToSession(ctx, sessionId, text, WATCHDOG_MESSAGE_SOURCE)
  }
}

/** Queue a background-run completion notice in the session that started the run. */
export function createCompletionNotifier(ctx) {
  return (sessionId, text) => followupToSession(ctx, sessionId, text, COMPLETION_MESSAGE_SOURCE)
}

/** Queue a pending-interaction notice in the session that started the run. */
export function createInteractionNotifier(ctx) {
  return (sessionId, text) => followupToSession(ctx, sessionId, text, INTERACTION_MESSAGE_SOURCE)
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/** Strictly validate the POST /answer payload without altering or guessing any decision fields. */
export function validateAnswerInput(body) {
  if (!isPlainObject(body) || Object.getOwnPropertySymbols(body).length > 0) {
    return { error: 'invalidBody' }
  }
  const keys = Object.getOwnPropertyNames(body)
  for (let i = 0; i < keys.length; i += 1) {
    if (!ANSWER_ALLOWED_KEYS.has(keys[i])) return { error: 'invalidBody' }
  }
  const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
  if (!SAFE_ID_RE.test(sessionId)) return { error: 'invalidSession' }
  const runId = typeof body.runId === 'string' ? body.runId.trim() : ''
  if (!SAFE_ID_RE.test(runId)) return { error: 'invalidRun' }
  const requestId = typeof body.requestId === 'string' ? body.requestId.trim() : ''
  if (!SAFE_ID_RE.test(requestId)) return { error: 'invalidRequest' }
  if (!isPlainObject(body.decision) || Object.getOwnPropertySymbols(body.decision).length > 0) {
    return { error: 'invalidDecision' }
  }
  return {
    value: {
      sessionId,
      runId,
      requestId,
      decision: body.decision,
    },
  }
}

function interactionErrorStatus(code) {
  if (code === 'notFound') return 404
  if (code === 'invalidDecision') return 400
  if (code === 'alreadyAnswered' || code === 'expired' || code === 'cancelled') return 409
  return 400
}

function messageText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((part) => part?.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('\n')
}

/** Wire real human user messages and delivered reminders from any session to the launcher. */
export function attachUserResponseListeners(ctx, launcher) {
  if (typeof ctx?.on !== 'function') return () => {}
  const noteSession = (sessionId) => {
    if (typeof sessionId !== 'string' || !sessionId) return
    if (launcher && typeof launcher.noteUserResponse === 'function') launcher.noteUserResponse(sessionId)
  }
  const noteReminder = (sessionId, text) => {
    if (typeof sessionId !== 'string' || !sessionId) return
    if (launcher && typeof launcher.noteReminderDelivered === 'function') launcher.noteReminderDelivered(sessionId, text)
  }
  const onInboxInserted = (payload) => {
    const message = payload?.message
    if (!message || message.source?.kind !== 'user') return
    const agent = payload?.agent
    const sessionId = typeof agent?.id === 'string' ? agent.id : (typeof agent?.session?.id === 'string' ? agent.session.id : '')
    noteSession(sessionId)
  }
  const onSessionEvent = (session, event) => {
    if (!event || event.type !== 'user/message') return
    const kind = event.data?.source?.kind
    const sessionId = typeof session?.id === 'string' ? session.id : (typeof session?.header?.id === 'string' ? session.header.id : '')
    if (kind === 'user') noteSession(sessionId)
    else if (kind === WATCHDOG_MESSAGE_SOURCE) noteReminder(sessionId, messageText(event.data?.content))
  }
  const disposers = [
    ctx.on('agent/inbox/inserted', onInboxInserted),
    ctx.on('session/event', onSessionEvent),
  ]
  return () => {
    for (const dispose of disposers) {
      try { dispose?.() } catch { /* already disposed */ }
    }
  }
}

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

function effectiveAutoCompactThreshold(saved, config) {
  const value = saved?.autoCompactThresholdTokens
  return typeof value === 'number' && Number.isFinite(value) ? value : config.autoCompactThresholdTokens
}

function methodNotAllowed(res, allow) {
  res.statusCode = 405
  res.setHeader('allow', allow)
  res.end()
}

function statePollOf(monitor, config) {
  return {
    intervalMs: config.pollIntervalMs,
    pollCount: monitor.pollCount,
    lastPollAt: monitor.lastPollAt,
    lastScanAt: monitor.lastScanAt,
  }
}

/**
 * Pre-serialize each cached top-level field once, keeping existing generatedAt/poll symbolic and the key order intact.
 * Fields absent from the snapshot stay absent, so the result always serializes exactly like JSON.stringify(snapshot).
 */
export function buildCachedStateSegments(snapshot) {
  const segments = []
  for (const key of Object.keys(snapshot)) {
    if (key === 'generatedAt' || key === 'poll') {
      if (snapshot[key] !== undefined) segments.push({ key, dynamic: key })
      continue
    }
    const json = JSON.stringify(snapshot[key])
    if (json !== undefined) segments.push({ key, json })
  }
  return segments
}

/** Compose a cached state response with fresh dynamic fields; all other fields keep their pre-serialized JSON. */
export function serializeCachedState(segments, now, poll) {
  let body = '{'
  let first = true
  for (const segment of segments) {
    let value
    if (segment.dynamic === 'generatedAt') value = JSON.stringify(now)
    else if (segment.dynamic === 'poll') value = JSON.stringify(poll)
    else value = segment.json
    if (value === undefined) continue
    body += (first ? '' : ',') + JSON.stringify(segment.key) + ':' + value
    first = false
  }
  return body + '}'
}

/**
 * Register the poller, state/options/defaults routes and optional AI tools.
 * @param ctx - Host context.
 * @param config - Plugin Config.
 */
export function apply(ctx, config = {}) {
  const normalizedConfig = normalizeConfig(config)
  const monitor = new Monitor(normalizedConfig)
  let launcher
  const defaultsStore = new DefaultsStore(defaultsFilePath(), {
    diag: (message) => launcher?.diag(message),
  })
  launcher = new Launcher({
    monitor,
    config: normalizedConfig,
    logger: ctx.logger,
    defaultsStore,
    notify: createWatchdogNotifier(ctx),
    notifyCompletion: createCompletionNotifier(ctx),
    notifyInteraction: createInteractionNotifier(ctx),
  })
  ctx.effect(() => {
    monitor.start()
    return () => monitor.stop()
  }, 'antigravity-monitor: poller')
  ctx.effect(() => {
    launcher.startWatchdog()
    return () => launcher.stop()
  }, 'antigravity-monitor: launcher')
  ctx.effect(() => attachUserResponseListeners(ctx, launcher), 'antigravity-monitor: user response')

  const register = (routePath, handler, label) => {
    ctx.effect(() => ctx.webServer.register({
      kind: 'exact',
      auth: 'required',
      path: routePath,
      handler,
    }), label)
  }

  const stateCache = new Map()
  const MAX_STATE_CACHE = 32
  let stateGeneration = 0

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
      const cacheKey = sessionId ?? ''
      const now = monitor.now()
      const sessionVer = typeof monitor.sessionAttributionVersion === 'function'
        ? monitor.sessionAttributionVersion(sessionId)
        : ''
      // Attribution can diagnose a damaged session log and bump monitor.revision, so sample revisions after it.
      const monitorRev = monitor.revision ?? 0
      const launcherRev = launcher.revision ?? 0
      const cached = stateCache.get(cacheKey)
      if (
        cached
        && cached.monitorRev === monitorRev
        && cached.launcherRev === launcherRev
        && cached.sessionVer === sessionVer
        && now >= cached.validFrom
        && now <= cached.validUntil
      ) {
        const ifNoneMatch = req.headers?.['if-none-match']
        if (ifNoneMatch && ifNoneMatch === cached.etag) {
          res.statusCode = 304
          res.setHeader('etag', cached.etag)
          res.setHeader('cache-control', 'no-store')
          res.end()
          return
        }
        const cachedBody = serializeCachedState(
          cached.segments,
          now,
          statePollOf(monitor, normalizedConfig),
        )
        res.statusCode = 200
        res.setHeader('content-type', 'application/json; charset=utf-8')
        res.setHeader('cache-control', 'no-store')
        res.setHeader('etag', cached.etag)
        res.end(cachedBody)
        return
      }
      const snapshot = launcher.merge(monitor.snapshot(sessionId), sessionId)
      const runs = Array.isArray(snapshot.runs) ? snapshot.runs : []
      let hasRunning = false
      let validUntil = Number.POSITIVE_INFINITY
      const lookbackMs = (snapshot.limits?.lookbackHours ?? normalizedConfig.lookbackHours) * 3600000
      for (let i = 0; i < runs.length; i += 1) {
        const run = runs[i]
        if (run?.status === 'running') {
          hasRunning = true
          break
        }
        if (typeof run?.updatedAt === 'number') {
          const expiry = run.updatedAt + lookbackMs
          if (expiry < validUntil) validUntil = expiry
        }
      }
      let serialized
      let etag = ''
      if (!hasRunning) {
        // merge() may have pruned expired launches and monitor.snapshot() may have diagnosed something:
        // store the revisions that describe the response we are about to cache.
        const builtMonitorRev = monitor.revision ?? 0
        const builtLauncherRev = launcher.revision ?? 0
        const segments = buildCachedStateSegments(snapshot)
        serialized = serializeCachedState(segments, snapshot.generatedAt, snapshot.poll)
        stateGeneration += 1
        etag = 'W/"' + stateGeneration + '-' + builtMonitorRev + '-' + builtLauncherRev + '-' + sessionVer + '"'
        stateCache.delete(cacheKey)
        stateCache.set(cacheKey, {
          monitorRev: builtMonitorRev,
          launcherRev: builtLauncherRev,
          sessionVer,
          validFrom: now,
          validUntil,
          etag,
          segments,
        })
        while (stateCache.size > MAX_STATE_CACHE) {
          const oldest = stateCache.keys().next().value
          if (oldest === undefined) break
          stateCache.delete(oldest)
        }
      } else {
        stateCache.delete(cacheKey)
        serialized = JSON.stringify(snapshot)
      }
      res.statusCode = 200
      res.setHeader('content-type', 'application/json; charset=utf-8')
      res.setHeader('cache-control', 'no-store')
      if (etag) res.setHeader('etag', etag)
      res.end(serialized)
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
    const refresh = url.searchParams.get('refresh') === '1'
    try {
      const { options, pending } = launcher.getOptionsSnapshot({ cwd: cwd || undefined, force: refresh })
      const saved = defaultsStore.read()
      sendJson(res, 200, {
        ...options,
        pending: Boolean(pending),
        defaults: resolveDefaults(options, saved),
        autoCompactThresholdTokens: effectiveAutoCompactThreshold(saved, normalizedConfig),
      })
    } catch (error) {
      launcher.diag('options route: ' + String(error?.message ?? error).slice(0, 200))
      sendJson(res, 500, { error: 'optionsUnavailable' })
    }
  }, 'antigravity-monitor: options route')

  register(DEFAULTS_PATH, (req, res, peer) => {
    if (!isOwner(peer)) {
      sendJson(res, 403, { error: 'forbidden' })
      return
    }
    if (req.method !== 'POST') {
      methodNotAllowed(res, 'POST')
      return
    }
    const url = new URL(req.url ?? DEFAULTS_PATH, 'http://localhost')
    const sessionId = url.searchParams.get('sessionId') ?? ''
    const cwd = sessionId ? monitor.sessionCwd(sessionId) : null
    readJsonBody(req, MAX_BODY_BYTES).then((body) => {
      const parsed = validateDefaultsInput(body)
      if (parsed.error) {
        sendJson(res, 400, {
          error: parsed.error,
          ...(parsed.harness ? { harness: parsed.harness } : {}),
          ...(parsed.message ? { message: parsed.message } : {}),
        })
        return
      }
      try {
        const { options, pending } = launcher.getOptionsSnapshot({ cwd: cwd || undefined })
        const failure = validateSelections(parsed.value.harnesses, options)
        if (failure) {
          sendJson(res, 400, {
            error: failure.error,
            message: failure.message,
            harness: failure.harness,
          })
          return
        }
        const saved = mergeDefaults(
          defaultsStore.read(),
          parsed.value.harnesses,
          parsed.value.autoCompactThresholdTokens,
        )
        try {
          defaultsStore.write(saved)
        } catch (error) {
          launcher.diag('defaults write: ' + String(error?.message ?? error).slice(0, 200))
          sendJson(res, 500, { error: 'saveFailed' })
          return
        }
        sendJson(res, 200, {
          ok: true,
          pending: Boolean(pending),
          defaults: resolveDefaults(options, saved),
          saved: saved.harnesses,
          autoCompactThresholdTokens: effectiveAutoCompactThreshold(saved, normalizedConfig),
        })
      } catch (error) {
        launcher.diag('defaults route: ' + String(error?.message ?? error).slice(0, 200))
        sendJson(res, 500, { error: 'saveFailed' })
      }
    }).catch((error) => {
      const code = error?.code === 'bodyTooLarge' ? 'bodyTooLarge' : 'invalidJson'
      sendJson(res, 400, { error: code })
    })
  }, 'antigravity-monitor: defaults route')

  register(CANCEL_PATH, (req, res, peer) => {
    if (!isOwner(peer)) {
      sendJson(res, 403, { error: 'forbidden' })
      return
    }
    if (req.method !== 'POST') {
      methodNotAllowed(res, 'POST')
      return
    }
    readJsonBody(req, MAX_BODY_BYTES).then((body) => {
      const parsed = validateCancelInput(body)
      if (parsed.error) {
        sendJson(res, 400, { error: parsed.error })
        return
      }
      try {
        launcher.cancel(parsed.value.launchId, parsed.value.sessionId)
        sendJson(res, 200, { ok: true })
      } catch (error) {
        if (error instanceof LaunchError) {
          sendJson(res, error.status, { error: error.code })
          return
        }
        launcher.diag('cancel route: ' + String(error?.message ?? error).slice(0, 200))
        sendJson(res, 500, { error: 'cancelFailed' })
      }
    }).catch((error) => {
      const code = error?.code === 'bodyTooLarge' ? 'bodyTooLarge' : 'invalidJson'
      sendJson(res, 400, { error: code })
    })
  }, 'antigravity-monitor: cancel route')

  register(ANSWER_PATH, (req, res, peer) => {
    if (!isOwner(peer)) {
      sendJson(res, 403, { error: 'forbidden' })
      return
    }
    if (req.method !== 'POST') {
      methodNotAllowed(res, 'POST')
      return
    }
    readJsonBody(req, MAX_BODY_BYTES).then((body) => {
      const parsed = validateAnswerInput(body)
      if (parsed.error) {
        sendJson(res, 400, { error: parsed.error })
        return
      }
      try {
        const request = launcher.answerRequest(
          parsed.value.runId,
          parsed.value.sessionId,
          parsed.value.requestId,
          parsed.value.decision,
        )
        sendJson(res, 200, { ok: true, request })
      } catch (error) {
        if (error instanceof LaunchError) {
          sendJson(res, error.status, { error: error.code })
          return
        }
        if (error instanceof InteractionError) {
          sendJson(res, interactionErrorStatus(error.code), { error: error.code })
          return
        }
        launcher.diag('answer route: ' + String(error?.message ?? error).slice(0, 200))
        sendJson(res, 500, { error: 'answerFailed' })
      }
    }).catch((error) => {
      const code = error?.code === 'bodyTooLarge' ? 'bodyTooLarge' : 'invalidJson'
      sendJson(res, 400, { error: code })
    })
  }, 'antigravity-monitor: answer route')

  // Optional: profiles without the tools service still keep monitoring and settings.
  ctx.inject(['tools'], (toolCtx) => {
    toolCtx.effect(() => {
      const definitions = createExternalToolDefinitions({
        launcher,
        defaultsStore,
        monitor,
        config: normalizedConfig,
        getDirectory: (session) => {
          try {
            const service = typeof ctx.get === 'function' ? ctx.get('workingDirectory') : undefined
            const directory = service?.get?.(session)
            return typeof directory === 'string' && directory ? directory : null
          } catch {
            return null
          }
        },
      })
      const disposers = definitions.map((definition) => toolCtx.tools.register(definition))
      return () => {
        for (const dispose of disposers) {
          try { dispose?.() } catch { /* already disposed */ }
        }
      }
    }, 'antigravity-monitor: ai tools')
  })
}
