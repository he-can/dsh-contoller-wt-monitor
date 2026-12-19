import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {
  createExternalToolDefinitions, formatModelList, CLEANUP_WORKSPACE_TOOL_NAME, CONTINUE_TOOL_NAME, LIST_TOOL_NAME, LIST_RUNS_TOOL_NAME,
  RUN_TOOL_NAME, START_TOOL_NAME, STEER_TOOL_NAME, STOP_TOOL_NAME, WAIT_TOOL_NAME,
} from '../lib/ai-tools.js'
import {
  COMPLETION_BATCH_MS, Launcher, LaunchError, MAX_CONCURRENT_RUNS, MAX_PROMPT_CHARS,
} from '../lib/launcher.js'
import { LaunchFailure } from '../lib/failure.js'
import { runCodex } from '../lib/codex.js'

const WORK = path.join('C:', 'work')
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

function createScriptedRunner(onInvoke = null) {
  const calls = []
  const runner = (options) => {
    const entry = deferred()
    const call = { options, ...entry }
    calls.push(call)
    if (onInvoke) onInvoke(options, call, calls.length)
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
      models: [
        { id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'high' },
      ],
    },
    codex: {
      source: 'live',
      defaultModel: 'gpt-x',
      defaultEffort: 'high',
      models: [
        { id: 'gpt-x', name: 'gpt-x', efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'high' },
      ],
    },
  },
}

const fallbackRunner = async () => { throw new Error('unexpected runner call') }

