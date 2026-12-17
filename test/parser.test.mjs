import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import {
  AntigravityParser, CodexParser, LineFramer,
  extractAntigravityPrompt, summarizeArgs,
} from '../lib/parser.js'
import { Monitor, extractSessionPrompts, promptsMatch, scopeSnapshotToSession } from '../lib/monitor.js'
import { composeAntigravityPrompt } from '../lib/acp.js'

const fixtures = path.join(import.meta.dirname, 'fixtures')
const lines = name => fs.readFileSync(path.join(fixtures, name), 'utf8').split('\n').filter(Boolean)
const objects = name => lines(name).map(line => JSON.parse(line))

function parseAntigravity(name) {
  const parser = new AntigravityParser()
  for (const object of objects(name)) parser.ingest(object)
  return parser
}

function parseCodex(name) {
  const parser = new CodexParser()
  for (const object of objects(name)) parser.ingest(object)
  return parser
}

test('LineFramer keeps an incomplete line and splits UTF-8 only on complete lines', () => {
  const framer = new LineFramer()
  const full = Buffer.from('{"a":"中文"}\n{"b":1}\n', 'utf8')
  const cut = full.indexOf(Buffer.from('中')) + 1
  assert.deepEqual(framer.push(full.subarray(0, cut)), [])
  assert.deepEqual(framer.push(full.subarray(cut, full.length - 1)), ['{"a":"中文"}'])
  assert.deepEqual(framer.push(Buffer.from('\n', 'utf8')), ['{"b":1}'])
})

test('Antigravity prompt extraction and argument summary', () => {
  assert.equal(
    extractAntigravityPrompt('<USER_REQUEST>\nRead seed.txt\n</USER_REQUEST>\n<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>'),
    'Read seed.txt',
  )
  assert.equal(summarizeArgs({ Path: '"C:\\work\\seed.txt"', Limit: 10 }), 'Path=C:\\work\\seed.txt Limit=10')
})

test('Antigravity parser builds done run with steps, tools, thinking and tokens', () => {
  const parser = parseAntigravity('antigravity-ok.jsonl')
  const view = parser.view({ now: Date.parse('2026-12-15T03:00:00Z') })
  assert.equal(view.status, 'done')
  assert.equal(view.title, 'Read seed.txt and reply SEED=ALPHA-7.')
  assert.equal(view.model, 'gemini-4-neon-high')
  assert.equal(view.stepCount, 5)
  assert.equal(view.steps[0].kind, 'user')
  assert.equal(view.steps[2].kind, 'assistant')
  assert.equal(view.steps[2].think, 'Need to read the seed file first.')
  assert.equal(view.steps[2].tools[0].name, 'read_file')
  assert.equal(view.steps[2].tools[0].status, 'done')
  assert.equal(view.steps[2].tools[0].args, 'Path=C:\\\\work\\\\seed.txt')
  assert.equal(view.steps[3].durationMs, 5000)
  assert.deepEqual(view.tokens, { input: 18641, cacheRead: 14382, output: 154, total: 33177 })
  assert.equal(view.lastStep.kind, 'assistant')
  assert.equal(view.lastStep.text, 'SEED=ALPHA-7')
  assert.equal(view.summary, 'SEED=ALPHA-7')
  assert.deepEqual(view.context, { used: 16629, window: null, percent: null })
})

