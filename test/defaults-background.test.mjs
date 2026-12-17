import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

const source = fs.readFileSync(path.join(import.meta.dirname, '..', 'client.js'), 'utf8')
const flushAsync = () => new Promise(resolve => setImmediate(resolve))

function dictionaries() {
  const zhStart = source.indexOf('const zh = {')
  const enStart = source.indexOf('const en = {')
  const cssStart = source.indexOf('const CSS = `')
  const context = vm.createContext({})
  const zh = vm.runInContext(source.slice(zhStart, enStart) + '\n;zh', context)
  const en = vm.runInContext(source.slice(enStart, cssStart) + '\n;en', context)
  return { zh, en }
}

function translator(dict) {
  return (key, vars) => {
    const template = Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : key
    return String(template).replace(/\{(\w+)\}/g, (match, name) => (
      vars && Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match
    ))
  }
}

function findAll(node, predicate, found = []) {
  if (!node || typeof node !== 'object') return found
  if (Array.isArray(node)) {
    for (const item of node) findAll(item, predicate, found)
    return found
  }
  if (predicate(node)) found.push(node)
  findAll(node.children || [], predicate, found)
  return found
}

function hasClass(node, name) {
  const value = node && node.props && node.props.className
  return typeof value === 'string' && value.split(/\s+/).includes(name)
}

const byClass = (tree, name) => findAll(tree, node => hasClass(node, name))
const one = (tree, name) => {
  const found = byClass(tree, name)
  assert.equal(found.length, 1, 'expected one .' + name + ', got ' + found.length)
  return found[0]
}
const rowOf = (tree, harness) => {
  const found = findAll(tree, node => node.props && node.props['data-harness'] === harness && hasClass(node, 'agm-defaults-row'))
  assert.equal(found.length, 1, 'expected one defaults row for ' + harness)
  return found[0]
}
const selectsOf = (row) => findAll(row, node => node.type === 'select' && hasClass(node, 'agm-select'))
const inputsOf = (row) => findAll(row, node => node.type === 'input')
const optionsText = (select) => findAll(select, node => node.type === 'option').map(option => String(option.props.value))

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node === 'object') return textOf(node.children || [])
  return ''
}

const fallbackModel = (harness) => harness === 'antigravity'
  ? {
      id: 'gemini-4-neon', name: 'Gemini 4 Neon', defaultEffort: 'high',
      efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }],
    }
  : {
      id: 'deepseek-v4.1-flash', name: 'deepseek-v4.1-flash', defaultEffort: 'high',
      efforts: [{ id: 'low', name: 'low' }, { id: 'high', name: 'high' }, { id: 'max', name: 'max' }],
    }

function pendingSnapshot(overrides = {}) {
  return {
    version: 1,
    pending: true,
    defaultPermission: 'readonly',
    autoCompactThresholdTokens: 320000,
    harnesses: {
      antigravity: { source: 'pending', defaultModel: 'gemini-4-neon', defaultEffort: 'high', models: [fallbackModel('antigravity')] },
      codex: { source: 'pending', defaultModel: 'deepseek-v4.1-flash', defaultEffort: 'high', models: [fallbackModel('codex')] },
    },
    defaults: {
      antigravity: { model: 'gemini-4-neon', effort: 'high', source: 'probe', permission: 'readonly', allowSubagents: true, maxDepth: 1, maxConcurrent: 4 },
      codex: { model: 'deepseek-v4.1-flash', effort: 'high', source: 'probe', permission: 'readonly', allowSubagents: true, maxDepth: 1, maxConcurrent: 4 },
    },
    ...overrides,
  }
}

