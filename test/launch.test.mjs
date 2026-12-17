import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import {
  AntigravityParser, CodexParser, parseAntigravityModel,
} from '../lib/parser.js'
import { DEFAULT_CONFIG, Monitor, normalizeConfig, scopeSnapshotToSession } from '../lib/monitor.js'
import { extractAcpOptions } from '../lib/acp.js'
import { extractCodexModels } from '../lib/codex.js'
import {
  Launcher, LaunchError, MAX_PROMPT_CHARS, mergeLauncherRuns, validateCancelInput, validateLaunchInput,
} from '../lib/launcher.js'
import { LaunchFailure } from '../lib/failure.js'

test('normalizeConfig handles autoCompactThresholdTokens with disable and bounds', () => {
  assert.equal(DEFAULT_CONFIG.autoCompactThresholdTokens, 320000)
  assert.equal(normalizeConfig({}).autoCompactThresholdTokens, 320000)
  assert.equal(normalizeConfig({ autoCompactThresholdTokens: 0 }).autoCompactThresholdTokens, 0)
  assert.equal(normalizeConfig({ autoCompactThresholdTokens: '0' }).autoCompactThresholdTokens, 0)
  assert.equal(normalizeConfig({ autoCompactThresholdTokens: 1 }).autoCompactThresholdTokens, 10000)
  assert.equal(normalizeConfig({ autoCompactThresholdTokens: 99999999 }).autoCompactThresholdTokens, 10000000)
  assert.equal(normalizeConfig({ autoCompactThresholdTokens: 123456.6 }).autoCompactThresholdTokens, 123457)
  assert.equal(normalizeConfig({ autoCompactThresholdTokens: 320000 }).autoCompactThresholdTokens, 320000)
  for (const bad of [-5, 'nope', Number.NaN, Infinity, null, undefined, {}]) {
    assert.equal(normalizeConfig({ autoCompactThresholdTokens: bad }).autoCompactThresholdTokens, 320000, String(bad))
  }
})

test('mergeLauncherRuns propagates and merges context without losing ACP windows to log fallbacks', () => {
  const context = (used, window) => ({ used, window, percent: window > 0 ? Math.round((used / window) * 100) : null })
  const logRun = (key, externalId, extra = {}) => ({
    key, harness: externalId.startsWith('conv-') ? 'antigravity' : 'codex', externalId, status: 'running',
    title: 'task ' + externalId, startedAt: 900, updatedAt: 1000, matched: false, matchedTool: null, steps: [],
    tokens: { input: 0, cacheRead: 0, output: 0, total: 0 }, ...extra,
  })
  const snapshot = {
    runs: [
      logRun('codex:log-1', 'ext-1', { context: context(1000, 380000) }),
      logRun('antigravity:conv-1', 'conv-1', { context: context(20000, null) }),
      logRun('antigravity:conv-2', 'conv-2', { context: null }),
      logRun('antigravity:conv-3', 'conv-3', { context: context(21000, null) }),
      logRun('antigravity:conv-4', 'conv-4', { context: context(22000, null) }),
    ],
    session: { id: 'sess', matchedCount: 0 },
    limits: { lookbackHours: 24, maxRuns: 30 },
    totalRecent: 5,
    generatedAt: 1000,
  }
  const launch = (id, harness, externalId, prompt, extra = {}) => ({
    id, key: 'launch:' + id, sessionId: 'sess', harness, model: 'm', modelFamily: 'm', effort: 'high',
    prompt, status: 'running', externalId, startedAt: 1000, updatedAt: 1000, errorCode: '', error: '', ...extra,
  })
  const launches = [
    launch('codex', 'codex', 'ext-1', 'task ext-1'),
    launch('agy-live', 'antigravity', 'conv-1', 'task conv-1', { context: context(35483, 1048576) }),
    launch('agy-live-null-log', 'antigravity', 'conv-2', 'task conv-2', { context: context(500, 1000) }),
    launch('agy-fallback', 'antigravity', 'conv-3', 'task conv-3'),
    launch('agy-synth', 'antigravity', '', 'synthesized', { context: context(777, null) }),
  ]
  const merged = mergeLauncherRuns(snapshot, launches, 'sess', 2000)
  const byKey = key => merged.runs.find(run => run.key === key)
  assert.deepEqual(byKey('launch:codex').context, context(1000, 380000), 'Codex launch keeps log context')
  assert.deepEqual(byKey('launch:agy-live').context, context(35483, 1048576), 'ACP context wins over log fallback')
  assert.deepEqual(byKey('launch:agy-live-null-log').context, context(500, 1000), 'log null context does not clear ACP context')
  assert.deepEqual(byKey('launch:agy-fallback').context, context(21000, null), 'log fallback used while ACP has no data')
  assert.deepEqual(byKey('launch:agy-synth').context, context(777, null), 'synthesized launch keeps its own context')
  assert.deepEqual(byKey('antigravity:conv-4').context, context(22000, null), 'log-only run context passes through')
  assert.deepEqual(snapshot.runs[1].context, context(20000, null), 'the source snapshot is not mutated')
})

test('Launcher passes autoCompactThresholdTokens and keeps ACP context on merged snapshots', async () => {
  const seen = []
  const launcher = new Launcher({
    monitor: { sessionCwd: () => 'C:\\work' },
    config: { autoCompactThresholdTokens: 250000 },
    now: () => 1000,
    runners: {
      antigravity: async (options) => {
        seen.push(options)
        options.onStart('conv-live')
        options.onContext({ used: 35483, window: 1048576, percent: 3 })
        return { stopReason: 'end_turn', finalText: 'ok' }
      },
      codex: async (options) => { seen.push(options); return { status: 'completed', finalText: 'ok' } },
    },
  })
  try {
    await launcher.runAndWait({
      sessionId: 's1', harness: 'antigravity', model: 'gemini-4-hydrogen', effort: 'low', permission: 'readonly', prompt: 'task one',
    }, { cwd: 'C:\\work' })
    await launcher.runAndWait({
      sessionId: 's1', harness: 'codex', model: 'm', effort: 'low', permission: 'readonly', prompt: 'task two',
    }, { cwd: 'C:\\work' })
    assert.equal(seen[0].autoCompactThresholdTokens, 250000)
    assert.equal(typeof seen[0].onContext, 'function')
    assert.equal(seen[1].autoCompactThresholdTokens, 250000)
    assert.equal('onContext' in seen[1], false, 'codex runner receives no ACP context callback')
    const antigravityRun = [...launcher.runs.values()].find(run => run.harness === 'antigravity')
    assert.deepEqual(antigravityRun.context, { used: 35483, window: 1048576, percent: 3 })

    const snapshot = {
      runs: [{
        key: 'antigravity:conv-live', harness: 'antigravity', externalId: 'conv-live', status: 'running',
        title: 'task one', startedAt: 900, updatedAt: 900, matched: false, matchedTool: null, steps: [],
        tokens: { input: 0, cacheRead: 0, output: 0, total: 0 },
        context: { used: 123, window: null, percent: null },
      }],
      session: { id: 's1', matchedCount: 0 },
      limits: { lookbackHours: 24, maxRuns: 30 },
      totalRecent: 1,
      generatedAt: 1000,
    }
    const merged = launcher.merge(snapshot, 's1')
    const mergedRun = merged.runs.find(run => run.harness === 'antigravity')
    assert.ok(mergedRun)
    assert.equal(mergedRun.key, 'launch:' + antigravityRun.id)
    assert.deepEqual(mergedRun.context, { used: 35483, window: 1048576, percent: 3 })
    assert.equal(merged.runs.find(run => run.harness === 'codex').context, null)
    assert.deepEqual(snapshot.runs[0].context, { used: 123, window: null, percent: null })
  } finally {
    launcher.stop()
  }
})

