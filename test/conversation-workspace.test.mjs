import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { findChromiumBrowser } from '../test-fixtures/chromium.mjs'
import { conversationFixture, conversationHostCSS, conversationHostMarkup } from '../test-fixtures/conversation-workspace.mjs'

const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const flush = () => new Promise(resolve => setImmediate(resolve))
const reply = data => ({ ok: true, status: 200, json: async () => data })
const stateOf = (url, states) => states[new URL(url, 'http://localhost').searchParams.get('sessionId')]

function loadClient(fetch) {
  let active
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useRef(initial) { return React.useState({ current: initial })[0] },
    useState(initial) {
      const { hooks } = active
      const i = active.index++
      if (!(i in hooks)) hooks[i] = typeof initial === 'function' ? initial() : initial
      return [hooks[i], next => { hooks[i] = typeof next === 'function' ? next(hooks[i]) : next }]
    },
    useEffect(effect, deps) {
      const i = active.index++
      const previous = active.effects[i]
      if (!previous || !deps || deps.some((value, index) => !Object.is(value, previous.deps[index]))) {
        active.effects[i] = { deps, pending: effect, cleanup: previous?.cleanup }
      }
    },
  }
  const scheduled = new Map()
  let seq = 0
  const ctx = vm.createContext({
    fetch, AbortController,
    setTimeout(fn, delay) { scheduled.set(++seq, { fn, delay }); return seq },
    clearTimeout(id) { scheduled.delete(id) },
    window: { __ModuleLoader__: { load: mod => mod.factory(() => React) } },
  })
  vm.runInContext(source.replace(/    return \{\r?\n      inject:/, `
    globalThis.client = {
      ConversationWorkspace, ConversationList, ConversationRuns, RunCard, CSS, zh, en,
      contextUsageInfo, contextUsageText, contextUsageNode, pickContextRun, conversationContextNode,
      conversationTokenTotals,
    }
    return {
      inject:`), ctx)
  const client = ctx.client
  function mount(component, props) {
    const instance = { effects: [], hooks: [], index: 0 }
    return {
      render(next = props) {
        active = instance
        active.index = 0
        const result = component(next)
        for (const entry of instance.effects) {
          if (!entry?.pending) continue
          entry.cleanup?.()
          entry.cleanup = entry.pending()
          entry.pending = null
        }
        return result
      },
      unmount() { for (const entry of instance.effects) entry?.cleanup?.() },
    }
  }
  return { ...client, mount, scheduled }
}

const translate = words => (key, vars = {}) => (words[key] || key).replace(/\{(\w+)\}/g, (match, name) => vars[name] ?? match)
const find = (tree, predicate) => Array.isArray(tree) ? tree.flatMap(node => find(node, predicate)) :
  tree?.type ? [...(predicate(tree) ? [tree] : []), ...find(tree.children, predicate)] : []
const byClass = (tree, name) => find(tree, node => node.props.className?.split(' ').includes(name))
const nodeText = tree => Array.isArray(tree) ? tree.map(nodeText).join('') :
  tree?.type ? nodeText(tree.children) : typeof tree === 'string' || typeof tree === 'number' ? String(tree) : ''

