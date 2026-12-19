import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { normalizeLedgerRun } from '../lib/ledger.js'
import { WorkspaceError, WorkspaceManager, MAX_CLEANUP_LIST } from '../lib/workspace.js'
import {
  commitAll, createControlledRunner, createTempRoot, createWorkspaceTestHarness,
  initRepo, removeTree, runGit, snapshot, writeRepoFile,
} from '../test-fixtures/workspace-test-helpers.mjs'

const owner = 'session-1'
const input = { agent: 'codex', prompt: 'test task' }
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))

function fixture(t, options = {}) {
  const root = createTempRoot('agm repo 测试-')
  const repo = initRepo(path.join(root, 'source'))
  writeRepoFile(repo, '.gitignore', '*.ignored\n')
  writeRepoFile(repo, 'src/a', 'original\n')
  const base = commitAll(repo, 'base')
  const launchers = []
  const host = (overrides = {}) => {
    const h = createWorkspaceTestHarness({ root, sourceCwd: path.join(repo, 'src'), ...options, ...overrides })
    launchers.push(h.launcher)
    const invoke = async (name, args, session) => JSON.parse(await h.tools[name].execute(args, h.execFor(session)))
    const start = async () => {
      const info = await invoke('start', input)
      return { ...info, run: h.launcher.runs.get(info.runId) }
    }
    const cleanup = (runId, confirm, session) => invoke('cleanup', { runId, confirm }, session)
    return { ...h, start, cleanup, invoke }
  }
  t.after(() => {
    for (const launcher of launchers) launcher.stop()
    removeTree(root)
  })
  return { root, repo, base, host }
}

test('managed run metadata survives ledger v1 reload and outbox delivery, continuation reuses worktree and cleanup survives pruning', async t => {
  const controlled = createControlledRunner()
  const notices = []
  const { host, repo, base } = fixture(t, { ledger: true, runners: { codex: controlled.runner } })
  const a = host({ notifyCompletion: (session, text) => { notices.push({ session, text }) } })
  const { runId, run, directory, workspace, cleanupHint } = await a.start()
  const ledger = path.join(a.dataRoot, 'ledger.json')
  assert.match(cleanupHint, /cleanup_external_agent_workspace/)
  controlled.calls[0].onStart('native-thread')
  const expected = { ...workspace, leased: false }
  assert.deepEqual(read(ledger).runs[0].workspace, expected)
  Object.assign(run.workspace, { token: 'SECRET', controller: {}, prompt: 'SECRET', finalText: 'SECRET' })
  for (const runs of [[], [{ harness: 'codex', externalId: 'native-thread', steps: [], updatedAt: Date.now() }]]) {
    const state = a.launcher.merge({ ...snapshot(), runs }, owner)
    assert.equal(state.runs.length, 1)
    assert.deepEqual(state.runs[0].workspace, workspace)
    state.runs[0].workspace.leased = false
    assert.equal(run.workspace.leased, true)
  }
  assert.deepEqual((await a.invoke('listRuns', { runId })).runs[0].workspace, workspace)
  const active = await a.cleanup(runId)
  assert.equal(active.reason, 'active')
  assert.equal(active.removable, false)
  await assert.rejects(a.cleanup(runId, true), /active writable/)
  controlled.settleCall(0, { finalText: 'answer' })
  await run.promise
  a.launcher.flushCompletion(owner)
  assert.equal(notices.length, 1)
  assert.equal(notices[0].session, owner)
  for (const value of [runId, directory, workspace.branch, 'cleanup_external_agent_workspace']) {
    assert.ok(notices[0].text.includes(value), value)
  }
  for (const value of [notices, read(ledger), read(a.workspaces.registryFile)]) {
    assert.doesNotMatch(JSON.stringify(value), /SECRET|tokenHash|leaseId|instanceId|controller/)
  }
  assert.equal(read(ledger).schemaVersion, 1)
  assert.deepEqual(read(ledger).runs[0].workspace, expected)
  assert.equal((await a.workspaces.discardCreated(workspace.workspaceId)).ok, false)
  a.launcher.stop()
  const disk = read(ledger)
  Object.assign(disk.runs[0].workspace, { leased: true, token: 'SECRET' })
  fs.writeFileSync(ledger, JSON.stringify(disk))
  const b = host({ permission: 'readonly' })
  assert.deepEqual(b.launcher.getRun(runId, owner).workspace, expected)
  const preview = await b.cleanup(runId)
  assert.equal(preview.workspace.head, base)
  assert.equal(preview.workspace.baseCommit, base)
  assert.equal(preview.removable, true)
  const resume = () => b.invoke('continue', { runId, prompt: 'next' })
  const continued = await resume()
  assert.deepEqual(continued.workspace, workspace)
  assert.match(continued.cleanupHint, /cleanup_external_agent_workspace/)
  assert.equal(continued.directory, directory)
  const call = await controlled.waitForCall(1)
  assert.equal(call.cwd, directory)
  assert.equal(call.permission, 'allow')
  assert.equal(call.resumeThreadId, 'native-thread')
  controlled.settleCall(1)
  await b.launcher.runs.get(runId).promise
  assert.equal(read(b.workspaces.registryFile).workspaces.length, 1)
  b.launcher.stop()
  writeRepoFile(directory, 'src/a', 'valuable commit\n')
  const tip = commitAll(directory, 'keep me')
  const beforePrune = read(ledger)
  fs.writeFileSync(ledger, JSON.stringify({ ...beforePrune, runs: [], outbox: [] }))
  const c = host()
  assert.equal(c.launcher.runs.size, 0)
  assert.equal((await c.cleanup(runId)).workspace.head, tip)
  const aNewWriter = () => c.workspaces.leases.acquire({ cwd: directory })
  const gitCalls = []
  const git = c.workspaces._git.bind(c.workspaces)
  c.workspaces._git = (args, options) => {
    gitCalls.push(args)
    if (args[1] === 'remove') {
      assert.throws(() => aNewWriter(), { code: 'workspaceBusy' })
    }
    return git(args, options)
  }
  const report = await c.cleanup(runId, true)
  assert.equal(report.removed, true)
  assert.equal(report.registryUpdated, true)
  assert.deepEqual(gitCalls.filter(args => args[1] === 'remove'), [['worktree', 'remove', directory]])
  assert.equal(fs.existsSync(directory), false)
  assert.equal(runGit(repo, ['rev-parse', workspace.branch]).trim(), tip)
  assert.equal((await c.cleanup(runId)).reason, 'alreadyRemoved')
  assert.equal(read(c.workspaces.registryFile).workspaces[0].state, 'removed')
  fs.writeFileSync(ledger, JSON.stringify(beforePrune))
  fs.mkdirSync(directory)
  const d = host()
  await assert.rejects(d.invoke('continue', { runId, prompt: 'next' }), /removed|ownership/)
  assert.equal(controlled.calls.length, 2)
})

