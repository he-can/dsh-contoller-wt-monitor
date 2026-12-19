import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createExternalToolDefinitions } from '../lib/ai-tools.js'
import { WorkspaceManager, WorkspaceError } from '../lib/workspace.js'
import {
  LIVE_OPTIONS, commitAll, createControlledRunner, createTempRoot, createWorkspaceTestHarness, initRepo, removeTree,
  runGit, runGitResult, statusV2, symlinkCapable, writeRepoFile,
} from '../test-fixtures/workspace-test-helpers.mjs'

test('auto worktree inherits staged/unstaged/deleted/renamed/binary/unicode/untracked state without touching the source', async () => {
  const root = createTempRoot('agm-ws-inherit-')
  const repo = initRepo(path.join(root, 'repo'))
  const canSymlink = symlinkCapable()
  try {
    writeRepoFile(repo, '.gitignore', 'ignored.txt\nnode_modules/\nignored-dir/\n')
    writeRepoFile(repo, 'a.txt', 'one\n')
    writeRepoFile(repo, 'del-staged.txt', 'delete staged\n')
    writeRepoFile(repo, 'del-unstaged.txt', 'delete unstaged\n')
    writeRepoFile(repo, 'rename-old.txt', 'rename me\n')
    writeRepoFile(repo, 'bin.dat', Buffer.from([0, 1, 2, 255, 10, 13, 0]))
    writeRepoFile(repo, 'space name.txt', 'space\n')
    writeRepoFile(repo, '目录/文件-测试.txt', 'unicode\n')
    writeRepoFile(repo, 'dir/u.txt', 'dir\n')
    if (canSymlink) fs.symlinkSync('a.txt', path.join(repo, 'link-tracked.txt'), 'file')
    writeRepoFile(repo, 'node_modules/pkg/index.js', 'old ignored\n')
    commitAll(repo, 'initial')

    // staged modification then further unstaged edit (MM)
    writeRepoFile(repo, 'a.txt', 'staged version\n')
    runGit(repo, ['add', 'a.txt'])
    writeRepoFile(repo, 'a.txt', 'unstaged final\n')
    // staged new file
    writeRepoFile(repo, 'added-staged.txt', 'new staged\n')
    runGit(repo, ['add', 'added-staged.txt'])
    // staged deletion
    runGit(repo, ['rm', '-q', 'del-staged.txt'])
    // unstaged deletion
    fs.rmSync(path.join(repo, 'del-unstaged.txt'))
    // staged rename
    runGit(repo, ['mv', 'rename-old.txt', 'renamed-new.txt'])
    // binary unstaged change
    fs.writeFileSync(path.join(repo, 'bin.dat'), Buffer.from([255, 254, 0, 1, 2, 3, 128, 10]))
    // unicode / space / dir unstaged edits
    writeRepoFile(repo, 'space name.txt', 'space changed\n')
    writeRepoFile(repo, '目录/文件-测试.txt', 'unicode changed\n')
    writeRepoFile(repo, 'dir/u.txt', 'dir changed\n')
    if (canSymlink) {
      fs.rmSync(path.join(repo, 'link-tracked.txt'))
      fs.symlinkSync('dir/u.txt', path.join(repo, 'link-tracked.txt'), 'file')
    }
    // untracked files/dirs
    writeRepoFile(repo, 'untracked-测试 space.txt', 'untracked unicode\n')
    writeRepoFile(repo, 'newdir/keep.txt', 'new dir file\n')
    writeRepoFile(repo, 'newdir/ignored-sub/secret.txt', 'ignored inside new dir\n')
    writeRepoFile(repo, '.gitignore', '.gitignore\nignored.txt\nnode_modules/\nignored-dir/\nnewdir/ignored-sub/\n')
    runGit(repo, ['add', '.gitignore'])
    // ignored content at source
    writeRepoFile(repo, 'ignored.txt', 'do not copy\n')
    writeRepoFile(repo, 'ignored-dir/secret.txt', 'do not copy dir\n')
    writeRepoFile(repo, 'node_modules/pkg/index.js', 'new ignored\n')
    if (canSymlink) fs.symlinkSync('a.txt', path.join(repo, 'untracked-link.txt'), 'file')

    const beforeStatus = statusV2(repo)
    const beforeIndex = runGit(repo, ['ls-files', '--stage'])
    const beforeHead = runGit(repo, ['rev-parse', 'HEAD']).trim()
    const expectedA = fs.readFileSync(path.join(repo, 'a.txt'))
    const manager = new WorkspaceManager({ root: path.join(root, 'data'), diag: () => {} })
    try {
      const created = await manager.createForRun({ sourceCwd: repo, sessionId: 'session-1' })
      assert.equal(created.mode, 'worktree')
      assert.equal(created.owned, true)
      assert.equal(created.writable, true)
      assert.equal(created.baseCommit, beforeHead)
      assert.match(created.branch, /^agm\/[A-Za-z0-9._-]+$/)
      assert.ok(created.path.startsWith(path.join(root, 'data', 'worktrees')))
      assert.ok(created.workspaceId)

      // source is untouched: status, index entries and working content remain exactly as before
      assert.equal(statusV2(repo), beforeStatus, 'source status must not change')
      assert.equal(runGit(repo, ['ls-files', '--stage']), beforeIndex, 'source index entries must not change')
      assert.deepEqual(fs.readFileSync(path.join(repo, 'a.txt')), expectedA)
      assert.equal(fs.readFileSync(path.join(repo, 'ignored.txt'), 'utf8'), 'do not copy\n')

      // target index/working tree reproduce tracked status distinctions (staged vs unstaged)
      assert.equal(statusV2(created.path), beforeStatus, 'target status for tracked/untracked non-ignored paths must match source')
      assert.deepEqual(fs.readFileSync(path.join(created.path, 'a.txt')), expectedA)
      assert.equal(fs.readFileSync(path.join(created.path, 'added-staged.txt'), 'utf8'), 'new staged\n')
      assert.equal(fs.existsSync(path.join(created.path, 'del-staged.txt')), false)
      assert.equal(fs.existsSync(path.join(created.path, 'del-unstaged.txt')), false)
      assert.equal(fs.existsSync(path.join(created.path, 'rename-old.txt')), false)
      assert.equal(fs.readFileSync(path.join(created.path, 'renamed-new.txt'), 'utf8'), 'rename me\n')
      assert.deepEqual(fs.readFileSync(path.join(created.path, 'bin.dat')), Buffer.from([255, 254, 0, 1, 2, 3, 128, 10]))
      assert.equal(fs.readFileSync(path.join(created.path, 'space name.txt'), 'utf8'), 'space changed\n')
      assert.equal(fs.readFileSync(path.join(created.path, '目录', '文件-测试.txt'), 'utf8'), 'unicode changed\n')
      assert.equal(fs.readFileSync(path.join(created.path, 'dir', 'u.txt'), 'utf8'), 'dir changed\n')
      assert.equal(fs.readFileSync(path.join(created.path, 'untracked-测试 space.txt'), 'utf8'), 'untracked unicode\n')
      assert.equal(fs.readFileSync(path.join(created.path, 'newdir', 'keep.txt'), 'utf8'), 'new dir file\n')
      if (canSymlink) {
        assert.equal(fs.readlinkSync(path.join(created.path, 'link-tracked.txt')), fs.readlinkSync(path.join(repo, 'link-tracked.txt')))
        assert.equal(fs.readlinkSync(path.join(created.path, 'untracked-link.txt')), 'a.txt')
      }
      // ignored files and .git internals are never copied
      assert.equal(fs.existsSync(path.join(created.path, 'ignored.txt')), false)
      assert.equal(fs.existsSync(path.join(created.path, 'ignored-dir')), false)
      assert.equal(fs.existsSync(path.join(created.path, 'node_modules')), false)
      assert.equal(fs.existsSync(path.join(created.path, 'newdir', 'ignored-sub')), false)
      assert.equal(fs.lstatSync(path.join(created.path, '.git')).isFile(), true, 'linked worktree .git is a pointer file, not copied internals')

      assert.equal(runGit(created.path, ['rev-parse', 'HEAD']).trim(), beforeHead)
      assert.equal(runGit(created.path, ['symbolic-ref', '--short', 'HEAD']).trim(), created.branch)

      const registry = JSON.parse(fs.readFileSync(path.join(root, 'data', 'workspaces.json'), 'utf8'))
      assert.equal(registry.schemaVersion, 1)
      assert.equal(registry.workspaces.length, 1)
      const record = registry.workspaces[0]
      assert.equal(record.id, created.workspaceId)
      assert.equal(record.state, 'active')
      assert.equal(record.path, created.path)
      assert.equal(record.branch, created.branch)
      assert.equal(record.baseCommit, beforeHead)
      assert.equal(record.sessionId, 'session-1')
      const registryText = fs.readFileSync(path.join(root, 'data', 'workspaces.json'), 'utf8')
      assert.equal(/tokenHash|leaseId|instanceId|prompt|finalText/.test(registryText), false)
    } finally {
      manager.dispose()
    }
  } finally {
    removeTree(root)
  }
})