test('conversation navigation lists one entry per harness + externalId conversation, searches, and scopes the selected view', async () => {
  for (const lang of ['zh', 'en']) {
    const { list, states } = conversationFixture(lang)
    const calls = []
    const app = loadClient(async (url, init) => {
      calls.push({ url, signal: init.signal })
      return reply(url.includes('/conversations') ? list : stateOf(url, states))
    })
    const t = translate(app[lang])
    const workspace = app.mount(app.ConversationWorkspace, { monitorSessionId: 'current', t })
    workspace.render()
    await flush()
    let tree = workspace.render()
    const currentContext = byClass(tree, 'agm-conversation-context')
    assert.equal(currentContext.length, 1)
    assert.equal(nodeText(byClass(currentContext[0], 'agm-context')[0]), t('context.known', {
      used: (12400).toLocaleString(), window: (128000).toLocaleString(), percent: 9.7,
    }))
    assert.equal(byClass(currentContext[0], 'agm-conversation-tokens').length, 1)
    const ordered = []
    const walk = node => {
      if (Array.isArray(node)) return node.forEach(walk)
      if (!node || typeof node !== 'object' || !node.type) return
      ordered.push(node)
      walk(node.children)
    }
    walk(tree)
    const headerAt = ordered.findIndex(node => node.props?.className === 'agm-conversation-header')
    const contextAt = ordered.findIndex(node => node.props?.className === 'agm-conversation-context')
    const defaultsAt = ordered.findIndex(node => typeof node.type === 'function' && node.type.name === 'DefaultsForm')
    assert.ok(headerAt >= 0 && headerAt < contextAt && contextAt < defaultsAt, 'top context sits after the header and before DefaultsForm')
    assert.equal(byClass(byClass(tree, 'agm-conversation-scroll')[0], 'agm-conversation-context').length, 0, 'top context stays outside the scrolling content')
    const listNode = find(tree, node => node.type === app.ConversationList)[0]
    const sidebarList = app.mount(app.ConversationList, listNode.props)
    let sidebar = sidebarList.render()
    const sidebarGroups = byClass(sidebar, 'agm-conversation-group')
    assert.equal(sidebarGroups.length, 2)
    assert.equal(byClass(sidebar, 'agm-conversation-row').length, 6)
    assert.deepEqual(sidebarGroups.map(group => nodeText(find(group, node => node.type === 'h3')[0])), [
      'dsh-contoller5', 'design-system1',
    ])

    const items = listNode.props.conversations
    const currentItems = items.filter(item => item.sessionId === 'current')
    assert.equal(currentItems.length, 2, 'one DSH session owns the Codex conversation and the Antigravity conversation separately')
    assert.deepEqual(currentItems.map(item => item.harness).sort(), ['antigravity', 'codex'])
    assert.deepEqual(currentItems.map(item => item.conversationId).sort(), ['antigravity:agy-thread-current', 'codex:codex-thread-current'])
    assert.ok(currentItems.every(item => item.isCurrent === true))
    assert.ok(items.filter(item => item.sessionId !== 'current').every(item => item.isCurrent === false))

    const rows = byClass(sidebar, 'agm-conversation-row')
    assert.equal(rows[0].props['aria-current'], 'true')
    assert.match(nodeText(rows[0]), /Codex/)
    assert.match(nodeText(rows[0]), /gpt-5\.4/)
    assert.doesNotMatch(nodeText(rows[0]), /Antigravity|Gemini/)
    const antigravityRow = rows.find(row => nodeText(row).includes('Antigravity'))
    assert.equal(antigravityRow, rows[5], 'the Antigravity conversation stays in its own parent workspace group at the end')
    assert.match(nodeText(antigravityRow), /Antigravity/)
    assert.match(nodeText(antigravityRow), /Gemini 3\.1 Pro/)
    assert.doesNotMatch(nodeText(antigravityRow), /Codex|gpt-5\.4/)
    assert.ok(nodeText(rows[0]).includes(t('conversations.runs', { count: 2 })), 'two runs of the same external thread share one row')
    assert.ok(nodeText(rows[1]).includes(t('conversations.runs', { count: 1 })))
    assert.ok(nodeText(sidebar).includes(t('conversations.current')))
    assert.equal(nodeText(sidebar).includes('sessionId'), false)
    assert.deepEqual([...new Set(byClass(sidebar, 'agm-conversation-dot').map(dot => dot.props['data-status']))], [
      'running', 'done', 'failed', 'interrupted',
    ])

    const search = find(sidebar, node => node.type === 'input')[0]
    assert.equal(search.props.placeholder, t('conversations.search'))
    search.props.onChange({ target: { value: ' WT-CONVERSATION ' } })
    sidebar = sidebarList.render()
    assert.equal(byClass(sidebar, 'agm-conversation-row').length, 2)
    assert.ok(nodeText(sidebar).includes(t('conversations.count', { count: 2 })))
    assert.deepEqual(byClass(sidebar, 'agm-conversation-group').map(group => nodeText(find(group, node => node.type === 'h3')[0])), [
      'dsh-contoller2',
    ])
    search.props.onChange({ target: { value: list.conversations[1].title.slice(0, 4) } })
    assert.equal(byClass(sidebarList.render(), 'agm-conversation-row').length, 1)
    search.props.onChange({ target: { value: 'no-fixture-matches' } })
    assert.ok(nodeText(sidebarList.render()).includes(t('conversations.noResults')))
    assert.ok(nodeText(sidebarList.render({ ...listNode.props, conversations: [] })).includes(t('conversations.noResults')))
    search.props.onChange({ target: { value: '' } })
    assert.ok(nodeText(sidebarList.render({ ...listNode.props, conversations: [] })).includes(t('conversations.empty')))
    const away = sidebarList.render({ ...listNode.props, selectedId: list.conversations[2].conversationId })
    const currentLink = byClass(away, 'agm-conversation-current-link')[0]
    assert.equal(nodeText(currentLink), t('conversations.current'))
    currentLink.props.onClick()

    const content = () => find(tree, node => node.type === app.ConversationRuns)[0]
    assert.equal(content().props.conversationId, 'codex:codex-thread-current')
    assert.equal(content().props.sessionId, 'current')
    assert.equal(byClass(tree, 'agm-conversation-layout')[0].props['data-view'], 'content')
    byClass(tree, 'agm-conversation-back')[0].props.onClick()
    tree = workspace.render()
    assert.equal(byClass(tree, 'agm-conversation-layout')[0].props['data-view'], 'list')
    assert.equal(content().props.conversationId, 'codex:codex-thread-current')

    byClass(sidebarList.render(), 'agm-conversation-row')[5].props.onClick()
    tree = workspace.render()
    assert.equal(byClass(tree, 'agm-conversation-layout')[0].props['data-view'], 'content')
    assert.equal(content().props.conversationId, 'antigravity:agy-thread-current')
    assert.equal(content().props.key, 'antigravity:agy-thread-current')
    assert.equal(find(tree, node => node.type.name === 'DefaultsForm')[0].props.monitorSessionId, 'current')
    assert.equal(byClass(tree, 'agm-context').length, 0, 'switching conversations hides the previous conversation context immediately')
    assert.equal(byClass(tree, 'agm-conversation-tokens').length, 1, 'the selected conversation token summary is visible immediately')
    const antigravity = app.mount(app.ConversationRuns, content().props)
    assert.equal(find(antigravity.render(), node => node.type === app.RunCard).length, 1)
    await flush()
    const antigravityCards = find(antigravity.render(), node => node.type === app.RunCard)
    assert.equal(antigravityCards.length, 1)
    assert.equal(antigravityCards[0].props.run.harness, 'antigravity')
    assert.equal(antigravityCards[0].props.run.conversationId, 'antigravity:agy-thread-current')
    assert.equal(antigravityCards[0].props.monitorSessionId, 'current')
    antigravity.unmount()

    byClass(sidebarList.render(), 'agm-conversation-row')[0].props.onClick()
    tree = workspace.render()
    assert.equal(content().props.conversationId, 'codex:codex-thread-current')
    assert.match(nodeText(byClass(tree, 'agm-conversation-context')[0] || ''), /9\.7%/)
    const codex = app.mount(app.ConversationRuns, content().props)
    codex.render()
    await flush()
    const codexCards = find(codex.render(), node => node.type === app.RunCard)
    assert.equal(codexCards.length, 2)
    assert.ok(codexCards.every(card => card.props.run.harness === 'codex'))
    assert.deepEqual([...codexCards].map(card => card.props.run.conversationId), ['codex:codex-thread-current', 'codex:codex-thread-current'])
    codex.unmount()

    byClass(sidebarList.render(), 'agm-conversation-row')[1].props.onClick()
    tree = workspace.render()
    assert.equal(content().props.conversationId, 'codex:codex-thread-history')
    assert.equal(content().props.sessionId, 'history')
    assert.equal(byClass(tree, 'agm-conversation-context').length, 0, 'leaving the session hides its context immediately')
    await flush()
    tree = workspace.render()
    const history = app.mount(app.ConversationRuns, content().props)
    history.render()
    await flush()
    const historyCards = find(history.render(), node => node.type === app.RunCard)
    assert.equal(historyCards.length, 1)
    assert.equal(historyCards[0].props.run.conversationId, 'codex:codex-thread-history')
    assert.equal(historyCards[0].props.monitorSessionId, 'history')
    history.unmount()

    assert.deepEqual(calls.map(({ url }) => url).filter(url => url.includes('/state')), [
      '/antigravity-monitor/state?sessionId=current',
      '/antigravity-monitor/state?sessionId=history',
    ])
    assert.equal([...app.scheduled.values()].some(({ delay }) => delay === 2000), true)
    workspace.unmount()
    assert.equal(app.scheduled.size, 0)
  }
})