function liveSnapshot() {
  return {
    version: 1,
    pending: false,
    defaultPermission: 'readonly',
    autoCompactThresholdTokens: 320000,
    harnesses: {
      antigravity: {
        source: 'live', defaultModel: 'gemini-4-neon', defaultEffort: 'medium',
        models: [{
          id: 'gemini-4-neon', name: 'Gemini 4 Neon', defaultEffort: 'medium',
          efforts: [{ id: 'low', name: 'Low' }, { id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' }],
        }],
      },
      codex: {
        source: 'live', defaultModel: 'live-codex', defaultEffort: 'high',
        models: [{
          id: 'live-codex', name: 'Live Codex', defaultEffort: 'high',
          efforts: [{ id: 'low', name: 'low' }, { id: 'high', name: 'high' }],
        }],
      },
    },
    defaults: {
      antigravity: { model: 'gemini-4-neon', effort: 'medium', source: 'probe', permission: 'readonly', allowSubagents: true, maxDepth: 1, maxConcurrent: 4 },
      codex: { model: 'live-codex', effort: 'high', source: 'probe', permission: 'readonly', allowSubagents: true, maxDepth: 1, maxConcurrent: 4 },
    },
  }
}

function fallbackSnapshot() {
  return {
    version: 1,
    pending: false,
    defaultPermission: 'readonly',
    autoCompactThresholdTokens: 320000,
    harnesses: {
      antigravity: { source: 'fallback', defaultModel: 'gemini-4-neon', defaultEffort: 'high', models: [fallbackModel('antigravity')] },
      codex: { source: 'fallback', defaultModel: 'deepseek-v4.1-flash', defaultEffort: 'high', models: [fallbackModel('codex')] },
    },
    defaults: pendingSnapshot().defaults,
  }
}

function savedLiveSnapshot() {
  const data = liveSnapshot()
  data.autoCompactThresholdTokens = 123456
  data.defaults.antigravity = { model: 'gemini-4-neon', effort: 'high', source: 'saved', permission: 'allow', allowSubagents: false, maxDepth: 5, maxConcurrent: 3 }
  data.defaults.codex = { model: 'live-codex', effort: 'high', source: 'probe', permission: 'readonly', allowSubagents: true, maxDepth: 1, maxConcurrent: 4 }
  return data
}

function defaultsHarness({ sessionId = 's1', dict } = {}) {
  const start = source.indexOf('    const DEFAULTS_ERROR_CODES = [')
  const end = source.indexOf('    function MonitorSection(', start)
  assert.ok(start >= 0 && end > start, 'DefaultsForm source found')
  const h = (type, props, ...children) => ({ type, props: props || {}, children })
  const requests = []
  const timers = new Map()
  const scheduled = []
  const aborts = []
  let now = 0
  let nextTimer = 1
  class FakeAbortController {
    constructor() {
      this.signal = { aborted: false, listeners: [], addEventListener: (name, listener) => { if (name === 'abort') this.signal.listeners.push(listener) } }
      aborts.push(this)
    }
    abort() {
      if (this.signal.aborted) return
      this.signal.aborted = true
      for (const listener of this.signal.listeners) listener()
    }
  }
  const fetchImpl = (url, init = {}) => new Promise((resolveRequest, rejectRequest) => {
    const request = {
      url,
      method: (init.method || 'GET').toUpperCase(),
      init,
      aborted: false,
      settled: false,
      respond(data, status = 200) {
        assert.equal(request.settled, false, 'request already settled: ' + url)
        request.settled = true
        resolveRequest({ ok: status >= 200 && status < 300, status, json: async () => data })
        return flushAsync()
      },
      fail(error = new Error('network error')) {
        assert.equal(request.settled, false, 'request already settled: ' + url)
        request.settled = true
        rejectRequest(error)
        return flushAsync()
      },
    }
    if (init.signal) {
      init.signal.addEventListener('abort', () => { request.aborted = true })
    }
    requests.push(request)
  })
  const fakeSetTimeout = (handler, ms) => {
    const id = nextTimer++
    timers.set(id, { id, handler, ms, at: now + ms })
    scheduled.push(ms)
    return id
  }
  const fakeClearTimeout = (id) => { timers.delete(id) }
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
      const changed = !previous || !deps || !previous.deps || deps.length !== previous.deps.length
        || deps.some((value, position) => !Object.is(value, previous.deps[position]))
      if (changed) effects[index] = { deps, pending: effect, cleanup: previous ? previous.cleanup : null }
    },
  }
  const context = vm.createContext({
    React, h, console, fetch: fetchImpl, setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout, AbortController: FakeAbortController,
  })
  vm.runInContext(source.slice(start, end) + '\n;globalThis.__DefaultsForm = DefaultsForm', context)
  const t = translator(dict || dictionaries().zh)
  const pendingTimers = () => [...timers.values()].sort((a, b) => a.at - b.at || a.id - b.id)
  const flushEffects = () => {
    let ran = false
    for (const entry of effects) {
      if (!entry || !entry.pending) continue
      ran = true
      const pending = entry.pending
      entry.pending = null
      if (typeof entry.cleanup === 'function') {
        const cleanup = entry.cleanup
        entry.cleanup = null
        cleanup()
      }
      const cleanup = pending()
      if (typeof cleanup === 'function') entry.cleanup = cleanup
    }
    return ran
  }
  const render = (nextSession = sessionId) => {
    sessionId = nextSession
    let tree
    for (let pass = 0; pass < 8; pass += 1) {
      hookIndex = 0
      effectIndex = 0
      tree = context.__DefaultsForm({ monitorSessionId: sessionId, t })
      if (!flushEffects()) break
    }
    return tree
  }
  return {
    render,
    requests,
    timers,
    scheduled,
    aborts,
    t,
    optionsRequests: () => requests.filter(request => request.method === 'GET' && request.url.startsWith('/antigravity-monitor/options')),
    saveRequests: () => requests.filter(request => request.method === 'POST' && request.url.startsWith('/antigravity-monitor/defaults')),
    pendingTimers,
    async fireNextTimer() {
      const timer = pendingTimers()[0]
      assert.ok(timer, 'a timer is pending')
      timers.delete(timer.id)
      now = timer.at
      timer.handler()
      await flushAsync()
      return timer.ms
    },
    async advance(ms) {
      const target = now + ms
      while (true) {
        const timer = pendingTimers()[0]
        if (!timer || timer.at > target) break
        timers.delete(timer.id)
        now = timer.at
        timer.handler()
        await flushAsync()
      }
      now = target
    },
    unmount() {
      for (const entry of effects) {
        if (entry && typeof entry.cleanup === 'function') {
          const cleanup = entry.cleanup
          entry.cleanup = null
          cleanup()
        }
      }
    },
  }
}

