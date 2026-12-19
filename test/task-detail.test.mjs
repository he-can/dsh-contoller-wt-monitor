import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { composeAntigravityPrompt } from '../lib/acp.js'
import { AntigravityParser, CodexParser, truncateText } from '../lib/parser.js'
import { normalizePrompt, promptsMatch } from '../lib/monitor.js'
import { Launcher, MAX_PROMPT_CHARS, mergeLauncherRuns, runView } from '../lib/launcher.js'
import { findChromiumBrowser } from '../test-fixtures/chromium.mjs'
import { conversationFixture, conversationHostCSS, conversationHostMarkup } from '../test-fixtures/conversation-workspace.mjs'

const first = 'Review the layout.\r\n\r\n  Preserve indentation and  spacing.\nCheck both themes.'
const codexMessage = (text, role = 'user') => ({
  type: 'response_item', timestamp: '2026-12-19T00:00:00Z', payload: { type: 'message', role, content: [{ text }] },
})

test('both parsers keep the first multiline task separately from matching, step text and wrappers', () => {
  const codex = new CodexParser()
  codex.ingest(codexMessage('<environment_context>hidden</environment_context>\n' + first))
  codex.ingest(codexMessage('later'))
  const agy = new AntigravityParser()
  const wrapped = composeAntigravityPrompt(first, { allowSubagents: false })
  assert.match(wrapped, /Subagent policy/)
  agy.ingest({ type: 'USER_INPUT', content: '<USER_REQUEST>\n' + wrapped + '\n</USER_REQUEST>metadata' })
  agy.ingest({ type: 'USER_INPUT', content: 'later' })
  for (const parser of [agy, codex]) {
    const view = parser.view()
    assert.equal(view.steps.at(-1).text, 'later')
    assert.equal(view.taskText, first)
    assert.equal(view.title, normalizePrompt(first))
    assert.equal(parser.prompt, parser.normalizedPrompt)
    assert.equal(parser.normalizedPrompt, normalizePrompt(first))
    assert.ok(promptsMatch(first, parser.prompt))
    view.taskText = 'changed'
    assert.equal(parser.view().taskText, first)
    parser.reset()
    assert.equal('taskText' in parser.view(), false)
  }
  const long = first.padEnd(MAX_PROMPT_CHARS, 'x') + ' tail'
  codex.ingest(codexMessage(long))
  assert.equal(codex.view().taskText, long.slice(0, MAX_PROMPT_CHARS))
  assert.equal(codex.view().taskTextTruncated, true)
  assert.equal(codex.normalizedPrompt, normalizePrompt(long))
  codex.ingest(codexMessage('## Progress\n- **ready**', 'assistant'))
  const live = codex.view({ now: Date.parse('2026-12-19T00:00:01Z') })
  assert.equal(live.lastStep.text, '## Progress\n- **ready**')
  assert.equal(live.steps.at(-1).text, '## Progress - **ready**')
})

test('state uses the original launch, bounds it and excludes it from tools, controls, navigation and ledger', () => {
  const prompt = first.padEnd(MAX_PROMPT_CHARS - 7, 'x') + 'PRIVATE'
  const launch = { id: 'task', sessionId: 'owner', harness: 'codex', status: 'done', startedAt: 10, updatedAt: 20,
    externalId: 'ext', prompt, turnPrompt: 'QUEUED', turnCount: 2, _followUps: [{ turn: 2, taskText: 'PRIVATE follow-up' }] }
  const log = { harness: 'codex', externalId: 'ext', title: 'log', taskText: 'from log', taskTextTruncated: true,
    status: 'done', matched: true, _hidden: 'internal' }
  const launcher = new Launcher({ now: () => 50 })
  launcher.runs.set(launch.id, launch)
  for (const runs of [[], [log]]) {
    const state = launcher.merge({ runs, generatedAt: 50 }, 'owner')
    assert.equal(state.runs.length, 1)
    const [run] = state.runs
    assert.deepEqual(run.followUps, [{ turn: 2, taskText: 'PRIVATE follow-up' }])
    run.followUps[0].taskText = 'mutated'
    assert.equal(run.taskText, prompt)
    assert.equal(run.taskText.length, 20000)
    assert.equal(run.taskTextTruncated, undefined)
    assert.equal(run.title, truncateText(prompt, 110))
    assert.doesNotMatch(JSON.stringify(run.control), /taskText|PRIVATE|QUEUED/)
    assert.doesNotMatch(JSON.stringify(state), /"_\w+":|QUEUED/)
    assert.doesNotMatch(JSON.stringify(launcher.merge({ runs }, 'other')), /taskText|PRIVATE|QUEUED/)
  }
  assert.equal(log.taskText, 'from log')
  assert.equal(log.taskTextTruncated, true)
  const [clipped] = mergeLauncherRuns({ runs: [] }, [{ ...launch, prompt: prompt + 'X' }], 'owner', 50).runs
  assert.equal(clipped.taskTextTruncated, true)
  assert.equal(clipped.taskText, prompt)
  let saved
  launcher.store = { save(data) { saved = data } }
  assert.equal(launcher.persistLedger(), true)
  assert.equal(saved.runs[0].title.length, 110)
  for (const view of [saved, runView(launch), launcher.listConversations('owner')]) {
    assert.doesNotMatch(JSON.stringify(view), /taskText|PRIVATE|QUEUED/)
  }
})

