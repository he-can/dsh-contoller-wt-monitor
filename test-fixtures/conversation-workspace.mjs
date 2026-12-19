export function conversationFixture(lang, extra = 0) {
  const zh = lang === 'zh'
  const generatedAt = new Date('2026-12-19T08:42:20+08:00').getTime()
  const make = (sessionId, workspace, zhTitle, enTitle, status, minutes, additions = {}) => ({
    sessionId, isCurrent: sessionId === 'current', workspace, title: zh ? zhTitle : enTitle,
    status, updatedAt: generatedAt - minutes * 60000, runCount: 1, runningCount: status === 'running' ? 1 : 0,
    harness: 'codex', model: 'gpt-5.4', effort: 'high', ...additions,
  })
  const conversations = [
    make('current', 'design-system', '核对组件库的键盘导航与焦点顺序', 'Audit keyboard navigation and focus order', 'running', 0, { worktree: true, runCount: 2 }),
    make('history', 'design-system', '整理对话组件的响应式样式', 'Refine responsive conversation styles', 'done', 20),
    make('tokens', 'design-system', '同步深色主题的颜色变量', 'Sync dark theme color tokens', 'done', 48, { harness: 'antigravity', model: 'Gemini 3.1 Pro' }),
    make('search', 'docs-portal', '验证搜索页在窄屏下的排版', 'Check search layout at narrow widths', 'failed', 90),
    make('landing', 'docs-portal', '检查文档首页的导航结构', 'Review documentation navigation', 'interrupted', 122),
    make('local', '', '汇总本周组件测试结果', 'Summarize this week’s component tests', 'done', 185),
  ]
  for (let i = 0; i < extra; i += 1) {
    conversations.push(make('extra-' + i, 'test-matrix', '补充回归场景 ' + i, 'Cover regression scenario ' + i, 'done', 240 + i))
  }
  const toRun = (item, override = {}) => ({
    key: 'launch:' + item.sessionId, launchId: item.sessionId, title: item.title, launched: true, matched: true,
    harness: item.harness, model: item.model, effort: item.effort, status: item.status, updatedAt: item.updatedAt,
    startedAt: item.updatedAt - 176000, summary: zh ? '已验证移动端布局和焦点顺序。' : 'Verified mobile layout and focus order.',
    steps: [], tokens: { input: 2600, cacheRead: 1800, output: 420, total: 4820 }, ...override,
  })
  const progress = {
    index: 2, kind: 'assistant', at: generatedAt - 20000,
    text: zh ? '按钮和搜索框的键盘路径已核对。我正在验证切换会话后，焦点是否会落在内容标题上。'
      : 'I checked the keyboard path through the buttons and search. I’m verifying that focus lands on the title after switching conversations.',
  }
  const current = toRun(conversations[0], {
    title: zh ? '核对组件库的键盘导航与焦点顺序，覆盖搜索、会话切换和小屏返回。' :
      'Audit keyboard navigation and focus order across search, conversation switching, and narrow layouts.',
    shortId: 'e4a921', summary: '', cancellable: true, lastStep: progress, steps: [progress], stepCount: 1,
    control: { turnCount: 1 }, tokens: { input: 8300, cacheRead: 3900, output: 812, total: 13012 },
    context: { used: 12400, window: 128000, percent: 9.7 },
    outputSummary: { available: true, counts: { command: 1, test: 1, diff: 1 }, total: 3, revision: 1 },
  })
  const previous = toRun(conversations[2], {
    key: 'launch:previous', shortId: 'b107aa', title: zh ? '梳理侧栏导航需要使用的主题变量' : 'Map the theme tokens used by sidebar navigation',
    summary: zh ? '已梳理背景、分隔线和焦点颜色，并列出浅色与深色主题的验证项。' :
      'Mapped surfaces, separators, and focus colors, and listed the checks for both themes.',
  })
  const snapshot = (sessionId, runs) => ({
    generatedAt, poll: { intervalMs: 1000 }, runs,
    session: { id: sessionId, logFound: true, matchedCount: runs.length },
  })
  const states = Object.fromEntries(conversations.map(item => [item.sessionId, snapshot(item.sessionId, [toRun(item)])]))
  states.current = snapshot('current', [current, previous])
  states.history.runs[0].summary = zh ? '已完成响应式样式整理，窄栏返回后保留选中的会话。'
    : 'The responsive styles are complete. Returning to the narrow list preserves the selected conversation.'
  return { list: { generatedAt, currentSessionId: 'current', conversations }, states }
}

