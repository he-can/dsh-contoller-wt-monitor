/** User-configured default model choices for external agents, persisted as plugin data. */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { normalizeAutoCompactThreshold } from './monitor.js'

export const HARNESSES = ['antigravity', 'codex']
export const DEFAULTS_VERSION = 2
export const PERMISSIONS = Object.freeze(['readonly', 'auto', 'allow'])
const MODEL_PATTERN = /^[A-Za-z0-9._:@/-]{1,120}$/
const EFFORT_PATTERN = /^[a-z0-9._-]{1,24}$/

/** Normalize a stored or submitted permission value; undefined when absent or invalid. */
export function normalizePermission(value) {
  return PERMISSIONS.includes(value) ? value : undefined
}

/** Whether a permission grants write/command capability (auto or full-access allow). */
export function isWritablePermission(value) {
  return value === 'auto' || value === 'allow'
}

function migrateStoredPermission(value, version) {
  const permission = normalizePermission(value)
  if (!permission) return undefined
  if (version < DEFAULTS_VERSION && permission === 'allow') return 'auto'
  return permission
}

/** Default subagent policy used when a harness has no saved values. */
export const SUBAGENT_DEFAULTS = Object.freeze({ allowSubagents: true, maxDepth: 1, maxConcurrent: 4 })

/** Inclusive integer ranges accepted for the subagent limits. */
export const SUBAGENT_LIMITS = Object.freeze({
  maxDepth: Object.freeze({ min: 0, max: 8 }),
  maxConcurrent: Object.freeze({ min: 1, max: 16 }),
})

function inRange(value, { min, max }) {
  return Number.isInteger(value) && value >= min && value <= max
}

/** Fill the subagent policy with defaults, dropping malformed stored values. */
export function normalizeSubagentSettings(entry) {
  const source = entry && typeof entry === 'object' && !Array.isArray(entry) ? entry : {}
  return {
    allowSubagents: typeof source.allowSubagents === 'boolean' ? source.allowSubagents : SUBAGENT_DEFAULTS.allowSubagents,
    maxDepth: inRange(source.maxDepth, SUBAGENT_LIMITS.maxDepth) ? source.maxDepth : SUBAGENT_DEFAULTS.maxDepth,
    maxConcurrent: inRange(source.maxConcurrent, SUBAGENT_LIMITS.maxConcurrent) ? source.maxConcurrent : SUBAGENT_DEFAULTS.maxConcurrent,
  }
}

/** Path of the plugin-owned defaults file: $DSH_HOME/subagent-monitor/defaults.json. */
export function defaultsFilePath({ env = process.env, home = os.homedir() } = {}) {
  const root = typeof env?.DSH_HOME === 'string' && env.DSH_HOME.trim()
    ? env.DSH_HOME.trim()
    : path.join(home, '.dsh')
  return path.join(root, 'subagent-monitor', 'defaults.json')
}

/** Shape saved selections tolerantly: unknown keys and malformed entries are dropped. Legacy v1/unversioned "allow" migrates to "auto". */
export function normalizeSavedDefaults(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  const version = Number.isInteger(source.version) && source.version >= DEFAULTS_VERSION ? source.version : 1
  const harnesses = source.harnesses && typeof source.harnesses === 'object' && !Array.isArray(source.harnesses)
    ? source.harnesses
    : {}
  const result = { version: DEFAULTS_VERSION, harnesses: {} }
  const threshold = normalizeAutoCompactThreshold(source.autoCompactThresholdTokens, undefined)
  if (threshold !== undefined) result.autoCompactThresholdTokens = threshold
  for (const harness of HARNESSES) {
    const entry = harnesses[harness]
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const model = typeof entry.model === 'string' ? entry.model.trim() : ''
    const effort = typeof entry.effort === 'string' ? entry.effort.trim().toLowerCase() : ''
    if (!MODEL_PATTERN.test(model)) continue
    if (effort && !EFFORT_PATTERN.test(effort)) continue
    const permission = migrateStoredPermission(entry.permission, version)
    result.harnesses[harness] = {
      model,
      effort,
      ...normalizeSubagentSettings(entry),
      ...(permission ? { permission } : {}),
    }
  }
  return result
}

/** Read saved defaults; a missing or malformed file yields no saved selections. */
export function readDefaults(file, { diag = () => {} } = {}) {
  try {
    return normalizeSavedDefaults(JSON.parse(fs.readFileSync(file, 'utf8')))
  } catch (error) {
    if (error?.code !== 'ENOENT') diag('defaults read: ' + (error?.message ?? error))
    return { version: DEFAULTS_VERSION, harnesses: {} }
  }
}

