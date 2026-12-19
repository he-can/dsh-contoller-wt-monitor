import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

const rootDir = path.join(import.meta.dirname, '..')
const source = fs.readFileSync(path.join(rootDir, 'client.js'), 'utf8')
const localeZh = JSON.parse(fs.readFileSync(path.join(rootDir, 'locale', 'zh.json'), 'utf8'))
const localeEn = JSON.parse(fs.readFileSync(path.join(rootDir, 'locale', 'en.json'), 'utf8'))

const flush = async () => {
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))
}

function clientDictionaries() {
  const zhStart = source.indexOf('const zh = {')
  const enStart = source.indexOf('const en = {')
  const cssStart = source.indexOf('const CSS = `')
  assert.ok(zhStart >= 0 && enStart > zhStart && cssStart > enStart, 'client dictionaries found')
  const context = vm.createContext({})
  const zh = vm.runInContext(source.slice(zhStart, enStart) + '\n;zh', context)
  const en = vm.runInContext(source.slice(enStart, cssStart) + '\n;en', context)
  return { zh, en }
}

function translate(dict) {
  return (key, vars) => {
    const template = Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : key
    return String(template).replace(/\{(\w+)\}/g, (match, name) => (
      vars && Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match
    ))
  }
}

function clientCssText() {
  const cssStart = source.indexOf('const CSS = `')
  const cssEnd = source.indexOf('`', cssStart + 13)
  assert.ok(cssStart >= 0 && cssEnd > cssStart, 'CSS template found')
  return source.slice(cssStart + 13, cssEnd)
}