async function openPending(harness, snapshot = pendingSnapshot()) {
  let tree = harness.render()
  one(tree, 'agm-defaults-toggle').props.onClick()
  tree = harness.render()
  const requests = harness.optionsRequests()
  assert.equal(requests.length, 1, 'opening starts one fast options request')
  await requests[0].respond(snapshot)
  return { tree: harness.render(), request: requests[0] }
}

test('DefaultsForm shows the full enabled form while probing, polls until final live, and stops polling', async () => {
  const harness = defaultsHarness()
  let tree = harness.render()
  assert.equal(byClass(tree, 'agm-defaults-form').length, 0, 'form stays unmounted until opened')
  one(tree, 'agm-defaults-toggle').props.onClick()
  tree = harness.render()
  assert.equal(harness.optionsRequests().length, 1)
  assert.equal(harness.optionsRequests()[0].url, '/antigravity-monitor/options?sessionId=s1')
  assert.equal(byClass(tree, 'agm-defaults-loading').length, 1, 'only the very first fast request may show the boot skeleton')
  assert.equal(byClass(tree, 'agm-spinner').length, 1)

  await harness.optionsRequests()[0].respond(pendingSnapshot())
  tree = harness.render()
  assert.equal(byClass(tree, 'agm-defaults-loading').length, 0, 'skeleton is replaced as soon as the pending snapshot arrives')
  assert.equal(byClass(tree, 'agm-defaults-probing').length, 1)
  assert.equal(textOf(one(tree, 'agm-defaults-probing')), harness.t('defaults.probing'))
  assert.match(textOf(one(tree, 'agm-defaults-probing')), /正在后台探测可用模型/)
  assert.equal(findAll(tree, node => hasClass(node, 'agm-note') && node.props['data-kind'] === 'warn').length, 0, 'pending is not presented as a probe failure')
  assert.equal(byClass(tree, 'agm-error').length, 0)
  let agRow = rowOf(tree, 'antigravity')
  let agSelects = selectsOf(agRow)
  assert.deepEqual(agSelects.map(select => select.props.value), ['gemini-4-neon', 'high', 'readonly'])
  for (const select of agSelects) assert.equal(select.props.disabled, false, 'pending snapshot leaves selects enabled')
  let threshold = one(tree, 'agm-threshold')
  assert.equal(threshold.props.value, '320000')
  assert.equal(threshold.props.disabled, false, 'threshold remains editable while probing')
  assert.equal(one(tree, 'agm-defaults-save').props.disabled, false, 'save remains available while probing')
  assert.deepEqual(harness.pendingTimers().map(timer => timer.ms), [500], 'pending schedules one background poll')

  await harness.fireNextTimer()
  assert.equal(harness.optionsRequests().length, 2, 'poll timer issues the next lightweight snapshot request')
  assert.equal(harness.optionsRequests()[1].url, '/antigravity-monitor/options?sessionId=s1')
  assert.deepEqual(harness.pendingTimers().map(timer => timer.ms), [8000], 'only the in-flight request timeout is armed while a poll is outstanding')
  await harness.advance(400)
  assert.equal(harness.optionsRequests().length, 2, 'no overlapping poll is started while one request is in flight')

  await harness.optionsRequests()[1].respond(liveSnapshot())
  tree = harness.render()
  assert.equal(byClass(tree, 'agm-defaults-probing').length, 0, 'final snapshot clears the background status')
  assert.equal(findAll(tree, node => hasClass(node, 'agm-note') && node.props['data-kind'] === 'warn').length, 0, 'successful live detection has no fallback warning')
  agRow = rowOf(tree, 'antigravity')
  assert.deepEqual(selectsOf(agRow).map(select => select.props.value), ['gemini-4-neon', 'medium', 'readonly'], 'clean antigravity row refreshes to live effort default')
  const codexRow = rowOf(tree, 'codex')
  assert.deepEqual(selectsOf(codexRow).map(select => select.props.value), ['live-codex', 'high', 'readonly'], 'clean codex row silently updates to the live model list')
  assert.deepEqual(optionsText(selectsOf(codexRow)[0]), ['live-codex'])
  assert.equal(harness.pendingTimers().length, 0, 'final snapshot stops polling and clears its request timeout')
  await harness.advance(20000)
  assert.equal(harness.optionsRequests().length, 2, 'no further options request is made after completion')
  harness.unmount()
})