test('ConversationList groups every harness by parent workspace, falls back to the workspace folder, and still searches and selects', () => {
  const app = loadClient(async () => reply({}))
  const t = translate(app.en)
  const row = (conversationId, fields) => ({
    conversationId, sessionId: 'session-' + conversationId, isCurrent: false, title: conversationId,
    workspace: '', worktree: false, harness: 'codex', model: 'gpt-5.4', effort: 'high',
    runCount: 1, runningCount: 0, updatedAt: 0, status: 'done', ...fields,
  })
  const dsh = { parentWorkspace: 'dsh-contoller', parentWorkspaceId: 'ws-dsh-contoller' }
  const conversations = [
    row('codex:context-top', { ...dsh, title: 'Context top worktree task', workspace: 'dsh-contoller-wt-context-top' }),
    row('codex:task-detail', { ...dsh, title: 'Task detail worktree task', workspace: 'dsh-contoller-wt-task-detail' }),
    row('antigravity:theme', { ...dsh, title: 'Theme tokens task', workspace: 'dsh-contoller-wt-theme', harness: 'antigravity', model: 'Gemini 3.1 Pro' }),
    row('codex:orphan', { title: 'Orphan folder task', workspace: 'legacy-folder' }),
    row('codex:no-folder', { title: 'No folder task', workspace: '' }),
  ]
  const picked = []
  const list = app.mount(app.ConversationList, {
    conversations, failure: '', loading: false, selectedId: 'codex:context-top', currentId: '',
    onSelect: id => picked.push(id), t,
  })
  let tree = list.render()
  let groups = byClass(tree, 'agm-conversation-group')
  const heading = group => nodeText(find(group, node => node.type === 'h3')[0])
  assert.deepEqual(groups.map(heading), ['dsh-contoller3', 'legacy-folder1', 'No workspace1'])
  assert.equal(byClass(tree, 'agm-conversation-row').length, 5, 'every conversation is still listed')
  assert.deepEqual(byClass(tree, 'agm-conversation-title').map(node => nodeText(node)), [
    'Context top worktree task', 'Task detail worktree task', 'Theme tokens task', 'Orphan folder task', 'No folder task',
  ])
  assert.deepEqual(byClass(groups[0], 'agm-conversation-title').map(node => nodeText(node)), [
    'Context top worktree task', 'Task detail worktree task', 'Theme tokens task',
  ], 'different worktree folders and both harnesses share the parent workspace group')
  assert.equal(byClass(groups[0], 'agm-conversation-row').filter(item => item.props['aria-current'] === 'true').length, 1)

  const search = find(tree, node => node.type === 'input')[0]
  search.props.onChange({ target: { value: 'wt-task-detail' } })
  tree = list.render()
  groups = byClass(tree, 'agm-conversation-group')
  assert.equal(byClass(tree, 'agm-conversation-row').length, 1)
  assert.equal(groups.length, 1)
  assert.equal(heading(groups[0]), 'dsh-contoller1', 'a filtered group keeps its parent workspace heading and count')
  search.props.onChange({ target: { value: 'orphan' } })
  tree = list.render()
  assert.equal(byClass(tree, 'agm-conversation-row').length, 1)
  assert.equal(heading(byClass(tree, 'agm-conversation-group')[0]), 'legacy-folder1')
  search.props.onChange({ target: { value: 'no workspace' } })
  tree = list.render()
  assert.equal(byClass(tree, 'agm-conversation-row').length, 1)
  assert.equal(heading(byClass(tree, 'agm-conversation-group')[0]), 'No workspace1')
  search.props.onChange({ target: { value: '' } })
  tree = list.render()
  assert.equal(byClass(tree, 'agm-conversation-row').length, 5)
  byClass(tree, 'agm-conversation-row')[1].props.onClick()
  assert.deepEqual(picked, ['codex:task-detail'])
  list.unmount()
})

test('top context picks the newest running context, else the first valid context, and hides without valid data', () => {
  const app = loadClient(async () => reply({}))
  const t = translate(app.zh)
  const run = (key, status, context, updatedAt = 0) => ({ key, status, context, updatedAt })
  const valid = { used: 1000, window: 10000, percent: 10 }
  assert.equal(app.pickContextRun([]), null)
  assert.equal(app.pickContextRun([run('none', 'done', null)]), null)
  assert.equal(app.pickContextRun([run('bad', 'done', { used: -1, window: 100 })]), null)
  const first = run('first', 'done', valid, 30)
  const second = run('second', 'done', { used: 2000, window: 10000, percent: 20 }, 20)
  assert.equal(app.pickContextRun([first, second]), first, 'first valid context in run order wins when nothing is running')
  const runningOld = run('running-old', 'running', { used: 3000, window: 10000, percent: 30 }, 10)
  const runningNew = run('running-new', 'running', { used: 4000, window: 10000, percent: 40 }, 50)
  assert.equal(app.pickContextRun([first, runningOld, runningNew]), runningNew, 'newest running run with valid context wins')
  assert.equal(app.pickContextRun([first, run('running-bad', 'running', { used: null }, 99)]), first,
    'invalid running context falls back to the first valid context')
  const noWindow = run('no-window', 'done', { used: 20, window: null, percent: null }, 1)
  assert.equal(app.pickContextRun([run('bad-number', 'done', { used: Number.NaN }), noWindow]), noWindow)
  const node = app.conversationContextNode([first], t)
  assert.equal(node.props.className, 'agm-conversation-context')
  assert.equal(node.props.role, 'group')
  assert.match(node.props['aria-label'], /10%/)
  assert.equal(nodeText(byClass(node, 'agm-context')[0]), t('context.known', {
    used: (1000).toLocaleString(), window: (10000).toLocaleString(), percent: 10,
  }))
  assert.equal(byClass(node, 'agm-context-fill')[0].props.style.width, '10%')
  assert.equal(app.conversationContextNode([run('none', 'done', null)], t), null)
  const noWindowNode = app.conversationContextNode([noWindow], t)
  assert.equal(nodeText(byClass(noWindowNode, 'agm-context')[0]), t('context.noWindow', { used: (20).toLocaleString() }))
  const high = app.conversationContextNode([run('high', 'done', { used: 90, window: 100, percent: 90 }, 1)], t)
  assert.equal(byClass(high, 'agm-context-fill')[0].props['data-level'], 'high')
  assert.equal(app.contextUsageInfo({ used: 70, window: 100, percent: 70 }).level, 'warn')
})

