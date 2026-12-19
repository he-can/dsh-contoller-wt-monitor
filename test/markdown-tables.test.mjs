import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { findChromiumBrowser } from '../test-fixtures/chromium.mjs'
import { conversationHostCSS } from '../test-fixtures/conversation-workspace.mjs'

const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')

function markdownClient() {
  const React = { createElement: (type, props, ...children) => ({ type, props: props || {}, children }) }
  const ctx = vm.createContext({
    window: { __ModuleLoader__: { load: mod => mod.factory(() => React) } },
    snapshot: () => ({}),
  })
  vm.runInContext(source.replace(/    return \{\r?\n      inject:/, `
    useMonitorPoll = url => ({ snapshot: snapshot(url) })
    globalThis.components = { renderMarkdown, markdownPreview, zh, en }
    return {
      inject:`), ctx)
  return ctx.components
}

const { renderMarkdown, markdownPreview } = markdownClient()

const find = (tree, match) => Array.isArray(tree) ? tree.flatMap(node => find(node, match))
  : tree?.type ? [...(match(tree) ? [tree] : []), ...find(tree.children, match)] : []
const byClass = (tree, name) => find(tree, node => node.props.className === name)[0]
const tags = (tree, name) => find(tree, node => node.type === name)
const textOf = tree => Array.isArray(tree) ? tree.map(textOf).join('')
  : tree?.type ? textOf(tree.children) : String(tree ?? '')
const rowsOf = wrap => tags(tags(wrap, 'tbody')[0], 'tr')

test('GFM pipe tables render header alignment and inline marks', () => {
  const tree = renderMarkdown(['| 列 A | 列 B | 列 C |', '| :--- | :---: | ---: |',
    '| **x** | `y` | [site](https://example.com) |', '| a | b | c |'].join('\n'))
  const wrap = byClass(tree, 'agm-md-table-wrap')
  assert.ok(wrap)
  assert.equal(wrap.type, 'div')
  assert.equal(byClass(tree, 'agm-md-table').type, 'table')
  assert.equal(tags(wrap, 'table').length, 1)
  assert.equal(tags(wrap, 'thead').length, 1)
  assert.equal(tags(wrap, 'tbody').length, 1)
  const th = tags(wrap, 'th')
  assert.deepEqual(th.map(textOf), ['列 A', '列 B', '列 C'])
  assert.deepEqual(th.map(node => node.props['data-align']), ['left', 'center', 'right'])
  assert.deepEqual(th.map(node => node.props.style && node.props.style.textAlign), ['left', 'center', 'right'])
  const body = rowsOf(wrap)
  assert.equal(body.length, 2)
  assert.equal(tags(body[0], 'td').length, 3)
  assert.equal(textOf(tags(body[0], 'strong')[0]), 'x')
  assert.equal(textOf(tags(body[0], 'code')[0]), 'y')
  assert.equal(tags(body[0], 'a')[0].props.href, 'https://example.com')
  assert.equal(tags(body[0], 'a')[0].props.rel, 'noopener noreferrer')
  assert.deepEqual(tags(body[1], 'td').map(textOf), ['a', 'b', 'c'])
})

test('tables work without outer pipes and default alignment stays left', () => {
  const tree = renderMarkdown('列 A | 列 B\n:--- | ---:\n**x** | `y`')
  const wrap = byClass(tree, 'agm-md-table-wrap')
  assert.ok(wrap)
  assert.deepEqual(tags(wrap, 'th').map(textOf), ['列 A', '列 B'])
  assert.deepEqual(tags(wrap, 'th').map(node => node.props['data-align']), ['left', 'right'])
  assert.equal(textOf(tags(rowsOf(wrap)[0], 'strong')[0]), 'x')
  assert.equal(textOf(tags(rowsOf(wrap)[0], 'code')[0]), 'y')
  const plain = renderMarkdown('a | b\n--- | ---\n1 | 2')
  const pwrap = byClass(plain, 'agm-md-table-wrap')
  assert.ok(pwrap)
  assert.deepEqual(tags(pwrap, 'th').map(node => node.props['data-align']), [undefined, undefined])
  assert.equal(tags(pwrap, 'th')[0].props.style, undefined)
  assert.deepEqual(tags(rowsOf(pwrap)[0], 'td').map(textOf), ['1', '2'])
})

test('table cells honor escaped pipes, inline code pipes and ragged rows', () => {
  const tree = renderMarkdown(['| 表达式 | 说明 |', '| --- | --- |', '| a \\| b | `x | y` |',
    '| c | d | extra |', '| f |'].join('\n'))
  const body = rowsOf(byClass(tree, 'agm-md-table-wrap'))
  assert.equal(body.length, 3)
  assert.deepEqual(tags(body[0], 'td').map(textOf), ['a | b', 'x | y'])
  assert.equal(textOf(tags(body[0], 'code')[0]), 'x | y')
  assert.deepEqual(tags(body[1], 'td').map(textOf), ['c', 'd'])
  assert.deepEqual(tags(body[2], 'td').map(textOf), ['f', ''])
  const padded = renderMarkdown('| only |\n| --- | --- |\n| x |')
  const pwrap = byClass(padded, 'agm-md-table-wrap')
  assert.deepEqual(tags(pwrap, 'th').map(textOf), ['only', ''])
  assert.deepEqual(tags(rowsOf(pwrap)[0], 'td').map(textOf), ['x', ''])
})

test('invalid delimiters and lone pipe lines stay text and block rendering resumes', () => {
  for (const text of ['| a | b |', 'a | b', '| a | b |\n| --- | nope |\n| 1 | 2 |',
    '| a | b |\n| --- | --- |x', '| a | b |\nplain line']) {
    assert.equal(tags(renderMarkdown(text), 'table').length, 0, text)
  }
  const rule = renderMarkdown('a\n---\nb')
  assert.equal(tags(rule, 'table').length, 0)
  assert.equal(tags(rule, 'hr').length, 1)
  assert.deepEqual(tags(rule, 'p').map(textOf), ['a', 'b'])
  const empty = renderMarkdown('| a |\n| --- |')
  const ewrap = byClass(empty, 'agm-md-table-wrap')
  assert.ok(ewrap)
  assert.equal(rowsOf(ewrap).length, 0)
  assert.deepEqual(tags(ewrap, 'th').map(textOf), ['a'])
  const after = renderMarkdown('| a | b |\n| --- | --- |\n| 1 | 2 |\n\nAfter **bold** and [link](https://example.com).')
  assert.equal(tags(after, 'table').length, 1)
  assert.equal(tags(after, 'p').length, 1)
  assert.ok(textOf(tags(after, 'p')[0]).includes('After bold and link.'))
  assert.equal(tags(after, 'p')[0].children.length > 0, true)
  const tight = renderMarkdown('| a | b |\n| --- | --- |\n| 1 | 2 |\nAfter text')
  assert.equal(tags(tight, 'table').length, 1)
  assert.equal(tags(tight, 'p').length, 1)
  assert.ok(textOf(tight).includes('After text'))
})

test('table cells keep raw HTML text and reject unsafe link schemes', () => {
  const html = '<img src=x onerror=alert(1)>'
  const tree = renderMarkdown(['| 列 | 内容 |', '| --- | --- |',
    `| ${html} | [bad](javascript:alert(1)) [data](data:text/html,x) [ok](https://example.com) |`].join('\n'))
  assert.equal(tags(tree, 'img').length, 0)
  assert.deepEqual(tags(tree, 'a').map(node => node.props.href), ['https://example.com'])
  assert.ok(textOf(tree).includes(html))
  assert.ok(textOf(tree).includes('[bad](javascript:alert(1))'))
  assert.ok(textOf(tree).includes('[data](data:text/html,x)'))
})

test('collapsed preview flattens table rows without delimiter syntax and stays bounded', () => {
  const text = ['| 列 A | 列 B |', '| :--- | ---: |', '| **x** | `y` |', '| a | b |'].join('\n')
  const nodes = markdownPreview(text)
  const plain = textOf(nodes)
  assert.equal(nodes[0].type, 'strong')
  assert.ok(plain.includes('列 A · 列 B'))
  assert.ok(plain.includes('x · y'))
  assert.equal(plain.includes('---'), false)
  assert.equal(plain.includes('|'), false)
  assert.equal(tags(nodes, 'table').length, 0)
  const many = ['| H1 | H2 |', '| --- | --- |',
    ...Array.from({ length: 30 }, (_, i) => `| r${i} | v${i} |`)].join('\n')
  const bounded = textOf(markdownPreview(many))
  assert.ok(bounded.includes('…'))
  assert.ok(bounded.includes('r4'))
  assert.equal(bounded.includes('r5'), false)
  assert.ok(bounded.split('\n').length <= 8)
})

test('table styles use theme tokens and wrap in a bounded scroll container', () => {
  const cssStart = source.indexOf('const CSS = `')
  const cssEnd = source.indexOf('`', cssStart + 13)
  const css = source.slice(cssStart + 13, cssEnd)
  assert.equal(/#[0-9a-fA-F]{3,8}|%23[0-9a-fA-F]{3,8}|rgba?\(/.test(css), false, 'no hardcoded colors')
  assert.match(css, /\.agm-md-table-wrap\s*\{[^\n]*max-width:\s*100%[^\n]*min-width:\s*0[^\n]*overflow-x:\s*auto[^\n]*scrollbar-width:\s*thin/)
  assert.match(css, /\.agm-md-table\s*\{[^\n]*border-collapse:\s*collapse[^\n]*border-spacing:\s*0/)
  assert.match(css, /\.agm-md-table th, \.agm-md-table td\s*\{[^\n]*var\(--dsw-alias-border-l2\)[^\n]*vertical-align:\s*top/)
  assert.match(css, /\.agm-md-table th\s*\{[^\n]*var\(--dsw-alias-bg-layer-[23]/)
  assert.match(css, /\.agm-md-table th\s*\{[^\n]*font-weight:\s*600/)
})

const wideTable = [
  '## 接口回归结果',
  '',
  '| 用例 | 负责人 | 环境 | 状态 | 说明 | 更新时间 |',
  '| :--- | :---: | :--- | :---: | :--- | ---: |',
  '| 会话列表分组与键盘导航 | 张三 | Windows 11 · Chrome 142 | 通过 | 长文本验证表格在窄列内部横向滚动而不是撑破卡片容器：这里补充更多说明文字，确保这张表在 860 像素宽的面板里仍然超出可用宽度并触发内部滚动 | 2026-12-19 20:31 |',
  '| 深色主题与中英文混排 | 李四 | macOS 15 · Safari 19 | 通过 | 表头、边框、对齐与隔行底色都应保持主题 token 一致：再补充一段较长的中英文 mixed content 说明，验证宽表滚动条只出现在自身容器内 | 2026-12-19 20:32 |',
  '| 300px 窄栏滚动 | 王五 | Android · Chrome 141 | 待复核 | 宽度受限时只允许表格自身的滚动容器出现横向滚动条：补充文字用于拉宽整张表以覆盖 860px 面板下的几何检查 | 2026-12-19 20:33 |',
].join('\n')

function escapeHtml(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

function toHtml(node) {
  if (Array.isArray(node)) return node.map(toHtml).join('')
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node !== 'object') return escapeHtml(node)
  const props = node.props || {}
  const attrs = Object.entries(props).filter(([key, value]) => key !== 'key' && value != null && typeof value !== 'function')
    .map(([key, value]) => {
      if (key === 'style') {
        return ' style="' + Object.entries(value).map(([name, text]) =>
          name.replace(/[A-Z]/g, c => '-' + c.toLowerCase()) + ':' + text).join(';') + '"'
      }
      return ' ' + (key === 'className' ? 'class' : key) + '="' + escapeHtml(value) + '"'
    }).join('')
  return '<' + node.type + attrs + '>' + toHtml(node.children) + '</' + node.type + '>'
}

function measureTable() {
  const panel = document.querySelector('.host-panel')
  const summary = document.querySelector('.agm-summary-text')
  const md = document.querySelector('.agm-md')
  const wrap = document.querySelector('.agm-md-table-wrap')
  const table = document.querySelector('.agm-md-table')
  const doc = document.documentElement
  const box = el => el.getBoundingClientRect()
  document.getElementById('result').textContent = JSON.stringify({
    panelWidth: panel.clientWidth,
    summaryWidth: summary.clientWidth,
    wrapWidth: wrap.clientWidth,
    wrapScrollWidth: wrap.scrollWidth,
    wrapScrollable: wrap.scrollWidth > wrap.clientWidth + 1,
    wrapOverflowX: getComputedStyle(wrap).overflowX,
    wrapRight: box(wrap).right,
    summaryRight: box(summary).right,
    summaryFits: summary.scrollWidth <= summary.clientWidth + 1,
    mdFits: md.scrollWidth <= md.clientWidth + 1,
    docFits: doc.scrollWidth <= doc.clientWidth + 1,
    bodyFits: document.body.scrollWidth <= doc.clientWidth + 1,
    tableWidth: box(table).width,
    borderCollapse: getComputedStyle(table).borderCollapse,
    headerAligns: [...document.querySelectorAll('.agm-md-table th')].map(el => getComputedStyle(el).textAlign),
    headerBg: getComputedStyle(document.querySelector('.agm-md-table th')).backgroundColor,
    cellBorder: getComputedStyle(document.querySelector('.agm-md-table td')).borderTopWidth,
  })
}

test('Chromium keeps table scrolling inside its wrapper at 300px and 860px', () => {
  const browser = findChromiumBrowser()
  assert.ok(browser)
  const dir = path.resolve('verification/markdown-tables')
  fs.mkdirSync(dir, { recursive: true })
  const temp = fs.mkdtempSync(path.join(dir, 'chromium-'))
  const file = path.join(temp, 'fixture.html')
  try {
    for (const width of [300, 860]) for (const theme of ['light', 'dark']) {
      const html = '<!doctype html><meta charset="utf-8"><style>' + conversationHostCSS + '\n'
        + source.slice(source.indexOf('const CSS = `') + 13, source.indexOf('`', source.indexOf('const CSS = `') + 13))
        + '</style><body data-theme="' + theme + '"><div class="host-panel" style="width:' + width + 'px">'
        + '<div class="agm-summary-text">' + toHtml(renderMarkdown(wideTable)) + '</div></div>'
        + '<pre id="result" hidden></pre><script>(' + measureTable.toString() + ')()</script></body>'
      fs.writeFileSync(file, html)
      const result = spawnSync(browser, [
        '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
        '--user-data-dir=' + path.join(temp, 'profile'), '--window-size=1000,980', '--dump-dom', pathToFileURL(file).href,
      ], { encoding: 'utf8', timeout: 45000, maxBuffer: 8 * 1024 * 1024, windowsHide: true })
      assert.equal(result.status, 0, result.error?.message || result.stderr)
      const rendered = JSON.parse(/<pre id="result" hidden="">(.*?)<\/pre>/.exec(result.stdout)[1])
      const hint = JSON.stringify({ width, theme, rendered })
      assert.equal(rendered.panelWidth, width, hint)
      assert.equal(rendered.wrapOverflowX, 'auto', hint)
      assert.ok(rendered.wrapScrollable, hint)
      assert.ok(rendered.wrapRight <= rendered.summaryRight + 1, hint)
      assert.ok(rendered.summaryFits && rendered.mdFits && rendered.docFits && rendered.bodyFits, hint)
      assert.equal(rendered.borderCollapse, 'collapse', hint)
      assert.deepEqual(rendered.headerAligns, ['left', 'center', 'left', 'center', 'left', 'right'], hint)
      assert.equal(rendered.cellBorder, '1px', hint)
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 6 })
  }
})