test('polling failure keeps the pending form editable and retries; a hung first snapshot times out to an explicit retryable state', async () => {
  const harness = defaultsHarness()
  let { tree } = await openPending(harness)
  await harness.fireNextTimer()
  assert.equal(harness.optionsRequests().length, 2)
  await harness.optionsRequests()[1].fail(new Error('temporary network failure'))
  tree = harness.render()
  assert.equal(byClass(tree, 'agm-defaults-form').length, 1, 'poll failure does not unmount the already visible form')
  assert.equal(byClass(tree, 'agm-defaults-probing').length, 1, 'poll failure keeps the quiet background status')
  assert.equal(byClass(tree, 'agm-error').length, 0, 'a transient poll outage is not shown as a terminal probe failure')
  assert.equal(one(tree, 'agm-defaults-save').props.disabled, false)
  assert.deepEqual(harness.pendingTimers().map(timer => timer.ms), [500], 'first poll failure schedules a bounded retry')
  await harness.fireNextTimer()
  assert.equal(harness.optionsRequests().length, 3)
  await harness.advance(499)
  assert.equal(harness.optionsRequests().length, 3, 'retry waits for the timer and stays single-flight')
  await harness.optionsRequests()[2].respond(liveSnapshot())
  tree = harness.render()
  assert.equal(byClass(tree, 'agm-defaults-probing').length, 0)
  assert.equal(harness.pendingTimers().length, 0)
  assert.deepEqual(selectsOf(rowOf(tree, 'codex')).map(select => select.props.value), ['live-codex', 'high', 'readonly'])

  const slow = defaultsHarness()
  slow.render()
  one(slow.render(), 'agm-defaults-toggle').props.onClick()
  let slowTree = slow.render()
  assert.equal(byClass(slowTree, 'agm-defaults-loading').length, 1)
  assert.equal(byClass(slowTree, 'agm-spinner').length, 1)
  assert.deepEqual(slow.pendingTimers().map(timer => timer.ms), [8000], 'first fast request has its own timeout')
  await slow.advance(7999)
  slowTree = slow.render()
  assert.equal(byClass(slowTree, 'agm-defaults-loading').length, 1)
  await slow.advance(1)
  slowTree = slow.render()
  assert.equal(slow.optionsRequests()[0].aborted, true, 'timed-out first request is aborted')
  assert.equal(byClass(slowTree, 'agm-defaults-loading').length, 0, 'boot spinner does not spin forever')
  assert.equal(byClass(slowTree, 'agm-spinner').length, 0)
  assert.equal(byClass(slowTree, 'agm-error').length, 1)
  assert.match(textOf(one(slowTree, 'agm-error')), /模型选项加载失败/)
  assert.equal(slow.pendingTimers().length, 0, 'failed first load waits for an explicit retry instead of leaving timers armed')
  one(slowTree, 'agm-link-button').props.onClick()
  slowTree = slow.render()
  assert.equal(slow.optionsRequests().length, 2, 'retry starts a fresh first load')
  assert.equal(byClass(slowTree, 'agm-defaults-loading').length, 1)
  await slow.optionsRequests()[1].respond(pendingSnapshot())
  slowTree = slow.render()
  assert.equal(byClass(slowTree, 'agm-defaults-probing').length, 1)
  assert.equal(byClass(slowTree, 'agm-defaults-loading').length, 0)
  slow.unmount()
  assert.equal(slow.pendingTimers().length, 0)
})

