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
  assert.match(source, /defaults\.permission/)
  assert.match(source, /invalidPermission/)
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

function defaultsFormHarness(fetchImpl) {
  const start = source.indexOf('    const DEFAULTS_ERROR_CODES')
  const end = source.indexOf('    function MonitorSection(', start)
  assert.ok(start >= 0 && end > start, 'DefaultsForm source found')
  const h = (type, props, ...children) => ({ type, props: props || {}, children })
  let hookIndex = 0
  let effectIndex = 0
  const stateValues = []
  const refs = []
  const effects = []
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
      if (!(index in refs)) refs[index] = { current: initial }
      return refs[index]
    },
    useEffect(effect, deps) {
      const index = effectIndex++
      const previous = effects[index]
      if (!previous || !deps || !previous.deps || deps.length !== previous.deps.length
        || deps.some((value, position) => !Object.is(value, previous.deps[position]))) {
        effects[index] = { deps, pending: effect }
      }
    },
  }
  const context = vm.createContext({ React, h, console, fetch: fetchImpl })
  vm.runInContext(source.slice(start, end) + '\n;globalThis.__DefaultsForm = DefaultsForm', context)
  const t = key => key
  const render = (monitorSessionId = 's1') => {
    hookIndex = 0
    effectIndex = 0
    const tree = context.__DefaultsForm({ monitorSessionId, t })
    for (const entry of effects) {
      if (!entry || !entry.pending) continue
      const pending = entry.pending
      entry.pending = null
      pending()
    }
    return tree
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
  const byClass = (tree, name) => findAll(tree, node => node.props && node.props.className === name)
  return { render, findAll, byClass }
}