test('Antigravity parser exposes the latest PLANNER_RESPONSE tokens as context without a window', () => {
  const parser = new AntigravityParser()
  assert.equal(parser.view().context, null, 'no steps means no context')
  parser.ingest({
    source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-15T03:00:00Z',
    model: 'gemini-4-neon-low', input_tokens: 100, cache_read_tokens: 900, output_tokens: 20, content: 'first',
  })
  assert.deepEqual(parser.view().context, { used: 1020, window: null, percent: null })
  parser.ingest({ source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-15T03:00:01Z', content: 'tool output' })
  assert.deepEqual(parser.view().context, { used: 1020, window: null, percent: null }, 'non-planner steps do not change context')
  parser.ingest({
    source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-15T03:00:02Z',
    model: 'gemini-4-neon-low', input_tokens: 50, cache_read_tokens: 400, output_tokens: 5, content: 'second',
  })
  const view = parser.view()
  assert.deepEqual(view.context, { used: 455, window: null, percent: null })
  assert.deepEqual(view.tokens, { input: 150, cacheRead: 1300, output: 25, total: 1475 }, 'cumulative tokens stay unchanged')
})

test('Codex parser builds context from last_token_usage and model_context_window and clears it on compaction', () => {
  const parser = new CodexParser()
  const tokenCount = (last, window) => ({
    timestamp: '2026-12-15T02:50:00.000Z', type: 'event_msg',
    payload: {
      type: 'token_count',
      info: {
        total_token_usage: { input_tokens: 100, cached_input_tokens: 20, output_tokens: 10, total_tokens: 130 },
        last_token_usage: last,
        ...(window === undefined ? {} : { model_context_window: window }),
      },
    },
  })
  parser.ingest(tokenCount(
    { input_tokens: 5989, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 16, reasoning_output_tokens: 12, total_tokens: 6005 },
    380000,
  ))
  let view = parser.view({ now: Date.parse('2026-12-15T02:51:00Z') })
  assert.deepEqual(view.context, { used: 6005, window: 380000, percent: 2 })
  assert.deepEqual(view.tokens, { input: 100, cacheRead: 20, output: 10, total: 130 })

  parser.ingest(tokenCount({ input_tokens: 500, cached_input_tokens: 400, output_tokens: 20 }, 1000))
  view = parser.view({ now: Date.parse('2026-12-15T02:51:00Z') })
  assert.deepEqual(view.context, { used: 520, window: 1000, percent: 52 }, 'cached tokens are not added twice; missing total_tokens falls back to input + output')
  assert.deepEqual(view.tokens, { input: 100, cacheRead: 20, output: 10, total: 130 }, 'cumulative tokens are overwritten by total_token_usage only')

  parser.ingest({ timestamp: '2026-12-15T02:51:01.000Z', type: 'compacted', payload: { message: 'summary' } })
  view = parser.view({ now: Date.parse('2026-12-15T02:52:00Z') })
  assert.equal(view.context, null, 'top-level compacted event clears context')
  assert.deepEqual(view.tokens, { input: 100, cacheRead: 20, output: 10, total: 130 })

  parser.ingest(tokenCount({ total_tokens: 777 }, 380000))
  assert.deepEqual(parser.view({ now: Date.parse('2026-12-15T02:52:00Z') }).context, { used: 777, window: 380000, percent: 0 })
  parser.ingest({ timestamp: '2026-12-15T02:52:01.000Z', type: 'event_msg', payload: { type: 'compacted', message: 'summary' } })
  assert.equal(parser.view({ now: Date.parse('2026-12-15T02:52:00Z') }).context, null, 'event_msg compacted payload also clears context')

  parser.ingest({
    timestamp: '2026-12-15T02:52:02.000Z', type: 'event_msg',
    payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 100, cached_input_tokens: 20, output_tokens: 10 } } },
  })
  assert.equal(parser.view().context, null, 'token_count without context fields overwrites context with null')
  assert.equal(parseCodex('codex-ok.jsonl').view({ now: Date.parse('2026-12-15T02:51:00Z') }).context, null)
})

test('Antigravity parser marks a run running until a final answer and failed on error step', () => {
  const parser = new AntigravityParser()
  const all = objects('antigravity-ok.jsonl')
  for (const object of all.slice(0, 4)) parser.ingest(object)
  const running = parser.view({ now: Date.parse('2026-12-15T02:55:06Z') })
  assert.equal(running.status, 'running')
  assert.equal(running.summary, '')
  assert.equal(running.steps[2].tools[0].status, 'done')

  const failed = parseAntigravity('antigravity-failed.jsonl')
  const failedView = failed.view({ now: Date.parse('2026-12-15T02:52:52Z') })
  assert.equal(failedView.status, 'failed')
  assert.equal(failedView.summary, '')
  assert.match(failedView.error, /permission check failed/)
  assert.equal(failedView.steps[2].tools[0].status, 'failed')
})

test('Codex parser reads prompts, reasoning, tool calls, failures, tokens and completion', () => {
  const parser = parseCodex('codex-ok.jsonl')
  const view = parser.view({ now: Date.parse('2026-12-15T02:51:00Z') })
  assert.equal(view.status, 'done')
  assert.equal(view.title, 'Use your subagent tool to spawn one subagent. Reply OK.')
  assert.equal(view.model, 'deepseek-v4.1-flash')
  const call = view.steps.find(step => step.kind === 'tool_call')
  assert.equal(call.tools[0].name, 'exec_command')
  assert.match(call.tools[0].args, /cmd=Get-ChildItem/)
  assert.equal(call.tools[0].status, 'failed')
  const result = view.steps.find(step => step.kind === 'tool_result')
  assert.equal(result.status, 'failed')
  assert.equal(result.durationMs, 1000)
  assert.equal(view.steps.find(step => step.kind === 'thinking').think, 'I should run a command first.')
  assert.deepEqual(view.tokens, { input: 7481, cacheRead: 6144, output: 453, total: 14078 })
  assert.equal(view.lastStep.kind, 'assistant')
  assert.equal(view.lastStep.text, 'OK')
  assert.equal(view.summary, 'OK')
})