test('final live data refreshes only untouched fields, while a late fallback warning appears only after probing finishes', async () => {
  const harness = defaultsHarness()
  let { tree } = await openPending(harness)
  let agRow = rowOf(tree, 'antigravity')
  selectsOf(agRow)[2].props.onChange({ target: { value: 'allow' } })
  tree = harness.render()
  agRow = rowOf(tree, 'antigravity')
  let agInputs = inputsOf(agRow)
  assert.equal(agInputs[0].props.type, 'checkbox')
  agInputs[0].props.onChange({ target: { checked: false } })
  tree = harness.render()
  agRow = rowOf(tree, 'antigravity')
  agInputs = inputsOf(agRow)
  agInputs[1].props.onChange({ target: { value: '5' } })
  agInputs[2].props.onChange({ target: { value: '3' } })
  tree = harness.render()
  one(tree, 'agm-threshold').props.onChange({ target: { value: '222222' } })
  tree = harness.render()
  assert.equal(one(tree, 'agm-defaults-probing').props.role, 'status')

  await harness.fireNextTimer()
  await harness.optionsRequests()[1].respond(liveSnapshot())
  tree = harness.render()
  assert.equal(byClass(tree, 'agm-defaults-probing').length, 0)
  agRow = rowOf(tree, 'antigravity')
  assert.deepEqual(selectsOf(agRow).map(select => select.props.value), ['gemini-4-neon', 'high', 'allow'], 'dirty row selection and permission survive the final live snapshot')
  agInputs = inputsOf(agRow)
  assert.equal(agInputs[0].props.checked, false)
  assert.equal(agInputs[1].props.value, '5')
  assert.equal(agInputs[2].props.value, '3')
  assert.equal(one(tree, 'agm-threshold').props.value, '222222')
  const codexRow = rowOf(tree, 'codex')
  assert.deepEqual(selectsOf(codexRow).map(select => select.props.value), ['live-codex', 'high', 'readonly'], 'untouched harness still refreshes to the final live defaults')
  assert.equal(harness.pendingTimers().length, 0)

  const failed = defaultsHarness()
  let opened = await openPending(failed)
  assert.equal(byClass(opened.tree, 'agm-defaults-probing').length, 1)
  await failed.fireNextTimer()
  await failed.optionsRequests()[1].respond(fallbackSnapshot())
  opened = { tree: failed.render() }
  assert.equal(byClass(opened.tree, 'agm-defaults-probing').length, 0)
  const warns = findAll(opened.tree, node => hasClass(node, 'agm-note') && node.props['data-kind'] === 'warn')
  assert.equal(warns.length, 1, 'only a completed fallback result shows the existing warning')
  assert.equal(textOf(warns[0]), failed.t('defaults.fallbackNote'))
  assert.equal(one(opened.tree, 'agm-defaults-save').props.disabled, false, 'fallback form remains usable')
  assert.equal(failed.pendingTimers().length, 0, 'terminal fallback stops polling')

  const stale = defaultsHarness()
  const staleSnapshot = fallbackSnapshot()
  staleSnapshot.pending = true
  await openPending(stale, staleSnapshot)
  const staleTree = stale.render()
  assert.equal(byClass(staleTree, 'agm-defaults-probing').length, 1)
  assert.equal(findAll(staleTree, node => hasClass(node, 'agm-note') && node.props['data-kind'] === 'warn').length, 0, 'a cached fallback shown while still pending does not raise a terminal warning')
  stale.unmount()
})

