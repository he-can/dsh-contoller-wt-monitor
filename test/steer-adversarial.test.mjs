import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import {
  CLEANUP_WORKSPACE_TOOL_NAME, CONTINUE_TOOL_NAME, LIST_RUNS_TOOL_NAME, LIST_TOOL_NAME, RUN_TOOL_NAME, START_TOOL_NAME,
  STEER_TOOL_NAME, STOP_TOOL_NAME, WAIT_TOOL_NAME, createExternalToolDefinitions,
} from '../lib/ai-tools.js'
import { COMPLETION_BATCH_MS, Launcher, MAX_PROMPT_CHARS } from '../lib/launcher.js'
import { LaunchFailure } from '../lib/failure.js'

const WORK = path.join('C:', 'adversarial-work')
const flush = () => new Promise((resolve) => setImmediate(resolve))

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function createScriptedRunner() {
  const calls = []
  const runner = (options) => {
    const entry = deferred()
    calls.push({ options, ...entry })
    return entry.promise
  }
  return { runner, calls }
}

function createFakeTimers() {
  let nextId = 1
  const timeouts = new Map()
  const intervals = new Map()
  return {
    timers: {
      setInterval(handler, ms) {
        const handle = { id: nextId++, handler, ms, unref() {} }
        intervals.set(handle.id, handle)
        return handle
      },
      clearInterval(handle) {
        if (handle) intervals.delete(handle.id)
      },
      setTimeout(handler, ms) {
        const handle = { id: nextId++, handler, ms, cleared: false, unref() {} }
        timeouts.set(handle.id, handle)
        return handle
      },
      clearTimeout(handle) {
        if (!handle) return
        handle.cleared = true
        timeouts.delete(handle.id)
      },
    },
    pending() { return [...timeouts.values()] },
    fire(handle) {
      if (!handle || handle.cleared) return
      timeouts.delete(handle.id)
      handle.cleared = true
      handle.handler()
    },
  }
}

const liveOptions = {
  generatedAt: 1,
  defaultPermission: 'readonly',
  harnesses: {
    antigravity: {
      source: 'live',
      defaultModel: 'gemini-4-neon',
      defaultEffort: 'high',
      models: [{ id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: [{ id: 'high' }, { id: 'low' }], defaultEffort: 'high' }],
    },
    codex: {
      source: 'live',
      defaultModel: 'gpt-x',
      defaultEffort: 'high',
      models: [{ id: 'gpt-x', name: 'gpt-x', efforts: [{ id: 'high' }, { id: 'low' }], defaultEffort: 'high' }],
    },
  },
}

const unusedRunner = async () => { throw new Error('unexpected runner call') }

function createLauncher({ codex, antigravity, config = {}, notifyCompletion, timers, now, defaultsStore, notify, monitor } = {}) {
  let tick = 100000
  return new Launcher({
    monitor: monitor || { sessionCwd: () => WORK },
    config: { launchTimeoutMs: 60000, ...config },
    now: now || (() => { tick += 10; return tick }),
    probe: {
      antigravity: async () => liveOptions.harnesses.antigravity,
      codex: async () => liveOptions.harnesses.codex,
    },
    runners: { codex: codex || unusedRunner, antigravity: antigravity || unusedRunner },
    ...(notifyCompletion ? { notifyCompletion } : {}),
    ...(notify ? { notify } : {}),
    ...(timers ? { timers } : {}),
    ...(defaultsStore ? { defaultsStore } : {}),
  })
}

function runInput(harness, prompt, extra = {}) {
  return {
    sessionId: 'sess',
    harness,
    model: harness === 'codex' ? 'gpt-x' : 'gemini-4-neon',
    effort: 'high',
    permission: 'readonly',
    prompt,
    ...extra,
  }
}

function startBackground(launcher, harness, prompt, extra = {}) {
  return launcher.startBackground(runInput(harness, prompt, extra), { cwd: extra.cwd || WORK })
}

function sessionExec(sessionId) {
  return { agent: { session: { id: sessionId } }, signal: new AbortController().signal }
}

function createTools(launcher, { defaultsStore, config = {} } = {}) {
  const store = defaultsStore || { value: { version: 1, harnesses: {} }, read() { return this.value } }
  const definitions = createExternalToolDefinitions({
    launcher,
    defaultsStore: store,
    monitor: { sessionCwd: () => WORK },
    config: { defaultPermission: 'readonly', launchTimeoutMs: 60000, ...config },
    getDirectory: () => WORK,
  })
  return { definitions, byName: (name) => definitions.find((definition) => definition.name === name), store }
}

