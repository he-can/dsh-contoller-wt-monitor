import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { codexAutoCompactArgs, codexSubagentArgs, runCodex } from '../lib/codex.js'
import { acpContextFromNotification, composeAntigravityPrompt, runAntigravity } from '../lib/acp.js'
import { extractAntigravityPrompt } from '../lib/parser.js'
import { Launcher } from '../lib/launcher.js'
import { SUBAGENT_DEFAULTS } from '../lib/defaults.js'

const tempDir = () => fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-subagents-'))
const fakeCodex = path.join(import.meta.dirname, '..', 'test-fixtures', 'fake-codex.mjs')
const fakeAcp = path.join(import.meta.dirname, '..', 'test-fixtures', 'fake-acp.mjs')

test('codexSubagentArgs maps the user policy to per-launch config overrides', () => {
  assert.deepEqual(codexSubagentArgs({ allowSubagents: true, maxDepth: 2, maxConcurrent: 5 }), [
    '-c', 'features.multi_agent=true',
    '-c', 'features.multi_agent_v2=false',
    '-c', 'agents.enabled=true',
    '-c', 'agents.max_depth=2',
    '-c', 'agents.max_concurrent_threads_per_session=5',
  ])
  assert.deepEqual(codexSubagentArgs({ allowSubagents: false, maxDepth: 2, maxConcurrent: 5 }), [
    '-c', 'features.multi_agent=false',
    '-c', 'features.multi_agent_v2=false',
    '-c', 'agents.enabled=false',
  ])
  assert.deepEqual(codexSubagentArgs(undefined), codexSubagentArgs(SUBAGENT_DEFAULTS))
  assert.ok(codexSubagentArgs(SUBAGENT_DEFAULTS).includes('agents.max_depth=1'))
  assert.ok(codexSubagentArgs(SUBAGENT_DEFAULTS).includes('agents.max_concurrent_threads_per_session=4'))
})