test('DefaultsForm loads, validates and saves subagent settings and permissions', async () => {
  const optionsPayload = {
    defaultPermission: 'readonly',
    harnesses: {
      antigravity: {
        source: 'live', defaultModel: 'gemini-4-hydrogen', defaultEffort: 'low',
        models: [{ id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'low' }],
      },
      codex: {
        source: 'live', defaultModel: 'deepseek-v4.1-flash', defaultEffort: 'high',
        models: [{ id: 'deepseek-v4.1-flash', name: 'deepseek-v4.1-flash', efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'high' }],
      },
    },
    defaults: {
      antigravity: { model: 'gemini-4-hydrogen', effort: 'low', source: 'saved', permission: 'allow', allowSubagents: false, maxDepth: 0, maxConcurrent: 2 },
      codex: { model: 'deepseek-v4.1-flash', effort: 'high', source: 'saved', allowSubagents: true, maxDepth: 3, maxConcurrent: 6 },
    },
  }
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, init })
    if (url.startsWith('/antigravity-monitor/options')) {
      return { ok: true, status: 200, json: async () => optionsPayload }
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, defaults: optionsPayload.defaults }) }
  }
  const harness = defaultsFormHarness(fetchImpl)
  const flush = async () => { await new Promise(resolve => setTimeout(resolve, 0)); await new Promise(resolve => setTimeout(resolve, 0)) }

  let tree = harness.render()
  let toggle = harness.byClass(tree, 'agm-defaults-toggle')[0]
  assert.ok(toggle)
  toggle.props.onClick()
  await flush()
  tree = harness.render()
  assert.equal(calls.length, 1)
  assert.match(calls[0].url, /^\/antigravity-monitor\/options\?sessionId=s1$/)

  let checkboxes = harness.findAll(tree, node => node.type === 'input' && node.props.type === 'checkbox')
  let numbers = harness.byClass(tree, 'agm-number')
  let permissionSelects = harness.findAll(tree, node => node.type === 'select'
    && node.children.flat(Infinity).some(child => child && child.props && child.props.value === 'allow'))
  assert.equal(checkboxes.length, 2)
  assert.equal(numbers.length, 4)
  assert.equal(permissionSelects.length, 2)
  assert.equal(permissionSelects[0].props.value, 'allow')
  assert.equal(permissionSelects[1].props.value, 'readonly')
  assert.equal(permissionSelects[0].props.disabled, false)
  assert.equal(checkboxes[0].props.checked, false)
  assert.equal(checkboxes[1].props.checked, true)
  assert.equal(numbers[0].props.value, '0')
  assert.equal(numbers[1].props.value, '2')
  assert.equal(numbers[2].props.value, '3')
  assert.equal(numbers[3].props.value, '6')
  assert.equal(numbers[0].props.disabled, true)
  assert.equal(numbers[2].props.disabled, false)
  assert.ok(harness.byClass(tree, 'agm-note').some(node => node.children.includes('defaults.subagents.antigravityNote')))
  assert.ok(harness.byClass(tree, 'agm-note').some(node => node.children.includes('defaults.subagents.codexNote')))
  assert.ok(harness.byClass(tree, 'agm-note').some(node => node.children.includes('defaults.permissionNote')))

  numbers[2].props.onChange({ target: { value: '9' } })
  tree = harness.render()
  numbers = harness.byClass(tree, 'agm-number')
  numbers[2].props.onBlur()
  tree = harness.render()
  let errors = harness.byClass(tree, 'agm-error')
  assert.ok(errors.some(node => node.children.includes('defaults.error.invalidMaxDepth')))

  const form = harness.findAll(tree, node => node.type === 'form')[0]
  form.props.onSubmit({ preventDefault() {} })
  await flush()
  assert.equal(calls.length, 1)

  numbers = harness.byClass(harness.render(), 'agm-number')
  numbers[2].props.onChange({ target: { value: '2' } })
  tree = harness.render()
  numbers = harness.byClass(tree, 'agm-number')
  numbers[2].props.onBlur()
  tree = harness.render()
  errors = harness.byClass(tree, 'agm-error')
  assert.equal(errors.length, 0)
  numbers = harness.byClass(tree, 'agm-number')
  numbers[3].props.onChange({ target: { value: '5' } })
  tree = harness.render()
  checkboxes = harness.findAll(tree, node => node.type === 'input' && node.props.type === 'checkbox')
  checkboxes[1].props.onChange({ target: { checked: false } })
  tree = harness.render()
  checkboxes = harness.findAll(tree, node => node.type === 'input' && node.props.type === 'checkbox')
  checkboxes[1].props.onChange({ target: { checked: true } })
  tree = harness.render()
  permissionSelects = harness.findAll(tree, node => node.type === 'select'
    && node.children.flat(Infinity).some(child => child && child.props && child.props.value === 'allow'))
  permissionSelects[1].props.onChange({ target: { value: 'allow' } })
  tree = harness.render()
  const submitForm = harness.findAll(tree, node => node.type === 'form')[0]
  submitForm.props.onSubmit({ preventDefault() {} })
  await flush()
  assert.equal(calls.length, 2)
  assert.equal(calls[1].init.method, 'POST')
  assert.match(calls[1].url, /^\/antigravity-monitor\/defaults\?sessionId=s1$/)
  const body = JSON.parse(calls[1].init.body)
  assert.deepEqual(body.harnesses.antigravity, {
    model: 'gemini-4-hydrogen', effort: 'low', permission: 'allow', allowSubagents: false, maxDepth: 0, maxConcurrent: 2,
  })
  assert.deepEqual(body.harnesses.codex, {
    model: 'deepseek-v4.1-flash', effort: 'high', permission: 'allow', allowSubagents: true, maxDepth: 2, maxConcurrent: 5,
  })
  tree = harness.render()
  assert.ok(harness.byClass(tree, 'agm-note').some(node => node.children.includes('defaults.saved')))
})

function defaultsPayload(overrides = {}) {
  return {
    defaultPermission: 'readonly',
    harnesses: {
      antigravity: {
        source: 'live', defaultModel: 'm1', defaultEffort: 'low',
        models: [{ id: 'm1', name: 'M1', efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'low' }],
      },
      codex: {
        source: 'live', defaultModel: 'n1', defaultEffort: 'low',
        models: [{ id: 'n1', name: 'N1', efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'low' }],
      },
    },
    defaults: {
      antigravity: { model: 'm1', effort: 'low', source: 'saved', permission: 'allow', allowSubagents: false, maxDepth: 0, maxConcurrent: 2 },
      codex: { model: 'n1', effort: 'low', source: 'saved', permission: 'readonly', allowSubagents: true, maxDepth: 3, maxConcurrent: 6 },
    },
    ...overrides,
  }
}