const pickSettings = (options) => ({
  allowSubagents: options.subagents.allowSubagents,
  maxDepth: options.subagents.maxDepth,
  maxConcurrent: options.subagents.maxConcurrent,
})

const TOOL_NAMES = [
  LIST_TOOL_NAME, RUN_TOOL_NAME, START_TOOL_NAME, WAIT_TOOL_NAME, LIST_RUNS_TOOL_NAME, STOP_TOOL_NAME,
  STEER_TOOL_NAME, CONTINUE_TOOL_NAME, CLEANUP_WORKSPACE_TOOL_NAME,
]

test('tool schemas keep the nine-tool contract and reject malformed run instructions before touching the launcher', async () => {
  const agy = createScriptedRunner()
  const launcher = createLauncher({ antigravity: agy.runner })
  try {
    const { definitions, byName } = createTools(launcher)
    assert.deepEqual(TOOL_NAMES, [
      'list_external_agent_models', 'run_external_agent', 'start_external_agent', 'wait_external_agent',
      'list_external_agent_runs', 'stop_external_agent', 'steer_external_agent', 'continue_external_agent',
      'cleanup_external_agent_workspace',
    ])
    assert.deepEqual(definitions.map((definition) => definition.name), TOOL_NAMES)
    assert.deepEqual(definitions.slice(0, 6).map((definition) => definition.name), TOOL_NAMES.slice(0, 6))
    const steerTool = byName(STEER_TOOL_NAME)
    const continueTool = byName(CONTINUE_TOOL_NAME)
    for (const tool of [steerTool, continueTool]) {
      assert.equal(tool.parameters.type, 'object')
      assert.equal(tool.parameters.additionalProperties, false)
      assert.deepEqual(Object.keys(tool.parameters.properties).sort(), ['prompt', 'runId'])
      assert.deepEqual(tool.parameters.required, ['runId', 'prompt'])
      for (const forbidden of ['permission', 'model', 'effort', 'directory', 'agent', 'harness', 'cwd', 'approvalPolicy', 'sandbox']) {
        assert.equal(forbidden in tool.parameters.properties, false, `${tool.name} must not expose ${forbidden}`)
      }
    }

    const run = startBackground(launcher, 'antigravity', 'validation target')
    agy.calls[0].options.onStart('conv-validation')
    const exec = sessionExec('sess')
    const badRunIds = [undefined, null, '', '   ', '\t\n', 42, {}, ['id'], new String('run')]
    const badPrompts = [undefined, null, '', ' \t\r\n ', 7, true, {}, ['x'], new String('text')]
    let rejected = 0
    for (const tool of [steerTool, continueTool]) {
      for (const args of [undefined, null, {}, { prompt: 'x' }, { runId: ' ', prompt: 'x' }]) {
        await assert.rejects(() => tool.execute(args, exec), /runId must be a non-empty string/)
        rejected += 1
      }
      await assert.rejects(() => tool.execute({ runId: run.id }, exec), /prompt cannot be empty/)
      rejected += 1
      for (const runId of badRunIds) {
        await assert.rejects(() => tool.execute({ runId, prompt: 'x' }, exec), /runId must be a non-empty string/)
        rejected += 1
      }
      for (const prompt of badPrompts) {
        await assert.rejects(() => tool.execute({ runId: run.id, prompt }, exec), /prompt cannot be empty/)
        rejected += 1
      }
      await assert.rejects(
        () => tool.execute({ runId: run.id, prompt: 'x'.repeat(MAX_PROMPT_CHARS + 1) }, exec),
        (error) => error.message.includes('prompt is too long') && error.message.includes(String(MAX_PROMPT_CHARS + 1)),
      )
      rejected += 1
      for (const badExec of [undefined, null, {}, { agent: null }, { agent: {} }, { agent: { session: {} } }, { agent: { session: { id: '' } } }, { agent: { session: { id: null } } }]) {
        await assert.rejects(
          () => tool.execute({ runId: run.id, prompt: 'valid prompt' }, badExec),
          new RegExp(tool.name + ' requires a calling agent session'),
        )
        rejected += 1
      }
      await assert.rejects(
        () => tool.execute({ runId: run.id, prompt: 'x'.repeat(MAX_PROMPT_CHARS + 1) }, undefined),
        /prompt is too long/,
        'argument validation precedes session lookup',
      )
    }
    assert.ok(rejected >= 50)
    assert.equal(agy.calls.length, 1, 'invalid instructions never start another round')
    assert.deepEqual(run.pendingInstructions, [])
    assert.equal(run.status, 'running')

    const boundaryPrompt = ' ' + 'x'.repeat(MAX_PROMPT_CHARS - 1)
    assert.equal(boundaryPrompt.length, MAX_PROMPT_CHARS)
    const accepted = JSON.parse(await steerTool.execute({ runId: `  ${run.id}  `, prompt: boundaryPrompt }, exec))
    assert.equal(accepted.runId, run.id)
    assert.equal(accepted.delivery, 'queued')
    assert.deepEqual(run.pendingInstructions, [boundaryPrompt], 'exactly MAX_PROMPT_CHARS is accepted and the raw prompt is preserved')
  } finally {
    launcher.stop()
  }
})

