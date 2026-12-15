import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {
  defaultsFilePath, normalizeSavedDefaults, readDefaults, writeDefaults, DefaultsStore,
  resolveDefaults, validateDefaultsInput, validateSelections, mergeDefaults,
} from '../lib/defaults.js'

const tempDir = () => fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-defaults-'))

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
    assert.deepEqual(readDefaults(file), { version: 1, harnesses: {} })
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '{not json')
    const diagnostics = []
    assert.deepEqual(readDefaults(file, { diag: message => diagnostics.push(message) }), { version: 1, harnesses: {} })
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
      version: 1,
      harnesses: {
        antigravity: { model: 'gemini-4-neon', effort: 'high' },
        codex: { model: 'deepseek-v4.1-flash', effort: 'high' },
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
  assert.deepEqual(normalizeSavedDefaults({ harnesses: { antigravity: { model: 'm', effort: 'bad effort' } } }), { version: 1, harnesses: {} })
  assert.deepEqual(normalizeSavedDefaults({ harnesses: { antigravity: { model: 'm', effort: '' } } }), {
    version: 1,
    harnesses: { antigravity: { model: 'm', effort: '' } },
  })
})

test('resolveDefaults prefers probe defaults, then saved defaults with validation fallback', () => {
  const probe = resolveDefaults(liveOptions, { version: 1, harnesses: {} })
  assert.deepEqual(probe.antigravity, { model: 'gemini-4-neon', effort: 'high', source: 'probe' })
  assert.deepEqual(probe.codex, { model: 'gpt-x', effort: 'high', source: 'probe' })

  const savedValid = resolveDefaults(liveOptions, {
    harnesses: { antigravity: { model: 'claude-opus-5-5', effort: 'high' }, codex: { model: 'gpt-y', effort: 'medium' } },
  })
  assert.deepEqual(savedValid.antigravity, { model: 'claude-opus-5-5', effort: 'high', source: 'saved' })
  assert.deepEqual(savedValid.codex, { model: 'gpt-y', effort: 'medium', source: 'saved' })

  const savedWrongEffort = resolveDefaults(liveOptions, {
    harnesses: { antigravity: { model: 'claude-opus-5-5', effort: 'xhigh' } },
  })
  assert.deepEqual(savedWrongEffort.antigravity, { model: 'claude-opus-5-5', effort: 'low', source: 'saved' })

  const savedRemovedModel = resolveDefaults(liveOptions, {
    harnesses: { antigravity: { model: 'removed-model', effort: 'high' } },
  })
  assert.deepEqual(savedRemovedModel.antigravity, { model: 'gemini-4-neon', effort: 'high', source: 'probe' })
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
  assert.deepEqual(resolved.antigravity, { model: 'saved-model', effort: 'low', source: 'saved' })
  assert.deepEqual(resolved.codex, { model: 'saved-codex', effort: 'max', source: 'saved' })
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
    codex: { model: 'gpt-x', effort: 'high' },
    antigravity: { model: 'gemini-4-neon', effort: 'high' },
  })
})