test('workspace whitelist bounds metadata and keeps old v1 runs compatible', () => {
  const raw = { id: 'test-run', sessionId: owner, harness: 'codex', status: 'done' }
  assert.equal(normalizeLedgerRun(raw).workspace, undefined)
  raw.workspace = {
    mode: 'worktree', owned: true, branch: 'x'.repeat(201), baseCommit: 'invalid',
    workspaceId: '../unsafe', writable: true, leased: true, degraded: 'wrong',
    token: 'SECRET', controller: {}, finalText: 'SECRET', prompt: 'SECRET', nested: { secret: 'SECRET' },
  }
  assert.deepEqual(normalizeLedgerRun(raw).workspace, { mode: 'worktree', owned: true, writable: true, leased: false })
  raw.workspace.mode = 'unsupported'
  assert.equal(normalizeLedgerRun(raw).workspace, undefined)
})

test('cleanup is owner-only, preview is read-only, and confirm rechecks tracked, untracked, ignored, locked and missing paths', async t => {
  const { host, repo } = fixture(t)
  const h = host()
  const { run, runId, directory } = await h.start()
  await run.promise
  const before = fs.readFileSync(h.workspaces.registryFile)
  for (const confirm of [true, false]) {
    await assert.rejects(h.cleanup(runId, confirm, 'other-session'), /No plugin-managed workspace/)
    await assert.rejects(h.cleanup('unknown', confirm), /No plugin-managed workspace/)
  }
  await assert.rejects(h.cleanup(runId, 'true'), /boolean/)
  const clean = await h.cleanup(runId)
  assert.equal(clean.preview, true)
  assert.equal(clean.removable, true)
  assert.deepEqual(fs.readFileSync(h.workspaces.registryFile), before)
  writeRepoFile(directory, 'src/a', 'modified\n')
  const ignored = writeRepoFile(directory, 'private.ignored', 'SECRET')
  const count = MAX_CLEANUP_LIST + 2
  const extra = Array.from({ length: count }, (_, i) => writeRepoFile(directory, 'file ' + i, 'untracked\n'))
  const dirty = await h.cleanup(runId)
  assert.equal(dirty.changes.modifiedCount, 1)
  assert.deepEqual(dirty.changes.modified, ['src/a'])
  assert.equal(dirty.changes.untrackedCount, count)
  assert.equal(dirty.changes.untracked.length, MAX_CLEANUP_LIST)
  assert.deepEqual(dirty.changes.ignored, ['private.ignored'])
  assert.doesNotMatch(JSON.stringify(dirty), /SECRET/)
  await assert.rejects(h.cleanup(runId, true), /not clean/)
  writeRepoFile(directory, 'src/a', 'original\n')
  await assert.rejects(h.cleanup(runId, true), /untracked/)
  for (const file of extra) fs.unlinkSync(file)
  assert.equal((await h.cleanup(runId)).reason, 'ignored')
  await assert.rejects(h.cleanup(runId, true), /ignored/)
  assert.equal(fs.readFileSync(ignored, 'utf8'), 'SECRET')
  fs.unlinkSync(ignored)
  runGit(repo, ['worktree', 'lock', '--reason', 'SECRET', directory])
  const locked = await h.cleanup(runId)
  assert.equal(locked.reason, 'locked')
  assert.doesNotMatch(JSON.stringify(locked), /SECRET/)
  await assert.rejects(h.cleanup(runId, true), /locked/)
  runGit(repo, ['worktree', 'unlock', directory])
  runGit(directory, ['update-index', '--assume-unchanged', 'src/a'])
  writeRepoFile(directory, 'src/a', 'hidden edit\n')
  assert.equal(runGit(directory, ['status', '--porcelain']), '')
  await assert.rejects(h.cleanup(runId, true), /index flags may hide edits/)
  assert.equal(fs.readFileSync(path.join(directory, 'src/a'), 'utf8'), 'hidden edit\n')
  fs.renameSync(directory, directory + '-moved')
  assert.equal((await h.cleanup(runId)).reason, 'missing')
  await assert.rejects(h.cleanup(runId, true), /no longer exists/)
  assert.deepEqual(fs.readFileSync(h.workspaces.registryFile), before)
})

