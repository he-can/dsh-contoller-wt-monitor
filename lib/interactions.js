/** Protocol-agnostic in-memory pending interaction broker for human-in-the-loop runs. */

import { randomUUID } from 'node:crypto'

const VALID_HARNESSES = new Set(['antigravity', 'codex'])
const VALID_TYPES = new Set(['approval', 'question'])
const VALID_CANCEL_STATUSES = new Set(['cancelled', 'expired'])
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

const REDACTED = '[REDACTED]'
const TRUNCATED = '[Truncated]'

const MAX_ID_CHARS = 256
const MAX_KIND_CHARS = 100
const MAX_TITLE_CHARS = 200
const MAX_SUMMARY_CHARS = 2000
const MAX_LABEL_CHARS = 300
const MAX_DESCRIPTION_CHARS = 1000
const MAX_HEADER_CHARS = 200
const MAX_QUESTION_CHARS = 2000
const MAX_OPTIONS = 50
const MAX_QUESTIONS = 50
const MAX_REASON_CHARS = 500

const MAX_DETAILS_DEPTH = 6
const MAX_DETAILS_KEYS = 50
const MAX_DETAILS_ARRAY = 100
const MAX_DETAILS_NODES = 500
const MAX_DETAILS_STRING_CHARS = 2000
const MAX_DETAILS_TOTAL_CHARS = 16000

const MAX_ANSWER_ITEMS = 100
const MAX_ANSWER_CHARS = 4000
const MAX_TOTAL_ANSWER_CHARS = 16000

const NOT_FOUND_MESSAGE = 'Interaction not found.'

/** Error with a stable machine-readable code and optional short detail string. */
export class InteractionError extends Error {
  constructor(code, message, detail = '') {
    super(typeof message === 'string' && message ? message : String(code))
    this.name = 'InteractionError'
    this.code = String(code)
    this.detail = detail == null ? '' : String(detail).slice(0, MAX_REASON_CHARS)
  }
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function truncateText(value, max) {
  if (value.length <= max) return value
  if (max <= 1) return value.slice(0, max)
  return `${value.slice(0, max - 1)}…`
}

function requireId(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > MAX_ID_CHARS) {
    throw new InteractionError('invalidDescriptor', `Invalid ${label}.`)
  }
  return value
}

function requireText(value, label, max, { trim = false } = {}) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new InteractionError('invalidDescriptor', `Invalid ${label}.`)
  }
  const text = trim ? value.trim() : value
  return truncateText(text, max)
}

function optionalText(value, label, max) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') {
    throw new InteractionError('invalidDescriptor', `Invalid ${label}.`)
  }
  return truncateText(value, max)
}

function optionalBoolean(value, label) {
  if (value === undefined || value === null) return false
  if (typeof value !== 'boolean') {
    throw new InteractionError('invalidDescriptor', `Invalid ${label}.`)
  }
  return value
}

function normalizeGeneration(value, { optional = false } = {}) {
  if (optional && (value === undefined || value === null)) return 0
  if (!Number.isInteger(value) || value < 0) {
    throw new InteractionError('invalidDescriptor', 'Generation must be a non-negative integer.')
  }
  return value
}

function normalizeCancelOptions(options, defaultStatus, defaultReason) {
  const opts = options === undefined ? {} : options
  if (!isPlainObject(opts)) {
    throw new InteractionError('invalidDescriptor', 'Cancel options must be an object.')
  }
  const status = opts.status === undefined ? defaultStatus : opts.status
  if (!VALID_CANCEL_STATUSES.has(status)) {
    throw new InteractionError('invalidDescriptor', 'Cancel status must be "cancelled" or "expired".')
  }
  const rawReason = opts.reason === undefined ? defaultReason : opts.reason
  const reason = rawReason == null ? status : truncateText(String(rawReason), MAX_REASON_CHARS)
  return { status, reason }
}

