import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

const source = fs.readFileSync(path.join(import.meta.dirname, '..', 'client.js'), 'utf8')

function loadPlugin() {
  let definition
  vm.runInNewContext(source, {
    window: { __ModuleLoader__: { load(value) { definition = value } } },
    console,
  })
  assert.ok(definition, 'client module registered itself')
  assert.equal(definition.id, '@local/antigravity-monitor')
  const React = {
    createElement(type, props, ...children) { return { type, props, children } },
    useState() { throw new Error('unexpected hook call in registration test') },
    useEffect() { throw new Error('unexpected hook call in registration test') },
    useRef() { throw new Error('unexpected hook call in registration test') },
  }
  const plugin = definition.factory((name) => {
    assert.equal(name, 'react')
    return React
  })
  return { plugin }
}

function createHarness({ sidebarRightTabs = true, sidebarRight = true } = {}) {
  let language = 'zh'
  const dictionaries = new Map()
  const tabTypes = []
  const slotEntries = []
  const openTabs = []
  const disposers = []
  const remove = (list, item) => {
    const index = list.indexOf(item)
    if (index >= 0) list.splice(index, 1)
  }
  const locale = {
    register(ns, tables) {
      dictionaries.set(ns, tables)
      return () => { if (dictionaries.get(ns) === tables) dictionaries.delete(ns) }
    },
    bind(ns) {
      return (key, params = {}) => {
        const tables = dictionaries.get(ns)
        const table = tables ? tables[language] : undefined
        let text = table && key in table ? table[key] : key
        for (const [name, value] of Object.entries(params)) text = text.split('{' + name + '}').join(String(value))
        return text
      }
    },
  }
  const slots = {
    inject(key, callback) {
      const dispose = callback()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    register(options, component) {
      const entry = { name: options.name, options, component }
      slotEntries.push(entry)
      return () => { remove(slotEntries, entry) }
    },
  }
  const services = { locale, slots }
  if (sidebarRight) {
    services.sidebarRight = {
      openTab(kind, options) { openTabs.push({ kind, options }) },
    }
  }
  if (sidebarRightTabs) {
    services.sidebarRightTabs = {
      register(definition) {
        tabTypes.push(definition)
        return () => { remove(tabTypes, definition) }
      },
    }
  }
  function makeContext(available) {
    return {
      ...available,
      effect(callback) {
        const dispose = callback()
        if (typeof dispose === 'function') disposers.push(dispose)
        return dispose
      },
      inject(names, callback) {
        if (!names.every(name => services[name] !== undefined)) return
        const extra = {}
        for (const name of names) extra[name] = services[name]
        callback(makeContext({ ...available, ...extra }))
      },
    }
  }
  return {
    ctx: makeContext({ locale, slots }),
    tabTypes,
    slotEntries,
    openTabs,
    setLanguage(next) { language = next },
    dispose() {
      while (disposers.length) disposers.pop()()
    },
  }
}

function findSlot(harness, name) {
  const entry = harness.slotEntries.find(item => item.name === name)
  assert.ok(entry, `slot ${name} registered`)
  return entry
}

test('client registers the right-sidebar tab, guide entry and section opener', () => {
  const { plugin } = loadPlugin()
  const harness = createHarness()
  plugin.apply(harness.ctx)
  const section = findSlot(harness, 'conversation.session.panel.section')
  assert.equal(section.options.id, 'external-runs')
  const sectionFace = section.options.inject('session-1')
  assert.equal(sectionFace.monitorSessionId, 'session-1')
  assert.equal(sectionFace.canOpenInSidebar(), true)
  sectionFace.openInSidebar()
  assert.deepEqual(harness.openTabs, [{ kind: 'antigravity-monitor', options: undefined }])
  assert.equal(harness.tabTypes.length, 1)
  const tab = harness.tabTypes[0]
  assert.equal(tab.kind, 'antigravity-monitor')
  assert.equal(tab.id, '@local/antigravity-monitor/sidebar')
  assert.equal(tab.title('ignored'), '外部运行')
  assert.equal(tab.guide.length, 1)
  const guide = tab.guide[0]
  assert.equal(guide.id, 'runs')
  assert.equal(guide.order, 40)
  assert.equal(guide.title(), '外部运行')
  assert.match(guide.description(), /Antigravity/)
  const body = findSlot(harness, 'sidebar.right.pane.tab')
  assert.equal(body.options.key, tab.id)
  assert.equal(body.options.locale, 'antigravityMonitor')
  assert.equal(body.options.inject('session-2').monitorSessionId, 'session-2')
  const rendered = body.component({ monitorSessionId: 'session-2', t: key => key })
  assert.equal(rendered.type, section.component)
  assert.equal(rendered.props.monitorSessionId, 'session-2')
  assert.equal(rendered.props.surface, 'sidebar')
  harness.setLanguage('en')
  assert.equal(tab.title('ignored'), 'External runs')
  assert.equal(guide.title(), 'External runs')
  assert.match(guide.description(), /sidebar/i)
  harness.setLanguage('zh')
  assert.equal(section.options.label(), '外部运行')
})

test('client keeps the session-panel section working without sidebar services', () => {
  const { plugin } = loadPlugin()
  const harness = createHarness({ sidebarRightTabs: false, sidebarRight: false })
  assert.doesNotThrow(() => plugin.apply(harness.ctx))
  assert.equal(harness.tabTypes.length, 0)
  assert.equal(harness.slotEntries.filter(entry => entry.name === 'sidebar.right.pane.tab').length, 0)
  const section = findSlot(harness, 'conversation.session.panel.section')
  const face = section.options.inject('s')
  assert.equal(face.monitorSessionId, 's')
  assert.equal(face.canOpenInSidebar(), false)
  assert.doesNotThrow(() => face.openInSidebar())
  assert.deepEqual(harness.openTabs, [])
})

test('client treats sidebarRightTabs and sidebarRight as independent optional services', () => {
  const { plugin } = loadPlugin()
  const tabsOnly = createHarness({ sidebarRight: false })
  plugin.apply(tabsOnly.ctx)
  assert.equal(tabsOnly.tabTypes.length, 1)
  assert.equal(tabsOnly.slotEntries.filter(entry => entry.name === 'sidebar.right.pane.tab').length, 1)
  const tabsFace = findSlot(tabsOnly, 'conversation.session.panel.section').options.inject('s')
  assert.equal(tabsFace.canOpenInSidebar(), false)
  tabsFace.openInSidebar()
  assert.deepEqual(tabsOnly.openTabs, [])
  const navOnly = createHarness({ sidebarRightTabs: false })
  plugin.apply(navOnly.ctx)
  assert.equal(navOnly.tabTypes.length, 0)
  const navFace = findSlot(navOnly, 'conversation.session.panel.section').options.inject('s')
  assert.equal(navFace.canOpenInSidebar(), false)
  navFace.openInSidebar()
  assert.deepEqual(navOnly.openTabs, [])
})

test('client has no manual launch form and saves default models through the defaults route', () => {
  assert.equal(source.includes('/antigravity-monitor/launch'), false)
  assert.equal(source.includes('agm-launch'), false)
  assert.equal(source.includes('launch.submit'), false)
  assert.match(source, /\/antigravity-monitor\/options/)
  assert.match(source, /\/antigravity-monitor\/defaults/)
  assert.match(source, /defaults\.title/)
  assert.match(source, /agm-defaults-form/)
})

test('client unload removes sidebar registrations and disables the section opener', () => {
  const { plugin } = loadPlugin()
  const harness = createHarness()
  plugin.apply(harness.ctx)
  const section = findSlot(harness, 'conversation.session.panel.section')
  const face = section.options.inject('s')
  assert.equal(face.canOpenInSidebar(), true)
  harness.dispose()
  assert.equal(harness.tabTypes.length, 0)
  assert.equal(harness.slotEntries.filter(entry => entry.name === 'sidebar.right.pane.tab').length, 0)
  assert.equal(face.canOpenInSidebar(), false)
  face.openInSidebar()
  assert.deepEqual(harness.openTabs, [])
})

test('client copy and header describe session-scoped runs without a session badge', () => {
  assert.equal(source.includes('显示最近运行'), false)
  assert.equal(source.includes('showing recent runs'), false)
  assert.equal(source.includes('最近 {hours} 小时内没有运行记录'), false)
  assert.equal(source.includes('No runs in the last {hours} hours'), false)
  assert.equal(source.includes("'matched': '本会话'"), false)
  assert.equal(source.includes("'matched': 'This session'"), false)
  assert.equal(source.includes('agm-match'), false)
  assert.equal(source.includes('本会话还没有外部 agent 运行'), true)
  assert.equal(source.includes('No external agent runs in this session yet'), true)
  assert.equal(source.includes('无法确认外部 agent 运行的归属'), true)
  assert.equal(source.includes('run attribution'), false)
  assert.equal(source.includes("'summary': '总结'"), true)
  assert.equal(source.includes("'summary': 'Summary'"), true)
})

function runCardHarness() {
  const start = source.indexOf('    function pad(')
  const end = source.indexOf('    function DefaultsForm(', start)
  assert.ok(start >= 0 && end > start, 'RunCard helpers found in client source')
  const h = (type, props, ...children) => ({ type, props: props || {}, children })
  assert.equal(source.includes('function RunCard('), true)
  let hookIndex = 0
  const stateValues = []
  const stateRefs = []
  const React = {
    createElement: h,
    useState(initial) {
      const index = hookIndex++
      if (!(index in stateValues)) stateValues[index] = initial
      return [stateValues[index], (value) => {
        stateValues[index] = typeof value === 'function' ? value(stateValues[index]) : value
      }]
    },
    useRef(initial) {
      const index = hookIndex++
      if (!(index in stateRefs)) stateRefs[index] = { current: initial }
      return stateRefs[index]
    },
    useEffect() {},
  }
  const context = vm.createContext({ React, h, console })
  vm.runInContext(
    source.slice(start, end) + '\n;globalThis.__runCard = RunCard',
    context,
  )
  const render = (run, t) => {
    hookIndex = 0
    return context.__runCard({ run, t })
  }
  const text = (node) => {
    if (node === null || node === undefined || node === false) return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(text).join('')
    return text(node.children || [])
  }
  const findAll = (node, predicate, found = []) => {
    if (!node || typeof node !== 'object') return found
    if (Array.isArray(node)) {
      for (const item of node) findAll(item, predicate, found)
      return found
    }
    if (predicate(node)) found.push(node)
    findAll(node.children || [], predicate, found)
    return found
  }
  return { render, text, findAll }
}

test('RunCard shows the run summary at the top when expanded and its start when collapsed', () => {
  const harness = runCardHarness()
  const t = key => ({
    summary: '总结', lastStep: '最后一步', status: 'status', untitled: 'untitled', 'step.assistant': '助手',
    'tokens.input': 'in {n}', 'tokens.cache': 'cache {n}', 'tokens.output': 'out {n}', 'tokens.total': 'total {n}',
  }[key] || key)
  const summary = 'Fixed the parser and ran the full test suite successfully.\nAll checks pass.'
  const run = {
    key: 'codex:1', harness: 'codex', shortId: '12345678', status: 'done', title: 'Fix the parser',
    summary, lastStep: { kind: 'assistant', text: 'Fixed the parser', tools: [] }, steps: [], tokens: {},
  }
  let tree = harness.render(run, t)
  let button = harness.findAll(tree, node => node.props && node.props.className === 'agm-card-head')[0]
  assert.equal(button.props['aria-expanded'], false)
  const collapsed = harness.findAll(tree, node => node.props && node.props.className === 'agm-head-summary')[0]
  assert.ok(collapsed)
  assert.equal(collapsed.props['data-kind'], 'summary')
  assert.equal(harness.text(collapsed), summary)

  button.props.onClick()
  tree = harness.render(run, t)
  button = harness.findAll(tree, node => node.props && node.props.className === 'agm-card-head')[0]
  assert.equal(button.props['aria-expanded'], true)
  const body = harness.findAll(tree, node => node.props && node.props.className === 'agm-body')[0]
  assert.equal(body.props.hidden, false)
  const bodyChildren = body.children.flat(Infinity)
  const firstChild = bodyChildren[0]
  assert.equal(firstChild.props.className, 'agm-summary')
  assert.match(harness.text(firstChild), /总结/)
  assert.match(harness.text(firstChild), /Fixed the parser/)
  const titles = harness.findAll(bodyChildren, node => node.props && node.props.className === 'agm-title')
  assert.equal(titles.length, 1)
  assert.equal(bodyChildren[0].props.className, 'agm-summary')
  assert.equal(bodyChildren[1].props.className, 'agm-title')
  assert.match(source, /agm-head-summary\[data-kind='summary'\][^\n]*-webkit-line-clamp: 2/)
  assert.match(source, /\.agm-summary-text\s*\{[^\n]*overflow-y: auto/)
})

test('RunCard falls back to the last step when a run has no summary', () => {
  const harness = runCardHarness()
  const t = key => ({
    summary: 'Summary', lastStep: 'Last step', 'step.assistant': 'Assistant', toolDone: 'done',
    'tokens.input': 'in {n}', 'tokens.cache': 'cache {n}', 'tokens.output': 'out {n}', 'tokens.total': 'total {n}',
  }[key] || key)
  const run = {
    key: 'antigravity:1', harness: 'antigravity', shortId: 'abcd1234', status: 'running', title: 'Task',
    summary: '', lastStep: { kind: 'assistant', text: 'working', tools: ['read_file'] }, steps: [], tokens: {},
  }
  const tree = harness.render(run, t)
  const button = harness.findAll(tree, node => node.props && node.props.className === 'agm-card-head')[0]
  assert.equal(button.props['aria-expanded'], true)
  const collapsed = harness.findAll(tree, node => node.props && node.props.className === 'agm-head-summary')
  assert.equal(collapsed.length, 0)
  const summaries = harness.findAll(tree, node => node.props && node.props.className === 'agm-summary')
  assert.equal(summaries.length, 0)
  const body = harness.findAll(tree, node => node.props && node.props.className === 'agm-body')[0]
  assert.equal(body.children.flat(Infinity).filter(Boolean)[0].props.className, 'agm-title')

  button.props.onClick()
  const collapsedTree = harness.render(run, t)
  const head = harness.findAll(collapsedTree, node => node.props && node.props.className === 'agm-head-summary')[0]
  assert.ok(head)
  assert.equal(head.props['data-kind'], 'last')
  assert.match(harness.text(head), /working/)
})