test('file and directory replacements copy only Git-enumerated files, including a staged deletion replaced by an ignored file', async t => {
  const root = createTempRoot()
  const repo = initRepo(path.join(root, 'repo'))
  const manager = new WorkspaceManager({ root: path.join(root, 'data') })
  t.after(() => { manager.dispose(); removeTree(root) })
  writeRepoFile(repo, 'node', 'was file\n')
  writeRepoFile(repo, 'tree/child', 'was directory\n')
  writeRepoFile(repo, 'private', 'was tracked\n')
  commitAll(repo, 'base')
  runGit(repo, ['rm', '-q', 'private'])
  writeRepoFile(repo, '.gitignore', 'private\n*.secret\n')
  writeRepoFile(repo, 'private', 'SECRET')
  fs.unlinkSync(path.join(repo, 'node'))
  writeRepoFile(repo, 'node/child', 'included\n')
  writeRepoFile(repo, 'node/key.secret', 'SECRET')
  runGit(repo, ['rm', '-q', 'tree/child'])
  writeRepoFile(repo, 'tree', 'now file\n')
  runGit(repo, ['add', 'tree'])
  const before = statusV2(repo)
  const created = await manager.createForRun({ sourceCwd: repo, sessionId: 's1' })
  assert.equal(statusV2(created.path), before)
  assert.equal(fs.existsSync(path.join(created.path, 'private')), false)
  assert.equal(fs.existsSync(path.join(created.path, 'node/key.secret')), false)
  assert.equal(fs.readFileSync(path.join(created.path, 'node/child'), 'utf8'), 'included\n')
  assert.equal(fs.readFileSync(path.join(created.path, 'tree'), 'utf8'), 'now file\n')
})