export const conversationHostCSS = `
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  --dsw-font-family: "Segoe UI", "Microsoft YaHei", sans-serif;
  --dsw-font-mono: Consolas, monospace;
  --dsw-alias-state-business-primary: #2764bc; --dsw-alias-state-business-tertiary: #e3eeff;
  --dsw-alias-state-success-primary: #227652; --dsw-alias-state-success-tertiary: #dfefe5;
  --dsw-alias-state-error-primary: #ba463c; --dsw-alias-state-warn-primary: #a25e12;
  --dsw-alias-state-warn-tertiary: #f3e7d4; --dsw-alias-state-warn-label: #865211;
  --dsw-alias-state-focus-ring: #2764bc; --dsw-alias-label-primary: #242a33;
  --dsw-alias-label-secondary: #485466; --dsw-alias-label-tertiary: #67758b;
  --dsw-alias-label-primary-foreground: #fff; --dsw-alias-border-l1: #e5e2db;
  --dsw-alias-border-l2: #d4d0c7; --dsw-alias-border-l3: #b9b4a9;
  --dsw-alias-bg-base: #fffefa; --dsw-alias-bg-layer-1: #fffefa;
  --dsw-alias-bg-layer-2: #f8f7f3; --dsw-alias-bg-layer-3: #eeebe3;
  --dsw-alias-interactive-bg-hover: #eae8e0;
  background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary);
  font-family: var(--dsw-font-family);
}
body[data-theme=dark] {
  color-scheme: dark;
  --dsw-alias-state-business-primary: #8dbaff; --dsw-alias-state-business-tertiary: #253e66;
  --dsw-alias-state-success-primary: #74ca9c; --dsw-alias-state-success-tertiary: #1f3c36;
  --dsw-alias-state-error-primary: #ff958d; --dsw-alias-state-warn-primary: #f0bb72;
  --dsw-alias-state-warn-tertiary: #423525; --dsw-alias-state-warn-label: #f0bb72;
  --dsw-alias-state-focus-ring: #8dbaff; --dsw-alias-label-primary: #edeff6;
  --dsw-alias-label-secondary: #b2bfd3; --dsw-alias-label-tertiary: #8d9bb2;
  --dsw-alias-border-l1: #2d384b; --dsw-alias-border-l2: #40506a; --dsw-alias-border-l3: #647790;
  --dsw-alias-bg-base: #151c29; --dsw-alias-bg-layer-1: #161f2e;
  --dsw-alias-bg-layer-2: #1c2637; --dsw-alias-bg-layer-3: #28364b;
  --dsw-alias-interactive-bg-hover: #29394e;
}
.host-panel { position: relative; display: flex; flex-direction: column; height: 100vh; min-width: 0; overflow: clip; }
.host-panel-body, .host-surface { display: flex; flex: auto; min-width: 0; min-height: 0; }
.host-tab-layout { display: grid; flex: auto; grid-template-rows: minmax(0, 1fr); min-width: 0; min-height: 0; }
.host-tab-cell { display: flex; min-width: 0; min-height: 0; }
.host-tab { display: flex; flex: auto; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden; }
.host-tab-header { flex: none; height: 38px; padding: 9px 14px; font-size: 13px; font-weight: 600; border-bottom: 1px solid var(--dsw-alias-border-l2); }
.host-tab-host-body { position: relative; flex: auto; min-width: 0; min-height: 0; overflow: auto; }
.host-tab-body { display: flex; flex-direction: column; height: 100%; min-width: 0; min-height: 0; overflow: hidden; }
`

export function conversationHostMarkup(label, content = '') {
  return `<div class="host-panel"><div class="host-panel-body"><div class="host-surface">
  <div class="host-tab-layout"><div class="host-tab-cell"><div class="host-tab">
    <div class="host-tab-header">${label}</div>
    <div class="host-tab-host-body"><div class="host-tab-body">
      <div data-slot="sidebar.right.pane.tab" style="display:contents" id="root">${content}</div>
    </div></div>
  </div></div></div></div></div></div>`
}
