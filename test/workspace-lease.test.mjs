import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { LeaseManager } from '../lib/lease.js'
import {
  commitAll, createControlledRunner, createTempRoot, createWorkspaceTestHarness,
  initRepo, removeTree, waitFor, writeRepoFile,
} from '../test-fixtures/workspace-test-helpers.mjs'

const owner = 'session-1'
const input = { agent: 'codex', prompt: 'local task', workspace: 'in-place' }

function fixture(t) {
  const root = createTempRoot()
  const repo = initRepo(path.join(root, '工作 tree'))
  writeRepoFile(repo, 'src/a', 'hello\n')
  commitAll(repo, 'initial')
  const launchers = []
  const host = (sourceCwd = repo, options = {}) => {
    const controlled = createControlledRunner()
    const harness = createWorkspaceTestHarness({ root, sourceCwd, runners: { codex: controlled.runner }, ...options })
    launchers.push(harness.launcher)
    return {
      ...harness, ...controlled,
      start: async () => JSON.parse(await harness.tools.start.execute(input, harness.execFor())),
      state: () => harness.workspaces.leases.inspectKey(repo).state,
    }
  }
  t.after(() => {
    for (const launcher of launchers) launcher.stop()
    removeTree(root)
  })
  return { repo, root, host }
}

test('shared leases unify Git subdirectories, real paths, junctions and Windows case across Launchers, while readonly shares', async t => {
  const { repo, root, host } = fixture(t)
  const alias = path.join(root, 'alias')
  fs.symlinkSync(repo, alias, process.platform === 'win32' ? 'junction' : 'dir')
  const a = host()
  const b = host(path.join(alias, 'src'))
  const reader = host(repo, { permission: 'readonly' })
  const first = await a.start()
  const leases = b.workspaces.leases
  const key = leases.canonicalKey(repo)
  assert.equal(leases.canonicalKey(path.join(alias, 'src')), key)
  if (process.platform === 'win32') assert.equal(leases.canonicalKey(repo.toUpperCase()), key)
  assert.throws(() => leases.acquire({ cwd: repo }), { code: 'workspaceBusy' })
  await assert.rejects(b.start, /active writable/)
  assert.equal(b.launcher.runs.size, 0)
  assert.equal(b.calls.length, 0)
  const shared = await reader.start()
  assert.equal(shared.workspace.leased, false)
  reader.settleCall(0)
  await reader.launcher.runs.get(shared.runId).promise
  assert.equal(b.state(), 'active')
  a.settleCall(0)
  await a.launcher.runs.get(first.runId).promise
  assert.equal(b.state(), 'none')
  const second = await b.start()
  b.settleCall(0, { reject: new Error('fake failure') })
  const failed = await b.launcher.runs.get(second.runId).promise
  assert.equal(failed.status, 'failed')
  assert.equal(a.state(), 'none')
})

test('queued steer keeps one lease, cancelled runner still blocks continuation and a second writer until actual settlement', async t => {
  const { host } = fixture(t)
  const a = host()
  const b = host()
  const { runId, directory } = await a.start()
  const run = a.launcher.runs.get(runId)
  a.calls[0].onStart('thread-one')
  const inspect = () => a.workspaces.leases.inspectKey(directory).owner.leaseId
  const initial = inspect()
  assert.equal((await a.launcher.steerRun(runId, owner, 'queued task')).delivery, 'queued')
  a.settleCall(0)
  const next = await a.waitForCall(1)
  assert.equal(next.prompt, 'queued task')
  assert.equal(inspect(), initial)
  a.launcher.cancel(runId, owner)
  assert.equal((await run.promise).errorCode, 'cancelled')
  assert.equal(next.signal.aborted, true)
  assert.equal(inspect(), initial)
  const resume = () => a.tools.continue.execute({ runId, prompt: 'resume' }, a.execFor())
  await assert.rejects(resume, /winding down/)
  await assert.rejects(b.start, /active writable/)
  const revision = a.launcher.revision
  a.settleCall(1)
  await waitFor(() => a.state() === 'none')
  assert.ok(a.launcher.revision > revision, 'state ETag must change on delayed release')
  const other = await b.start()
  await assert.rejects(resume, /active writable/)
  b.settleCall(0)
  await b.launcher.runs.get(other.runId).promise
  const resumed = JSON.parse(await resume())
  assert.equal(resumed.runId, runId)
  assert.equal(resumed.directory, directory)
  assert.equal(resumed.workspace.leased, true)
  assert.notEqual(inspect(), initial)
  assert.equal((await a.waitForCall(2)).resumeThreadId, 'thread-one')
  a.settleCall(2)
  await run.promise
  assert.equal(run.workspace.leased, false)
})

for (const end of ['timeout', 'stop']) {
  test(end + ' does not free the lease while the old runner is winding down', async t => {
    const { host } = fixture(t)
    const a = host()
    const b = host()
    const { runId } = await a.start()
    const run = a.launcher.runs.get(runId)
    if (end === 'timeout') a.launcher.armRunTimeout(run, 1)
    else a.launcher.stop()
    await waitFor(() => a.calls[0].signal.aborted)
    assert.equal(b.state(), 'active')
    await assert.rejects(b.start, /active writable/)
    a.settleCall(0)
    await waitFor(() => b.state() === 'none')
    if (end === 'timeout') assert.equal(run.errorCode, 'timeout')
    assert.equal(run.workspace.leased, false)
  })
}

test('corrupt records and live or indeterminate owners block writers, dead owners are reclaimable, old tokens cannot release replacements', t => {
  const root = createTempRoot()
  const dir = path.join(root, 'leases')
  const old = new LeaseManager({ root: dir, pid: 20001 })
  let alive = true
  const current = new LeaseManager({ root: dir, pid: 20002, isPidAlive: pid => {
    assert.equal(pid, 20001)
    return alive
  } })
  t.after(() => { current.dispose(); old.dispose(); removeTree(root) })
  const stale = old.acquire({ key: root, runId: 'original', sessionId: owner })
  const disk = fs.readFileSync(stale.file, 'utf8')
  assert.equal(disk.includes(stale.token), false)
  const acquire = () => current.acquire({ key: root, runId: 'replacement', sessionId: owner })
  assert.throws(acquire, { code: 'workspaceBusy' })
  alive = undefined
  assert.throws(acquire, { code: 'workspaceBusy' })
  alive = false
  assert.equal(current.inspectKey(root).state, 'stale')
  const replacement = acquire()
  assert.equal(old.release(stale), false)
  assert.equal(current.inspectKey(root).owner.runId, 'replacement')
  assert.equal(current.release({ ...replacement, token: 'wrong' }), false)
  assert.equal(current.release(replacement), true)
  assert.equal(current.release(replacement), false)
  for (const corrupt of ['{', '{}', JSON.stringify({ ...JSON.parse(disk), key: 'wrong-key' })]) {
    fs.writeFileSync(stale.file, corrupt)
    assert.equal(current.inspectKey(root).state, 'corrupt')
    assert.throws(acquire, { code: 'workspaceLeaseCorrupt' })
    assert.equal(fs.readFileSync(stale.file, 'utf8'), corrupt)
  }
})