test('failed Git discovery and damaged metadata never degrade to a writable in-place launch', async t => {
  const root = createTempRoot()
  const repo = initRepo(path.join(root, 'repo'))
  const h = createWorkspaceTestHarness({ root, sourceCwd: repo })
  t.after(() => { h.launcher.stop(); removeTree(root) })
  const start = () => h.tools.start.execute({ agent: 'codex', prompt: 'task' }, h.execFor())
  h.workspaces.git = path.join(root, 'missing-git')
  await assert.rejects(start, /Check Git/)
  h.workspaces.git = 'git'
  fs.writeFileSync(path.join(repo, '.git', 'HEAD'), 'broken')
  await assert.rejects(start, /Check Git/)
  assert.equal(h.launcher.runs.size, 0)
})

test('rollback preserves a colliding directory and independent changes after worktree creation', async t => {
  const root = createTempRoot()
  const repo = initRepo(path.join(root, 'repo'))
  writeRepoFile(repo, 'tracked', 'original\n')
  commitAll(repo, 'base')
  t.after(() => removeTree(root))
  for (const stage of ['before-branch', 'after-copy']) {
    let saved
    const manager = new WorkspaceManager({
      root: path.join(root, stage),
      fault(point, { record }) {
        if (point !== stage) return
        saved = writeRepoFile(record.path, 'independent', 'keep me')
        throw new Error('interrupted')
      },
    })
    try {
      await assert.rejects(manager.createForRun({ sourceCwd: repo, sessionId: 's1' }), /Manual recovery/)
      assert.equal(fs.readFileSync(saved, 'utf8'), 'keep me')
    } finally {
      manager.dispose()
    }
  }
})

test('auto mode degrades for non-Git directories but rejects unborn, bare, missing and conflicted sources without creating anything', async () => {
  const root = createTempRoot('agm-ws-errors-')
  try {
    const manager = new WorkspaceManager({ root: path.join(root, 'data'), diag: () => {} })
    try {
      const plain = path.join(root, 'plain')
      fs.mkdirSync(plain)
      fs.writeFileSync(path.join(plain, 'f.txt'), 'plain\n')
      const degraded = await manager.createForRun({ sourceCwd: plain, sessionId: 's1' })
      assert.deepEqual(degraded, { degraded: 'notGit' })
      assert.equal(fs.existsSync(path.join(root, 'data', 'worktrees')), false)

      const missing = path.join(root, 'does-not-exist')
      await assert.rejects(() => manager.createForRun({ sourceCwd: missing, sessionId: 's1' }), /does not exist or is not a directory/)

      const unborn = initRepo(path.join(root, 'unborn'))
      await assert.rejects(() => manager.createForRun({ sourceCwd: unborn, sessionId: 's1' }), /no commits yet|unborn HEAD/)
      assert.deepEqual(runGit(unborn, ['branch', '--list']).trim(), '')
      const checkoutEntries = runGit(unborn, ['worktree', 'list', '--porcelain']).match(/^worktree /gm)
      assert.equal(checkoutEntries?.length, 1, 'only the original checkout is listed')

      const bare = path.join(root, 'bare.git')
      fs.mkdirSync(bare)
      runGit(bare, ['init', '--bare', '-q'])
      await assert.rejects(() => manager.createForRun({ sourceCwd: bare, sessionId: 's1' }), /bare Git repository/)

      const conflict = initRepo(path.join(root, 'conflict'))
      writeRepoFile(conflict, 'shared.txt', 'base\n')
      commitAll(conflict, 'base')
      runGit(conflict, ['checkout', '-q', '-b', 'other'])
      writeRepoFile(conflict, 'shared.txt', 'other\n')
      commitAll(conflict, 'other')
      runGit(conflict, ['checkout', '-q', 'main'])
      writeRepoFile(conflict, 'shared.txt', 'main\n')
      commitAll(conflict, 'main')
      const merge = runGitResult(conflict, ['merge', '--no-edit', 'other'])
      assert.notEqual(merge.status, 0, 'fixture must be conflicted')
      await assert.rejects(() => manager.createForRun({ sourceCwd: conflict, sessionId: 's1' }), /in-progress Git merge|unresolved merge conflicts/)
      const registryPath = path.join(root, 'data', 'workspaces.json')
      if (fs.existsSync(registryPath)) {
        const registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'))
        assert.equal(registry.workspaces.filter((item) => item.state === 'active' || item.state === 'creating').length, 0)
      }
      assert.equal(fs.existsSync(path.join(root, 'data', 'worktrees')), false)
    } finally {
      manager.dispose()
    }
  } finally {
    removeTree(root)
  }
})