test('cleanup refuses corrupt leases, divergent registration, foreign worktrees and corrupt or newer registries', async t => {
  const { host, root, repo } = fixture(t)
  const h = host()
  const { run, runId, directory, workspace } = await h.start()
  await run.promise
  const registry = h.workspaces.registryFile
  const lease = h.workspaces.leases.inspectKey(directory).file
  fs.writeFileSync(lease, '{')
  assert.equal((await h.cleanup(runId)).reason, 'lease-corrupt')
  await assert.rejects(h.cleanup(runId, true), /corrupt/)
  assert.equal(fs.readFileSync(lease, 'utf8'), '{')
  fs.unlinkSync(lease)
  const data = read(registry)
  const foreign = path.join(root, 'other')
  runGit(repo, ['worktree', 'add', '-q', '-b', 'agm/foreign', foreign, 'HEAD'])
  for (const fields of [{ path: foreign, branch: 'agm/foreign' }, { repoFingerprint: 'aaaaaaaaaaaaaaaa' }, { branch: workspace.branch + '1' }]) {
    fs.writeFileSync(registry, JSON.stringify({ ...data, workspaces: [{ ...data.workspaces[0], ...fields }] }))
    assert.equal((await h.cleanup(runId)).reason, 'inconsistent')
    await assert.rejects(h.cleanup(runId, true), /metadata/)
    assert.ok(fs.existsSync(foreign) && fs.existsSync(directory))
  }
  for (const corrupt of ['{', '{"schemaVersion":1}', '{"schemaVersion":2}', JSON.stringify({ ...data, workspaces: [...data.workspaces, ...data.workspaces] })]) {
    fs.writeFileSync(registry, corrupt)
    await assert.rejects(h.cleanup(runId), /registry.*unavailable/)
    await assert.rejects(h.cleanup(runId, true), /registry.*unavailable/)
    assert.equal(fs.readFileSync(registry, 'utf8'), corrupt)
    assert.ok(fs.existsSync(directory))
  }
})

