import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {
  defaultsFilePath, normalizeSavedDefaults, readDefaults, writeDefaults, DefaultsStore,
  resolveDefaults, validateDefaultsInput, validateSelections, mergeDefaults, normalizeSubagentSettings,
} from '../lib/defaults.js'

const tempDir = () => fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-defaults-'))
const defaultSubagents = { allowSubagents: true, maxDepth: 1, maxConcurrent: 4 }

const liveOptions = {
  harnesses: {
    antigravity: {
      source: 'live',
      defaultModel: 'gemini-4-neon',
      defaultEffort: 'high',
      models: [
        { id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }, { id: 'xhigh' }], defaultEffort: 'high' },
        { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'low' },
      ],
    },
    codex: {
      source: 'live',
      defaultModel: 'gpt-x',
      defaultEffort: 'high',
      models: [
        { id: 'gpt-x', name: 'gpt-x', efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'high' },
        { id: 'gpt-y', name: 'gpt-y', efforts: [{ id: 'medium' }], defaultEffort: 'medium' },
      ],
    },
  },
}

test('defaultsFilePath uses DSH_HOME and falls back to ~/.dsh', () => {
  assert.equal(
    defaultsFilePath({ env: { DSH_HOME: path.join('C:', 'dsh-home') }, home: path.join('C:', 'Users', 'x') }),
    path.join('C:', 'dsh-home', 'subagent-monitor', 'defaults.json'),
  )
  assert.equal(
    defaultsFilePath({ env: {}, home: path.join('C:', 'Users', 'x') }),
    path.join('C:', 'Users', 'x', '.dsh', 'subagent-monitor', 'defaults.json'),
  )
})

test('defaults read is tolerant and write is atomic and normalized', () => {
  const temp = tempDir()
  try {
    const file = path.join(temp, 'nested', 'defaults.json')
    assert.deepEqual(readDefaults(file), { version: 2, harnesses: {} })
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '{not json')
    const diagnostics = []
    assert.deepEqual(readDefaults(file, { diag: message => diagnostics.push(message) }), { version: 2, harnesses: {} })
    assert.equal(diagnostics.length, 1)
    fs.writeFileSync(file, JSON.stringify({ harnesses: { antigravity: { model: 'bad model', effort: 'high' }, codex: 'nope' } }))
    assert.deepEqual(readDefaults(file).harnesses, {})
    const written = writeDefaults(file, {
      harnesses: {
        antigravity: { model: 'gemini-4-neon', effort: 'high' },
        codex: { model: 'deepseek-v4.1-flash', effort: 'HIGH' },
        unknown: { model: 'x', effort: 'high' },
      },
      extra: true,
    })
    assert.deepEqual(written, {
      version: 2,
      harnesses: {
        antigravity: { model: 'gemini-4-neon', effort: 'high', ...defaultSubagents },
        codex: { model: 'deepseek-v4.1-flash', effort: 'high', ...defaultSubagents },
      },
    })
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), written)
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['defaults.json'])
    const store = new DefaultsStore(file)
    assert.deepEqual(store.read(), written)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('normalizeSavedDefaults drops malformed entries', () => {
  assert.deepEqual(normalizeSavedDefaults({ harnesses: { antigravity: { model: 'm', effort: 'bad effort' } } }), { version: 2, harnesses: {} })
  assert.deepEqual(normalizeSavedDefaults({ harnesses: { antigravity: { model: 'm', effort: '' } } }), {
    version: 2,
    harnesses: { antigravity: { model: 'm', effort: '', ...defaultSubagents } },
  })
})