test('hydrated and resumed history never substitutes the ledger title or continuation for the task', () => {
  const launcher = new Launcher({ now: () => 50 })
  const log = { key: 'log', harness: 'codex', externalId: 'ext', matched: true, taskText: first, status: 'done' }
  assert.equal(launcher.merge({ runs: [log] }, 'owner').runs[0].taskText, first)
  const restored = launcher.createHydratedRun({ id: 'restored', harness: 'codex', sessionId: 'owner',
    title: 'title only', status: 'done', externalId: 'ext' })
  launcher.runs.set(restored.id, restored)
  for (const resumed of [false, true]) {
    if (resumed) Object.assign(restored, { _hydrated: false, turnPrompt: 'continue', turnCount: 2 })
    const [history] = launcher.merge({ runs: [] }, 'owner').runs
    assert.equal('taskText' in history, false)
    assert.equal(history.title, 'title only')
    assert.equal(launcher.merge({ runs: [log] }, 'owner').runs[0].taskText, first)
  }
})

const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const find = (tree, match) => Array.isArray(tree) ? tree.flatMap(node => find(node, match))
  : tree?.type ? [...(match(tree) ? [tree] : []), ...find(tree.children, match)] : []
const byClass = (tree, name) => find(tree, node => node.props.className === name)[0]
const tags = (tree, name) => find(tree, node => node.type === name)
const textOf = tree => Array.isArray(tree) ? tree.map(textOf).join('') :
  tree?.type ? textOf(tree.children) : String(tree ?? '')

// Mount the real components with local snapshots and independent hook state for each card.
function client(lang) {
  const { states, list } = conversationFixture(lang)
  let active
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useEffect() {},
    useRef: current => ({ current }),
    useState(initial) {
      const scope = active
      const i = scope.index++
      if (!(i in scope)) scope[i] = typeof initial === 'function' ? initial() : initial
      return [scope[i], next => { scope[i] = typeof next === 'function' ? next(scope[i]) : next }]
    },
  }
  const ctx = vm.createContext({
    window: { __ModuleLoader__: { load: mod => mod.factory(() => React) } },
    snapshot: url => url.includes('/conversations') ? list : states.current,
  })
  vm.runInContext(source.replace(/    return \{\r?\n      inject:/, `
    useMonitorPoll = url => ({ snapshot: snapshot(url) })
    globalThis.components = { RunCard, ArtifactItem, ConversationWorkspace, renderMarkdown, zh, en }
    return {
      inject:`), ctx)
  const app = ctx.components
  const t = (key, vars = {}) => (app[lang][key] || key).replace(/\{(\w+)\}/g, (_, name) => vars[name])
  function mount(type, props) {
    const state = {}
    return () => {
      active = state
      active.index = 0
      return type({ t, ...props })
    }
  }
  return { ...app, mount, t, state: states.current }
}