test('creation rejects branch/path collisions without touching existing worktrees, and rollback removes only newly created resources', async () => {
  const root = createTempRoot('agm-ws-collision-')
  const repo = initRepo(path.join(root, 'repo'))
  try {
    writeRepoFile(repo, 'a.txt', 'a\n')
    commitAll(repo, 'init')
    const manager = new WorkspaceManager({ root: path.join(root, 'data'), slugGenerator: () => 'fixed-slug', diag: () => {} })
    try {
      const first = await manager.createForRun({ sourceCwd: repo, sessionId: 's1' })
      assert.equal(first.branch, 'agm/fixed-slug')
      await assert.rejects(() => manager.createForRun({ sourceCwd: repo, sessionId: 's1' }), /unique plugin-managed workspace path and branch|collisions/)
      assert.equal(fs.existsSync(first.path), true)
      assert.equal(runGit(repo, ['branch', '--list', 'agm/fixed-slug']).includes('agm/fixed-slug'), true)
      const registry = JSON.parse(fs.readFileSync(path.join(root, 'data', 'workspaces.json'), 'utf8'))
      assert.equal(registry.workspaces.length, 1)
      assert.equal(registry.workspaces[0].state, 'active')
    } finally {
      manager.dispose()
    }

    // rollback after partial inheritance: new target and branch disappear, source remains intact
    const beforeRollback = runGit(repo, ['worktree', 'list', '--porcelain'])
    const rollbackRoot = path.join(root, 'data-rollback')
    const failing = new WorkspaceManager({
      root: rollbackRoot,
      fault: async (point) => { if (point === 'after-copy') throw new Error('injected copy failure') },
    })
    try {
      await assert.rejects(() => failing.createForRun({ sourceCwd: repo, sessionId: 's1' }), (error) => {
        assert.ok(error instanceof WorkspaceError)
        assert.match(error.message, /injected copy failure/)
        assert.match(error.message, /rolled back; no run was started/)
        return true
      })
      assert.equal(runGit(repo, ['worktree', 'list', '--porcelain']), beforeRollback)
      assert.deepEqual(runGit(repo, ['branch', '--format=%(refname:short)']).trim().split('\n'), ['agm/fixed-slug', 'main'])
      const registryFile = path.join(rollbackRoot, 'workspaces.json')
      if (fs.existsSync(registryFile)) {
        const registry = JSON.parse(fs.readFileSync(registryFile, 'utf8'))
        assert.equal(registry.workspaces.filter((item) => item.state === 'active' || item.state === 'creating').length, 0)
      }
      const worktreeDir = path.join(rollbackRoot, 'worktrees')
      const remaining = fs.existsSync(worktreeDir) ? fs.readdirSync(worktreeDir, { recursive: true }).filter((name) => !String(name).includes('.git')) : []
      assert.deepEqual(remaining, [])
      assert.equal(statusV2(repo).includes('a.txt'), false)
    } finally {
      failing.dispose()
    }

    // rollback failure surfaces bounded manual recovery guidance and leaves the new resources identifiable
    const brokenRoot = path.join(root, 'data-rollback-failed')
    const broken = new WorkspaceManager({
      root: brokenRoot,
      fault: async (point) => {
        if (point === 'after-copy') throw new Error('copy failed')
        if (point === 'rollback') throw new Error('rollback command failed')
      },
    })
    try {
      await assert.rejects(() => broken.createForRun({ sourceCwd: repo, sessionId: 's1' }), (error) => {
        assert.match(error.message, /copy failed/)
        assert.match(error.message, /Automatic rollback could not fully remove/)
        assert.match(error.message, /Manual recovery/)
        assert.match(error.message, /worktree list/)
        assert.ok(error.message.length < 1400)
        return true
      })
      const registry = JSON.parse(fs.readFileSync(path.join(brokenRoot, 'workspaces.json'), 'utf8'))
      assert.equal(registry.workspaces.length, 1)
      assert.equal(registry.workspaces[0].state, 'failed')
      assert.equal(fs.existsSync(registry.workspaces[0].path), true)
      assert.ok(runGit(repo, ['branch', '--list']).includes(registry.workspaces[0].branch))
    } finally {
      broken.dispose()
    }
  } finally {
    removeTree(root)
  }
})