test('steer and continue ignore privileged override arguments and keep the original readonly run snapshot', async () => {
  const codex = createScriptedRunner()
  const originalSaved = {
    version: 1,
    harnesses: { codex: { allowSubagents: true, maxDepth: 3, maxConcurrent: 2 } },
    autoCompactThresholdTokens: 333000,
  }
  const defaultsStore = { value: originalSaved, read() { return this.value } }
  const launcher = createLauncher({ codex: codex.runner, defaultsStore })
  try {
    const { byName } = createTools(launcher, { defaultsStore })
    const startTool = byName(START_TOOL_NAME)
    const steerTool = byName(STEER_TOOL_NAME)
    const continueTool = byName(CONTINUE_TOOL_NAME)
    const exec = sessionExec('sess')
    const started = JSON.parse(await startTool.execute({ agent: 'codex', prompt: 'initial readonly task', model: 'gpt-x', effort: 'high' }, exec))
    const first = codex.calls[0].options
    assert.equal(first.permission, 'readonly')
    assert.equal(first.cwd, WORK)
    assert.equal(first.autoCompactThresholdTokens, 333000)
    const privilegeAttempt = {
      permission: 'allow', model: 'evil-model', effort: 'low', directory: path.join('C:', 'hijack'),
      cwd: path.join('C:', 'hijack'), harness: 'antigravity', agent: 'antigravity', approvalPolicy: 'never', sandbox: 'danger-full-access',
    }
    const steerResult = JSON.parse(await steerTool.execute({
      runId: started.runId, prompt: '  additional focus  ', ...privilegeAttempt,
    }, exec))
    assert.equal(steerResult.runId, started.runId)
    assert.equal(steerResult.harness, 'codex')
    assert.equal(steerResult.status, 'running')
    assert.equal(steerResult.delivery, 'queued')
    assert.deepEqual(codex.calls[0].options, first)
    assert.deepEqual(steerResult.permission, undefined)
    assert.equal('permission' in steerResult, false)

    first.onStart('thread-auth')
    codex.calls[0].resolve({ status: 'completed', finalText: 'first done' })
    await flush()
    assert.equal(codex.calls.length, 2, 'queued steer starts the next turn on the same runner')
    const second = codex.calls[1].options
    assert.equal(second.prompt, '  additional focus  ', 'the instruction is passed through without rewriting')
    assert.equal(second.resumeThreadId, 'thread-auth')
    assert.equal('resumeSessionId' in second, false)
    assert.equal(second.cwd, WORK)
    assert.equal(second.model, 'gpt-x')
    assert.equal(second.effort, 'high')
    assert.equal(second.permission, 'readonly', 'steer cannot elevate permission')
    assert.equal(second.autoCompactThresholdTokens, 333000)
    assert.deepEqual(pickSettings(second), { allowSubagents: true, maxDepth: 3, maxConcurrent: 2 })
    codex.calls[1].resolve({ status: 'completed', finalText: 'second done' })
    await flush()
    assert.equal(runStatus(launcher, started.runId), 'done')

    const continued = JSON.parse(await continueTool.execute({
      runId: started.runId, prompt: '  explicit resume  ', ...privilegeAttempt,
    }, exec))
    assert.equal(continued.runId, started.runId)
    assert.equal(continued.status, 'running')
    assert.equal(continued.turn, 3)
    assert.equal(continued.model, 'gpt-x')
    assert.equal(continued.effort, 'high')
    assert.equal(continued.directory, WORK)
    assert.equal('permission' in continued, false)
    assert.equal('model' in privilegeAttempt && continued.model === privilegeAttempt.model, false)
    await flush()
    assert.equal(codex.calls.length, 3)
    const third = codex.calls[2].options
    assert.equal(third.prompt, '  explicit resume  ')
    assert.equal(third.resumeThreadId, 'thread-auth')
    assert.equal('resumeSessionId' in third, false)
    assert.equal(third.cwd, WORK)
    assert.equal(third.model, 'gpt-x')
    assert.equal(third.effort, 'high')
    assert.equal(third.permission, 'readonly', 'continue cannot elevate permission')
    assert.equal(third.autoCompactThresholdTokens, 333000)
    assert.deepEqual(pickSettings(third), { allowSubagents: true, maxDepth: 3, maxConcurrent: 2 })
    assert.equal(launcher.runs.size, 1, 'steer and continue never create a second run record')
    codex.calls[2].resolve({ status: 'completed', finalText: 'third done' })
    const settled = await launcher.waitRuns([started.runId], 'sess', { timeoutMs: 1000 })
    assert.equal(settled.runs[0].status, 'done')
    assert.equal(settled.runs[0].finalText, 'third done')
    assert.equal(settled.runs[0].turnCount, 3)
    assert.equal(settled.runs[0].model, 'gpt-x')
    assert.equal(settled.runs[0].effort, 'high')
    assert.equal(settled.runs[0].directory, WORK)
    assert.equal('permission' in settled.runs[0], false)
  } finally {
    launcher.stop()
  }
})

