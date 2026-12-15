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

test('Prompt matching accepts exact, wrapped and prefix-equal prompts', () => {
  assert.equal(promptsMatch('Read seed.txt', 'Read seed.txt'), true)
  assert.equal(promptsMatch('please Read seed.txt now', 'Read seed.txt'), false)
  assert.equal(promptsMatch('Read \\seed.txt and reply with the contents of the file now', 'Read \\seed.txt and reply with the contents'), true)
  assert.equal(promptsMatch('abc', 'xyz'), false)
})

test('extractSessionPrompts reads object and string dispatch arguments including run_external_agent', () => {
  const jsonl = [
    { type: 'tool/ptc-dispatch', data: { name: 'subagent_antigravity', arguments: { prompt: 'alpha prompt', name: 'x' } } },
    { type: 'tool/call', data: { name: 'subagent_codex', arguments: JSON.stringify({ prompt: 'beta prompt' }) } },
    { type: 'tool/ptc-dispatch', data: { name: 'run_external_agent', arguments: { agent: 'antigravity', prompt: 'gamma prompt', model: 'gemini-4-neon' } } },
    { type: 'tool/call', data: { name: 'run_external_agent', arguments: JSON.stringify({ agent: 'codex', prompt: 'delta prompt' }) } },
    { type: 'tool/call', data: { name: 'run_external_agent', arguments: JSON.stringify({ name: 'codex', prompt: 'epsilon prompt' }) } },
    { type: 'tool/call', data: { name: 'run_external_agent', arguments: JSON.stringify({ agent: 'other', prompt: 'ignored' }) } },
    { type: 'tool/call', data: { name: 'run_external_agent', arguments: JSON.stringify({ agent: 'codex', prompt: '   ' }) } },
    { type: 'tool/call', data: { name: 'read', arguments: JSON.stringify({ prompt: 'ignored' }) } },
  ].map(value => JSON.stringify(value)).join('\n')
  assert.deepEqual(extractSessionPrompts(jsonl), [
    { tool: 'antigravity', prompt: 'alpha prompt' },
    { tool: 'codex', prompt: 'beta prompt' },
    { tool: 'antigravity', prompt: 'gamma prompt' },
    { tool: 'codex', prompt: 'delta prompt' },
    { tool: 'codex', prompt: 'epsilon prompt' },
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


test('Monitor marks a run launched through run_external_agent as matched to the session', () => {
  const temp = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-monitor-'))
  try {
    const authPrompt = 'Read seed.txt and reply SEED=ALPHA-7.'
    const transcriptDir = path.join(temp, '.gemini', 'antigravity-cli', 'brain', 'conv-tool-1')
    fs.mkdirSync(path.join(transcriptDir, '.system_generated', 'logs'), { recursive: true })
    fs.writeFileSync(
      path.join(transcriptDir, '.system_generated', 'logs', 'transcript.jsonl'),
      fs.readFileSync(path.join(fixtures, 'antigravity-ok.jsonl')),
    )
    const sessionDir = path.join(temp, '.dsh', 'sessions', 'ws', 'session-tool-session')
    fs.mkdirSync(sessionDir, { recursive: true })
    const sessionEvents = [
      { type: 'tool/call', data: { name: 'run_external_agent', arguments: JSON.stringify({ agent: 'antigravity', prompt: authPrompt, model: 'gemini-4-neon', effort: 'high' }) } },
    ].map(value => JSON.stringify(value)).join('\n')
    fs.writeFileSync(
      path.join(sessionDir, 'session.v4.jsonl.zstd'),
      zlib.zstdCompressSync(Buffer.from(sessionEvents)),
    )
    const monitor = new Monitor({ pollIntervalMs: 1000, lookbackHours: 24, maxRuns: 30, staleAfterMs: 3600000 }, { home: temp, now: () => Date.parse('2026-12-15T02:56:10Z') })
    monitor.poll()
    const snapshot = monitor.snapshot('tool-session')
    assert.equal(snapshot.session.promptCount, 1)
    assert.equal(snapshot.session.matchedCount, 1)
    assert.equal(snapshot.runs.length, 1)
    assert.equal(snapshot.runs[0].harness, 'antigravity')
    assert.equal(snapshot.runs[0].matched, true)
    assert.equal(snapshot.runs[0].matchedTool, 'antigravity')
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