test('resolveDefaults prefers probe defaults, then saved defaults with validation fallback', () => {
  const probe = resolveDefaults(liveOptions, { version: 1, harnesses: {} })
  assert.deepEqual(probe.antigravity, { model: 'gemini-4-neon', effort: 'high', source: 'probe', ...defaultSubagents, permission: 'readonly' })
  assert.deepEqual(probe.codex, { model: 'gpt-x', effort: 'high', source: 'probe', ...defaultSubagents, permission: 'readonly' })

  const savedValid = resolveDefaults(liveOptions, {
    harnesses: { antigravity: { model: 'claude-opus-5-5', effort: 'high' }, codex: { model: 'gpt-y', effort: 'medium' } },
  })
  assert.deepEqual(savedValid.antigravity, { model: 'claude-opus-5-5', effort: 'high', source: 'saved', ...defaultSubagents, permission: 'readonly' })
  assert.deepEqual(savedValid.codex, { model: 'gpt-y', effort: 'medium', source: 'saved', ...defaultSubagents, permission: 'readonly' })

  const savedWrongEffort = resolveDefaults(liveOptions, {
    harnesses: { antigravity: { model: 'claude-opus-5-5', effort: 'xhigh' } },
  })
  assert.deepEqual(savedWrongEffort.antigravity, { model: 'claude-opus-5-5', effort: 'low', source: 'saved', ...defaultSubagents, permission: 'readonly' })

  const savedRemovedModel = resolveDefaults(liveOptions, {
    harnesses: { antigravity: { model: 'removed-model', effort: 'high' } },
  })
  assert.deepEqual(savedRemovedModel.antigravity, { model: 'gemini-4-neon', effort: 'high', source: 'probe', ...defaultSubagents, permission: 'readonly' })
})

test('resolveDefaults trusts format-valid saved values when probing failed', () => {
  const fallbackOptions = {
    harnesses: {
      antigravity: { source: 'fallback', defaultModel: 'gemini-4-neon', defaultEffort: 'high', models: [{ id: 'gemini-4-neon', efforts: [{ id: 'high' }], defaultEffort: 'high' }] },
      codex: { source: 'fallback', defaultModel: 'deepseek-v4.1-flash', defaultEffort: 'high', models: [{ id: 'deepseek-v4.1-flash', efforts: [{ id: 'high' }], defaultEffort: 'high' }] },
    },
  }
  const resolved = resolveDefaults(fallbackOptions, {
    harnesses: { antigravity: { model: 'saved-model', effort: 'low' }, codex: { model: 'saved-codex', effort: 'max' } },
  })
  assert.deepEqual(resolved.antigravity, { model: 'saved-model', effort: 'low', source: 'saved', ...defaultSubagents, permission: 'readonly' })
  assert.deepEqual(resolved.codex, { model: 'saved-codex', effort: 'max', source: 'saved', ...defaultSubagents, permission: 'readonly' })
})

test('validateDefaultsInput rejects malformed save bodies', () => {
  assert.equal(validateDefaultsInput(null).error, 'invalidBody')
  assert.equal(validateDefaultsInput({}).error, 'invalidDefaults')
  assert.equal(validateDefaultsInput({ harnesses: {} }).error, 'invalidDefaults')
  assert.equal(validateDefaultsInput({ harnesses: { other: { model: 'm', effort: 'high' } } }).error, 'invalidHarness')
  assert.equal(validateDefaultsInput({ harnesses: { antigravity: { model: '', effort: 'high' } } }).error, 'invalidModel')
  assert.equal(validateDefaultsInput({ harnesses: { antigravity: { model: 'm', effort: 'bad effort' } } }).error, 'invalidEffort')
  const valid = validateDefaultsInput({ harnesses: { antigravity: { model: 'gemini-4-neon', effort: 'HIGH' } } })
  assert.equal(valid.error, undefined)
  assert.deepEqual(valid.value.harnesses.antigravity, { model: 'gemini-4-neon', effort: 'high' })
})

test('validateSelections enforces live lists but allows saves after probe failure', () => {
  assert.equal(validateSelections({ antigravity: { model: 'gemini-4-neon', effort: 'high' } }, liveOptions), null)
  const invalidModel = validateSelections({ antigravity: { model: 'missing', effort: 'high' } }, liveOptions)
  assert.equal(invalidModel.error, 'invalidModel')
  assert.match(invalidModel.message, /Available models: gemini-4-neon, claude-opus-5-5/)
  const invalidEffort = validateSelections({ antigravity: { model: 'claude-opus-5-5', effort: 'xhigh' } }, liveOptions)
  assert.equal(invalidEffort.error, 'invalidEffort')
  assert.match(invalidEffort.message, /Available efforts: low, high/)
  const fallbackOptions = {
    harnesses: {
      antigravity: { source: 'fallback', models: [{ id: 'gemini-4-neon', efforts: [{ id: 'high' }], defaultEffort: 'high' }] },
      codex: { source: 'fallback', models: [{ id: 'deepseek-v4.1-flash', efforts: [{ id: 'high' }], defaultEffort: 'high' }] },
    },
  }
  assert.equal(validateSelections({ antigravity: { model: 'not-in-fallback', effort: 'low' } }, fallbackOptions), null)
})