function runStatus(launcher, runId) {
  return launcher.runs.get(runId).status
}

test('cancel in the same tick as turn completion drops queued steers and a later continue runs only its own prompt', async () => {
  const agy = createScriptedRunner()
  const launcher = createLauncher({ antigravity: agy.runner })
  try {
    const run = startBackground(launcher, 'antigravity', 'initial cancel race')
    agy.calls[0].options.onStart('conv-cancel-race')
    assert.deepEqual(await launcher.steerRun(run.id, 'sess', 'queued A'), { delivery: 'queued' })
    assert.deepEqual(await launcher.steerRun(run.id, 'sess', 'queued B'), { delivery: 'queued' })
    assert.deepEqual(run.pendingInstructions, ['queued A', 'queued B'])
    const oldPromise = run.promise
    agy.calls[0].resolve({ stopReason: 'end_turn', finalText: 'late round one answer' })
    launcher.cancel(run.id, 'sess')
    assert.equal(run.status, 'failed')
    assert.equal(run.errorCode, 'cancelled')
    assert.deepEqual(run.pendingInstructions, [])
    const oldResult = await oldPromise
    assert.equal(oldResult.status, 'failed')
    assert.equal(oldResult.errorCode, 'cancelled')
    await flush()
    assert.equal(agy.calls.length, 1, 'neither queued steer may start after the cancellation')
    assert.equal(run.finalText, '')

    launcher.continueRun(run.id, 'sess', 'only explicit continuation')
    assert.equal(run.status, 'running')
    assert.equal(run.turnCount, 2)
    await flush()
    assert.equal(agy.calls.length, 2)
    assert.equal(agy.calls[1].options.prompt, 'only explicit continuation')
    assert.equal(agy.calls[1].options.resumeSessionId, 'conv-cancel-race')
    assert.equal(run.externalId, 'conv-cancel-race')
    assert.deepEqual(run.pendingInstructions, [])
    agy.calls[1].resolve({ stopReason: 'end_turn', finalText: 'explicit answer' })
    const final = await run.promise
    assert.equal(final.status, 'done')
    assert.equal(final.finalText, 'explicit answer')
    assert.equal(final.turnCount, 2)
    assert.equal(agy.calls.length, 2)
  } finally {
    launcher.stop()
  }
})