test('conversationTokenTotals sums run tokens robustly and conversationContextNode shows tokens without context', () => {
  const app = loadClient(async () => reply({}))
  const t = translate(app.zh)
  const totals = runs => { const value = app.conversationTokenTotals(runs); return value && { ...value } }
  assert.equal(app.conversationTokenTotals(null), null)
  assert.equal(app.conversationTokenTotals([]), null)
  assert.equal(app.conversationTokenTotals([{}, { tokens: null }, { tokens: {} }]), null)
  assert.equal(app.conversationTokenTotals([{ tokens: { input: 0, cacheRead: 0, output: 0, total: 0 } }]), null)
  assert.deepEqual(totals([
    { tokens: { input: 8300, cacheRead: 3900, output: 812, total: 13012 } },
    { tokens: { input: 2600, cacheRead: 1800, output: 420, total: 4820 } },
  ]), { input: 10900, cacheRead: 5700, output: 1232, total: 17832 })
  assert.deepEqual(totals([{ tokens: { input: 1, cacheRead: 2, output: 3 } }]),
    { input: 1, cacheRead: 2, output: 3, total: 6 }, 'missing total falls back to input + cacheRead + output')
  assert.deepEqual(totals([{ tokens: { input: 1, cacheRead: 2, output: 3, total: Number.NaN } }]),
    { input: 1, cacheRead: 2, output: 3, total: 6 }, 'non-finite total falls back')
  assert.deepEqual(totals([
    { tokens: { input: 4, cacheRead: 5, output: 6, total: 15 } },
    { tokens: { input: Number.NaN, cacheRead: -2, output: 1, total: Number.POSITIVE_INFINITY } },
    null,
  ]), { input: 4, cacheRead: 5, output: 7, total: 16 }, 'non-finite and negative values count as zero')
  assert.deepEqual(totals([{ tokens: { input: 99, cacheRead: 99, output: 99, total: 3 } }]),
    { input: 99, cacheRead: 99, output: 99, total: 3 }, 'a finite total is preferred over the field sum')

  const tokenRun = {
    key: 'tokens-only', status: 'done', context: null,
    tokens: { input: 8300, cacheRead: 3900, output: 812, total: 13012 },
  }
  const node = app.conversationContextNode([tokenRun], t)
  assert.ok(node, 'a token summary exists without context data')
  assert.equal(node.props.className, 'agm-conversation-context')
  assert.equal(byClass(node, 'agm-context').length, 0)
  const tokensNode = byClass(node, 'agm-conversation-tokens')[0]
  assert.ok(tokensNode)
  assert.deepEqual(byClass(tokensNode, 'agm-conversation-token').map(item => item.props['data-kind']),
    ['input', 'cache', 'output', 'total'])
  const tokenTexts = [
    t('tokens.input', { n: (8300).toLocaleString() }),
    t('tokens.cache', { n: (3900).toLocaleString() }),
    t('tokens.output', { n: (812).toLocaleString() }),
    t('tokens.total', { n: (13012).toLocaleString() }),
  ]
  assert.equal(nodeText(tokensNode), tokenTexts.join(''))
  for (const text of tokenTexts) {
    assert.ok(tokensNode.props['aria-label'].includes(text))
    assert.ok(tokensNode.props.title.includes(text))
    assert.ok(node.props['aria-label'].includes(text))
  }
  assert.equal(app.conversationContextNode([{
    key: 'zero', status: 'done', tokens: { input: 0, cacheRead: 0, output: 0, total: 0 },
  }], t), null, 'zero tokens do not render a summary')
  const withContext = app.conversationContextNode([{
    key: 'both', status: 'done', context: { used: 1000, window: 10000, percent: 10 },
    tokens: { input: 10, cacheRead: 20, output: 30, total: 60 },
  }], t)
  assert.equal(byClass(withContext, 'agm-context').length, 1)
  assert.equal(byClass(withContext, 'agm-conversation-tokens').length, 1)
  assert.equal(withContext.props['data-context-run'], 'both')
  assert.match(withContext.props['aria-label'], /10%/)
  assert.ok(withContext.props['aria-label'].includes(t('tokens.total', { n: (60).toLocaleString() })))
  const contextOnly = app.conversationContextNode([{
    key: 'ctx-only', status: 'done', context: { used: 1000, window: 10000, percent: 10 },
  }], t)
  assert.equal(byClass(contextOnly, 'agm-conversation-tokens').length, 0, 'no token data does not render an empty summary')
})