test('sparse-checkout is preserved for cone and non-cone patterns while excluded paths stay absent', async () => {
  const root = createTempRoot('agm-ws-sparse-')
  const repo = initRepo(path.join(root, 'repo'))
  try {
    writeRepoFile(repo, 'root.txt', 'root\n')
    writeRepoFile(repo, '.gitignore', 'ignored*\n')
    writeRepoFile(repo, 'keep/f.txt', 'keep\n')
    writeRepoFile(repo, 'other/f.txt', 'other f\n')
    writeRepoFile(repo, 'other/other.txt', 'other other\n')
    writeRepoFile(repo, 'nested/deep/f.txt', 'deep\n')
    commitAll(repo, 'init')
    const manager = new WorkspaceManager({ root: path.join(root, 'data'), diag: () => {} })
    try {
      // cone mode
      runGit(repo, ['sparse-checkout', 'set', '--cone', 'keep/'])
      writeRepoFile(repo, 'keep/f.txt', 'keep dirty\n')
      writeRepoFile(repo, 'keep/new.txt', 'keep untracked\n')
      writeRepoFile(repo, 'ignored-file.txt', 'ignored\n')
      const sourceListCone = runGit(repo, ['sparse-checkout', 'list'])
      const sourceStatusCone = statusV2(repo)
      const cone = await manager.createForRun({ sourceCwd: repo, sessionId: 's1' })
      assert.equal(runGit(cone.path, ['sparse-checkout', 'list']), sourceListCone)
      assert.equal(runGit(cone.path, ['config', '--get', 'core.sparseCheckout']).trim(), 'true')
      assert.equal(runGit(cone.path, ['config', '--get', 'core.sparseCheckoutCone']).trim(), 'true')
      assert.equal(fs.readFileSync(path.join(cone.path, 'keep', 'f.txt'), 'utf8'), 'keep dirty\n')
      assert.equal(fs.readFileSync(path.join(cone.path, 'keep', 'new.txt'), 'utf8'), 'keep untracked\n')
      assert.equal(fs.readFileSync(path.join(cone.path, 'root.txt'), 'utf8'), 'root\n')
      assert.equal(fs.existsSync(path.join(cone.path, 'other', 'f.txt')), false)
      assert.equal(fs.existsSync(path.join(cone.path, 'nested', 'deep', 'f.txt')), false)
      assert.equal(fs.existsSync(path.join(cone.path, 'ignored-file.txt')), false)
      assert.equal(statusV2(cone.path), sourceStatusCone)
      assert.equal(statusV2(repo), sourceStatusCone)

      // non-cone mode with inclusion and negation patterns
      runGit(repo, ['sparse-checkout', 'set', '--no-cone', '--stdin'], { input: 'keep/\n/other/\n!other/f.txt\n' })
      const sourceListNonCone = runGit(repo, ['sparse-checkout', 'list'])
      const sourceStatusNonCone = statusV2(repo)
      const nonCone = await manager.createForRun({ sourceCwd: repo, sessionId: 's1' })
      assert.equal(runGit(nonCone.path, ['sparse-checkout', 'list']), sourceListNonCone)
      assert.equal(runGit(nonCone.path, ['config', '--get', 'core.sparseCheckoutCone']).trim(), 'false')
      assert.equal(fs.existsSync(path.join(nonCone.path, 'keep', 'f.txt')), true)
      assert.equal(fs.readFileSync(path.join(nonCone.path, 'keep', 'f.txt'), 'utf8'), 'keep dirty\n')
      assert.equal(fs.existsSync(path.join(nonCone.path, 'other', 'other.txt')), true)
      assert.equal(fs.existsSync(path.join(nonCone.path, 'other', 'f.txt')), false)
      assert.equal(fs.existsSync(path.join(nonCone.path, 'nested')), false)
      assert.equal(statusV2(nonCone.path), sourceStatusNonCone)
      assert.equal(statusV2(repo), sourceStatusNonCone)
    } finally {
      manager.dispose()
    }
  } finally {
    removeTree(root)
  }
})