test('composeAntigravityPrompt prepends the subagent policy and keeps the original prompt', () => {
  const disabled = composeAntigravityPrompt('Fix the bug', { allowSubagents: false, maxDepth: 3, maxConcurrent: 4 })
  assert.match(disabled, /^\[Subagent policy set by the user/)
  assert.match(disabled, /Do not start, invoke, delegate to, or define any subagents\./)
  assert.ok(disabled.endsWith('\n\nFix the bug'))
  assert.equal(disabled.includes('Maximum nesting depth'), false)
  const direct = composeAntigravityPrompt('Task', { allowSubagents: true, maxDepth: 1, maxConcurrent: 4 })
  assert.match(direct, /Maximum nesting depth below you: 1 level\(s\)/)
  assert.match(direct, /they must not start further subagents/)
  assert.match(direct, /At most 4 subagent\(s\)/)
  const zero = composeAntigravityPrompt('Task', { allowSubagents: true, maxDepth: 0, maxConcurrent: 2 })
  assert.match(zero, /Maximum nesting depth: 0\. Do not start any subagents/)
  const deep = composeAntigravityPrompt('Task', { allowSubagents: true, maxDepth: 3, maxConcurrent: 2 })
  assert.match(deep, /Maximum nesting depth below you: 3 level\(s\)/)
  assert.match(deep, /deepest allowed level must not start further subagents/)
  assert.equal(extractAntigravityPrompt('<USER_REQUEST>\n' + disabled + '\n</USER_REQUEST>'), 'Fix the bug')
  assert.equal(extractAntigravityPrompt('<USER_REQUEST>\n' + direct + '\n</USER_REQUEST>'), 'Task')
  assert.equal(extractAntigravityPrompt('<USER_REQUEST>Plain task</USER_REQUEST>'), 'Plain task')
})

test('runCodex passes the subagent config overrides to the app-server process', async () => {
  const temp = tempDir()
  const argsFile = path.join(temp, 'args.json')
  const previous = process.env.FAKE_CODEX_ARGS_FILE
  process.env.FAKE_CODEX_ARGS_FILE = argsFile
  try {
    const blocked = await runCodex({
      command: fakeCodex, cwd: temp, model: 'm', effort: 'low', prompt: 'hi',
      permission: 'readonly', subagents: { allowSubagents: false, maxDepth: 2, maxConcurrent: 3 }, timeoutMs: 10000,
    })
    assert.equal(blocked.status, 'completed')
    assert.equal(blocked.finalText, 'FAKE CODEX OK')
    const blockedArgs = JSON.parse(fs.readFileSync(argsFile, 'utf8'))
    assert.deepEqual(blockedArgs.slice(0, 2), ['app-server', '--stdio'])
    assert.ok(blockedArgs.includes('features.multi_agent=false'))
    assert.ok(blockedArgs.includes('features.multi_agent_v2=false'))
    assert.ok(blockedArgs.includes('agents.enabled=false'))
    assert.equal(blockedArgs.some(arg => arg.startsWith('agents.max_depth=')), false)

    await runCodex({
      command: fakeCodex, cwd: temp, model: 'm', effort: 'low', prompt: 'hi',
      permission: 'readonly', subagents: { allowSubagents: true, maxDepth: 3, maxConcurrent: 6 }, timeoutMs: 10000,
    })
    const allowedArgs = JSON.parse(fs.readFileSync(argsFile, 'utf8'))
    assert.ok(allowedArgs.includes('agents.max_depth=3'))
    assert.ok(allowedArgs.includes('agents.max_concurrent_threads_per_session=6'))
    assert.ok(allowedArgs.includes('features.multi_agent=true'))
    assert.equal(allowedArgs.includes('features.multi_agent=false'), false)
  } finally {
    if (previous === undefined) delete process.env.FAKE_CODEX_ARGS_FILE
    else process.env.FAKE_CODEX_ARGS_FILE = previous
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('codexAutoCompactArgs adds the native auto-compaction limit only for a positive threshold', () => {
  assert.deepEqual(codexAutoCompactArgs(320000), ['-c', 'model_auto_compact_token_limit=320000'])
  assert.deepEqual(codexAutoCompactArgs(123456.6), ['-c', 'model_auto_compact_token_limit=123457'])
  assert.deepEqual(codexAutoCompactArgs(0), [])
  assert.deepEqual(codexAutoCompactArgs(-1), [])
  assert.deepEqual(codexAutoCompactArgs(undefined), [])
  assert.deepEqual(codexAutoCompactArgs('nope'), [])
})

test('acpContextFromNotification maps usage_update notifications and ignores invalid values', () => {
  assert.deepEqual(acpContextFromNotification('session/update', {
    sessionId: 's', update: { sessionUpdate: 'usage_update', used: 35483, size: 1048576 },
  }), { used: 35483, window: 1048576, percent: 3 })
  assert.deepEqual(acpContextFromNotification('session/update', {
    sessionId: 's', update: { sessionUpdate: 'usage_update', used: 0, size: 1048576 },
  }), { used: 0, window: 1048576, percent: 0 })
  assert.deepEqual(acpContextFromNotification('session/update', {
    sessionId: 's', update: { sessionUpdate: 'usage_update', used: 123, size: 'bad' },
  }), { used: 123, window: null, percent: null })
  assert.equal(acpContextFromNotification('session/update', {
    sessionId: 's', update: { sessionUpdate: 'usage_update', used: -1, size: -5 },
  }), null)
  assert.equal(acpContextFromNotification('session/update', {
    sessionId: 's', update: { sessionUpdate: 'usage_update', used: 'x', size: Number.NaN },
  }), null)
  assert.equal(acpContextFromNotification('session/update', {
    sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', used: 1, size: 2 },
  }), null)
  assert.equal(acpContextFromNotification('other/method', { update: { sessionUpdate: 'usage_update', used: 1, size: 2 } }), null)
})

test('runCodex passes the auto-compaction threshold as app-server config overrides', async () => {
  const temp = tempDir()
  const argsFile = path.join(temp, 'args.json')
  const previous = process.env.FAKE_CODEX_ARGS_FILE
  process.env.FAKE_CODEX_ARGS_FILE = argsFile
  try {
    const base = {
      command: fakeCodex, cwd: temp, model: 'm', effort: 'low', prompt: 'hi',
      permission: 'readonly', subagents: { allowSubagents: true, maxDepth: 1, maxConcurrent: 4 }, timeoutMs: 10000,
    }
    await runCodex({ ...base, autoCompactThresholdTokens: 320000 })
    let args = JSON.parse(fs.readFileSync(argsFile, 'utf8'))
    const index = args.indexOf('model_auto_compact_token_limit=320000')
    assert.ok(index > 0, 'auto-compaction limit is passed')
    assert.equal(args[index - 1], '-c')

    await runCodex({ ...base, autoCompactThresholdTokens: 0 })
    args = JSON.parse(fs.readFileSync(argsFile, 'utf8'))
    assert.equal(args.some(arg => arg.includes('model_auto_compact_token_limit')), false, '0 disables the override')

    await runCodex({ ...base })
    args = JSON.parse(fs.readFileSync(argsFile, 'utf8'))
    assert.equal(args.some(arg => arg.includes('model_auto_compact_token_limit')), false, 'omitted threshold adds no override')
  } finally {
    if (previous === undefined) delete process.env.FAKE_CODEX_ARGS_FILE
    else process.env.FAKE_CODEX_ARGS_FILE = previous
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('runAntigravity collects usage_update context and sets the auto-compaction environment override', async () => {
  const temp = tempDir()
  const envFile = path.join(temp, 'env.json')
  const previousEnvFile = process.env.FAKE_ACP_ENV_FILE
  const previousOverride = process.env.AGY_CLI_AUTO_COMPACT_OVERRIDE
  delete process.env.AGY_CLI_AUTO_COMPACT_OVERRIDE
  process.env.FAKE_ACP_ENV_FILE = envFile
  try {
    const contexts = []
    const base = {
      command: fakeAcp, cwd: temp, model: 'gemini-4-hydrogen', effort: 'low', prompt: 'Reply OK',
      permission: 'readonly', subagents: { allowSubagents: true, maxDepth: 1, maxConcurrent: 4 }, timeoutMs: 10000,
      onContext: context => contexts.push(context),
    }
    const result = await runAntigravity({ ...base, autoCompactThresholdTokens: 320000 })
    assert.equal(result.stopReason, 'end_turn')
    assert.equal(result.finalText, 'FAKE ACP OK')
    assert.deepEqual(contexts, [{ used: 35483, window: 1048576, percent: 3 }])
    assert.deepEqual(JSON.parse(fs.readFileSync(envFile, 'utf8')), { autoCompactOverride: '320000' })

    contexts.length = 0
    await runAntigravity({ ...base, autoCompactThresholdTokens: 0 })
    assert.deepEqual(contexts, [{ used: 35483, window: 1048576, percent: 3 }])
    assert.deepEqual(JSON.parse(fs.readFileSync(envFile, 'utf8')), { autoCompactOverride: null }, '0 disables the env override')
  } finally {
    if (previousEnvFile === undefined) delete process.env.FAKE_ACP_ENV_FILE
    else process.env.FAKE_ACP_ENV_FILE = previousEnvFile
    if (previousOverride === undefined) delete process.env.AGY_CLI_AUTO_COMPACT_OVERRIDE
    else process.env.AGY_CLI_AUTO_COMPACT_OVERRIDE = previousOverride
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('runAntigravity sends the composed soft-constraint prompt through ACP', async () => {
  const temp = tempDir()
  const promptFile = path.join(temp, 'prompt.json')
  const previous = process.env.FAKE_ACP_PROMPT_FILE
  process.env.FAKE_ACP_PROMPT_FILE = promptFile
  try {
    const result = await runAntigravity({
      command: fakeAcp, cwd: temp, model: 'gemini-4-hydrogen', effort: 'low', prompt: 'Reply OK',
      permission: 'readonly', subagents: { allowSubagents: false, maxDepth: 1, maxConcurrent: 4 }, timeoutMs: 10000,
    })
    assert.equal(result.stopReason, 'end_turn')
    assert.equal(result.finalText, 'FAKE ACP OK')
    const params = JSON.parse(fs.readFileSync(promptFile, 'utf8'))
    assert.equal(params.prompt[0].type, 'text')
    assert.match(params.prompt[0].text, /^\[Subagent policy set by the user/)
    assert.match(params.prompt[0].text, /Do not start, invoke, delegate to, or define any subagents\./)
    assert.ok(params.prompt[0].text.endsWith('\n\nReply OK'))
  } finally {
    if (previous === undefined) delete process.env.FAKE_ACP_PROMPT_FILE
    else process.env.FAKE_ACP_PROMPT_FILE = previous
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('Launcher reads subagent settings from the defaults store for every run and ignores launch-body overrides', async () => {
  let stored = { version: 1, harnesses: { antigravity: {
    model: 'gemini-4-hydrogen', effort: 'low', allowSubagents: false, maxDepth: 0, maxConcurrent: 2,
  } } }
  const seen = []
  const launcher = new Launcher({
    monitor: { sessionCwd: () => path.join('C:', 'work') },
    defaultsStore: { read: () => stored },
    now: () => 1000,
    runners: {
      antigravity: async (options) => { seen.push(options); return { stopReason: 'end_turn', finalText: 'ok' } },
      codex: async (options) => { seen.push(options); return { status: 'completed', finalText: 'ok' } },
    },
  })
  try {
    await launcher.runAndWait({
      sessionId: 's1', harness: 'antigravity', model: 'gemini-4-hydrogen', effort: 'low', permission: 'readonly',
      prompt: 'first', subagents: { allowSubagents: true, maxDepth: 8, maxConcurrent: 16 },
    }, { cwd: path.join('C:', 'work') })
    assert.deepEqual(seen[0].subagents, { allowSubagents: false, maxDepth: 0, maxConcurrent: 2 })
    stored = { version: 1, harnesses: { antigravity: {
      model: 'gemini-4-hydrogen', effort: 'low', allowSubagents: true, maxDepth: 3, maxConcurrent: 6,
    } } }
    await launcher.runAndWait({
      sessionId: 's1', harness: 'antigravity', model: 'gemini-4-hydrogen', effort: 'low', permission: 'readonly', prompt: 'second',
    }, { cwd: path.join('C:', 'work') })
    assert.deepEqual(seen[1].subagents, { allowSubagents: true, maxDepth: 3, maxConcurrent: 6 })
    await launcher.runAndWait({
      sessionId: 's1', harness: 'codex', model: 'deepseek-v4.1-flash', effort: 'low', permission: 'readonly', prompt: 'third',
    }, { cwd: path.join('C:', 'work') })
    assert.deepEqual(seen[2].subagents, SUBAGENT_DEFAULTS)
  } finally {
    launcher.stop()
  }
})