/** Write defaults atomically (temp file in the same directory, then rename). */
export function writeDefaults(file, value) {
  const normalized = normalizeSavedDefaults(value)
  const directory = path.dirname(file)
  fs.mkdirSync(directory, { recursive: true })
  const temp = path.join(directory, '.' + path.basename(file) + '.' + process.pid + '.' + randomUUID() + '.tmp')
  try {
    fs.writeFileSync(temp, JSON.stringify(normalized, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
    fs.renameSync(temp, file)
    return normalized
  } catch (error) {
    try { fs.unlinkSync(temp) } catch { /* temp never created or already renamed */ }
    throw error
  }
}

function cloneSavedDefaults(value) {
  const harnesses = {}
  for (const [key, entry] of Object.entries(value.harnesses || {})) {
    harnesses[key] = { ...entry }
  }
  const result = { version: value.version ?? DEFAULTS_VERSION, harnesses }
  if (value.autoCompactThresholdTokens !== undefined) {
    result.autoCompactThresholdTokens = value.autoCompactThresholdTokens
  }
  return result
}

/** Small file-backed store, cached by stat (mtimeMs + size) so external edits are picked up immediately. */
export class DefaultsStore {
  constructor(file, { diag = () => {} } = {}) {
    this.file = file
    this.diag = diag
    this._cache = null
  }

  read() {
    let stat
    try {
      stat = fs.statSync(this.file)
    } catch (error) {
      this._cache = null
      if (error?.code !== 'ENOENT') this.diag('defaults read: ' + (error?.message ?? error))
      return { version: DEFAULTS_VERSION, harnesses: {} }
    }
    if (this._cache && this._cache.mtimeMs === stat.mtimeMs && this._cache.size === stat.size) {
      return cloneSavedDefaults(this._cache.value)
    }
    const value = readDefaults(this.file, { diag: this.diag })
    this._cache = { mtimeMs: stat.mtimeMs, size: stat.size, value }
    return cloneSavedDefaults(value)
  }

  write(value) {
    const normalized = writeDefaults(this.file, value)
    try {
      const stat = fs.statSync(this.file)
      this._cache = { mtimeMs: stat.mtimeMs, size: stat.size, value: normalized }
    } catch {
      this._cache = null
    }
    return cloneSavedDefaults(normalized)
  }
}

function chooseEffort(harnessOptions, model, preferred) {
  const efforts = Array.isArray(model?.efforts) ? model.efforts : []
  if (!efforts.length) return ''
  for (const candidate of [preferred, model?.defaultEffort, harnessOptions?.defaultEffort]) {
    if (candidate && efforts.some(effort => effort.id === candidate)) return candidate
  }
  return efforts[0].id
}

/** Probe-provided default selection for one harness. */
export function probeDefault(harnessOptions) {
  const models = Array.isArray(harnessOptions?.models) ? harnessOptions.models : []
  const model = models.find(item => item.id === harnessOptions?.defaultModel) || models[0]
  if (!model) return { model: '', effort: '' }
  return { model: model.id, effort: chooseEffort(harnessOptions, model, harnessOptions?.defaultEffort) }
}

/**
 * Resolve the effective default for each harness. Saved selections win while
 * the live option list still accepts them; otherwise the probe default applies.
 * When the probe failed (source fallback), valid saved selections are trusted.
 */
export function resolveDefaults(options, saved) {
  const fallbackPermission = normalizePermission(options?.defaultPermission) || 'readonly'
  const result = {}
  for (const harness of HARNESSES) {
    const harnessOptions = options?.harnesses?.[harness] ?? null
    const stored = saved?.harnesses?.[harness]
    const probe = probeDefault(harnessOptions)
    let chosen = { ...probe, source: 'probe' }
    if (stored?.model) {
      if (harnessOptions && harnessOptions.source !== 'live') {
        chosen = { model: stored.model, effort: stored.effort || probe.effort, source: 'saved' }
      } else if (harnessOptions) {
        const models = Array.isArray(harnessOptions.models) ? harnessOptions.models : []
        const model = models.find(item => item.id === stored.model)
        if (model) {
          chosen = { model: model.id, effort: chooseEffort(harnessOptions, model, stored.effort), source: 'saved' }
        }
      }
    }
    result[harness] = {
      ...chosen,
      ...normalizeSubagentSettings(stored),
      permission: normalizePermission(stored?.permission) || fallbackPermission,
    }
  }
  return result
}

/** Validate the structure and syntax of a defaults save request. */
export function validateDefaultsInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'invalidBody' }
  const value = {}
  if (body.autoCompactThresholdTokens !== undefined) {
    const threshold = normalizeAutoCompactThreshold(body.autoCompactThresholdTokens, undefined)
    if (threshold === undefined) {
      return {
        error: 'invalidAutoCompactThreshold',
        message: 'autoCompactThresholdTokens must be 0 or a positive integer between 10000 and 10000000.',
      }
    }
    value.autoCompactThresholdTokens = threshold
  }
  const source = body.harnesses
  if (source === undefined) {
    if (value.autoCompactThresholdTokens === undefined) return { error: 'invalidDefaults' }
    return { value: { ...value, harnesses: {} } }
  }
  if (!source || typeof source !== 'object' || Array.isArray(source)) return { error: 'invalidDefaults' }
  const keys = Object.keys(source)
  if (!keys.length && value.autoCompactThresholdTokens === undefined) return { error: 'invalidDefaults' }
  const harnesses = {}
  for (const key of keys) {
    if (!HARNESSES.includes(key)) return { error: 'invalidHarness' }
    const entry = source[key]
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return { error: 'invalidBody' }
    const model = typeof entry.model === 'string' ? entry.model.trim() : ''
    const effort = typeof entry.effort === 'string' ? entry.effort.trim().toLowerCase() : ''
    if (!MODEL_PATTERN.test(model)) return { error: 'invalidModel', harness: key }
    if (!EFFORT_PATTERN.test(effort)) return { error: 'invalidEffort', harness: key }
    const selection = { model, effort }
    if (entry.permission !== undefined) {
      const permission = normalizePermission(entry.permission)
      if (!permission) {
        return { error: 'invalidPermission', harness: key, message: 'permission must be "readonly", "auto", or "allow" for ' + key + '.' }
      }
      selection.permission = permission
    }
    if (entry.allowSubagents !== undefined) {
      if (typeof entry.allowSubagents !== 'boolean') {
        return { error: 'invalidAllowSubagents', harness: key, message: 'allowSubagents must be a boolean for ' + key + '.' }
      }
      selection.allowSubagents = entry.allowSubagents
    }
    for (const [field, limits] of Object.entries(SUBAGENT_LIMITS)) {
      if (entry[field] === undefined) continue
      if (!inRange(entry[field], limits)) {
        return {
          error: field === 'maxDepth' ? 'invalidMaxDepth' : 'invalidMaxConcurrent',
          harness: key,
          message: field + ' must be an integer between ' + limits.min + ' and ' + limits.max + ' for ' + key + '.',
        }
      }
      selection[field] = entry[field]
    }
    harnesses[key] = selection
  }
  value.harnesses = harnesses
  return { value }
}