test('saving during background probing posts immediately and committed values survive a stale final response already in flight', async () => {
  const harness = defaultsHarness()
  let { tree } = await openPending(harness)
  let agRow = rowOf(tree, 'antigravity')
  selectsOf(agRow)[2].props.onChange({ target: { value: 'allow' } })
  tree = harness.render()
  agRow = rowOf(tree, 'antigravity')
  inputsOf(agRow)[0].props.onChange({ target: { checked: false } })
  tree = harness.render()
  agRow = rowOf(tree, 'antigravity')
  inputsOf(agRow)[1].props.onChange({ target: { value: '5' } })
  inputsOf(agRow)[2].props.onChange({ target: { value: '3' } })
  tree = harness.render()
  one(tree, 'agm-threshold').props.onChange({ target: { value: '123456' } })
  tree = harness.render()

  await harness.fireNextTimer()
  assert.equal(harness.optionsRequests().length, 2, 'a final snapshot request is now in flight')
  tree = harness.render()
  const savePromise = one(tree, 'agm-defaults-form').props.onSubmit({ preventDefault() {} })
  tree = harness.render()
  assert.equal(harness.optionsRequests().length, 2, 'saving neither starts nor waits for another options probe')
  assert.equal(harness.saveRequests().length, 1, 'save POST is issued while the background final snapshot is still unresolved')
  assert.equal(harness.saveRequests()[0].url, '/antigravity-monitor/defaults?sessionId=s1')
  const posted = JSON.parse(harness.saveRequests()[0].init.body)
  assert.equal(posted.autoCompactThresholdTokens, 123456)
  assert.deepEqual(posted.harnesses.antigravity, {
    model: 'gemini-4-neon', effort: 'high', permission: 'allow', allowSubagents: false, maxDepth: 5, maxConcurrent: 3,
  })
  assert.equal(one(tree, 'agm-defaults-save').props.disabled, true, 'only the active save disables the save button')
  assert.equal(textOf(one(tree, 'agm-defaults-save')), harness.t('defaults.saving'))
  const saveResponse = {
    ok: true,
    pending: true,
    defaults: {
      antigravity: { model: 'gemini-4-neon', effort: 'high', source: 'saved', permission: 'allow', allowSubagents: false, maxDepth: 5, maxConcurrent: 3 },
      codex: { model: 'deepseek-v4.1-flash', effort: 'high', source: 'saved', permission: 'readonly', allowSubagents: true, maxDepth: 1, maxConcurrent: 4 },
    },
    autoCompactThresholdTokens: 123456,
  }
  await harness.saveRequests()[0].respond(saveResponse)
  await savePromise
  tree = harness.render()
  assert.equal(byClass(tree, 'agm-defaults-probing').length, 1, 'a save response does not end background probing')
  assert.equal(one(tree, 'agm-defaults-save').props.disabled, false)
  assert.equal(textOf(one(tree, 'agm-defaults-save')), harness.t('defaults.save'))
  let notices = findAll(one(tree, 'agm-defaults-actions'), node => node.props && node.props['data-kind'] === 'saved')
  assert.equal(notices.length, 1)
  assert.equal(textOf(notices[0]), harness.t('defaults.saved'))
  assert.equal(one(tree, 'agm-threshold').props.value, '123456')
  assert.deepEqual(selectsOf(rowOf(tree, 'antigravity')).map(select => select.props.value), ['gemini-4-neon', 'high', 'allow'])

  const staleFinal = liveSnapshot()
  await harness.optionsRequests()[1].respond(staleFinal)
  tree = harness.render()
  assert.equal(byClass(tree, 'agm-defaults-probing').length, 0)
  assert.equal(one(tree, 'agm-threshold').props.value, '123456', 'stale final cannot roll back the just-saved threshold')
  assert.deepEqual(selectsOf(rowOf(tree, 'antigravity')).map(select => select.props.value), ['gemini-4-neon', 'high', 'allow'], 'stale final cannot roll back just-saved model/effort/permission')
  agRow = rowOf(tree, 'antigravity')
  assert.equal(inputsOf(agRow)[0].props.checked, false)
  assert.equal(inputsOf(agRow)[1].props.value, '5')
  assert.equal(inputsOf(agRow)[2].props.value, '3')
  notices = findAll(one(tree, 'agm-defaults-actions'), node => node.props && node.props['data-kind'] === 'saved')
  assert.equal(notices.length, 1, 'saved notice survives the stale final')
  assert.equal(textOf(notices[0]), harness.t('defaults.saved'))
  assert.deepEqual(harness.pendingTimers().map(timer => timer.ms), [0], 'a stale final triggers one immediate fresh reconciliation snapshot')
  await harness.fireNextTimer()
  assert.equal(harness.optionsRequests().length, 3)
  await harness.optionsRequests()[2].respond(savedLiveSnapshot())
  tree = harness.render()
  assert.equal(byClass(tree, 'agm-defaults-probing').length, 0)
  assert.equal(one(tree, 'agm-threshold').props.value, '123456')
  assert.deepEqual(selectsOf(rowOf(tree, 'antigravity')).map(select => select.props.value), ['gemini-4-neon', 'high', 'allow'])
  agRow = rowOf(tree, 'antigravity')
  assert.equal(inputsOf(agRow)[0].props.checked, false)
  assert.equal(inputsOf(agRow)[1].props.value, '5')
  assert.equal(inputsOf(agRow)[2].props.value, '3')
  assert.deepEqual(selectsOf(rowOf(tree, 'codex')).map(select => select.props.value), ['live-codex', 'high', 'readonly'], 'fresh reconciliation resolves the untouched harness against final live options')
  assert.equal(harness.pendingTimers().length, 0)
  harness.unmount()
})