test('mergeDefaults preserves other harness entries', () => {
  const saved = { version: 1, harnesses: { codex: { model: 'gpt-x', effort: 'high' } } }
  const merged = mergeDefaults(saved, { antigravity: { model: 'gemini-4-neon', effort: 'high' } })
  assert.deepEqual(merged.harnesses, {
    codex: { model: 'gpt-x', effort: 'high', ...defaultSubagents },
    antigravity: { model: 'gemini-4-neon', effort: 'high', ...defaultSubagents },
  })
})

test('subagent settings fill defaults for old files and round-trip new values', () => {
  const temp = tempDir()
  try {
    const file = path.join(temp, 'defaults.json')
    fs.writeFileSync(file, JSON.stringify({ version: 1, harnesses: {
      antigravity: { model: 'gemini-4-neon', effort: 'high' },
      codex: { model: 'deepseek-v4.1-flash', effort: 'low' },
    } }))
    const old = readDefaults(file)
    assert.deepEqual(old.harnesses.antigravity, { model: 'gemini-4-neon', effort: 'high', ...defaultSubagents })
    assert.deepEqual(old.harnesses.codex, { model: 'deepseek-v4.1-flash', effort: 'low', ...defaultSubagents })

    const written = writeDefaults(file, { harnesses: {
      antigravity: { model: 'gemini-4-neon', effort: 'high', allowSubagents: false, maxDepth: 0, maxConcurrent: 1 },
      codex: { model: 'deepseek-v4.1-flash', effort: 'low', allowSubagents: true, maxDepth: 5, maxConcurrent: 16 },
    } })
    assert.deepEqual(written.harnesses.antigravity, {
      model: 'gemini-4-neon', effort: 'high', allowSubagents: false, maxDepth: 0, maxConcurrent: 1,
    })
    assert.deepEqual(readDefaults(file).harnesses.codex, {
      model: 'deepseek-v4.1-flash', effort: 'low', allowSubagents: true, maxDepth: 5, maxConcurrent: 16,
    })
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('normalizeSubagentSettings keeps valid values and replaces malformed ones with defaults', () => {
  assert.deepEqual(normalizeSubagentSettings(null), defaultSubagents)
  assert.deepEqual(normalizeSubagentSettings({ allowSubagents: 'yes', maxDepth: -1, maxConcurrent: 99 }), defaultSubagents)
  assert.deepEqual(normalizeSubagentSettings({ allowSubagents: false, maxDepth: 8, maxConcurrent: 16 }), {
    allowSubagents: false, maxDepth: 8, maxConcurrent: 16,
  })
})

test('validateDefaultsInput accepts and range-checks subagent fields', () => {
  const valid = validateDefaultsInput({ harnesses: { antigravity: {
    model: 'gemini-4-neon', effort: 'high', allowSubagents: false, maxDepth: 0, maxConcurrent: 1,
  } } })
  assert.equal(valid.error, undefined)
  assert.deepEqual(valid.value.harnesses.antigravity, {
    model: 'gemini-4-neon', effort: 'high', allowSubagents: false, maxDepth: 0, maxConcurrent: 1,
  })
  const validCodex = validateDefaultsInput({ harnesses: { codex: {
    model: 'gpt-x', effort: 'high', allowSubagents: true, maxDepth: 8, maxConcurrent: 16,
  } } })
  assert.equal(validCodex.error, undefined)
  for (const [field, value] of [
    ['allowSubagents', 'true'], ['allowSubagents', 1],
    ['maxDepth', -1], ['maxDepth', 9], ['maxDepth', 1.5], ['maxDepth', '2'],
    ['maxConcurrent', 0], ['maxConcurrent', 17], ['maxConcurrent', 2.5], ['maxConcurrent', '2'],
  ]) {
    const result = validateDefaultsInput({ harnesses: { antigravity: {
      model: 'gemini-4-neon', effort: 'high', [field]: value,
    } } })
    const expected = field === 'allowSubagents' ? 'invalidAllowSubagents' : field === 'maxDepth' ? 'invalidMaxDepth' : 'invalidMaxConcurrent'
    assert.equal(result.error, expected, field + '=' + JSON.stringify(value))
    assert.equal(result.harness, 'antigravity')
    assert.match(result.message, /antigravity/)
  }
})

test('mergeDefaults preserves saved subagent settings when a payload omits them and applies new ones', () => {
  const saved = { version: 1, harnesses: { codex: {
    model: 'gpt-x', effort: 'high', allowSubagents: false, maxDepth: 3, maxConcurrent: 5,
  } } }
  const kept = mergeDefaults(saved, { codex: { model: 'gpt-y', effort: 'low' } })
  assert.deepEqual(kept.harnesses.codex, {
    model: 'gpt-y', effort: 'low', allowSubagents: false, maxDepth: 3, maxConcurrent: 5,
  })
  const changed = mergeDefaults(saved, { codex: {
    model: 'gpt-y', effort: 'low', allowSubagents: true, maxDepth: 2, maxConcurrent: 6,
  } })
  assert.deepEqual(changed.harnesses.codex, {
    model: 'gpt-y', effort: 'low', allowSubagents: true, maxDepth: 2, maxConcurrent: 6,
  })
})

test('resolveDefaults keeps saved subagent settings even when the saved model falls back to the probe default', () => {
  const result = resolveDefaults(liveOptions, { harnesses: { antigravity: {
    model: 'removed-model', effort: 'high', allowSubagents: false, maxDepth: 4, maxConcurrent: 2,
  } } })
  assert.equal(result.antigravity.model, 'gemini-4-neon')
  assert.equal(result.antigravity.source, 'probe')
  assert.equal(result.antigravity.allowSubagents, false)
  assert.equal(result.antigravity.maxDepth, 4)
  assert.equal(result.antigravity.maxConcurrent, 2)
})

test('normalizeSavedDefaults keeps valid v2 permission, migrates legacy allow to auto, and drops missing or invalid ones', () => {
  const normalized = normalizeSavedDefaults({ version: 2, harnesses: {
    antigravity: { model: 'gemini-4-neon', effort: 'high', permission: 'allow' },
    codex: { model: 'gpt-x', effort: 'low', permission: 'admin' },
  } })
  assert.equal(normalized.version, 2)
  assert.deepEqual(normalized.harnesses.antigravity, {
    model: 'gemini-4-neon', effort: 'high', ...defaultSubagents, permission: 'allow',
  })
  assert.deepEqual(normalized.harnesses.codex, { model: 'gpt-x', effort: 'low', ...defaultSubagents })
  assert.equal('permission' in normalized.harnesses.codex, false)

  const legacyUnversioned = normalizeSavedDefaults({ harnesses: {
    antigravity: { model: 'gemini-4-neon', effort: 'high', permission: 'allow' },
    codex: { model: 'gpt-x', effort: 'low', permission: 'auto' },
  } })
  assert.equal(legacyUnversioned.version, 2)
  assert.equal(legacyUnversioned.harnesses.antigravity.permission, 'auto')
  assert.equal(legacyUnversioned.harnesses.codex.permission, 'auto')

  const missing = normalizeSavedDefaults({ version: 2, harnesses: { antigravity: { model: 'gemini-4-neon', effort: 'high' } } })
  assert.equal('permission' in missing.harnesses.antigravity, false)
})

test('defaults file round-trips v2 permission, migrates v1 allow to auto, and ignores invalid stored values', () => {
  const temp = tempDir()
  try {
    const file = path.join(temp, 'defaults.json')
    writeDefaults(file, { version: 2, harnesses: {
      antigravity: { model: 'gemini-4-neon', effort: 'high', permission: 'allow' },
      codex: { model: 'gpt-x', effort: 'high' },
    } })
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.equal(stored.version, 2)
    assert.equal(stored.harnesses.antigravity.permission, 'allow')
    assert.equal('permission' in stored.harnesses.codex, false)
    assert.equal(new DefaultsStore(file).read().harnesses.antigravity.permission, 'allow')

    fs.writeFileSync(file, JSON.stringify({ version: 1, harnesses: {
      antigravity: { model: 'gemini-4-neon', effort: 'high', permission: 'admin' },
      codex: { model: 'gpt-x', effort: 'high', permission: 'allow' },
    } }))
    const diagnostics = []
    const read = readDefaults(file, { diag: message => diagnostics.push(message) })
    assert.equal(diagnostics.length, 0)
    assert.equal(read.version, 2)
    assert.equal('permission' in read.harnesses.antigravity, false)
    assert.equal(read.harnesses.codex.permission, 'auto')
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('resolveDefaults resolves permission per harness: saved valid wins, else options default, else readonly', () => {
  const allowOptions = { ...liveOptions, defaultPermission: 'allow' }
  const fromConfig = resolveDefaults(allowOptions, { version: 1, harnesses: {} })
  assert.equal(fromConfig.antigravity.permission, 'allow')
  assert.equal(fromConfig.codex.permission, 'allow')

  const savedWins = resolveDefaults(allowOptions, { harnesses: {
    antigravity: { model: 'gemini-4-neon', effort: 'high', permission: 'readonly' },
    codex: { model: 'gpt-x', effort: 'high', permission: 'allow' },
  } })
  assert.equal(savedWins.antigravity.permission, 'readonly')
  assert.equal(savedWins.codex.permission, 'allow')

  const savedMissingOrInvalid = resolveDefaults(allowOptions, { harnesses: {
    antigravity: { model: 'gemini-4-neon', effort: 'high' },
    codex: { model: 'gpt-x', effort: 'high', permission: 'admin' },
  } })
  assert.equal(savedMissingOrInvalid.antigravity.permission, 'allow')
  assert.equal(savedMissingOrInvalid.codex.permission, 'allow')

  const removedModel = resolveDefaults(liveOptions, { harnesses: {
    antigravity: { model: 'removed-model', effort: 'high', permission: 'allow' },
  } })
  assert.equal(removedModel.antigravity.source, 'probe')
  assert.equal(removedModel.antigravity.permission, 'allow')

  const readonlyFallback = resolveDefaults(liveOptions, { harnesses: {
    antigravity: { model: 'gemini-4-neon', effort: 'high', permission: 'bad' },
  } })
  assert.equal(readonlyFallback.antigravity.permission, 'readonly')
  const noOptionPermission = resolveDefaults({ harnesses: liveOptions.harnesses }, { harnesses: {} })
  assert.equal(noOptionPermission.codex.permission, 'readonly')
})

test('validateDefaultsInput accepts valid permission and rejects invalid values with invalidPermission', () => {
  for (const permission of ['readonly', 'auto', 'allow']) {
    const valid = validateDefaultsInput({ harnesses: { codex: { model: 'gpt-x', effort: 'high', permission } } })
    assert.equal(valid.error, undefined)
    assert.equal(valid.value.harnesses.codex.permission, permission)
  }
  for (const permission of ['admin', 'ALLOW', 'readonly ', '', null, 0, true]) {
    const result = validateDefaultsInput({ harnesses: { antigravity: {
      model: 'gemini-4-neon', effort: 'high', permission,
    } } })
    assert.equal(result.error, 'invalidPermission', 'permission=' + JSON.stringify(permission))
    assert.equal(result.harness, 'antigravity')
    assert.match(result.message, /antigravity/)
  }
})

test('defaults round-trip the optional top-level autoCompactThresholdTokens field', () => {
  const temp = tempDir()
  try {
    const file = path.join(temp, 'defaults.json')
    assert.equal('autoCompactThresholdTokens' in normalizeSavedDefaults({ harnesses: {} }), false)
    assert.equal('autoCompactThresholdTokens' in normalizeSavedDefaults({ autoCompactThresholdTokens: 'bad', harnesses: {} }), false)
    assert.equal(normalizeSavedDefaults({ autoCompactThresholdTokens: 0 }).autoCompactThresholdTokens, 0)
    assert.equal(normalizeSavedDefaults({ autoCompactThresholdTokens: 250000 }).autoCompactThresholdTokens, 250000)
    assert.equal(normalizeSavedDefaults({ autoCompactThresholdTokens: '320000' }).autoCompactThresholdTokens, 320000)
    assert.equal(normalizeSavedDefaults({ autoCompactThresholdTokens: -1 }).autoCompactThresholdTokens, undefined)

    writeDefaults(file, { autoCompactThresholdTokens: 0, harnesses: {
      codex: { model: 'gpt-x', effort: 'high' },
    } })
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).autoCompactThresholdTokens, 0)
    assert.equal(new DefaultsStore(file).read().autoCompactThresholdTokens, 0)
    writeDefaults(file, { harnesses: { codex: { model: 'gpt-x', effort: 'high' } } })
    assert.equal('autoCompactThresholdTokens' in JSON.parse(fs.readFileSync(file, 'utf8')), false)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('validateDefaultsInput validates optional autoCompactThresholdTokens without rejecting harness-only bodies', () => {
  const harness = { harnesses: { codex: { model: 'gpt-x', effort: 'high' } } }
  const omitted = validateDefaultsInput(harness)
  assert.equal(omitted.error, undefined)
  assert.equal('autoCompactThresholdTokens' in omitted.value, false)
  for (const [input, expected] of [[0, 0], ['0', 0], [250000, 250000], [1, 10000], [99999999, 10000000], [123456.6, 123457]]) {
    const result = validateDefaultsInput({ ...harness, autoCompactThresholdTokens: input })
    assert.equal(result.error, undefined, JSON.stringify(input))
    assert.equal(result.value.autoCompactThresholdTokens, expected, JSON.stringify(input))
  }
  for (const bad of [-1, '-5', '', '  ', 'abc', null, true, Number.NaN, Infinity, {}, []]) {
    const result = validateDefaultsInput({ ...harness, autoCompactThresholdTokens: bad })
    assert.equal(result.error, 'invalidAutoCompactThreshold', JSON.stringify(bad))
    assert.match(result.message, /autoCompactThresholdTokens/)
  }
  const thresholdOnly = validateDefaultsInput({ autoCompactThresholdTokens: 0 })
  assert.equal(thresholdOnly.error, undefined)
  assert.deepEqual(thresholdOnly.value, { autoCompactThresholdTokens: 0, harnesses: {} })
  assert.equal(validateDefaultsInput({ autoCompactThresholdTokens: 'bad' }).error, 'invalidAutoCompactThreshold')
})

test('mergeDefaults preserves a saved threshold when omitted and applies zero or a new value', () => {
  const saved = { version: 1, autoCompactThresholdTokens: 250000, harnesses: {
    codex: { model: 'gpt-x', effort: 'high' },
  } }
  const kept = mergeDefaults(saved, { codex: { model: 'gpt-y', effort: 'low' } })
  assert.equal(kept.autoCompactThresholdTokens, 250000)
  assert.equal(kept.harnesses.codex.model, 'gpt-y')
  const changed = mergeDefaults(saved, { codex: { model: 'gpt-y', effort: 'low' } }, 180000)
  assert.equal(changed.autoCompactThresholdTokens, 180000)
  const disabled = mergeDefaults(saved, { codex: { model: 'gpt-y', effort: 'low' } }, 0)
  assert.equal(disabled.autoCompactThresholdTokens, 0)
  const fresh = mergeDefaults({ version: 1, harnesses: {} }, {}, 0)
  assert.equal(fresh.autoCompactThresholdTokens, 0)
  assert.deepEqual(fresh.harnesses, {})
  const absent = mergeDefaults({ version: 1, harnesses: {} }, { codex: { model: 'gpt-x', effort: 'high' } })
  assert.equal('autoCompactThresholdTokens' in absent, false)
})

test('mergeDefaults preserves a saved v2 permission when omitted, migrates legacy allow, and applies a submitted one', () => {
  const savedV2 = { version: 2, harnesses: { codex: {
    model: 'gpt-x', effort: 'high', permission: 'allow',
  } } }
  const kept = mergeDefaults(savedV2, { codex: { model: 'gpt-y', effort: 'low' } })
  assert.equal(kept.version, 2)
  assert.equal(kept.harnesses.codex.permission, 'allow')

  const savedV1 = { version: 1, harnesses: { codex: {
    model: 'gpt-x', effort: 'high', permission: 'allow',
  } } }
  const migrated = mergeDefaults(savedV1, { codex: { model: 'gpt-y', effort: 'low' } })
  assert.equal(migrated.version, 2)
  assert.equal(migrated.harnesses.codex.permission, 'auto')

  const escalatedExplicitly = mergeDefaults(savedV1, { codex: { model: 'gpt-y', effort: 'low', permission: 'allow' } })
  assert.equal(escalatedExplicitly.version, 2)
  assert.equal(escalatedExplicitly.harnesses.codex.permission, 'allow')

  const changed = mergeDefaults(savedV2, { codex: { model: 'gpt-y', effort: 'low', permission: 'readonly' } })
  assert.equal(changed.harnesses.codex.permission, 'readonly')
  const fresh = mergeDefaults({ version: 2, harnesses: {} }, { codex: { model: 'gpt-x', effort: 'high' } })
  assert.equal('permission' in fresh.harnesses.codex, false)
  const invalidSaved = mergeDefaults(
    { version: 2, harnesses: { codex: { model: 'gpt-x', effort: 'high', permission: 'bad' } } },
    { codex: { model: 'gpt-y', effort: 'low' } },
  )
  assert.equal('permission' in invalidSaved.harnesses.codex, false)
})