test('DefaultsForm refetches options when collapsed and expanded again', async () => {
  const flush = async () => { await new Promise(resolve => setTimeout(resolve, 0)); await new Promise(resolve => setTimeout(resolve, 0)) }
  let payload = defaultsPayload()
  const calls = []
  const fetchImpl = async (url) => {
    calls.push(url)
    return { ok: true, status: 200, json: async () => payload }
  }
  const harness = defaultsFormHarness(fetchImpl)
  let tree = harness.render()
  harness.byClass(tree, 'agm-defaults-toggle')[0].props.onClick()
  await flush()
  tree = harness.render()
  assert.equal(calls.length, 1)
  let selects = harness.findAll(tree, node => node.type === 'select'
    && node.children.flat(Infinity).some(child => child && child.props && child.props.value === 'allow'))
  assert.deepEqual(selects.map(node => node.props.value), ['allow', 'readonly'])

  harness.byClass(tree, 'agm-defaults-toggle')[0].props.onClick()
  tree = harness.render()
  assert.equal(harness.findAll(tree, node => node.type === 'form').length, 0)

  payload = defaultsPayload({
    defaults: {
      antigravity: { model: 'm1', effort: 'high', source: 'saved', permission: 'readonly', allowSubagents: true, maxDepth: 4, maxConcurrent: 7 },
      codex: { model: 'n1', effort: 'low', source: 'saved', permission: 'allow', allowSubagents: true, maxDepth: 3, maxConcurrent: 6 },
    },
  })
  harness.byClass(tree, 'agm-defaults-toggle')[0].props.onClick()
  await flush()
  tree = harness.render()
  assert.equal(calls.length, 2)
  assert.match(calls[1], /^\/antigravity-monitor\/options\?sessionId=s1$/)
  selects = harness.findAll(tree, node => node.type === 'select'
    && node.children.flat(Infinity).some(child => child && child.props && child.props.value === 'allow'))
  assert.deepEqual(selects.map(node => node.props.value), ['readonly', 'allow'])
  const numbers = harness.byClass(tree, 'agm-number')
  assert.deepEqual(numbers.map(node => node.props.value), ['4', '7', '3', '6'])
})

test('DefaultsForm refetches options for the new session when session id changes while open', async () => {
  const flush = async () => { await new Promise(resolve => setTimeout(resolve, 0)); await new Promise(resolve => setTimeout(resolve, 0)) }
  let payload = defaultsPayload()
  const calls = []
  const fetchImpl = async (url) => {
    calls.push(url)
    return { ok: true, status: 200, json: async () => payload }
  }
  const harness = defaultsFormHarness(fetchImpl)
  let tree = harness.render('s1')
  harness.byClass(tree, 'agm-defaults-toggle')[0].props.onClick()
  await flush()
  tree = harness.render('s1')
  assert.equal(calls.length, 1)

  payload = defaultsPayload({
    defaults: {
      antigravity: { model: 'm1', effort: 'high', source: 'saved', permission: 'readonly', allowSubagents: true, maxDepth: 5, maxConcurrent: 8 },
      codex: { model: 'n1', effort: 'low', source: 'saved', permission: 'readonly', allowSubagents: true, maxDepth: 3, maxConcurrent: 6 },
    },
  })
  harness.render('s2')
  await flush()
  tree = harness.render('s2')
  assert.equal(calls.length, 2)
  assert.match(calls[1], /^\/antigravity-monitor\/options\?sessionId=s2$/)
  const selects = harness.findAll(tree, node => node.type === 'select'
    && node.children.flat(Infinity).some(child => child && child.props && child.props.value === 'allow'))
  assert.deepEqual(selects.map(node => node.props.value), ['readonly', 'readonly'])
  const numbers = harness.byClass(tree, 'agm-number')
  assert.deepEqual(numbers.map(node => node.props.value), ['5', '8', '3', '6'])
})

test('DefaultsForm permission falls back to options defaultPermission then readonly', async () => {
  const flush = async () => { await new Promise(resolve => setTimeout(resolve, 0)); await new Promise(resolve => setTimeout(resolve, 0)) }
  const makePayload = (defaultPermission) => ({
    ...(defaultPermission ? { defaultPermission } : {}),
    harnesses: {
      antigravity: {
        source: 'live', defaultModel: 'm', defaultEffort: 'low',
        models: [{ id: 'm', name: 'm', efforts: [{ id: 'low' }], defaultEffort: 'low' }],
      },
      codex: {
        source: 'live', defaultModel: 'n', defaultEffort: 'low',
        models: [{ id: 'n', name: 'n', efforts: [{ id: 'low' }], defaultEffort: 'low' }],
      },
    },
    defaults: {},
  })
  for (const [defaultPermission, expected] of [['allow', 'allow'], [undefined, 'readonly']]) {
    const harness = defaultsFormHarness(async () => ({ ok: true, status: 200, json: async () => makePayload(defaultPermission) }))
    let tree = harness.render()
    harness.byClass(tree, 'agm-defaults-toggle')[0].props.onClick()
    await flush()
    tree = harness.render()
    const selects = harness.findAll(tree, node => node.type === 'select'
      && node.children.flat(Infinity).some(child => child && child.props && child.props.value === 'allow'))
    assert.equal(selects.length, 2)
    assert.deepEqual(selects.map(node => node.props.value), [expected, expected])
  }
})