test('workspace top token summary sums every run of the selected conversation and never mixes other conversations', async () => {
  for (const lang of ['zh', 'en']) {
    const { list, states } = conversationFixture(lang)
    const app = loadClient(async url => reply(url.includes('/conversations') ? list : stateOf(url, states)))
    const t = translate(app[lang])
    const workspace = app.mount(app.ConversationWorkspace, { monitorSessionId: 'current', t })
    workspace.render()
    await flush()
    let tree = workspace.render()
    const summaryText = () => nodeText(byClass(tree, 'agm-conversation-tokens')[0] || '')
    const summary = (input, cacheRead, output, total) => [
      t('tokens.input', { n: input.toLocaleString() }),
      t('tokens.cache', { n: cacheRead.toLocaleString() }),
      t('tokens.output', { n: output.toLocaleString() }),
      t('tokens.total', { n: total.toLocaleString() }),
    ].join('')
    assert.equal(summaryText(), summary(10900, 5700, 1232, 17832), 'codex conversation sums current + currentDone tokens')
    assert.equal(summaryText().includes(t('tokens.total', { n: (22652).toLocaleString() })), false,
      'does not add the antigravity conversation run from the same session')
    find(tree, node => node.type === app.ConversationList)[0].props.onSelect('antigravity:agy-thread-current')
    tree = workspace.render()
    assert.equal(summaryText(), summary(2600, 1800, 420, 4820), 'switching conversation switches the top token summary')
    assert.equal(summaryText().includes(t('tokens.total', { n: (17832).toLocaleString() })), false,
      'does not keep the previous conversation total')
    await flush()
    tree = workspace.render()
    assert.equal(summaryText(), summary(2600, 1800, 420, 4820))
    find(tree, node => node.type === app.ConversationList)[0].props.onSelect('codex:codex-thread-current')
    tree = workspace.render()
    assert.equal(summaryText(), summary(10900, 5700, 1232, 17832))
    workspace.unmount()
  }
})

test('workspace top context follows the selected conversation state, shows a loading gap, and updates after refresh', async () => {
  const { list, states } = conversationFixture('en')
  states.history.runs[0].context = { used: 50000, window: 100000, percent: 50 }
  states.current.runs[0].context = { used: 12400, window: 128000, percent: 9.7 }
  states.current.runs[2].context = { used: 30000, window: 100000, percent: 30 }
  const app = loadClient(async url => {
    if (url.includes('/conversations')) return reply(list)
    return reply(url.includes('sessionId=history') ? states.history : states.current)
  })
  const t = translate(app.en)
  const workspace = app.mount(app.ConversationWorkspace, { monitorSessionId: 'current', t })
  workspace.render()
  await flush()
  let tree = workspace.render()
  const topText = tree => nodeText(byClass(tree, 'agm-conversation-context')[0] || '')
  assert.match(topText(tree), /9\.7%/)
  find(tree, node => node.type === app.ConversationList)[0].props.onSelect('antigravity:agy-thread-current')
  tree = workspace.render()
  assert.match(topText(tree), /30%/, 'top context comes from the selected conversation runs')
  find(tree, node => node.type === app.ConversationList)[0].props.onSelect('codex:codex-thread-history')
  tree = workspace.render()
  assert.equal(byClass(tree, 'agm-conversation-context').length, 0, 'leaving the conversation hides its context immediately')
  await flush()
  tree = workspace.render()
  assert.match(topText(tree), /50%/)
  find(tree, node => node.type === app.ConversationList)[0].props.onSelect('codex:codex-thread-current')
  tree = workspace.render()
  assert.equal(byClass(tree, 'agm-conversation-context').length, 0)
  await flush()
  tree = workspace.render()
  assert.match(topText(tree), /9\.7%/)
  states.current.runs[0].context = { used: 115200, window: 128000, percent: 90 }
  for (const entry of [...app.scheduled.values()]) entry.fn()
  await flush()
  tree = workspace.render()
  assert.match(topText(tree), /90%/)
  assert.equal(byClass(tree, 'agm-context-fill')[0].props['data-level'], 'high')
  workspace.unmount()
})

test('sidebar RunCards drop the bottom context block while panel RunCards keep their context usage', () => {
  const app = loadClient(async () => reply({}))
  const t = translate(app.zh)
  const run = {
    key: 'launch:ctx', harness: 'codex', shortId: 'ctx', status: 'done', title: 'Task', steps: [],
    tokens: { input: 10, cacheRead: 0, output: 5, total: 15 }, context: { used: 6005, window: 380000, percent: 2 },
  }
  const sidebar = app.mount(app.RunCard, { run, t, monitorSessionId: 's', surface: 'sidebar' })
  const sidebarTree = sidebar.render()
  assert.equal(byClass(sidebarTree, 'agm-context').length, 0)
  assert.equal(byClass(sidebarTree, 'agm-stats-grid').length, 1)
  assert.equal(byClass(sidebarTree, 'agm-context-fill').length, 0)
  sidebar.unmount()
  const panel = app.mount(app.RunCard, { run, t, monitorSessionId: 's' })
  const panelTree = panel.render()
  assert.equal(byClass(panelTree, 'agm-context').length, 1)
  assert.equal(nodeText(byClass(panelTree, 'agm-context')[0]), t('context.known', {
    used: (6005).toLocaleString(), window: (380000).toLocaleString(), percent: 2,
  }))
  panel.unmount()
})

test('the default selection is the newest conversation of the current DSH session, else the first listed conversation', async () => {
  for (const lang of ['zh', 'en']) {
    const { list, states } = conversationFixture(lang)
    const app = loadClient(async url => reply(url.includes('/conversations')
      ? { ...list, conversations: [...list.conversations].reverse() } : stateOf(url, states)))
    const t = translate(app[lang])
    const workspace = app.mount(app.ConversationWorkspace, { monitorSessionId: 'current', t })
    workspace.render()
    await flush()
    let tree = workspace.render()
    let content = () => find(tree, node => node.type === app.ConversationRuns)[0]
    assert.equal(content().props.conversationId, 'codex:codex-thread-current', 'newest current-session conversation wins over list order')
    workspace.unmount()

    const other = loadClient(async url => reply(url.includes('/conversations')
      ? { ...list, conversations: list.conversations.filter(item => item.sessionId !== 'current') } : stateOf(url, states)))
    const noCurrent = other.mount(other.ConversationWorkspace, { monitorSessionId: 'current', t: translate(other[lang]) })
    noCurrent.render()
    await flush()
    tree = noCurrent.render()
    content = () => find(tree, node => node.type === other.ConversationRuns)[0]
    assert.equal(content().props.conversationId, 'codex:codex-thread-history', 'without a current-session conversation the first listed entry is selected')
    assert.equal(content().props.sessionId, 'history')
    noCurrent.unmount()
  }
})