test('initialized submodules (including recursive) are checked out from local objects at the source commits; uninitialized ones stay uninitialized', async () => {
  const root = createTempRoot('agm-ws-submodules-')
  try {
    const base = path.join(root, 'subs')
    const nestedSrc = initRepo(path.join(base, 'nestedSrc'))
    writeRepoFile(nestedSrc, 'n.txt', 'nested\n')
    commitAll(nestedSrc, 'nested init')
    const sub1 = initRepo(path.join(base, 'sub1'))
    writeRepoFile(sub1, 's1.txt', 's1\n')
    commitAll(sub1, 'sub1 init')
    runGit(sub1, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', nestedSrc, 'nested'])
    runGit(sub1, ['commit', '-q', '-m', 'add nested'])
    const sub2 = initRepo(path.join(base, 'sub2'))
    writeRepoFile(sub2, 's2.txt', 's2\n')
    commitAll(sub2, 'sub2 init')
    const main = initRepo(path.join(base, 'main'))
    writeRepoFile(main, 'root.txt', 'root\n')
    commitAll(main, 'main init')
    runGit(main, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub1, 'mods/one'])
    runGit(main, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub2, 'mods/two'])
    commitAll(main, 'add subs')
    runGit(main, ['submodule', 'deinit', '-q', '-f', 'mods/two'])
    // initialize the recursive submodule inside the source submodule (test setup only; local path)
    runGit(path.join(main, 'mods', 'one'), ['-c', 'protocol.file.allow=always', 'submodule', 'update', '--init', '--recursive', 'nested'])
    assert.equal(fs.existsSync(path.join(main, 'mods', 'one', 'nested', 'n.txt')), true)
    assert.equal(fs.existsSync(path.join(main, 'mods', 'two', '.git')), false)
    // advance the outer submodule past the superproject gitlink
    writeRepoFile(path.join(main, 'mods', 'one'), 's1.txt', 's1 advanced\n')
    runGit(path.join(main, 'mods', 'one'), ['add', '-A'])
    runGit(path.join(main, 'mods', 'one'), ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'advance'])
    const outerHead = runGit(path.join(main, 'mods', 'one'), ['rev-parse', 'HEAD']).trim()
    const nestedHead = runGit(path.join(main, 'mods', 'one', 'nested'), ['rev-parse', 'HEAD']).trim()
    const superStatus = statusV2(main, ['--untracked-files=no'])
    // prove no network/source-url fetch is needed: remove the submodule's original remote source
    fs.renameSync(nestedSrc, nestedSrc + '-offline')
    fs.renameSync(sub2, sub2 + '-offline')

    const manager = new WorkspaceManager({ root: path.join(root, 'data'), diag: () => {} })
    try {
      const created = await manager.createForRun({ sourceCwd: main, sessionId: 's1' })
      const targetOne = path.join(created.path, 'mods', 'one')
      assert.equal(runGit(targetOne, ['rev-parse', 'HEAD']).trim(), outerHead, 'initialized submodule must be at source current commit')
      assert.equal(fs.readFileSync(path.join(targetOne, 's1.txt'), 'utf8').replace(/\r\n/g, '\n'), 's1 advanced\n')
      const targetNested = path.join(targetOne, 'nested')
      assert.equal(fs.lstatSync(path.join(targetNested, '.git')).isFile(), true)
      assert.equal(runGit(targetNested, ['rev-parse', 'HEAD']).trim(), nestedHead, 'recursive initialized submodule must be at source current commit')
      assert.equal(fs.readFileSync(path.join(targetNested, 'n.txt'), 'utf8').replace(/\r\n/g, '\n'), 'nested\n')
      const targetTwo = path.join(created.path, 'mods', 'two')
      assert.equal(fs.existsSync(path.join(targetTwo, '.git')), false, 'uninitialized source submodule must not be initialized')
      assert.deepEqual(fs.existsSync(targetTwo) ? fs.readdirSync(targetTwo) : [], [])
      assert.equal(statusV2(created.path, ['--untracked-files=no']), superStatus)
      assert.ok(runGit(created.path, ['submodule', 'status', '--recursive']).includes('mods/two'))
      manager.bindRun(created.workspaceId, 'sub-run')
      const cleanup = confirm => manager.cleanup({ runId: 'sub-run', sessionId: 's1', confirm })
      const dirty = await cleanup(false)
      assert.deepEqual(dirty.initializedSubmodules, ['mods/one'])
      assert.equal(dirty.reason, 'submodule')
      await assert.rejects(cleanup(true), { code: 'workspaceDirty' })
      runGit(created.path, ['add', 'mods/one'])
      runGit(created.path, ['commit', '-q', '-m', 'match gitlink'])
      assert.equal((await cleanup(false)).reason, 'submodulePresent')
      await assert.rejects(cleanup(true), { code: 'workspaceSubmodulePresent' })
      writeRepoFile(targetNested, 'n.txt', 'local nested change\n')
      assert.equal((await cleanup(false)).reason, 'submodule')
      await assert.rejects(cleanup(true), { code: 'workspaceDirty' })
      assert.ok(fs.existsSync(targetNested))
    } finally {
      manager.dispose()
    }
  } finally {
    removeTree(root)
  }
})