test('both launch paths roll back only the newly prepared worktree on bind failure and release the lease', async t => {
  const controlled = createControlledRunner()
  const { host, repo } = fixture(t, { runners: { codex: controlled.runner } })
  const h = host()
  writeRepoFile(repo, 'src/a', 'uncommitted\n')
  writeRepoFile(repo, 'private.ignored', 'keep in source\n')
  const before = runGit(repo, ['worktree', 'list', '--porcelain'])
  h.workspaces.bindRun = () => { throw new WorkspaceError('workspaceRegistryUnavailable', 'injected bind failure') }
  for (const tool of [h.tools.start, h.tools.run]) {
    await assert.rejects(tool.execute(input, h.execFor()), error => {
      assert.match(error.message, /injected bind failure/)
      assert.doesNotMatch(error.message, /rollback/)
      return true
    })
    assert.equal(h.launcher.runs.size, 0)
    assert.equal(controlled.calls.length, 0)
    assert.deepEqual(fs.readdirSync(h.workspaces.leases.dir), [])
    assert.deepEqual(read(h.workspaces.registryFile).workspaces, [])
    assert.equal(runGit(repo, ['branch', '--list', 'agm/*']), '')
    assert.equal(runGit(repo, ['worktree', 'list', '--porcelain']), before)
    assert.equal(fs.readFileSync(path.join(repo, 'src/a'), 'utf8'), 'uncommitted\n')
  }
})

test('a failed blocking runner keeps the bound workspace and reports path, branch and cleanup guidance', async t => {
  const { host } = fixture(t, { runners: { codex: () => { throw new Error('fake runner failed') } } })
  const h = host()
  await assert.rejects(h.tools.run.execute(input, h.execFor()), error => {
    const [rec] = read(h.workspaces.registryFile).workspaces
    assert.ok(fs.existsSync(rec.path))
    for (const value of [rec.runId, rec.path, rec.branch, 'cleanup_external_agent_workspace']) assert.ok(error.message.includes(value))
    assert.equal(h.workspaces.leases.inspectKey(rec.path).state, 'none')
    return true
  })
})

function aliasRootForT(root) {
  const realBase = path.join(root, 'canonical-base')
  fs.mkdirSync(realBase, { recursive: true })
  const aliasBase = path.join(root, 'aliased-base')
  try {
    fs.symlinkSync(realBase, aliasBase, process.platform === 'win32' ? 'junction' : 'dir')
    return { realBase, aliasBase, kind: 'junction/symlink' }
  } catch { /* try Windows 8.3 short path below */ }
  if (process.platform === 'win32') {
    try {
      const short = execFileSync('cmd.exe', ['/d', '/c', 'for %I in ("' + realBase + '") do @echo %~sI'], { encoding: 'utf8', windowsHide: true }).trim()
      const long = fs.realpathSync.native ? fs.realpathSync.native(realBase) : fs.realpathSync(realBase)
      if (short && path.resolve(short).toLowerCase() !== path.resolve(long).toLowerCase()) {
        return { realBase: long, aliasBase: short, kind: '8.3-short-path' }
      }
    } catch { /* 8.3 short names unavailable */ }
  }
  return null
}

