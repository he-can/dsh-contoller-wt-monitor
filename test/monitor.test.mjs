import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { Monitor, extractSessionPromptsFromBuffer, readZstdFirstLine } from '../lib/monitor.js'
import { mergeLauncherRuns } from '../lib/launcher.js'

const fixtures = path.join(import.meta.dirname, 'fixtures')

function tempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-monitor-test-'))
}

function setMtime(file, ms) {
  const time = new Date(ms)
  fs.utimesSync(file, time, time)
}

function iso(ms) {
  return new Date(ms).toISOString()
}

/** Build synthetic Codex rollout records controlled by the caller's clock. */
function codexJsonl({ id = '11111111-2222-3333-4444-555555555555', cwd = 'C:\\work', prompt = 'Run the tests.', base, finish = true } = {}) {
  const events = [
    { timestamp: iso(base), type: 'session_meta', payload: { id, cwd } },
    { timestamp: iso(base + 10), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: prompt }] } },
    { timestamp: iso(base + 100), type: 'response_item', payload: { type: 'function_call', name: 'exec_command', arguments: '{"cmd":"npm test"}', call_id: 'call-1' } },
  ]
  if (finish) {
    events.push(
      { timestamp: iso(base + 200), type: 'response_item', payload: { type: 'function_call_output', call_id: 'call-1', output: 'ok' } },
      { timestamp: iso(base + 300), type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'All tests passed.' }] } },
      { timestamp: iso(base + 300), type: 'event_msg', payload: { type: 'task_complete', last_agent_message: 'All tests passed.' } },
    )
  }
  return events.map(event => JSON.stringify(event)).join('\n') + '\n'
}

function writeCodexFile(home, { id = '11111111-2222-3333-4444-555555555555', dir = ['2026', '12', '17'], ...rest } = {}) {
  const target = path.join(home, '.codex', 'sessions', ...dir)
  fs.mkdirSync(target, { recursive: true })
  const file = path.join(target, `rollout-2026-12-17T00-00-00-${id}.jsonl`)
  fs.writeFileSync(file, codexJsonl({ id, ...rest }))
  if (rest.mtime !== undefined) setMtime(file, rest.mtime)
  return file
}

function writeAntigravityFile(home, name = 'conv-0001', fixture = 'antigravity-ok.jsonl', mtime) {
  const dir = path.join(home, '.gemini', 'antigravity-cli', 'brain', name, '.system_generated', 'logs')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'transcript.jsonl')
  fs.writeFileSync(file, fs.readFileSync(path.join(fixtures, fixture)))
  if (mtime !== undefined) setMtime(file, mtime)
  return file
}

function writeSessionLog(home, sessionId, content, { workspace = 'ws', mtime } = {}) {
  const dir = path.join(home, '.dsh', 'sessions', workspace, `session-${sessionId}`)
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'session.v4.jsonl.zstd')
  const text = Array.isArray(content) ? content.map(item => JSON.stringify(item)).join('\n') : content
  fs.writeFileSync(file, zlib.zstdCompressSync(Buffer.from(text)))
  if (mtime !== undefined) setMtime(file, mtime)
  return file
}

function dispatch(name, args) {
  return { type: 'tool/call', data: { name, arguments: JSON.stringify(args) } }
}