/** Check one selection against live options; failed probes skip list validation. */
export function checkSelection(harness, selection, options) {
  const harnessOptions = options?.harnesses?.[harness]
  if (!harnessOptions || harnessOptions.source !== 'live') return null
  const models = Array.isArray(harnessOptions.models) ? harnessOptions.models : []
  const model = models.find(item => item.id === selection.model)
  if (!model) {
    return {
      harness,
      error: 'invalidModel',
      message: 'Unknown model "' + selection.model + '" for ' + harness + '. Available models: ' + (models.map(item => item.id).join(', ') || '(none)'),
    }
  }
  const efforts = Array.isArray(model.efforts) ? model.efforts : []
  if (efforts.length && !efforts.some(effort => effort.id === selection.effort)) {
    return {
      harness,
      error: 'invalidEffort',
      message: 'Invalid effort "' + selection.effort + '" for ' + harness + ' model ' + model.id + '. Available efforts: ' + efforts.map(effort => effort.id).join(', '),
    }
  }
  return null
}

/** Return the first validation failure among submitted harness selections. */
export function validateSelections(selections, options) {
  for (const [harness, selection] of Object.entries(selections)) {
    const failure = checkSelection(harness, selection, options)
    if (failure) return failure
  }
  return null
}

/** Merge submitted harness selections over the saved file contents. */
export function mergeDefaults(saved, selections, autoCompactThresholdTokens) {
  const base = normalizeSavedDefaults(saved)
  const next = { version: DEFAULTS_VERSION, harnesses: { ...base.harnesses } }
  const threshold = autoCompactThresholdTokens !== undefined
    ? normalizeAutoCompactThreshold(autoCompactThresholdTokens, base.autoCompactThresholdTokens)
    : base.autoCompactThresholdTokens
  if (threshold !== undefined) next.autoCompactThresholdTokens = threshold
  for (const [harness, selection] of Object.entries(selections)) {
    const existing = next.harnesses[harness]
    const permission = selection.permission !== undefined
      ? normalizePermission(selection.permission)
      : normalizePermission(existing?.permission)
    next.harnesses[harness] = {
      model: selection.model,
      effort: selection.effort,
      ...normalizeSubagentSettings(existing),
      ...(selection.allowSubagents !== undefined ? { allowSubagents: selection.allowSubagents } : {}),
      ...(selection.maxDepth !== undefined ? { maxDepth: selection.maxDepth } : {}),
      ...(selection.maxConcurrent !== undefined ? { maxConcurrent: selection.maxConcurrent } : {}),
      ...(permission ? { permission } : {}),
    }
  }
  return normalizeSavedDefaults(next)
}