function createLauncher({ codex, antigravity, config = {}, notifyCompletion, timers, now, defaultsStore } = {}) {
  let tick = 100000
  return new Launcher({
    monitor: { sessionCwd: () => WORK },
    config: { launchTimeoutMs: 60000, ...config },
    now: now || (() => { tick += 10; return tick }),
    probe: {
      antigravity: async () => liveOptions.harnesses.antigravity,
      codex: async () => liveOptions.harnesses.codex,
    },
    runners: {
      codex: codex || fallbackRunner,
      antigravity: antigravity || fallbackRunner,
    },
    ...(notifyCompletion ? { notifyCompletion } : {}),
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

function isLaunchError(status, code) {
  return (error) => error instanceof LaunchError && error.status === status && error.code === code
}

function sessionExec(sessionId) {
  return { agent: { session: { id: sessionId } }, signal: new AbortController().signal }
}

test('A: Codex native steer is injected into the active turn without rerunning the runner', async () => {
  const codex = createScriptedRunner()
  const launcher = createLauncher({ codex: codex.runner })
  try {
    const run = startBackground(launcher, 'codex', 'initial codex task')
    assert.equal(codex.calls.length, 1)
    const first = codex.calls[0].options
    assert.equal('resumeThreadId' in first, false)
    assert.equal('resumeSessionId' in first, false)
    assert.equal('onContext' in first, false)
    assert.equal(typeof first.onControl, 'function')
    first.onStart('thread-native-1')

    const seen = []
    const handle = {
      turnId: 'turn-1',
      steer: async (text) => {
        seen.push(text)
        return { ok: true }
      },
    }
    first.onControl(handle)
    assert.equal(run.activeControl, handle)

    const revisionBefore = launcher.revision
    const updatedBefore = run.updatedAt
    const outcome = await launcher.steerRun(run.id, 'sess', 'focus on the failing test')
    assert.deepEqual(outcome, { delivery: 'injected' })
    assert.deepEqual(seen, ['focus on the failing test'])
    assert.equal(codex.calls.length, 1, 'native steer does not start another runner turn')
    assert.equal(run.status, 'running')
    assert.equal(run.turnCount, 1)
    assert.ok(run.updatedAt > updatedBefore)
    assert.equal(run.lastActivityAt, run.updatedAt)
    assert.equal(launcher.revision, revisionBefore + 1)
    assert.equal('turnCount' in launcher.getRun(run.id, 'sess'), false, 'single-turn views keep the old shape')

    codex.calls[0].resolve({ status: 'completed', finalText: 'final answer after steer' })
    const settled = await run.promise
    assert.equal(settled.status, 'done')
    assert.equal(run.finalText, 'final answer after steer')
    assert.equal(run.result.finalText, 'final answer after steer')
    assert.equal(codex.calls.length, 1)
    assert.equal(run.activeControl, null)
    assert.equal(run.turnCount, 1)
    assert.deepEqual(run.pendingInstructions, [])
  } finally {
    launcher.stop()
  }
})

test('B: Antigravity steering is queued FIFO and resumed as following turns on the same session', async () => {
  const agy = createScriptedRunner()
  const launcher = createLauncher({ antigravity: agy.runner })
  try {
    const run = startBackground(launcher, 'antigravity', 'initial agy task')
    const first = agy.calls[0].options
    assert.equal('resumeSessionId' in first, false)
    assert.equal('resumeThreadId' in first, false)
    assert.equal('onControl' in first, false)
    assert.equal(typeof first.onContext, 'function')
    first.onStart('conv-agy-1')
    assert.equal(run.externalId, 'conv-agy-1')

    assert.deepEqual(await launcher.steerRun(run.id, 'sess', 'second instruction'), { delivery: 'queued' })
    assert.deepEqual(await launcher.steerRun(run.id, 'sess', 'third instruction'), { delivery: 'queued' })
    assert.equal(agy.calls.length, 1)
    assert.deepEqual(run.pendingInstructions, ['second instruction', 'third instruction'])
    const waitPromise = launcher.waitRuns([run.id], 'sess', { timeoutMs: 1000 })

    agy.calls[0].resolve({ stopReason: 'end_turn', finalText: 'first answer' })
    await flush()
    assert.equal(agy.calls.length, 2)
    const second = agy.calls[1].options
    assert.equal(second.prompt, 'second instruction')
    assert.equal(second.resumeSessionId, 'conv-agy-1')
    assert.equal('resumeThreadId' in second, false)
    assert.equal('onControl' in second, false)
    assert.equal(typeof second.onContext, 'function')
    assert.equal(second.cwd, WORK)
    assert.equal(second.model, 'gemini-4-neon')
    assert.equal(second.effort, 'high')
    assert.equal(second.permission, 'readonly')
    assert.notEqual(second.signal, first.signal)
    assert.equal(second.signal.aborted, false)
    assert.equal(run.status, 'running')
    assert.equal(run.turnCount, 2)
    assert.equal(run.finalText, '')
    assert.equal(run.result, null)
    assert.deepEqual(launcher.merge({ runs: [] }, 'sess').runs[0].followUps, [
      { turn: 2, taskText: 'second instruction' },
    ])
    const between = launcher.getRun(run.id, 'sess')
    assert.equal(between.status, 'running')
    assert.equal(between.turnCount, 2)
    assert.equal('finalText' in between, false)
    assert.equal('summary' in between, false)
    assert.equal(run.externalId, 'conv-agy-1')

    agy.calls[1].resolve({ stopReason: 'end_turn', finalText: 'second answer' })
    await flush()
    assert.equal(agy.calls.length, 3)
    const third = agy.calls[2].options
    assert.deepEqual(launcher.merge({ runs: [] }, 'sess').runs[0].followUps, [
      { turn: 2, taskText: 'second instruction' },
      { turn: 3, taskText: 'third instruction' },
    ])
    assert.equal(third.prompt, 'third instruction')
    assert.equal(third.resumeSessionId, 'conv-agy-1')
    assert.notEqual(third.signal, second.signal)
    assert.equal(run.turnCount, 3)
    assert.equal(run.status, 'running')
    assert.equal(run.finalText, '')

    agy.calls[2].resolve({ stopReason: 'end_turn', finalText: 'final answer' })
    const settled = await waitPromise
    assert.equal(settled.allDone, true)
    assert.equal(settled.timedOut, false)
    assert.equal(settled.runs[0].status, 'done')
    assert.equal(settled.runs[0].finalText, 'final answer')
    assert.equal(settled.runs[0].summary, 'final answer')
    assert.equal(settled.runs[0].turnCount, 3)
    assert.equal(run.finalText, 'final answer')
    assert.equal(run.result.finalText, 'final answer')
    assert.deepEqual(run.pendingInstructions, [])
    assert.equal(agy.calls.length, 3)
    assert.equal(launcher.activeCount(), 0)
  } finally {
    launcher.stop()
  }
})

test('C: Codex turnEnded queues the instruction and the steer barrier keeps the completion race from losing it', async () => {
  const codex = createScriptedRunner()
  const launcher = createLauncher({ codex: codex.runner })
  try {
    const run = startBackground(launcher, 'codex', 'initial codex task')
    const first = codex.calls[0].options
    first.onStart('thread-race-1')
    const steerDeferred = deferred()
    const seen = []
    const handle = {
      turnId: 'turn-1',
      steer: (text) => {
        seen.push(text)
        return steerDeferred.promise
      },
    }
    first.onControl(handle)
    const steerPromise = launcher.steerRun(run.id, 'sess', 'late steering')
    await flush()
    assert.deepEqual(seen, ['late steering'])

    // The runner completes before handle.steer answers: Launcher must wait for the in-flight attempt.
    codex.calls[0].resolve({ status: 'completed', finalText: 'first answer' })
    await flush()
    assert.equal(codex.calls.length, 1, 'no next round until the in-flight steer settles')
    assert.equal(run.status, 'running')
    assert.equal(run.finalText, '')
    assert.equal(run.activeControl, null)
    steerDeferred.resolve({ ok: false, reason: 'turnEnded', detail: 'turn already completed' })
    assert.deepEqual(await steerPromise, { delivery: 'queued' })
    await flush()
    assert.equal(codex.calls.length, 2)
    const second = codex.calls[1].options
    assert.equal(second.prompt, 'late steering')
    assert.equal(second.resumeThreadId, 'thread-race-1')
    assert.equal('resumeSessionId' in second, false)
    assert.equal(typeof second.onControl, 'function')
    assert.equal(run.status, 'running')
    assert.equal(run.turnCount, 2)
    codex.calls[1].resolve({ status: 'completed', finalText: 'second answer' })
    const settled = await run.promise
    assert.equal(settled.status, 'done')
    assert.equal(settled.finalText, 'second answer')
    assert.equal(codex.calls.length, 2)
  } finally {
    launcher.stop()
  }

  // turnEnded answered while the runner is still pending queues for the next turn.
  const codex2 = createScriptedRunner()
  const launcher2 = createLauncher({ codex: codex2.runner })
  try {
    const run = startBackground(launcher2, 'codex', 'initial codex task two')
    const first = codex2.calls[0].options
    first.onStart('thread-race-2')
    first.onControl({
      turnId: 'turn-2',
      steer: async () => ({ ok: false, reason: 'turnEnded', detail: 'expectedTurnId does not match' }),
    })
    assert.deepEqual(await launcher2.steerRun(run.id, 'sess', 'queued early'), { delivery: 'queued' })
    assert.equal(codex2.calls.length, 1)
    assert.deepEqual(run.pendingInstructions, ['queued early'])
    codex2.calls[0].resolve({ status: 'completed', finalText: 'first answer' })
    await flush()
    assert.equal(codex2.calls.length, 2)
    assert.equal(codex2.calls[1].options.prompt, 'queued early')
    assert.equal(codex2.calls[1].options.resumeThreadId, 'thread-race-2')
    codex2.calls[1].resolve({ status: 'completed', finalText: 'final two' })
    const settled = await run.promise
    assert.equal(settled.finalText, 'final two')
    assert.equal(settled.turnCount, 2)
  } finally {
    launcher2.stop()
  }
})

test('D: Codex steer failure throws steerFailed with readable detail and does not queue or restart', async () => {
  const codex = createScriptedRunner()
  const launcher = createLauncher({ codex: codex.runner })
  try {
    const run = startBackground(launcher, 'codex', 'initial')
    const first = codex.calls[0].options
    first.onStart('thread-steer-failed')
    first.onControl({
      turnId: 'turn-1',
      steer: async () => ({ ok: false, reason: 'failed', detail: 'backend busy', rpcCode: -32001 }),
    })
    await assert.rejects(
      () => launcher.steerRun(run.id, 'sess', 'must not queue'),
      (error) => error instanceof LaunchError && error.status === 502 && error.code === 'steerFailed'
        && /backend busy/.test(error.detail),
    )
    assert.deepEqual(run.pendingInstructions, [])
    assert.equal(codex.calls.length, 1)
    assert.equal(run.status, 'running')
    codex.calls[0].resolve({ status: 'completed', finalText: 'main completed' })
    await run.promise
    assert.equal(run.status, 'done')
    assert.equal(run.finalText, 'main completed')
    assert.equal(codex.calls.length, 1)
    assert.equal(run.turnCount, 1)
  } finally {
    launcher.stop()
  }

  const codex2 = createScriptedRunner()
  const launcher2 = createLauncher({ codex: codex2.runner })
  try {
    const run = startBackground(launcher2, 'codex', 'initial two')
    codex2.calls[0].options.onStart('thread-steer-throws')
    codex2.calls[0].options.onControl({
      turnId: 'turn-1',
      steer: async () => { throw new Error('transport closed') },
    })
    await assert.rejects(
      () => launcher2.steerRun(run.id, 'sess', 'must not queue'),
      (error) => error instanceof LaunchError && error.status === 502 && error.code === 'steerFailed'
        && /transport closed/.test(error.detail),
    )
    assert.deepEqual(run.pendingInstructions, [])
    codex2.calls[0].resolve({ status: 'completed', finalText: 'done' })
    await run.promise
    assert.equal(codex2.calls.length, 1)
  } finally {
    launcher2.stop()
  }
})

test('E: continueRun reopens a finished Codex run on the same runId and waitRuns waits for the new turn', async () => {
  const codex = createScriptedRunner()
  const launcher = createLauncher({ codex: codex.runner })
  try {
    const runPromise = launcher.runAndWait(runInput('codex', 'first codex turn'), { cwd: WORK })
    const run = [...launcher.runs.values()][0]
    const first = codex.calls[0].options
    assert.equal(run.background, false)
    first.onStart('thread-continue-1')
    codex.calls[0].resolve({ status: 'completed', finalText: 'first answer' })
    const firstSettled = await runPromise
    assert.equal(firstSettled.status, 'done')
    assert.equal(run.finalText, 'first answer')

    const startedAt = run.startedAt
    const oldController = run.controller
    const oldPromise = run.promise
    const revisionBefore = launcher.revision
    const returned = launcher.continueRun(run.id, 'sess', 'second codex turn')
    assert.deepEqual(launcher.merge({ runs: [] }, 'sess').runs[0].followUps, [
      { turn: 2, taskText: 'second codex turn' },
    ])
    assert.equal(returned, run)
    assert.equal(launcher.runs.size, 1)
    assert.equal(run.status, 'running')
    assert.equal(run.turnCount, 2)
    assert.equal(run.errorCode, '')
    assert.equal(run.error, '')
    assert.equal(run.errorDetail, '')
    assert.equal(run.result, null)
    assert.equal(run.finalText, '')
    assert.deepEqual(run.warnings, [])
    assert.deepEqual(run.pendingInstructions, [])
    assert.equal(run.settled, false)
    assert.equal(run.background, true)
    assert.equal(run.completionNotified, false)
    assert.equal(run.suppressCompletion, false)
    assert.equal(run.startedAt, startedAt)
    assert.ok(run.updatedAt > startedAt)
    assert.equal(run.lastActivityAt, run.updatedAt)
    assert.notEqual(run.controller, oldController)
    assert.notEqual(run.promise, oldPromise)
    assert.ok(run.timer)
    assert.equal(launcher.revision, revisionBefore + 1)
    assert.equal(launcher.activeCount(), 1)
    await flush()
    assert.equal(codex.calls.length, 2)
    const second = codex.calls[1].options
    assert.equal(second.prompt, 'second codex turn')
    assert.equal(second.resumeThreadId, 'thread-continue-1')
    assert.equal('resumeSessionId' in second, false)
    assert.equal(typeof second.onControl, 'function')
    assert.equal(second.cwd, WORK)
    assert.equal(second.model, 'gpt-x')
    assert.equal(second.effort, 'high')
    assert.equal(second.permission, 'readonly')
    assert.equal(run.externalId, 'thread-continue-1')
    const view = launcher.getRun(run.id, 'sess')
    assert.equal(view.status, 'running')
    assert.equal(view.turnCount, 2)
    assert.equal(view.startedAt, startedAt)
    assert.equal('finalText' in view, false)

    const waitPromise = launcher.waitRuns([run.id], 'sess', { timeoutMs: 1000 })
    const pendingRace = await Promise.race([
      waitPromise.then(() => 'done'),
      new Promise((resolve) => setTimeout(() => resolve('pending'), 20)),
    ])
    assert.equal(pendingRace, 'pending', 'waitRuns waits for the new turn promise')
    codex.calls[1].resolve({ status: 'completed', finalText: 'second answer' })
    const settled = await waitPromise
    assert.equal(settled.allDone, true)
    assert.equal(settled.runs[0].status, 'done')
    assert.equal(settled.runs[0].finalText, 'second answer')
    assert.equal(settled.runs[0].summary, 'second answer')
    assert.equal(settled.runs[0].turnCount, 2)
    assert.equal(run.finalText, 'second answer')
    assert.equal(codex.calls.length, 2)
  } finally {
    launcher.stop()
  }
})

test('E2: continueRun after Antigravity done resumes the session and notifies once only for the continued final state', async () => {
  const fake = createFakeTimers()
  const notices = []
  const agy = createScriptedRunner()
  const launcher = createLauncher({
    antigravity: agy.runner,
    timers: fake.timers,
    notifyCompletion: (sessionId, text) => { notices.push({ sessionId, text }) },
  })
  try {
    const runPromise = launcher.runAndWait(runInput('antigravity', 'agy first turn'), { cwd: WORK })
    const run = [...launcher.runs.values()][0]
    const first = agy.calls[0].options
    first.onStart('conv-continue-1')
    agy.calls[0].resolve({ stopReason: 'end_turn', finalText: 'agy first answer' })
    await runPromise
    assert.equal(run.status, 'done')
    assert.equal(fake.pending().length, 0, 'the original foreground run schedules no completion notice')
    assert.equal(notices.length, 0)

    const revisionBefore = launcher.revision
    const startedAt = run.startedAt
    launcher.continueRun(run.id, 'sess', 'agy second turn')
    assert.equal(run.status, 'running')
    assert.equal(run.turnCount, 2)
    assert.equal(run.background, true)
    assert.equal(run.completionNotified, false)
    assert.equal(launcher.revision, revisionBefore + 1)
    await flush()
    assert.equal(agy.calls.length, 2)
    const second = agy.calls[1].options
    assert.equal(second.prompt, 'agy second turn')
    assert.equal(second.resumeSessionId, 'conv-continue-1')
    assert.equal('resumeThreadId' in second, false)
    assert.equal('onControl' in second, false)
    assert.equal(second.model, 'gemini-4-neon')
    assert.equal(second.effort, 'high')
    assert.equal(second.cwd, WORK)
    assert.equal(second.permission, 'readonly')
    assert.equal(run.startedAt, startedAt)
    agy.calls[1].resolve({ stopReason: 'end_turn', finalText: 'agy second answer' })
    await flush()
    assert.equal(run.status, 'done')
    assert.equal(run.finalText, 'agy second answer')
    const completionTimers = fake.pending().filter((handle) => handle.ms === COMPLETION_BATCH_MS)
    assert.equal(completionTimers.length, 1, 'the continued final state schedules exactly one completion notice')
    assert.equal(notices.length, 0)
    fake.fire(completionTimers[0])
    assert.equal(notices.length, 1)
    assert.equal(notices[0].sessionId, 'sess')
    assert.ok(notices[0].text.includes(run.id))
    assert.match(notices[0].text, /done（完成）/)
    assert.ok(notices[0].text.includes('agy second answer'))
    assert.equal(notices[0].text.includes('agy first answer'), false)
    launcher.finishRun(run)
    fake.fire(completionTimers[0])
    assert.equal(notices.length, 1, 'repeated finish/fire does not notify twice')
    assert.equal(fake.pending().length, 0)
  } finally {
    launcher.stop()
  }
})

test('F: failed runs with a native session id can be continued; runs without one are not resumable', async () => {
  const codex = createScriptedRunner()
  const launcher = createLauncher({ codex: codex.runner })
  try {
    const run = startBackground(launcher, 'codex', 'will fail')
    codex.calls[0].options.onStart('thread-failed-1')
    codex.calls[0].reject(new LaunchFailure('turnFailed', 'the model stopped'))
    const failed = await run.promise
    assert.equal(failed.status, 'failed')
    assert.equal(failed.errorCode, 'turnFailed')
    assert.equal(failed.errorDetail, 'the model stopped')
    assert.equal(failed.externalId, 'thread-failed-1')

    const firstWait = run.promise
    launcher.continueRun(run.id, 'sess', 'retry after failure')
    assert.equal(run.status, 'running')
    assert.equal(run.turnCount, 2)
    assert.equal(run.errorCode, '')
    assert.equal(run.error, '')
    assert.equal(run.errorDetail, '')
    assert.equal(run.finalText, '')
    assert.equal(run.result, null)
    assert.deepEqual(run.warnings, [])
    await flush()
    assert.equal(codex.calls.length, 2)
    assert.equal(codex.calls[1].options.resumeThreadId, 'thread-failed-1')
    assert.equal(codex.calls[1].options.prompt, 'retry after failure')
    assert.notEqual(run.promise, firstWait)
    codex.calls[1].resolve({ status: 'completed', finalText: 'recovered after failure' })
    const settled = await run.promise
    assert.equal(settled.status, 'done')
    assert.equal(settled.finalText, 'recovered after failure')
    assert.equal(settled.errorCode, '')
    assert.equal(settled.errorDetail, '')
    assert.equal(settled.turnCount, 2)
  } finally {
    launcher.stop()
  }

  const noId = createScriptedRunner()
  const launcher2 = createLauncher({ codex: noId.runner })
  try {
    const run = startBackground(launcher2, 'codex', 'never started')
    noId.calls[0].reject(new LaunchFailure('protocol', 'thread/start failed'))
    await run.promise
    assert.equal(run.status, 'failed')
    assert.equal(run.externalId, '')
    assert.throws(
      () => launcher2.continueRun(run.id, 'sess', 'cannot resume'),
      (error) => error instanceof LaunchError && error.status === 409 && error.code === 'notResumable',
    )
    assert.equal(run.status, 'failed')
    assert.equal(noId.calls.length, 1)
    assert.equal(launcher2.activeCount(), 0)
  } finally {
    launcher2.stop()
  }

  const noIdDone = createScriptedRunner()
  const launcher3 = createLauncher({ codex: noIdDone.runner })
  try {
    const run = startBackground(launcher3, 'codex', 'done without id')
    noIdDone.calls[0].resolve({ status: 'completed', finalText: 'done no id' })
    await run.promise
    assert.equal(run.status, 'done')
    assert.equal(run.externalId, '')
    assert.throws(
      () => launcher3.continueRun(run.id, 'sess', 'cannot resume done'),
      (error) => error instanceof LaunchError && error.status === 409 && error.code === 'notResumable',
    )
    assert.equal(run.status, 'done')
    assert.equal(noIdDone.calls.length, 1)
  } finally {
    launcher3.stop()
  }
})

test('G: steerRun and continueRun enforce ownership, state, concurrency and stopping checks', async () => {
  const codex = createScriptedRunner()
  const launcher = createLauncher({ codex: codex.runner })
  try {
    const run = startBackground(launcher, 'codex', 'owned run')
    await assert.rejects(() => launcher.steerRun(run.id, 'other-session', 'x'), isLaunchError(404, 'notFound'))
    await assert.rejects(() => launcher.steerRun('missing', 'sess', 'x'), isLaunchError(404, 'notFound'))
    assert.throws(() => launcher.continueRun(run.id, 'other-session', 'x'), isLaunchError(404, 'notFound'))
    assert.throws(() => launcher.continueRun('missing', 'sess', 'x'), isLaunchError(404, 'notFound'))
    assert.throws(() => launcher.continueRun(run.id, 'sess', 'x'), isLaunchError(409, 'stillRunning'))
    assert.equal(codex.calls.length, 1)
    // Codex control handle not ready yet: queued rather than injected.
    assert.deepEqual(await launcher.steerRun(run.id, 'sess', 'queued before handle'), { delivery: 'queued' })
    assert.deepEqual(run.pendingInstructions, ['queued before handle'])
    run.pendingInstructions = []
    codex.calls[0].options.onStart('thread-owned')
    codex.calls[0].resolve({ status: 'completed', finalText: 'owned done' })
    await run.promise
    assert.equal(run.status, 'done')
    await assert.rejects(() => launcher.steerRun(run.id, 'sess', 'too late'), isLaunchError(409, 'notRunning'))
    assert.equal(run.pendingInstructions.length, 0)
  } finally {
    launcher.stop()
  }

  const codex2 = createScriptedRunner()
  const launcher2 = createLauncher({ codex: codex2.runner })
  try {
    const target = startBackground(launcher2, 'codex', 'target')
    codex2.calls[0].options.onStart('thread-target')
    codex2.calls[0].resolve({ status: 'completed', finalText: 'target done' })
    await target.promise
    for (let index = 0; index < MAX_CONCURRENT_RUNS; index += 1) {
      startBackground(launcher2, 'codex', 'active ' + index)
    }
    assert.equal(launcher2.activeCount(), MAX_CONCURRENT_RUNS)
    assert.throws(
      () => launcher2.continueRun(target.id, 'sess', 'fifth'),
      (error) => error instanceof LaunchError && error.status === 429 && error.code === 'tooManyRuns',
    )
    assert.equal(target.status, 'done')
    assert.equal(codex2.calls.length, 1 + MAX_CONCURRENT_RUNS)
    launcher2.stop()
    assert.throws(
      () => launcher2.continueRun(target.id, 'sess', 'after stop'),
      (error) => error instanceof LaunchError && error.status === 503 && error.code === 'unavailable',
    )
  } finally {
    launcher2.stop()
  }

  const noId = createScriptedRunner()
  const launcher3 = createLauncher({ codex: noId.runner })
  try {
    const run = startBackground(launcher3, 'codex', 'no id')
    noId.calls[0].reject(new LaunchFailure('protocol', 'boom'))
    await run.promise
    launcher3.stop()
    assert.throws(
      () => launcher3.continueRun(run.id, 'sess', 'again'),
      (error) => error instanceof LaunchError && error.status === 503 && error.code === 'unavailable',
    )
  } finally {
    launcher3.stop()
  }
})

test('H: cancelling a run clears queued instructions and never starts another runner turn', async () => {
  const agy = createScriptedRunner()
  const launcher = createLauncher({ antigravity: agy.runner })
  try {
    const run = startBackground(launcher, 'antigravity', 'initial')
    agy.calls[0].options.onStart('conv-cancel')
    assert.deepEqual(await launcher.steerRun(run.id, 'sess', 'queued one'), { delivery: 'queued' })
    assert.deepEqual(await launcher.steerRun(run.id, 'sess', 'queued two'), { delivery: 'queued' })
    assert.deepEqual(run.pendingInstructions, ['queued one', 'queued two'])
    const stopped = launcher.stopRun(run.id, 'sess')
    assert.equal(stopped.status, 'failed')
    assert.equal(stopped.errorCode, 'cancelled')
    assert.deepEqual(run.pendingInstructions, [])
    assert.equal(run.activeControl, null)
    assert.equal(agy.calls[0].options.signal.aborted, true)

    // The runner ignores the abort and resolves late: the cleared queue must not launch a turn.
    agy.calls[0].resolve({ stopReason: 'end_turn', finalText: 'late first answer' })
    await flush()
    assert.equal(agy.calls.length, 1)
    assert.equal(run.status, 'failed')
    assert.equal(run.errorCode, 'cancelled')
    assert.equal(run.finalText, '')
    assert.equal(run.turnCount, 1)
    assert.equal(launcher.activeCount(), 0)
  } finally {
    launcher.stop()
  }
})

test('H2: warningTimeout auto-stop and plugin stop clear queued instructions and active controls', async () => {
  let clock = 10000000
  const agy = createScriptedRunner()
  const launcher = createLauncher({ antigravity: agy.runner, now: () => clock })
  try {
    const run = startBackground(launcher, 'antigravity', 'warned')
    agy.calls[0].options.onStart('conv-warn')
    assert.deepEqual(await launcher.steerRun(run.id, 'sess', 'queued for warned run'), { delivery: 'queued' })
    run.lastActivityAt = 0
    run.warnings = [{ code: 'stalled', inactiveMs: 999999 }]
    launcher.autoStopForWarningTimeout(run)
    assert.equal(run.status, 'failed')
    assert.equal(run.errorCode, 'warningTimeout')
    assert.deepEqual(run.pendingInstructions, [])
    assert.equal(run.activeControl, null)
    assert.equal(agy.calls[0].options.signal.aborted, true)
    agy.calls[0].resolve({ stopReason: 'end_turn', finalText: 'late warned answer' })
    await flush()
    assert.equal(agy.calls.length, 1)
    assert.equal(run.status, 'failed')
    assert.equal(run.errorCode, 'warningTimeout')
    assert.equal(run.finalText, '')
  } finally {
    launcher.stop()
  }

  const codex = createScriptedRunner()
  const launcher2 = createLauncher({ codex: codex.runner })
  try {
    const queuedRun = startBackground(launcher2, 'codex', 'stop plugin queued')
    codex.calls[0].options.onStart('thread-stop-queued')
    assert.deepEqual(await launcher2.steerRun(queuedRun.id, 'sess', 'queued before stop'), { delivery: 'queued' })
    assert.deepEqual(queuedRun.pendingInstructions, ['queued before stop'])

    const inFlightRun = startBackground(launcher2, 'codex', 'stop plugin inflight')
    const inFlightOptions = codex.calls[1].options
    inFlightOptions.onStart('thread-stop-inflight')
    const steerDeferred = deferred()
    inFlightOptions.onControl({ turnId: 'turn-1', steer: () => steerDeferred.promise })
    const inFlight = launcher2.steerRun(inFlightRun.id, 'sess', 'in flight at stop')
    await flush()
    assert.equal(inFlightRun.steerInFlight.size, 1)

    launcher2.stop()
    for (const stopped of [queuedRun, inFlightRun]) {
      assert.equal(stopped.status, 'failed')
      assert.equal(stopped.errorCode, 'cancelled')
      assert.deepEqual(stopped.pendingInstructions, [])
      assert.equal(stopped.activeControl, null)
      assert.equal(stopped.steerInFlight.size, 0)
    }
    steerDeferred.resolve({ ok: true })
    await assert.rejects(() => inFlight, isLaunchError(409, 'notRunning'))
    codex.calls[0].resolve({ status: 'completed', finalText: 'late queued stopped answer' })
    codex.calls[1].resolve({ status: 'completed', finalText: 'late stopped answer' })
    await flush()
    assert.equal(codex.calls.length, 2)
    assert.equal(queuedRun.status, 'failed')
    assert.equal(queuedRun.errorCode, 'cancelled')
    assert.equal(queuedRun.finalText, '')
    assert.equal(inFlightRun.status, 'failed')
    assert.equal(inFlightRun.errorCode, 'cancelled')
    assert.equal(inFlightRun.finalText, '')
  } finally {
    launcher2.stop()
  }
})

test('I: model tools expose steer_external_agent and continue_external_agent end to end', async () => {
  const codex = createScriptedRunner()
  const agy = createScriptedRunner()
  const launcher = createLauncher({ codex: codex.runner, antigravity: agy.runner })
  try {
    const config = { defaultPermission: 'readonly', launchTimeoutMs: 60000 }
    const defaultsStore = { value: { version: 1, harnesses: {} }, read() { return this.value } }
    const definitions = createExternalToolDefinitions({
      launcher,
      defaultsStore,
      monitor: { sessionCwd: () => WORK },
      config,
      getDirectory: () => WORK,
    })
    assert.deepEqual(definitions.map((definition) => definition.name), [
      LIST_TOOL_NAME, RUN_TOOL_NAME, START_TOOL_NAME, WAIT_TOOL_NAME, LIST_RUNS_TOOL_NAME, STOP_TOOL_NAME,
      STEER_TOOL_NAME, CONTINUE_TOOL_NAME, CLEANUP_WORKSPACE_TOOL_NAME,
    ])
    const byName = (name) => definitions.find((definition) => definition.name === name)
    const steerTool = byName(STEER_TOOL_NAME)
    const continueTool = byName(CONTINUE_TOOL_NAME)
    const startTool = byName(START_TOOL_NAME)
    const waitTool = byName(WAIT_TOOL_NAME)
    const exec = sessionExec('session-1')
    for (const tool of [steerTool, continueTool]) {
      assert.equal(tool.parameters.type, 'object')
      assert.equal(tool.parameters.additionalProperties, false)
      assert.deepEqual(tool.parameters.required, ['runId', 'prompt'])
      assert.equal(tool.parameters.properties.runId.type, 'string')
      assert.equal(tool.parameters.properties.prompt.type, 'string')
      assert.equal('permission' in tool.parameters.properties, false)
      assert.equal(tool.isConcurrencySafe(), true)
      assert.equal(tool.output.schema.type, 'string')
      assert.equal(typeof tool.output.render, 'function')
    }
    assert.match(steerTool.description, /Codex/)
    assert.match(steerTool.description, /Antigravity/)
    assert.match(steerTool.description, /queued/)
    assert.match(steerTool.description, /injected/)
    assert.match(continueTool.description, /same runId/i)
    assert.match(continueTool.description, /notResumable/)
    assert.match(continueTool.description, /permission/)

    const started = JSON.parse(await startTool.execute({ agent: 'codex', prompt: 'tool initial' }, exec))
    assert.equal(started.status, 'running')
    assert.equal(codex.calls.length, 1)
    const codexFirst = codex.calls[0].options
    codexFirst.onStart('thread-tool-1')
    codexFirst.onControl({ turnId: 'turn-1', steer: async () => ({ ok: true }) })
    const injected = JSON.parse(await steerTool.execute({ runId: started.runId, prompt: 'adjust now' }, exec))
    assert.equal(injected.runId, started.runId)
    assert.equal(injected.harness, 'codex')
    assert.equal(injected.status, 'running')
    assert.equal(injected.delivery, 'injected')
    assert.equal(typeof injected.acceptedAt, 'number')
    assert.match(injected.note, /Injected/i)
    codex.calls[0].resolve({ status: 'completed', finalText: 'codex first final' })
    const waited = JSON.parse(await waitTool.execute({ runIds: [started.runId], timeoutMs: 1000 }, exec))
    assert.equal(waited.runs[0].status, 'done')
    assert.equal(waited.runs[0].finalText, 'codex first final')

    const continued = JSON.parse(await continueTool.execute({ runId: started.runId, prompt: 'second tool turn' }, exec))
    assert.equal(continued.runId, started.runId)
    assert.equal(continued.harness, 'codex')
    assert.equal(continued.status, 'running')
    assert.equal(continued.model, 'gpt-x')
    assert.equal(continued.effort, 'high')
    assert.equal(continued.directory, WORK)
    assert.equal(continued.startedAt, started.startedAt)
    assert.equal(typeof continued.updatedAt, 'number')
    assert.equal(continued.turn, 2)
    assert.equal('permission' in continued, false)
    assert.equal(codex.calls.length, 2)
    assert.equal(codex.calls[1].options.resumeThreadId, 'thread-tool-1')
    assert.equal(codex.calls[1].options.prompt, 'second tool turn')
    const waitPromise = waitTool.execute({ runIds: [started.runId], timeoutMs: 1000 }, exec)
    codex.calls[1].resolve({ status: 'completed', finalText: 'codex second final' })
    const waited2 = JSON.parse(await waitPromise)
    assert.equal(waited2.allDone, true)
    assert.equal(waited2.runs[0].status, 'done')
    assert.equal(waited2.runs[0].finalText, 'codex second final')
    assert.equal(waited2.runs[0].turnCount, 2)

    await assert.rejects(
      () => steerTool.execute({ runId: started.runId, prompt: 'late' }, exec),
      /not running.*continue_external_agent/i,
    )

    const startedA = JSON.parse(await startTool.execute({ agent: 'antigravity', prompt: 'agy tool initial' }, exec))
    agy.calls[0].options.onStart('conv-tool-1')
    const queued = JSON.parse(await steerTool.execute({ runId: startedA.runId, prompt: 'agy tool follow-up' }, exec))
    assert.equal(queued.runId, startedA.runId)
    assert.equal(queued.harness, 'antigravity')
    assert.equal(queued.status, 'running')
    assert.equal(queued.delivery, 'queued')
    assert.match(queued.note, /next turn/i)
    agy.calls[0].resolve({ stopReason: 'end_turn', finalText: 'agy first final' })
    await flush()
    assert.equal(agy.calls.length, 2)
    assert.equal(agy.calls[1].options.prompt, 'agy tool follow-up')
    assert.equal(agy.calls[1].options.resumeSessionId, 'conv-tool-1')
    agy.calls[1].resolve({ stopReason: 'end_turn', finalText: 'agy second final' })
    const waitedA = JSON.parse(await waitTool.execute({ runIds: [startedA.runId], timeoutMs: 1000 }, exec))
    assert.equal(waitedA.runs[0].status, 'done')
    assert.equal(waitedA.runs[0].finalText, 'agy second final')
    assert.equal(waitedA.runs[0].turnCount, 2)

    const running = launcher.startBackground(runInput('codex', 'still running', { sessionId: 'session-1' }), { cwd: WORK })
    await assert.rejects(
      () => continueTool.execute({ runId: running.id, prompt: 'x' }, exec),
      /still running.*steer_external_agent/i,
    )
    launcher.stopRun(running.id, 'session-1')
    await assert.rejects(
      () => continueTool.execute({ runId: running.id, prompt: 'x' }, exec),
      /never established a native external session id/i,
    )

    const running2 = launcher.startBackground(runInput('codex', 'steer fails', { sessionId: 'session-1' }), { cwd: WORK })
    codex.calls[codex.calls.length - 1].options.onControl({
      turnId: 'turn-1',
      steer: async () => ({ ok: false, reason: 'failed', detail: 'backend busy ' + 'x'.repeat(400) }),
    })
    await assert.rejects(
      () => steerTool.execute({ runId: running2.id, prompt: 'fail' }, exec),
      (error) => /Steering the running external agent failed: backend busy/.test(error.message)
        && error.message.includes('…')
        && !error.message.includes('x'.repeat(320)),
    )
    launcher.stopRun(running2.id, 'session-1')

    const other = sessionExec('session-2')
    await assert.rejects(() => steerTool.execute({ runId: started.runId, prompt: 'x' }, other), /not found for the current session/)
    await assert.rejects(() => continueTool.execute({ runId: started.runId, prompt: 'x' }, other), /not found for the current session/)
    await assert.rejects(() => steerTool.execute({ runId: '', prompt: 'x' }, exec), /runId must be a non-empty string/)
    await assert.rejects(() => continueTool.execute({ runId: '', prompt: 'x' }, exec), /runId must be a non-empty string/)
    await assert.rejects(() => steerTool.execute({ runId: started.runId, prompt: '   ' }, exec), /prompt cannot be empty/)
    await assert.rejects(() => continueTool.execute({ runId: started.runId, prompt: '   ' }, exec), /prompt cannot be empty/)
    await assert.rejects(
      () => steerTool.execute({ runId: started.runId, prompt: 'x'.repeat(MAX_PROMPT_CHARS + 1) }, exec),
      /prompt is too long/,
    )
    await assert.rejects(
      () => continueTool.execute({ runId: started.runId, prompt: 'x'.repeat(MAX_PROMPT_CHARS + 1) }, exec),
      /prompt is too long/,
    )
    await assert.rejects(
      () => steerTool.execute({ runId: started.runId, prompt: 'x' }, { signal: new AbortController().signal }),
      /requires a calling agent session/,
    )
    await assert.rejects(
      () => continueTool.execute({ runId: started.runId, prompt: 'x' }, { signal: new AbortController().signal }),
      /requires a calling agent session/,
    )

    for (let index = 0; index < MAX_CONCURRENT_RUNS; index += 1) {
      launcher.startBackground(runInput('codex', 'tool active ' + index, { sessionId: 'session-1' }), { cwd: WORK })
    }
    await assert.rejects(
      () => continueTool.execute({ runId: started.runId, prompt: 'x' }, exec),
      /Too many external agent runs are active \(limit 4\)/,
    )
    launcher.stop()
    await assert.rejects(
      () => continueTool.execute({ runId: started.runId, prompt: 'x' }, exec),
      /launcher is stopping or unavailable/,
    )

    const listText = formatModelList({
      options: liveOptions,
      defaults: {},
      permission: 'readonly',
      maxConcurrent: MAX_CONCURRENT_RUNS,
      maxPromptChars: MAX_PROMPT_CHARS,
      timeoutMs: 1800000,
    })
    assert.match(listText, /steer_external_agent\(\{ runId, prompt \}\)/)
    assert.match(listText, /continue_external_agent\(\{ runId, prompt \}\)/)
    assert.match(listText, /injected/i)
    assert.match(listText, /Antigravity/)
    assert.match(byName(LIST_TOOL_NAME).description, /steer_external_agent/)
  } finally {
    launcher.stop()
  }
})

test('J: continuing a cancelled run waits for the stale runner promise then isolates stale callbacks and steers', async () => {
  const codex = createScriptedRunner()
  const launcher = createLauncher({ codex: codex.runner })
  try {
    const run = startBackground(launcher, 'codex', 'first cancelled turn')
    const first = codex.calls[0].options
    first.onStart('thread-cancel-continue')
    const oldSteer = deferred()
    const oldHandle = { turnId: 'turn-old', steer: () => oldSteer.promise }
    first.onControl(oldHandle)
    const staleSteer = launcher.steerRun(run.id, 'sess', 'stale steer')
    await flush()
    assert.equal(run.steerInFlight.size, 1)
    const firstPromise = run.promise
    launcher.cancel(run.id, 'sess')
    assert.equal(run.status, 'failed')
    assert.equal(run.errorCode, 'cancelled')
    assert.equal(run.steerInFlight.size, 0)
    const firstSettled = await firstPromise
    assert.equal(firstSettled.errorCode, 'cancelled')

    launcher.continueRun(run.id, 'sess', 'second turn after cancel')
    assert.equal(run.status, 'running')
    assert.equal(run.turnCount, 2)
    assert.equal(codex.calls.length, 1, 'the new runner must wait for the stale runner Promise to settle')
    assert.equal(run.inFlightRound, codex.calls[0].promise)

    oldSteer.resolve({ ok: true })
    await assert.rejects(() => staleSteer, isLaunchError(409, 'notRunning'))
    await flush()
    assert.equal(run.status, 'running')
    assert.equal(codex.calls.length, 1)
    assert.deepEqual(run.pendingInstructions, [])

    // The stale first runner settles before the new runner is invoked; its generation cannot clobber the new one.
    codex.calls[0].resolve({ status: 'completed', finalText: 'stale answer' })
    await flush()
    assert.equal(run.status, 'running')
    assert.equal(run.errorCode, '')
    assert.equal(run.finalText, '')
    assert.equal(run.result, null)
    assert.equal(codex.calls.length, 2)
    const second = codex.calls[1].options
    assert.equal(second.resumeThreadId, 'thread-cancel-continue')
    assert.equal(run.inFlightRound, codex.calls[1].promise)
    const newHandle = { turnId: 'turn-new', steer: async () => ({ ok: true }) }
    second.onControl(newHandle)
    assert.equal(run.activeControl, newHandle)

    // Late callbacks from the stale first runner are ignored.
    first.onControl({ turnId: 'turn-old-2', steer: async () => ({ ok: true }) })
    assert.equal(run.activeControl, newHandle)
    first.onStart('thread-wrong')
    assert.equal(run.externalId, 'thread-cancel-continue')
    assert.deepEqual(await launcher.steerRun(run.id, 'sess', 'steer new generation'), { delivery: 'injected' })
    codex.calls[1].resolve({ status: 'completed', finalText: 'fresh answer' })
    const final = await run.promise
    assert.equal(final.status, 'done')
    assert.equal(final.finalText, 'fresh answer')
    assert.equal(final.turnCount, 2)
    assert.equal(codex.calls.length, 2)
  } finally {
    launcher.stop()
  }
})

test('K: a queued next turn clears warning state and old timers and arms a fresh per-turn timeout', async () => {
  const fake = createFakeTimers()
  const agy = createScriptedRunner()
  const launcher = createLauncher({ antigravity: agy.runner, timers: fake.timers })
  try {
    const run = startBackground(launcher, 'antigravity', 'warned then steered')
    agy.calls[0].options.onStart('conv-warn-round')
    const firstTimer = run.timer
    const firstSignal = agy.calls[0].options.signal
    run.warnings = [{ code: 'stalled', inactiveMs: 999999 }]
    run.notifiedWarningCodes = new Set(['stalled'])
    run.pendingWarningCodes = new Set(['possibleLoop'])
    run.warningEpisodeSince = 100000
    run.lastUserResponseAt = 90000
    assert.equal(launcher.armWarningAutoStop(run), true)
    const warningTimer = run.warningAutoStopTimer
    assert.ok(warningTimer)
    assert.ok(fake.pending().includes(warningTimer))
    assert.deepEqual(await launcher.steerRun(run.id, 'sess', 'next after warning'), { delivery: 'queued' })

    agy.calls[0].resolve({ stopReason: 'end_turn', finalText: 'first' })
    await flush()
    assert.equal(agy.calls.length, 2)
    assert.equal(run.turnCount, 2)
    assert.deepEqual(run.observedSteps, [])
    assert.equal(run.logSignature, '')
    assert.equal(typeof run.roundStartedAt, 'number')
    assert.deepEqual(run.warnings, [])
    assert.equal(run.notifiedWarningCodes.size, 0)
    assert.equal(run.pendingWarningCodes.size, 0)
    assert.equal(run.warningEpisodeSince, null)
    assert.equal(run.lastUserResponseAt, null)
    assert.equal(run.warningAutoStopTimer, null)
    assert.equal(fake.pending().includes(warningTimer), false, 'old warning timer is cleared on the new turn')
    assert.notEqual(run.timer, firstTimer, 'each turn gets a fresh timeout timer')
    assert.ok(run.timer)
    assert.notEqual(agy.calls[1].options.signal, firstSignal)
    agy.calls[1].resolve({ stopReason: 'end_turn', finalText: 'second' })
    await run.promise
    assert.equal(run.status, 'done')
    assert.equal(run.finalText, 'second')
    assert.equal(fake.pending().length, 0)
  } finally {
    launcher.stop()
  }
})

test('L: background runs notify once at the final turn, and continuing drops a pending previous notice', async () => {
  const fake = createFakeTimers()
  const notices = []
  const agy = createScriptedRunner()
  const codex = createScriptedRunner()
  const launcher = createLauncher({
    antigravity: agy.runner,
    codex: codex.runner,
    timers: fake.timers,
    notifyCompletion: (sessionId, text) => { notices.push({ sessionId, text }) },
  })
  try {
    const queuedRun = startBackground(launcher, 'antigravity', 'bg first')
    agy.calls[0].options.onStart('conv-bg-notify')
    assert.deepEqual(await launcher.steerRun(queuedRun.id, 'sess', 'bg second'), { delivery: 'queued' })
    agy.calls[0].resolve({ stopReason: 'end_turn', finalText: 'bg first answer' })
    await flush()
    assert.equal(agy.calls.length, 2)
    assert.equal(queuedRun.status, 'running')
    assert.equal(fake.pending().length, 0, 'an intermediate queued turn sends no completion notice')
    assert.equal(notices.length, 0)
    agy.calls[1].resolve({ stopReason: 'end_turn', finalText: 'bg final answer' })
    await flush()
    assert.equal(queuedRun.status, 'done')
    let completionTimers = fake.pending().filter((handle) => handle.ms === COMPLETION_BATCH_MS)
    assert.equal(completionTimers.length, 1)
    fake.fire(completionTimers[0])
    assert.equal(notices.length, 1)
    assert.ok(notices[0].text.includes(queuedRun.id))
    assert.ok(notices[0].text.includes('bg final answer'))
    assert.equal(notices[0].text.includes('bg first answer'), false)

    const continuedRun = startBackground(launcher, 'codex', 'bg notice original')
    codex.calls[0].options.onStart('thread-bg-notice')
    codex.calls[0].resolve({ status: 'completed', finalText: 'original final' })
    await continuedRun.promise
    assert.equal(continuedRun.status, 'done')
    completionTimers = fake.pending().filter((handle) => handle.ms === COMPLETION_BATCH_MS)
    assert.equal(completionTimers.length, 1, 'the original background terminal state is queued for notification')
    const oldTimer = completionTimers[0]
    assert.equal(notices.length, 1)
    launcher.continueRun(continuedRun.id, 'sess', 'bg notice continued')
    assert.equal(continuedRun.status, 'running')
    assert.equal(oldTimer.cleared, true)
    assert.equal(fake.pending().filter((handle) => handle.ms === COMPLETION_BATCH_MS).length, 0)
    fake.fire(oldTimer)
    assert.equal(notices.length, 1, 'the superseded previous notice is never sent')
    await flush()
    assert.equal(codex.calls.length, 2)
    codex.calls[1].resolve({ status: 'completed', finalText: 'continued final' })
    await continuedRun.promise
    assert.equal(continuedRun.status, 'done')
    completionTimers = fake.pending().filter((handle) => handle.ms === COMPLETION_BATCH_MS)
    assert.equal(completionTimers.length, 1)
    fake.fire(completionTimers[0])
    assert.equal(notices.length, 2)
    assert.ok(notices[1].text.includes(continuedRun.id))
    assert.ok(notices[1].text.includes('continued final'))
    assert.equal(notices[1].text.includes('original final'), false)
    assert.equal(fake.pending().length, 0)
  } finally {
    launcher.stop()
  }
})

const fakeCodex = path.join(import.meta.dirname, '..', 'test-fixtures', 'fake-codex-session.mjs')
const fakeAcp = path.join(import.meta.dirname, '..', 'test-fixtures', 'fake-acp-session.mjs')

async function withEnv(overrides, fn) {
  const previous = {}
  for (const [key, value] of Object.entries(overrides)) {
    previous[key] = process.env[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = String(value)
  }
  try {
    return await fn()
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

async function waitFor(predicate, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('timed out waiting for condition')
}

test('integration: Launcher injects a native Codex steer through runCodex and resumes the thread with continueRun', async () => {
  const temp = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-steer-codex-'))
  const logFile = path.join(temp, 'codex-log.json')
  const launcher = new Launcher({
    monitor: { sessionCwd: () => temp },
    config: { codexCommand: fakeCodex, agyCommand: fakeAcp, launchTimeoutMs: 20000, defaultPermission: 'readonly' },
  })
  try {
    await withEnv({ FAKE_CODEX_MODE: 'steer-wait', FAKE_CODEX_LOG_FILE: logFile, FAKE_CODEX_START_DELAY_MS: undefined }, async () => {
      const run = launcher.startBackground({
        sessionId: 'sess', harness: 'codex', model: 'gpt-5', effort: 'high', permission: 'readonly', prompt: 'initial task',
      }, { cwd: temp })
      await waitFor(() => run.activeControl && run.activeControl.turnId === 'turn-1')
      assert.deepEqual(await launcher.steerRun(run.id, 'sess', 'change course'), { delivery: 'injected' })
      const waited = await launcher.waitRuns([run.id], 'sess', { timeoutMs: 15000 })
      assert.equal(waited.allDone, true)
      assert.equal(waited.runs[0].status, 'done')
      assert.equal(waited.runs[0].finalText, 'STEERED:change course')
      assert.equal(waited.runs[0].turnCount, undefined)
      assert.equal(run.turnCount, 1)
      assert.equal(run.externalId, 'thread-1')
      const firstLog = JSON.parse(fs.readFileSync(logFile, 'utf8'))
      assert.equal(firstLog.events.filter((event) => event.method === 'turn/start').length, 1)
      assert.equal(firstLog.events.some((event) => event.method === 'thread/start'), true)
      const steerCall = firstLog.events.find((event) => event.method === 'turn/steer')
      assert.deepEqual(steerCall.params, {
        threadId: 'thread-1',
        expectedTurnId: 'turn-1',
        input: [{ type: 'text', text: 'change course', text_elements: [] }],
      })

      await withEnv({ FAKE_CODEX_MODE: 'normal' }, async () => {
        const continued = launcher.continueRun(run.id, 'sess', 'follow up task')
        assert.equal(continued.id, run.id)
        assert.equal(continued.status, 'running')
        assert.equal(continued.turnCount, 2)
        const waitedAgain = await launcher.waitRuns([run.id], 'sess', { timeoutMs: 15000 })
        assert.equal(waitedAgain.allDone, true)
        assert.equal(waitedAgain.runs[0].status, 'done')
        assert.equal(waitedAgain.runs[0].finalText, 'REPLY:follow up task')
        assert.equal(waitedAgain.runs[0].turnCount, 2)
        assert.equal(run.externalId, 'thread-1')
        const secondLog = JSON.parse(fs.readFileSync(logFile, 'utf8'))
        assert.equal(secondLog.events.some((event) => event.method === 'thread/start'), false)
        const resumeCall = secondLog.events.find((event) => event.method === 'thread/resume')
        assert.equal(resumeCall.params.threadId, 'thread-1')
        assert.equal(resumeCall.params.excludeTurns, true)
        const turnStart = secondLog.events.find((event) => event.method === 'turn/start')
        assert.equal(turnStart.params.input[0].text, 'follow up task')
        assert.equal(turnStart.params.threadId, 'thread-1')
      })
    })
  } finally {
    launcher.stop()
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('integration: Launcher queues Antigravity steer and resumes the same ACP session on queued and continued turns', async () => {
  const temp = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-steer-acp-'))
  const logFile = path.join(temp, 'acp-log.json')
  const launcher = new Launcher({
    monitor: { sessionCwd: () => temp },
    config: { codexCommand: fakeCodex, agyCommand: fakeAcp, launchTimeoutMs: 20000, defaultPermission: 'readonly' },
  })
  try {
    await withEnv({ FAKE_ACP_MODE: 'resume-ok', FAKE_ACP_LOG_FILE: logFile }, async () => {
      const run = launcher.startBackground({
        sessionId: 'sess', harness: 'antigravity', model: 'gemini-4-neon', effort: 'high', permission: 'readonly', prompt: 'hello one',
      }, { cwd: temp })
      const startedAt = run.startedAt
      assert.deepEqual(await launcher.steerRun(run.id, 'sess', 'hello two'), { delivery: 'queued' })
      const waited = await launcher.waitRuns([run.id], 'sess', { timeoutMs: 20000 })
      assert.equal(waited.allDone, true)
      assert.equal(waited.runs[0].status, 'done')
      assert.equal(waited.runs[0].finalText, 'NEW:hello two')
      assert.equal(waited.runs[0].turnCount, 2)
      assert.equal(run.externalId, 'sess-acp-1')
      assert.equal(run.turnCount, 2)
      // Each fake ACP process writes its own log: the last process is the queued resume turn.
      let events = JSON.parse(fs.readFileSync(logFile, 'utf8'))
      assert.equal(events.some((event) => event.method === 'session/new'), false)
      assert.equal(events.some((event) => event.method === 'session/set_config_option'), false)
      assert.equal(events.filter((event) => event.method === 'session/resume').length, 1)
      const resumeCall = events.find((event) => event.method === 'session/resume')
      assert.deepEqual(resumeCall.params, { sessionId: 'sess-acp-1', cwd: temp, mcpServers: [] })
      const prompts = events.filter((event) => event.method === 'session/prompt')
      assert.equal(prompts.length, 1)
      assert.equal(prompts[0].params.prompt[0].text, 'hello two')

      const continued = launcher.continueRun(run.id, 'sess', 'hello three')
      assert.equal(continued.id, run.id)
      assert.equal(continued.status, 'running')
      assert.equal(continued.turnCount, 3)
      assert.equal(continued.startedAt, startedAt)
      const waitedAgain = await launcher.waitRuns([run.id], 'sess', { timeoutMs: 20000 })
      assert.equal(waitedAgain.allDone, true)
      assert.equal(waitedAgain.runs[0].status, 'done')
      assert.equal(waitedAgain.runs[0].finalText, 'NEW:hello three')
      assert.equal(waitedAgain.runs[0].turnCount, 3)
      assert.equal(run.externalId, 'sess-acp-1')
      events = JSON.parse(fs.readFileSync(logFile, 'utf8'))
      assert.equal(events.some((event) => event.method === 'session/new'), false)
      assert.equal(events.some((event) => event.method === 'session/set_config_option'), false)
      assert.equal(events.filter((event) => event.method === 'session/resume').length, 1)
      const allPrompts = events.filter((event) => event.method === 'session/prompt')
      assert.equal(allPrompts.length, 1)
      assert.equal(allPrompts[0].params.prompt[0].text, 'hello three')
    })
  } finally {
    launcher.stop()
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('M1: aborting the caller signal during the steer barrier cancels the run instead of starting the next turn', async () => {
  const codex = createScriptedRunner()
  const launcher = createLauncher({ codex: codex.runner })
  try {
    const controller = new AbortController()
    const waitPromise = launcher.runAndWait(runInput('codex', 'barrier caller abort'), { cwd: WORK, signal: controller.signal })
    const run = [...launcher.runs.values()][0]
    const first = codex.calls[0].options
    first.onStart('thread-barrier-abort')
    const steerDeferred = deferred()
    first.onControl({ turnId: 'turn-1', steer: () => steerDeferred.promise })
    const steerPromise = launcher.steerRun(run.id, 'sess', 'queued during barrier')
    await flush()
    assert.equal(run.steerInFlight.size, 1)
    codex.calls[0].resolve({ status: 'completed', finalText: 'first answer' })
    await flush()
    assert.equal(codex.calls.length, 1)
    assert.equal(run.status, 'running')

    controller.abort('cancel')
    assert.equal(run.controller.signal.aborted, true)
    assert.equal(run.controller.signal.reason, 'cancelled')
    steerDeferred.resolve({ ok: false, reason: 'turnEnded', detail: 'turn already completed' })
    assert.deepEqual(await steerPromise, { delivery: 'queued' })
    const settled = await waitPromise
    assert.equal(settled.status, 'failed')
    assert.equal(settled.errorCode, 'cancelled')
    assert.equal(settled.error, 'The run was cancelled.')
    await flush()
    assert.equal(codex.calls.length, 1, 'the queued turn must not start after the caller abort')
    assert.equal(run.turnCount, 1)
    assert.equal(run.finalText, '')
    assert.deepEqual(run.pendingInstructions, [])
  } finally {
    launcher.stop()
  }
})

test('M2: launchTimeoutMs expiry during the steer barrier fails with timeout instead of starting the next turn', async () => {
  const codex = createScriptedRunner()
  const launcher = createLauncher({ codex: codex.runner })
  launcher.config.launchTimeoutMs = 40
  try {
    const run = startBackground(launcher, 'codex', 'barrier timeout')
    const first = codex.calls[0].options
    first.onStart('thread-barrier-timeout')
    const steerDeferred = deferred()
    first.onControl({ turnId: 'turn-1', steer: () => steerDeferred.promise })
    const steerPromise = launcher.steerRun(run.id, 'sess', 'queued before timeout')
    await flush()
    assert.equal(run.steerInFlight.size, 1)
    codex.calls[0].resolve({ status: 'completed', finalText: 'first answer' })
    await flush()
    assert.equal(codex.calls.length, 1)
    await waitFor(() => run.controller.signal.aborted, 1000)
    assert.equal(run.controller.signal.reason, 'timeout')
    steerDeferred.resolve({ ok: false, reason: 'turnEnded', detail: 'turn already completed' })
    assert.deepEqual(await steerPromise, { delivery: 'queued' })
    const settled = await run.promise
    assert.equal(settled.status, 'failed')
    assert.equal(settled.errorCode, 'timeout')
    assert.equal(settled.error, 'The run timed out.')
    await flush()
    assert.equal(codex.calls.length, 1, 'the queued turn must not start after the per-turn timeout')
    assert.equal(run.turnCount, 1)
    assert.equal(run.finalText, '')
    assert.deepEqual(run.pendingInstructions, [])
  } finally {
    launcher.stop()
  }
})

test('M3: an old per-turn timeout callback cannot abort a newer controller', async () => {
  const codex = createScriptedRunner()
  const launcher = createLauncher({ codex: codex.runner })
  launcher.config.launchTimeoutMs = 40
  try {
    const run = startBackground(launcher, 'codex', 'stale timer guard')
    const oldSignal = run.controller.signal
    run.controller = new AbortController()
    const newSignal = run.controller.signal
    await new Promise((resolve) => setTimeout(resolve, 80))
    assert.equal(oldSignal.aborted, false, 'the captured old controller is not aborted once run.controller changed')
    assert.equal(newSignal.aborted, false)
    assert.equal(run.status, 'running')
    codex.calls[0].resolve({ status: 'completed', finalText: 'still done' })
    const settled = await run.promise
    assert.equal(settled.status, 'done')
    assert.equal(settled.finalText, 'still done')
  } finally {
    launcher.stop()
  }
})

test('N: waitRuns and runAndWait return the terminal generation snapshot after a same-tick continue', async () => {
  const codex = createScriptedRunner()
  const launcher = createLauncher({ codex: codex.runner })
  try {
    const run = startBackground(launcher, 'codex', 'snapshot wait')
    const first = codex.calls[0].options
    first.onStart('thread-snapshot-wait')
    const waiting = launcher.waitRuns([run.id], 'sess', { timeoutMs: 1000 })
    launcher.cancel(run.id, 'sess')
    launcher.continueRun(run.id, 'sess', 'next after snapshot')
    const oldResult = await waiting
    assert.equal(oldResult.allDone, true)
    assert.equal(oldResult.timedOut, false)
    assert.equal(oldResult.runs.length, 1)
    assert.equal(oldResult.runs[0].runId, run.id)
    assert.equal(oldResult.runs[0].status, 'failed')
    assert.equal(oldResult.runs[0].errorCode, 'cancelled')
    assert.equal(oldResult.runs[0].error, 'The run was cancelled.')
    assert.equal(oldResult.runs[0].errorDetail, '')
    assert.equal('finalText' in oldResult.runs[0], false)
    assert.equal(run.status, 'running')
    assert.equal(run.turnCount, 2)
    assert.equal(run.errorCode, '')
    assert.equal(codex.calls.length, 1)

    codex.calls[0].resolve({ status: 'completed', finalText: 'stale old final' })
    await flush()
    assert.equal(codex.calls.length, 2)
    assert.equal(codex.calls[1].options.prompt, 'next after snapshot')
    assert.equal(codex.calls[1].options.resumeThreadId, 'thread-snapshot-wait')
    codex.calls[1].resolve({ status: 'completed', finalText: 'new final' })
    const fresh = await launcher.waitRuns([run.id], 'sess', { timeoutMs: 1000 })
    assert.equal(fresh.allDone, true)
    assert.equal(fresh.runs[0].status, 'done')
    assert.equal(fresh.runs[0].finalText, 'new final')
    assert.equal(fresh.runs[0].turnCount, 2)
    assert.equal(run.finalText, 'new final')
  } finally {
    launcher.stop()
  }

  const codex2 = createScriptedRunner()
  const launcher2 = createLauncher({ codex: codex2.runner })
  try {
    const waitPromise = launcher2.runAndWait(runInput('codex', 'snapshot blocking'), { cwd: WORK })
    const run = [...launcher2.runs.values()][0]
    codex2.calls[0].options.onStart('thread-snapshot-block')
    launcher2.cancel(run.id, 'sess')
    launcher2.continueRun(run.id, 'sess', 'after blocking snapshot')
    const oldSettled = await waitPromise
    assert.notEqual(oldSettled, run)
    assert.equal(Object.isFrozen(oldSettled), true)
    assert.equal(oldSettled.id, run.id)
    assert.equal(oldSettled.status, 'failed')
    assert.equal(oldSettled.errorCode, 'cancelled')
    assert.equal(oldSettled.error, 'The run was cancelled.')
    assert.equal(oldSettled.finalText, '')
    assert.equal(run.status, 'running')
    codex2.calls[0].resolve({ status: 'completed', finalText: 'stale blocking' })
    await flush()
    assert.equal(codex2.calls.length, 2)
    assert.equal(codex2.calls[1].options.prompt, 'after blocking snapshot')
    codex2.calls[1].resolve({ status: 'completed', finalText: 'fresh blocking' })
    const final = await run.promise
    assert.equal(final.status, 'done')
    assert.equal(final.finalText, 'fresh blocking')

    const samePromise = launcher2.runAndWait(runInput('codex', 'normal same generation'), { cwd: WORK })
    const sameRun = [...launcher2.runs.values()].find((item) => item.id !== run.id)
    codex2.calls[2].options.onStart('thread-same-gen')
    codex2.calls[2].resolve({ status: 'completed', finalText: 'same final' })
    const same = await samePromise
    assert.equal(same, sameRun, 'runAndWait still resolves the original run object when the generation is unchanged')
    assert.equal(same.status, 'done')
    assert.equal(same.finalText, 'same final')
  } finally {
    launcher2.stop()
  }
})

test('O: old observed steps are ignored for possibleLoop after continue until new-timestamp steps arrive', async () => {
  let clock = 100000
  const codex = createScriptedRunner()
  let logRun = null
  const notifications = []
  const fake = createFakeTimers()
  const launcher = new Launcher({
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
    config: { launchTimeoutMs: 600000, stallWarnAfterMs: 30000, watchdogIntervalMs: 5000, loopWarnRepeats: 5, warningAutoStopAfterMs: 60000 },
    now: () => clock,
    timers: fake.timers,
    notify: (run, warnings, text) => { notifications.push({ runId: run.id, warnings, text }) },
    runners: { codex: codex.runner },
  })
  const repeatedSteps = (startAt) => Array.from({ length: 5 }, (_, index) => ({
    kind: 'tool_call',
    at: startAt + index,
    status: 'done',
    tools: [{ name: 'shell', args: 'npm test', status: 'done' }],
  }))
  const logFor = (steps, updatedAt) => ({
    key: 'codex:thread-oldsteps', harness: 'codex', externalId: 'thread-oldsteps', status: 'running',
    title: 'steps isolation', startedAt: 90000, updatedAt, matched: false, matchedTool: null,
    steps, tokens: { input: 0, cacheRead: 0, output: 0, total: 0 }, stepCount: steps.length, context: null,
  })
  try {
    const run = startBackground(launcher, 'codex', 'steps isolation')
    codex.calls[0].options.onStart('thread-oldsteps')
    run.observedSteps = repeatedSteps(95000)
    clock = 200000
    codex.calls[0].resolve({ status: 'completed', finalText: 'first done' })
    await run.promise
    launcher.continueRun(run.id, 'sess', 'second turn after old steps')
    assert.deepEqual(run.observedSteps, [])
    assert.equal(run.logSignature, '')
    assert.equal(run.roundStartedAt, clock)
    await flush()

    logRun = logFor(repeatedSteps(95000), 96000)
    launcher.checkWatchdog()
    assert.deepEqual(run.observedSteps, [], 'old log steps are filtered out of the new round')
    assert.deepEqual(run.warnings, [])
    assert.equal(notifications.length, 0)
    assert.equal(run.warningAutoStopTimer, null)

    logRun = logFor(repeatedSteps(clock), clock + 10)
    launcher.checkWatchdog()
    assert.equal(run.observedSteps.length, 5)
    assert.equal(run.warnings.some((warning) => warning.code === 'possibleLoop'), true)
    assert.equal(notifications.length, 1)
    assert.equal(launcher.noteReminderDelivered('sess', notifications[0].text), true)
    assert.notEqual(run.warningAutoStopTimer, null)

    codex.calls[1].resolve({ status: 'completed', finalText: 'second done' })
    await run.promise
    assert.equal(run.finalText, 'second done')
    assert.equal(run.turnCount, 2)
  } finally {
    launcher.stop()
  }
})

test('P: FIFO serialization keeps B queued behind an already queued A even after the Codex control becomes ready', async () => {
  const codex = createScriptedRunner()
  const launcher = createLauncher({ codex: codex.runner })
  try {
    const run = startBackground(launcher, 'codex', 'initial fifo queued')
    const first = codex.calls[0].options
    first.onStart('thread-fifo-queued')
    assert.deepEqual(await launcher.steerRun(run.id, 'sess', 'A before control'), { delivery: 'queued' })
    assert.deepEqual(run.pendingInstructions, ['A before control'])
    const injected = []
    first.onControl({ turnId: 'turn-1', steer: async (text) => { injected.push(text); return { ok: true } } })
    assert.deepEqual(await launcher.steerRun(run.id, 'sess', 'B after control'), { delivery: 'queued' })
    assert.deepEqual(injected, [], 'B must not jump ahead of queued A through native injection')
    assert.deepEqual(run.pendingInstructions, ['A before control', 'B after control'])

    codex.calls[0].resolve({ status: 'completed', finalText: 'first answer' })
    await flush()
    assert.equal(codex.calls.length, 2)
    assert.equal(codex.calls[1].options.prompt, 'A before control')
    assert.deepEqual(run.pendingInstructions, ['B after control'])
    codex.calls[1].resolve({ status: 'completed', finalText: 'A answer' })
    await flush()
    assert.equal(codex.calls.length, 3)
    assert.equal(codex.calls[2].options.prompt, 'B after control')
    codex.calls[2].resolve({ status: 'completed', finalText: 'B answer' })
    const settled = await run.promise
    assert.equal(settled.status, 'done')
    assert.equal(settled.finalText, 'B answer')
    assert.equal(settled.turnCount, 3)
    assert.deepEqual(injected, [])
  } finally {
    launcher.stop()
  }
})

test('Q: FIFO serialization orders B after a delayed native A that returns turnEnded', async () => {
  const calls = []
  const newHandleSeen = []
  const runner = (options) => {
    const entry = deferred()
    const call = { options, ...entry }
    calls.push(call)
    if (calls.length === 2) {
      options.onControl({
        turnId: 'turn-2',
        steer: async (text) => { newHandleSeen.push(text); return { ok: true } },
      })
    }
    return entry.promise
  }
  const launcher = createLauncher({ codex: runner })
  try {
    const run = startBackground(launcher, 'codex', 'initial fifo race')
    const first = calls[0].options
    first.onStart('thread-fifo-race')
    const seen = []
    const steerDeferred = deferred()
    first.onControl({ turnId: 'turn-1', steer: (text) => { seen.push(text); return steerDeferred.promise } })
    const firstSteer = launcher.steerRun(run.id, 'sess', 'A native delayed')
    await flush()
    assert.deepEqual(seen, ['A native delayed'])
    const secondSteer = launcher.steerRun(run.id, 'sess', 'B while A pending')
    await flush()
    assert.deepEqual(seen, ['A native delayed'], 'B waits behind A and is not sent to the old handle')
    assert.deepEqual(run.pendingInstructions, [])

    calls[0].resolve({ status: 'completed', finalText: 'first answer' })
    await flush()
    assert.equal(calls.length, 1)
    steerDeferred.resolve({ ok: false, reason: 'turnEnded', detail: 'turn already completed' })
    assert.deepEqual(await firstSteer, { delivery: 'queued' })
    assert.deepEqual(await secondSteer, { delivery: 'queued' })
    assert.deepEqual(seen, ['A native delayed'])
    assert.deepEqual(newHandleSeen, [])
    const queuedOrder = run.pendingInstructions
    assert.ok(queuedOrder.length === 1 || queuedOrder.length === 2)
    assert.equal(queuedOrder[queuedOrder.length - 1], 'B while A pending')
    if (queuedOrder.length === 2) assert.equal(queuedOrder[0], 'A native delayed')
    await flush()
    assert.equal(calls.length, 2)
    assert.equal(calls[1].options.prompt, 'A native delayed')
    assert.deepEqual(run.pendingInstructions, ['B while A pending'])
    calls[1].resolve({ status: 'completed', finalText: 'A answer' })
    await flush()
    assert.equal(calls.length, 3)
    assert.equal(calls[2].options.prompt, 'B while A pending')
    calls[2].resolve({ status: 'completed', finalText: 'B answer' })
    const settled = await run.promise
    assert.equal(settled.status, 'done')
    assert.equal(settled.finalText, 'B answer')
    assert.equal(settled.turnCount, 3)
    assert.deepEqual(newHandleSeen, [])
  } finally {
    launcher.stop()
  }
})

test('R: a serialized steer chain from an old generation rejects waiters after continue without enqueueing them', async () => {
  const codex = createScriptedRunner()
  const launcher = createLauncher({ codex: codex.runner })
  try {
    const run = startBackground(launcher, 'codex', 'initial old serial')
    const first = codex.calls[0].options
    first.onStart('thread-serial-oldgen')
    const oldSteer = deferred()
    const seen = []
    first.onControl({ turnId: 'turn-1', steer: (text) => { seen.push(text); return oldSteer.promise } })
    const oldA = launcher.steerRun(run.id, 'sess', 'old A')
    await flush()
    assert.deepEqual(seen, ['old A'])
    assert.equal(run.steerInFlight.size, 1)
    const oldB = launcher.steerRun(run.id, 'sess', 'old B')
    await flush()
    assert.deepEqual(seen, ['old A'], 'old B waits behind old A in the serialized chain')

    launcher.cancel(run.id, 'sess')
    launcher.continueRun(run.id, 'sess', 'new generation turn')
    assert.deepEqual(await launcher.steerRun(run.id, 'sess', 'new C'), { delivery: 'queued' })
    assert.deepEqual(run.pendingInstructions, ['new C'])
    await assert.rejects(() => oldB, isLaunchError(409, 'notRunning'), 'the old serial gate is released without waiting for the old steer handle')
    assert.deepEqual(run.pendingInstructions, ['new C'], 'old generation waiters cannot enqueue into the new generation')

    oldSteer.resolve({ ok: false, reason: 'turnEnded', detail: 'turn already completed' })
    await assert.rejects(() => oldA, isLaunchError(409, 'notRunning'))
    assert.deepEqual(run.pendingInstructions, ['new C'])
    await flush()
    assert.equal(codex.calls.length, 1, 'the new runner still waits for the stale runner promise')

    codex.calls[0].resolve({ status: 'completed', finalText: 'old late result' })
    await flush()
    assert.equal(codex.calls.length, 2)
    assert.equal(codex.calls[1].options.prompt, 'new generation turn')
    assert.equal(codex.calls[1].options.resumeThreadId, 'thread-serial-oldgen')
    assert.deepEqual(run.pendingInstructions, ['new C'])
    codex.calls[1].resolve({ status: 'completed', finalText: 'new generation answer' })
    await flush()
    assert.equal(codex.calls.length, 3)
    assert.equal(codex.calls[2].options.prompt, 'new C')
    codex.calls[2].resolve({ status: 'completed', finalText: 'new C final' })
    const settled = await run.promise
    assert.equal(settled.status, 'done')
    assert.equal(settled.finalText, 'new C final')
    assert.equal(settled.turnCount, 3)
  } finally {
    launcher.stop()
  }
})

test('S: continuing inherits the original run subagent settings and auto-compaction threshold while new runs read current defaults', async () => {
  const codex = createScriptedRunner()
  const originalSaved = {
    version: 1,
    harnesses: { codex: { allowSubagents: true, maxDepth: 2, maxConcurrent: 3 } },
    autoCompactThresholdTokens: 250000,
  }
  let saved = originalSaved
  const defaultsStore = { read() { return saved } }
  const launcher = createLauncher({ codex: codex.runner, defaultsStore })
  try {
    const run = startBackground(launcher, 'codex', 'inherit settings')
    const first = codex.calls[0].options
    assert.equal(first.autoCompactThresholdTokens, 250000)
    assert.deepEqual(
      { allowSubagents: first.subagents.allowSubagents, maxDepth: first.subagents.maxDepth, maxConcurrent: first.subagents.maxConcurrent },
      { allowSubagents: true, maxDepth: 2, maxConcurrent: 3 },
    )
    first.onStart('thread-inherit')
    codex.calls[0].resolve({ status: 'completed', finalText: 'first done' })
    await run.promise

    saved = {
      version: 1,
      harnesses: { codex: { allowSubagents: false, maxDepth: 0, maxConcurrent: 1 } },
      autoCompactThresholdTokens: 120000,
    }
    launcher.continueRun(run.id, 'sess', 'continued inherits snapshot')
    await flush()
    assert.equal(codex.calls.length, 2)
    const second = codex.calls[1].options
    assert.equal(second.autoCompactThresholdTokens, 250000)
    assert.deepEqual(
      { allowSubagents: second.subagents.allowSubagents, maxDepth: second.subagents.maxDepth, maxConcurrent: second.subagents.maxConcurrent },
      { allowSubagents: true, maxDepth: 2, maxConcurrent: 3 },
    )

    assert.deepEqual(await launcher.steerRun(run.id, 'sess', 'queued third turn'), { delivery: 'queued' })
    codex.calls[1].resolve({ status: 'completed', finalText: 'second done' })
    await flush()
    assert.equal(codex.calls.length, 3)
    const third = codex.calls[2].options
    assert.equal(third.autoCompactThresholdTokens, 250000)
    assert.deepEqual(
      { allowSubagents: third.subagents.allowSubagents, maxDepth: third.subagents.maxDepth, maxConcurrent: third.subagents.maxConcurrent },
      { allowSubagents: true, maxDepth: 2, maxConcurrent: 3 },
    )

    const fresh = startBackground(launcher, 'codex', 'fresh latest settings')
    assert.equal(codex.calls.length, 4)
    const fourth = codex.calls[3].options
    assert.equal(fourth.autoCompactThresholdTokens, 120000)
    assert.deepEqual(
      { allowSubagents: fourth.subagents.allowSubagents, maxDepth: fourth.subagents.maxDepth, maxConcurrent: fourth.subagents.maxConcurrent },
      { allowSubagents: false, maxDepth: 0, maxConcurrent: 1 },
    )
    codex.calls[2].resolve({ status: 'completed', finalText: 'third done' })
    codex.calls[3].resolve({ status: 'completed', finalText: 'fourth done' })
    assert.equal((await run.promise).finalText, 'third done')
    assert.equal((await fresh.promise).finalText, 'fourth done')
  } finally {
    launcher.stop()
  }
})

test('U: a serialized steer B waiting behind a successful native A queues for the next turn instead of being lost', async () => {
  const codex = createScriptedRunner()
  const launcher = createLauncher({ codex: codex.runner })
  let settledEarly = false
  try {
    const run = startBackground(launcher, 'codex', 'initial A success')
    run.promise.then(() => { settledEarly = true })
    const first = codex.calls[0].options
    first.onStart('thread-serial-a-ok')
    const seen = []
    const steerA = deferred()
    first.onControl({ turnId: 'turn-1', steer: (text) => { seen.push(text); return steerA.promise } })
    const firstSteer = launcher.steerRun(run.id, 'sess', 'A native ok')
    await flush()
    assert.deepEqual(seen, ['A native ok'])
    const secondSteer = launcher.steerRun(run.id, 'sess', 'B waiting behind A')
    await flush()
    assert.deepEqual(seen, ['A native ok'], 'B is still waiting on the serial chain')
    assert.equal(run.steerInFlight.size, 1)

    codex.calls[0].resolve({ status: 'completed', finalText: 'first answer' })
    await flush()
    assert.equal(codex.calls.length, 1)
    assert.equal(run.status, 'running')
    assert.equal(settledEarly, false, 'the run must not finish while B is pending on the steer chain')

    steerA.resolve({ ok: true })
    assert.deepEqual(await firstSteer, { delivery: 'injected' })
    assert.deepEqual(await secondSteer, { delivery: 'queued' }, 'B wakes after A and queues because the old control was cleared')
    assert.equal(settledEarly, false)
    assert.equal(run.status, 'running')
    assert.equal(run.finalText, '')
    assert.deepEqual(seen, ['A native ok'], 'B is queued for the next turn, not sent to the old native handle')
    await flush()
    assert.equal(codex.calls.length, 2)
    assert.equal(codex.calls[1].options.prompt, 'B waiting behind A')
    assert.equal(codex.calls[1].options.resumeThreadId, 'thread-serial-a-ok')
    assert.equal(run.turnCount, 2)
    assert.equal(run.status, 'running')
    assert.deepEqual(run.pendingInstructions, [])
    codex.calls[1].resolve({ status: 'completed', finalText: 'B round final' })
    const settled = await run.promise
    await flush()
    assert.equal(settled.status, 'done')
    assert.equal(settled.finalText, 'B round final')
    assert.equal(settled.turnCount, 2)
    assert.equal(settledEarly, true)
  } finally {
    launcher.stop()
  }
})

test('V: a serialized steer B still queues for the next turn when native A fails steering', async () => {
  const codex = createScriptedRunner()
  const launcher = createLauncher({ codex: codex.runner })
  try {
    const run = startBackground(launcher, 'codex', 'initial A failure')
    const first = codex.calls[0].options
    first.onStart('thread-serial-a-fail')
    const seen = []
    const steerA = deferred()
    first.onControl({ turnId: 'turn-1', steer: (text) => { seen.push(text); return steerA.promise } })
    const firstSteer = launcher.steerRun(run.id, 'sess', 'A native fails')
    const firstExpectation = assert.rejects(
      () => firstSteer,
      (error) => error instanceof LaunchError && error.status === 502 && error.code === 'steerFailed' && /backend busy/.test(error.detail),
    )
    await flush()
    assert.deepEqual(seen, ['A native fails'])
    const secondSteer = launcher.steerRun(run.id, 'sess', 'B after failed A')
    await flush()
    assert.deepEqual(seen, ['A native fails'])
    assert.equal(run.steerInFlight.size, 1)

    codex.calls[0].resolve({ status: 'completed', finalText: 'first answer' })
    await flush()
    assert.equal(codex.calls.length, 1)
    assert.equal(run.status, 'running')
    steerA.resolve({ ok: false, reason: 'failed', detail: 'backend busy' })
    await firstExpectation
    assert.deepEqual(await secondSteer, { delivery: 'queued' })
    assert.equal(run.status, 'running')
    assert.equal(run.finalText, '')
    assert.deepEqual(seen, ['A native fails'])
    await flush()
    assert.equal(codex.calls.length, 2)
    assert.equal(codex.calls[1].options.prompt, 'B after failed A')
    assert.equal(codex.calls[1].options.resumeThreadId, 'thread-serial-a-fail')
    codex.calls[1].resolve({ status: 'completed', finalText: 'B recovered final' })
    const settled = await run.promise
    assert.equal(settled.status, 'done')
    assert.equal(settled.finalText, 'B recovered final')
    assert.equal(settled.turnCount, 2)
  } finally {
    launcher.stop()
  }
})

test('W: mergeLauncherRuns/launcher.merge ignore old-round log steps and warn again on new-round repeats', async () => {
  let clock = 100000
  const codex = createScriptedRunner()
  const launcher = createLauncher({ codex: codex.runner, now: () => clock })
  const repeatedSteps = (startAt) => Array.from({ length: 5 }, (_, index) => ({
    kind: 'tool_call',
    at: startAt + index,
    status: 'done',
    tools: [{ name: 'shell', args: 'npm test', status: 'done' }],
  }))
  const logFor = (externalId, steps, updatedAt) => ({
    key: 'codex:' + externalId,
    harness: 'codex',
    externalId,
    status: 'running',
    title: 'merge log task',
    startedAt: 90000,
    updatedAt,
    matched: false,
    matchedTool: null,
    steps,
    tokens: { input: 0, cacheRead: 0, output: 0, total: 0 },
    stepCount: steps.length,
    context: null,
  })
  const snapshotFor = (logRun) => ({
    runs: [logRun],
    session: { id: 'sess', matchedCount: 0 },
    limits: { maxRuns: 30, lookbackHours: 24 },
    totalRecent: 1,
    generatedAt: clock,
  })
  try {
    const run = startBackground(launcher, 'codex', 'merge explicit continue')
    codex.calls[0].options.onStart('thread-merge-continue')
    clock = 100000
    codex.calls[0].resolve({ status: 'completed', finalText: 'first done' })
    await run.promise
    clock = 200000
    launcher.continueRun(run.id, 'sess', 'continued merge turn')
    await flush()
    assert.equal(codex.calls.length, 2)

    let merged = launcher.merge(snapshotFor(logFor('thread-merge-continue', repeatedSteps(95000), 96000)), 'sess')
    let mergedRun = merged.runs.find((item) => item.key === 'launch:' + run.id)
    assert.ok(mergedRun)
    assert.equal(mergedRun.status, 'running')
    assert.equal(mergedRun.warnings.some((warning) => warning.code === 'possibleLoop'), false)
    assert.deepEqual(mergedRun.warnings, [])
    assert.deepEqual(run.observedSteps, [], 'old log steps are filtered out of launch.observedSteps')

    merged = launcher.merge(snapshotFor(logFor('thread-merge-continue', repeatedSteps(clock), clock + 10)), 'sess')
    mergedRun = merged.runs.find((item) => item.key === 'launch:' + run.id)
    assert.equal(mergedRun.warnings.some((warning) => warning.code === 'possibleLoop'), true)
    assert.equal(run.observedSteps.length, 5)
    codex.calls[1].resolve({ status: 'completed', finalText: 'continued done' })
    await run.promise

    clock = 300000
    const queuedRun = startBackground(launcher, 'codex', 'merge queued next turn')
    const queuedFirst = codex.calls[2].options
    queuedFirst.onStart('thread-merge-queued')
    assert.deepEqual(await launcher.steerRun(queuedRun.id, 'sess', 'queued merge payload'), { delivery: 'queued' })
    codex.calls[2].resolve({ status: 'completed', finalText: 'queued first done' })
    await flush()
    assert.equal(codex.calls.length, 4)
    assert.equal(queuedRun.status, 'running')
    assert.equal(queuedRun.turnCount, 2)
    assert.equal(codex.calls[3].options.prompt, 'queued merge payload')
    const roundStartedAt = queuedRun.roundStartedAt

    merged = launcher.merge(snapshotFor(logFor('thread-merge-queued', repeatedSteps(roundStartedAt - 5000), roundStartedAt - 4000)), 'sess')
    mergedRun = merged.runs.find((item) => item.key === 'launch:' + queuedRun.id)
    assert.ok(mergedRun)
    assert.equal(mergedRun.warnings.some((warning) => warning.code === 'possibleLoop'), false)
    assert.deepEqual(mergedRun.warnings, [])

    merged = launcher.merge(snapshotFor(logFor('thread-merge-queued', repeatedSteps(roundStartedAt + 10), roundStartedAt + 20)), 'sess')
    mergedRun = merged.runs.find((item) => item.key === 'launch:' + queuedRun.id)
    assert.equal(mergedRun.warnings.some((warning) => warning.code === 'possibleLoop'), true)
    codex.calls[3].resolve({ status: 'completed', finalText: 'queued done' })
    await queuedRun.promise
    assert.equal(queuedRun.status, 'done')
  } finally {
    launcher.stop()
  }
})

test('integration: continueRun waits for the cancelled fake Codex child to exit before spawning the replacement turn', async () => {
  const temp = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-dispose-continue-'))
  const markerFile = path.join(temp, 'markers.log')
  const invokeAt = []
  const wrappedCodex = (options) => {
    invokeAt.push(Date.now())
    return runCodex(options)
  }
  const launcher = new Launcher({
    monitor: { sessionCwd: () => temp },
    config: { codexCommand: fakeCodex, agyCommand: fakeAcp, launchTimeoutMs: 20000, defaultPermission: 'readonly' },
    runners: { codex: wrappedCodex },
  })
  try {
    await withEnv({
      FAKE_CODEX_MODE: 'steer-wait',
      FAKE_CODEX_LOG_FILE: undefined,
      FAKE_CODEX_START_DELAY_MS: undefined,
      FAKE_CODEX_EXIT_DELAY_MS: '120',
      FAKE_CODEX_MARKER_FILE: markerFile,
    }, async () => {
      const run = launcher.startBackground(runInput('codex', 'first child'), { cwd: temp })
      await waitFor(() => run.activeControl && run.activeControl.turnId === 'turn-1', 5000)
      assert.equal(invokeAt.length, 1)
      launcher.cancel(run.id, 'sess')
      assert.equal(run.status, 'failed')
      assert.equal(run.errorCode, 'cancelled')
      await withEnv({ FAKE_CODEX_MODE: 'normal' }, async () => {
        launcher.continueRun(run.id, 'sess', 'second child after exit')
        assert.equal(run.status, 'running')
        assert.equal(run.turnCount, 2)
        assert.equal(invokeAt.length, 1, 'the replacement runner must wait for the old runner promise to settle')
        const waited = await launcher.waitRuns([run.id], 'sess', { timeoutMs: 20000 })
        assert.equal(waited.allDone, true)
        assert.equal(waited.runs[0].status, 'done')
        assert.equal(waited.runs[0].finalText, 'REPLY:second child after exit')
        assert.equal(waited.runs[0].turnCount, 2)
      })
      assert.equal(invokeAt.length, 2)
      const entries = fs.readFileSync(markerFile, 'utf8').trim().split(/\r?\n/).filter(Boolean).map((line) => {
        const [kind, pid, at] = line.split(':')
        return { kind, pid: Number(pid), at: Number(at) }
      })
      const starts = entries.filter((entry) => entry.kind === 'start')
      const exits = entries.filter((entry) => entry.kind === 'exit')
      assert.equal(starts.length, 2)
      assert.equal(exits.length, 2)
      assert.notEqual(starts[1].pid, starts[0].pid)
      assert.ok(exits[0].at >= invokeAt[0], 'the first child starts when its runner is invoked')
      assert.ok(starts[1].at >= exits[0].at, 'the second child starts only after the first child has exited')
      assert.ok(invokeAt[1] >= exits[0].at, 'the replacement runner is invoked only after the first child exit')
      assert.equal(run.externalId, 'thread-1')
    })
  } finally {
    launcher.stop()
    fs.rmSync(temp, { recursive: true, force: true })
  }
})