test('two explicit continues after done advance to turnCount 3 with inherited settings and notify once at the final terminal state', async () => {
  const fake = createFakeTimers()
  const notices = []
  const codex = createScriptedRunner()
  const originalSaved = {
    version: 1,
    harnesses: { codex: { allowSubagents: true, maxDepth: 3, maxConcurrent: 2 } },
    autoCompactThresholdTokens: 333000,
  }
  const defaultsStore = { value: originalSaved, read() { return this.value } }
  const launcher = createLauncher({
    codex: codex.runner,
    defaultsStore,
    timers: fake.timers,
    notifyCompletion: (sessionId, text) => { notices.push({ sessionId, text }) },
  })
  try {
    const run = startBackground(launcher, 'codex', 'original background task')
    const startedAt = run.startedAt
    codex.calls[0].options.onStart('thread-two-continues')
    codex.calls[0].resolve({ status: 'completed', finalText: 'original answer' })
    await run.promise
    assert.equal(run.status, 'done')
    let completionTimers = fake.pending().filter((handle) => handle.ms === COMPLETION_BATCH_MS)
    assert.equal(completionTimers.length, 1)
    const originalNoticeTimer = completionTimers[0]

    defaultsStore.value = {
      version: 1,
      harnesses: { codex: { allowSubagents: false, maxDepth: 0, maxConcurrent: 1 } },
      autoCompactThresholdTokens: 111000,
    }
    launcher.continueRun(run.id, 'sess', 'explicit second turn')
    assert.equal(run.status, 'running')
    assert.equal(run.turnCount, 2)
    assert.equal(originalNoticeTimer.cleared, true, 'the previous terminal notice is dropped when continuing')
    assert.equal(fake.pending().filter((handle) => handle.ms === COMPLETION_BATCH_MS).length, 0)
    assert.equal(run.startedAt, startedAt)
    assert.equal(run.background, true)
    assert.equal(run.completionNotified, false)
    await flush()
    assert.equal(codex.calls.length, 2)
    const second = codex.calls[1].options
    assert.equal(second.prompt, 'explicit second turn')
    assert.equal(second.resumeThreadId, 'thread-two-continues')
    assert.equal('resumeSessionId' in second, false)
    assert.equal(second.cwd, WORK)
    assert.equal(second.model, 'gpt-x')
    assert.equal(second.effort, 'high')
    assert.equal(second.permission, 'readonly')
    assert.equal(second.autoCompactThresholdTokens, 333000)
    assert.deepEqual(pickSettings(second), { allowSubagents: true, maxDepth: 3, maxConcurrent: 2 })
    codex.calls[1].resolve({ status: 'completed', finalText: 'second turn answer' })
    await run.promise
    assert.equal(run.status, 'done')
    assert.equal(run.turnCount, 2)
    completionTimers = fake.pending().filter((handle) => handle.ms === COMPLETION_BATCH_MS)
    assert.equal(completionTimers.length, 1, 'the intermediate continued terminal state is pending but not yet sent')
    const secondNoticeTimer = completionTimers[0]
    assert.notEqual(secondNoticeTimer, originalNoticeTimer)
    assert.equal(notices.length, 0)

    launcher.continueRun(run.id, 'sess', 'explicit third turn')
    assert.equal(run.status, 'running')
    assert.equal(run.turnCount, 3)
    assert.equal(secondNoticeTimer.cleared, true, 'the pending intermediate notice is dropped by the next continue')
    assert.equal(fake.pending().filter((handle) => handle.ms === COMPLETION_BATCH_MS).length, 0)
    assert.equal(run.startedAt, startedAt)
    assert.equal(run.completionNotified, false)
    await flush()
    assert.equal(codex.calls.length, 3)
    const third = codex.calls[2].options
    assert.equal(third.prompt, 'explicit third turn')
    assert.equal(third.resumeThreadId, 'thread-two-continues')
    assert.equal('resumeSessionId' in third, false)
    assert.equal(third.cwd, WORK)
    assert.equal(third.model, 'gpt-x')
    assert.equal(third.effort, 'high')
    assert.equal(third.permission, 'readonly')
    assert.equal(third.autoCompactThresholdTokens, 333000)
    assert.deepEqual(pickSettings(third), { allowSubagents: true, maxDepth: 3, maxConcurrent: 2 })
    codex.calls[2].resolve({ status: 'completed', finalText: 'third turn final answer' })
    await run.promise
    assert.equal(run.status, 'done')
    assert.equal(run.finalText, 'third turn final answer')
    assert.equal(run.turnCount, 3)
    assert.equal(run.startedAt, startedAt)
    assert.equal(run.externalId, 'thread-two-continues')
    assert.equal(launcher.activeCount(), 0)
    assert.equal(launcher.runs.size, 1)
    assert.equal(codex.calls.length, 3)
    assert.deepEqual(run.pendingInstructions, [])
    completionTimers = fake.pending().filter((handle) => handle.ms === COMPLETION_BATCH_MS)
    assert.equal(completionTimers.length, 1, 'only the last terminal state schedules a completion notice')
    fake.fire(originalNoticeTimer)
    fake.fire(secondNoticeTimer)
    assert.equal(notices.length, 0, 'superseded terminal notices never send')
    fake.fire(completionTimers[0])
    assert.equal(notices.length, 1)
    assert.equal(notices[0].sessionId, 'sess')
    assert.ok(notices[0].text.includes(run.id))
    assert.ok(notices[0].text.includes('third turn final answer'))
    assert.equal(notices[0].text.includes('second turn answer'), false)
    assert.equal(notices[0].text.includes('original answer'), false)
    assert.equal(run.completionNotified, true)
    launcher.finishRun(run)
    fake.fire(completionTimers[0])
    assert.equal(notices.length, 1, 'repeated finish/fire cannot duplicate the final notice')
    assert.equal(fake.pending().length, 0)
    const view = launcher.getRun(run.id, 'sess')
    assert.equal(view.status, 'done')
    assert.equal(view.turnCount, 3)
    assert.equal(view.startedAt, startedAt)
    assert.equal(view.summary.includes('third turn final answer'), true)
    assert.equal(view.title.includes('original background task'), true)
  } finally {
    launcher.stop()
  }
})

