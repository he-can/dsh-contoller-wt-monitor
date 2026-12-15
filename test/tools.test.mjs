import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import {
  createExternalToolDefinitions, formatModelList, LIST_TOOL_NAME, RUN_TOOL_NAME,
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

function createDefinitions({ launcher, store = createStore(), options = liveOptions, cfg = config, getDirectory = () => path.join('C:', 'work') } = {}) {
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
  })
  return {
    definitions,
    list: definitions.find(item => item.name === LIST_TOOL_NAME),
    run: definitions.find(item => item.name === RUN_TOOL_NAME),
    calls,
  }
}

test('tool schemas expose no permission parameter and require agent and prompt', () => {
  const { definitions, list, run } = createDefinitions()
  assert.deepEqual(definitions.map(item => item.name), [LIST_TOOL_NAME, RUN_TOOL_NAME])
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
  assert.equal(run.output.schema.type, 'string')
  assert.equal(typeof run.output.render, 'function')
  assert.equal(typeof run.execute, 'function')
  const rendered = run.output.render({}, 'hello')
  assert.deepEqual(rendered, [{ type: 'text', text: 'hello' }])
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