test('a log-only current session gets fallback conversations grouped by conversation id instead of one mixed row', async () => {
  const { list, states } = conversationFixture('en')
  const calls = []
  const app = loadClient(async (url, init) => {
    calls.push({ url, signal: init.signal })
    if (url.includes('conversations')) return reply({ ...list, conversations: [] })
    return reply(stateOf(url, states))
  })
  const t = translate(app.en)
  const workspace = app.mount(app.ConversationWorkspace, { monitorSessionId: 'current', t })
  workspace.render()
  await flush()
  const content = tree => find(tree, node => node.type === app.ConversationRuns)[0]
  const bootstrap = app.mount(app.ConversationRuns, content(workspace.render()).props)
  assert.equal(content(workspace.render()).props.conversationId, '')
  assert.equal(content(workspace.render()).props.sessionId, 'current')
  bootstrap.render()
  await flush()
  bootstrap.render()
  let tree = workspace.render()
  assert.match(nodeText(byClass(tree, 'agm-conversation-context')[0] || ''), /9\.7%/, 'fallback conversation shows the top context from its state runs')
  const listNode = tree => find(tree, node => node.type === app.ConversationList)[0]
  const fallbacks = listNode(tree).props.conversations
  assert.equal(fallbacks.length, 2, 'state runs from the same DSH session split into two conversation entries')
  assert.deepEqual([...fallbacks].map(item => item.conversationId).sort(), ['antigravity:agy-thread-current', 'codex:codex-thread-current'])
  assert.deepEqual([...fallbacks].map(item => item.harness).sort(), ['antigravity', 'codex'])
  assert.ok(fallbacks.every(item => item.isCurrent === true && item.sessionId === 'current'))
  assert.ok(fallbacks.every(item => item.parentWorkspace === 'dsh-contoller' && item.parentWorkspaceId === 'ws-dsh-contoller'),
    'state snapshot fallback conversations use the current DSH workspace as their parent workspace')
  const fallbackList = app.mount(app.ConversationList, listNode(tree).props).render()
  assert.deepEqual(byClass(fallbackList, 'agm-conversation-group').map(group => nodeText(find(group, node => node.type === 'h3')[0])), [
    'dsh-contoller2',
  ])
  const [fallback] = fallbacks
  assert.equal(fallback.conversationId, 'codex:codex-thread-current')
  assert.equal(fallback.title, states.current.runs[0].title)
  assert.equal(fallback.runCount, 2)
  assert.equal(content(tree).props.conversationId, 'codex:codex-thread-current')

  listNode(tree).props.onSelect('antigravity:agy-thread-current')
  tree = workspace.render()
  assert.equal(content(tree).props.conversationId, 'antigravity:agy-thread-current')
  assert.equal(content(tree).props.sessionId, 'current')
  assert.equal(byClass(tree, 'agm-context').length, 0, 'switching conversations hides its context immediately')
  assert.equal(byClass(tree, 'agm-conversation-tokens').length, 1, 'the selected conversation token summary comes from its own runs')
  bootstrap.unmount()
  workspace.unmount()
})

test('switching conversations aborts the previous state request and a late response cannot leak into the new selection', async () => {
  const { list, states } = conversationFixture('en')
  const calls = []
  let finish
  const app = loadClient(async (url, init) => {
    calls.push({ url, signal: init.signal })
    if (url.includes('conversations')) return reply(list)
    if (url.endsWith('current')) return reply(states.current)
    return new Promise(resolve => { finish = resolve })
  })
  const t = translate(app.en)
  const workspace = app.mount(app.ConversationWorkspace, { monitorSessionId: 'current', t })
  workspace.render()
  await flush()
  let tree = workspace.render()
  const content = () => find(tree, node => node.type === app.ConversationRuns)[0]
  const current = app.mount(app.ConversationRuns, content().props)
  current.render()
  await flush()
  assert.equal(find(current.render(), node => node.type === app.RunCard).length, 2)
  current.unmount()

  find(tree, node => node.type === app.ConversationList)[0].props.onSelect('codex:codex-thread-history')
  tree = workspace.render()
  const history = app.mount(app.ConversationRuns, content().props)
  history.render()
  assert.equal(content().props.conversationId, 'codex:codex-thread-history')
  assert.ok(calls.at(-1).signal.aborted === false)
  const historySignal = calls.at(-1).signal
  history.unmount()

  find(tree, node => node.type === app.ConversationList)[0].props.onSelect('codex:codex-thread-current')
  tree = workspace.render()
  assert.equal(historySignal.aborted, true, 'leaving the conversation aborts its in-flight state request')
  finish(reply(states.history))
  await flush()
  assert.equal(content().props.conversationId, 'codex:codex-thread-current')
  assert.equal(content().props.sessionId, 'current')
  assert.equal(app.scheduled.size, 2, 'the discarded request did not add a polling timer')
  workspace.unmount()
})