test('aliased plugin data root canonicalizes for create, continuation, preview/cleanup and rollback', async t => {
  const root = createTempRoot('agm-ws-alias-')
  const normalized = value => (process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value))
  const alias = aliasRootForT(root)
  if (!alias) {
    removeTree(root)
    t.skip('no junction/symlink or 8.3 short path available for the data root')
    return
  }
  const repo = initRepo(path.join(root, 'repo'))
  writeRepoFile(repo, 'a.txt', 'a\n')
  const base = commitAll(repo, 'init')
  const canonicalReal = fs.realpathSync.native ? fs.realpathSync.native(alias.realBase) : fs.realpathSync(alias.realBase)
  const canonicalData = path.join(canonicalReal, 'data')
  const controlled = createControlledRunner()
  const h = createWorkspaceTestHarness({ root: alias.aliasBase, sourceCwd: repo, runners: { codex: controlled.runner } })
  let rollbackManager = null
  t.after(() => {
    rollbackManager?.dispose()
    h.launcher.stop()
    removeTree(root)
  })
  // The manager canonicalizes the aliased root even though the "data" tail does not exist yet.
  assert.equal(normalized(h.workspaces.root), normalized(canonicalData))
  assert.equal(normalized(h.workspaces.registryFile), normalized(path.join(canonicalData, 'workspaces.json')))
  assert.equal(normalized(h.workspaces.leases.dir), normalized(path.join(canonicalData, 'leases')))
  assert.equal(normalized(h.workspaces.noHooksPath), normalized(path.join(canonicalData, '.hooks-disabled')))

  const started = JSON.parse(await h.tools.start.execute({ agent: 'codex', prompt: 'alias task' }, h.execFor()))
  assert.equal(started.workspace.mode, 'worktree')
  assert.ok(normalized(started.directory).startsWith(normalized(path.join(canonicalData, 'worktrees'))))
  assert.equal(controlled.calls[0].cwd, started.directory)
  controlled.calls[0].onStart('native-alias')
  controlled.settleCall(0, { finalText: 'alias done' })
  await h.launcher.runs.get(started.runId).promise
  assert.equal(fs.existsSync(h.workspaces.registryFile), true)

  const continued = JSON.parse(await h.tools.continue.execute({ runId: started.runId, prompt: 'alias next' }, h.execFor()))
  assert.equal(continued.runId, started.runId)
  assert.equal(continued.directory, started.directory)
  assert.equal(continued.workspace.leased, true)
  const second = await controlled.waitForCall(1)
  assert.equal(second.cwd, started.directory)
  assert.equal(second.resumeThreadId, 'native-alias')
  controlled.settleCall(1, { finalText: 'alias turn 2' })
  await h.launcher.runs.get(started.runId).promise

  const preview = JSON.parse(await h.tools.cleanup.execute({ runId: started.runId }, h.execFor()))
  assert.equal(preview.preview, true)
  assert.equal(preview.removable, true)
  assert.equal(preview.reason, '')
  assert.equal(preview.workspace.path, started.directory)
  assert.equal(fs.existsSync(started.directory), true)
  const removed = JSON.parse(await h.tools.cleanup.execute({ runId: started.runId, confirm: true }, h.execFor()))
  assert.equal(removed.removed, true)
  assert.equal(fs.existsSync(started.directory), false)
  assert.equal(read(h.workspaces.registryFile).workspaces[0].state, 'removed')
  assert.equal(runGit(repo, ['rev-parse', '--verify', 'refs/heads/' + started.workspace.branch]).trim(), base)

  // Rollback through the aliased root (with a non-existent data tail) must still recognize and remove only its new resources.
  const rollbackRepo = initRepo(path.join(root, 'rollback-repo'))
  writeRepoFile(rollbackRepo, 'b.txt', 'b\n')
  commitAll(rollbackRepo, 'rollback init')
  const beforeBranches = runGit(rollbackRepo, ['branch', '--format=%(refname:short)'])
  const beforeWorktrees = runGit(rollbackRepo, ['worktree', 'list', '--porcelain'])
  rollbackManager = new WorkspaceManager({
    root: path.join(alias.aliasBase, 'rollback-data'),
    fault: async (point) => { if (point === 'after-copy') throw new Error('injected alias copy failure') },
  })
  assert.equal(normalized(rollbackManager.root), normalized(path.join(canonicalReal, 'rollback-data')))
  await assert.rejects(() => rollbackManager.createForRun({ sourceCwd: rollbackRepo, sessionId: 'session-1' }), error => {
    assert.match(error.message, /injected alias copy failure/)
    assert.match(error.message, /rolled back; no run was started/)
    return true
  })
  assert.equal(runGit(rollbackRepo, ['branch', '--format=%(refname:short)']), beforeBranches)
  assert.equal(runGit(rollbackRepo, ['worktree', 'list', '--porcelain']), beforeWorktrees)
  const rollbackRegistryFile = path.join(canonicalReal, 'rollback-data', 'workspaces.json')
  assert.equal(fs.existsSync(rollbackRegistryFile), true)
  assert.deepEqual(JSON.parse(fs.readFileSync(rollbackRegistryFile, 'utf8')).workspaces, [])
  const rollbackWorktrees = path.join(canonicalReal, 'rollback-data', 'worktrees')
  const leftover = fs.existsSync(rollbackWorktrees) ? fs.readdirSync(rollbackWorktrees, { recursive: true }).filter(item => !String(item).includes('.git')) : []
  assert.deepEqual(leftover, [])
})