function sanitizeDetailsValue(value, depth, budget, ancestors) {
  if (budget.nodes <= 0) return { include: true, value: TRUNCATED }
  budget.nodes -= 1

  if (value === null) return { include: true, value: null }

  const kind = typeof value
  if (kind === 'boolean') return { include: true, value }
  if (kind === 'number') return { include: true, value: Number.isFinite(value) ? value : null }
  if (kind === 'string') {
    const limit = Math.min(MAX_DETAILS_STRING_CHARS, budget.chars)
    const clipped = truncateText(value, limit)
    budget.chars -= clipped.length
    return { include: true, value: clipped }
  }
  if (kind !== 'object') return { include: false, value: undefined }

  if (ancestors.has(value)) return { include: true, value: TRUNCATED }
  if (depth >= MAX_DETAILS_DEPTH) return { include: true, value: TRUNCATED }

  if (Array.isArray(value)) {
    ancestors.add(value)
    const out = []
    const limit = Math.min(value.length, MAX_DETAILS_ARRAY)
    for (let i = 0; i < limit; i += 1) {
      if (budget.nodes <= 0) break
      const item = sanitizeDetailsValue(value[i], depth + 1, budget, ancestors)
      if (item.include) out.push(item.value)
    }
    ancestors.delete(value)
    return { include: true, value: out }
  }

  if (!isPlainObject(value)) return { include: false, value: undefined }

  ancestors.add(value)
  const out = {}
  const keys = Object.keys(value)
  let written = 0
  for (let i = 0; i < keys.length && written < MAX_DETAILS_KEYS; i += 1) {
    const key = keys[i]
    if (FORBIDDEN_KEYS.has(key)) continue
    if (budget.nodes <= 0) break
    const safeKey = truncateText(key, MAX_ID_CHARS)
    if (FORBIDDEN_KEYS.has(safeKey)) continue
    const entry = sanitizeDetailsValue(value[key], depth + 1, budget, ancestors)
    if (entry.include) {
      out[safeKey] = entry.value
      written += 1
    }
  }
  ancestors.delete(value)
  return { include: true, value: out }
}

function normalizeDetails(details) {
  if (details === undefined || details === null) return null
  if (!isPlainObject(details)) {
    throw new InteractionError('invalidDescriptor', 'Invalid details: expected a plain object.')
  }
  const budget = { nodes: MAX_DETAILS_NODES, chars: MAX_DETAILS_TOTAL_CHARS }
  return sanitizeDetailsValue(details, 0, budget, new Set()).value
}

function cloneJson(value) {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(cloneJson)
  const out = {}
  for (const key of Object.keys(value)) {
    out[key] = cloneJson(value[key])
  }
  return out
}

function assertNoForbiddenKeys(obj, code, label) {
  if (Object.getOwnPropertySymbols(obj).length > 0) {
    throw new InteractionError(code, `${label} must not contain symbol keys.`)
  }
  const keys = Object.getOwnPropertyNames(obj)
  for (const key of keys) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new InteractionError(code, `${label} contains a forbidden property.`)
    }
  }
  return keys
}

function normalizeApprovalOptions(rawOptions) {
  if (!Array.isArray(rawOptions) || rawOptions.length === 0 || rawOptions.length > MAX_OPTIONS) {
    throw new InteractionError('invalidDescriptor', 'Approval requires a non-empty options array.')
  }
  const seen = new Set()
  return rawOptions.map((item) => {
    if (!isPlainObject(item)) {
      throw new InteractionError('invalidDescriptor', 'Each approval option must be an object.')
    }
    const id = requireId(item.id, 'option.id')
    if (seen.has(id)) {
      throw new InteractionError('invalidDescriptor', 'Approval option ids must be unique.')
    }
    seen.add(id)
    return {
      id,
      label: requireText(item.label, 'option.label', MAX_LABEL_CHARS, { trim: true }),
      kind: optionalText(item.kind, 'option.kind', MAX_KIND_CHARS),
    }
  })
}