test('selected conversation owns details, stop and answers, and leaving clears an open details cycle', async () => {
  const { list, states } = conversationFixture('en')
  const pending = {
    requestId: 'approval', runId: 'history', harness: 'codex', kind: 'commandApproval', type: 'approval',
    title: 'Run fixture command', status: 'pending',
    options: [{ id: 'accept', label: 'Approve once', kind: 'allow' }],
  }
  const active = {
    ...states.current.runs[0], conversationId: 'codex:codex-thread-history',
    key: 'launch:history', launchId: 'history', requests: [pending],
  }
  const calls = []
  let finishDetails
  const app = loadClient(async (url, init) => {
    calls.push({ url, signal: init.signal, body: init.body && JSON.parse(init.body) })
    if (url.includes('/conversations')) return reply(list)
    if (url.includes('/state')) {
      return reply(new URL(url, 'http://localhost').searchParams.get('sessionId') === 'history'
        ? { ...states.history, runs: [active] } : states.current)
    }
    if (url.includes('/details')) return new Promise(resolve => { finishDetails = resolve })
    return reply({ ok: true })
  })
  const t = translate(app.en)
  const workspace = app.mount(app.ConversationWorkspace, { monitorSessionId: 'current', t })
  let tree = workspace.render()
  await flush()
  tree = workspace.render()
  const nav = () => find(tree, node => node.type === app.ConversationList)[0]
  const content = () => find(tree, node => node.type === app.ConversationRuns)[0]
  nav().props.onSelect('codex:codex-thread-history')
  tree = workspace.render()
  await flush()
  tree = workspace.render()
  const history = app.mount(content().type, content().props)
  history.render()
  const [cardNode] = find(history.render(), node => node.type === app.RunCard)
  const card = app.mount(app.RunCard, cardNode.props)
  let turn = card.render()
  assert.equal(calls.some(({ url }) => url.includes('/details')), false)
  byClass(turn, 'agm-details-toggle')[0].props.onClick()
  turn = card.render()
  assert.equal(calls.at(-1).url, '/antigravity-monitor/details?sessionId=history&runId=launch%3Ahistory')
  const detailsSignal = calls.at(-1).signal
  await byClass(turn, 'agm-stop')[0].props.onClick()
  assert.deepEqual(calls.at(-1).body, { sessionId: 'history', launchId: 'history' })
  const components = find(turn, node => typeof node.type === 'function')
  const panelNode = components.find(node => node.type.name === 'InteractionPanel')
  const panel = app.mount(panelNode.type, panelNode.props)
  const pendingNode = find(panel.render(), node => node.type.name === 'PendingInteraction')[0]
  const pendingView = app.mount(pendingNode.type, pendingNode.props)
  const approvalNode = find(pendingView.render(), node => node.type.name === 'ApprovalInteraction')[0]
  const approval = app.mount(approvalNode.type, approvalNode.props)
  await byClass(approval.render(), 'agm-choice-btn')[0].props.onClick()
  assert.equal(calls.at(-1).url, '/antigravity-monitor/answer')
  assert.equal(calls.at(-1).body.sessionId, 'history')
  nav().props.onSelect('codex:codex-thread-current')
  approval.unmount()
  pendingView.unmount()
  panel.unmount()
  card.unmount()
  history.unmount()
  assert.equal(detailsSignal.aborted, true)
  finishDetails(reply({ revision: 1, items: [] }))
  tree = workspace.render()
  assert.equal(content().props.key, 'codex:codex-thread-current')
  await flush()
  tree = workspace.render()
  const current = app.mount(content().type, content().props)
  current.render()
  const [newCard] = find(current.render(), node => node.type === app.RunCard)
  const remounted = app.mount(newCard.type, newCard.props)
  assert.equal(byClass(remounted.render(), 'agm-details-toggle')[0].props['aria-expanded'], false)
  assert.equal(byClass(remounted.render(), 'agm-details-body').length, 0)
  assert.equal(calls.filter(({ url }) => url.includes('/details')).length, 1)
  remounted.unmount()
  current.unmount()
  workspace.unmount()
})

