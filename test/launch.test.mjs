import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import {
  AntigravityParser, CodexParser, parseAntigravityModel,
} from '../lib/parser.js'
import { Monitor } from '../lib/monitor.js'
import { extractAcpOptions } from '../lib/acp.js'
import { extractCodexModels } from '../lib/codex.js'
import {
  Launcher, LaunchError, MAX_PROMPT_CHARS, mergeLauncherRuns, validateLaunchInput,
} from '../lib/launcher.js'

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
  const logRun = merged.runs.find(run => run.key === 'codex:roll-1')
  assert.equal(logRun.status, 'done')
  assert.equal(logRun.model, 'deepseek-v4.1-flash')
  assert.equal(logRun.effort, 'high')
  assert.equal(logRun.matched, true)
  assert.equal(logRun.launched, true)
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