test('final arriving mid-save cannot overwrite edits, and a failed save keeps dirty edits protected from later live data', async () => {
  const harness = defaultsHarness()
  let { tree } = await openPending(harness)
  let agRow = rowOf(tree, 'antigravity')
  selectsOf(agRow)[2].props.onChange({ target: { value: 'allow' } })
  one(harness.render(), 'agm-threshold').props.onChange({ target: { value: '222222' } })
  tree = harness.render()
  const savePromise = one(tree, 'agm-defaults-form').props.onSubmit({ preventDefault() {} })
  tree = harness.render()
  assert.equal(byClass(tree, 'agm-defaults-form').length, 1)
  assert.equal(selectsOf(rowOf(tree, 'antigravity'))[2].props.disabled, true, 'inputs are locked only while the POST is active')
  await harness.fireNextTimer()
  await harness.optionsRequests()[1].respond(liveSnapshot())
  tree = harness.render()
  assert.equal(byClass(tree, 'agm-defaults-probing').length, 0)
  assert.equal(one(tree, 'agm-defaults-save').props.disabled, true, 'background completion does not unlock the form before save settles')
  assert.equal(one(tree, 'agm-threshold').props.value, '222222', 'final arriving mid-save cannot overwrite the pending edit')
  assert.equal(selectsOf(rowOf(tree, 'antigravity'))[2].props.value, 'allow')
  const savedData = liveSnapshot()
  savedData.autoCompactThresholdTokens = 222222
  savedData.defaults.antigravity = { model: 'gemini-4-neon', effort: 'high', source: 'saved', permission: 'allow', allowSubagents: true, maxDepth: 1, maxConcurrent: 4 }
  await harness.saveRequests()[0].respond(savedData)
  await savePromise
  tree = harness.render()
  assert.equal(one(tree, 'agm-defaults-save').props.disabled, false)
  assert.equal(one(tree, 'agm-threshold').props.value, '222222')
  assert.deepEqual(selectsOf(rowOf(tree, 'antigravity')).map(select => select.props.value), ['gemini-4-neon', 'high', 'allow'])
  const notices = findAll(one(tree, 'agm-defaults-actions'), node => node.props && node.props['data-kind'] === 'saved')
  assert.equal(notices.length, 1)
  assert.equal(textOf(notices[0]), harness.t('defaults.saved'))
  assert.equal(harness.pendingTimers().length, 0)

  const failed = defaultsHarness()
  let opened = await openPending(failed)
  let failedRow = rowOf(opened.tree, 'antigravity')
  selectsOf(failedRow)[2].props.onChange({ target: { value: 'allow' } })
  one(failed.render(), 'agm-threshold').props.onChange({ target: { value: '111111' } })
  let failedTree = failed.render()
  const failedSave = one(failedTree, 'agm-defaults-form').props.onSubmit({ preventDefault() {} })
  failedTree = failed.render()
  await failed.saveRequests()[0].respond({ error: 'saveFailed' }, 500)
  await failedSave
  failedTree = failed.render()
  assert.equal(byClass(failedTree, 'agm-error').length, 1)
  assert.match(textOf(one(failedTree, 'agm-error')), /保存失败/)
  assert.equal(one(failedTree, 'agm-threshold').props.value, '111111')
  assert.deepEqual(selectsOf(rowOf(failedTree, 'antigravity')).map(select => select.props.value), ['gemini-4-neon', 'high', 'allow'])
  await failed.fireNextTimer()
  await failed.optionsRequests()[1].respond(liveSnapshot())
  failedTree = failed.render()
  assert.equal(one(failedTree, 'agm-threshold').props.value, '111111', 'failed-save edits remain dirty after final live data arrives')
  assert.deepEqual(selectsOf(rowOf(failedTree, 'antigravity')).map(select => select.props.value), ['gemini-4-neon', 'high', 'allow'])
  assert.deepEqual(selectsOf(rowOf(failedTree, 'codex')).map(select => select.props.value), ['live-codex', 'high', 'readonly'], 'clean fields still refresh after a failed save on another field')
  assert.equal(failed.pendingTimers().length, 0)
  failed.unmount()
  harness.unmount()
})