test('Codex parser keeps an incomplete run running with a pending tool', () => {
  const parser = parseCodex('codex-running.jsonl')
  const view = parser.view({ now: Date.parse('2026-12-15T02:51:03Z') })
  assert.equal(view.status, 'running')
  assert.equal(view.summary, '')
  assert.equal(view.title, 'Run the tests.')
  const call = view.steps.find(step => step.kind === 'tool_call')
  assert.equal(call.tools[0].status, 'running')
  assert.equal(parser.view({ now: Date.parse('2026-12-15T02:57:00Z') }).status, 'done')
})

test('Antigravity summary skips a final assistant step that only calls tools', () => {
  const parser = new AntigravityParser()
  const records = [
    { source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-15T03:00:00Z', content: '<USER_REQUEST>Fix it.</USER_REQUEST>' },
    { source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-15T03:00:01Z', model: 'gemini-4-neon-low', content: 'Checking the file.' },
    { source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-15T03:00:02Z', model: 'gemini-4-neon-low', tool_calls: [{ name: 'read_file', args: {} }] },
  ]
  for (const record of records) parser.ingest(record)
  const view = parser.view({ now: Date.parse('2026-12-15T03:10:00Z') })
  assert.equal(view.status, 'done')
  assert.equal(view.summary, 'Checking the file.')
})

test('Parser summaries clip long final answers to the snapshot limit', () => {
  const parser = new CodexParser()
  parser.ingest({ timestamp: '2026-12-15T02:50:00.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Long task' }] } })
  parser.ingest({ timestamp: '2026-12-15T02:50:01.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'x'.repeat(5000) }] } })
  parser.ingest({ timestamp: '2026-12-15T02:50:02.000Z', type: 'event_msg', payload: { type: 'task_complete', last_agent_message: 'x'.repeat(5000) } })
  const view = parser.view({ now: Date.parse('2026-12-15T02:51:00Z') })
  assert.equal(view.status, 'done')
  assert.equal(view.summary.length, 4000)
  assert.equal(view.summary.endsWith('…'), true)
})

test('Prompt matching accepts exact, complete prefix and whole-segment wrappers only', () => {
  assert.equal(promptsMatch('Read seed.txt', 'Read seed.txt'), true)
  assert.equal(promptsMatch('please Read seed.txt now', 'Read seed.txt'), false)
  assert.equal(promptsMatch('Read \\seed.txt and reply with the contents of the file now', 'Read \\seed.txt and reply with the contents'), true)
  assert.equal(promptsMatch('abc', 'xyz'), false)

  const prefix = 'Please inspect the repository, run the full test suite, and summarize every failing case in detail.'
  const extended = prefix + ' Then propose a minimal patch.'
  assert.equal(promptsMatch(prefix, extended), true, 'complete prefix matches when the shorter side is long enough')
  assert.equal(promptsMatch(prefix, 'Wrapped context: ' + prefix + ' End of wrapped context.'), true, 'whole-segment wrapped prompt matches')

  const shared = 'A'.repeat(80)
  const left = shared + ' finish by updating the README and changelog for release.'
  const right = shared + ' instead refactor the launcher and delete old tests completely.'
  assert.equal(promptsMatch(left, right), false, 'sharing only the first 80 characters is not a match')

  const short = 'short prompt under forty chars'
  assert.equal(promptsMatch(short, short + ' with a long suffix that should not be attributed'), false)

  const composed = composeAntigravityPrompt(prefix, { allowSubagents: false, maxDepth: 1, maxConcurrent: 4 })
  const extracted = extractAntigravityPrompt('<USER_REQUEST>\n' + composed + '\n</USER_REQUEST>')
  assert.equal(promptsMatch(prefix, extracted), true, 'stripped Antigravity policy prefix still matches the original prompt')
})

test('extractSessionPrompts reads object and string dispatch arguments including run_external_agent and start_external_agent', () => {
  const jsonl = [
    { type: 'tool/ptc-dispatch', data: { name: 'subagent_antigravity', arguments: { prompt: 'alpha prompt', name: 'x' } } },
    { type: 'tool/call', data: { name: 'subagent_codex', arguments: JSON.stringify({ prompt: 'beta prompt' }) } },
    { type: 'tool/ptc-dispatch', data: { name: 'run_external_agent', arguments: { agent: 'antigravity', prompt: 'gamma prompt', model: 'gemini-4-neon' } } },
    { type: 'tool/call', data: { name: 'run_external_agent', arguments: JSON.stringify({ agent: 'codex', prompt: 'delta prompt' }) } },
    { type: 'tool/call', data: { name: 'run_external_agent', arguments: JSON.stringify({ name: 'codex', prompt: 'epsilon prompt' }) } },
    { type: 'tool/call', data: { name: 'run_external_agent', arguments: JSON.stringify({ agent: 'other', prompt: 'ignored' }) } },
    { type: 'tool/call', data: { name: 'run_external_agent', arguments: JSON.stringify({ agent: 'codex', prompt: '   ' }) } },
    { type: 'tool/ptc-dispatch', data: { name: 'start_external_agent', arguments: { agent: 'codex', prompt: 'zeta prompt', model: 'm' } } },
    { type: 'tool/call', data: { name: 'start_external_agent', arguments: JSON.stringify({ agent: 'antigravity', prompt: 'eta prompt' }) } },
    { type: 'tool/call', data: { name: 'start_external_agent', arguments: JSON.stringify({ name: 'antigravity', prompt: 'theta prompt' }) } },
    { type: 'tool/call', data: { name: 'start_external_agent', arguments: JSON.stringify({ agent: 'other', prompt: 'ignored' }) } },
    { type: 'tool/call', data: { name: 'start_external_agent', arguments: JSON.stringify({ agent: 'codex', prompt: '   ' }) } },
    { type: 'tool/call', data: { name: 'read', arguments: JSON.stringify({ prompt: 'ignored' }) } },
  ].map(value => JSON.stringify(value)).join('\n')
  assert.deepEqual(extractSessionPrompts(jsonl), [
    { tool: 'antigravity', prompt: 'alpha prompt' },
    { tool: 'codex', prompt: 'beta prompt' },
    { tool: 'antigravity', prompt: 'gamma prompt' },
    { tool: 'codex', prompt: 'delta prompt' },
    { tool: 'codex', prompt: 'epsilon prompt' },
    { tool: 'codex', prompt: 'zeta prompt' },
    { tool: 'antigravity', prompt: 'eta prompt' },
    { tool: 'antigravity', prompt: 'theta prompt' },
  ])
})

test('Monitor polls incrementally, matches current-session prompts, and handles partial lines', () => {
  const temp = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-monitor-'))
  try {
    const authPrompt = 'Read seed.txt and reply SEED=ALPHA-7.'
    const codexPrompt = 'Use your subagent tool to spawn one subagent. Reply OK.'
    const transcriptDir = path.join(temp, '.gemini', 'antigravity-cli', 'brain', 'conv-aaaa')
    fs.mkdirSync(path.join(transcriptDir, '.system_generated', 'logs'), { recursive: true })
    const transcript = path.join(transcriptDir, '.system_generated', 'logs', 'transcript.jsonl')
    fs.writeFileSync(transcript, fs.readFileSync(path.join(fixtures, 'antigravity-ok.jsonl')))

    const codexDir = path.join(temp, '.codex', 'sessions', '2026', '12', '15')
    fs.mkdirSync(codexDir, { recursive: true })
    fs.writeFileSync(
      path.join(codexDir, 'rollout-2026-12-15T02-50-00-11111111-2222-3333-4444-555555555555.jsonl'),
      fs.readFileSync(path.join(fixtures, 'codex-ok.jsonl')),
    )

    const sessionDir = path.join(temp, '.dsh', 'sessions', 'ws', 'session-session123')
    fs.mkdirSync(sessionDir, { recursive: true })
    const sessionEvents = [
      { type: 'tool/ptc-dispatch', data: { name: 'subagent_antigravity', arguments: { prompt: authPrompt } } },
      { type: 'tool/call', data: { name: 'subagent_codex', arguments: JSON.stringify({ prompt: codexPrompt }) } },
    ].map(value => JSON.stringify(value)).join('\n')
    fs.writeFileSync(
      path.join(sessionDir, 'session.v4.jsonl.zstd'),
      zlib.zstdCompressSync(Buffer.from(sessionEvents)),
    )

    const monitor = new Monitor({ pollIntervalMs: 1000, lookbackHours: 24, maxRuns: 30, staleAfterMs: 3600000 }, { home: temp, now: () => Date.parse('2026-12-15T02:56:10Z') })
    monitor.poll()
    const snapshot = monitor.snapshot('session123')
    assert.equal(snapshot.runs.length, 2)
    assert.equal(snapshot.session.logFound, true)
    assert.equal(snapshot.session.promptCount, 2)
    assert.equal(snapshot.session.matchedCount, 2)
    assert.ok(snapshot.runs.every(run => run.matched))
    assert.deepEqual(snapshot.runs.map(run => run.harness).sort(), ['antigravity', 'codex'])
    const antigravityRun = snapshot.runs.find(run => run.harness === 'antigravity')
    assert.equal(antigravityRun.shortId, 'conv-aaa')
    assert.equal(antigravityRun.status, 'done')
    assert.equal(antigravityRun.stepCount, 5)
    assert.equal(antigravityRun.tokens.total, 33177)
    const codexRun = snapshot.runs.find(run => run.harness === 'codex')
    assert.equal(codexRun.shortId, '55555555')
    assert.equal(codexRun.tokens.total, 14078)

    const entry = monitor.entries.get('antigravity:conv-aaaa')
    const beforeOffset = entry.offset
    const extra = '{"step_index":5,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","created_at":"2026-12-15T02:56:00Z","content":"later"}'
    fs.appendFileSync(transcript, extra)
    monitor.poll()
    assert.equal(entry.offset, beforeOffset + Buffer.byteLength(extra))
    assert.equal(entry.parser.steps.length, 5)
    fs.appendFileSync(transcript, '\n')
    monitor.poll()
    assert.equal(entry.parser.steps.length, 6)
    assert.equal(monitor.snapshot('session123').runs.find(run => run.harness === 'antigravity').status, 'done')

    fs.writeFileSync(transcript, objects('antigravity-failed.jsonl').slice(0, 1).map(value => JSON.stringify(value)).join('\n') + '\n')
    monitor.poll()
    assert.equal(entry.offset, fs.statSync(transcript).size)
    assert.equal(entry.parser.steps.length, 1)
    const refreshed = monitor.snapshot('session123')
    assert.equal(refreshed.runs.find(run => run.harness === 'antigravity').status, 'running')
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})


test('Monitor marks runs launched through run_external_agent and start_external_agent as matched to the session', () => {
  const temp = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-monitor-'))
  try {
    const authPrompt = 'Read seed.txt and reply SEED=ALPHA-7.'
    const codexPrompt = 'Use your subagent tool to spawn one subagent. Reply OK.'
    const antigravityDir = path.join(temp, '.gemini', 'antigravity-cli', 'brain', 'conv-tool-1')
    fs.mkdirSync(path.join(antigravityDir, '.system_generated', 'logs'), { recursive: true })
    fs.writeFileSync(
      path.join(antigravityDir, '.system_generated', 'logs', 'transcript.jsonl'),
      fs.readFileSync(path.join(fixtures, 'antigravity-ok.jsonl')),
    )
    const codexDir = path.join(temp, '.codex', 'sessions', '2026', '12', '15')
    fs.mkdirSync(codexDir, { recursive: true })
    fs.writeFileSync(
      path.join(codexDir, 'rollout-2026-12-15T02-50-00-11111111-2222-3333-4444-555555555555.jsonl'),
      fs.readFileSync(path.join(fixtures, 'codex-ok.jsonl')),
    )
    const sessionDir = path.join(temp, '.dsh', 'sessions', 'ws', 'session-tool-session')
    fs.mkdirSync(sessionDir, { recursive: true })
    const sessionEvents = [
      { type: 'tool/call', data: { name: 'run_external_agent', arguments: JSON.stringify({ agent: 'antigravity', prompt: authPrompt, model: 'gemini-4-neon', effort: 'high' }) } },
      { type: 'tool/call', data: { name: 'start_external_agent', arguments: JSON.stringify({ agent: 'codex', prompt: codexPrompt, model: 'm', effort: 'high' }) } },
    ].map(value => JSON.stringify(value)).join('\n')
    fs.writeFileSync(
      path.join(sessionDir, 'session.v4.jsonl.zstd'),
      zlib.zstdCompressSync(Buffer.from(sessionEvents)),
    )
    const monitor = new Monitor({ pollIntervalMs: 1000, lookbackHours: 24, maxRuns: 30, staleAfterMs: 3600000 }, { home: temp, now: () => Date.parse('2026-12-15T02:56:10Z') })
    monitor.poll()
    const snapshot = monitor.snapshot('tool-session')
    assert.equal(snapshot.session.promptCount, 2)
    assert.equal(snapshot.session.matchedCount, 2)
    assert.equal(snapshot.runs.length, 2)
    assert.equal(snapshot.runs.every(run => run.matched), true)
    const antigravityRun = snapshot.runs.find(run => run.harness === 'antigravity')
    assert.equal(antigravityRun.matchedTool, 'antigravity')
    const codexRun = snapshot.runs.find(run => run.harness === 'codex')
    assert.equal(codexRun.matchedTool, 'codex')
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('Monitor caches sessionCwd per session and re-reads when the session file changes or disappears', () => {
  const temp = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-monitor-'))
  try {
    const cwdA = path.join(temp, 'work-a')
    const cwdB = path.join(temp, 'work-b-longer-name')
    fs.mkdirSync(cwdA)
    fs.mkdirSync(cwdB)
    const sessionDir = path.join(temp, '.dsh', 'sessions', 'ws', 'session-s1')
    fs.mkdirSync(sessionDir, { recursive: true })
    const file = path.join(sessionDir, 'session.v4.jsonl.zstd')
    const writeSession = (cwd) => {
      fs.writeFileSync(file, zlib.zstdCompressSync(Buffer.from(JSON.stringify({ type: 'session', version: 4, id: 'session-s1', cwd }) + '\n')))
    }
    writeSession(cwdA)
    const monitor = new Monitor({ lookbackHours: 24 }, { home: temp })
    assert.equal(monitor.sessionCwd('s1'), cwdA)
    const first = monitor.sessionCwdCache.get('s1')
    assert.ok(first)
    assert.equal(first.file, file)
    assert.equal(first.cwd, cwdA)
    assert.equal(monitor.sessionCwd('s1'), cwdA)
    assert.equal(monitor.sessionCwdCache.get('s1'), first, 'unchanged session log reuses the cache entry')

    writeSession(cwdB)
    const future = new Date(Date.now() + 5000)
    fs.utimesSync(file, future, future)
    assert.equal(monitor.sessionCwd('s1'), cwdB, 'changed session log invalidates the cache')
    assert.equal(monitor.sessionCwdCache.get('s1').cwd, cwdB)

    fs.rmSync(file)
    assert.equal(monitor.sessionCwd('s1'), null, 'missing session log is not served from cache')
    assert.equal(monitor.sessionCwdCache.has('s1'), false)
    assert.equal(monitor.sessionCwd('bad id'), null)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('Monitor returns a global list when the session log is missing', () => {
  const temp = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-monitor-'))
  try {
    const codexDir = path.join(temp, '.codex', 'sessions', '2026', '12', '15')
    fs.mkdirSync(codexDir, { recursive: true })
    fs.writeFileSync(
      path.join(codexDir, 'rollout-2026-12-15T02-50-00-11111111-2222-3333-4444-555555555555.jsonl'),
      fs.readFileSync(path.join(fixtures, 'codex-ok.jsonl')),
    )
    const monitor = new Monitor({ lookbackHours: 24, maxRuns: 30, staleAfterMs: 3600000 }, { home: temp })
    monitor.poll()
    const snapshot = monitor.snapshot('missing-session')
    assert.equal(snapshot.session.logFound, false)
    assert.equal(snapshot.runs.length, 1)
    assert.equal(snapshot.runs[0].matched, false)
    assert.equal(snapshot.runs[0].harness, 'codex')
    const scoped = scopeSnapshotToSession(snapshot, 'missing-session')
    assert.deepEqual(scoped.runs, [])
    assert.equal(scoped.session.matchedCount, 0)
    assert.equal(scoped.totalRecent, 0)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('LineFramer handles byte-by-byte multibyte chunks, CRLF, empty lines, copies and reset', () => {
  const framer = new LineFramer()
  const bytes = Buffer.from('{"t":"中文🙂"}\r\n\n{"n":2}\n\r\n{"end":"é"}\n', 'utf8')
  const collected = []
  for (const byte of bytes) collected.push(...framer.push(Buffer.from([byte])))
  assert.deepEqual(collected, ['{"t":"中文🙂"}', '{"n":2}', '{"end":"é"}'])

  const multi = new LineFramer()
  assert.deepEqual(multi.push(Buffer.from('a\nb\npart')), ['a', 'b'])
  assert.deepEqual(multi.push(Buffer.from('ial\nc\n')), ['partial', 'c'])
  assert.deepEqual(multi.push(Buffer.from('tail\r\n')), ['tail'])

  const source = Buffer.from('hello')
  const copied = new LineFramer()
  assert.deepEqual(copied.push(source), [])
  source.write('HELLO')
  assert.deepEqual(copied.push(Buffer.from('\n')), ['hello'], 'a buffered partial line is copied away from the caller buffer')
  assert.deepEqual(copied.push(Buffer.alloc(0)), [])

  const blank = new LineFramer()
  assert.deepEqual(blank.push(Buffer.from('\n\r\n\n\r\n')), [])
  assert.deepEqual(blank.push(Buffer.from('ok\n')), ['ok'])

  const reset = new LineFramer()
  assert.deepEqual(reset.push(Buffer.from('stale-partial')), [])
  reset.reset()
  assert.deepEqual(reset.push(Buffer.from('fresh\n')), ['fresh'])
})

test('summarizeArgs truncates long values and handles non-object inputs', () => {
  const long = 'word '.repeat(100)
  const summary = summarizeArgs({ command: long, path: '"C:\\work\\a b.txt"' }, 60)
  assert.ok(summary.length <= 60)
  assert.ok(summary.endsWith('…'))
  assert.ok(summary.startsWith('command=word'))

  assert.equal(summarizeArgs({ file_path: '"/tmp/a"', count: 3 }, 140), 'file_path=/tmp/a count=3')
  assert.equal(summarizeArgs(null), '')
  assert.equal(summarizeArgs(undefined), '')
  assert.equal(summarizeArgs(42), '42')
  assert.equal(summarizeArgs('  a   b  '), 'a b')
  const custom = summarizeArgs({ a: 'x'.repeat(100), b: 'y' }, 20)
  assert.ok(custom.length <= 20)
  assert.ok(custom.endsWith('…'))
  const circular = {}
  circular.self = circular
  assert.match(summarizeArgs({ circular }, 80), /^circular=/)
})

test('CodexParser.view caches by version and status, invalidates on ingest/reset, and normalizes tools when done', () => {
  const parser = new CodexParser()
  const at = Date.parse('2026-12-17T12:00:00Z')
  const iso = ms => new Date(ms).toISOString()
  parser.ingest({ timestamp: iso(at), type: 'session_meta', payload: { id: 'thread-view', cwd: 'C:\\work' } })
  parser.ingest({ timestamp: iso(at), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Check cache behavior.' }] } })
  parser.ingest({ timestamp: iso(at + 100), type: 'response_item', payload: { type: 'function_call', name: 'exec_command', arguments: '{"cmd":"npm test"}', call_id: 'c1' } })
  parser.ingest({
    timestamp: iso(at + 100), type: 'event_msg',
    payload: {
      type: 'token_count',
      info: {
        total_token_usage: { input_tokens: 100, cached_input_tokens: 20, output_tokens: 10 },
        last_token_usage: { total_tokens: 600 },
        model_context_window: 1000,
      },
    },
  })

  const first = parser.view({ now: at + 200, staleAfterMs: 300000 })
  assert.equal(first.status, 'running')
  assert.equal(first.stepCount, 2)
  assert.equal(first.steps.at(-1).tools[0].status, 'running')
  assert.deepEqual(first.tokens, { input: 100, cacheRead: 20, output: 10, total: 130 })
  assert.deepEqual(first.context, { used: 600, window: 1000, percent: 60 })
  const cacheEntry = parser._viewCache
  assert.ok(cacheEntry && cacheEntry.view)
  const cacheView = cacheEntry.view
  assert.equal(first.steps, cacheView.steps, 'the first view exposes the cached steps array')
  const version = parser.version
  const cached = parser.view({ now: at + 300, staleAfterMs: 300000 })
  assert.equal(parser.version, version, 'a cached view does not bump the parser version')
  assert.equal(parser._viewCache, cacheEntry, 'cache hit keeps the stored view entry')
  assert.equal(cached.steps, cacheView.steps, 'cache hit reuses cached steps instead of rebuilding them')
  assert.equal(cached.steps.at(-1).tools[0], cacheView.steps.at(-1).tools[0], 'cache hit reuses cached tool objects')
  assert.deepEqual(cached, first)
  assert.notEqual(cached, cacheView, 'the returned wrapper is a fresh object')
  assert.notEqual(first.tokens, cacheView.tokens)
  assert.notEqual(cached.tokens, cacheView.tokens)
  assert.notEqual(first.context, cacheView.context)
  assert.notEqual(cached.context, cacheView.context)
  cached.tokens.total = 999
  cached.context.used = 12345
  cached.context.window = 1
  const afterMutation = parser.view({ now: at + 300, staleAfterMs: 300000 })
  assert.equal(parser._viewCache, cacheEntry)
  assert.equal(afterMutation.tokens.total, 130, 'mutating returned tokens does not affect the cache')
  assert.deepEqual(afterMutation.context, { used: 600, window: 1000, percent: 60 }, 'mutating returned context does not affect the cache')
  assert.deepEqual(cacheView.context, { used: 600, window: 1000, percent: 60 })
  assert.equal(first.tokens.total, 130)

  parser.ingest({ timestamp: iso(at + 1000), type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Working on it.' }] } })
  assert.equal(parser.version, version + 1)
  assert.equal(parser._viewCache, null, 'ingest invalidates the cached view')
  const afterIngest = parser.view({ now: at + 1100, staleAfterMs: 300000 })
  assert.notEqual(parser._viewCache, cacheEntry)
  assert.equal(afterIngest.stepCount, 3)
  assert.ok(afterIngest.steps.some(step => step.text === 'Working on it.'))
  assert.equal(afterIngest.status, 'running')
  assert.equal(afterIngest.summary, '')

  const rawTool = parser.steps.find(step => step.kind === 'tool_call').tools[0]
  assert.equal(rawTool.status, 'running')
  const stale = parser.view({ now: at + 1000 + 300001, staleAfterMs: 300000 })
  assert.equal(stale.status, 'done')
  assert.equal(stale.steps.find(step => step.kind === 'tool_call').tools[0].status, 'done')
  assert.equal(rawTool.status, 'running', 'normalization happens only in the view')
  assert.equal(stale.summary, 'Working on it.')
  const cachedStale = parser.view({ now: at + 1000 + 300001, staleAfterMs: 300000 })
  assert.deepEqual(cachedStale, stale)
  assert.equal(cachedStale.steps.find(step => step.kind === 'tool_call').tools[0].status, 'done')

  parser.ingest({ timestamp: iso(at + 2000), type: 'event_msg', payload: { type: 'task_started' } })
  assert.equal(parser.version, version + 2)
  const resumed = parser.view({ now: at + 2100, staleAfterMs: 300000 })
  assert.equal(resumed.status, 'running')
  assert.equal(resumed.summary, '')
  assert.equal(resumed.steps.find(step => step.kind === 'tool_call').tools[0].status, 'running')

  parser.reset()
  assert.equal(parser.steps.length, 0)
  assert.equal(parser.prompt, '')
  const resetView = parser.view({ now: at + 2200, staleAfterMs: 300000 })
  assert.equal(resetView.status, 'done')
  assert.equal(resetView.stepCount, 0)
  assert.equal(resetView.steps.length, 0)
  assert.equal(resetView.title, '')
  assert.equal(resetView.summary, '')
})

test('AntigravityParser.view caches by version and status, invalidates on ingest/reset, and normalizes tools when done', () => {
  const parser = new AntigravityParser()
  const at = Date.parse('2026-12-17T12:00:00Z')
  const iso = ms => new Date(ms).toISOString()
  parser.ingest({ source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: iso(at), content: '<USER_REQUEST>修复缓存。</USER_REQUEST>' })
  parser.ingest({
    source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: iso(at + 100), model: 'gemini-4-neon-high',
    content: 'checking', tool_calls: [{ name: 'read_file', args: { file_path: 'a.txt' } }],
    input_tokens: 100, cache_read_tokens: 20, output_tokens: 10,
  })
  const running = parser.view({ now: at + 200, staleAfterMs: 300000 })
  assert.equal(running.status, 'running')
  assert.equal(running.steps.find(step => step.kind === 'assistant').tools[0].status, 'running')
  assert.equal(running.steps.find(step => step.kind === 'assistant').tools[0].args, 'file_path=a.txt')
  assert.deepEqual(running.tokens, { input: 100, cacheRead: 20, output: 10, total: 130 })
  assert.deepEqual(running.context, { used: 130, window: null, percent: null })
  const cacheEntry = parser._viewCache
  assert.ok(cacheEntry && cacheEntry.view)
  const cacheView = cacheEntry.view
  assert.equal(running.steps, cacheView.steps, 'the first view exposes the cached steps array')
  const version = parser.version
  const cached = parser.view({ now: at + 300, staleAfterMs: 300000 })
  assert.equal(parser.version, version)
  assert.equal(parser._viewCache, cacheEntry, 'cache hit keeps the stored view entry')
  assert.equal(cached.steps, cacheView.steps, 'cache hit reuses cached steps instead of rebuilding them')
  const cachedTool = cacheView.steps.find(step => step.kind === 'assistant').tools[0]
  assert.equal(cached.steps.find(step => step.kind === 'assistant').tools[0], cachedTool, 'cache hit reuses cached tool objects')
  assert.deepEqual(cached, running)
  assert.notEqual(cached, cacheView, 'the returned wrapper is a fresh object')
  assert.notEqual(running.tokens, cacheView.tokens)
  assert.notEqual(cached.tokens, cacheView.tokens)
  assert.notEqual(running.context, cacheView.context)
  assert.notEqual(cached.context, cacheView.context)
  cached.tokens.total = 999
  cached.context.used = 12345
  const afterMutation = parser.view({ now: at + 300, staleAfterMs: 300000 })
  assert.equal(parser._viewCache, cacheEntry)
  assert.equal(afterMutation.tokens.total, 130, 'mutating returned tokens does not affect the cache')
  assert.deepEqual(afterMutation.context, { used: 130, window: null, percent: null }, 'mutating returned context does not affect the cache')
  assert.deepEqual(cacheView.context, { used: 130, window: null, percent: null })
  assert.equal(running.tokens.total, 130)

  const rawTool = parser.steps.find(step => step.kind === 'assistant').tools[0]
  assert.equal(rawTool.status, 'running')
  const done = parser.view({ now: at + 100 + 300001, staleAfterMs: 300000 })
  assert.equal(done.status, 'done')
  assert.equal(done.steps.find(step => step.kind === 'assistant').tools[0].status, 'done')
  assert.equal(rawTool.status, 'running', 'the raw running tool is not rewritten by view normalization')
  const cachedDone = parser.view({ now: at + 100 + 300001, staleAfterMs: 300000 })
  assert.deepEqual(cachedDone, done)
  assert.equal(cachedDone.steps.find(step => step.kind === 'assistant').tools[0].status, 'done')

  parser.ingest({ source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: iso(at + 1000), content: 'tool output' })
  assert.equal(parser.version, version + 1)
  assert.equal(parser._viewCache, null, 'ingest invalidates the cached view')
  const next = parser.view({ now: at + 1100, staleAfterMs: 300000 })
  assert.notEqual(parser._viewCache, cacheEntry)
  assert.equal(next.stepCount, 3)
  assert.equal(next.status, 'running')
  assert.ok(next.steps.some(step => step.text === 'tool output'))
  assert.notDeepEqual(next, done)

  parser.reset()
  assert.equal(parser.steps.length, 0)
  const resetView = parser.view({ now: at + 1200, staleAfterMs: 300000 })
  assert.equal(resetView.status, 'done')
  assert.equal(resetView.stepCount, 0)
  assert.equal(resetView.steps.length, 0)
  assert.equal(resetView.title, '')
})