test('each started turn has an independent prompt outside the collapsed reply', () => {
  for (const lang of ['zh', 'en']) for (const surface of ['sidebar', 'panel']) {
    const app = client(lang)
    const run = { ...app.state.runs[0], status: 'done', title: 'Original', taskText: 'Original',
      control: { turnCount: 2 }, steps: [], followUps: [{ turn: 2, taskText: '**Again**' }] }
    const render = app.mount(app.RunCard, { run, surface })
    const boxes = () => find(render(), node => node.props.className === 'agm-title')
    const toggle = box => byClass(box, 'agm-expand-btn')
    const [one, two] = boxes()
    assert.equal(byClass(byClass(render(), 'agm-body'), 'agm-title'), undefined)
    assert.match(textOf(one), lang === 'zh' ? /第 1 轮提示词Original/ : /Turn 1 promptOriginal/)
    assert.match(textOf(two), lang === 'zh' ? /第 2 轮提示词/ : /Turn 2 prompt/)
    assert.notEqual(toggle(one).props['aria-controls'], toggle(two).props['aria-controls'])
    toggle(two).props.onClick()
    run.control.turnCount++
    run.followUps.push({ turn: 3, taskText: '**Again**' })
    assert.deepEqual(boxes().map(box => toggle(box).props['aria-expanded']), [false, true, false])
    assert.equal(textOf(byClass(boxes()[1], 'agm-title-text')), 'Again')
  }
})

const messages = tree => find(tree, node => ['agm-title-text', 'agm-summary-text'].includes(node.props.className)).map(textOf)

test('live and recovered Codex conversations interleave prompts and replies even while collapsed', () => {
  const parser = new CodexParser()
  parser.ingest(codexMessage('# AGENTS.md instructions for C:/repo <INSTRUCTIONS>hidden</INSTRUCTIONS>'))
  parser.ingest(codexMessage('First'))
  parser.ingest(codexMessage('Checking', 'assistant'))
  parser.ingest(codexMessage('**ROUND-1**', 'assistant'))
  parser.ingest(codexMessage('Second'))
  parser.ingest(codexMessage('ROUND-2', 'assistant'))
  const log = parser.view()
  for (const lang of ['zh', 'en']) for (const surface of ['sidebar', 'panel']) for (const recovered of [true, false]) {
    const app = client(lang)
    const run = { ...log, status: 'done', summary: 'ROUND-2', control: { turnCount: 2, recovered } }
    if (!recovered) Object.assign(run, { title: 'First', taskText: 'First', followUps: [{ turn: 2, taskText: 'Second' }] })
    const render = app.mount(app.RunCard, { run, surface })
    for (const collapsed of [true, false]) {
      const tree = render()
      assert.equal(byClass(tree, 'agm-body').props.hidden, collapsed)
      assert.deepEqual(messages(tree), ['First', 'ROUND-1', 'Second', 'ROUND-2'])
      assert.deepEqual(find(tree, n => n.props['data-turn']).map(n => n.props['data-turn']), [1, 1, 2, 2])
      assert.equal((textOf(tree).match(/ROUND-2/g) || []).length, 1)
      assert.match(textOf(tree), lang === 'zh' ? /Codex · 第 1 轮回答/ : /Codex · Turn 1 reply/)
      assert.equal(byClass(tree, 'agm-head-summary'), undefined)
      assert.equal(byClass(byClass(tree, 'agm-body'), 'agm-summary'), undefined)
      byClass(tree, 'agm-card-head').props.onClick()
    }
    run.summary = ''
    assert.deepEqual(messages(render()), ['First', 'ROUND-1', 'Second', 'ROUND-2'])
  }
})

test('partial step windows keep replies with the correct turn and never reuse a previous reply as progress', () => {
  const app = client('en')
  const run = { harness: 'codex', title: 'First', status: 'done', control: { turnCount: 2 },
    followUps: [{ turn: 2, taskText: 'Second' }], summary: 'Longer final text',
    steps: [{ kind: 'user', text: 'Second' }, { kind: 'assistant', text: 'Longer…' }] }
  const render = app.mount(app.RunCard, { run, surface: 'sidebar' })
  assert.deepEqual(messages(render()), ['First', 'Second', 'Longer final text'])
  run.summary = ''
  assert.deepEqual(messages(render()), ['First', 'Second', 'Longer…'])
  run.steps = [{ kind: 'user', text: 'First' }, { kind: 'thinking', text: 'thinking' },
    { kind: 'tool_result', text: 'output' }, { kind: 'assistant', text: 'Previous' }]
  run.lastStep = run.steps.at(-1)
  run.status = 'running'
  run.summary = 'Previous'
  assert.deepEqual(messages(render()), ['First', 'Previous', 'Second'])
  assert.equal((textOf(render()).match(/Previous/g) || []).length, 1)
  run.status = 'done'
  delete run.followUps
  run.steps = []
  run.lastStep = null
  run.summary = 'Last answer'
  assert.deepEqual(messages(render()), ['First', 'Prompt unavailable', 'Last answer'])
})