test('close, unmount and session switches cancel poll timers and in-flight requests and ignore stale responses', async () => {
  const harness = defaultsHarness()
  let tree = harness.render('s1')
  one(tree, 'agm-defaults-toggle').props.onClick()
  tree = harness.render('s1')
  assert.equal(harness.optionsRequests().length, 1)
  const first = harness.optionsRequests()[0]
  one(tree, 'agm-defaults-toggle').props.onClick()
  tree = harness.render('s1')
  assert.equal(byClass(tree, 'agm-defaults-form').length, 0, 'closing hides the form')
  assert.equal(first.aborted, true, 'closing aborts the in-flight options request')
  assert.equal(harness.pendingTimers().length, 0)
  await first.respond(liveSnapshot())
  tree = harness.render('s1')
  assert.equal(byClass(tree, 'agm-defaults-form').length, 0, 'late response after close cannot reopen or populate the hidden form')
  assert.equal(harness.pendingTimers().length, 0, 'late response after close cannot schedule polling')

  one(tree, 'agm-defaults-toggle').props.onClick()
  tree = harness.render('s1')
  assert.equal(harness.optionsRequests().length, 2, 'reopening starts a fresh request')
  await harness.optionsRequests()[1].respond(pendingSnapshot())
  tree = harness.render('s1')
  assert.equal(byClass(tree, 'agm-defaults-probing').length, 1)
  assert.deepEqual(harness.pendingTimers().map(timer => timer.ms), [500])
  await harness.fireNextTimer()
  assert.equal(harness.optionsRequests().length, 3)
  const inFlight = harness.optionsRequests()[2]
  tree = harness.render('s1')
  one(tree, 'agm-defaults-toggle').props.onClick()
  assert.equal(inFlight.aborted, true)
  assert.equal(harness.pendingTimers().length, 0, 'closing clears both the poll timer and the in-flight request timeout')
  await inFlight.respond(liveSnapshot())
  assert.equal(harness.pendingTimers().length, 0)

  one(harness.render('s1'), 'agm-defaults-toggle').props.onClick()
  tree = harness.render('s1')
  assert.equal(harness.optionsRequests().length, 4)
  await harness.optionsRequests()[3].respond(pendingSnapshot())
  harness.render('s1')
  assert.equal(harness.pendingTimers().length, 1)
  await harness.fireNextTimer()
  assert.equal(harness.optionsRequests().length, 5)
  const oldSessionRequest = harness.optionsRequests()[4]
  assert.equal(oldSessionRequest.url, '/antigravity-monitor/options?sessionId=s1')

  tree = harness.render('s2')
  assert.equal(byClass(tree, 'agm-defaults-loading').length, 1, 'switching session resets to the new session boot state')
  assert.equal(oldSessionRequest.aborted, true, 'switching session aborts the old in-flight request')
  assert.equal(harness.pendingTimers().length, 1, 'old session poll timer is cancelled; only the new request timeout remains')
  assert.equal(harness.pendingTimers()[0].ms, 8000)
  assert.equal(harness.optionsRequests().length, 6)
  const newSessionRequest = harness.optionsRequests()[5]
  assert.equal(newSessionRequest.url, '/antigravity-monitor/options?sessionId=s2')
  const s1Late = liveSnapshot()
  s1Late.autoCompactThresholdTokens = 111111
  await oldSessionRequest.respond(s1Late)
  tree = harness.render('s2')
  assert.equal(byClass(tree, 'agm-defaults-loading').length, 1, 'late s1 response is ignored while s2 is still loading')
  assert.equal(byClass(tree, 'agm-threshold').length, 0, 'late s1 data never populates the s2 form')
  assert.equal(harness.pendingTimers().length, 1)
  assert.equal(harness.pendingTimers()[0].ms, 8000, 'late s1 response does not schedule any extra timer')

  const s2Data = pendingSnapshot({ autoCompactThresholdTokens: 777777 })
  s2Data.defaults.codex.model = 's2-codex-placeholder'
  await newSessionRequest.respond(s2Data)
  tree = harness.render('s2')
  assert.equal(byClass(tree, 'agm-defaults-probing').length, 1)
  assert.equal(one(tree, 'agm-threshold').props.value, '777777', 'only the s2 snapshot populates s2')
  assert.equal(selectsOf(rowOf(tree, 'codex'))[0].props.value, 's2-codex-placeholder')
  assert.deepEqual(harness.pendingTimers().map(timer => timer.ms), [500])
  await harness.fireNextTimer()
  assert.equal(harness.optionsRequests().length, 7)
  assert.equal(harness.optionsRequests()[6].url, '/antigravity-monitor/options?sessionId=s2')
  const lastRequest = harness.optionsRequests()[6]
  harness.unmount()
  assert.equal(lastRequest.aborted, true, 'unmount aborts the in-flight poll request')
  assert.equal(harness.pendingTimers().length, 0, 'unmount clears all timers')
  await lastRequest.respond(liveSnapshot())
  assert.equal(harness.pendingTimers().length, 0, 'late response after unmount cannot schedule timers')
})