function cssRuleDeclarations(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`))
  assert.ok(match, `CSS rule ${selector} found`)
  const declarations = {}
  for (const part of match[1].split(';')) {
    const colon = part.indexOf(':')
    if (colon < 0) continue
    declarations[part.slice(0, colon).trim()] = part.slice(colon + 1).trim()
  }
  return declarations
}

/**
 * Recursive functional-component React test harness so RunCard and its child
 * components (InteractionPanel, PendingInteraction, ApprovalInteraction,
 * QuestionInteraction, InteractionRecord, StepItem) mount with isolated hook state.
 */
function mountedRunCardHarness(fetchImpl = async () => { throw new Error('unexpected fetch') }) {
  const start = source.indexOf('    const DEFAULTS_ERROR_CODES = [')
  const end = source.indexOf('    function DefaultsForm(', start)
  assert.ok(start >= 0 && end > start, 'RunCard slice found')

  const h = (type, props, ...children) => ({
    type,
    props: props || {},
    children: children.flat(Infinity).filter(item => item !== null && item !== undefined && item !== false),
  })

  const instances = new Map()
  let currentId = ''
  let hookIndex = 0
  let effectIndex = 0
  let pendingEffects = []

  const getInstance = (id) => {
    let inst = instances.get(id)
    if (!inst) {
      inst = { states: [], refs: [], effects: [] }
      instances.set(id, inst)
    }
    return inst
  }

  const React = {
    createElement: h,
    useState(initial) {
      const inst = getInstance(currentId)
      const index = hookIndex++
      if (!(index in inst.states)) {
        inst.states[index] = typeof initial === 'function' ? initial() : initial
      }
      return [inst.states[index], (value) => {
        inst.states[index] = typeof value === 'function' ? value(inst.states[index]) : value
      }]
    },
    useRef(initial) {
      const inst = getInstance(currentId)
      const index = hookIndex++
      if (!(index in inst.refs)) inst.refs[index] = { current: initial }
      return inst.refs[index]
    },
    useEffect(effect, deps) {
      const inst = getInstance(currentId)
      const index = effectIndex++
      const prev = inst.effects[index]
      if (!prev || !deps || !prev.deps || deps.length !== prev.deps.length
        || deps.some((val, pos) => !Object.is(val, prev.deps[pos]))) {
        inst.effects[index] = { deps, cleanup: prev ? prev.cleanup : null }
        pendingEffects.push({ inst, index, effect })
      }
    },
  }

  const context = vm.createContext({ React, h, console, fetch: fetchImpl })
  vm.runInContext(source.slice(start, end) + '\n;globalThis.__RunCard = RunCard', context)

  const mountNode = (node, pathKey, activeIds) => {
    if (node === null || node === undefined || typeof node === 'boolean') return null
    if (typeof node === 'string' || typeof node === 'number') return node
    if (Array.isArray(node)) {
      return node.map((child, idx) => mountNode(child, `${pathKey}[${idx}]`, activeIds))
    }
    if (typeof node.type === 'function') {
      const keyPart = node.props && node.props.key !== undefined ? String(node.props.key) : pathKey
      const id = `${node.type.name || 'fn'}:${pathKey}:${keyPart}`
      activeIds.add(id)
      const prevId = currentId
      const prevHook = hookIndex
      const prevEffect = effectIndex
      currentId = id
      hookIndex = 0
      effectIndex = 0
      const rendered = node.type({ ...(node.props || {}), children: node.children })
      currentId = prevId
      hookIndex = prevHook
      effectIndex = prevEffect
      return mountNode(rendered, id, activeIds)
    }
    const mountedChildren = (node.children || []).map((child, idx) => {
      const childKey = child && typeof child === 'object' && child.props && child.props.key !== undefined
        ? String(child.props.key)
        : String(idx)
      return mountNode(child, `${pathKey}.${childKey}`, activeIds)
    })
    return { ...node, children: mountedChildren }
  }

  const render = (run, t, monitorSessionId = 'session-9') => {
    pendingEffects = []
    const activeIds = new Set()
    const tree = mountNode(h(context.__RunCard, { run, t, monitorSessionId }), 'root', activeIds)
    for (const id of [...instances.keys()]) {
      if (!activeIds.has(id)) {
        const gone = instances.get(id)
        for (const eff of gone.effects) {
          if (eff && typeof eff.cleanup === 'function') eff.cleanup()
        }
        instances.delete(id)
      }
    }
    for (const item of pendingEffects) {
      const prevCleanup = item.inst.effects[item.index]?.cleanup
      if (typeof prevCleanup === 'function') prevCleanup()
      const cleanup = item.effect()
      if (typeof cleanup === 'function') item.inst.effects[item.index].cleanup = cleanup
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

  const byClass = (tree, cls) => findAll(tree, n => n.props && typeof n.props.className === 'string' && n.props.className.split(/\s+/).includes(cls))
  const textOf = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(textOf).join('')
    if (typeof node === 'object') return textOf(node.children || [])
    return ''
  }

  return { render, findAll, byClass, textOf }
}

function makeApprovalRequest(overrides = {}) {
  return {
    requestId: 'req-app-1',
    runId: 'run-1',
    harness: 'codex',
    kind: 'commandApproval',
    type: 'approval',
    title: 'Run shell command',
    summary: 'Command: npm test\nCwd: C:\\repo',
    details: { command: 'npm test', reason: 'Verify tests before continuing', extraFlag: true },
    options: [
      { id: 'accept', label: 'Approve once', kind: 'allow' },
      { id: 'acceptForSession', label: 'Approve for this session', kind: 'allowSession' },
      { id: 'decline', label: 'Decline', kind: 'deny' },
      { id: 'cancel', label: 'Cancel', kind: 'cancel' },
    ],
    questions: [],
    status: 'pending',
    requestedAt: 1700000000000,
    resolvedAt: null,
    reason: '',
    decision: null,
    ...overrides,
  }
}

function makeQuestionRequest(overrides = {}) {
  return {
    requestId: 'req-q-1',
    runId: 'run-1',
    harness: 'codex',
    kind: 'userInput',
    type: 'question',
    title: 'Codex needs your input',
    summary: 'Answer two configuration questions',
    details: null,
    options: [],
    questions: [
      {
        id: 'env',
        header: 'Environment',
        question: 'Which environment should be targeted?',
        options: [
          { label: 'staging', description: 'Deploy to staging cluster' },
          { label: 'production', description: 'Deploy to live production' },
        ],
        isOther: true,
        isSecret: false,
      },
      {
        id: 'token',
        header: 'API Token',
        question: 'Provide the deployment token',
        options: [],
        isOther: false,
        isSecret: true,
      },
    ],
    status: 'pending',
    requestedAt: 1700000001000,
    resolvedAt: null,
    reason: '',
    decision: null,
    ...overrides,
  }
}

function baseRun(overrides = {}) {
  return {
    key: 'launch:run-1',
    runId: 'run-1',
    launchId: 'launch-1',
    harness: 'codex',
    shortId: 'run1',
    status: 'running',
    cancellable: true,
    title: 'Execute task',
    summary: 'Working on task',
    steps: [],
    tokens: { input: 10, cacheRead: 0, output: 5, total: 15 },
    ...overrides,
  }
}

test('pending approval auto-expands, shows badge & collapsed summary, posts exact payload once, and handles retry', async () => {
  const { zh, en } = clientDictionaries()
  const tZh = translate(zh)
  const tEn = translate(en)

  const calls = []
  let resolveSecond
  let mode = 'success'
  const fetchImpl = (url, init) => {
    calls.push({ url, init })
    if (mode === 'pending') {
      return new Promise(resolve => { resolveSecond = resolve })
    }
    if (mode === 'invalidDecision') {
      return Promise.resolve({ ok: false, status: 400, json: async () => ({ error: 'invalidDecision' }) })
    }
    if (mode === 'network') {
      return Promise.reject(new Error('ECONNRESET'))
    }
    const body = JSON.parse(init.body)
    return Promise.resolve({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        request: makeApprovalRequest({
          status: 'answered',
          resolvedAt: 1700000005000,
          decision: body.decision,
        }),
      }),
    })
  }

  const h = mountedRunCardHarness(fetchImpl)
  // Start with a done run (collapsed), then introduce a pending approval: card must auto-expand!
  const doneNoReq = baseRun({ status: 'done', requests: [] })
  let tree = h.render(doneNoReq, tZh, 'sess-42')
  assert.equal(h.byClass(tree, 'agm-card-head')[0].props['aria-expanded'], false)
  assert.equal(calls.length, 0, 'mounting never triggers fetch')

  const customApp = makeApprovalRequest({
    title: 'Vendor Custom Title',
    options: [
      { id: 'allow_once_id', label: 'Allow once', kind: 'allow_once' },
      { id: 'allow_always_id', label: 'Allow always', kind: 'allow_always' },
      { id: 'vendor_custom_id', label: 'Vendor Custom Option', kind: 'custom' },
      { id: '__cancel__1', label: 'Cancel', kind: 'cancel' },
    ],
  })
  const runWithPending = baseRun({ status: 'done', requests: [customApp] })
  tree = h.render(runWithPending, tZh, 'sess-42')
  assert.equal(calls.length, 0, 'rendering pending never triggers fetch')

  const head = h.byClass(tree, 'agm-card-head')[0]
  assert.equal(head.props['aria-expanded'], true, 'pending request auto-expands previously collapsed card')
  const badge = h.byClass(tree, 'agm-awaiting')[0]
  assert.ok(badge)
  assert.equal(badge.props['data-kind'], 'approval')
  assert.equal(h.textOf(badge), '等待审批')
  assert.equal(h.byClass(tree, 'agm-status').length, 1, 'original status pill preserved')

  // Summary, readable details (without JSON.stringify), and options rendered safely
  const summaryNode = h.byClass(tree, 'agm-interaction-summary')[0]
  assert.match(h.textOf(summaryNode), /Command: npm test/)
  const detailText = h.textOf(h.byClass(tree, 'agm-interaction-details')[0])
  assert.match(detailText, /Verify tests before continuing/)
  assert.equal(detailText.includes('{"command"'), false)
  assert.match(h.textOf(tree), /Vendor Custom Title/)

  const buttons = h.byClass(tree, 'agm-choice-btn')
  assert.deepEqual(buttons.map(b => h.textOf(b)), ['允许一次', '始终允许', 'Vendor Custom Option', '取消'])
  assert.equal(buttons[0].props['data-tone'], 'allow')
  assert.equal(buttons[3].props['data-tone'], 'cancel')

  // User manually collapses card: allowed, and collapsed header shows awaiting badge + pending head summary
  head.props.onClick()
  tree = h.render(runWithPending, tZh, 'sess-42')
  assert.equal(h.byClass(tree, 'agm-card-head')[0].props['aria-expanded'], false)
  const collapsedHeadSummary = h.byClass(tree, 'agm-head-summary')[0]
  assert.equal(collapsedHeadSummary.props['data-kind'], 'pending')
  assert.equal(collapsedHeadSummary.props['data-tone'], 'warn')
  assert.equal(h.textOf(collapsedHeadSummary), '等待审批：Vendor Custom Title')

  // Expand back and test failure -> retry -> double-click guard -> success
  h.byClass(tree, 'agm-card-head')[0].props.onClick()
  tree = h.render(runWithPending, tZh, 'sess-42')

  mode = 'invalidDecision'
  h.byClass(tree, 'agm-choice-btn')[1].props.onClick()
  await flush()
  tree = h.render(runWithPending, tZh, 'sess-42')
  assert.equal(h.byClass(tree, 'agm-delivered').length, 0, 'failure must not show delivered')
  assert.equal(h.textOf(h.byClass(tree, 'agm-error')[0]), zh['answer.error.invalidDecision'])
  assert.equal(h.byClass(tree, 'agm-choice-btn')[1].props.disabled, false, 'buttons remain retryable')

  mode = 'network'
  h.byClass(tree, 'agm-choice-btn')[2].props.onClick()
  await flush()
  tree = h.render(runWithPending, tZh, 'sess-42')
  assert.equal(h.textOf(h.byClass(tree, 'agm-error')[0]), zh['answer.error.network'])

  // In-flight double click protection on non-first option (allow_always_id)
  mode = 'pending'
  const secondBtn = h.byClass(tree, 'agm-choice-btn')[1]
  secondBtn.props.onClick()
  secondBtn.props.onClick()
  tree = h.render(runWithPending, tZh, 'sess-42')
  assert.equal(calls.length, 3, 'rapid double click fires only one POST')
  assert.ok(h.byClass(tree, 'agm-choice-btn').every(b => b.props.disabled === true), 'all buttons disabled while submitting')
  assert.equal(h.textOf(h.byClass(tree, 'agm-choice-btn')[1]), zh['interaction.submitting'])

  // Inspect exact POST payload
  const lastCall = calls.at(-1)
  assert.equal(lastCall.url, '/antigravity-monitor/answer')
  assert.equal(lastCall.init.method, 'POST')
  assert.equal(lastCall.init.credentials, 'same-origin')
  assert.equal(lastCall.init.headers['content-type'], 'application/json')
  assert.deepEqual(JSON.parse(lastCall.init.body), {
    sessionId: 'sess-42',
    runId: 'run-1',
    requestId: 'req-app-1',
    decision: { choice: 'allow_always_id' },
  })

  // Resolve 200 OK: immediately shows delivered and answered record before poll updates
  resolveSecond({
    ok: true,
    status: 200,
    json: async () => ({
      ok: true,
      request: { ...customApp, status: 'answered', resolvedAt: 1700000010000, decision: { choice: 'allow_always_id' } },
    }),
  })
  await flush()
  tree = h.render(runWithPending, tZh, 'sess-42')
  assert.equal(h.byClass(tree, 'agm-choice-btn').length, 0, 'form unmounts immediately on delivery')
  assert.equal(h.byClass(tree, 'agm-awaiting').length, 0)
  assert.equal(h.textOf(h.byClass(tree, 'agm-delivered')[0]), zh['interaction.delivered'])
  assert.match(h.textOf(h.byClass(tree, 'agm-history-item')[0]), /已选：始终允许/)

  // Next poll arrives with status: 'answered' -> smoothly remains history, no duplicate POST
  const afterPoll = baseRun({
    status: 'done',
    requests: [{ ...customApp, status: 'answered', resolvedAt: 1700000010000, decision: { choice: 'allow_always_id' } }],
  })
  tree = h.render(afterPoll, tZh, 'sess-42')
  assert.equal(h.byClass(tree, 'agm-choice-btn').length, 0)
  assert.equal(h.byClass(tree, 'agm-history-item').length, 1)
  assert.equal(calls.length, 3)

  // English rendering check
  const hEn = mountedRunCardHarness()
  const enTree = hEn.render(baseRun({ status: 'running', requests: [makeApprovalRequest()] }), tEn, 's1')
  assert.equal(hEn.textOf(hEn.byClass(enTree, 'agm-awaiting')[0]), 'Awaiting approval')
  assert.deepEqual(
    hEn.byClass(enTree, 'agm-choice-btn').map(b => hEn.textOf(b)),
    ['Approve once', 'Approve for this session', 'Decline', 'Cancel'],
  )
})

test('pending question validates multi-question inputs, handles options/isOther/isSecret, retries, and never leaks secrets', async () => {
  const { zh, en } = clientDictionaries()
  const tZh = translate(zh)
  const tEn = translate(en)

  const calls = []
  let failOnce = true
  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    if (failOnce) {
      failOnce = false
      return { ok: false, status: 500, json: async () => ({ error: 'answerFailed' }) }
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        request: makeQuestionRequest({
          status: 'answered',
          resolvedAt: 1700000020000,
          decision: { answers: { env: ['custom-cluster'], token: ['[REDACTED]'] } },
        }),
      }),
    }
  }

  const h = mountedRunCardHarness(fetchImpl)
  const qReq = makeQuestionRequest()
  const run = baseRun({ status: 'running', requests: [qReq] })

  let tree = h.render(run, tZh, 'sess-q')
  assert.equal(h.textOf(h.byClass(tree, 'agm-awaiting')[0]), '等待回答')
  assert.equal(h.byClass(tree, 'agm-q-option').length, 2)
  assert.match(h.textOf(h.byClass(tree, 'agm-q-option')[0]), /Deploy to staging cluster/)

  // Secret field must be password input
  const secretInput = h.findAll(tree, n => n.type === 'input' && n.props.type === 'password')
  assert.equal(secretInput.length, 1, 'isSecret renders password input')

  // Submitting empty form triggers per-question validation without calling fetch
  h.byClass(tree, 'agm-q-form')[0].props.onSubmit({ preventDefault() {} })
  await flush()
  tree = h.render(run, tZh, 'sess-q')
  assert.equal(calls.length, 0, 'validation failure does not call fetch')
  assert.equal(h.byClass(tree, 'agm-error').length, 2, 'each missing question shows validation error')

  // Select option, then type in isOther (clears option selection), then select option back (clears custom), then type custom again
  h.byClass(tree, 'agm-q-option')[0].props.onClick()
  tree = h.render(run, tZh, 'sess-q')
  assert.equal(h.byClass(tree, 'agm-q-option')[0].props['aria-pressed'], true)

  const otherInput = h.findAll(tree, n => n.type === 'input' && n.props.type === 'text')[0]
  otherInput.props.onChange({ target: { value: '  custom-cluster  ' } })
  tree = h.render(run, tZh, 'sess-q')
  assert.equal(h.byClass(tree, 'agm-q-option')[0].props['aria-pressed'], false, 'typing custom clears option selection')

  // Fill secret with spaces only -> still fails validation
  h.findAll(tree, n => n.type === 'input' && n.props.type === 'password')[0].props.onChange({ target: { value: '   ' } })
  tree = h.render(run, tZh, 'sess-q')
  h.byClass(tree, 'agm-q-form')[0].props.onSubmit({ preventDefault() {} })
  await flush()
  tree = h.render(run, tZh, 'sess-q')
  assert.equal(calls.length, 0, 'whitespace-only secret fails validation')

  // Fill valid secret and submit -> first attempt fails -> retains input for retry
  const SECRET = 'super-secret-token-999'
  h.findAll(tree, n => n.type === 'input' && n.props.type === 'password')[0].props.onChange({ target: { value: SECRET } })
  tree = h.render(run, tZh, 'sess-q')
  h.byClass(tree, 'agm-q-form')[0].props.onSubmit({ preventDefault() {} })
  await flush()
  tree = h.render(run, tZh, 'sess-q')
  assert.equal(calls.length, 1)
  assert.equal(h.textOf(h.byClass(tree, 'agm-error')[0]), zh['answer.error.answerFailed'])
  assert.equal(
    h.findAll(tree, n => n.type === 'input' && n.props.type === 'password')[0].props.value,
    SECRET,
    'failed submit keeps secret in input for retry',
  )
  assert.equal(h.textOf(tree).includes(SECRET), false, 'secret plaintext never appears in DOM text')

  // Retry succeeds -> clears secret, displays delivered + redacted history
  h.byClass(tree, 'agm-q-form')[0].props.onSubmit({ preventDefault() {} })
  await flush()
  tree = h.render(run, tZh, 'sess-q')
  assert.equal(calls.length, 2)
  assert.deepEqual(JSON.parse(calls[1].init.body), {
    sessionId: 'sess-q',
    runId: 'run-1',
    requestId: 'req-q-1',
    decision: { answers: { env: ['custom-cluster'], token: [SECRET] } },
  })
  assert.equal(h.textOf(h.byClass(tree, 'agm-delivered')[0]), zh['interaction.delivered'])
  assert.equal(h.textOf(tree).includes(SECRET), false, 'secret plaintext never rendered in history')
  assert.match(h.textOf(h.byClass(tree, 'agm-history-item')[0]), /已隐藏（敏感答案）/)

  // Also test secret isOther + free-text textarea in English
  const freeQ = makeQuestionRequest({
    requestId: 'req-q-2',
    questions: [
      { id: 'notes', header: '', question: 'Additional notes', options: [], isOther: false, isSecret: false },
      {
        id: 'pin',
        header: 'PIN',
        question: 'Select or enter custom PIN',
        options: [{ label: 'default', description: '' }],
        isOther: true,
        isSecret: true,
      },
    ],
  })
  const hEn = mountedRunCardHarness()
  const enTree = hEn.render(baseRun({ requests: [freeQ] }), tEn, 's1')
  assert.equal(hEn.textOf(hEn.byClass(enTree, 'agm-awaiting')[0]), 'Awaiting answer')
  assert.equal(hEn.findAll(enTree, n => n.type === 'textarea').length, 1, 'non-secret free text uses textarea')
  assert.equal(hEn.findAll(enTree, n => n.type === 'input' && n.props.type === 'password').length, 1, 'isOther + isSecret uses password input')
})

test('terminal history renders mixed states, persists across remount via state, and prevents auto-collapse while pending', () => {
  const { zh, en } = clientDictionaries()
  const tZh = translate(zh)
  const tEn = translate(en)

  const historyRequests = [
    makeApprovalRequest({
      requestId: 'h-1',
      title: 'ACP permission',
      options: [
        { id: 'allow', label: 'Allow', kind: 'allow_once' },
        { id: '__cancel__1', label: 'Cancel', kind: 'cancel' },
      ],
      status: 'answered',
      resolvedAt: 1700000002000,
      decision: { choice: '__cancel__1' },
    }),
    makeApprovalRequest({
      requestId: 'h-2',
      title: 'Unknown choice fallback',
      options: [{ id: 'a', label: 'A', kind: 'allow' }],
      status: 'answered',
      resolvedAt: 1700000003000,
      decision: { choice: 'fallback-choice-id' },
    }),
    makeQuestionRequest({
      requestId: 'h-3',
      status: 'answered',
      resolvedAt: 1700000004000,
      decision: { answers: { env: ['staging'], token: ['[REDACTED]'] } },
    }),
    makeApprovalRequest({
      requestId: 'h-4',
      title: 'Expired check',
      status: 'expired',
      resolvedAt: 1700000005000,
      reason: 'timeout',
    }),
    makeApprovalRequest({
      requestId: 'h-5',
      title: 'Cancelled check',
      status: 'cancelled',
      resolvedAt: 1700000006000,
      reason: 'shutdown',
    }),
  ]

  // Fresh RunCard instance (simulating reopening panel) renders all terminal records from /state
  const h1 = mountedRunCardHarness()
  const runDone = baseRun({ status: 'done', requests: historyRequests })
  let tree = h1.render(runDone, tZh, 's1')
  h1.byClass(tree, 'agm-card-head')[0].props.onClick()
  tree = h1.render(runDone, tZh, 's1')
  const items = h1.byClass(tree, 'agm-history-item')
  assert.equal(items.length, 5)
  assert.match(h1.textOf(items[0]), /已回答/)
  assert.match(h1.textOf(items[0]), /已选：取消/)
  assert.match(h1.textOf(items[1]), /fallback-choice-id/)
  assert.match(h1.textOf(items[2]), /staging/)
  assert.match(h1.textOf(items[2]), /已隐藏（敏感答案）/)
  assert.match(h1.textOf(items[3]), /已过期/)
  assert.match(h1.textOf(items[3]), /超时未响应/)
  assert.match(h1.textOf(items[4]), /已取消/)
  assert.match(h1.textOf(items[4]), /插件已关闭/)

  // English history check
  const hEn = mountedRunCardHarness()
  let enTree = hEn.render(runDone, tEn, 's1')
  hEn.byClass(enTree, 'agm-card-head')[0].props.onClick()
  enTree = hEn.render(runDone, tEn, 's1')
  const enItems = hEn.byClass(enTree, 'agm-history-item')
  assert.match(hEn.textOf(enItems[0]), /Answered/)
  assert.match(hEn.textOf(enItems[0]), /Choice: Cancel/)
  assert.match(hEn.textOf(enItems[2]), /Hidden \(sensitive answer\)/)
  assert.match(hEn.textOf(enItems[3]), /Timed out/)
  assert.match(hEn.textOf(enItems[4]), /Plugin shut down/)

  // Running -> done while pending request exists must NOT auto-collapse card
  const h2 = mountedRunCardHarness()
  const runningPending = baseRun({
    status: 'running',
    requests: [makeApprovalRequest({ requestId: 'p1' }), makeQuestionRequest({ requestId: 'p2' })],
  })
  let t2 = h2.render(runningPending, tZh, 's1')
  assert.equal(h2.textOf(h2.byClass(t2, 'agm-awaiting')[0]), '等待审批 (2)')
  assert.equal(h2.byClass(t2, 'agm-interaction').length, 2, 'renders all pending requests')
  t2 = h2.render({ ...runningPending, status: 'failed' }, tZh, 's1')
  assert.equal(h2.byClass(t2, 'agm-card-head')[0].props['aria-expanded'], true, 'status change during pending does not auto-collapse')
})

test('client RunCard renders interrupted status and readable verify error in zh/en with warn-theme styles and no stop control', () => {
  const { zh, en } = clientDictionaries()
  const h = mountedRunCardHarness()
  const run = {
    runId: 'run-interrupted',
    harness: 'codex',
    status: 'interrupted',
    model: 'gpt-5',
    modelFamily: 'gpt-5',
    effort: 'high',
    directory: 'C:\\work',
    title: 'Interrupted task',
    startedAt: 1,
    updatedAt: 2,
    externalId: 'thread-1',
    errorCode: 'interrupted',
    error: 'The host reloaded while this run was in progress; its outcome is unverified.',
    errorDetail: '',
  }
  const treeZh = h.render(run, translate(zh))
  const statusZh = h.byClass(treeZh, 'agm-status')[0]
  assert.equal(statusZh.props['data-status'], 'interrupted')
  assert.equal(h.textOf(statusZh), zh['status.interrupted'])
  assert.match(zh['status.interrupted'], /待核实/)
  assert.equal(h.byClass(treeZh, 'agm-error').length, 1)
  assert.equal(h.textOf(h.byClass(treeZh, 'agm-error')[0]), zh['run.error.interrupted'])
  assert.match(zh['run.error.interrupted'], /核实/)
  assert.equal(h.byClass(treeZh, 'agm-stop').length, 0, 'interrupted runs have no stop control')

  const treeEn = h.render(run, translate(en))
  assert.equal(h.textOf(h.byClass(treeEn, 'agm-status')[0]), en['status.interrupted'])
  assert.equal(h.textOf(h.byClass(treeEn, 'agm-error')[0]), en['run.error.interrupted'])
  assert.match(en['status.interrupted'], /verify/i)
  const css = clientCssText()
  assert.match(css, /\.agm-card\[data-status='interrupted'\]/)
  assert.match(css, /\.agm-status\[data-status='interrupted'\]/)
  assert.match(cssRuleDeclarations(css, ".agm-card[data-status='interrupted']")['border-color'] || '', /warn|error/)
})

test('i18n dictionaries and locale JSON files have full key parity for interaction and answer error keys', () => {
  const { zh, en } = clientDictionaries()
  const zhNewKeys = Object.keys(zh).filter(k => k.startsWith('interaction.') || k.startsWith('answer.error.'))
  const enNewKeys = Object.keys(en).filter(k => k.startsWith('interaction.') || k.startsWith('answer.error.'))
  assert.ok(zhNewKeys.length >= 50)
  assert.deepEqual(zhNewKeys.sort(), enNewKeys.sort())

  for (const key of zhNewKeys) {
    assert.equal(typeof localeZh[key], 'string', `locale/zh.json has ${key}`)
    assert.equal(localeZh[key], zh[key], `locale/zh.json matches client.js zh for ${key}`)
    assert.equal(typeof localeEn[key], 'string', `locale/en.json has ${key}`)
    assert.equal(localeEn[key], en[key], `locale/en.json matches client.js en for ${key}`)
  }

  const localeZhKeys = Object.keys(localeZh).filter(k => k !== 'meta').sort()
  const localeEnKeys = Object.keys(localeEn).filter(k => k !== 'meta').sort()
  const lifecycleKeys = [
    'status.interrupted', 'run.error.interrupted',
    'control.turn', 'control.queued', 'control.source.continue', 'control.source.steerQueue',
    'control.recovered.history', 'control.recovered.interrupted',
    'defaults.permission.readonly', 'defaults.permission.auto', 'defaults.permission.allow', 'defaults.permissionNote',
  ]
  const detailsKeys = Object.keys(zh).filter(k => k.startsWith('details.'))
  const enDetailsKeys = Object.keys(en).filter(k => k.startsWith('details.'))
  assert.ok(detailsKeys.length >= 25)
  assert.deepEqual(detailsKeys.sort(), enDetailsKeys.sort())
  assert.deepEqual(localeZhKeys, [...zhNewKeys, ...lifecycleKeys, ...detailsKeys].sort())
  assert.deepEqual(localeEnKeys, [...enNewKeys, ...lifecycleKeys, ...detailsKeys].sort())
  for (const key of [...lifecycleKeys, ...detailsKeys]) {
    assert.equal(localeZh[key], zh[key], `locale/zh.json matches client.js zh for ${key}`)
    assert.equal(localeEn[key], en[key], `locale/en.json matches client.js en for ${key}`)
  }
  for (const key of lifecycleKeys) {
    assert.notEqual(zh[key], en[key], `${key} is localized in both languages`)
  }

  const expectedErrors = [
    'invalidBody', 'invalidSession', 'invalidRun', 'invalidRequest', 'invalidDecision',
    'invalidJson', 'bodyTooLarge', 'forbidden', 'notFound', 'alreadyAnswered',
    'expired', 'cancelled', 'unavailable', 'answerFailed', 'network', 'generic',
  ]
  for (const code of expectedErrors) {
    assert.ok(zh['answer.error.' + code], `zh error ${code}`)
    assert.ok(en['answer.error.' + code], `en error ${code}`)
  }
})

test('CSS and narrow 300px/313px structure enforce wrapping, min-width:0, and token-only colors', () => {
  const css = clientCssText()
  assert.equal(/#[0-9a-fA-F]{3,8}|%23[0-9a-fA-F]{3,8}|rgba?\(/.test(css), false, 'no hardcoded colors')

  for (const selector of ['.agm-head-top', '.agm-interaction-head', '.agm-interaction-options', '.agm-history-head']) {
    const decl = cssRuleDeclarations(css, selector)
    assert.equal(decl['flex-wrap'], 'wrap', `${selector} wraps`)
    assert.equal(decl['min-width'], '0', `${selector} min-width:0`)
  }

  for (const selector of [
    '.agm-awaiting', '.agm-interaction-title', '.agm-interaction-summary',
    '.agm-q-prompt', '.agm-q-option', '.agm-choice-btn', '.agm-history-title',
  ]) {
    const decl = cssRuleDeclarations(css, selector)
    assert.equal(decl['overflow-wrap'], 'anywhere', `${selector} wraps long tokens`)
    assert.notEqual(decl['white-space'], 'nowrap', `${selector} never forces nowrap`)
  }

  for (const selector of ['.agm-choice-btn', '.agm-q-option', '.agm-q-submit']) {
    const decl = cssRuleDeclarations(css, selector)
    assert.equal(decl['white-space'], 'normal', `${selector} allows multi-line button text`)
    assert.equal(decl['max-width'], '100%', `${selector} capped at 100%`)
  }

  const inputDecl = cssRuleDeclarations(css, '.agm-input, .agm-textarea')
  assert.equal(inputDecl.width, '100%')
  assert.equal(inputDecl['max-width'], '100%')
  assert.equal(inputDecl['min-width'], '0')
  assert.equal(inputDecl['box-sizing'], 'border-box')

  // Simulate rendering inside 300px and 313px narrow containers without error
  const { zh } = clientDictionaries()
  const tZh = translate(zh)
  const h = mountedRunCardHarness()
  const narrowRun = baseRun({
    requests: [
      makeApprovalRequest({
        title: 'VeryLongUnbrokenToolName_ABCDEFGHIJKLMNOPQRSTUVWXYZ_0123456789',
        summary: 'https://example.com/very/long/path/' + 'segment/'.repeat(20),
      }),
      makeQuestionRequest(),
    ],
  })
  for (const width of ['300px', '313px']) {
    const card = h.render(narrowRun, tZh, 's-narrow')
    const wrapper = { type: 'div', props: { style: { width } }, children: [card] }
    assert.equal(wrapper.props.style.width, width)
    assert.ok(h.byClass(wrapper, 'agm-awaiting').length === 1)
    assert.ok(h.byClass(wrapper, 'agm-interaction').length === 2)
  }
})

test('RunCard renders control strip badges (turn, continuation source, queued, split pending, recovered, masked id) in zh and en without leaking raw externalId', () => {
  const { zh, en } = clientDictionaries()
  const tZh = translate(zh)
  const tEn = translate(en)
  const rawExternalId = 'thread-secret-raw-9876543210abcdef'
  const masked = 'thread-s…cdef'

  const h = mountedRunCardHarness()
  const running = baseRun({
    status: 'running',
    externalId: rawExternalId,
    shortId: 'should-not-win',
    launchId: 'l-ctrl',
    cancellable: true,
    control: {
      turnCount: 3,
      queuedCount: 2,
      pendingApprovalCount: 1,
      pendingQuestionCount: 1,
      continuation: { round: 3, source: 'steer-queue' },
      recovered: false,
      nativeShortId: masked,
    },
    requests: [
      makeApprovalRequest({ requestId: 'a1' }),
      makeQuestionRequest({ requestId: 'q1' }),
    ],
  })
  const treeZh = h.render(running, tZh, 's1')
  const idNode = h.byClass(treeZh, 'agm-id')[0]
  assert.equal(h.textOf(idNode), masked)
  assert.equal(idNode.props.title, undefined, 'id node must not expose raw externalId in title')
  assert.equal(h.textOf(treeZh).includes(rawExternalId), false, 'raw externalId never appears in DOM text')
  const stripZh = h.byClass(treeZh, 'agm-control-strip')[0]
  assert.ok(stripZh)
  assert.match(h.textOf(stripZh), /第 3 轮/)
  assert.match(h.textOf(stripZh), /排队转入/)
  assert.match(h.textOf(stripZh), /排队 2 条/)
  assert.match(h.textOf(stripZh), /等待审批 \(1\)/)
  assert.match(h.textOf(stripZh), /等待回答 \(1\)/)
  assert.equal(h.byClass(treeZh, 'agm-stop').length, 1)

  const treeEn = h.render(running, tEn, 's1')
  const stripEn = h.byClass(treeEn, 'agm-control-strip')[0]
  assert.match(h.textOf(stripEn), /Turn 3/)
  assert.match(h.textOf(stripEn), /From queue/)
  assert.match(h.textOf(stripEn), /2 queued/)
  assert.match(h.textOf(stripEn), /Awaiting approval \(1\)/)
  assert.match(h.textOf(stripEn), /Awaiting answer \(1\)/)

  // First start omits continuation source label
  const hStart = mountedRunCardHarness()
  const startTree = hStart.render(baseRun({
    status: 'running',
    control: {
      turnCount: 1,
      queuedCount: 0,
      pendingApprovalCount: 0,
      pendingQuestionCount: 0,
      continuation: { round: 1, source: 'start' },
      recovered: false,
      nativeShortId: masked,
    },
    requests: [],
  }), tZh, 's1')
  assert.equal(hStart.findAll(startTree, n => n.props && n.props['data-kind'] === 'source').length, 0)
  assert.equal(hStart.findAll(startTree, n => n.props && n.props['data-kind'] === 'queue').length, 0)
  assert.equal(hStart.findAll(startTree, n => n.props && n.props['data-kind'] === 'recovered').length, 0)

  // Hydrated interrupted and done history keep control strip visible when collapsed
  const hRec = mountedRunCardHarness()
  const recInterrupted = hRec.render(baseRun({
    status: 'interrupted',
    externalId: rawExternalId,
    errorCode: 'interrupted',
    control: {
      turnCount: 2,
      queuedCount: 0,
      pendingApprovalCount: 0,
      pendingQuestionCount: 0,
      continuation: { round: 2, source: 'continue' },
      recovered: true,
      nativeShortId: masked,
    },
    requests: [],
  }), tZh, 's1')
  assert.equal(hRec.byClass(recInterrupted, 'agm-card-head')[0].props['aria-expanded'], false)
  const recStrip = hRec.byClass(recInterrupted, 'agm-control-strip')[0]
  assert.match(hRec.textOf(recStrip), /第 2 轮/)
  assert.match(hRec.textOf(recStrip), /续跑/)
  assert.match(hRec.textOf(recStrip), /已从账本恢复/)
  assert.equal(hRec.textOf(hRec.byClass(recInterrupted, 'agm-status')[0]), zh['status.interrupted'])
  assert.equal(hRec.byClass(recInterrupted, 'agm-stop').length, 0)

  const hHist = mountedRunCardHarness()
  const recDone = hHist.render(baseRun({
    status: 'done',
    control: {
      turnCount: 1,
      queuedCount: 0,
      pendingApprovalCount: 0,
      pendingQuestionCount: 0,
      continuation: { round: 1, source: 'start' },
      recovered: true,
      nativeShortId: masked,
    },
    requests: [],
  }), tEn, 's1')
  assert.match(hHist.textOf(hHist.byClass(recDone, 'agm-control-strip')[0]), /Ledger history/)

  // Control-only pending fallback (no run.requests array)
  const hCtrlOnly = mountedRunCardHarness()
  const ctrlPending = hCtrlOnly.render(baseRun({
    status: 'running',
    requests: [],
    control: {
      turnCount: 1,
      queuedCount: 0,
      pendingApprovalCount: 0,
      pendingQuestionCount: 2,
      continuation: { round: 1, source: 'start' },
      recovered: false,
      nativeShortId: masked,
    },
  }), tZh, 's1')
  assert.equal(hCtrlOnly.textOf(hCtrlOnly.byClass(ctrlPending, 'agm-awaiting')[0]), '等待回答 (2)')
})

test('RunCard Output & changes panel fetches on demand, polls while running, preserves item expansion, ignores stale revisions, renders diff/truncation/retry, and stops polling on done', async () => {
  const { zh, en } = clientDictionaries()
  const tZh = translate(zh)
  const tEn = translate(en)

  const calls = []
  let mode = 'rev1'
  let resolveSlow = null
  const fetchImpl = (url, init = {}) => {
    calls.push({ url, init })
    if (mode === 'failOnce') {
      mode = 'rev2'
      return Promise.resolve({ ok: false, status: 500, json: async () => ({ error: 'detailsUnavailable' }) })
    }
    if (mode === '304') {
      return Promise.resolve({ ok: false, status: 304, headers: { get: () => 'W/"d-launch:r1-running-2"' } })
    }
    if (mode === 'staleRev') {
      return Promise.resolve({
        ok: true,
        status: 200,
        headers: { get: () => 'W/"d-launch:r1-running-1"' },
        json: async () => ({
          available: true,
          revision: 1,
          summary: { available: true, total: 1, dropped: 0, running: 1, failed: 0, truncated: false, revision: 1 },
          items: [{ id: 'a1', seq: 1, kind: 'command', title: 'stale', command: 'stale', status: 'running', exitCode: null, text: 'STALE', diff: '', diffStats: null, truncated: false, omittedChars: 0 }],
        }),
      })
    }
    if (mode === 'rev2') {
      return Promise.resolve({
        ok: true,
        status: 200,
        headers: { get: () => 'W/"d-launch:r1-running-2"' },
        json: async () => ({
          available: true,
          revision: 2,
          summary: { available: true, total: 3, dropped: 1, running: 0, failed: 1, truncated: true, revision: 2 },
          items: [
            {
              id: 'a1', seq: 1, kind: 'test', title: 'node --test', command: 'node --test', status: 'failed',
              exitCode: 1, durationMs: 320, text: '<script>alert(1)</script>\nFAIL line', diff: '', diffStats: null,
              testBasis: 'command+exitCode', truncated: true, omittedChars: 1200,
            },
            {
              id: 'a2', seq: 2, kind: 'diff', title: 'src/a.js', path: 'src/a.js', status: 'done',
              exitCode: null, text: '', diff: '--- a/src/a.js\n+++ b/src/a.js\n@@ -1,1 +1,1 @@\n-old()\n+new()\n',
              diffStats: { added: 1, removed: 1, partial: true }, truncated: false, omittedChars: 0,
            },
            {
              id: 'a3', seq: 3, kind: 'test', title: 'pytest -q', command: 'pytest -q', status: 'done',
              exitCode: null, text: 'done without code', diff: '', diffStats: null, truncated: false, omittedChars: 0,
            },
          ],
        }),
      })
    }
    return new Promise((resolve) => {
      resolveSlow = () => resolve({
        ok: true,
        status: 200,
        headers: { get: () => 'W/"d-launch:r1-running-1"' },
        json: async () => ({
          available: true,
          revision: 1,
          summary: { available: true, total: 1, dropped: 0, running: 1, failed: 0, truncated: false, revision: 1 },
          items: [
            { id: 'a1', seq: 1, kind: 'test', title: 'node --test', command: 'node --test', status: 'running', exitCode: null, text: 'line 1\n', diff: '', diffStats: null, truncated: false, omittedChars: 0 },
          ],
        }),
      })
    })
  }

  const h = mountedRunCardHarness(fetchImpl)
  const run = baseRun({
    key: 'launch:r1',
    status: 'running',
    launchId: 'r1',
    cancellable: true,
    control: { turnCount: 1, queuedCount: 0, pendingApprovalCount: 0, pendingQuestionCount: 0, continuation: { round: 1, source: 'start' }, recovered: false, nativeShortId: 'thre…-1' },
    outputSummary: { available: true, total: 1, dropped: 0, running: 1, failed: 0, truncated: false, revision: 1 },
  })

  // Collapsed details by default -> zero /details fetch
  let tree = h.render(run, tZh, 'sess-1')
  assert.equal(calls.length, 0, 'details section does not fetch while collapsed')
  assert.match(h.textOf(h.byClass(tree, 'agm-control-strip')[0]), /输出 1/)

  // Expand details -> triggers /antigravity-monitor/details
  h.byClass(tree, 'agm-details-toggle')[0].props.onClick()
  tree = h.render(run, tZh, 'sess-1')
  assert.equal(calls.length, 1)
  assert.match(calls[0].url, /^\/antigravity-monitor\/details\?sessionId=sess-1&runId=launch%3Ar1$/)
  resolveSlow()
  await flush()
  tree = h.render(run, tZh, 'sess-1')
  assert.equal(h.byClass(tree, 'agm-artifact').length, 1)

  // Expand first artifact item -> preserved across subsequent rev2 update!
  h.byClass(tree, 'agm-artifact-head')[0].props.onClick()
  tree = h.render(run, tZh, 'sess-1')
  assert.equal(h.byClass(tree, 'agm-artifact-head')[0].props['aria-expanded'], true)
  assert.equal(h.byClass(tree, 'agm-output-pre').length, 1)

  // Next poll fails -> shows local error + retry button without breaking card or Stop button
  mode = 'failOnce'
  const runRev2 = { ...run, outputSummary: { ...run.outputSummary, total: 3, failed: 1, running: 0, revision: 2 } }
  tree = h.render(runRev2, tZh, 'sess-1')
  await flush()
  tree = h.render(runRev2, tZh, 'sess-1')
  assert.equal(h.byClass(tree, 'agm-stop').length, 1, 'stop button stays intact on details error')
  assert.ok(h.byClass(tree, 'agm-link-button').length >= 1, 'retry button shown')

  // Retry succeeds with rev2 -> keeps a1 expanded, renders red/green diff, partial diff, truncation, unverified test
  h.byClass(tree, 'agm-link-button')[0].props.onClick()
  tree = h.render(runRev2, tZh, 'sess-1')
  await flush()
  tree = h.render(runRev2, tZh, 'sess-1')
  assert.equal(h.byClass(tree, 'agm-artifact').length, 3)
  assert.equal(h.byClass(tree, 'agm-artifact-head')[0].props['aria-expanded'], true, 'expanded item state survives poll update')
  assert.match(h.textOf(h.byClass(tree, 'agm-output-pre')[0]), /<script>alert\(1\)<\/script>/)
  assert.match(h.textOf(tree), /已截断（省略/)
  assert.match(h.textOf(tree), /已折叠更早的 1 条输出/)
  assert.match(h.textOf(tree), /未确认退出码/)

  // Expand diff artifact -> red/green diff lines & partial diff note rendered
  h.byClass(tree, 'agm-artifact-head')[1].props.onClick()
  tree = h.render(runRev2, tZh, 'sess-1')
  const diffLines = h.byClass(tree, 'agm-diff-line')
  assert.ok(diffLines.some(n => n.props['data-kind'] === 'add' && h.textOf(n) === '+new()'))
  assert.ok(diffLines.some(n => n.props['data-kind'] === 'del' && h.textOf(n) === '-old()'))
  assert.ok(diffLines.some(n => n.props['data-kind'] === 'hunk'))
  assert.match(h.textOf(tree), /局部\/摘要 Diff/)

  // Stale lower revision response must NOT overwrite rev2
  mode = 'staleRev'
  const runDone = { ...runRev2, status: 'done', cancellable: false, launchId: undefined }
  tree = h.render(runDone, tZh, 'sess-1')
  await flush()
  tree = h.render(runDone, tZh, 'sess-1')
  assert.equal(h.byClass(tree, 'agm-artifact').length, 3, 'stale rev 1 did not overwrite rev 2')
  assert.equal(h.byClass(tree, 'agm-details-toggle')[0].props['aria-expanded'], true, 'details section stays open when run finishes')

  // Hydrated run shows localized unavailable message in English without fetching
  const hydratedCalls = []
  const hHydrated = mountedRunCardHarness(async (u) => { hydratedCalls.push(u); return { ok: true, status: 200, json: async () => ({}) } })
  const hydratedRun = baseRun({
    key: 'launch:hist',
    status: 'done',
    control: { turnCount: 2, queuedCount: 0, pendingApprovalCount: 0, pendingQuestionCount: 0, continuation: { round: 2, source: 'continue' }, recovered: true, nativeShortId: 'thre…-h' },
    outputSummary: { available: false, total: 0, dropped: 0, running: 0, failed: 0, truncated: false, revision: 0 },
  })
  let ht = hHydrated.render(hydratedRun, tEn, 'sess-1')
  hHydrated.byClass(ht, 'agm-card-head')[0].props.onClick()
  ht = hHydrated.render(hydratedRun, tEn, 'sess-1')
  hHydrated.byClass(ht, 'agm-details-toggle')[0].props.onClick()
  ht = hHydrated.render(hydratedRun, tEn, 'sess-1')
  assert.equal(hydratedCalls.length, 0, 'hydrated history does not poll /details')
  assert.match(hHydrated.textOf(ht), /not retained for ledger history/)
})