test('Launcher prefers the saved panel auto-compaction threshold and falls back to config', async () => {
  const seen = []
  let stored = { version: 1, harnesses: {} }
  const launcher = new Launcher({
    monitor: { sessionCwd: () => 'C:\\work' },
    config: { autoCompactThresholdTokens: 250000 },
    defaultsStore: { read: () => stored },
    now: () => 1000,
    runners: {
      antigravity: async (options) => { seen.push(options.autoCompactThresholdTokens); return { stopReason: 'end_turn', finalText: 'ok' } },
      codex: async (options) => { seen.push(options.autoCompactThresholdTokens); return { status: 'completed', finalText: 'ok' } },
    },
  })
  try {
    const launch = (harness, prompt) => launcher.runAndWait({
      sessionId: 's1', harness, model: 'm', effort: 'low', permission: 'readonly', prompt,
    }, { cwd: 'C:\\work' })
    await launch('antigravity', 'task missing threshold')
    assert.equal(seen[0], 250000)

    stored = { version: 1, harnesses: {}, autoCompactThresholdTokens: 180000 }
    await launch('codex', 'task saved threshold')
    assert.equal(seen[1], 180000)
    await launch('antigravity', 'task saved threshold again')
    assert.equal(seen[2], 180000)

    stored = { version: 1, harnesses: {}, autoCompactThresholdTokens: 0 }
    await launch('antigravity', 'task disabled threshold')
    assert.equal(seen[3], 0)
    await launch('codex', 'task disabled threshold again')
    assert.equal(seen[4], 0)
  } finally {
    launcher.stop()
  }
})

test('parseAntigravityModel splits family and effort suffix', () => {
  assert.deepEqual(parseAntigravityModel('gemini-4-neon-high'), {
    modelId: 'gemini-4-neon-high', modelFamily: 'gemini-4-neon', effort: 'high',
  })
  assert.deepEqual(parseAntigravityModel('gemini-4-neon'), {
    modelId: 'gemini-4-neon', modelFamily: 'gemini-4-neon', effort: '',
  })
  assert.equal(parseAntigravityModel('claude-opus-5-5-xhigh').effort, 'xhigh')
  assert.equal(parseAntigravityModel('gemini-pro-orchestrator-neon').modelFamily, 'gemini-pro-orchestrator-neon')
})

test('Antigravity parser exposes model family and effort while keeping the full id', () => {
  const parser = new AntigravityParser()
  const lines = fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'antigravity-ok.jsonl'), 'utf8')
    .split('\n').filter(Boolean)
  for (const line of lines) parser.ingest(JSON.parse(line))
  const view = parser.view({ now: Date.parse('2026-12-15T03:00:00Z') })
  assert.equal(view.model, 'gemini-4-neon-high')
  assert.equal(view.modelFamily, 'gemini-4-neon')
  assert.equal(view.effort, 'high')
})

test('Codex parser reads effort from turn_context and thread settings', () => {
  const parser = new CodexParser()
  parser.ingest({ timestamp: '2026-12-15T02:50:00.000Z', type: 'turn_context', payload: { model: 'gpt-x', reasoning_effort: 'high' } })
  assert.equal(parser.view().model, 'gpt-x')
  assert.equal(parser.view().effort, 'high')
  parser.ingest({ timestamp: '2026-12-15T02:51:00.000Z', type: 'turn_context', payload: { model: 'gpt-y', effort: 'max' } })
  assert.equal(parser.view().model, 'gpt-y')
  assert.equal(parser.view().effort, 'max')
  parser.ingest({
    timestamp: '2026-12-15T02:52:00.000Z', type: 'event_msg',
    payload: { type: 'thread_settings_applied', thread_settings: { model: 'gpt-z', reasoning_effort: 'low' } },
  })
  assert.equal(parser.view().model, 'gpt-z')
  assert.equal(parser.view().effort, 'low')
})

test('extractAcpOptions maps ACP config options to models and efforts', () => {
  const options = extractAcpOptions({
    sessionId: 's',
    models: { currentModelId: 'gemini-4-neon-high', availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }] },
    configOptions: [
      { id: 'model', category: 'model', currentValue: 'gemini-4-neon', options: [
        { value: 'gemini-4-neon', name: 'Gemini 4 Neon' }, { value: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
      ] },
      { id: 'thought_level', category: 'thought_level', currentValue: 'high', options: [
        { value: 'low', name: 'Low' }, { value: 'high', name: 'High' }, { value: 'xhigh', name: 'Extra' },
      ] },
    ],
  })
  assert.equal(options.defaultModel, 'gemini-4-neon')
  assert.equal(options.defaultEffort, 'high')
  assert.equal(options.models.length, 2)
  assert.deepEqual(options.models[0].efforts.map(item => item.id), ['low', 'high', 'xhigh'])
  assert.equal(options.models[1].defaultEffort, 'high')
})

test('extractCodexModels preserves per-model efforts and skips hidden rows', () => {
  const models = extractCodexModels([
    { id: 'a', displayName: 'Model A', hidden: false, isDefault: true, defaultReasoningEffort: 'high',
      supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }, { reasoningEffort: 'max' }] },
    { id: 'hidden', hidden: true, supportedReasoningEfforts: [{ reasoningEffort: 'high' }] },
    { id: 'b', supportedReasoningEfforts: [{ reasoningEffort: 'medium' }] },
  ])
  assert.equal(models.length, 2)
  assert.equal(models[0].name, 'Model A')
  assert.equal(models[0].defaultEffort, 'high')
  assert.deepEqual(models[0].efforts.map(item => item.id), ['low', 'high', 'max'])
  assert.deepEqual(models[1].efforts.map(item => item.id), ['medium'])
})

test('validateLaunchInput rejects malformed input and applies the default permission', () => {
  const valid = validateLaunchInput({
    sessionId: 'session-1', harness: 'codex', model: 'deepseek-v4.1-flash', effort: 'high', prompt: 'Reply OK',
  })
  assert.equal(valid.error, undefined)
  assert.equal(valid.value.permission, 'readonly')
  assert.equal(validateLaunchInput({ sessionId: 's', harness: 'codex', model: 'm', effort: 'high', permission: 'allow', prompt: 'x' }).value.permission, 'allow')
  assert.equal(validateLaunchInput(null).error, 'invalidBody')
  assert.equal(validateLaunchInput({ sessionId: 'bad id', harness: 'codex', model: 'm', effort: 'high', prompt: 'x' }).error, 'invalidSession')
  assert.equal(validateLaunchInput({ sessionId: 's', harness: 'other', model: 'm', effort: 'high', prompt: 'x' }).error, 'invalidHarness')
  assert.equal(validateLaunchInput({ sessionId: 's', harness: 'codex', model: 'bad model', effort: 'high', prompt: 'x' }).error, 'invalidModel')
  assert.equal(validateLaunchInput({ sessionId: 's', harness: 'codex', model: 'm', effort: 'HIGH!', prompt: 'x' }).error, 'invalidEffort')
  assert.equal(validateLaunchInput({ sessionId: 's', harness: 'codex', model: 'm', effort: 'high', permission: 'admin', prompt: 'x' }).error, 'invalidPermission')
  assert.equal(validateLaunchInput({ sessionId: 's', harness: 'codex', model: 'm', effort: 'high', prompt: '   ' }).error, 'emptyPrompt')
  assert.equal(validateLaunchInput({ sessionId: 's', harness: 'codex', model: 'm', effort: 'high', prompt: 'x'.repeat(MAX_PROMPT_CHARS + 1) }).error, 'promptTooLong')
  assert.equal(validateLaunchInput({ sessionId: 's', harness: 'codex', model: 'm', effort: 'high', prompt: 'x'.repeat(MAX_PROMPT_CHARS) }).error, undefined)
})