test('injected messages and tool calls do not displace the actual replies', () => {
  const app = client('zh')
  const run = { harness: 'codex', title: 'First', status: 'done', control: { turnCount: 2 },
    followUps: [{ turn: 2, taskText: 'Second' }], steps: [
      { kind: 'user', text: 'First' }, { kind: 'assistant', text: 'Working' },
      { kind: 'user', text: 'Injected' }, { kind: 'assistant', text: 'First answer' },
      { kind: 'assistant', text: 'Tool', tools: [{ name: 'read' }] },
      { kind: 'user', text: 'Second' }, { kind: 'assistant', text: 'Second answer' },
    ] }
  const render = app.mount(app.RunCard, { run, surface: 'panel' })
  assert.deepEqual(messages(render()), ['First', 'First answer', 'Second', 'Second answer'])
})

test('historical user previews skip AGENTS instructions and preserve turn order', () => {
  const app = client('zh')
  const run = { ...app.state.runs[0], title: 'Second', taskText: 'Second', control: { turnCount: 2 },
    steps: ['# AGENTS.md instructions for C:/repo <INSTRUCTIONS>hidden</INSTRUCTIONS>', 'First', 'Second']
      .map(text => ({ kind: 'user', text })) }
  const render = app.mount(app.RunCard, { run, surface: 'sidebar' })
  const previews = () => find(render(), node => node.props.className === 'agm-title-text').map(textOf)
  assert.deepEqual(previews(), ['First', 'Second'])
  run.title = run.taskText = run.steps[0].text
  run.followUps = [{ turn: 2, taskText: 'Second' }]
  run.steps = run.steps.slice(0, 2)
  assert.deepEqual(previews(), ['First', 'Second'])
  delete run.followUps
  run.steps.push({ kind: 'user', text: 'Second' })
  run.title = run.taskText = 'First'
  run.steps = run.steps.slice(-1)
  assert.deepEqual(previews(), ['First', 'Second'])
})

test('sidebar and panel expose multiline tasks with accessible localized toggles, including truncation and history', () => {
  for (const lang of ['zh', 'en']) for (const surface of ['sidebar', 'panel']) {
    const app = client(lang)
    const run = { ...app.state.runs[0], taskText: first, title: 'Preview' }
    const render = app.mount(app.RunCard, { run, surface })
    const toggle = tree => byClass(tree, 'agm-expand-btn')
    const task = tree => byClass(tree, 'agm-title-text')
    let tree = render()
    assert.equal(textOf(task(tree)), 'Preview')
    assert.equal(textOf(toggle(tree)), lang === 'zh' ? '展开完整派单内容（共 4 行）' : 'Expand full task (4 lines)')
    assert.equal(toggle(tree).props['aria-expanded'], false)
    assert.equal(toggle(tree).props['aria-controls'], task(tree).props.id)
    toggle(tree).props.onClick()
    tree = render()
    assert.equal(textOf(task(tree)), first.replace(/\r\n/g, '\n'))
    assert.equal(toggle(tree).props['aria-expanded'], true)
    assert.equal(textOf(toggle(tree)), app.t('sidebar.collapseTask'))
    toggle(tree).props.onClick()
    assert.equal(textOf(task(render())), 'Preview')
    run.taskText = 'one'
    assert.equal(textOf(toggle(render())), app.t('conversations.expandOneLine'))
    run.taskTextTruncated = true
    assert.equal(textOf(toggle(render())), app.t('conversations.expandPartialTask'))
    delete run.taskText
    run.title = 'T'.repeat(110)
    run.control = { recovered: true }
    assert.equal(toggle(render()), undefined)
  }
})