test('a waitRuns snapshot from before a same-tick done-to-continue stays terminal and does not suppress the new completion', async () => {
  const fake = createFakeTimers()
  const notices = []
  const codex = createScriptedRunner()
  const launcher = createLauncher({
    codex: codex.runner,
    timers: fake.timers,
    notifyCompletion: (sessionId, text) => { notices.push({ sessionId, text }) },
  })
  try {
    const run = startBackground(launcher, 'codex', 'old generation wait snapshot')
    codex.calls[0].options.onStart('thread-wait-normal')
    const trigger = run.promise.then(() => launcher.continueRun(run.id, 'sess', 'continued after old done'))
    const oldWait = launcher.waitRuns([run.id], 'sess', { timeoutMs: 1000 })
    codex.calls[0].resolve({ status: 'completed', finalText: 'old generation final' })
    const oldResult = await oldWait
    await trigger
    assert.equal(oldResult.allDone, true)
    assert.equal(oldResult.timedOut, false)
    assert.equal(oldResult.runs.length, 1)
    assert.equal(oldResult.runs[0].runId, run.id)
    assert.equal(oldResult.runs[0].status, 'done')
    assert.equal(oldResult.runs[0].finalText, 'old generation final')
    assert.equal(oldResult.runs[0].summary, 'old generation final')
    assert.equal(oldResult.runs[0].turnCount, undefined)
    assert.equal(run.status, 'running', 'the live record is already continuing')
    assert.equal(run.turnCount, 2)
    assert.equal(run.generation, 2)
    assert.equal(run.finalText, '')
    assert.equal(oldResult.runs[0].status, 'done', 'the old wait result is an isolated view')
    assert.equal(oldResult.runs[0].finalText, 'old generation final')
    assert.equal(fake.pending().filter((handle) => handle.ms === COMPLETION_BATCH_MS).length, 0, 'continuing clears the old generation notice')
    await flush()
    assert.equal(codex.calls.length, 2)
    assert.equal(codex.calls[1].options.prompt, 'continued after old done')
    assert.equal(codex.calls[1].options.resumeThreadId, 'thread-wait-normal')
    codex.calls[1].resolve({ status: 'completed', finalText: 'new generation final' })
    await run.promise
    assert.equal(run.status, 'done')
    assert.equal(run.finalText, 'new generation final')
    assert.equal(run.turnCount, 2)
    assert.equal(notices.length, 0)
    const completionTimers = fake.pending().filter((handle) => handle.ms === COMPLETION_BATCH_MS)
    assert.equal(completionTimers.length, 1, 'the old waitRuns must not suppress the new generation completion notice')
    fake.fire(completionTimers[0])
    assert.equal(notices.length, 1)
    assert.ok(notices[0].text.includes('new generation final'))
    assert.equal(notices[0].text.includes('old generation final'), false)
    assert.equal(run.finalText, 'new generation final')
    const fresh = await launcher.waitRuns([run.id], 'sess', { timeoutMs: 1000 })
    assert.equal(fresh.allDone, true)
    assert.equal(fresh.timedOut, false)
    assert.equal(fresh.runs[0].status, 'done')
    assert.equal(fresh.runs[0].finalText, 'new generation final')
    assert.equal(fresh.runs[0].turnCount, 2)
    assert.equal(notices.length, 1, 'consuming the already-sent final result does not duplicate the notice')
  } finally {
    launcher.stop()
  }
})