test('mergeLauncherRuns dedupes by external id and synthesizes missing log runs', () => {
  const now = 5000
  const snapshot = {
    runs: [{
      key: 'codex:roll-1', harness: 'codex', externalId: 'thread-1', status: 'running', model: '', modelFamily: '',
      effort: '', title: 'Reply OK', startedAt: 1000, updatedAt: 1000, matched: false, matchedTool: null, steps: [],
    }],
    session: { id: 'sess', matchedCount: 0 },
    limits: { lookbackHours: 24, maxRuns: 30 },
    totalRecent: 1,
  }
  const launches = [
    {
      id: 'l1', key: 'launch:l1', sessionId: 'sess', harness: 'codex', model: 'deepseek-v4.1-flash',
      modelFamily: 'deepseek-v4.1-flash', effort: 'high', prompt: 'Reply OK', status: 'done', externalId: 'thread-1',
      startedAt: 900, updatedAt: 2000, errorCode: '', error: '',
      finalText: 'OK',
    },
    {
      id: 'l2', key: 'launch:l2', sessionId: 'sess', harness: 'antigravity', model: 'gemini-4-neon',
      modelFamily: 'gemini-4-neon', effort: 'high', prompt: 'Only reply OK', status: 'running', externalId: '',
      startedAt: 1500, updatedAt: 1500, errorCode: '', error: '',
    },
    {
      id: 'l3', key: 'launch:l3', sessionId: 'other', harness: 'antigravity', model: 'gemini-4-neon',
      modelFamily: 'gemini-4-neon', effort: 'medium', prompt: 'Other session', status: 'failed', externalId: 'other-1',
      startedAt: 1600, updatedAt: 1700, errorCode: 'timeout', error: 'The run timed out.',
    },
  ]
  const merged = mergeLauncherRuns(snapshot, launches, 'sess', now)
  assert.equal(merged.runs.length, 3)
  const logRun = merged.runs.find(run => run.key === 'launch:l1')
  assert.ok(logRun, 'matched log run keeps the stable launcher key')
  assert.equal(merged.runs.some(run => run.key === 'codex:roll-1'), false)
  assert.equal(logRun.status, 'done')
  assert.equal(logRun.model, 'deepseek-v4.1-flash')
  assert.equal(logRun.effort, 'high')
  assert.equal(logRun.matched, true)
  assert.equal(logRun.launched, true)
  assert.equal(logRun.summary, 'OK')
  const synthesized = merged.runs.find(run => run.key === 'launch:l2')
  assert.equal(synthesized.status, 'running')
  assert.equal(synthesized.matched, true)
  assert.equal(synthesized.modelFamily, 'gemini-4-neon')
  assert.equal(synthesized.shortId, 'l2')
  const other = merged.runs.find(run => run.key === 'launch:l3')
  assert.equal(other.matched, false)
  assert.equal(other.errorCode, 'timeout')
  assert.equal(merged.session.matchedCount, 2)
  assert.equal(merged.totalRecent, 3)
})

test('mergeLauncherRuns falls back to prompt matching when ids are not yet known', () => {
  const snapshot = {
    runs: [{
      key: 'antigravity:conv-1', harness: 'antigravity', externalId: 'conv-1', status: 'running', model: 'gemini-4-neon-high',
      modelFamily: 'gemini-4-neon', effort: 'high', title: 'Only reply OK', startedAt: 1000, updatedAt: 1000,
      matched: false, matchedTool: null, steps: [],
    }],
    session: { id: 'sess', matchedCount: 0 },
    limits: { lookbackHours: 24, maxRuns: 30 },
    totalRecent: 1,
  }
  const launches = [{
    id: 'l1', key: 'launch:l1', sessionId: 'sess', harness: 'antigravity', model: 'gemini-4-neon',
    modelFamily: 'gemini-4-neon', effort: 'high', prompt: 'Only reply OK', status: 'running', externalId: '',
    startedAt: 900, updatedAt: 900, errorCode: '', error: '',
  }]
  const merged = mergeLauncherRuns(snapshot, launches, 'sess', 2000)
  assert.equal(merged.runs.length, 1)
  assert.equal(merged.runs[0].matched, true)
})

test('mergeLauncherRuns keeps normalized prompt caches out of returned runs', () => {
  // Simulate a log view that still carries an old internal normalization cache.
  const logRun = (title) => ({
    key: 'codex:roll-normalized', harness: 'codex', externalId: 'ext-1', status: 'done', model: '', modelFamily: '',
    effort: '', title, startedAt: 1000, updatedAt: 1500, matched: false, matchedTool: null, steps: [],
    _normalizedTitle: 'stale cached title',
  })
  const snapshot = (title) => ({
    runs: [logRun(title)],
    session: { id: 'sess', matchedCount: 0 },
    limits: { lookbackHours: 24, maxRuns: 30 },
    totalRecent: 1,
  })
  const launch = {
    id: 'l1', key: 'launch:l1', sessionId: 'sess', harness: 'codex', model: 'm', modelFamily: 'm', effort: 'high',
    prompt: '  Build   the thing  ', status: 'done', externalId: '', startedAt: 900, updatedAt: 2000,
    errorCode: '', error: '', finalText: 'done',
  }
  const source = snapshot(' Build the   thing ')
  const sourceKeys = Object.keys(source.runs[0])
  const merged = mergeLauncherRuns(source, [launch], 'sess', 5000)
  assert.equal(merged.runs.length, 1)
  assert.equal(merged.runs[0].key, 'launch:l1', 'title matching still binds the launch to the log run')
  assert.equal(merged.runs[0].externalId, 'ext-1', 'matching uses the current title, not an internal cache field')
  assert.equal(merged.runs[0].launched, true)
  for (const key of Object.keys(merged.runs[0])) {
    assert.equal(key.startsWith('_'), false, `merged run leaked internal field ${key}`)
  }
  assert.equal(JSON.stringify(merged).includes('_normalized'), false)
  assert.equal(Object.keys(launch).some(key => key.startsWith('_')), false, 'launch records are not mutated with internal caches')
  assert.deepEqual(Object.keys(source.runs[0]), sourceKeys, 'source snapshot runs are not mutated')
  assert.equal(source.runs[0]._normalizedTitle, 'stale cached title')

  const launcher = new Launcher({ monitor: {}, now: () => 5000 })
  launcher.runs.set(launch.id, launch)
  try {
    const stateLike = launcher.merge(snapshot('Build the thing'), 'sess')
    assert.equal(stateLike.runs.length, 1)
    assert.equal(Object.keys(stateLike.runs[0]).some(key => key.startsWith('_')), false)
    assert.equal(JSON.stringify(stateLike).includes('_normalized'), false)
  } finally {
    launcher.stop()
  }
})

test('Launcher.merge fast path with no tracked launches sanitizes and clones runs like the slow path', () => {
  const logRun = (key, extra = {}) => ({
    key, harness: 'codex', externalId: 'ext-' + key, status: 'done', model: 'm', modelFamily: 'm', effort: 'high',
    title: 'Done task', summary: '', startedAt: 1000, updatedAt: 1500, matched: true, matchedTool: 'codex', steps: [],
    tokens: { input: 0, cacheRead: 0, output: 0, total: 0 }, context: null,
    _normalizedTitle: 'stale', _internal: { secret: true }, ...extra,
  })
  const sourceRuns = [logRun('codex:a'), logRun('codex:b', { title: 'Done task B', warnings: ['existing'] })]
  const snapshot = {
    runs: sourceRuns,
    session: { id: 'sess', logFound: true, promptCount: 1, matchedCount: 2 },
    limits: { maxRuns: 30, lookbackHours: 24 },
    totalRecent: 2,
    generatedAt: 2000,
  }
  const launcher = new Launcher({ monitor: {}, now: () => 3000 })
  try {
    assert.equal(launcher.runs.size, 0)
    const merged = launcher.merge(snapshot, 'sess')
    assert.equal(merged.runs.length, 2)
    for (const run of merged.runs) {
      assert.equal(Object.keys(run).some(key => key.startsWith('_')), false, 'fast path strips internal underscore fields')
      assert.ok(Array.isArray(run.warnings))
    }
    assert.notEqual(merged.runs, sourceRuns)
    assert.notEqual(merged.runs[0], sourceRuns[0])
    assert.notEqual(merged.runs[1], sourceRuns[1])
    assert.deepEqual(merged.runs.find(run => run.key === 'codex:a').warnings, [])
    assert.deepEqual(merged.runs.find(run => run.key === 'codex:b').warnings, ['existing'])
    assert.equal(JSON.stringify(merged).includes('_normalized'), false)
    assert.equal(JSON.stringify(merged).includes('_internal'), false)

    assert.equal(sourceRuns[0]._normalizedTitle, 'stale')
    assert.deepEqual(sourceRuns[0]._internal, { secret: true })
    assert.equal('warnings' in sourceRuns[0], false, 'source run is not mutated with default warnings')
    assert.deepEqual(sourceRuns[1].warnings, ['existing'])
  } finally {
    launcher.stop()
  }
})

