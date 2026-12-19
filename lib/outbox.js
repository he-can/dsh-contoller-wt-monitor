/** Pure data helpers for the persistent notification outbox (keys, states, retry policy, bounded normalization). */

export const OUTBOX_STATUSES = Object.freeze(['pending', 'sent', 'delivered', 'superseded'])
export const OUTBOX_TYPES = Object.freeze(['completion', 'watchdog', 'interaction'])
export const OUTBOX_RETRY_BASE_MS = 1000
export const OUTBOX_RETRY_MAX_MS = 16000
export const MAX_OUTBOX_ENTRIES = 200
export const MAX_OUTBOX_TOMBSTONES = 100
export const MAX_OUTBOX_ERROR_CHARS = 200
export const MAX_OUTBOX_IDS = 32

/** Fixed, content-free error categories allowed in persisted outbox metadata (never raw notifier text). */
export const OUTBOX_ERROR_CATEGORIES = Object.freeze([
  'missing_session',
  'agent_offline',
  'followup_unavailable',
  'notifier_failed',
  'message_discarded',
  'agent_disposed',
  'reconcile_unavailable',
  'unconfirmed_on_reload',
  'warnings_changed',
  'unknown',
])
const OUTBOX_ERROR_SET = new Set(OUTBOX_ERROR_CATEGORIES)

/** Map a persisted/legacy error string to a fixed safe category; arbitrary text becomes a generic category. */
export function normalizeOutboxErrorCategory(value) {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  if (!text) return ''
  if (OUTBOX_ERROR_SET.has(text)) return text
  if (text === 'message discarded') return 'message_discarded'
  if (text === 'agent disposed') return 'agent_disposed'
  if (text === 'reconcile unavailable') return 'reconcile_unavailable'
  if (text === 'unconfirmed on reload') return 'unconfirmed_on_reload'
  if (text === 'missing session id') return 'missing_session'
  if (text === 'agent followup unavailable') return 'followup_unavailable'
  if (text.startsWith('no live agent')) return 'agent_offline'
  return 'notifier_failed'
}

/** Derive a whitelisted error category from a controlled error code or known notifier message, never raw prose. */
export function classifyOutboxError(error, fallback = 'notifier_failed') {
  const code = typeof error?.code === 'string' ? error.code : ''
  if (OUTBOX_ERROR_SET.has(code)) return code
  const message = typeof error?.message === 'string'
    ? error.message
    : (typeof error === 'string' ? error : '')
  if (message.startsWith('no live agent')) return 'agent_offline'
  if (message === 'agent followup unavailable') return 'followup_unavailable'
  if (message === 'missing session id') return 'missing_session'
  return OUTBOX_ERROR_SET.has(fallback) ? fallback : 'notifier_failed'
}

/** DSH followup source.kind values corresponding to each persistent outbox type. */
export const NOTIFICATION_SOURCE_KINDS = Object.freeze({
  watchdog: 'antigravity-monitor',
  completion: 'antigravity-monitor-completion',
  interaction: 'antigravity-monitor-interaction',
})

export function outboxTypeForSourceKind(kind) {
  for (const type of OUTBOX_TYPES) {
    if (NOTIFICATION_SOURCE_KINDS[type] === kind) return type
  }
  return ''
}

/** Returns true when a notifier result is the explicit acknowledgement accepted only after an event confirms it. */
export function isExplicitNotificationAck(value) {
  return Boolean(
    value
    && typeof value === 'object'
    && !Array.isArray(value)
    && value.ok === true
    && typeof value.messageId === 'string'
    && value.messageId.length > 0
    && value.messageId.length <= 128,
  )
}

/** Accepted only when an explicit ack also proves the next-step `steer` handoff that can yield a blocking wait. */
export function isYieldableNotificationAck(value) {
  return isExplicitNotificationAck(value) && value.yieldable === true
}

/** Exponential retry delay shared with the legacy interaction reminder schedule (1s..16s). */
export function outboxRetryDelay(attempts) {
  const exponent = Math.min(Math.max(0, (Number.isFinite(attempts) ? attempts : 1) - 1), 10)
  return Math.min(OUTBOX_RETRY_BASE_MS * (2 ** exponent), OUTBOX_RETRY_MAX_MS)
}

function boundedString(value, max, { trim = false } = {}) {
  if (typeof value !== 'string') return ''
  const text = trim ? value.trim() : value
  if (text.length <= max) return text
  return max <= 1 ? text.slice(0, max) : text.slice(0, max - 1) + '…'
}