function staticMarkup(tree, renderComponent) {
  const escape = value => String(value).replace(/[&<"']/g, char => ({ '&': '&amp;', '<': '&lt;', '"': '&quot;', "'": '&#39;' })[char])
  if (Array.isArray(tree)) return tree.map(node => staticMarkup(node, renderComponent)).join('')
  if (typeof tree === 'string' || typeof tree === 'number') return escape(tree)
  if (!tree?.type) return ''
  if (typeof tree.type === 'function') return staticMarkup(renderComponent(tree), renderComponent)
  const attrs = Object.entries(tree.props).filter(([key, value]) =>
    !['key', 'ref', 'style'].includes(key) && typeof value !== 'function' && value != null && value !== false)
    .map(([key, value]) => ' ' + (key === 'className' ? 'class' : key) + '="' + escape(value) + '"').join('')
  const tag = '<' + tree.type + attrs + '>'
  if (tree.type === 'input') return tag
  const content = tree.type === 'style' ? tree.children.join('') : staticMarkup(tree.children, renderComponent)
  return tag + content + '</' + tree.type + '>'
}

test('Chromium keeps the sidebar workspace inside the DSH height chain across container widths, themes and languages', async () => {
  const browser = findChromiumBrowser()
  assert.ok(browser, 'local Chromium is required for the sidebar layout regression')
  const templates = {}
  const expectedTopTokens = {}
  for (const lang of ['zh', 'en']) {
    const { list, states } = conversationFixture(lang, 12)
    const state = { ...states.current, runs: Array(4).fill(states.current.runs).flat() }
    const app = loadClient(async url => reply(url.includes('/conversations') ? list : state))
    const t = translate(app[lang])
    const tokenTexts = [
      t('tokens.input', { n: (43600).toLocaleString() }),
      t('tokens.cache', { n: (22800).toLocaleString() }),
      t('tokens.output', { n: (4928).toLocaleString() }),
      t('tokens.total', { n: (71328).toLocaleString() }),
    ]
    expectedTopTokens[lang] = { text: tokenTexts.join(''), label: tokenTexts.join(' · ') }
    const workspace = app.mount(app.ConversationWorkspace, { monitorSessionId: 'current', t })
    workspace.render()
    await flush()
    const tree = workspace.render()
    assert.equal(byClass(tree, 'agm-conversation-context').length, 1)
    const content = find(tree, node => node.type === app.ConversationRuns)[0]
    const runs = app.mount(app.ConversationRuns, content.props)
    runs.render()
    const instances = []
    templates[lang] = conversationHostMarkup(t('section.title'), staticMarkup(workspace.render(), node => {
      if (node.type === app.ConversationRuns) return runs.render()
      const instance = app.mount(node.type, node.props)
      instances.push(instance)
      return instance.render()
    }))
    for (const instance of instances) instance.unmount()
    runs.unmount()
    workspace.unmount()
  }
  const layoutScript = `
    const templates = ${JSON.stringify(templates).replaceAll('<', '\\u003c')};
    const expectedTopTokens = ${JSON.stringify(expectedTopTokens).replaceAll('<', '\\u003c')};
    const results = [];
    const visible = node => node.getClientRects().length > 0;
    for (const lang of ['zh', 'en']) for (const theme of ['light', 'dark']) {
      document.body.dataset.theme = theme;
      document.querySelector('#fixture').innerHTML = templates[lang];
      const panel = document.querySelector('.host-panel');
      const root = document.querySelector('.agm-conversations');
      const grid = root.querySelector('.agm-conversation-layout');
      const nav = grid.querySelector('nav');
      const list = nav.querySelector('.agm-conversation-scroll');
      const row = list.querySelector('.agm-conversation-row');
      const search = nav.querySelector('input');
      const main = grid.querySelector('.agm-conversation-main');
      const pane = main.querySelector('.agm-conversation-pane');
      const back = main.querySelector('.agm-conversation-back');
      const context = main.querySelector('.agm-conversation-context');
      const tokens = main.querySelector('.agm-conversation-tokens');
      const tokenItems = tokens ? [...tokens.querySelectorAll('.agm-conversation-token')] : [];
      for (const width of [280, 300, 313, 360, 420, 600, 900]) for (const view of ['list', 'content']) {
        panel.style.width = width + 'px';
        grid.dataset.view = view;
        pane.scrollTop = 70;
        const right = pane.scrollTop;
        list.scrollTop = 70;
        const fits = node => !visible(node) || node.scrollWidth <= node.clientWidth + 1;
        const within = (child, parent) => {
          if (!visible(child)) return true;
          const inner = child.getBoundingClientRect(), outer = parent.getBoundingClientRect();
          return inner.width > 0 && inner.left >= outer.left && inner.right <= outer.right;
        };
        results.push({
          lang, theme, width, view, nav: visible(nav), main: visible(main), back: visible(back),
          navWidth: nav.getBoundingClientRect().width, rootHeight: root.clientHeight,
          available: panel.clientHeight - 38, listTop: list.scrollTop, paneTop: pane.scrollTop,
          context: visible(context), contextText: context ? context.textContent : '',
          contextCount: document.querySelectorAll('.agm-context').length,
          tokensVisible: visible(tokens), tokensText: tokens ? tokens.textContent : '',
          tokensLabel: tokens ? (tokens.getAttribute('aria-label') || '') : '',
          tokensCount: document.querySelectorAll('.agm-conversation-tokens').length,
          tokenKinds: tokenItems.map(item => item.getAttribute('data-kind')).join(','),
          tokensFit: !tokens || !visible(tokens) || (fits(tokens) && within(tokens, main) && tokenItems.every(item => fits(item) && within(item, tokens))),
          hostTop: document.querySelector('.host-tab-host-body').scrollTop, pageTop: window.scrollY,
          fits: [root, grid, nav, list, main, pane, context].every(fits)
            && within(search, nav) && within(row, nav) && within(back, main) && within(context, main),
          independent: right === pane.scrollTop,
          colors: [getComputedStyle(nav).backgroundColor, getComputedStyle(search).color],
        });
        list.scrollTop = pane.scrollTop = 0;
      }
    }
    document.querySelector('#result').textContent = JSON.stringify(results);
  `
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'agm-conversations-layout-'))
  try {
    const file = path.join(temp, 'layout.html')
    fs.writeFileSync(file, '<!doctype html><meta charset="utf-8"><style>' + conversationHostCSS + '</style>'
      + '<div id="fixture"></div><pre id="result" hidden></pre><script>' + layoutScript + '</script>')
    const launched = spawnSync(browser, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
      '--user-data-dir=' + path.join(temp, 'profile'), '--window-size=1100,580', '--dump-dom', pathToFileURL(file).href,
    ], { encoding: 'utf8', timeout: 45000, maxBuffer: 8 * 1024 * 1024, windowsHide: true })
    assert.equal(launched.status, 0, launched.error?.message || launched.stderr)
    const match = /<pre id="result" hidden="">(.*?)<\/pre>/.exec(launched.stdout)
    assert.ok(match, 'Chromium emitted measured dimensions')
    const results = JSON.parse(match[1])
    assert.equal(results.length, 56)
    for (const item of results) {
      const wide = item.width >= 580
      const label = [item.lang, item.theme, item.width, item.view].join('/')
      assert.equal(item.nav, wide || item.view === 'list', label)
      assert.equal(item.main, wide || item.view === 'content', label)
      assert.equal(item.context, item.main, label + ' top context is visible with the content view')
      assert.ok(item.contextText.includes('9.7%'), label + ' top context text')
      assert.equal(item.contextCount, 1, label + ' only the top context block exists')
      assert.equal(item.tokensVisible, item.main, label + ' top token summary is visible with the content view')
      assert.equal(item.tokensCount, 1, label + ' only the top token summary exists')
      assert.equal(item.tokenKinds, 'input,cache,output,total', label + ' top token summary fields')
      assert.equal(item.tokensText, expectedTopTokens[item.lang].text, label + ' top token summary text')
      assert.equal(item.tokensLabel, expectedTopTokens[item.lang].label, label + ' top token summary aria label')
      assert.ok(item.tokensFit, label + ' top token summary fits')
      assert.equal(item.back, !wide && item.view === 'content', label)
      assert.equal(item.rootHeight, item.available, label)
      if (wide) assert.equal(item.navWidth, 224, label)
      if (item.nav) assert.ok(item.listTop > 0, label + ' list scrolls')
      if (item.main) assert.ok(item.paneTop > 0, label + ' content scrolls')
      assert.ok(item.fits && item.independent, label + ' fits and scrolls independently')
      assert.equal(item.hostTop + item.pageTop, 0, label)
    }
    assert.notDeepEqual(results[0].colors, results[14].colors)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})