function normalizeQuestions(rawQuestions) {
  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0 || rawQuestions.length > MAX_QUESTIONS) {
    throw new InteractionError('invalidDescriptor', 'Question requires a non-empty questions array.')
  }
  const seen = new Set()
  return rawQuestions.map((item) => {
    if (!isPlainObject(item)) {
      throw new InteractionError('invalidDescriptor', 'Each question must be an object.')
    }
    const id = requireId(item.id, 'question.id')
    if (FORBIDDEN_KEYS.has(id)) {
      throw new InteractionError('invalidDescriptor', 'Invalid question.id.')
    }
    if (seen.has(id)) {
      throw new InteractionError('invalidDescriptor', 'Question ids must be unique.')
    }
    seen.add(id)
    let options = []
    if (item.options !== undefined && item.options !== null) {
      if (!Array.isArray(item.options) || item.options.length > MAX_OPTIONS) {
        throw new InteractionError('invalidDescriptor', 'Invalid question.options.')
      }
      options = item.options.map((opt) => {
        if (!isPlainObject(opt)) {
          throw new InteractionError('invalidDescriptor', 'Each question option must be an object.')
        }
        return {
          label: requireText(opt.label, 'question.option.label', MAX_LABEL_CHARS, { trim: true }),
          description: optionalText(opt.description, 'question.option.description', MAX_DESCRIPTION_CHARS),
        }
      })
    }
    return {
      id,
      header: optionalText(item.header, 'question.header', MAX_HEADER_CHARS),
      question: requireText(item.question, 'question.question', MAX_QUESTION_CHARS),
      options,
      isOther: optionalBoolean(item.isOther, 'question.isOther'),
      isSecret: optionalBoolean(item.isSecret, 'question.isSecret'),
    }
  })
}

function normalizeOwner(owner) {
  if (!isPlainObject(owner)) {
    throw new InteractionError('invalidDescriptor', 'Owner must be an object.')
  }
  return {
    runId: requireId(owner.runId, 'owner.runId'),
    sessionId: requireId(owner.sessionId, 'owner.sessionId'),
    generation: normalizeGeneration(owner.generation, { optional: true }),
  }
}

function normalizeDescriptor(descriptor) {
  if (!isPlainObject(descriptor)) {
    throw new InteractionError('invalidDescriptor', 'Descriptor must be an object.')
  }
  if (!VALID_HARNESSES.has(descriptor.harness)) {
    throw new InteractionError('invalidDescriptor', 'Invalid harness.')
  }
  if (typeof descriptor.kind !== 'string' || !descriptor.kind.trim() || descriptor.kind.length > MAX_KIND_CHARS) {
    throw new InteractionError('invalidDescriptor', 'Invalid kind.')
  }
  if (!VALID_TYPES.has(descriptor.type)) {
    throw new InteractionError('invalidDescriptor', 'Invalid descriptor type.')
  }

  const title = requireText(descriptor.title, 'title', MAX_TITLE_CHARS, { trim: true })
  const summary = optionalText(descriptor.summary, 'summary', MAX_SUMMARY_CHARS)
  const details = normalizeDetails(descriptor.details)

  let options = []
  let questions = []
  if (descriptor.type === 'approval') {
    if (descriptor.questions !== undefined && descriptor.questions !== null) {
      if (!Array.isArray(descriptor.questions) || descriptor.questions.length > 0) {
        throw new InteractionError('invalidDescriptor', 'Approval descriptor must not include questions.')
      }
    }
    options = normalizeApprovalOptions(descriptor.options)
  } else {
    if (descriptor.options !== undefined && descriptor.options !== null) {
      if (!Array.isArray(descriptor.options) || descriptor.options.length > 0) {
        throw new InteractionError('invalidDescriptor', 'Question descriptor must not include approval options.')
      }
    }
    questions = normalizeQuestions(descriptor.questions)
  }

  return {
    harness: descriptor.harness,
    kind: descriptor.kind.trim(),
    type: descriptor.type,
    title,
    summary,
    details,
    options,
    questions,
  }
}

