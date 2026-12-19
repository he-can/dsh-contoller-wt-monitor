import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {
  createExternalToolDefinitions, formatModelList, listGitWorktrees, LIST_TOOL_NAME, LIST_RUNS_TOOL_NAME,
  parseWorktreeList, resolveWorktreeDirectory, RUN_TOOL_NAME, START_TOOL_NAME, STOP_TOOL_NAME, WAIT_TOOL_NAME,
  STEER_TOOL_NAME, CONTINUE_TOOL_NAME, CLEANUP_WORKSPACE_TOOL_NAME,
} from '../lib/ai-tools.js'
import { Launcher, LaunchError } from '../lib/launcher.js'
import { LaunchFailure } from '../lib/failure.js'
import { createAcpMessageCollector } from '../lib/acp.js'
import { createCodexMessageCollector } from '../lib/codex.js'

const liveOptions = {
  generatedAt: 1,
  defaultPermission: 'readonly',
  harnesses: {
    antigravity: {
      source: 'live',
      defaultModel: 'gemini-4-neon',
      defaultEffort: 'high',
      models: [
        { id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: [{ id: 'low' }, { id: 'high' }, { id: 'xhigh' }], defaultEffort: 'high' },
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

const config = { defaultPermission: 'readonly', launchTimeoutMs: 1800000 }
const monitor = { sessionCwd: () => path.join('C:', 'work') }

function createStore(saved = { version: 1, harnesses: {} }) {
  return { value: saved, read() { return this.value } }
}

function createExec(extra = {}) {
  return {
    agent: { session: { id: 'session-1' } },
    signal: new AbortController().signal,
    ...extra,
  }
}

function createDefinitions({ launcher, store = createStore(), options = liveOptions, cfg = config, getDirectory = () => path.join('C:', 'work'), listWorktrees } = {}) {
  const calls = []
  const fakeLauncher = launcher || {
    async getOptions() { return options },
    async runAndWait(input, context) {
      calls.push({ input, context })
      return { id: 'run-1', status: 'done', finalText: 'FINAL ANSWER', model: input.model, effort: input.effort }
    },
  }
  const definitions = createExternalToolDefinitions({
    launcher: fakeLauncher,
    defaultsStore: store,
    monitor,
    config: cfg,
    getDirectory,
    listWorktrees,
  })
  return {
    definitions,
    list: definitions.find(item => item.name === LIST_TOOL_NAME),
    run: definitions.find(item => item.name === RUN_TOOL_NAME),
    start: definitions.find(item => item.name === START_TOOL_NAME),
    wait: definitions.find(item => item.name === WAIT_TOOL_NAME),
    listRuns: definitions.find(item => item.name === LIST_RUNS_TOOL_NAME),
    stop: definitions.find(item => item.name === STOP_TOOL_NAME),
    calls,
  }
}

function createAsyncHarness({
  runners = {}, now, options = liveOptions, store = createStore(), cfg = config,
  getDirectory = () => path.join('C:', 'work'), listWorktrees,
} = {}) {
  let tick = 1000
  const launcher = new Launcher({
    monitor,
    config: cfg,
    now: now || (() => { tick += 10; return tick }),
    probe: {
      antigravity: async () => options.harnesses.antigravity,
      codex: async () => options.harnesses.codex,
    },
    runners,
  })
  const definitions = createExternalToolDefinitions({
    launcher,
    defaultsStore: store,
    monitor,
    config: cfg,
    getDirectory,
    listWorktrees,
  })
  const byName = name => definitions.find(item => item.name === name)
  return {
    launcher,
    definitions,
    list: byName(LIST_TOOL_NAME),
    run: byName(RUN_TOOL_NAME),
    start: byName(START_TOOL_NAME),
    wait: byName(WAIT_TOOL_NAME),
    listRuns: byName(LIST_RUNS_TOOL_NAME),
    stop: byName(STOP_TOOL_NAME),
  }
}

function createControlledRunner() {
  const pending = new Map()
  const calls = []
  const runner = (options) => {
    calls.push(options)
    return new Promise((resolve, reject) => {
      pending.set(options.prompt, { resolve, reject, options })
    })
  }
  return { runner, pending, calls }
}

function sessionExec(sessionId, extra = {}) {
  return {
    agent: { session: { id: sessionId } },
    signal: new AbortController().signal,
    ...extra,
  }
}

function makeObservedSteps(count) {
  return Array.from({ length: count }, (_, index) => ({
    index,
    rawType: 'response_item',
    kind: index === count - 1 ? 'tool_call' : 'assistant',
    status: 'done',
    at: 1000 + index,
    durationMs: null,
    text: 'step-' + index + '-' + 'x'.repeat(300),
    think: 'hidden thinking',
    tokens: { input: 1, cacheRead: 2, output: 3 },
    error: index === count - 1 ? 'E'.repeat(300) : '',
    tools: index === count - 1
      ? [{ name: 'shell', args: 'a'.repeat(160), status: 'running', callId: 'call-1' }]
      : [],
  }))
}

test('tool schemas expose no permission parameter and require agent and prompt', () => {
  const { definitions, list, run, start, wait, listRuns, stop } = createDefinitions()
  assert.deepEqual(definitions.map(item => item.name), [
    LIST_TOOL_NAME, RUN_TOOL_NAME, START_TOOL_NAME, WAIT_TOOL_NAME, LIST_RUNS_TOOL_NAME, STOP_TOOL_NAME,
    STEER_TOOL_NAME, CONTINUE_TOOL_NAME, CLEANUP_WORKSPACE_TOOL_NAME,
  ])
  for (const definition of definitions) {
    assert.equal(definition.parameters.type, 'object')
    assert.equal(definition.parameters.additionalProperties, false)
    assert.equal('permission' in definition.parameters.properties, false)
    assert.equal(definition.output.schema.type, 'string')
    assert.equal(typeof definition.output.render, 'function')
    assert.equal(typeof definition.execute, 'function')
  }
  assert.equal(list.parameters.type, 'object')
  assert.equal(list.parameters.additionalProperties, false)
  assert.deepEqual(list.parameters.properties.agent.enum, ['antigravity', 'codex'])
  assert.equal(run.parameters.type, 'object')
  assert.equal(run.parameters.additionalProperties, false)
  assert.deepEqual(run.parameters.required, ['agent', 'prompt'])
  assert.deepEqual(run.parameters.properties.agent.enum, ['antigravity', 'codex'])
  assert.equal(run.parameters.properties.permission, undefined)
  assert.equal(run.parameters.properties.model.type, 'string')
  assert.equal(run.parameters.properties.effort.type, 'string')
  assert.equal(run.parameters.properties.directory.type, 'string')
  assert.match(run.parameters.properties.directory.description, /git worktree root/)
  assert.match(run.description, /git worktree root/)
  assert.match(run.description, /start_external_agent/)
  assert.match(run.description, /yields early/i)
  assert.match(run.description, /promoted to a background run/i)
  assert.match(run.description, /not a failure/i)
  assert.match(run.description, /followup.*does not yield or promote/is)
  assert.match(run.description, /never on their behalf|never answer/i)
  assert.match(run.description, /completion notice/i)
  assert.match(wait.description, /attention/)
  assert.match(wait.description, /allDone: false and timedOut: false/)
  assert.match(wait.description, /timedOut: false/)
  assert.match(wait.description, /does not yield/i)
  assert.match(wait.description, /followup fallback.*does not yield/is)
  assert.match(wait.description, /historical\/legacy non-steer results does not yield/i)
  assert.match(wait.description, /never approve or answer/i)
  assert.match(start.description, /promoted to a background run/i)
  assert.match(start.description, /followup-only fallback does not promote/i)
  assert.equal(run.output.schema.type, 'string')
  assert.equal(typeof run.output.render, 'function')
  assert.equal(typeof run.execute, 'function')
  const rendered = run.output.render({}, 'hello')
  assert.deepEqual(rendered, [{ type: 'text', text: 'hello' }])

  assert.deepEqual(start.parameters.required, ['agent', 'prompt'])
  assert.deepEqual(start.parameters.properties.agent.enum, ['antigravity', 'codex'])
  assert.equal(start.parameters.properties.permission, undefined)
  assert.equal(start.parameters.properties.model.type, 'string')
  assert.equal(start.parameters.properties.effort.type, 'string')
  assert.equal(start.parameters.properties.directory.type, 'string')
  assert.equal(start.isConcurrencySafe(), true)
  assert.equal(wait.parameters.additionalProperties, false)
  assert.deepEqual(wait.parameters.required, ['runIds'])
  assert.equal(wait.parameters.properties.runIds.type, 'array')
  assert.equal(wait.parameters.properties.runIds.items.type, 'string')
  assert.equal(wait.parameters.properties.timeoutMs.type, 'integer')
  assert.equal(wait.parameters.properties.timeoutMs.minimum, 0)
  assert.equal(wait.parameters.properties.timeoutMs.maximum, 600000)
  assert.equal(wait.isConcurrencySafe(), true)
  assert.equal(listRuns.parameters.properties.runId.type, 'string')
  assert.equal(listRuns.parameters.properties.recentSteps.type, 'integer')
  assert.equal(listRuns.parameters.required, undefined)
  assert.equal(listRuns.parameters.additionalProperties, false)
  assert.match(listRuns.description, /runId/)
  assert.match(listRuns.description, /recentSteps/)
  assert.equal(listRuns.isConcurrencySafe(), true)
  assert.deepEqual(stop.parameters.required, ['runId'])
  assert.equal(stop.parameters.properties.runId.type, 'string')
  assert.equal(stop.isConcurrencySafe(), true)
})

test('formatModelList reports models, per-model efforts, defaults, permission and limits', () => {
  const text = formatModelList({
    options: liveOptions,
    defaults: {
      antigravity: { model: 'gemini-4-neon', effort: 'high', permission: 'allow' },
      codex: { model: 'gpt-x', effort: 'high', permission: 'readonly' },
    },
    permission: 'readonly',
    maxConcurrent: 4,
    maxPromptChars: 20000,
    timeoutMs: 1800000,
  })
  assert.match(text, /antigravity — default model: gemini-4-neon · default effort: high/)
  assert.match(text, /gemini-4-neon \(Gemini 4 Neon\) — efforts: low, high \(model default\), xhigh/)
  assert.match(text, /claude-opus-5-5 \(Claude Opus 5.5\) — efforts: low \(model default\), high/)
  assert.match(text, /codex — default model: gpt-x · default effort: high/)
  assert.match(text, /gpt-y — efforts: medium \(model default\)/)
  assert.match(text, /Fixed permission is a user setting per external agent; tool arguments cannot change it\./)
  assert.match(text, /antigravity — .* · fixed permission: allow/)
  assert.match(text, /codex — .* · fixed permission: readonly/)
  assert.match(text, /up to 4 concurrent runs; prompt up to 20000 characters/)
  assert.match(text, new RegExp(RUN_TOOL_NAME))
  assert.match(text, /next-step steer/)
  assert.match(text, /followup-only fallback still enqueues but does not yield/)
  assert.match(text, /yields early only when a notice is accepted through the live Agent's next-step steer handoff/)
  assert.match(text, /allDone: false, timedOut: false, attention/)
  assert.match(text, /attention only identifies the notice type and run\/request ids, never its text/)
  const filtered = formatModelList({ options: liveOptions, defaults: {}, agent: 'codex', permission: 'readonly' })
  assert.match(filtered, /codex — default model: \(none\) · default effort: \(none\)/)
  assert.match(filtered, /codex — .* · fixed permission: readonly/)
  assert.doesNotMatch(filtered, /antigravity/)
  const configAllow = formatModelList({
    options: { ...liveOptions, defaultPermission: 'allow' },
    defaults: {},
    agent: 'antigravity',
  })
  assert.match(configAllow, /antigravity — .* · fixed permission: allow/)
})

test('list tool reads defaults from the store and filters by agent', async () => {
  const store = createStore({ version: 1, harnesses: { codex: { model: 'gpt-y', effort: 'medium', permission: 'allow' } } })
  const { list } = createDefinitions({ store })
  const both = await list.execute({}, createExec())
  assert.match(both, /antigravity/)
  assert.match(both, /codex — default model: gpt-y · default effort: medium/)
  assert.match(both, /antigravity — .* · fixed permission: readonly/)
  assert.match(both, /codex — .* · fixed permission: allow/)
  const codex = await list.execute({ agent: 'codex' }, createExec())
  assert.doesNotMatch(codex, /antigravity/)
  assert.match(codex, /gpt-y — efforts: medium \(model default\)/)
  assert.match(codex, /codex — .* · fixed permission: allow/)
  await assert.rejects(() => list.execute({ agent: 'unknown' }, createExec()), /Unknown external agent/)
})

test('run tool uses default model and effort, resolved permission, and returns final text', async () => {
  const store = createStore({ version: 1, harnesses: { antigravity: { model: 'claude-opus-5-5', effort: 'high' } } })
  const { run, calls } = createDefinitions({ store })
  const result = await run.execute({ agent: 'antigravity', prompt: 'Do the task', permission: 'allow' }, createExec())
  assert.match(result, /^External agent completed: antigravity · model claude-opus-5-5 · effort high · run run-1/)
  assert.match(result, /FINAL ANSWER/)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].input, {
    sessionId: 'session-1',
    harness: 'antigravity',
    model: 'claude-opus-5-5',
    effort: 'high',
    permission: 'readonly',
    prompt: 'Do the task',
  })
  assert.equal(calls[0].context.cwd, path.join('C:', 'work'))
})

test('run tool accepts a registered worktree directory and passes it as the launcher cwd', async () => {
  const temp = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-worktree-'))
  try {
    const sessionCwd = path.join(temp, 'repo')
    const worktree = path.join(temp, 'repo-task')
    fs.mkdirSync(sessionCwd)
    fs.mkdirSync(worktree)
    const realWorktree = fs.realpathSync(worktree)
    const listCalls = []
    const listWorktrees = async (cwd) => {
      listCalls.push(cwd)
      return [sessionCwd, worktree]
    }
    const { run, calls } = createDefinitions({ getDirectory: () => sessionCwd, listWorktrees })
    const result = await run.execute({ agent: 'codex', prompt: 'Do the task', directory: worktree }, createExec())
    assert.deepEqual(listCalls, [sessionCwd])
    assert.equal(calls.length, 1)
    assert.equal(calls[0].context.cwd, realWorktree)
    assert.match(result, /^External agent completed: codex · model gpt-x · effort high · run run-1 · directory /)
    assert.ok(result.includes(' · directory ' + realWorktree + '\n'))
    assert.match(result, /FINAL ANSWER/)
    if (process.platform === 'win32') {
      const cased = await run.execute({ agent: 'codex', prompt: 'Case test', directory: worktree.toUpperCase() }, createExec())
      assert.equal(calls[1].context.cwd, realWorktree)
      assert.ok(cased.includes(' · directory ' + realWorktree))
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('run tool rejects invalid directories without probing options or calling the launcher', async () => {
  const temp = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-directory-'))
  try {
    const repo = path.join(temp, 'repo')
    const worktree = path.join(temp, 'repo-task')
    const nested = path.join(worktree, 'sub')
    const otherRepo = path.join(temp, 'other')
    const outside = path.join(temp, 'outside')
    fs.mkdirSync(repo)
    fs.mkdirSync(worktree)
    fs.mkdirSync(nested)
    fs.mkdirSync(otherRepo)
    fs.mkdirSync(outside)
    const link = path.join(temp, 'link-outside')
    fs.symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
    const file = path.join(temp, 'file.txt')
    fs.writeFileSync(file, 'x')
    let optionCalls = 0
    let runCalls = 0
    const launcher = {
      async getOptions() { optionCalls += 1; return liveOptions },
      async runAndWait() { runCalls += 1; return { id: 'run-1', status: 'done', finalText: 'FINAL ANSWER' } },
    }
    const listWorktrees = async () => [repo, worktree]
    const { run } = createDefinitions({ launcher, getDirectory: () => repo, listWorktrees })
    const reject = (directory, pattern) => assert.rejects(
      () => run.execute({ agent: 'codex', prompt: 'x', directory }, createExec()),
      pattern,
    )
    await reject(123, /absolute path/)
    await reject('', /absolute path/)
    await reject(path.join('relative', 'dir'), /absolute path/)
    await reject(path.join(temp, 'missing'), /does not exist/)
    await reject(file, /is not a directory/)
    for (const candidate of [nested, otherRepo, link, temp]) {
      await assert.rejects(
        () => run.execute({ agent: 'codex', prompt: 'x', directory: candidate }, createExec()),
        (error) => /is not a registered git worktree root of the current repository/.test(error.message)
          && error.message.includes('Allowed worktrees:')
          && error.message.includes(fs.realpathSync(worktree)),
      )
    }
    assert.equal(optionCalls, 0)
    assert.equal(runCalls, 0)

    const nonGit = createDefinitions({
      launcher,
      getDirectory: () => temp,
      listWorktrees: async () => { throw new Error('not a git repository') },
    })
    await assert.rejects(
      () => nonGit.run.execute({ agent: 'codex', prompt: 'x', directory: worktree }, createExec()),
      (error) => /is not a registered git worktree root/.test(error.message)
        && /git worktrees could not be read for the session directory/.test(error.message)
        && /or the target directory/.test(error.message)
        && /Omit directory to use the default workspace policy\./.test(error.message),
    )
    assert.equal(optionCalls, 0)
    assert.equal(runCalls, 0)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('run tool accepts a registered worktree root when the session directory is not a git repository', async () => {
  const temp = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-nongit-'))
  try {
    const sessionCwd = path.join(temp, 'plain-session')
    const worktree = path.join(temp, 'repo-task')
    const nested = path.join(worktree, 'sub')
    const repo = path.join(temp, 'repo')
    fs.mkdirSync(sessionCwd)
    fs.mkdirSync(worktree)
    fs.mkdirSync(nested)
    const realSession = fs.realpathSync(sessionCwd)
    const realWorktree = fs.realpathSync(worktree)
    const realNested = fs.realpathSync(nested)
    const key = (value) => process.platform === 'win32' ? value.toLowerCase() : value
    const rootsByCwd = new Map([
      [key(sessionCwd), null],
      [key(realSession), null],
      [key(realWorktree), [repo, realWorktree]],
      [key(realNested), [repo, realWorktree]],
    ])
    const listCalls = []
    const listWorktrees = async (cwd) => {
      listCalls.push(cwd)
      const roots = rootsByCwd.get(key(cwd))
      if (!roots) throw new Error('not a git repository')
      return roots
    }
    const { run, calls } = createDefinitions({ getDirectory: () => sessionCwd, listWorktrees })

    const result = await run.execute({ agent: 'codex', prompt: 'Do the task', directory: worktree }, createExec())
    assert.deepEqual(listCalls, [sessionCwd, realWorktree])
    assert.equal(calls.length, 1)
    assert.equal(calls[0].context.cwd, realWorktree)
    assert.ok(result.includes(' · directory ' + realWorktree + '\n'))
    assert.match(result, /FINAL ANSWER/)

    listCalls.length = 0
    await assert.rejects(
      () => run.execute({ agent: 'codex', prompt: 'x', directory: nested }, createExec()),
      (error) => /is not a registered git worktree root\./.test(error.message)
        && !/current repository/.test(error.message)
        && error.message.includes('Allowed worktrees:')
        && error.message.includes(realWorktree),
    )
    assert.deepEqual(listCalls, [sessionCwd, realNested])
    assert.equal(calls.length, 1)

    listCalls.length = 0
    await assert.rejects(
      () => run.execute({ agent: 'codex', prompt: 'x', directory: sessionCwd }, createExec()),
      (error) => /is not a registered git worktree root/.test(error.message)
        && /git worktrees could not be read for the session directory/.test(error.message)
        && /Omit directory to use the default workspace policy\./.test(error.message),
    )
    assert.deepEqual(listCalls, [sessionCwd, realSession])
    assert.equal(calls.length, 1)

    const gitCalls = []
    const gitSession = createDefinitions({
      getDirectory: () => repo,
      listWorktrees: async (cwd) => { gitCalls.push(cwd); return [repo] },
    })
    await assert.rejects(
      () => gitSession.run.execute({ agent: 'codex', prompt: 'x', directory: worktree }, createExec()),
      /is not a registered git worktree root of the current repository/,
    )
    assert.deepEqual(gitCalls, [repo])
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('parseWorktreeList reads worktree roots from porcelain output', () => {
  const output = [
    'worktree C:/work/repo',
    'HEAD 1111111111111111111111111111111111111111',
    'branch refs/heads/main',
    '',
    'worktree C:/work/repo-task',
    'HEAD 2222222222222222222222222222222222222222',
    'branch refs/heads/agent/task',
    '',
  ].join('\n')
  assert.deepEqual(parseWorktreeList(output), ['C:/work/repo', 'C:/work/repo-task'])
  assert.deepEqual(parseWorktreeList(''), [])
})

test('listGitWorktrees and resolveWorktreeDirectory accept a real git worktree root', async (t) => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore', windowsHide: true })
  } catch {
    t.skip('git is not available')
    return
  }
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'agm-tools-git-'))
  const git = (cwd, args) => execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  try {
    const repo = path.join(temp, 'repo')
    const worktree = path.join(temp, 'repo-task')
    fs.mkdirSync(repo)
    git(repo, ['init'])
    fs.writeFileSync(path.join(repo, 'README.md'), 'hello\n')
    git(repo, ['add', 'README.md'])
    git(repo, ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-m', 'init'])
    git(repo, ['worktree', 'add', worktree, '-b', 'task-branch'])
    const realRepo = fs.realpathSync(repo)
    const realWorktree = fs.realpathSync(worktree)
    const roots = (await listGitWorktrees(repo)).map(root => fs.realpathSync(root))
    assert.ok(roots.some(root => root.toLowerCase() === realRepo.toLowerCase()))
    assert.ok(roots.some(root => root.toLowerCase() === realWorktree.toLowerCase()))
    assert.equal(await resolveWorktreeDirectory(worktree, repo), realWorktree)
    await assert.rejects(() => resolveWorktreeDirectory(path.join(worktree, 'README.md'), repo), /is not a directory/)
    await assert.rejects(() => resolveWorktreeDirectory(path.join(worktree, 'sub'), repo), /does not exist/)
    await assert.rejects(
      () => resolveWorktreeDirectory(path.join(temp, 'outside'), repo),
      /does not exist/,
    )
    fs.mkdirSync(path.join(worktree, 'sub'))
    await assert.rejects(
      () => resolveWorktreeDirectory(path.join(worktree, 'sub'), repo),
      /is not a registered git worktree root of the current repository/,
    )
    const nonGit = path.join(temp, 'plain')
    fs.mkdirSync(nonGit)
    const previousCeiling = process.env.GIT_CEILING_DIRECTORIES
    process.env.GIT_CEILING_DIRECTORIES = fs.realpathSync(temp)
    try {
      assert.equal(await resolveWorktreeDirectory(worktree, nonGit), realWorktree)
      assert.equal(await resolveWorktreeDirectory(repo, nonGit), realRepo)
      await assert.rejects(
        () => resolveWorktreeDirectory(path.join(worktree, 'sub'), nonGit),
        /is not a registered git worktree root\./,
      )
      await assert.rejects(
        () => resolveWorktreeDirectory(nonGit, nonGit),
        (error) => /is not a registered git worktree root/.test(error.message)
          && /git worktrees could not be read for the session directory/.test(error.message),
      )
      const otherRepo = path.join(temp, 'other-repo')
      const otherWorktree = path.join(temp, 'other-repo-task')
      fs.mkdirSync(otherRepo)
      git(otherRepo, ['init'])
      fs.writeFileSync(path.join(otherRepo, 'README.md'), 'other\n')
      git(otherRepo, ['add', 'README.md'])
      git(otherRepo, ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-m', 'init'])
      git(otherRepo, ['worktree', 'add', otherWorktree, '-b', 'other-branch'])
      await assert.rejects(
        () => resolveWorktreeDirectory(otherWorktree, repo),
        /is not a registered git worktree root of the current repository/,
      )
      assert.equal(await resolveWorktreeDirectory(otherWorktree, nonGit), fs.realpathSync(otherWorktree))
    } finally {
      if (previousCeiling === undefined) delete process.env.GIT_CEILING_DIRECTORIES
      else process.env.GIT_CEILING_DIRECTORIES = previousCeiling
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('run tool passes each harness resolved default permission and ignores tool permission args', async () => {
  const store = createStore({ version: 1, harnesses: {
    antigravity: { model: 'gemini-4-neon', effort: 'high', permission: 'allow' },
    codex: { model: 'gpt-x', effort: 'high', permission: 'invalid' },
  } })
  const { run, calls } = createDefinitions({ store })
  await run.execute({ agent: 'antigravity', prompt: 'a', permission: 'readonly' }, createExec())
  await run.execute({ agent: 'codex', prompt: 'b', permission: 'allow' }, createExec())
  assert.equal(calls[0].input.permission, 'allow')
  assert.equal(calls[1].input.permission, 'readonly')

  const fallback = createDefinitions({
    options: { ...liveOptions, defaultPermission: 'allow' },
    store: createStore({ version: 1, harnesses: {} }),
  })
  await fallback.run.execute({ agent: 'antigravity', prompt: 'c', permission: 'readonly' }, createExec())
  assert.equal(fallback.calls[0].input.permission, 'allow')
})

test('explicit model/effort override defaults and effort follows the chosen model when omitted', async () => {
  const store = createStore({ version: 1, harnesses: { antigravity: { model: 'gemini-4-neon', effort: 'high' }, codex: { model: 'gpt-x', effort: 'high' } } })
  const { run, calls } = createDefinitions({ store })
  await run.execute({ agent: 'antigravity', prompt: 'one', model: 'claude-opus-5-5' }, createExec())
  await run.execute({ agent: 'antigravity', prompt: 'two', model: 'claude-opus-5-5', effort: 'high' }, createExec())
  await run.execute({ agent: 'antigravity', prompt: 'three', effort: 'low' }, createExec())
  await run.execute({ agent: 'codex', prompt: 'four', model: 'gpt-y' }, createExec())
  await run.execute({ agent: 'codex', prompt: 'five' }, createExec())
  assert.deepEqual(calls.map(call => [call.input.model, call.input.effort]), [
    ['claude-opus-5-5', 'low'],
    ['claude-opus-5-5', 'high'],
    ['gemini-4-neon', 'low'],
    ['gpt-y', 'medium'],
    ['gpt-x', 'high'],
  ])
})

test('run tool rejects invalid models, invalid efforts, empty and oversized prompts', async () => {
  const { run } = createDefinitions()
  await assert.rejects(
    () => run.execute({ agent: 'antigravity', prompt: 'x', model: 'missing' }, createExec()),
    /Unknown model "missing" for antigravity\. Available models: gemini-4-neon, claude-opus-5-5/,
  )
  await assert.rejects(
    () => run.execute({ agent: 'antigravity', prompt: 'x', model: 'claude-opus-5-5', effort: 'xhigh' }, createExec()),
    /Invalid effort "xhigh" for antigravity model claude-opus-5-5\. Available efforts: low, high/,
  )
  await assert.rejects(() => run.execute({ agent: 'antigravity', prompt: '   ' }, createExec()), /prompt cannot be empty/)
  await assert.rejects(() => run.execute({ agent: 'antigravity', prompt: 'x'.repeat(20001) }, createExec()), /prompt is too long/)
  await assert.rejects(() => run.execute({ agent: 'unknown', prompt: 'x' }, createExec()), /Unknown external agent/)
  await assert.rejects(() => run.execute({ agent: 'antigravity', prompt: 'x' }, { signal: new AbortController().signal }), /requires a calling agent session/)
})

test('run tool accepts saved model/effort after a failed probe and reports launch/failure errors', async () => {
  const fallbackOptions = {
    harnesses: {
      antigravity: { source: 'fallback', defaultModel: 'gemini-4-neon', defaultEffort: 'high', models: [{ id: 'gemini-4-neon', efforts: [{ id: 'high' }], defaultEffort: 'high' }] },
      codex: { source: 'fallback', defaultModel: 'deepseek-v4.1-flash', defaultEffort: 'high', models: [{ id: 'deepseek-v4.1-flash', efforts: [{ id: 'high' }], defaultEffort: 'high' }] },
    },
  }
  const store = createStore({ version: 1, harnesses: { antigravity: { model: 'saved-model', effort: 'low' } } })
  const { run, calls } = createDefinitions({ options: fallbackOptions, store })
  await run.execute({ agent: 'antigravity', prompt: 'fallback' }, createExec())
  assert.equal(calls[0].input.model, 'saved-model')
  assert.equal(calls[0].input.effort, 'low')

  const failing = createDefinitions({
    launcher: {
      async getOptions() { return liveOptions },
      async runAndWait() { return { id: 'run-2', status: 'failed', errorCode: 'timeout', error: 'The run timed out.', errorDetail: 'request timed out' } },
    },
  })
  await assert.rejects(
    () => failing.run.execute({ agent: 'antigravity', prompt: 'fail' }, createExec()),
    /External agent run failed \[timeout\].*The run timed out\..*request timed out/,
  )
  const tooMany = createDefinitions({
    launcher: {
      async getOptions() { return liveOptions },
      async runAndWait() { throw new LaunchError(429, 'tooManyRuns') },
    },
  })
  await assert.rejects(
    () => tooMany.run.execute({ agent: 'antigravity', prompt: 'busy' }, createExec()),
    /Too many external agent runs are active \(limit 4\)/,
  )
})

test('tool execution flows through Launcher.runAndWait, returns finalText and records a matched run', async () => {
  const probeOptions = {
    antigravity: {
      models: [
        { id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'high' },
      ],
      defaultModel: 'gemini-4-neon',
      defaultEffort: 'high',
    },
    codex: {
      models: [
        { id: 'gpt-x', name: 'gpt-x', efforts: [{ id: 'high', name: 'high' }], defaultEffort: 'high' },
      ],
      defaultModel: 'gpt-x',
      defaultEffort: 'high',
    },
  }
  let seen = null
  const launcher = new Launcher({
    monitor,
    config,
    probe: {
      antigravity: async () => probeOptions.antigravity,
      codex: async () => probeOptions.codex,
    },
    runners: {
      antigravity: async (options) => {
        seen = options
        options.onStart('external-1')
        return { stopReason: 'end_turn', finalText: 'FINAL: ' + options.prompt }
      },
      codex: async (options) => {
        seen = options
        return { status: 'completed', finalText: 'CODEX: ' + options.prompt }
      },
    },
  })
  const store = createStore({ version: 1, harnesses: { antigravity: { model: 'gemini-4-neon', effort: 'high', permission: 'allow' } } })
  // getDirectory returns null here so the tool falls back to monitor.sessionCwd.
  const { run: fallbackRun } = createDefinitions({ launcher, store, getDirectory: () => null })
  const result = await fallbackRun.execute({ agent: 'antigravity', prompt: 'Respond OK' }, createExec())
  assert.match(result, /FINAL: Respond OK/)
  assert.equal(seen.cwd, path.join('C:', 'work'))
  assert.equal(seen.permission, 'allow')
  assert.equal(seen.model, 'gemini-4-neon')
  assert.equal(seen.effort, 'high')
  const snapshot = launcher.merge({
    runs: [],
    session: { id: 'session-1', matchedCount: 0 },
    limits: { maxRuns: 30, lookbackHours: 24 },
    totalRecent: 0,
    generatedAt: Date.now(),
  }, 'session-1')
  assert.equal(snapshot.runs.length, 1)
  assert.equal(snapshot.runs[0].status, 'done')
  assert.equal(snapshot.runs[0].matched, true)
  assert.equal(snapshot.runs[0].model, 'gemini-4-neon')
  assert.equal(snapshot.runs[0].permission, 'allow')
})

test('Launcher.runAndWait aborts runs on caller cancellation and stop(), resolving cancellation errors', async () => {
  const createRunner = (state) => async ({ signal }) => new Promise((resolve, reject) => {
    const onAbort = () => {
      state.aborted = true
      reject(new LaunchFailure(signal.reason === 'timeout' ? 'timeout' : 'cancelled', 'aborted'))
    }
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
  })
  const state = { aborted: false }
  const launcher = new Launcher({
    monitor,
    config,
    runners: { antigravity: createRunner(state), codex: createRunner(state) },
  })
  const controller = new AbortController()
  const promise = launcher.runAndWait({
    sessionId: 's1', harness: 'antigravity', model: 'gemini-4-neon', effort: 'high', permission: 'readonly', prompt: 'cancel me',
  }, { cwd: path.join('C:', 'work'), signal: controller.signal })
  await new Promise(resolve => setTimeout(resolve, 0))
  controller.abort('cancel')
  const run = await promise
  assert.equal(state.aborted, true)
  assert.equal(run.status, 'failed')
  assert.equal(run.errorCode, 'cancelled')

  const state2 = { aborted: false }
  const launcher2 = new Launcher({
    monitor,
    config,
    runners: { antigravity: createRunner(state2), codex: createRunner(state2) },
  })
  const promise2 = launcher2.runAndWait({
    sessionId: 's1', harness: 'antigravity', model: 'gemini-4-neon', effort: 'high', permission: 'readonly', prompt: 'stop me',
  }, { cwd: path.join('C:', 'work') })
  await new Promise(resolve => setTimeout(resolve, 0))
  launcher2.stop()
  const run2 = await promise2
  assert.equal(state2.aborted, true)
  assert.equal(run2.status, 'failed')
  assert.equal(run2.errorCode, 'cancelled')
  assert.equal(launcher2.activeCount(), 0)
})

test('ACP and Codex message collectors extract final assistant text', () => {
  const acp = createAcpMessageCollector()
  acp.push('session/update', { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hello ' } } })
  acp.push('session/update', { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ACP' } } })
  acp.push('session/update', { update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'ignore' } } })
  assert.equal(acp.text(), 'Hello ACP')
  const acpFull = createAcpMessageCollector()
  acpFull.push('session/update', { update: { sessionUpdate: 'agent_message', content: { type: 'text', text: 'complete message' } } })
  assert.equal(acpFull.text(), 'complete message')

  const codex = createCodexMessageCollector()
  codex.push('item/agentMessage/delta', { delta: 'Par' })
  codex.push('item/agentMessage/delta', { delta: 'tial' })
  codex.push('item/completed', { item: { type: 'agentMessage', text: 'Codex final' } })
  codex.push('item/completed', { item: { type: 'commandExecution', text: 'ignore' } })
  assert.equal(codex.text(), 'Codex final')
  const deltaOnly = createCodexMessageCollector()
  deltaOnly.push('item/agentMessage/delta', { delta: 'A' })
  deltaOnly.push('item/agentMessage/delta', { delta: 'B' })
  assert.equal(deltaOnly.text(), 'AB')
})

test('start_external_agent returns immediately with runId, defaults, permission and panel attribution', async () => {
  const controlled = createControlledRunner()
  const harness = createAsyncHarness({
    runners: { codex: controlled.runner },
    store: createStore({ version: 1, harnesses: { codex: { model: 'gpt-y', effort: 'medium', permission: 'allow' } } }),
  })
  try {
    const controller = new AbortController()
    const started = JSON.parse(await harness.start.execute(
      { agent: 'codex', prompt: 'Background task', permission: 'readonly' },
      sessionExec('session-1', { signal: controller.signal }),
    ))
    assert.match(started.runId, /^[0-9a-f-]{36}$/)
    assert.equal(started.harness, 'codex')
    assert.equal(started.status, 'running')
    assert.equal(started.model, 'gpt-y')
    assert.equal(started.effort, 'medium')
    assert.equal(started.directory, path.join('C:', 'work'))
    assert.equal(harness.launcher.activeCount(), 1)
    assert.equal(controlled.calls.length, 1)
    assert.equal(controlled.calls[0].permission, 'allow')
    assert.equal(controlled.calls[0].cwd, path.join('C:', 'work'))

    controller.abort('tool call finished')
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.equal(harness.launcher.activeCount(), 1)
    assert.equal(harness.launcher.getRun(started.runId, 'session-1').status, 'running')

    const snapshot = harness.launcher.merge({
      runs: [],
      session: { id: 'session-1', matchedCount: 0 },
      limits: { maxRuns: 30, lookbackHours: 24 },
      totalRecent: 0,
      generatedAt: Date.now(),
    }, 'session-1')
    assert.equal(snapshot.runs.length, 1)
    assert.equal(snapshot.runs[0].status, 'running')
    assert.equal(snapshot.runs[0].launchId, started.runId)
    assert.equal(snapshot.runs[0].cancellable, true)

    controlled.pending.get('Background task').resolve({ status: 'completed', finalText: 'finished later' })
    const settled = await harness.launcher.waitRuns([started.runId], 'session-1', { timeoutMs: 1000 })
    assert.equal(settled.allDone, true)
    const done = harness.launcher.getRun(started.runId, 'session-1')
    assert.equal(done.status, 'done')
    assert.equal(done.summary, 'finished later')
    assert.equal(done.directory, path.join('C:', 'work'))
  } finally {
    harness.launcher.stop()
  }
})

test('start_external_agent validates directory and inputs without launching invalid runs', async () => {
  const temp = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-start-'))
  const controlled = createControlledRunner()
  let harness
  try {
    const repo = path.join(temp, 'repo')
    const worktree = path.join(temp, 'repo-task')
    const nested = path.join(worktree, 'sub')
    fs.mkdirSync(repo)
    fs.mkdirSync(worktree)
    fs.mkdirSync(nested)
    const realWorktree = fs.realpathSync(worktree)
    harness = createAsyncHarness({
      runners: { codex: controlled.runner },
      getDirectory: () => repo,
      listWorktrees: async () => [repo, worktree],
    })
    await assert.rejects(
      () => harness.start.execute({ agent: 'codex', prompt: 'x', directory: nested }, createExec()),
      /is not a registered git worktree root of the current repository/,
    )
    await assert.rejects(
      () => harness.start.execute({ agent: 'codex', prompt: 'x', directory: 'relative/path' }, createExec()),
      /must be an absolute path/,
    )
    await assert.rejects(
      () => harness.start.execute({ agent: 'antigravity', prompt: 'x', model: 'missing' }, createExec()),
      /Unknown model "missing" for antigravity/,
    )
    await assert.rejects(
      () => harness.start.execute({ agent: 'antigravity', prompt: 'x', model: 'claude-opus-5-5', effort: 'xhigh' }, createExec()),
      /Invalid effort "xhigh"/,
    )
    await assert.rejects(() => harness.start.execute({ agent: 'codex', prompt: '  ' }, createExec()), /prompt cannot be empty/)
    await assert.rejects(() => harness.start.execute({ agent: 'unknown', prompt: 'x' }, createExec()), /Unknown external agent/)
    await assert.rejects(
      () => harness.start.execute({ agent: 'codex', prompt: 'x' }, { signal: new AbortController().signal }),
      /requires a calling agent session/,
    )
    assert.equal(harness.launcher.activeCount(), 0)
    assert.equal(controlled.calls.length, 0)

    const started = JSON.parse(await harness.start.execute(
      { agent: 'codex', prompt: 'Worktree task', directory: worktree },
      sessionExec('session-1'),
    ))
    assert.equal(started.directory, realWorktree)
    assert.equal(controlled.calls.length, 1)
    assert.equal(controlled.calls[0].cwd, realWorktree)
    harness.launcher.stop()
  } finally {
    harness?.launcher.stop()
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('multiple start_external_agent runs run concurrently up to the four-run limit', async () => {
  const controlled = createControlledRunner()
  const harness = createAsyncHarness({ runners: { codex: controlled.runner } })
  try {
    const results = await Promise.all([0, 1, 2, 3].map(index => harness.start.execute(
      { agent: 'codex', prompt: 'parallel ' + index },
      sessionExec('session-1'),
    )))
    const ids = results.map(raw => JSON.parse(raw).runId)
    assert.equal(new Set(ids).size, 4)
    assert.equal(harness.launcher.activeCount(), 4)
    assert.deepEqual(results.map(raw => JSON.parse(raw).status), ['running', 'running', 'running', 'running'])
    await assert.rejects(
      () => harness.start.execute({ agent: 'codex', prompt: 'fifth' }, sessionExec('session-1')),
      /Too many external agent runs are active \(limit 4\)/,
    )
    assert.equal(controlled.calls.length, 4)
    const stopped = JSON.parse(await harness.stop.execute({ runId: ids[0] }, sessionExec('session-1')))
    assert.equal(stopped.status, 'failed')
    assert.equal(stopped.errorCode, 'cancelled')
    const replacement = JSON.parse(await harness.start.execute(
      { agent: 'codex', prompt: 'replacement' },
      sessionExec('session-1'),
    ))
    assert.equal(replacement.status, 'running')
    assert.equal(harness.launcher.activeCount(), 4)
  } finally {
    harness.launcher.stop()
  }
})

test('wait_external_agent reports running, done, failed and timeout states without cancelling on timeout', async () => {
  const controlled = createControlledRunner()
  const harness = createAsyncHarness({ runners: { codex: controlled.runner } })
  try {
    const startedA = JSON.parse(await harness.start.execute({ agent: 'codex', prompt: 'task A' }, createExec()))
    const startedB = JSON.parse(await harness.start.execute({ agent: 'codex', prompt: 'task B' }, createExec()))

    const timedOut = JSON.parse(await harness.wait.execute(
      { runIds: [startedA.runId], timeoutMs: 20 },
      createExec(),
    ))
    assert.equal(timedOut.allDone, false)
    assert.equal(timedOut.timedOut, true)
    assert.equal(timedOut.runs.length, 1)
    assert.equal(timedOut.runs[0].runId, startedA.runId)
    assert.equal(timedOut.runs[0].status, 'running')
    assert.equal('finalText' in timedOut.runs[0], false)
    assert.equal(harness.launcher.activeCount(), 2)
    assert.equal(harness.launcher.getRun(startedA.runId, 'session-1').status, 'running')

    controlled.pending.get('task B').resolve({ status: 'completed', finalText: 'B completed' })
    const partial = JSON.parse(await harness.wait.execute(
      { runIds: [startedA.runId, startedB.runId], timeoutMs: 30 },
      createExec(),
    ))
    assert.equal(partial.allDone, false)
    assert.deepEqual(partial.runs.map(item => item.runId), [startedA.runId, startedB.runId])
    assert.equal(partial.runs[0].status, 'running')
    assert.equal(partial.runs[1].status, 'done')
    assert.equal(partial.runs[1].finalText, 'B completed')
    assert.equal(partial.runs[1].summary, 'B completed')

    controlled.pending.get('task A').reject(new LaunchFailure('protocol', 'bad frame'))
    const failed = JSON.parse(await harness.wait.execute(
      { runIds: [startedA.runId, startedB.runId] },
      createExec(),
    ))
    assert.equal(failed.allDone, true)
    assert.equal(failed.timedOut, false)
    assert.deepEqual(failed.runs.map(item => item.runId), [startedA.runId, startedB.runId])
    assert.equal(failed.runs[0].status, 'failed')
    assert.equal(failed.runs[0].errorCode, 'protocol')
    assert.equal(failed.runs[0].error, 'The external agent protocol failed.')
    assert.equal(failed.runs[0].errorDetail, 'bad frame')
    assert.equal('finalText' in failed.runs[0], false)
    assert.equal(failed.runs[1].status, 'done')
  } finally {
    harness.launcher.stop()
  }
})

test('wait, stop, list and start reject cross-session or unknown runs and validate inputs', async () => {
  const controlled = createControlledRunner()
  const harness = createAsyncHarness({ runners: { codex: controlled.runner } })
  try {
    const started = JSON.parse(await harness.start.execute({ agent: 'codex', prompt: 'owned run' }, sessionExec('session-1')))
    const other = sessionExec('session-2')

    await assert.rejects(() => harness.wait.execute({}, createExec()), /runIds must be a non-empty array/)
    await assert.rejects(() => harness.wait.execute({ runIds: [] }, createExec()), /runIds must be a non-empty array/)
    await assert.rejects(() => harness.wait.execute({ runIds: [''] }, createExec()), /non-empty string/)
    for (const timeoutMs of [-1, 600001, 1.5, '1000', Number.NaN]) {
      await assert.rejects(
        () => harness.wait.execute({ runIds: [started.runId], timeoutMs }, createExec()),
        /timeoutMs must be an integer between 0 and 600000/,
      )
    }
    await assert.rejects(
      () => harness.wait.execute({ runIds: [started.runId] }, other),
      /not found for the current session/,
    )
    await assert.rejects(
      () => harness.wait.execute({ runIds: ['unknown-run'] }, createExec()),
      /not found for the current session/,
    )
    await assert.rejects(
      () => harness.stop.execute({ runId: started.runId }, other),
      /not found for the current session/,
    )
    await assert.rejects(
      () => harness.stop.execute({ runId: 'unknown-run' }, createExec()),
      /not found for the current session/,
    )
    await assert.rejects(() => harness.stop.execute({ runId: '' }, createExec()), /runId must be a non-empty string/)
    await assert.rejects(
      () => harness.stop.execute({ runId: started.runId }, { signal: new AbortController().signal }),
      /requires a calling agent session/,
    )
    assert.deepEqual(JSON.parse(await harness.listRuns.execute({}, other)).runs, [])
    assert.deepEqual(JSON.parse(await harness.listRuns.execute({}, createExec())).runs.map(item => item.runId), [started.runId])
    assert.equal(harness.launcher.activeCount(), 1)
    assert.equal(harness.launcher.getRun(started.runId, 'session-1').status, 'running')

    let waitPromise = harness.wait.execute({ runIds: [started.runId], timeoutMs: 5000 }, sessionExec('session-1'))
    const stopped = JSON.parse(await harness.stop.execute({ runId: started.runId }, sessionExec('session-1')))
    assert.equal(stopped.runId, started.runId)
    assert.equal(stopped.status, 'failed')
    assert.equal(stopped.errorCode, 'cancelled')
    assert.equal(stopped.error, 'The run was cancelled.')
    const waited = JSON.parse(await waitPromise)
    assert.equal(waited.allDone, true)
    assert.equal(waited.runs[0].status, 'failed')
    assert.equal(waited.runs[0].errorCode, 'cancelled')
    await assert.rejects(
      () => harness.stop.execute({ runId: started.runId }, sessionExec('session-1')),
      /not running/,
    )
    waitPromise = harness.wait.execute({ runIds: [started.runId], timeoutMs: 1000 }, sessionExec('session-1'))
    const afterStop = JSON.parse(await waitPromise)
    assert.equal(afterStop.allDone, true)
    assert.equal(afterStop.runs[0].status, 'failed')
  } finally {
    harness.launcher.stop()
  }
})

test('list_external_agent_runs lists only the current session, newest first, with safe fields', async () => {
  let tick = 1000
  const controlled = createControlledRunner()
  const harness = createAsyncHarness({
    runners: { codex: controlled.runner },
    now: () => { tick += 10; return tick },
  })
  try {
    const first = JSON.parse(await harness.start.execute({ agent: 'codex', prompt: 'first done task' }, sessionExec('session-1')))
    const other = JSON.parse(await harness.start.execute({ agent: 'codex', prompt: 'other session task' }, sessionExec('session-2')))
    const second = JSON.parse(await harness.start.execute({ agent: 'codex', prompt: 'second running task' }, sessionExec('session-1')))
    const third = JSON.parse(await harness.start.execute({ agent: 'codex', prompt: 'third failed task' }, sessionExec('session-1')))

    controlled.pending.get('first done task').resolve({ status: 'completed', finalText: 'first summary text' })
    controlled.pending.get('third failed task').reject(new LaunchFailure('timeout', 'took too long'))
    await harness.launcher.waitRuns([first.runId, third.runId], 'session-1', { timeoutMs: 1000 })

    const mine = JSON.parse(await harness.listRuns.execute({}, sessionExec('session-1')))
    assert.deepEqual(mine.runs.map(item => item.runId), [third.runId, second.runId, first.runId])
    const forbidden = ['controller', 'promise', 'timer', 'unlinkSignal', 'resolveSettled', 'settled', 'result']
    for (const item of mine.runs) {
      for (const key of forbidden) assert.equal(key in item, false)
      assert.equal(item.harness, 'codex')
      assert.equal(item.model, 'gpt-x')
      assert.equal(item.effort, 'high')
      assert.equal(item.directory, path.join('C:', 'work'))
      assert.equal(typeof item.startedAt, 'number')
      assert.equal(typeof item.updatedAt, 'number')
      assert.match(item.title, /task/)
    }
    assert.equal(mine.runs[0].status, 'failed')
    assert.equal(mine.runs[0].errorCode, 'timeout')
    assert.equal(mine.runs[0].error, 'The run timed out.')
    assert.equal(mine.runs[0].errorDetail, 'took too long')
    assert.equal(mine.runs[1].status, 'running')
    assert.equal('finalText' in mine.runs[1], false)
    assert.equal('summary' in mine.runs[1], false)
    assert.equal(mine.runs[2].status, 'done')
    assert.equal(mine.runs[2].summary, 'first summary text')
    assert.equal('finalText' in mine.runs[2], false)

    const others = JSON.parse(await harness.listRuns.execute({}, sessionExec('session-2')))
    assert.deepEqual(others.runs.map(item => item.runId), [other.runId])
    assert.equal(others.runs[0].status, 'running')
  } finally {
    harness.launcher.stop()
  }
})

test('list_external_agent_runs with runId returns recent observed steps with limits and copies', async () => {
  let tick = 1000
  const controlled = createControlledRunner()
  const harness = createAsyncHarness({
    runners: { codex: controlled.runner },
    now: () => { tick += 10; return tick },
  })
  try {
    const started = JSON.parse(await harness.start.execute({ agent: 'codex', prompt: 'inspect steps' }, sessionExec('session-1')))
    const run = harness.launcher.runs.get(started.runId)
    run.observedSteps = makeObservedSteps(25)
    const list = async (args) => JSON.parse(await harness.listRuns.execute(args, sessionExec('session-1')))

    const withoutRunId = await list({ recentSteps: 5 })
    assert.equal(withoutRunId.runs.length, 1)
    for (const key of ['steps', 'totalSteps', 'stepsTruncated']) {
      assert.equal(key in withoutRunId.runs[0], false)
    }

    const defaults = await list({ runId: started.runId })
    assert.equal(defaults.runs.length, 1)
    assert.equal(defaults.runs[0].steps.length, 10)
    assert.equal(defaults.runs[0].totalSteps, 25)
    assert.equal(defaults.runs[0].stepsTruncated, true)
    assert.deepEqual(defaults.runs[0].steps.map(step => step.at), [1015, 1016, 1017, 1018, 1019, 1020, 1021, 1022, 1023, 1024])
    for (const step of defaults.runs[0].steps) {
      assert.deepEqual(Object.keys(step).sort(), ['at', 'error', 'kind', 'status', 'text', 'tools'])
      for (const key of ['think', 'rawType', 'index', 'tokens', 'durationMs']) {
        assert.equal(key in step, false)
      }
      assert.ok(step.text.length <= 200)
      assert.ok(step.error.length <= 200)
      for (const tool of step.tools) {
        assert.deepEqual(Object.keys(tool).sort(), ['args', 'name', 'status'])
        assert.equal('callId' in tool, false)
      }
    }
    const lastStep = defaults.runs[0].steps[defaults.runs[0].steps.length - 1]
    assert.equal(lastStep.kind, 'tool_call')
    assert.equal(lastStep.text.length, 200)
    assert.equal(lastStep.error.length, 200)
    assert.deepEqual(lastStep.tools, [{ name: 'shell', args: 'a'.repeat(160), status: 'running' }])

    const zero = await list({ runId: started.runId, recentSteps: 0 })
    for (const key of ['steps', 'totalSteps', 'stepsTruncated']) {
      assert.equal(key in zero.runs[0], false)
    }
    for (const value of [-1, 'abc', Number.NaN, null]) {
      const result = await list({ runId: started.runId, recentSteps: value })
      assert.equal('steps' in result.runs[0], false, 'invalid recentSteps ' + String(value) + ' omits steps')
      assert.equal('totalSteps' in result.runs[0], false)
      assert.equal('stepsTruncated' in result.runs[0], false)
    }
    assert.equal((await list({ runId: started.runId, recentSteps: 50 })).runs[0].steps.length, 20)
    const fractional = await list({ runId: started.runId, recentSteps: 3.9 })
    assert.equal(fractional.runs[0].steps.length, 3)
    assert.deepEqual(fractional.runs[0].steps.map(step => step.at), [1022, 1023, 1024])

    const before = JSON.stringify(run.observedSteps)
    const copy = await list({ runId: started.runId, recentSteps: 2 })
    copy.runs[0].steps[0].text = 'mutated'
    copy.runs[0].steps[1].tools[0].name = 'mutated'
    copy.runs[0].steps[1].tools.push({ name: 'extra', args: '', status: 'done' })
    copy.runs[0].steps[1].status = 'failed'
    assert.equal(JSON.stringify(run.observedSteps), before)

    run.observedSteps = makeObservedSteps(3)
    const small = await list({ runId: started.runId })
    assert.equal(small.runs[0].steps.length, 3)
    assert.equal(small.runs[0].totalSteps, 3)
    assert.equal(small.runs[0].stepsTruncated, false)

    controlled.pending.get('inspect steps').resolve({ status: 'completed', finalText: 'done text' })
    await harness.launcher.waitRuns([started.runId], 'session-1', { timeoutMs: 1000 })
    const ended = await list({ runId: started.runId, recentSteps: 1 })
    assert.equal(ended.runs.length, 1)
    assert.equal(ended.runs[0].status, 'done')
    assert.equal(ended.runs[0].steps.length, 1)
    assert.equal(ended.runs[0].totalSteps, 3)
  } finally {
    harness.launcher.stop()
  }
})

test('list_external_agent_runs with runId enforces ownership and keeps steps after warningTimeout', async () => {
  let clock = 100000
  const controlled = createControlledRunner()
  const harness = createAsyncHarness({
    runners: { codex: controlled.runner },
    now: () => clock,
  })
  try {
    const mine = JSON.parse(await harness.start.execute({ agent: 'codex', prompt: 'mine' }, sessionExec('session-1')))
    const other = JSON.parse(await harness.start.execute({ agent: 'codex', prompt: 'other' }, sessionExec('session-2')))

    await assert.rejects(
      () => harness.listRuns.execute({ runId: other.runId }, sessionExec('session-1')),
      /not found for the current session/,
    )
    await assert.rejects(
      () => harness.listRuns.execute({ runId: 'unknown-run' }, sessionExec('session-1')),
      /not found for the current session/,
    )
    await assert.rejects(
      () => harness.listRuns.execute({ runId: '' }, sessionExec('session-1')),
      /runId must be a non-empty string/,
    )
    await assert.rejects(
      () => harness.listRuns.execute({ runId: mine.runId }, { signal: new AbortController().signal }),
      /requires a calling agent session/,
    )
    assert.deepEqual(JSON.parse(await harness.listRuns.execute({}, sessionExec('session-2'))).runs.map(item => item.runId), [other.runId])

    const run = harness.launcher.runs.get(mine.runId)
    run.observedSteps = makeObservedSteps(3)
    const running = JSON.parse(await harness.listRuns.execute({ runId: mine.runId, recentSteps: 2 }, sessionExec('session-1')))
    assert.equal(running.runs.length, 1)
    assert.equal(running.runs[0].status, 'running')
    assert.equal(running.runs[0].steps.length, 2)
    assert.equal(running.runs[0].totalSteps, 3)
    assert.equal(running.runs[0].stepsTruncated, true)

    clock += 16 * 60 * 1000
    harness.launcher.autoStopForWarningTimeout(run)
    assert.equal(run.status, 'failed')
    assert.equal(run.errorCode, 'warningTimeout')
    const stopped = JSON.parse(await harness.listRuns.execute({ runId: mine.runId }, sessionExec('session-1')))
    assert.equal(stopped.runs.length, 1)
    assert.equal(stopped.runs[0].status, 'failed')
    assert.equal(stopped.runs[0].errorCode, 'warningTimeout')
    assert.equal(stopped.runs[0].steps.length, 3)
    assert.equal(stopped.runs[0].totalSteps, 3)
    assert.equal(stopped.runs[0].stepsTruncated, false)
    await assert.rejects(
      () => harness.listRuns.execute({ runId: other.runId }, sessionExec('session-1')),
      /not found for the current session/,
    )
  } finally {
    harness.launcher.stop()
  }
})