test('expanded task text renders as Markdown while the collapsed title stays plain text', () => {
  const taskText = [
    '## 排查清单',
    '',
    '检查 **键盘焦点** 与 `aria-expanded`：',
    '',
    '- 搜索框',
    '- 会话列表',
    '',
    '| 区域 | 结果 |',
    '| --- | --- |',
    '| 搜索框 | 通过 |',
    '',
    '<img src=x onerror=alert(1)> [坏链接](javascript:alert(1)) [文档](https://example.com)',
  ].join('\n')
  const collapsedTitle = '## 折叠标题 **粗体**'
  for (const surface of ['sidebar', 'panel']) {
    const app = client('zh')
    const run = { ...app.state.runs[0], taskText, title: collapsedTitle }
    const render = app.mount(app.RunCard, { run, surface })
    const title = tree => byClass(tree, 'agm-title')
    const task = tree => byClass(tree, 'agm-title-text')
    let tree = render()
    assert.equal(textOf(task(tree)), collapsedTitle)
    assert.equal(title(tree).props['data-task'], 'true')
    assert.equal(title(tree).props['data-clamped'], 'true')
    assert.equal(title(tree).props.title, surface === 'panel' ? collapsedTitle : undefined)
    for (const tag of ['h2', 'strong', 'li', 'code', 'table', 'a']) assert.equal(tags(task(tree), tag).length, 0, tag)
    byClass(tree, 'agm-expand-btn').props.onClick()
    tree = render()
    assert.equal(title(tree).props['data-clamped'], undefined)
    assert.equal(title(tree).props.title, undefined)
    assert.equal(tags(task(tree), 'h2').length, 1)
    assert.equal(textOf(tags(task(tree), 'h2')[0]), '排查清单')
    assert.equal(tags(task(tree), 'strong').length, 1)
    assert.equal(textOf(tags(task(tree), 'strong')[0]), '键盘焦点')
    assert.equal(tags(task(tree), 'code').length, 1)
    assert.equal(textOf(tags(task(tree), 'code')[0]), 'aria-expanded')
    assert.equal(tags(task(tree), 'li').length, 2)
    assert.equal(tags(task(tree), 'table').length, 1)
    assert.equal(tags(task(tree), 'th').length, 2)
    assert.equal(tags(task(tree), 'td').length, 2)
    assert.equal(textOf(tags(task(tree), 'td')[1]), '通过')
    assert.equal(tags(task(tree), 'img').length, 0)
    assert.equal(tags(task(tree), 'a').length, 1)
    assert.equal(tags(task(tree), 'a')[0].props.href, 'https://example.com')
    assert.ok(textOf(task(tree)).includes('<img src=x onerror=alert(1)>'))
    assert.ok(textOf(task(tree)).includes('[坏链接](javascript:alert(1))'))
    assert.equal(textOf(task(tree)).includes('**'), false)
    assert.equal(textOf(task(tree)).includes('## '), false)
  }
})

test('Markdown renders common blocks and inline marks while keeping HTML, unsafe links and clipped fences inert', () => {
  const { renderMarkdown } = client('en')
  const html = '<img src=x onerror=alert(1)> <tag/>'
  const unsafe = '[bad](javascript:alert(1)) [data](data:text/html,x) [local](file:///c:/a)'
  const tree = renderMarkdown(['# One', '## Two', '###### Six', 'soft\nhard  \nbreak', '', '- **bold**', '* *italics*',
    '1. ~~gone~~', '> quotation', '---', '`**literal**`', '```js', '**raw**', '```', html, unsafe,
    '[site](https://example.com) [mail](mailto:demo@example.com) [http](http://example.com)',
    '~~~py', 'print("clipped…'].join('\n'))
  for (const tag of ['h1', 'h2', 'h6', 'ul', 'ol', 'strong', 'em', 'del', 'blockquote', 'hr']) {
    assert.equal(tags(tree, tag).length, 1, tag)
  }
  assert.equal(tags(tree, 'li').length, 3)
  assert.deepEqual(tags(tree, 'code').map(textOf), ['**literal**', '**raw**', 'print("clipped…'])
  assert.deepEqual(tags(tree, 'pre').map(n => n.props['data-language']), ['js', 'py'])
  assert.equal(tags(tree, 'img').length, 0)
  assert.ok(textOf(tree).includes(html))
  assert.ok(textOf(tree).includes(unsafe))
  assert.deepEqual(tags(tree, 'a').map(n => n.props.href), ['https://example.com', 'mailto:demo@example.com', 'http://example.com'])
  assert.ok(tags(tree, 'a').every(n => n.props.rel === 'noopener noreferrer'))
  assert.equal(textOf(renderMarkdown('plain\ntext\n\nagain')), 'plain\ntext\n\nagain')
  assert.doesNotMatch(source, /dangerouslySetInnerHTML|\.innerHTML/)
})