test('P0: scan discovers a Codex run living in an old date directory whose file mtime is current', () => {
  const home = tempHome()
  const now = Date.parse('2026-12-17T12:00:00Z')
  try {
    // Created four days earlier than "today"; with lookbackHours=24 the old directory prune skipped it.
    const file = writeCodexFile(home, {
      dir: ['2026', '12', '13'],
      base: now - 120000,
      mtime: now,
      finish: false,
    })
    const monitor = new Monitor({ lookbackHours: 24, maxRuns: 30, staleAfterMs: 300000 }, { home, now: () => now })

    monitor.scan(now)
    const entry = monitor.entries.get('codex:2026/12/13/' + path.basename(file))
    assert.ok(entry, 'old date directory is not pruned when its file is recent')

    monitor.poll()
    const snapshot = monitor.snapshot()
    assert.equal(snapshot.runs.length, 1)
    assert.equal(snapshot.runs[0].harness, 'codex')
    assert.equal(snapshot.runs[0].externalId, '11111111-2222-3333-4444-555555555555')
    assert.equal(snapshot.runs[0].title, 'Run the tests.')
    assert.equal(snapshot.runs[0].status, 'running')
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('Monitor.scan keeps tracked Codex entries and diagnoses unreadable directories', () => {
  const home = tempHome()
  const now = Date.parse('2026-12-17T12:00:00Z')
  const originalReaddir = Object.getOwnPropertyDescriptor(fs, 'readdirSync')
  try {
    const file = writeCodexFile(home, { base: now - 800, mtime: now - 200, finish: true })
    const monitor = new Monitor({ lookbackHours: 24, maxRuns: 30, staleAfterMs: 300000 }, { home, now: () => now })
    monitor.poll()
    const key = 'codex:' + path.relative(monitor.codexRoot, file).split(path.sep).join('/')
    const entry = monitor.entries.get(key)
    assert.ok(entry)

    let blocked = monitor.codexRoot
    Object.defineProperty(fs, 'readdirSync', {
      configurable: true,
      value: (directory, ...args) => {
        if (directory === blocked) {
          const error = new Error('EACCES: permission denied, scandir ' + directory)
          error.code = 'EACCES'
          throw error
        }
        return originalReaddir.value.call(fs, directory, ...args)
      },
    })
    try {
      monitor.scan(now + 1000)
      assert.equal(monitor.entries.get(key), entry, 'root read failure keeps tracked codex entries')
      assert.ok(monitor.diagnostics.some(message => message.startsWith('codex scan:') && message.includes('EACCES')))

      blocked = path.join(monitor.codexRoot, '2026')
      monitor.scan(now + 2000)
      assert.equal(monitor.entries.get(key), entry, 'subdirectory read failure keeps tracked codex entries')
      assert.ok(monitor.diagnostics.filter(message => message.startsWith('codex scan:')).length >= 2)
    } finally {
      Object.defineProperty(fs, 'readdirSync', originalReaddir)
    }

    const diagnosticsBeforeMissingRoot = monitor.diagnostics.filter(message => message.startsWith('codex scan:')).length
    fs.rmSync(monitor.codexRoot, { recursive: true, force: true })
    monitor.scan(now + 3000)
    assert.equal(monitor.entries.has(key), false, 'a missing codex root keeps the original empty-directory semantics')
    assert.equal(
      monitor.diagnostics.filter(message => message.startsWith('codex scan:')).length,
      diagnosticsBeforeMissingRoot,
      'a missing codex root is not diagnosed as a read error',
    )
  } finally {
    if (Object.getOwnPropertyDescriptor(fs, 'readdirSync')?.value !== originalReaddir.value) {
      Object.defineProperty(fs, 'readdirSync', originalReaddir)
    }
    fs.rmSync(home, { recursive: true, force: true })
  }
})

function writeRawSessionFile(home, sessionId, bytes) {
  const dir = path.join(home, '.dsh', 'sessions', 'ws', `session-${sessionId}`)
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'session.v4.jsonl.zstd')
  fs.writeFileSync(file, bytes)
  return file
}

test('readZstdFirstLine returns a first line spanning many compressed chunks and keeps sessionCwd attribution', () => {
  const home = tempHome()
  try {
    const work = path.join(home, 'work')
    fs.mkdirSync(work)
    const header = JSON.stringify({
      type: 'session', version: 4, id: 'session-chunked', cwd: work,
      padding: crypto.randomBytes(60000).toString('base64'),
    })
    const plain = header + '\n' + JSON.stringify({ type: 'event', payload: 'later'.repeat(2000) }) + '\n'
    const compressed = zlib.zstdCompressSync(Buffer.from(plain))
    assert.ok(compressed.length > 3 * 8192, 'fixture first line spans several compressed input chunks')
    const rawFile = path.join(home, 'chunked.zst')
    fs.writeFileSync(rawFile, compressed)
    assert.equal(readZstdFirstLine(rawFile), header)

    writeRawSessionFile(home, 'chunked', compressed)
    const monitor = new Monitor({ lookbackHours: 24 }, { home })
    assert.equal(monitor.sessionCwd('chunked'), work)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('readZstdFirstLine bounds zstd decompression calls for a large first line', () => {
  const home = tempHome()
  const originalDecode = Object.getOwnPropertyDescriptor(zlib, 'zstdDecompressSync')
  let calls = 0
  const sizes = []
  try {
    const work = path.join(home, 'work-bounded')
    fs.mkdirSync(work)
    const header = JSON.stringify({
      type: 'session', version: 4, id: 'session-bounded', cwd: work,
      padding: crypto.randomBytes(60000).toString('base64'),
    })
    const plain = header + '\n' + JSON.stringify({ type: 'event', payload: 'later'.repeat(2000) }) + '\n'
    const compressed = zlib.zstdCompressSync(Buffer.from(plain))
    assert.ok(compressed.length > 48 * 1024, 'fixture forces several read steps')
    const rawFile = path.join(home, 'bounded.zst')
    fs.writeFileSync(rawFile, compressed)

    Object.defineProperty(zlib, 'zstdDecompressSync', {
      configurable: true,
      value: (buffer, options) => {
        calls += 1
        sizes.push(buffer.length)
        return originalDecode.value(buffer, options)
      },
    })
    try {
      assert.equal(readZstdFirstLine(rawFile), header)
    } finally {
      Object.defineProperty(zlib, 'zstdDecompressSync', originalDecode)
    }
    assert.ok(calls <= 6, `expected at most 6 decompression calls, got ${calls}`)
    assert.ok(calls >= 2, 'the large first line spans several read steps')
    assert.equal(sizes[0], 8192)
    for (let i = 1; i < sizes.length; i += 1) {
      assert.ok(sizes[i] > sizes[i - 1], 'each read step grows the decoded prefix')
    }
  } finally {
    if (Object.getOwnPropertyDescriptor(zlib, 'zstdDecompressSync')?.value !== originalDecode.value) {
      Object.defineProperty(zlib, 'zstdDecompressSync', originalDecode)
    }
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('readZstdFirstLine returns the whole text when a valid frame has no newline', () => {
  const home = tempHome()
  try {
    const work = path.join(home, 'work-nonl')
    fs.mkdirSync(work)
    const header = JSON.stringify({ type: 'session', version: 4, id: 'session-nonl', cwd: work })
    const compressed = zlib.zstdCompressSync(Buffer.from(header))
    const rawFile = path.join(home, 'nonl.zst')
    fs.writeFileSync(rawFile, compressed)
    assert.equal(readZstdFirstLine(rawFile), header)

    writeRawSessionFile(home, 'nonl', compressed)
    const monitor = new Monitor({ lookbackHours: 24 }, { home })
    assert.equal(monitor.sessionCwd('nonl'), work)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('readZstdFirstLine uses the public zstd API rather than private stream internals', () => {
  const home = tempHome()
  const originalCreate = Object.getOwnPropertyDescriptor(zlib, 'createZstdDecompress')
  try {
    const work = path.join(home, 'work-private')
    fs.mkdirSync(work)
    const header = JSON.stringify({ type: 'session', version: 4, id: 'session-private', cwd: work })
    const compressed = zlib.zstdCompressSync(Buffer.from(header + '\n{"type":"later"}\n'))
    const rawFile = path.join(home, 'private.zst')
    fs.writeFileSync(rawFile, compressed)
    writeRawSessionFile(home, 'private', compressed)

    // The old implementation called createZstdDecompress()._processChunk; a half-line result there
    // silently broke JSON parsing. The public sync path must not touch that private surface.
    Object.defineProperty(zlib, 'createZstdDecompress', {
      configurable: true,
      value: () => ({
        _processChunk() { return Buffer.from('{"type":"session","cwd":"half-line-without-newline') },
        close() {},
      }),
    })
    assert.equal(readZstdFirstLine(rawFile), header)
    const monitor = new Monitor({ lookbackHours: 24 }, { home })
    assert.equal(monitor.sessionCwd('private'), work)
  } finally {
    Object.defineProperty(zlib, 'createZstdDecompress', originalCreate)
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('readZstdFirstLine rejects corrupt and truncated frames without returning half lines', () => {
  const home = tempHome()
  try {
    const work = path.join(home, 'work-bad')
    fs.mkdirSync(work)
    const header = JSON.stringify({
      type: 'session', version: 4, id: 'session-bad', cwd: work,
      padding: crypto.randomBytes(40000).toString('base64'),
    })
    const compressed = zlib.zstdCompressSync(Buffer.from(header + '\n{"type":"later"}\n'))
    assert.ok(compressed.length > 32768)

    const corruptBytes = Buffer.from(compressed)
    corruptBytes[0] ^= 0xff
    const corruptFile = writeRawSessionFile(home, 'corrupt', corruptBytes)
    assert.throws(() => readZstdFirstLine(corruptFile))

    const truncatedBytes = compressed.subarray(0, Math.floor(compressed.length / 2))
    const truncatedFile = writeRawSessionFile(home, 'truncated', truncatedBytes)
    assert.throws(() => readZstdFirstLine(truncatedFile))

    const monitor = new Monitor({ lookbackHours: 24 }, { home })
    assert.equal(monitor.sessionCwd('corrupt'), null)
    assert.equal(monitor.sessionCwd('truncated'), null)
    assert.equal(monitor.sessionCwdCache.has('corrupt'), false)
    assert.equal(monitor.sessionCwdCache.has('truncated'), false)
    assert.ok(monitor.diagnostics.some(message => message.startsWith('session cwd:')))
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('extractSessionPromptsFromBuffer handles UTF-8 needles, dispatch tools, invalid lines and a missing trailing newline', () => {
  assert.deepEqual(extractSessionPromptsFromBuffer(null), [])
  assert.deepEqual(extractSessionPromptsFromBuffer('not a buffer'), [])
  assert.deepEqual(extractSessionPromptsFromBuffer(Buffer.alloc(0)), [])

  const lines = [
    '前言包含 subagent_ 但不是 JSON 行',
    JSON.stringify({ type: 'message', role: 'assistant', content: '提到 subagent_antigravity 和 run_external_agent 的普通文本' }),
    JSON.stringify({ type: 'tool/call', data: { name: 'subagent_antigravity', arguments: { prompt: '中文提示一：修复缓存。' } } }),
    JSON.stringify({ type: 'tool/ptc-dispatch', data: { name: 'subagent_codex', arguments: JSON.stringify({ prompt: 'beta "quoted" 提示' }) } }),
    JSON.stringify({ type: 'tool/call', data: { name: 'run_external_agent', arguments: JSON.stringify({ agent: 'codex', prompt: 'run codex 中文' }) } }),
    JSON.stringify({ type: 'tool/ptc-dispatch', data: { name: 'start_external_agent', arguments: { agent: 'antigravity', prompt: 'start agy 中文' } } }),
    JSON.stringify({ type: 'tool/call', data: { name: 'run_external_agent', arguments: { agent: 'other', prompt: 'ignored agent' } } }),
    JSON.stringify({ type: 'tool/call', data: { name: 'subagent_codex', arguments: { prompt: '   ' } } }),
    JSON.stringify({ type: 'tool/call', data: { name: 'read_file', arguments: { prompt: 'ignored tool' } } }),
    JSON.stringify({ type: 'tool/call', data: { name: 'subagent_codex', arguments: '{broken json' } }),
    '{"type":"tool/call","data":{"name":"subagent_antigravity","arguments":{"prompt":"incomplete',
  ]
  const tail = JSON.stringify({ type: 'tool/call', data: { name: 'subagent_codex', arguments: { prompt: '尾部无换行提示' } } })
  const buffer = Buffer.from(lines.join('\n') + '\n' + tail, 'utf8')
  assert.deepEqual(extractSessionPromptsFromBuffer(buffer), [
    { tool: 'antigravity', prompt: '中文提示一：修复缓存。' },
    { tool: 'codex', prompt: 'beta "quoted" 提示' },
    { tool: 'codex', prompt: 'run codex 中文' },
    { tool: 'antigravity', prompt: 'start agy 中文' },
    { tool: 'codex', prompt: '尾部无换行提示' },
  ])
})

test('promptsForSession honors its TTL, reloads on mtime change and caches misses until the miss TTL expires', () => {
  const home = tempHome()
  const t0 = Date.parse('2026-12-17T10:00:00Z')
  try {
    const firstPrompt = '第一个外部任务：检查日志解析。'
    const file = writeSessionLog(home, 'ttl1', [dispatch('subagent_antigravity', { prompt: firstPrompt })], { mtime: t0 })
    const monitor = new Monitor({ lookbackHours: 24 }, { home })

    const first = monitor.promptsForSession('ttl1', t0)
    assert.equal(first.found, true)
    assert.equal(first.version, 1)
    assert.deepEqual(first.prompts, [{ tool: 'antigravity', prompt: firstPrompt }])
    assert.deepEqual(first.normalized, [{ tool: 'antigravity', normalized: firstPrompt }])

    const secondPrompt = '第二个任务：\n   重新加载 mtime 变化。'
    fs.writeFileSync(file, zlib.zstdCompressSync(Buffer.from([
      dispatch('subagent_codex', { prompt: secondPrompt }),
      dispatch('subagent_antigravity', { prompt: firstPrompt }),
    ].map(JSON.stringify).join('\n'))))
    setMtime(file, t0 + 500)

    const withinTtl = monitor.promptsForSession('ttl1', t0 + 9999)
    assert.equal(withinTtl.version, 1, 'changes inside the TTL are not re-read')
    assert.deepEqual(withinTtl.prompts, first.prompts)

    const reloaded = monitor.promptsForSession('ttl1', t0 + 10000)
    assert.equal(reloaded.found, true)
    assert.equal(reloaded.version, 2)
    assert.deepEqual(reloaded.prompts, [
      { tool: 'codex', prompt: secondPrompt },
      { tool: 'antigravity', prompt: firstPrompt },
    ])
    assert.deepEqual(reloaded.normalized, [
      { tool: 'codex', normalized: '第二个任务： 重新加载 mtime 变化。' },
      { tool: 'antigravity', normalized: firstPrompt },
    ])

    const unchanged = monitor.promptsForSession('ttl1', t0 + 20000)
    assert.equal(unchanged.version, 2, 'TTL expiry alone does not bump the version')
    assert.deepEqual(unchanged.prompts, reloaded.prompts)
    assert.equal(monitor.sessionCache.get('ttl1').readAt, t0 + 20000)

    const miss0 = monitor.promptsForSession('missing-one', t0)
    assert.deepEqual(miss0, { found: false, prompts: [], normalized: [], version: 0 })
    assert.equal(monitor.sessionMissCache.get('missing-one'), t0)
    writeSessionLog(home, 'missing-one', [dispatch('subagent_codex', { prompt: '稍后出现的外部任务' })], { mtime: t0 })
    const miss1 = monitor.promptsForSession('missing-one', t0 + 1999)
    assert.equal(miss1.found, false, 'miss cache suppresses lookups until its TTL expires')
    assert.equal(monitor.sessionFileCache.has('missing-one'), false)

    const found = monitor.promptsForSession('missing-one', t0 + 2000)
    assert.equal(found.found, true)
    assert.equal(found.version, 1)
    assert.deepEqual(found.prompts, [{ tool: 'codex', prompt: '稍后出现的外部任务' }])
    assert.equal(monitor.sessionMissCache.has('missing-one'), false)
    assert.deepEqual(monitor.promptsForSession('bad id', t0), { found: false, prompts: [], normalized: [], version: 0 })
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

function countViews(monitor) {
  let calls = 0
  const original = monitor.viewOf.bind(monitor)
  monitor.viewOf = (entry, now) => {
    calls += 1
    return original(entry, now)
  }
  return () => calls
}

test('Monitor.snapshot caches unchanged views, refreshes poll fields and isolates returned runs', () => {
  const home = tempHome()
  const clock = { now: Date.parse('2026-12-17T12:00:00Z') }
  try {
    const base = clock.now - 600
    writeCodexFile(home, { base, mtime: clock.now, finish: false })
    const monitor = new Monitor(
      { pollIntervalMs: 1000, lookbackHours: 24, maxRuns: 30, staleAfterMs: 300000 },
      { home, now: () => clock.now },
    )
    const views = countViews(monitor)
    monitor.poll()
    const first = monitor.snapshot()
    assert.equal(views(), 1)
    assert.equal(first.generatedAt, clock.now)
    assert.equal(first.poll.pollCount, 1)
    assert.equal(first.poll.lastPollAt, clock.now)
    assert.equal(first.runs.length, 1)
    assert.equal(first.runs[0].status, 'running')
    assert.equal(first.runs[0].title, 'Run the tests.')

    clock.now += 1000
    monitor.poll()
    const revisionAfterPoll = monitor.revision
    const second = monitor.snapshot()
    assert.equal(views(), 1, 'unchanged monitor revision and session attribution hit the cache')
    assert.equal(monitor.revision, revisionAfterPoll, 'polling without changes does not invalidate snapshots')
    assert.equal(second.generatedAt, clock.now)
    assert.equal(second.poll.pollCount, 2)
    assert.equal(second.poll.lastPollAt, clock.now)
    assert.deepEqual(second.runs, first.runs)

    second.runs[0].matched = true
    second.runs[0].status = 'failed'
    second.runs[0].title = 'mutated'
    second.diagnostics.push('mutated')
    second.runs.push({ key: 'fake' })
    const third = monitor.snapshot()
    assert.equal(views(), 1)
    assert.equal(third.runs.length, 1)
    assert.equal(third.runs[0].matched, false)
    assert.equal(third.runs[0].status, 'running')
    assert.equal(third.runs[0].title, 'Run the tests.')
    assert.deepEqual(third.diagnostics, [])
    assert.notEqual(third.runs[0], second.runs[0])
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('Monitor.snapshot invalidates when a log is appended and when the stale deadline passes', () => {
  const home = tempHome()
  const clock = { now: Date.parse('2026-12-17T12:00:00Z') }
  try {
    const base = clock.now - 1000
    const file = writeCodexFile(home, { base, mtime: base + 100, finish: false })
    const monitor = new Monitor(
      { pollIntervalMs: 1000, lookbackHours: 24, maxRuns: 30, staleAfterMs: 30000 },
      { home, now: () => clock.now },
    )
    const views = countViews(monitor)
    monitor.poll()
    const before = monitor.snapshot()
    assert.equal(views(), 1)
    assert.equal(before.runs[0].status, 'running')
    assert.equal(before.runs[0].stepCount, 2)

    clock.now += 1000
    const appended = [
      { timestamp: iso(clock.now - 100), type: 'response_item', payload: { type: 'function_call_output', call_id: 'call-1', output: 'ok' } },
      { timestamp: iso(clock.now - 90), type: 'event_msg', payload: { type: 'task_complete', last_agent_message: 'Finished tests.' } },
    ].map(JSON.stringify).join('\n') + '\n'
    fs.appendFileSync(file, appended)
    setMtime(file, clock.now)
    monitor.poll()
    const afterAppend = monitor.snapshot()
    assert.equal(views(), 2, 'appending log lines invalidates the snapshot cache')
    assert.equal(afterAppend.runs[0].status, 'done')
    assert.equal(afterAppend.runs[0].summary, 'Finished tests.')
    assert.ok(afterAppend.runs[0].stepCount > before.runs[0].stepCount)

    // Without any file change, a still-running view expires at lastAt + staleAfterMs.
    const home2 = tempHome()
    try {
      const base2 = clock.now - 1000
      writeCodexFile(home2, { base: base2, mtime: base2 + 100, finish: false })
      const clock2 = { now: clock.now }
      const monitor2 = new Monitor(
        { pollIntervalMs: 1000, lookbackHours: 24, maxRuns: 30, staleAfterMs: 30000 },
        { home: home2, now: () => clock2.now },
      )
      const views2 = countViews(monitor2)
      monitor2.poll()
      const running = monitor2.snapshot()
      assert.equal(views2(), 1)
      assert.equal(running.runs[0].status, 'running')
      assert.equal(running.runs[0].steps.find(step => step.kind === 'tool_call').tools[0].status, 'running')
      const staleExpiry = base2 + 100 + 30000
      assert.equal(running.runs[0].updatedAt, base2 + 100)
      clock2.now = staleExpiry
      const atBoundary = monitor2.snapshot()
      assert.equal(views2(), 1, 'cache remains valid through the stale boundary instant')
      assert.equal(atBoundary.runs[0].status, 'running')
      clock2.now = staleExpiry + 1
      const stale = monitor2.snapshot()
      assert.equal(views2(), 2, 'passing the stale deadline invalidates the cache')
      assert.equal(stale.runs[0].status, 'done')
      assert.equal(stale.runs[0].steps.find(step => step.kind === 'tool_call').tools[0].status, 'done')
    } finally {
      fs.rmSync(home2, { recursive: true, force: true })
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('Monitor.snapshot invalidates when lookback expires, entries change or session prompt attribution changes', () => {
  const home = tempHome()
  const clock = { now: Date.parse('2026-12-17T12:00:00Z') }
  try {
    const base = clock.now - 500
    writeCodexFile(home, { base, mtime: base + 300, finish: true })
    const monitor = new Monitor(
      { pollIntervalMs: 1000, lookbackHours: 1, maxRuns: 30, staleAfterMs: 300000 },
      { home, now: () => clock.now },
    )
    const views = countViews(monitor)
    monitor.poll()
    const first = monitor.snapshot()
    assert.equal(views(), 1)
    assert.equal(first.runs.length, 1)
    assert.equal(first.runs[0].updatedAt, base + 300)
    const expiry = base + 300 + 3600000
    clock.now = expiry
    const atBoundary = monitor.snapshot()
    assert.equal(views(), 1, 'entry is cached at the exact lookback boundary')
    assert.equal(atBoundary.runs.length, 1)
    clock.now = expiry + 1
    const expired = monitor.snapshot()
    assert.equal(views(), 2, 'lookback expiry invalidates the cache')
    assert.deepEqual(expired.runs, [])
    assert.equal(expired.totalRecent, 0)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }

  const home2 = tempHome()
  const fixed = Date.parse('2026-12-17T12:00:00Z')
  try {
    const file = writeCodexFile(home2, { base: fixed - 1500, mtime: fixed - 1000, finish: true })
    const monitor = new Monitor({ pollIntervalMs: 1000, lookbackHours: 24, maxRuns: 30, staleAfterMs: 300000 }, { home: home2, now: () => fixed })
    const views = countViews(monitor)
    monitor.poll()
    const one = monitor.snapshot()
    assert.equal(views(), 1)
    assert.equal(one.runs.length, 1)

    writeAntigravityFile(home2, 'conv-added', 'antigravity-ok.jsonl', fixed)
    monitor.scan(fixed)
    monitor.poll()
    const two = monitor.snapshot()
    assert.equal(views(), 3, 'a newly discovered entry invalidates the cache and is viewed alongside the first')
    assert.equal(two.runs.length, 2)
    assert.ok(two.runs.some(run => run.key === 'antigravity:conv-added'))

    fs.rmSync(file)
    monitor.scan(fixed)
    monitor.poll()
    const three = monitor.snapshot()
    assert.equal(views(), 4, 'a removed entry invalidates the cache')
    assert.equal(three.runs.length, 1)
    assert.equal(three.runs[0].key, 'antigravity:conv-added')
    assert.equal(three.totalRecent, 1)
  } finally {
    fs.rmSync(home2, { recursive: true, force: true })
  }

  const home3 = tempHome()
  const start = Date.parse('2026-12-17T12:00:00Z')
  try {
    const prompt = 'Investigate the cache invalidation behavior in detail.'
    writeCodexFile(home3, { prompt, base: start - 800, mtime: start - 200, finish: true })
    const sessionFile = writeSessionLog(home3, 'prompt-version', [
      dispatch('subagent_antigravity', { prompt: 'Totally unrelated prompt for the first attribution pass.' }),
    ], { mtime: start })
    const clock = { now: start }
    const monitor = new Monitor({ pollIntervalMs: 1000, lookbackHours: 24, maxRuns: 30, staleAfterMs: 300000 }, { home: home3, now: () => clock.now })
    const views = countViews(monitor)
    monitor.poll()
    const unmatched = monitor.snapshot('prompt-version')
    assert.equal(views(), 1)
    assert.equal(unmatched.session.logFound, true)
    assert.equal(unmatched.session.promptCount, 1)
    assert.equal(unmatched.session.matchedCount, 0)
    assert.equal(unmatched.runs[0].matched, false)

    writeSessionLog(home3, 'prompt-version', [dispatch('subagent_codex', { prompt })], { mtime: start + 500 })
    const withinTtl = monitor.snapshot('prompt-version')
    assert.equal(views(), 1, 'prompt file changes within the TTL keep the cached attribution')
    assert.equal(withinTtl.runs[0].matched, false)

    clock.now = start + 10000
    const attributed = monitor.snapshot('prompt-version')
    assert.equal(views(), 2, 'a new session prompt version invalidates the cache')
    assert.equal(attributed.session.promptCount, 1)
    assert.equal(attributed.session.matchedCount, 1)
    assert.equal(attributed.runs[0].matched, true)
    assert.equal(attributed.runs[0].matchedTool, 'codex')
    assert.ok(sessionFile)
  } finally {
    fs.rmSync(home3, { recursive: true, force: true })
  }
})

test('Monitor bounds the brain skip cache and drops deleted directories', () => {
  const home = tempHome()
  const now = Date.parse('2026-12-17T12:00:00Z')
  try {
    const root = path.join(home, '.gemini', 'antigravity-cli', 'brain')
    const stale = path.join(root, 'conv-stale')
    fs.mkdirSync(stale, { recursive: true })
    const monitor = new Monitor({ lookbackHours: 24 }, { home, now: () => now })
    monitor.scan(now)
    assert.equal(monitor.brainSkipCache.get('conv-stale'), now)

    fs.rmSync(stale, { recursive: true, force: true })
    monitor.scan(now + 1000)
    assert.equal(monitor.brainSkipCache.has('conv-stale'), false, 'directories removed from disk are pruned')

    for (let i = 0; i < 300; i += 1) {
      fs.mkdirSync(path.join(root, `conv-${String(i).padStart(3, '0')}`))
    }
    monitor.scan(now + 2000)
    assert.ok(monitor.brainSkipCache.size > 0)
    assert.ok(monitor.brainSkipCache.size <= 256, `skip cache is bounded: ${monitor.brainSkipCache.size}`)

    fs.rmSync(root, { recursive: true, force: true })
    monitor.scan(now + 3000)
    assert.equal(monitor.brainSkipCache.size, 0, 'a missing brain root clears stale skip entries')
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('Monitor.brainSkipCache refresh moves entries to the newest eviction position', () => {
  const home = tempHome()
  const t0 = Date.parse('2026-12-17T12:00:00Z')
  try {
    const root = path.join(home, '.gemini', 'antigravity-cli', 'brain')
    fs.mkdirSync(root, { recursive: true })
    for (let i = 0; i < 256; i += 1) {
      fs.mkdirSync(path.join(root, `conv-${String(i).padStart(3, '0')}`))
    }
    const monitor = new Monitor({ lookbackHours: 24 }, { home, now: () => t0 })
    monitor.scan(t0)
    assert.equal(monitor.brainSkipCache.size, 256)
    const keysBefore = [...monitor.brainSkipCache.keys()]
    const refreshed = keysBefore[0]
    const evicted = keysBefore[1]
    for (const key of keysBefore.slice(1)) monitor.brainSkipCache.set(key, t0 + 10000)
    monitor.brainSkipCache.set(refreshed, t0)
    assert.equal([...monitor.brainSkipCache.keys()][0], refreshed)

    fs.mkdirSync(path.join(root, 'conv-new'))
    monitor.scan(t0 + 61000)
    assert.equal(monitor.brainSkipCache.size, 256)
    assert.equal(monitor.brainSkipCache.get('conv-new'), t0 + 61000)
    assert.equal(monitor.brainSkipCache.has(refreshed), true, 'the refreshed entry survives eviction')
    assert.equal(monitor.brainSkipCache.get(refreshed), t0 + 61000)
    assert.equal(monitor.brainSkipCache.has(evicted), false, 'the genuinely oldest entry is evicted')
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('Launcher merges into cached monitor snapshots without mutating shared read-only steps', () => {
  const home = tempHome()
  const now = Date.parse('2026-12-17T12:00:00Z')
  try {
    writeCodexFile(home, { prompt: 'Keep nested views read-only.', base: now - 800, mtime: now - 200, finish: true })
    const monitor = new Monitor({ lookbackHours: 24, maxRuns: 30, staleAfterMs: 300000 }, { home, now: () => now })
    monitor.poll()
    const first = monitor.snapshot()
    const snapshotBefore = JSON.stringify(first.runs)
    const stepsRef = first.runs[0].steps
    const launch = {
      id: 'l1', key: 'launch:l1', sessionId: 'sess', harness: 'codex', model: 'm', modelFamily: 'm', effort: 'high',
      prompt: 'Keep nested views read-only.', status: 'running', externalId: '', startedAt: now - 500, updatedAt: now,
      errorCode: '', error: '', context: { used: 10, window: 100, percent: 10 },
    }
    const merged = mergeLauncherRuns(first, [launch], 'sess', now, { stallWarnAfterMs: 300000, loopWarnRepeats: 5 })
    assert.equal(merged.runs.length, 1)
    assert.equal(merged.runs[0].launched, true)
    assert.equal(merged.runs[0].steps, stepsRef, 'cache-hit snapshots keep nested steps read-only shared arrays')
    const second = monitor.snapshot()
    assert.equal(second.runs.length, 1)
    assert.equal(JSON.stringify(second.runs), snapshotBefore, 'merging does not mutate cached step or tool objects')
    assert.equal(monitor.diagnostics.length, 0)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})