test('scopeSnapshotToSession keeps only the requested session after the full launcher merge', () => {
  const snapshot = {
    runs: [
      {
        key: 'antigravity:matched', harness: 'antigravity', externalId: 'conv-match', status: 'done',
        title: 'Current task', updatedAt: 3000, matched: true, matchedTool: 'antigravity',
        steps: [{ kind: 'assistant', text: 'done' }], tokens: { input: 1, cacheRead: 0, output: 2, total: 3 },
      },
      {
        key: 'codex:unmatched', harness: 'codex', externalId: 'thread-other', status: 'done',
        title: 'Other task', updatedAt: 2000, matched: false, matchedTool: null,
        steps: [], tokens: { input: 0, cacheRead: 0, output: 0, total: 0 },
      },
      {
        key: 'codex:bound-log', harness: 'codex', externalId: 'thread-current', status: 'running',
        title: 'Bound task', updatedAt: 1500, matched: false, matchedTool: null,
        steps: [{ kind: 'assistant', text: 'step' }], tokens: { input: 10, cacheRead: 0, output: 5, total: 15 },
      },
    ],
    session: { id: 'sess', logFound: true, promptCount: 1, matchedCount: 1 },
    limits: { maxRuns: 30, lookbackHours: 24 },
    totalRecent: 3,
  }
  const launch = (id, sessionId, harness, prompt, extra = {}) => ({
    id, key: 'launch:' + id, sessionId, harness, model: 'model-' + id, modelFamily: 'family-' + id,
    effort: 'high', prompt, status: 'done', externalId: '', startedAt: 1000, updatedAt: 1000,
    errorCode: '', error: '', ...extra,
  })
  const launches = [
    launch('l1', 'sess', 'codex', 'Bound task', { externalId: 'thread-current', updatedAt: 1600 }),
    launch('l2', 'other', 'antigravity', 'Other task', { externalId: 'conv-other', status: 'failed', errorCode: 'timeout', error: 'The run timed out.', updatedAt: 1700 }),
    launch('l3', 'sess', 'antigravity', 'Fresh current task', { updatedAt: 1800, finalText: 'fresh summary' }),
    launch('l4', 'other', 'antigravity', 'Fresh other task', { status: 'running', updatedAt: 1900 }),
    launch('l5', 'other', 'codex', 'Other task', { externalId: 'thread-other', updatedAt: 1750 }),
  ]
  const merged = mergeLauncherRuns(snapshot, launches, 'sess', 5000)
  assert.ok(merged.runs.some(run => run.key === 'launch:l5'))
  assert.equal(merged.runs.some(run => run.key === 'codex:unmatched'), false)
  assert.ok(merged.runs.some(run => run.key === 'launch:l4'))
  const scoped = scopeSnapshotToSession(merged, 'sess')
  assert.deepEqual(scoped.runs.map(run => run.key), ['antigravity:matched', 'launch:l3', 'launch:l1'])
  assert.ok(scoped.runs.every(run => run.matched === true))
  const bound = scoped.runs.find(run => run.key === 'launch:l1')
  assert.equal(bound.launched, true)
  assert.equal(bound.status, 'done')
  assert.equal(bound.model, 'model-l1')
  assert.equal(bound.effort, 'high')
  assert.deepEqual(bound.steps, [{ kind: 'assistant', text: 'step' }])
  assert.equal(bound.tokens.total, 15)
  assert.equal(scoped.runs.some(run => run.key === 'codex:bound-log'), false)
  assert.equal(scoped.runs.find(run => run.key === 'launch:l3').summary, 'fresh summary')
  assert.equal(scoped.runs.some(run => run.key === 'launch:l2' || run.key === 'launch:l4'), false)
  assert.equal(scoped.session.promptCount, 1)
  assert.equal(scoped.session.matchedCount, 3)
  assert.equal(scoped.totalRecent, 3)
})

test('scopeSnapshotToSession returns no runs without a valid session id', () => {
  const snapshot = {
    runs: [
      { key: 'a', matched: true, updatedAt: 1 },
      { key: 'b', matched: false, updatedAt: 2 },
    ],
    session: { id: 'sess', logFound: true, promptCount: 1, matchedCount: 1 },
    limits: { maxRuns: 30, lookbackHours: 24 },
    totalRecent: 2,
  }
  for (const bad of [undefined, null, '', 'bad id', 'x'.repeat(129)]) {
    const scoped = scopeSnapshotToSession(snapshot, bad)
    assert.deepEqual(scoped.runs, [])
    assert.equal(scoped.session.matchedCount, 0)
    assert.equal(scoped.totalRecent, 0)
  }
})

test('Launcher.merge hides other-session runs and returns empty without sessionId', () => {
  const launcher = new Launcher({
    monitor: { sessionCwd: () => 'C:\\work' },
    now: () => 1000,
    runners: { antigravity: () => new Promise(() => {}), codex: () => new Promise(() => {}) },
  })
  const record = (id, sessionId, harness) => ({
    id, key: 'launch:' + id, sessionId, harness, model: 'model', modelFamily: 'family', effort: 'high',
    prompt: 'task ' + id, status: 'done', externalId: '', startedAt: 900, updatedAt: 1000,
    errorCode: '', error: '',
  })
  launcher.runs.set('a', record('a', 'sess-a', 'antigravity'))
  launcher.runs.set('b', record('b', 'sess-b', 'codex'))
  const base = {
    runs: [],
    session: { id: 'sess-a', logFound: false, promptCount: 0, matchedCount: 0 },
    limits: { maxRuns: 30, lookbackHours: 24 },
    totalRecent: 0,
    generatedAt: 1000,
  }
  const mine = launcher.merge(base, 'sess-a')
  assert.deepEqual(mine.runs.map(run => run.key), ['launch:a'])
  assert.equal(mine.session.matchedCount, 1)
  assert.equal(mine.totalRecent, 1)
  assert.equal(launcher.merge(base, 'sess-b').runs.every(run => run.key === 'launch:b'), true)
  for (const missing of [undefined, '', 'bad id']) {
    const none = launcher.merge(base, missing)
    assert.deepEqual(none.runs, [])
    assert.equal(none.session.matchedCount, 0)
    assert.equal(none.totalRecent, 0)
  }
  launcher.stop()
})

test('Launcher.merge does not leak session attribution between sequential calls', () => {
  const launcher = new Launcher({
    monitor: { sessionCwd: () => 'C:\\work' },
    now: () => 1000,
    runners: { antigravity: () => new Promise(() => {}), codex: () => new Promise(() => {}) },
  })
  launcher.runs.set('a', {
    id: 'a', key: 'launch:a', sessionId: 'sess-a', harness: 'codex', model: 'model', modelFamily: 'family',
    effort: 'high', prompt: 'Only reply OK', status: 'done', externalId: 'ext-1', startedAt: 900,
    updatedAt: 1000, errorCode: '', error: '',
  })
  const snapshot = {
    runs: [{
      key: 'codex:roll-1', harness: 'codex', externalId: 'ext-1', status: 'running', model: '', modelFamily: '',
      effort: '', title: 'Only reply OK', startedAt: 900, updatedAt: 1000, matched: false, matchedTool: null,
      steps: [{ kind: 'assistant', text: 'kept' }], tokens: { input: 1, cacheRead: 0, output: 1, total: 2 },
    }],
    session: { id: 'sess-a', logFound: true, promptCount: 0, matchedCount: 0 },
    limits: { maxRuns: 30, lookbackHours: 24 },
    totalRecent: 1,
    generatedAt: 1000,
  }
  const mine = launcher.merge(snapshot, 'sess-a')
  assert.deepEqual(mine.runs.map(run => run.key), ['launch:a'])
  assert.equal(mine.runs[0].launched, true)
  assert.equal(mine.runs[0].matched, true)
  assert.equal(mine.runs[0].launched, true)
  assert.equal(mine.runs[0].tokens.total, 2)
  assert.equal(snapshot.runs[0].matched, false)
  assert.equal(snapshot.runs[0].launched, undefined)
  const other = launcher.merge(snapshot, 'sess-b')
  assert.deepEqual(other.runs, [])
  assert.equal(other.session.matchedCount, 0)
  assert.equal(other.totalRecent, 0)
  launcher.stop()
})