test('run/start tools: auto worktree creation, degraded non-Git mode, readonly sharing, in-place and directory validation', async () => {
  const root = createTempRoot('agm-ws-tools-')
  const repo = initRepo(path.join(root, 'repo'))
  let harness = null
  try {
    writeRepoFile(repo, 'a.txt', 'a\n')
    commitAll(repo, 'init')
    // allow harness: start(auto) creates a managed worktree; completion keeps it and surfaces metadata
    const controlled = createControlledRunner()
    harness = createWorkspaceTestHarness({
      root: path.join(root, 'allow'),
      sourceCwd: repo,
      permission: 'allow',
      runners: { codex: controlled.runner },
    })
    try {
      const started = JSON.parse(await harness.tools.start.execute({ agent: 'codex', prompt: 'auto task' }, harness.execFor('session-1')))
      assert.equal(started.status, 'running')
      assert.equal(started.workspace.mode, 'worktree')
      assert.equal(started.workspace.owned, true)
      assert.equal(started.workspace.writable, true)
      assert.equal(started.workspace.leased, true)
      assert.match(started.workspace.branch, /^agm\//)
      assert.match(started.workspace.baseCommit, /^[0-9a-f]{40}$/)
      assert.match(started.workspace.workspaceId, /^ws_[A-Za-z0-9]+$/)
      assert.notEqual(started.directory, fs.realpathSync(repo))
      assert.ok(started.directory.startsWith(path.join(harness.dataRoot, 'worktrees')))
      const call = await controlled.waitForCall(0)
      assert.equal(call.cwd, started.directory)
      assert.ok(fs.existsSync(path.join(harness.dataRoot, 'leases')))
      assert.equal(fs.readdirSync(path.join(harness.dataRoot, 'leases')).filter((name) => name.endsWith('.json')).length, 1)
      // registry has the runId bound
      const registry = JSON.parse(fs.readFileSync(path.join(harness.dataRoot, 'workspaces.json'), 'utf8'))
      assert.equal(registry.workspaces.find((item) => item.id === started.workspace.workspaceId).runId, started.runId)
      // list view while running
      const listing = JSON.parse(await harness.tools.listRuns.execute({}, harness.execFor('session-1')))
      assert.equal(listing.runs[0].workspace.leased, true)
      assert.equal(listing.runs[0].directory, started.directory)
      // settle
      controlled.settleCall(0, { finalText: 'auto done' })
      const waited = await harness.launcher.waitRuns([started.runId], 'session-1', { timeoutMs: 2000 })
      assert.equal(waited.runs[0].status, 'done')
      assert.equal(waited.runs[0].workspace.leased, false)
      assert.equal(waited.runs[0].workspace.mode, 'worktree')
      assert.equal(fs.existsSync(started.directory), true, 'managed worktree must be kept after completion')
      assert.equal(fs.readdirSync(path.join(harness.dataRoot, 'leases')).filter((name) => name.endsWith('.json')).length, 0)
      const branches = runGit(repo, ['branch', '--list', 'agm/*'])
      assert.ok(branches.includes(started.workspace.branch))
      assert.equal(fs.existsSync(path.join(started.directory, '.git')), true)

      // blocking run also creates its own distinct managed worktree and mentions cleanup in the header
      const blocking = createWorkspaceTestHarness({
        root: path.join(root, 'blocking'),
        sourceCwd: repo,
        permission: 'allow',
        runners: { codex: async () => ({ finalText: 'BLOCK DONE' }) },
      })
      try {
        const result = await blocking.tools.run.execute({ agent: 'codex', prompt: 'blocking task' }, blocking.execFor('session-1'))
        const header = result.split('\n')[0]
        assert.match(result, /BLOCK DONE/)
        assert.match(header, /^External agent completed: codex · model gpt-x · effort high · run [0-9a-f-]+ · directory /)
        assert.match(header, /workspace: plugin-managed worktree \(branch agm\//)
        assert.match(header, /cleanup_external_agent_workspace/)
        assert.match(header, /branch is always kept/)
        const blockingRun = JSON.parse(await blocking.tools.listRuns.execute({}, blocking.execFor('session-1'))).runs[0]
        assert.equal(blockingRun.workspace.mode, 'worktree')
        assert.equal(blockingRun.workspace.leased, false)
        assert.match(result, new RegExp(blockingRun.directory.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')))
      } finally {
        blocking.launcher.stop()
      }
    } finally {
      harness.launcher.stop()
    }

    // readonly harness: auto never creates a worktree or lease and runs in place
    const beforeReadonly = runGit(repo, ['branch', '--list'])
    const roRunner = createControlledRunner()
    const roHarness = createWorkspaceTestHarness({
      root: path.join(root, 'readonly'),
      sourceCwd: repo,
      permission: 'readonly',
      runners: { codex: roRunner.runner },
    })
    try {
      const started = JSON.parse(await roHarness.tools.start.execute({ agent: 'codex', prompt: 'read only' }, roHarness.execFor('session-1')))
      assert.equal(started.directory, fs.realpathSync(repo))
      assert.equal(started.workspace.mode, 'in-place')
      assert.equal(started.workspace.owned, false)
      assert.equal(started.workspace.writable, false)
      assert.equal(started.workspace.leased, false)
      assert.equal(started.workspace.branch, undefined)
      assert.equal((await roRunner.waitForCall(0)).cwd, fs.realpathSync(repo))
      assert.equal(fs.existsSync(path.join(roHarness.dataRoot, 'worktrees')), false)
      assert.equal(fs.existsSync(path.join(roHarness.dataRoot, 'workspaces.json')), false)
      assert.equal(runGit(repo, ['branch', '--list']), beforeReadonly)
      roRunner.settleCall(0, { finalText: 'ro done' })
      await roHarness.launcher.waitRuns([started.runId], 'session-1', { timeoutMs: 2000 })
    } finally {
      roHarness.launcher.stop()
    }

    // allow harness on non-Git directory: explicit degradation to leased in-place run
    const plain = path.join(root, 'plain')
    fs.mkdirSync(plain)
    fs.writeFileSync(path.join(plain, 'p.txt'), 'p\n')
    const plainRunner = createControlledRunner()
    const plainHarness = createWorkspaceTestHarness({
      root: path.join(root, 'plain-data'),
      sourceCwd: plain,
      permission: 'allow',
      runners: { codex: plainRunner.runner },
    })
    try {
      const started = JSON.parse(await plainHarness.tools.start.execute({ agent: 'codex', prompt: 'in plain dir' }, plainHarness.execFor('session-1')))
      assert.equal(started.directory, fs.realpathSync(plain))
      assert.deepEqual(started.workspace, { mode: 'in-place', owned: false, writable: true, leased: true, degraded: 'notGit' })
      assert.equal((await plainRunner.waitForCall(0)).cwd, fs.realpathSync(plain))
      assert.equal(fs.existsSync(path.join(plainHarness.dataRoot, 'worktrees')), false)
      assert.equal(fs.readdirSync(path.join(plainHarness.dataRoot, 'leases')).filter((name) => name.endsWith('.json')).length, 1)
      plainRunner.settleCall(0, { finalText: 'plain done' })
      await plainHarness.launcher.waitRuns([started.runId], 'session-1', { timeoutMs: 2000 })
    } finally {
      plainHarness.launcher.stop()
    }

    // in-place allow, explicit registered directory, combination rejection and capability-missing rejection
    const ipRunner = createControlledRunner()
    const ipHarness = createWorkspaceTestHarness({
      root: path.join(root, 'inplace'),
      sourceCwd: repo,
      permission: 'allow',
      runners: { codex: ipRunner.runner },
    })
    try {
      await assert.rejects(
        () => ipHarness.tools.start.execute({ agent: 'codex', prompt: 'x', workspace: 'sideways' }, ipHarness.execFor('session-1')),
        /workspace must be "auto" or "in-place"/,
      )
      await assert.rejects(
        () => ipHarness.tools.start.execute({ agent: 'codex', prompt: 'x', workspace: 'auto', directory: repo }, ipHarness.execFor('session-1')),
        /cannot be combined with directory/,
      )
      await assert.rejects(
        () => ipHarness.tools.start.execute({ agent: 'codex', prompt: 'x', directory: repo, workspace: 'in-place' }, ipHarness.execFor('session-1')),
        /cannot be combined with directory/,
      )
      assert.equal(ipHarness.launcher.activeCount(), 0)
      const started = JSON.parse(await ipHarness.tools.start.execute({ agent: 'codex', prompt: 'in place', workspace: 'in-place' }, ipHarness.execFor('session-1')))
      assert.equal(started.directory, fs.realpathSync(repo))
      assert.deepEqual(started.workspace, { mode: 'in-place', owned: false, writable: true, leased: true })
      const call = await ipRunner.waitForCall(0)
      assert.equal(call.cwd, fs.realpathSync(repo))
      assert.equal(fs.existsSync(path.join(ipHarness.dataRoot, 'worktrees')), false)
      ipRunner.settleCall(0, { finalText: 'ip done' })
      await ipHarness.launcher.waitRuns([started.runId], 'session-1', { timeoutMs: 2000 })
      assert.equal(fs.readdirSync(path.join(ipHarness.dataRoot, 'leases')).filter((name) => name.endsWith('.json')).length, 0)
    } finally {
      ipHarness.launcher.stop()
    }

    // explicit directory + omitted workspace stays in-place at the validated registered worktree root
    const registeredWt = path.join(root, 'registered-wt')
    runGit(repo, ['worktree', 'add', '-q', '-b', 'registered-other', registeredWt, 'HEAD'])
    const dirRunner = createControlledRunner()
    const dirHarness = createWorkspaceTestHarness({
      root: path.join(root, 'dir-data'),
      sourceCwd: repo,
      permission: 'allow',
      runners: { codex: dirRunner.runner },
    })
    try {
      const started = JSON.parse(await dirHarness.tools.start.execute({ agent: 'codex', prompt: 'dir task', directory: registeredWt }, dirHarness.execFor('session-1')))
      assert.equal(started.directory, fs.realpathSync(registeredWt))
      assert.deepEqual(started.workspace, { mode: 'in-place', owned: false, writable: true, leased: true })
      assert.equal((await dirRunner.waitForCall(0)).cwd, fs.realpathSync(registeredWt))
      dirRunner.settleCall(0, { finalText: 'dir done' })
      await dirHarness.launcher.waitRuns([started.runId], 'session-1', { timeoutMs: 2000 })
    } finally {
      dirHarness.launcher.stop()
    }

    // explicit workspace argument with no workspace manager is a readable capability error; omitted stays legacy
    const defs = createExternalToolDefinitions({
      launcher: { async getOptions() { return LIVE_OPTIONS }, async runAndWait() { return { id: 'r1', status: 'done', finalText: 'ok' } } },
      defaultsStore: { read: () => ({ version: 1, harnesses: {} }) },
      monitor: { sessionCwd: () => repo },
      config: { defaultPermission: 'allow', launchTimeoutMs: 30000 },
      getDirectory: () => repo,
    })
    const runTool = defs.find((item) => item.name === 'run_external_agent')
    const startTool = defs.find((item) => item.name === 'start_external_agent')
    const cleanupTool = defs.find((item) => item.name === 'cleanup_external_agent_workspace')
    await assert.rejects(() => runTool.execute({ agent: 'codex', prompt: 'x', workspace: 'auto' }, { agent: { session: { id: 's1' } } }), /Workspace management is unavailable/)
    await assert.rejects(() => startTool.execute({ agent: 'codex', prompt: 'x', workspace: 'in-place' }, { agent: { session: { id: 's1' } } }), /Workspace management is unavailable/)
    await assert.rejects(() => cleanupTool.execute({ runId: 'r1' }, { agent: { session: { id: 's1' } } }), /Workspace management is unavailable/)
    const legacyResult = await runTool.execute({ agent: 'codex', prompt: 'legacy task' }, { agent: { session: { id: 's1' } } })
    assert.match(legacyResult, /External agent completed: codex/)
  } finally {
    if (harness) harness.launcher.stop()
    removeTree(root)
  }
})