function finiteNumber(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function normalizeIds(value, fallbackId = '') {
  const ids = []
  const push = (item) => {
    if (typeof item !== 'string') return
    const id = item.trim()
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id) || ids.includes(id)) return
    if (ids.length < MAX_OUTBOX_IDS) ids.push(id)
  }
  if (Array.isArray(value)) for (const item of value) push(item)
  else push(value)
  if (!ids.length && fallbackId) push(fallbackId)
  return ids
}

/** Normalize one persisted outbox entry to a bounded, secret-free metadata record. */
export function normalizeOutboxEntry(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  let type = typeof raw.type === 'string' ? raw.type : ''
  if (!OUTBOX_TYPES.includes(type) && typeof raw.kind === 'string') {
    // Accept a legacy note that used `kind` for the outbox type.
    type = OUTBOX_TYPES.includes(raw.kind) ? raw.kind : ''
  }
  if (!OUTBOX_TYPES.includes(type)) return null
  const key = boundedString(raw.key, 256, { trim: true })
  if (!key) return null
  const sessionId = boundedString(raw.sessionId, 128, { trim: true })
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)) return null
  let status = typeof raw.status === 'string' ? raw.status : 'pending'
  if (!OUTBOX_STATUSES.includes(status)) status = 'superseded'
  const createdAt = Math.max(0, finiteNumber(raw.createdAt, now))
  const updatedAt = Math.max(createdAt, finiteNumber(raw.updatedAt, createdAt))
  const runIds = normalizeIds(raw.runIds, typeof raw.runId === 'string' ? raw.runId : '')
  const suppressedRunIds = normalizeIds(raw.suppressedRunIds)
  const runId = boundedString(raw.runId, 128, { trim: true }) || runIds[0] || ''
  const requestId = boundedString(raw.requestId, 128, { trim: true })
  const generationRaw = finiteNumber(raw.generation, 0)
  const generation = Number.isInteger(generationRaw) && generationRaw >= 0 ? Math.min(generationRaw, 1e9) : 0
  const attemptsRaw = finiteNumber(raw.attempts, 0)
  const attempts = Number.isInteger(attemptsRaw) && attemptsRaw >= 0 ? Math.min(attemptsRaw, 1e6) : 0
  const messageId = boundedString(raw.messageId, 128, { trim: true })
  const deliveredAtRaw = finiteNumber(raw.deliveredAt, 0)
  const deliveredAt = deliveredAtRaw > 0 ? deliveredAtRaw : null
  const codes = []
  if (Array.isArray(raw.codes)) {
    for (const item of raw.codes) {
      const code = boundedString(item, 64, { trim: true })
      if (code && !codes.includes(code) && codes.length < 16) codes.push(code)
    }
  }
  const entry = {
    key,
    type,
    status,
    sessionId,
    runId,
    runIds,
    requestId,
    generation,
    attempts,
    createdAt,
    updatedAt,
    nextAttemptAt: Math.max(0, finiteNumber(raw.nextAttemptAt, 0)),
    lastError: normalizeOutboxErrorCategory(raw.lastError),
    messageId,
    deliveredAt,
    codes,
  }
  const reason = boundedString(raw.reason, 64, { trim: true })
  if (reason) entry.reason = reason
  const batchId = boundedString(raw.batchId, 128, { trim: true })
  if (batchId) entry.batchId = batchId
  if (suppressedRunIds.length) entry.suppressedRunIds = suppressedRunIds
  return entry
}

/** Normalize and dedupe persisted outbox entries; unknown fields are dropped rather than trusted. */
export function normalizeOutbox(raw, now = Date.now()) {
  if (!Array.isArray(raw)) return []
  const byKey = new Map()
  for (const item of raw) {
    const entry = normalizeOutboxEntry(item, now)
    if (!entry) continue
    byKey.set(entry.key, entry)
  }
  return [...byKey.values()]
}

/** Drop oldest completed tombstones to keep the outbox bounded without ever evicting pending/sent entries. */
export function trimOutbox(entries, {
  maxEntries = MAX_OUTBOX_ENTRIES,
  maxTombstones = MAX_OUTBOX_TOMBSTONES,
} = {}) {
  const list = Array.isArray(entries) ? entries : []
  const active = []
  const terminal = []
  for (const entry of list) {
    if (!entry) continue
    if (entry.status === 'pending' || entry.status === 'sent') active.push(entry)
    else terminal.push(entry)
  }
  const sortedTerminal = [...terminal].sort((left, right) => {
    const delta = (right.updatedAt ?? right.createdAt ?? 0) - (left.updatedAt ?? left.createdAt ?? 0)
    return delta || String(right.key).localeCompare(String(left.key))
  })
  const room = Math.max(0, Math.min(maxTombstones, maxEntries - active.length))
  const kept = new Set([...active, ...sortedTerminal.slice(0, room)].map((entry) => entry.key))
  return list.filter((entry) => entry && kept.has(entry.key))
}