function validateDecision(record, decision) {
  if (!isPlainObject(decision)) {
    throw new InteractionError('invalidDecision', 'Decision must be a plain object.')
  }
  const keys = assertNoForbiddenKeys(decision, 'invalidDecision', 'Decision')

  if (record.type === 'approval') {
    if (keys.length !== 1 || keys[0] !== 'choice') {
      throw new InteractionError('invalidDecision', 'Approval decision must contain only "choice".')
    }
    const { choice } = decision
    if (typeof choice !== 'string' || !choice) {
      throw new InteractionError('invalidDecision', 'Approval choice must be a non-empty string.')
    }
    const matched = record.options.some((opt) => opt.id === choice)
    if (!matched) {
      throw new InteractionError('invalidDecision', 'Approval choice does not match any option id.')
    }
    return {
      liveDecision: { choice },
      storedDecision: { choice },
    }
  }

  if (keys.length !== 1 || keys[0] !== 'answers') {
    throw new InteractionError('invalidDecision', 'Question decision must contain only "answers".')
  }
  const { answers } = decision
  if (!isPlainObject(answers)) {
    throw new InteractionError('invalidDecision', 'Question answers must be a plain object.')
  }
  const answerKeys = assertNoForbiddenKeys(answers, 'invalidDecision', 'Answers')
  const expectedIds = new Set(record.questions.map((q) => q.id))
  for (const key of answerKeys) {
    if (!expectedIds.has(key)) {
      throw new InteractionError('invalidDecision', 'Answers contain an unknown question id.')
    }
  }

  const liveAnswers = {}
  const storedAnswers = {}
  let totalChars = 0

  for (const q of record.questions) {
    if (!Object.prototype.hasOwnProperty.call(answers, q.id)) {
      throw new InteractionError('invalidDecision', `Missing answer for question "${q.id}".`)
    }
    const rawList = answers[q.id]
    if (!Array.isArray(rawList) || rawList.length === 0 || rawList.length > MAX_ANSWER_ITEMS) {
      throw new InteractionError('invalidDecision', `Answer for question "${q.id}" must be a non-empty array.`)
    }
    const allowedLabels = q.options.length > 0 && !q.isOther
      ? new Set(q.options.map((opt) => opt.label))
      : null
    const seen = allowedLabels ? new Set() : null
    const normalized = []

    for (const entry of rawList) {
      if (typeof entry !== 'string' || entry.length > MAX_ANSWER_CHARS) {
        throw new InteractionError('invalidDecision', `Invalid answer value for question "${q.id}".`)
      }
      const trimmed = entry.trim()
      if (!trimmed) {
        throw new InteractionError('invalidDecision', `Answer value for question "${q.id}" must not be empty.`)
      }
      if (allowedLabels) {
        if (!allowedLabels.has(trimmed)) {
          throw new InteractionError('invalidDecision', `Answer for question "${q.id}" must match an option label.`)
        }
        if (seen.has(trimmed)) continue
        seen.add(trimmed)
      }
      totalChars += trimmed.length
      if (totalChars > MAX_TOTAL_ANSWER_CHARS) {
        throw new InteractionError('invalidDecision', 'Total answer length exceeds limit.')
      }
      normalized.push(trimmed)
    }

    liveAnswers[q.id] = normalized
    storedAnswers[q.id] = q.isSecret ? [REDACTED] : normalized.slice()
  }

  return {
    liveDecision: { answers: liveAnswers },
    storedDecision: { answers: storedAnswers },
  }
}

function buildView(record) {
  return {
    requestId: record.requestId,
    runId: record.runId,
    harness: record.harness,
    kind: record.kind,
    type: record.type,
    title: record.title,
    summary: record.summary,
    details: cloneJson(record.details),
    options: record.options.map((opt) => ({ id: opt.id, label: opt.label, kind: opt.kind })),
    questions: record.questions.map((q) => ({
      id: q.id,
      header: q.header,
      question: q.question,
      options: q.options.map((opt) => ({ label: opt.label, description: opt.description })),
      isOther: q.isOther,
      isSecret: q.isSecret,
    })),
    status: record.status,
    requestedAt: record.requestedAt,
    resolvedAt: record.resolvedAt,
    reason: record.reason,
    decision: record.decision === null ? null : cloneJson(record.decision),
  }
}

