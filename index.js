/** Host half: polls external agent logs, serves monitor and model-default state, and exposes AI tools. */

import { randomUUID } from 'node:crypto'
import { Monitor, normalizeConfig } from './lib/monitor.js'
import { Launcher, LaunchError, validateCancelInput } from './lib/launcher.js'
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

const MAX_BODY_BYTES = 64 * 1024
const WATCHDOG_MESSAGE_SOURCE = 'antigravity-monitor'
export const COMPLETION_MESSAGE_SOURCE = 'antigravity-monitor-completion'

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
      .then((options) => {
        const saved = defaultsStore.read()
        sendJson(res, 200, {
          ...options,
          defaults: resolveDefaults(options, saved),
          autoCompactThresholdTokens: effectiveAutoCompactThreshold(saved, normalizedConfig),
        })
      })
      .catch((error) => {
        launcher.diag('options route: ' + String(error?.message ?? error).slice(0, 200))
        sendJson(res, 500, { error: 'optionsUnavailable' })
      })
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
      launcher.getOptions({ cwd: cwd || undefined })
        .then((options) => {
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
            defaults: resolveDefaults(options, saved),
            saved: saved.harnesses,
            autoCompactThresholdTokens: effectiveAutoCompactThreshold(saved, normalizedConfig),
          })
        })
        .catch((error) => {
          launcher.diag('defaults route: ' + String(error?.message ?? error).slice(0, 200))
          sendJson(res, 500, { error: 'saveFailed' })
        })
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