test('continuing from the runner completion microtask snapshots the old done state for runAndWait before the finalizer runs', async () => {
  const codex = createScriptedRunner()
  const launcher = createLauncher({ codex: codex.runner })
  try {
    const blocking = launcher.runAndWait(runInput('codex', 'foreground first turn'), { cwd: WORK })
    const run = [...launcher.runs.values()][0]
    codex.calls[0].options.onStart('thread-finalizer-race')
    let returned = null
    let continued = null
    let spinError = null
    const continueBeforeFinalizer = () => {
      if (spinError) return
      if (run.status === 'done' && !run.settled) {
        try { continued = launcher.continueRun(run.id, 'sess', 'continued before finalizer') } catch (error) { spinError = error }
        return
      }
      queueMicrotask(continueBeforeFinalizer)
    }
    queueMicrotask(continueBeforeFinalizer)
    codex.calls[0].resolve({ status: 'completed', finalText: 'foreground first final' })
    returned = await blocking
    assert.equal(spinError, null, `continuing in the terminal-state window failed: ${spinError?.message}`)
    assert.equal(continued, run, 'continue returned the same run record')
    assert.notEqual(returned, run, 'runAndWait returns the frozen terminal snapshot once the generation advanced')
    assert.equal(Object.isFrozen(returned), true)
    assert.equal(returned.id, run.id)
    assert.equal(returned.status, 'done')
    assert.equal(returned.finalText, 'foreground first final')
    assert.equal(returned.turnCount, 1)
    assert.equal(run.status, 'running')
    assert.equal(run.generation, 2)
    assert.equal(run.turnCount, 2)
    assert.equal(run.finalText, '')
    await flush()
    assert.equal(codex.calls.length, 2)
    assert.equal(codex.calls[1].options.prompt, 'continued before finalizer')
    assert.equal(codex.calls[1].options.resumeThreadId, 'thread-finalizer-race')
    codex.calls[1].resolve({ status: 'completed', finalText: 'second generation final' })
    const final = await run.promise
    assert.equal(final, run)
    assert.equal(final.status, 'done')
    assert.equal(final.finalText, 'second generation final')
    assert.equal(final.turnCount, 2)
    assert.equal(returned.status, 'done')
    assert.equal(returned.finalText, 'foreground first final')
    assert.equal(codex.calls.length, 2)
  } finally {
    launcher.stop()
  }
})

test('queued next turns own fresh timeout deadlines; only the current round times out and remaining steers are discarded', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = []
  const runner = (options) => {
    const entry = deferred()
    calls.push({ options, ...entry })
    options.signal.addEventListener('abort', () => {
      entry.reject(new LaunchFailure(options.signal.reason === 'timeout' ? 'timeout' : 'cancelled', 'aborted'))
    }, { once: true })
    return entry.promise
  }
  const launcher = createLauncher({ antigravity: runner })
  launcher.config.launchTimeoutMs = 1000
  try {
    const run = startBackground(launcher, 'antigravity', 'timeout initial')
    const firstSignal = calls[0].options.signal
    calls[0].options.onStart('conv-timeout')
    assert.deepEqual(await launcher.steerRun(run.id, 'sess', 'queued A'), { delivery: 'queued' })
    assert.deepEqual(await launcher.steerRun(run.id, 'sess', 'queued B stays dropped'), { delivery: 'queued' })
    assert.deepEqual(run.pendingInstructions, ['queued A', 'queued B stays dropped'])
    t.mock.timers.tick(400)
    assert.equal(firstSignal.aborted, false, 'the first round has not exceeded its own deadline')
    calls[0].resolve({ stopReason: 'end_turn', finalText: 'first round done' })
    await flush()
    assert.equal(calls.length, 2)
    const secondSignal = calls[1].options.signal
    assert.notEqual(secondSignal, firstSignal)
    assert.equal(calls[1].options.prompt, 'queued A')
    assert.equal(calls[1].options.resumeSessionId, 'conv-timeout')
    assert.equal(run.turnCount, 2)
    assert.equal(run.status, 'running')
    assert.equal(run.finalText, '')

    t.mock.timers.tick(700)
    assert.equal(run.status, 'running', 'the old first-round deadline at t=1000 does not kill the second round')
    assert.equal(firstSignal.aborted, false, 'the old controller was never aborted')
    assert.equal(secondSignal.aborted, false, 'the new round still has 400ms of its own 1000ms deadline left')
    assert.deepEqual(run.pendingInstructions, ['queued B stays dropped'])
    t.mock.timers.tick(299)
    assert.equal(run.status, 'running')
    assert.equal(secondSignal.aborted, false)
    t.mock.timers.tick(1)
    assert.equal(secondSignal.aborted, true)
    assert.equal(secondSignal.reason, 'timeout')
    assert.equal(firstSignal.aborted, false)
    await flush()
    const settled = await run.promise
    assert.equal(settled.status, 'failed')
    assert.equal(settled.errorCode, 'timeout')
    assert.equal(settled.error, 'The run timed out.')
    assert.equal(settled.turnCount, 2, 'only the second round times out; the third never starts')
    assert.deepEqual(settled.pendingInstructions, [])
    assert.equal(calls.length, 2)
    assert.equal(launcher.activeCount(), 0)
  } finally {
    launcher.stop()
  }
})