test('RunCard formats the answer and live prose while command output stays literal', () => {
  const app = client('zh')
  const text = '**ready**\n- check'
  const run = { ...app.state.runs[0], summary: '## Result', lastStep: { kind: 'assistant', text } }
  const render = app.mount(app.RunCard, { run, surface: 'sidebar' })
  const tree = render()
  assert.equal(tags(byClass(tree, 'agm-summary-text'), 'h2').length, 1)
  assert.equal(tags(byClass(tree, 'agm-narration'), 'strong').length, 1)
  run.lastStep = { kind: 'tool_output', text }
  assert.equal(tags(byClass(render(), 'agm-narration'), 'strong').length, 0)
  const item = app.mount(app.ArtifactItem, { item: { kind: 'command', text }, expanded: true })()
  assert.equal(textOf(byClass(item, 'agm-output-pre')), text)
  assert.equal(tags(item, 'strong').length, 0)
})

test('collapsed answers, progress and thoughts show compact Markdown without interactive links or raw HTML elements', () => {
  const app = client('zh')
  const html = '<img src=x onerror=alert(1)>'
  const text = ['## 侧栏主题检查', '**键盘焦点** 与 `focus-ring`', '- *通过*', '```css', 'a {}', '```',
    html, '[链接](https://example.com) [拒绝](javascript:alert(1)) [数据](data:text/html,x)', '**截断 `代码…'].join('\n')
  for (const surface of ['panel', 'sidebar']) {
    const cases = [
      { status: 'done', summary: text },
      { status: 'running', lastStep: { kind: 'assistant', text } },
    ]
    if (surface === 'sidebar') cases.push({
      status: 'running', lastStep: { kind: 'thinking' }, steps: [{ kind: 'thinking', think: text }],
    })
    for (const state of cases) {
      const run = { ...app.state.runs[0], summary: '', ...state }
      const render = app.mount(app.RunCard, { run, surface })
      if (run.status === 'running') byClass(render(), 'agm-card-head').props.onClick()
      const preview = byClass(render(), 'agm-head-summary')
      assert.match(textOf(preview), /侧栏主题检查\n键盘焦点 与 focus-ring\n• 通过/)
      assert.doesNotMatch(textOf(preview), /##|\*\*|`|javascript:|data:/)
      assert.ok(textOf(preview).includes(html))
      assert.equal(tags(preview, 'img').length, 0)
      assert.equal(tags(preview, 'a').length, 0)
      assert.equal(tags(preview, 'code').map(textOf).join(''), 'focus-ring')
    }
  }
})

function workspaceMarkup(lang, expanded, collapseReply = false) {
  const app = client(lang)
  const [live, done] = app.state.runs
  const zh = lang === 'zh'
  const taskText = zh ? [
    '## 核对组件库的键盘导航与焦点顺序',
    '',
    '覆盖搜索、会话切换和小屏返回。请先用 **Tab** 从搜索框进入会话列表，再按 `Enter` 打开选中的会话。',
    '',
    '- 搜索框',
    '- 会话列表',
    '- 返回按钮',
    '',
    '| 场景 | 期望 |',
    '| --- | --- |',
    '| 搜索框 | 焦点可见 |',
    '| 会话列表 | 顺序正确 |',
    '',
    '```',
    '搜索框 → 会话列表 → 返回按钮 → 搜索框 → 会话列表 → 返回按钮 → 搜索框 → 会话列表 → 返回按钮 → 搜索框',
    '```',
    '',
    '最后在 300px 窄栏里验证返回按钮。记录焦点落点，并附上可复现的测试步骤。',
  ] : [
    '## Audit keyboard navigation and focus order',
    '',
    'Cover search, conversation switching and narrow layouts. Press **Tab** from search, then press `Enter` to open the selected conversation.',
    '',
    '- Search box',
    '- Conversation list',
    '- Back button',
    '',
    '| Case | Expected |',
    '| --- | --- |',
    '| Search | Focus is visible |',
    '| List | Order is correct |',
    '',
    '```',
    'search -> conversation list -> back -> search -> conversation list -> back -> search -> conversation list -> back -> search',
    '```',
    '',
    'At 300px, check where focus lands after going back. Include reproducible steps.',
  ]
  Object.assign(live, { taskText: taskText.join('\n\n'), title: truncateText(taskText.join(' '), 110) })
  done.taskText = done.title + '\n' + (zh ? '覆盖浅色与深色主题。' : 'Cover both light and dark modes.')
  if (expanded) {
    done.control = { turnCount: 2, recovered: true }
    done.steps = [
      { kind: 'user', text: done.title }, { kind: 'assistant', text: done.summary },
      { kind: 'user', text: zh ? '检查主题。' : 'Check both themes.' },
    ]
  }
  done.summary = [
    zh ? '## 侧栏主题检查' : '## Sidebar theme audit',
    zh ? '两种主题下的 **键盘焦点** 都清晰可见。' : '**Keyboard focus** is visible in both themes.',
    zh ? '- 搜索框使用 `focus-ring` 标记焦点。' : '- Search uses `focus-ring` for keyboard focus.',
    zh ? '- 会话列表沿用系统分隔线颜色。' : '- List rows use the system border color.',
    '```css', '.search:focus-visible {', '  outline: 2px solid var(--dsw-alias-state-focus-ring);', '}', '```',
    zh ? '[查看焦点样式说明](https://developer.mozilla.org/zh-CN/docs/Web/CSS/:focus-visible)'
      : '[Focus style reference](https://developer.mozilla.org/en-US/docs/Web/CSS/:focus-visible)',
  ].join('\n')
  const escape = s => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;')
  function markup(node) {
    if (Array.isArray(node)) return node.map(markup).join('')
    if (!node?.type) return typeof node === 'string' || typeof node === 'number' ? escape(node) : ''
    const { type, props, children } = node
    if (typeof type === 'function') {
      const render = app.mount(type, props)
      let tree = render()
      if (type === app.RunCard) {
        if (props.run === done && !collapseReply) byClass(tree, 'agm-card-head').props.onClick()
        if (props.run === live && expanded) byClass(tree, 'agm-expand-btn').props.onClick()
        tree = render()
      }
      return markup(tree)
    }
    const attrs = Object.entries(props).filter(([k, v]) => !['key', 'ref', 'style'].includes(k)
      && v != null && typeof v !== 'function' && (v !== false || k.startsWith('aria-')))
      .map(([k, v]) => ' ' + (k === 'className' ? 'class' : k.replace(/[A-Z]/g, c => '-' + c.toLowerCase())) + '="' + escape(v) + '"').join('')
    const start = '<' + type + attrs + '>'
    if (['input', 'hr'].includes(type)) return start
    return start + (type === 'style' ? children.join('') : markup(children)) + '</' + type + '>'
  }
  return conversationHostMarkup(app.t('section.title'), markup(app.mount(app.ConversationWorkspace, { monitorSessionId: 'current' })()))
}

function measure() {
  const panel = document.querySelector('.host-panel')
  const title = document.querySelector('.agm-title-text')
  const preview = document.querySelector('.agm-head-summary')
  const button = document.querySelector('.agm-expand-btn')
  const results = []
  for (const theme of ['light', 'dark']) for (const width of [280, 300, 580, 720, 900]) {
    panel.style.width = width + 'px'
    document.body.dataset.theme = theme
    const fits = () => [...panel.querySelectorAll('.agm-conversation-pane, .agm-turn, .agm-title, .agm-title-text, .agm-expand-btn, .agm-reply, .agm-summary-text, .agm-md, .agm-head-summary')]
      .every(el => !el.getClientRects().length || (el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1))
    const normal = fits()
    const original = title.innerHTML
    const lines = Math.round(title.clientHeight / parseFloat(getComputedStyle(title).lineHeight))
    title.textContent = 'x'.repeat(20000)
    const extra = document.createTextNode('x'.repeat(4000))
    if (preview) preview.prepend(extra)
    const long = fits()
    extra.remove()
    title.innerHTML = original
    const code = document.querySelector('.agm-md-pre')
    const bubbles = [...panel.querySelectorAll('.agm-title[data-turn], .agm-summary[data-turn]')]
    const paired = bubbles.length === 4 && bubbles.every((el, i) =>
      el.matches(i % 2 ? '.agm-summary' : '.agm-title') && el.clientHeight > 0 &&
      (!i || el.getBoundingClientRect().top >= bubbles[i - 1].getBoundingClientRect().bottom))
    results.push({ width, theme, normal, long, lines, paired, scroll: code && code.scrollWidth > code.clientWidth,
      compact: preview && !/##|\*\*|`/.test(preview.textContent) && preview.textContent.includes('focus-ring')
        && getComputedStyle(preview).webkitLineClamp === '4' && preview.clientHeight > 0
        && preview.clientHeight <= 4 * parseFloat(getComputedStyle(preview).lineHeight) + 1,
      toggle: button.clientWidth > 0 && button.scrollHeight <= button.clientHeight + 1 })
  }
  document.getElementById('result').textContent = JSON.stringify(results)
}

test('Chromium keeps expanded and preview tasks, Markdown and code scrolling within 280–900px', () => {
  const browser = findChromiumBrowser()
  assert.ok(browser)
  const dir = path.resolve('verification/task-detail')
  fs.mkdirSync(dir, { recursive: true })
  const temp = fs.mkdtempSync(path.join(dir, 'chromium-'))
  const file = path.join(temp, 'fixture.html')
  function render(html, ...args) {
    fs.writeFileSync(file, html)
    const result = spawnSync(browser, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
      '--user-data-dir=' + path.join(temp, 'profile'), ...args, pathToFileURL(file).href,
    ], { encoding: 'utf8', timeout: 45000, maxBuffer: 8 * 1024 * 1024, windowsHide: true })
    assert.equal(result.status, 0, result.error?.message || result.stderr)
    return result.stdout
  }
  try {
    for (const lang of ['zh', 'en']) for (const mode of ['task', 'markdown', 'preview']) {
      const expanded = mode === 'task'
      const header = '<!doctype html><meta charset="utf-8"><style>' + conversationHostCSS + '</style>'
        + '<body data-theme="' + (lang === 'zh' ? 'light' : 'dark') + '">'
      const page = header + workspaceMarkup(lang, expanded, mode === 'preview')
      const dump = render(page + '<pre id="result" hidden></pre><script>(' + measure + ')()</script>', '--window-size=1000,980', '--dump-dom')
      const results = JSON.parse(/<pre id="result" hidden="">(.*?)<\/pre>/.exec(dump)[1])
      assert.equal(results.length, 10)
      for (const row of results) {
        const hint = JSON.stringify({ lang, mode, ...row })
        assert.ok(row.normal && row.long && row.toggle, hint)
        assert.ok(expanded ? row.lines >= 5 : row.lines <= 4, hint)
        if (expanded) assert.ok(row.paired, hint)
        if (mode === 'preview') assert.ok(row.compact, hint)
        else if (row.width <= 300) assert.ok(row.scroll, hint)
      }
      if (process.env.AGM_TASK_SCREENSHOTS === '1') {
        const wide = mode === 'markdown'
        const name = mode + (wide ? '-860-' : '-300-') + lang
        const output = path.join(dir, name + '.png')
        // Desktop Chromium enforces a minimum window width even for small screenshots.
        const narrow = '<style>.host-panel{width:300px}</style>'
        render(page + (wide ? '' : narrow), '--window-size=' + (wide ? '860,1140' : '300,1120'), '--screenshot=' + output)
        assert.ok(fs.statSync(output).size > 10000)
      }
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 6 })
  }
})