function settleTerminal(record, status, reason, resolvedAt) {
  if (record.status !== 'pending') return false
  record.status = status
  record.resolvedAt = resolvedAt
  record.reason = reason
  record.decision = null
  const resolve = record.resolve
  record.resolve = null
  if (resolve) resolve({ status, reason })
  return true
}

function pruneRun(run, limit) {
  if (run.records.size <= limit) return
  for (const [id, record] of run.records) {
    if (run.records.size <= limit) break
    if (record.status !== 'pending') {
      run.records.delete(id)
    }
  }
}

/** Tracks pending and settled interaction requests scoped by runId, sessionId, and generation. */
export class InteractionBroker {
  #runs = new Map()

  constructor(options = {}) {
    const opts = options == null ? {} : options
    if (!isPlainObject(opts)) {
      throw new InteractionError('invalidDescriptor', 'Broker options must be an object.')
    }
    const {
      now = () => Date.now(),
      newId = () => randomUUID(),
      historyLimit = 50,
    } = opts
    if (typeof now !== 'function') {
      throw new InteractionError('invalidDescriptor', 'Broker now option must be a function.')
    }
    if (typeof newId !== 'function') {
      throw new InteractionError('invalidDescriptor', 'Broker newId option must be a function.')
    }
    if (!Number.isInteger(historyLimit) || historyLimit < 0) {
      throw new InteractionError('invalidDescriptor', 'Broker historyLimit must be a non-negative integer.')
    }
    this.now = now
    this.newId = newId
    this.historyLimit = historyLimit
  }