test('continuation verifies managed worktree registration and branch before touching the run or spawning', async t => {
  const controlled = createControlledRunner()
  const { host, repo, root } = fixture(t, { runners: { codex: controlled.runner } })
  const h = host()
  const { runId, run, directory, workspace } = await h.start()
  controlled.calls[0].onStart('native-thread')
  controlled.settleCall(0, { finalText: 'first' })
  await run.promise
  assert.equal(run.status, 'done')
  const resume = () => h.tools.continue.execute({ runId, prompt: 'next' }, h.execFor())

  // Valid continuation still works while registration and branch are intact.
  const valid = JSON.parse(await resume())
  assert.equal(valid.runId, runId)
  assert.equal(valid.directory, directory)
  assert.equal(valid.workspace.leased, true)
  const call1 = await controlled.waitForCall(1)
  assert.equal(call1.cwd, directory)
  assert.equal(call1.resumeThreadId, 'native-thread')
  controlled.settleCall(1, { finalText: 'second' })
  await run.promise
  assert.equal(run.workspace.leased, false)

  const assertRefusedSafely = async (pattern) => {
    const before = {
      status: run.status, generation: run.generation, turnCount: run.turnCount, settled: run.settled,
      revision: h.launcher.revision, calls: controlled.calls.length, promise: run.promise,
    }
    await assert.rejects(resume, error => {
      assert.match(error.message, pattern)
      return true
    })
    assert.equal(run.status, before.status)
    assert.equal(run.generation, before.generation)
    assert.equal(run.turnCount, before.turnCount)
    assert.equal(run.settled, before.settled)
    assert.equal(h.launcher.revision, before.revision)
    assert.equal(controlled.calls.length, before.calls)
    assert.equal(run.promise, before.promise)
    assert.equal(run.workspace.leased, false)
    assert.equal(h.launcher.activeCount(), 0)
    assert.equal(h.workspaces.leases.inspectKey(directory).state, 'none')
    assert.deepEqual(fs.readdirSync(h.workspaces.leases.dir).filter(name => name.endsWith('.json')), [])
  }

  // Same physical path re-registered as a worktree of the same repo on a different branch.
  runGit(repo, ['worktree', 'remove', directory])
  runGit(repo, ['branch', 'foreign-branch', 'HEAD'])
  runGit(repo, ['worktree', 'add', directory, 'foreign-branch'])
  await assertRefusedSafely(/recorded Git registration|registered worktree branch|checked-out branch|No continuation was started/)
  assert.equal(runGit(directory, ['symbolic-ref', '--short', 'HEAD']).trim(), 'foreign-branch')
  assert.ok(fs.existsSync(path.join(directory, '.git')))

  // Same path registered as a worktree of a different repository.
  runGit(repo, ['worktree', 'remove', directory])
  const otherRepo = initRepo(path.join(root, 'foreign-repo'))
  writeRepoFile(otherRepo, 'foreign.txt', 'foreign\n')
  commitAll(otherRepo, 'foreign init')
  runGit(otherRepo, ['worktree', 'add', '-q', '-b', 'foreign-other', directory, 'HEAD'])
  await assertRefusedSafely(/worktree root|Git worktree|recorded Git registration|No continuation was started/)
  runGit(otherRepo, ['worktree', 'remove', directory])

  // Same path present but no longer a registered worktree at all.
  fs.mkdirSync(directory)
  fs.writeFileSync(path.join(directory, 'stray.txt'), 'not a worktree')
  await assertRefusedSafely(/worktree|Git|registration|No continuation was started/i)
  fs.rmSync(directory, { recursive: true, force: true })

  // Restoring the recorded branch/worktree registration makes continuation valid again.
  runGit(repo, ['worktree', 'add', directory, workspace.branch])
  const restored = JSON.parse(await resume())
  assert.equal(restored.runId, runId)
  assert.equal(restored.directory, directory)
  const call2 = await controlled.waitForCall(2)
  assert.equal(call2.cwd, directory)
  controlled.settleCall(2, { finalText: 'third' })
  await run.promise
  assert.equal(run.status, 'done')
  assert.equal(run.workspace.leased, false)
  assert.equal(h.workspaces.leases.inspectKey(directory).state, 'none')
})