test('Launcher records runs, uses the session cwd, and merges them into snapshots', async () => {
  const temp = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-launch-'))
  try {
    const sessionDir = path.join(temp, '.dsh', 'sessions', 'ws', 'session-s1')
    fs.mkdirSync(sessionDir, { recursive: true })
    const header = JSON.stringify({ type: 'session', version: 4, id: 'session-s1', cwd: temp })
    fs.writeFileSync(path.join(sessionDir, 'session.v4.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(header + '\n')))
    const monitor = new Monitor({ lookbackHours: 24 }, { home: temp })
    assert.equal(monitor.sessionCwd('s1'), temp)
    let seen = null
    const launcher = new Launcher({
      monitor,
      now: () => 1000,
      runners: {
        antigravity: async (options) => {
          seen = options
          options.onStart('external-1')
          return { stopReason: 'end_turn' }
        },
      },
    })
    const launched = launcher.launch({
      sessionId: 's1', harness: 'antigravity', model: 'gemini-4-neon', effort: 'high',
      permission: 'allow', prompt: 'Only reply OK',
    })
    assert.ok(launched.runId)
    assert.equal(launched.status, 'running')
    const running = launcher.merge({ runs: [], session: { id: 's1', matchedCount: 0 }, limits: { maxRuns: 30, lookbackHours: 24 }, totalRecent: 0, generatedAt: 1000 }, 's1')
    assert.equal(running.runs.length, 1)
    assert.equal(running.runs[0].matched, true)
    await new Promise(resolve => setTimeout(resolve, 0))
    const done = launcher.merge({ runs: [], session: { id: 's1', matchedCount: 0 }, limits: { maxRuns: 30, lookbackHours: 24 }, totalRecent: 0, generatedAt: 1000 }, 's1')
    assert.equal(done.runs[0].status, 'done')
    assert.equal(done.runs[0].modelFamily, 'gemini-4-neon')
    assert.equal(done.runs[0].effort, 'high')
    assert.equal(seen.cwd, temp)
    assert.equal(seen.permission, 'allow')
    assert.equal(seen.prompt, 'Only reply OK')
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('Launcher rejects invalid sessions and enforces the concurrency limit', () => {
  const launcher = new Launcher({
    monitor: { sessionCwd: (sessionId) => (sessionId === 'missing' ? null : 'C:\\work') },
    now: () => 1000,
    runners: { antigravity: () => new Promise(() => {}) },
  })
  assert.throws(
    () => launcher.launch({ sessionId: 'missing', harness: 'antigravity', model: 'gemini-4-neon', effort: 'high', prompt: 'x' }),
    (error) => error instanceof LaunchError && error.code === 'sessionNotFound' && error.status === 400,
  )
  for (let index = 0; index < 4; index += 1) {
    launcher.launch({ sessionId: 's', harness: 'antigravity', model: 'gemini-4-neon', effort: 'high', prompt: 'run ' + index })
  }
  assert.throws(
    () => launcher.launch({ sessionId: 's', harness: 'antigravity', model: 'gemini-4-neon', effort: 'high', prompt: 'overflow' }),
    (error) => error instanceof LaunchError && error.code === 'tooManyRuns' && error.status === 429,
  )
  launcher.stop()
  assert.equal(launcher.activeCount(), 0)
})

test('validateCancelInput accepts a session and launch id and reports readable format errors', () => {
  assert.deepEqual(validateCancelInput({ sessionId: 'sess-1', launchId: 'launch-1' }), {
    value: { sessionId: 'sess-1', launchId: 'launch-1' },
  })
  assert.equal(validateCancelInput(null).error, 'invalidBody')
  assert.equal(validateCancelInput([]).error, 'invalidBody')
  assert.equal(validateCancelInput({ launchId: 'l1' }).error, 'invalidSession')
  assert.equal(validateCancelInput({ sessionId: 'bad id', launchId: 'l1' }).error, 'invalidSession')
  assert.equal(validateCancelInput({ sessionId: 'sess' }).error, 'invalidLaunch')
  assert.equal(validateCancelInput({ sessionId: 'sess', launchId: 'bad id' }).error, 'invalidLaunch')
})

test('Launcher.cancel settles a running run immediately, cleans up and releases concurrency', async () => {
  const controller = new AbortController()
  let receivedSignal = null
  let rejectRunner = null
  const runner = (options) => {
    receivedSignal = options.signal
    return new Promise((resolve, reject) => { rejectRunner = reject })
  }
  const launcher = new Launcher({
    monitor: { sessionCwd: () => 'C:\\work' },
    now: () => 1000,
    runners: { codex: runner },
  })
  const input = {
    sessionId: 'sess', harness: 'codex', model: 'm', effort: 'high', permission: 'readonly', prompt: 'hang',
  }
  const run = launcher.start(input, 'C:\\work', { signal: controller.signal })
  assert.equal(run.status, 'running')
  assert.equal(launcher.activeCount(), 1)
  assert.notEqual(run.timer, null)
  assert.notEqual(run.unlinkSignal, null)

  const result = launcher.cancel(run.id, 'sess')
  assert.deepEqual(result, { runId: run.id, status: 'failed', errorCode: 'cancelled' })
  assert.equal(run.status, 'failed')
  assert.equal(run.errorCode, 'cancelled')
  assert.equal(run.error, 'The run was cancelled.')
  assert.equal(receivedSignal.aborted, true)
  assert.equal(receivedSignal.reason, 'cancelled')
  assert.equal(run.timer, null)
  assert.equal(run.unlinkSignal, null)
  assert.equal(launcher.activeCount(), 0)
  const settled = await Promise.race([
    run.promise,
    new Promise((resolve, reject) => setTimeout(() => reject(new Error('promise did not settle')), 100)),
  ])
  assert.equal(settled, run)

  assert.throws(
    () => launcher.cancel(run.id, 'sess'),
    (error) => error instanceof LaunchError && error.status === 409 && error.code === 'notRunning',
  )
  controller.abort('external')
  rejectRunner(new LaunchFailure('protocol', 'late failure'))
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(run.status, 'failed')
  assert.equal(run.errorCode, 'cancelled')
  assert.equal(run.error, 'The run was cancelled.')
  assert.equal(run.errorDetail, '')

  const extra = []
  for (let index = 0; index < 4; index += 1) {
    extra.push(launcher.start({ ...input, prompt: 'run ' + index }, 'C:\\work'))
  }
  assert.equal(launcher.activeCount(), 4)
  assert.throws(
    () => launcher.start({ ...input, prompt: 'overflow' }, 'C:\\work'),
    (error) => error instanceof LaunchError && error.status === 429 && error.code === 'tooManyRuns',
  )
  launcher.stop()
  assert.equal(launcher.activeCount(), 0)
  const stopped = await Promise.race([
    Promise.all(extra.map(item => item.promise)),
    new Promise((resolve, reject) => setTimeout(() => reject(new Error('stop did not settle runs')), 100)),
  ])
  assert.equal(stopped.length, 4)
  assert.ok(stopped.every(item => item.status === 'failed' && item.errorCode === 'cancelled'))
})

test('Launcher.cancel rejects unknown ids, other sessions and finished runs', async () => {
  let resolveRunner = null
  const launcher = new Launcher({
    monitor: { sessionCwd: () => 'C:\\work' },
    now: () => 1000,
    runners: {
      codex: () => new Promise((resolve) => { resolveRunner = resolve }),
    },
  })
  const input = {
    sessionId: 'sess', harness: 'codex', model: 'm', effort: 'high', permission: 'readonly', prompt: 'work',
  }
  const run = launcher.start(input, 'C:\\work')
  assert.throws(
    () => launcher.cancel('missing', 'sess'),
    (error) => error instanceof LaunchError && error.status === 404 && error.code === 'notFound',
  )
  assert.throws(
    () => launcher.cancel(run.id, 'other-session'),
    (error) => error instanceof LaunchError && error.status === 404 && error.code === 'notFound',
  )
  assert.equal(run.status, 'running')
  resolveRunner({ status: 'completed', finalText: 'ok' })
  const settled = await run.promise
  assert.equal(settled.status, 'done')
  assert.equal(run.timer, null)
  assert.equal(run.unlinkSignal, null)
  assert.throws(
    () => launcher.cancel(run.id, 'sess'),
    (error) => error instanceof LaunchError && error.status === 409 && error.code === 'notRunning',
  )
  launcher.stop()
})

test('mergeLauncherRuns exposes launchId and cancellable only for running launcher runs', () => {
  const snapshot = {
    runs: [
      {
        key: 'codex:log-running', harness: 'codex', externalId: 'ext-run', status: 'running', title: 'Running task',
        startedAt: 1000, updatedAt: 1000, matched: false, matchedTool: null, steps: [],
      },
      {
        key: 'codex:log-done', harness: 'codex', externalId: 'ext-done', status: 'done', title: 'Done task',
        startedAt: 900, updatedAt: 900, matched: false, matchedTool: null, steps: [],
      },
      {
        key: 'antigravity:log-only', harness: 'antigravity', externalId: 'conv-only', status: 'running',
        title: 'Native subagent task', startedAt: 1000, updatedAt: 1000, matched: false, matchedTool: null, steps: [],
      },
    ],
    session: { id: 'sess', matchedCount: 0 },
    limits: { lookbackHours: 24, maxRuns: 30 },
    totalRecent: 3,
  }
  const launch = (id, harness, prompt, extra = {}) => ({
    id, key: 'launch:' + id, sessionId: 'sess', harness, model: 'm', modelFamily: 'm', effort: 'high',
    prompt, status: 'running', externalId: '', startedAt: 1000, updatedAt: 1000, errorCode: '', error: '', ...extra,
  })
  const launches = [
    launch('l-run', 'codex', 'Running task', { externalId: 'ext-run' }),
    launch('l-done', 'codex', 'Done task', { externalId: 'ext-done', status: 'done', finalText: 'ok' }),
    launch('l-synth-run', 'antigravity', 'Synthesized running task', { startedAt: 1100, updatedAt: 1100 }),
    launch('l-synth-done', 'antigravity', 'Synthesized done task', { status: 'done', finalText: 'done', updatedAt: 750 }),
  ]
  const merged = mergeLauncherRuns(snapshot, launches, 'sess', 2000)

  const logRunning = merged.runs.find(run => run.key === 'launch:l-run')
  assert.equal(logRunning.status, 'running')
  assert.equal(logRunning.launchId, 'l-run')
  assert.equal(logRunning.cancellable, true)
  const logDone = merged.runs.find(run => run.key === 'launch:l-done')
  assert.equal(logDone.status, 'done')
  assert.equal(logDone.launchId, undefined)
  assert.equal(logDone.cancellable, undefined)
  const synthRunning = merged.runs.find(run => run.key === 'launch:l-synth-run')
  assert.equal(synthRunning.status, 'running')
  assert.equal(synthRunning.launchId, 'l-synth-run')
  assert.equal(synthRunning.cancellable, true)
  const synthDone = merged.runs.find(run => run.key === 'launch:l-synth-done')
  assert.equal(synthDone.status, 'done')
  assert.equal(synthDone.launchId, undefined)
  assert.equal(synthDone.cancellable, undefined)
  const logOnly = merged.runs.find(run => run.key === 'antigravity:log-only')
  assert.equal(logOnly.status, 'running')
  assert.equal(logOnly.launchId, undefined)
  assert.equal(logOnly.cancellable, undefined)
})

test('Launcher.startBackground stores cwd, exposes safe session-scoped views and waits without cancelling on timeout', async () => {
  let tick = 1000
  const pending = new Map()
  const launcher = new Launcher({
    monitor: { sessionCwd: (sessionId) => (sessionId === 'sess' ? 'C:\\work' : null) },
    now: () => { tick += 10; return tick },
    runners: {
      codex: (options) => new Promise((resolve, reject) => {
        pending.set(options.prompt, { resolve, reject })
      }),
    },
  })
  const input = {
    sessionId: 'sess', harness: 'codex', model: 'm', effort: 'high', permission: 'readonly', prompt: 'background',
  }
  assert.throws(
    () => launcher.startBackground({ ...input, sessionId: 'missing' }),
    (error) => error instanceof LaunchError && error.status === 400 && error.code === 'sessionNotFound',
  )
  const run = launcher.startBackground(input, { cwd: 'C:\\work\\wt' })
  assert.equal(run.cwd, 'C:\\work\\wt')
  assert.equal(run.status, 'running')
  assert.equal(run.unlinkSignal, null)

  const view = launcher.getRun(run.id, 'sess')
  assert.equal(view.runId, run.id)
  assert.equal(view.directory, 'C:\\work\\wt')
  assert.equal(view.status, 'running')
  assert.equal('finalText' in view, false)
  for (const key of ['controller', 'promise', 'timer', 'unlinkSignal', 'resolveSettled', 'settled', 'result', 'sessionId']) {
    assert.equal(key in view, false)
  }
  assert.throws(
    () => launcher.getRun(run.id, 'other'),
    (error) => error instanceof LaunchError && error.status === 404 && error.code === 'notFound',
  )
  assert.throws(
    () => launcher.getRun('missing', 'sess'),
    (error) => error instanceof LaunchError && error.status === 404 && error.code === 'notFound',
  )
  assert.deepEqual(launcher.listRuns('other'), [])
  assert.deepEqual(launcher.listRuns('sess').map(item => item.runId), [run.id])
  await assert.rejects(
    () => launcher.waitRuns([run.id], 'other', { timeoutMs: 10 }),
    (error) => error instanceof LaunchError && error.status === 404 && error.code === 'notFound',
  )
  assert.throws(
    () => launcher.stopRun(run.id, 'other'),
    (error) => error instanceof LaunchError && error.status === 404 && error.code === 'notFound',
  )

  const timed = await launcher.waitRuns([run.id], 'sess', { timeoutMs: 10 })
  assert.equal(timed.allDone, false)
  assert.equal(timed.timedOut, true)
  assert.equal(timed.runs[0].status, 'running')
  assert.equal('finalText' in timed.runs[0], false)
  assert.equal(run.status, 'running')
  assert.equal(launcher.activeCount(), 1)

  const stopped = launcher.stopRun(run.id, 'sess')
  assert.equal(stopped.status, 'failed')
  assert.equal(stopped.errorCode, 'cancelled')
  const settled = await launcher.waitRuns([run.id], 'sess', { timeoutMs: 1000 })
  assert.equal(settled.allDone, true)
  assert.equal(settled.timedOut, false)
  assert.equal(settled.runs[0].status, 'failed')
  assert.equal(settled.runs[0].errorCode, 'cancelled')

  const second = launcher.startBackground({ ...input, prompt: 'second' }, { cwd: 'C:\\work\\wt' })
  const third = launcher.startBackground({ ...input, prompt: 'third' }, { cwd: 'C:\\work\\wt' })
  pending.get('third').resolve({ status: 'completed', finalText: 'third result' })
  await launcher.waitRuns([third.id], 'sess', { timeoutMs: 1000 })
  const listed = launcher.listRuns('sess')
  assert.deepEqual(listed.map(item => item.runId), [third.id, second.id, run.id])
  assert.equal(listed[0].status, 'done')
  assert.equal(listed[0].summary, 'third result')
  assert.equal('finalText' in listed[0], false)
  assert.equal(listed[1].status, 'running')
  assert.equal(listed[2].status, 'failed')
  assert.equal(listed[2].errorCode, 'cancelled')
  assert.equal(listed[2].error, 'The run was cancelled.')
  assert.equal(listed[2].errorDetail, '')
  assert.equal(launcher.listRuns('sess', { limit: 2 }).length, 2)

  const fallback = launcher.startBackground({ ...input, prompt: 'default cwd' })
  assert.equal(fallback.cwd, 'C:\\work')
  launcher.stop()
  assert.equal(launcher.activeCount(), 0)
  assert.throws(
    () => launcher.startBackground({ ...input, prompt: 'after stop' }),
    (error) => error instanceof LaunchError && error.status === 503 && error.code === 'unavailable',
  )
})

test('mergeLauncherRuns keeps a stable launcher key when a run binds to its log counterpart', () => {
  const logRun = {
    key: 'codex:log-1', harness: 'codex', externalId: 'ext-1', status: 'running', title: 'Task',
    startedAt: 1000, updatedAt: 1000, matched: false, matchedTool: null, steps: [], tokens: {},
  }
  const snapshot = (runs) => ({
    runs: runs.map(run => ({ ...run })),
    session: { id: 'sess', matchedCount: 0 },
    limits: { maxRuns: 30, lookbackHours: 24 },
    totalRecent: runs.length,
    generatedAt: 1000,
  })
  const launch = {
    id: 'l1', key: 'launch:l1', sessionId: 'sess', harness: 'codex', model: 'm', modelFamily: 'm',
    effort: 'high', prompt: 'Task', status: 'running', externalId: 'ext-1', startedAt: 1000,
    updatedAt: 1000, errorCode: '', error: '',
  }
  const before = mergeLauncherRuns(snapshot([]), [launch], 'sess', 1000)
  assert.equal(before.runs[0].key, 'launch:l1')
  const merged = mergeLauncherRuns(snapshot([logRun]), [launch], 'sess', 2000)
  assert.equal(merged.runs.length, 1, 'log run is deduped against the launch')
  assert.equal(merged.runs[0].key, 'launch:l1', 'key stays stable before and after merging')
  assert.equal(merged.runs[0].matched, true)
  assert.equal(merged.runs[0].launched, true)

  const duplicate = { ...launch, id: 'l2', key: 'launch:l2' }
  const deduped = mergeLauncherRuns(snapshot([logRun]), [launch, duplicate], 'sess', 2000)
  assert.equal(deduped.runs.some(run => run.key === 'launch:l1'), true)
  assert.equal(deduped.runs.some(run => run.key === 'launch:l2'), true, 'renamed log run is not matched twice')
  assert.equal(deduped.runs.find(run => run.key === 'launch:l1').launched, true)
})

test('Launcher.revision advances on run start, identity, context update, finish and prune', async () => {
  let clock = 1000000
  const transitions = {}
  let launcher
  const runner = async (options) => {
    transitions.entered = launcher.revision
    options.onStart('conv-rev')
    transitions.afterStart = launcher.revision
    options.onContext({ used: 120, window: 1000 })
    transitions.afterContext = launcher.revision
    return { finalText: 'done' }
  }
  launcher = new Launcher({
    monitor: { sessionCwd: () => 'C:\\work' },
    config: { lookbackHours: 0.1 },
    now: () => clock,
    runners: { antigravity: runner, codex: async () => ({ finalText: 'done' }) },
  })
  try {
    const initial = launcher.revision
    const run = await launcher.runAndWait({
      sessionId: 'sess', harness: 'antigravity', model: 'gemini-4-neon', effort: 'high', permission: 'readonly', prompt: 'revision test',
    }, { cwd: 'C:\\work' })
    assert.equal(run.status, 'done')
    assert.deepEqual(transitions, { entered: initial + 1, afterStart: initial + 2, afterContext: initial + 3 })
    assert.equal(launcher.revision, initial + 4, 'finishing the run bumps revision')
    assert.equal(run.context.used, 120)

    clock = run.updatedAt + 3600001
    launcher.prune()
    assert.equal(launcher.runs.size, 0)
    assert.equal(launcher.revision, initial + 5, 'pruning an expired finished run bumps revision')
    launcher.prune()
    assert.equal(launcher.revision, initial + 5, 'a no-op prune keeps revision stable')
  } finally {
    launcher.stop()
  }
})

test('Launcher.getOptions caches live probes for 5 minutes and fallback probes for 30 seconds', async () => {
  let clock = 1000000
  let agyMode = 'live'
  let codexCalls = 0
  const liveModels = (name) => ({
    models: [{ id: name + '-model', name: name + '-model', efforts: [{ id: 'low', name: 'Low' }], defaultEffort: 'low' }],
    defaultModel: name + '-model',
    defaultEffort: 'low',
  })
  const launcher = new Launcher({
    monitor: {},
    now: () => clock,
    probe: {
      antigravity: async () => {
        if (agyMode !== 'live') throw new Error('probe failed')
        return liveModels('agy')
      },
      codex: async () => {
        codexCalls += 1
        return liveModels('codex')
      },
    },
  })
  try {
    const live = await launcher.getOptions()
    assert.equal(live.harnesses.antigravity.source, 'live')
    assert.equal(live.harnesses.codex.source, 'live')
    assert.equal(codexCalls, 1)

    clock += 5 * 60 * 1000 - 1
    assert.equal(await launcher.getOptions(), live, 'live cache still valid just before 5 minutes')
    assert.equal(codexCalls, 1)
    clock += 1
    await launcher.getOptions()
    assert.equal(codexCalls, 2, 'live cache expires after 5 minutes')

    agyMode = 'fallback'
    clock += 5 * 60 * 1000
    codexCalls = 0
    const fallback = await launcher.getOptions()
    assert.equal(fallback.harnesses.antigravity.source, 'fallback')
    assert.equal(codexCalls, 1)

    clock += 30 * 1000 - 1
    assert.equal(await launcher.getOptions(), fallback, 'fallback cache still valid just before 30 seconds')
    assert.equal(codexCalls, 1)
    clock += 1
    await launcher.getOptions()
    assert.equal(codexCalls, 2, 'fallback cache expires after 30 seconds')
  } finally {
    launcher.stop()
  }
})

test('Launcher.getOptionsSnapshot returns immediately, shares one background probe, and reports pending:false once final options are cached', async () => {
  let clock = 1000000
  let agyCalls = 0
  let codexCalls = 0
  let resolveAgy
  let resolveCodex
  const agyDeferred = new Promise(resolve => { resolveAgy = resolve })
  const codexDeferred = new Promise(resolve => { resolveCodex = resolve })
  const liveModels = (name) => ({
    models: [{ id: name + '-model', name: name + '-model', efforts: [{ id: 'low', name: 'Low' }], defaultEffort: 'low' }],
    defaultModel: name + '-model',
    defaultEffort: 'low',
  })
  const launcher = new Launcher({
    monitor: {},
    now: () => clock,
    probe: {
      antigravity: async () => {
        agyCalls += 1
        return agyDeferred
      },
      codex: async () => {
        codexCalls += 1
        return codexDeferred
      },
    },
  })
  try {
    const first = launcher.getOptionsSnapshot()
    assert.equal(first.pending, true, 'cold snapshot answers immediately without awaiting probes')
    assert.equal(first.options.generatedAt, clock)
    assert.equal(first.options.harnesses.antigravity.source, 'pending')
    assert.equal(first.options.harnesses.codex.source, 'pending')
    assert.equal(first.options.harnesses.antigravity.defaultModel, 'gemini-4-neon')
    assert.equal(first.options.harnesses.codex.defaultModel, 'deepseek-v4.1-flash')
    assert.equal(first.options.defaultPermission, 'readonly')
    assert.equal(agyCalls, 1)
    assert.equal(codexCalls, 1)

    const blocking = launcher.getOptions()
    const second = launcher.getOptionsSnapshot()
    assert.equal(second.pending, true)
    assert.equal(second.options.harnesses.antigravity.source, 'pending')
    assert.equal(second.options.harnesses.codex.source, 'pending')
    assert.equal(agyCalls, 1, 'repeated snapshots and a blocking getOptions share the single in-flight probe')
    assert.equal(codexCalls, 1)

    resolveAgy(liveModels('agy-live'))
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(launcher.getOptionsSnapshot().pending, true, 'one slow harness keeps the snapshot pending')
    assert.equal(agyCalls, 1)
    assert.equal(codexCalls, 1)

    resolveCodex(liveModels('codex-live'))
    const live = await blocking
    assert.equal(live.harnesses.antigravity.source, 'live')
    assert.equal(live.harnesses.codex.source, 'live')
    assert.deepEqual(live.harnesses.antigravity.models.map(model => model.id), ['agy-live-model'])
    assert.deepEqual(live.harnesses.codex.models.map(model => model.id), ['codex-live-model'])
    const cached = launcher.getOptionsSnapshot()
    assert.equal(cached.pending, false)
    assert.equal(cached.options, live, 'completed probe is cached and later snapshots report pending:false')
    assert.equal(agyCalls, 1)
    assert.equal(codexCalls, 1)
    assert.equal(await launcher.getOptions(), live, 'blocking API still resolves the cached final value')
  } finally {
    launcher.stop()
  }

  let failAgy = 0
  let failCodex = 0
  const failing = new Launcher({
    monitor: {},
    now: () => clock,
    probe: {
      antigravity: async () => { failAgy += 1; throw new Error('agy offline') },
      codex: async () => { failCodex += 1; throw new Error('codex offline') },
    },
  })
  try {
    const pending = failing.getOptionsSnapshot()
    assert.equal(pending.pending, true)
    assert.equal(pending.options.harnesses.antigravity.source, 'pending')
    const settled = await failing.getOptions()
    assert.equal(settled.harnesses.antigravity.source, 'fallback')
    assert.equal(settled.harnesses.codex.source, 'fallback')
    const final = failing.getOptionsSnapshot()
    assert.equal(final.pending, false, 'genuine probe failures settle as completed fallback options')
    assert.equal(final.options, settled)
    assert.equal(failAgy, 1)
    assert.equal(failCodex, 1)
  } finally {
    failing.stop()
  }
})

test('Launcher.getOptionsSnapshot force bypasses fresh live and fallback caches, keeps ordinary snapshots pending, and shares one probe', async () => {
  let clock = 1000000
  const queues = { antigravity: [], codex: [] }
  const calls = { antigravity: 0, codex: 0 }
  const liveModels = (id) => ({
    models: [{ id, name: id, efforts: [{ id: 'low', name: 'Low' }], defaultEffort: 'low' }],
    defaultModel: id,
    defaultEffort: 'low',
  })
  const queue = (kind, id) => {
    let resolve
    let reject
    const promise = new Promise((res, rej) => { resolve = res; reject = rej })
    const entry = { kind, id, promise, resolve, reject }
    queues[kind].push(entry)
    return entry
  }
  const pair = (agyId, codexId) => ({ antigravity: queue('antigravity', agyId), codex: queue('codex', codexId) })
  const resolvePair = (round) => {
    round.antigravity.resolve(liveModels(round.antigravity.id))
    round.codex.resolve(liveModels(round.codex.id))
  }
  const launcher = new Launcher({
    monitor: {},
    now: () => clock,
    probe: {
      antigravity: async () => {
        calls.antigravity += 1
        const next = queues.antigravity.shift()
        assert.ok(next, 'unexpected antigravity probe')
        return next.promise
      },
      codex: async () => {
        calls.codex += 1
        const next = queues.codex.shift()
        assert.ok(next, 'unexpected codex probe')
        return next.promise
      },
    },
  })
  try {
    const first = pair('agy-v1', 'codex-v1')
    const cold = launcher.getOptionsSnapshot()
    assert.equal(cold.pending, true)
    assert.equal(cold.options.harnesses.antigravity.source, 'pending')
    assert.equal(calls.antigravity, 1)
    assert.equal(calls.codex, 1)
    resolvePair(first)
    const liveV1 = await launcher.getOptions({ force: true })
    assert.equal(liveV1.harnesses.antigravity.source, 'live')
    assert.deepEqual(liveV1.harnesses.antigravity.models.map(model => model.id), ['agy-v1'])
    assert.equal(calls.antigravity, 1)
    assert.equal(calls.codex, 1)
    assert.equal(launcher.getOptionsSnapshot().pending, false)
    assert.equal(launcher.getOptionsSnapshot().options, liveV1)

    const second = pair('agy-v2', 'codex-v2')
    const forced = launcher.getOptionsSnapshot({ force: true })
    assert.equal(forced.pending, true, 'force over a fresh live cache starts a background probe')
    assert.equal(forced.options, liveV1, 'the old live cache is returned provisionally while probing')
    assert.equal(calls.antigravity, 2)
    assert.equal(calls.codex, 2)
    const duringLive = launcher.getOptionsSnapshot()
    assert.equal(duringLive.pending, true, 'normal snapshots stay pending during the forced probe even though the old live cache is still fresh')
    assert.equal(duringLive.options, liveV1)
    const repeated = launcher.getOptionsSnapshot({ force: true })
    assert.equal(repeated.pending, true)
    assert.equal(repeated.options, liveV1)
    const waiting = launcher.getOptions({ force: true })
    assert.equal(calls.antigravity, 2, 'repeated forced snapshots and blocking force share one in-flight probe')
    assert.equal(calls.codex, 2)
    resolvePair(second)
    const liveV2 = await waiting
    assert.equal(liveV2.harnesses.antigravity.source, 'live')
    assert.equal(liveV2.harnesses.codex.source, 'live')
    assert.deepEqual(liveV2.harnesses.antigravity.models.map(model => model.id), ['agy-v2'])
    assert.deepEqual(liveV2.harnesses.codex.models.map(model => model.id), ['codex-v2'])
    assert.equal(calls.antigravity, 2)
    assert.equal(calls.codex, 2)
    const settledLive = launcher.getOptionsSnapshot()
    assert.equal(settledLive.pending, false)
    assert.equal(settledLive.options, liveV2, 'the forced probe updates the cache once and normal snapshots see the final value')
    assert.equal(await launcher.getOptions(), liveV2)
    assert.equal(calls.antigravity, 2)

    clock += 5 * 60 * 1000
    const third = pair('agy-v3', 'codex-v3')
    const fallbackPromise = launcher.getOptions()
    third.antigravity.reject(new Error('agy offline'))
    third.codex.reject(new Error('codex offline'))
    const fallback = await fallbackPromise
    assert.equal(fallback.harnesses.antigravity.source, 'fallback')
    assert.equal(fallback.harnesses.codex.source, 'fallback')
    assert.equal(calls.antigravity, 3)
    assert.equal(calls.codex, 3)
    const freshFallback = launcher.getOptionsSnapshot()
    assert.equal(freshFallback.pending, false)
    assert.equal(freshFallback.options, fallback)
    clock += 30 * 1000 - 1
    assert.equal(launcher.getOptionsSnapshot().pending, false, 'fallback cache remains fresh just before 30 seconds')
    assert.equal(calls.antigravity, 3, 'normal snapshots reuse the fresh fallback cache')

    const fourth = pair('agy-v4', 'codex-v4')
    const forcedFallback = launcher.getOptionsSnapshot({ force: true })
    assert.equal(forcedFallback.pending, true, 'force bypasses the fresh fallback cache')
    assert.equal(forcedFallback.options, fallback, 'old fallback cache is returned provisionally while retrying')
    assert.equal(calls.antigravity, 4)
    assert.equal(calls.codex, 4)
    const duringFallback = launcher.getOptionsSnapshot()
    assert.equal(duringFallback.pending, true, 'normal snapshots stay pending during a forced retry over a fresh fallback cache')
    assert.equal(duringFallback.options, fallback)
    assert.equal(launcher.getOptionsSnapshot({ force: true }).pending, true)
    const waitingFallback = launcher.getOptions({ force: true })
    assert.equal(calls.antigravity, 4, 'forced retries share the single fallback probe')
    resolvePair(fourth)
    const liveV4 = await waitingFallback
    assert.equal(liveV4.harnesses.antigravity.source, 'live')
    assert.equal(liveV4.harnesses.codex.source, 'live')
    assert.deepEqual(liveV4.harnesses.antigravity.models.map(model => model.id), ['agy-v4'])
    assert.equal(calls.antigravity, 4)
    assert.equal(calls.codex, 4)
    const settledFallbackRetry = launcher.getOptionsSnapshot()
    assert.equal(settledFallbackRetry.pending, false)
    assert.equal(settledFallbackRetry.options, liveV4)

    const fifth = pair('agy-v5', 'codex-v5')
    const forcedFailure = launcher.getOptionsSnapshot({ force: true })
    assert.equal(forcedFailure.pending, true)
    assert.equal(forcedFailure.options, liveV4)
    assert.equal(calls.antigravity, 5)
    const waitingFailure = launcher.getOptions({ force: true })
    fifth.antigravity.reject(new Error('agy gone'))
    fifth.codex.reject(new Error('codex gone'))
    const failedFinal = await waitingFailure
    assert.equal(failedFinal.harnesses.antigravity.source, 'fallback')
    assert.equal(failedFinal.harnesses.codex.source, 'fallback')
    assert.equal(calls.antigravity, 5)
    assert.equal(calls.codex, 5)
    const settledFailure = launcher.getOptionsSnapshot()
    assert.equal(settledFailure.pending, false)
    assert.equal(settledFailure.options, failedFinal, 'a genuinely failed forced probe settles as final fallback options')

    const sixth = pair('agy-v6', 'codex-v6')
    const forcedAfterFailure = launcher.getOptionsSnapshot({ force: true })
    assert.equal(forcedAfterFailure.pending, true, 'another refresh can probe again after the failed forced probe')
    assert.equal(forcedAfterFailure.options, failedFinal)
    assert.equal(calls.antigravity, 6)
    assert.equal(calls.codex, 6)
    resolvePair(sixth)
    const liveV6 = await launcher.getOptions({ force: true })
    assert.equal(liveV6.harnesses.antigravity.source, 'live')
    assert.equal(liveV6.harnesses.codex.source, 'live')
    assert.deepEqual(liveV6.harnesses.antigravity.models.map(model => model.id), ['agy-v6'])
    assert.equal(calls.antigravity, 6)
    assert.equal(calls.codex, 6)
    assert.equal(launcher.getOptionsSnapshot().pending, false)
    assert.equal(launcher.getOptionsSnapshot().options, liveV6)
  } finally {
    launcher.stop()
  }
})