  #requireRun(runId, sessionId) {
    if (typeof runId !== 'string' || !runId || typeof sessionId !== 'string' || !sessionId) {
      throw new InteractionError('notFound', NOT_FOUND_MESSAGE)
    }
    const run = this.#runs.get(runId)
    if (!run || run.sessionId !== sessionId) {
      throw new InteractionError('notFound', NOT_FOUND_MESSAGE)
    }
    return run
  }

  open(owner, descriptor) {
    const { runId, sessionId, generation } = normalizeOwner(owner)
    const existing = this.#runs.get(runId)
    if (existing) {
      if (existing.sessionId !== sessionId) {
        throw new InteractionError('notFound', NOT_FOUND_MESSAGE)
      }
      if (generation < existing.generation) {
        throw new InteractionError('staleRound', 'Interaction arrived for a stale round.')
      }
    }

    const normalized = normalizeDescriptor(descriptor)
    const requestId = requireId(this.newId(), 'requestId')
    if (existing && existing.records.has(requestId)) {
      throw new InteractionError('invalidDescriptor', 'Duplicate requestId generated.')
    }

    let run = existing
    if (!run) {
      run = { runId, sessionId, generation, seq: 0, records: new Map() }
      this.#runs.set(runId, run)
    } else if (generation > run.generation) {
      run.generation = generation
    }

    let resolveOutcome
    const outcome = new Promise((resolve) => {
      resolveOutcome = resolve
    })

    const record = {
      requestId,
      runId,
      generation,
      seq: run.seq++,
      ...normalized,
      status: 'pending',
      requestedAt: this.now(),
      resolvedAt: null,
      reason: '',
      decision: null,
      resolve: resolveOutcome,
    }

    run.records.set(requestId, record)
    pruneRun(run, this.historyLimit)

    return {
      request: buildView(record),
      outcome,
    }
  }

  list(runId, sessionId) {
    const run = this.#requireRun(runId, sessionId)
    const items = Array.from(run.records.values())
    items.sort((a, b) => (a.requestedAt - b.requestedAt) || (a.seq - b.seq))
    return items.map(buildView)
  }

  get(runId, sessionId, requestId) {
    const run = this.#requireRun(runId, sessionId)
    const record = typeof requestId === 'string' && requestId ? run.records.get(requestId) : undefined
    if (!record) {
      throw new InteractionError('notFound', NOT_FOUND_MESSAGE)
    }
    return buildView(record)
  }

  respond(runId, sessionId, requestId, decision) {
    const run = this.#requireRun(runId, sessionId)
    const record = typeof requestId === 'string' && requestId ? run.records.get(requestId) : undefined
    if (!record) {
      throw new InteractionError('notFound', NOT_FOUND_MESSAGE)
    }

    if (record.status === 'answered') {
      throw new InteractionError('alreadyAnswered', 'Interaction has already been answered.')
    }
    if (record.status === 'expired') {
      const msg = record.reason ? `Interaction has expired: ${record.reason}` : 'Interaction has expired.'
      throw new InteractionError('expired', msg, record.reason)
    }
    if (record.status === 'cancelled') {
      const msg = record.reason ? `Interaction was cancelled: ${record.reason}` : 'Interaction was cancelled.'
      throw new InteractionError('cancelled', msg, record.reason)
    }

    const { liveDecision, storedDecision } = validateDecision(record, decision)

    record.status = 'answered'
    record.resolvedAt = this.now()
    record.reason = ''
    record.decision = storedDecision
    const resolve = record.resolve
    record.resolve = null
    pruneRun(run, this.historyLimit)

    if (resolve) resolve({ status: 'answered', decision: liveDecision })
    return buildView(record)
  }

  cancelRun(runId, options) {
    const { status, reason } = normalizeCancelOptions(options, 'cancelled', 'cancelled')
    const run = typeof runId === 'string' ? this.#runs.get(runId) : undefined
    if (!run) return 0

    let count = 0
    let resolvedAt
    for (const record of run.records.values()) {
      if (record.status !== 'pending') continue
      if (count === 0) resolvedAt = this.now()
      if (settleTerminal(record, status, reason, resolvedAt)) count += 1
    }
    if (count > 0) pruneRun(run, this.historyLimit)
    return count
  }

  advanceGeneration(runId, generation, options) {
    const nextGeneration = normalizeGeneration(generation)
    const { status, reason } = normalizeCancelOptions(options, 'expired', 'roundEnded')
    const run = typeof runId === 'string' ? this.#runs.get(runId) : undefined
    if (!run) return 0
    if (nextGeneration < run.generation) return 0
    if (nextGeneration > run.generation) run.generation = nextGeneration

    let count = 0
    let resolvedAt
    for (const record of run.records.values()) {
      if (record.status !== 'pending' || record.generation >= nextGeneration) continue
      if (count === 0) resolvedAt = this.now()
      if (settleTerminal(record, status, reason, resolvedAt)) count += 1
    }
    if (count > 0) pruneRun(run, this.historyLimit)
    return count
  }

  cancelRound(runId, generation, options) {
    const targetGeneration = normalizeGeneration(generation)
    const { status, reason } = normalizeCancelOptions(options, 'cancelled', 'roundCancelled')
    const run = typeof runId === 'string' ? this.#runs.get(runId) : undefined
    if (!run) return 0

    let count = 0
    let resolvedAt
    for (const record of run.records.values()) {
      if (record.status !== 'pending' || record.generation !== targetGeneration) continue
      if (count === 0) resolvedAt = this.now()
      if (settleTerminal(record, status, reason, resolvedAt)) count += 1
    }
    if (count > 0) pruneRun(run, this.historyLimit)
    return count
  }

  dropRun(runId) {
    const run = typeof runId === 'string' ? this.#runs.get(runId) : undefined
    if (!run) return false

    let count = 0
    let resolvedAt
    for (const record of run.records.values()) {
      if (record.status !== 'pending') continue
      if (count === 0) resolvedAt = this.now()
      if (settleTerminal(record, 'cancelled', 'runDropped', resolvedAt)) count += 1
    }
    this.#runs.delete(runId)
    return true
  }

  pendingCount(runId) {
    if (runId !== undefined) {
      const run = typeof runId === 'string' ? this.#runs.get(runId) : undefined
      if (!run) return 0
      let count = 0
      for (const record of run.records.values()) {
        if (record.status === 'pending') count += 1
      }
      return count
    }
    let total = 0
    for (const run of this.#runs.values()) {
      for (const record of run.records.values()) {
        if (record.status === 'pending') total += 1
      }
    }
    return total
  }

  get size() {
    return this.#runs.size
  }
}