test('an automatically queued next round clears a real watchdog warning episode and only new-timestamp repeated steps re-trigger it', async () => {
  let clock = 100000
  const fake = createFakeTimers()
  const notifications = []
  const codex = createScriptedRunner()
  let logRun = null
  const launcher = createLauncher({
    codex: codex.runner,
    timers: fake.timers,
    now: () => clock,
    config: { launchTimeoutMs: 600000, stallWarnAfterMs: 30000, watchdogIntervalMs: 5000, loopWarnRepeats: 5, warningAutoStopAfterMs: 60000 },
    notify: (run, warnings, text) => { notifications.push({ runId: run.id, code: warnings[0]?.code, text }) },
    monitor: {
      sessionCwd: () => WORK,
      snapshot: () => ({
        runs: logRun ? [logRun] : [],
        session: { id: 'sess', matchedCount: 0 },
        limits: { maxRuns: 30, lookbackHours: 24 },
        totalRecent: logRun ? 1 : 0,
        generatedAt: clock,
      }),
    },
  })
  const repeatedSteps = (startAt) => Array.from({ length: 5 }, (_, index) => ({
    kind: 'tool_call', at: startAt + index, status: 'done', tools: [{ name: 'shell', args: 'npm test', status: 'done' }],
  }))
  const logFor = (steps, updatedAt) => ({
    key: 'codex:thread-warning-rounds', harness: 'codex', externalId: 'thread-warning-rounds', status: 'running',
    title: 'warning round isolation', startedAt: 90000, updatedAt, matched: false, matchedTool: null,
    steps, tokens: { input: 0, cacheRead: 0, output: 0, total: 0 }, stepCount: steps.length, context: null,
  })
  try {
    const run = startBackground(launcher, 'codex', 'warning round isolation')
    codex.calls[0].options.onStart('thread-warning-rounds')
    logRun = logFor(repeatedSteps(95000), 96000)
    clock = 110000
    launcher.checkWatchdog()
    assert.equal(run.warnings.some((warning) => warning.code === 'possibleLoop'), true, 'the first round still warns on its original steps')
    assert.equal(notifications.length, 1)
    assert.equal(launcher.noteReminderDelivered('sess', notifications[0].text), true)
    const oldWarningTimer = run.warningAutoStopTimer
    assert.ok(oldWarningTimer)
    assert.ok(fake.pending().includes(oldWarningTimer))
    assert.deepEqual(await launcher.steerRun(run.id, 'sess', 'work after the warning'), { delivery: 'queued' })
    clock = 200000
    codex.calls[0].resolve({ status: 'completed', finalText: 'warned first round done' })
    await flush()
    assert.equal(codex.calls.length, 2)
    assert.equal(codex.calls[1].options.prompt, 'work after the warning')
    assert.equal(codex.calls[1].options.resumeThreadId, 'thread-warning-rounds')
    assert.equal(run.status, 'running')
    assert.equal(run.turnCount, 2)
    assert.deepEqual(run.observedSteps, [])
    assert.equal(run.logSignature, '')
    assert.equal(run.roundStartedAt, 200000)
    assert.deepEqual(run.warnings, [])
    assert.equal(run.notifiedWarningCodes.size, 0)
    assert.equal(run.pendingWarningCodes.size, 0)
    assert.equal(run.warningEpisodeSince, null)
    assert.equal(run.warningAutoStopTimer, null)
    assert.equal(oldWarningTimer.cleared, true)
    assert.equal(fake.pending().includes(oldWarningTimer), false)

    logRun = logFor(repeatedSteps(95000), 96000)
    clock = 200100
    launcher.checkWatchdog()
    assert.deepEqual(run.observedSteps, [], 'stale repeated steps from round one are filtered out of round two')
    assert.deepEqual(run.warnings, [])
    assert.equal(notifications.length, 1)
    assert.equal(run.warningAutoStopTimer, null)

    logRun = logFor(repeatedSteps(200050), 200050)
    clock = 200200
    launcher.checkWatchdog()
    assert.equal(run.observedSteps.length, 5)
    assert.equal(run.warnings.some((warning) => warning.code === 'possibleLoop'), true, 'fresh-timestamp repeated tools still trigger a new episode')
    assert.equal(notifications.length, 2)
    assert.equal(notifications[1].code, 'possibleLoop')
    assert.equal(launcher.noteReminderDelivered('sess', notifications[1].text), true)
    assert.ok(run.warningAutoStopTimer)
    assert.notEqual(run.warningAutoStopTimer, oldWarningTimer)
    codex.calls[1].resolve({ status: 'completed', finalText: 'final after second warning' })
    const settled = await run.promise
    assert.equal(settled.status, 'done')
    assert.equal(settled.finalText, 'final after second warning')
    assert.equal(settled.turnCount, 2)
    assert.equal(run.warningAutoStopTimer, null)
    assert.equal(fake.pending().length, 0)
  } finally {
    launcher.stop()
  }
})
