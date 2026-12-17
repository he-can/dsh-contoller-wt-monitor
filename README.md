# Antigravity 与 Codex 监控插件

一个 DSH bundle。它在会话面板中新增 **外部运行** 分区：监控**当前会话发起**的 Antigravity 与 Codex 运行记录，并让用户设置这两个外部 agent 的默认模型、默认思考强度、运行权限与子代理限制，供 AI 调用外部 agent 时使用。同一个面板也可以在右侧边栏以 **外部运行** 标签页打开。

当前版本**不再提供用户手动填写任务的启动表单**，Host 也不再注册面向客户端的 `POST /antigravity-monitor/launch` 路由。派发外部 agent 任务只通过下面两个模型可见的工具完成。

## 显示位置

在 Chat 视图的标题栏打开会话面板（会话工具按钮旁边的面板开关）。该分区显示：

- harness、简短的外部会话 id、状态（running / done / failed）、模型与思考强度，
- 总结：已完成运行的最终回答文本（Antigravity 取最后一个不带工具调用的 assistant 回答；Codex 取最后一个 assistant 消息；数据层最多 4000 字符）。展开时显示在卡片内容最上方（带「总结」标签，长文本区可滚动），收起时在卡片头下方显示总结开头（最多两行截断）；没有总结时收起态退回显示最后一步。launcher 记录中的最终回答会在日志 run 缺少总结时补上。
- 最后一步，以及带工具名和紧凑参数的步骤列表、每步状态、耗时与增量、思考摘要，
- token 总计（输入、缓存读取、输出）以及任何错误。
- 上下文占用（数据源提供时）：在 token 行下方显示「上下文 used / window (percent%)」；窗口未知时显示「上下文 used（窗口未知）」；无数据时不显示。它不改变累计 token 统计，来源见下文「数据来源」。

运行中的卡片在疑似卡住或疑似死循环时会在卡片头下方、操作区上方显示可见的警告标记（收起时也可见）；警告本身只做标记，但告警提醒发出后若用户超过 `warningAutoStopAfterMs`（默认 5 分钟）未回复，Host 会自动停止该运行（下文「巡检警告」「主会话提醒」）。需要立即停止时仍可使用卡片上的「停止」按钮。

由本插件 Launcher 启动且仍在运行的卡片（运行中且带 `launchId` / `cancellable: true`）会显示 **停止** 按钮（位置在卡片头下方，点击不会折叠卡片）：点击后请求 `POST /antigravity-monitor/cancel`，请求中按钮禁用并显示「停止中…」，成功后显示「已请求停止」并等待轮询刷新为失败（`cancelled`），失败时在卡片内显示可读错误并可重试。DSH 原生 `subagent_antigravity` / `subagent_codex` 产生的纯日志运行没有进程句柄，不显示停止按钮。Launcher 记录与日志 run 合并前后卡片使用稳定的 `launch:<id>` key，展开状态与停止请求状态不会因合并而丢失；run 变为非 running 后清除「已请求停止」状态。

运行中的卡片默认展开；已完成（done）和失败（failed）的卡片默认收起。点卡片头可以手动展开或收起，运行中的卡片结束时会自动收起（手动切换过的状态会保留）。

面板和侧边栏标签页**只显示当前会话发起的外部运行**，不显示其它会话的运行。归属来自两条路径：

- AI 调用 `run_external_agent`：Launcher 在内存记录里保存调用方会话 id（`sessionId`），并优先按外部会话 id（其次按 prompt）与外部日志里的 run 去重合并，把该 run 绑定到发起会话；日志文件缺失或尚未落盘时显示内存里的运行记录。
- DSH 自带的 `subagent_antigravity` / `subagent_codex`：读取当前 DSH 会话日志中的工具调用参数，把 prompt 与外部日志里的第一条用户 prompt 做比较；`run_external_agent` 与 `start_external_agent` 也按参数 `agent`（或 `name`）映射到 Antigravity 或 Codex，Host/插件重启后后台启动的运行仍能按 prompt 归属到发起会话。

其它会话的运行、匹配不上的运行，以及没有有效 `sessionId` 的请求都不显示（`runs` 为空，不回退成全局列表）。

## 侧边栏标签页

侧边栏里的 **外部运行** 标签页显示与会话面板分区相同的内容（运行列表、折叠、模型与思考强度、默认模型设置），并绑定标签页所在会话：

- 在会话面板的「外部运行」分区点 **在侧边栏打开**；侧边栏未展开时会自动展开并聚焦该标签页，重复点击只聚焦同一个标签页。
- 或在右侧边栏的引导页（添加按钮打开的页面）里选择 **外部运行** 入口。
- 标签页跟随所在会话：切换 DSH 会话后显示新会话的运行列表与数据；面板占满侧边栏并可独立滚动。
- 关闭标签页、切换会话或卸载/重载插件时轮询会停止，不留定时器。
- 页面不可见（`document.hidden`）时轮询间隔降频为至少 5 秒；切回可见（`visibilitychange`）时立即刷新并恢复约 1 秒（或快照 `poll.intervalMs`）的间隔。没有 `document` 的环境保持原轮询行为。

## 巡检警告（watchdog）

Host 按 `watchdogIntervalMs`（默认 30 秒）定时巡检运行中的 run，计算并附加只读的 `warnings` 数据到面板状态（`GET /antigravity-monitor/state` 的快照 `runs[].warnings`）。巡检本身**不会修改 `status`、不会 abort/停止进程，也不影响并发计数**；只有告警提醒真正进入发起会话且用户在 `warningAutoStopAfterMs`（默认 5 分钟）内未响应时，才会按下文规则自动停止该 run。警告在卡片上显示，收起时同样可见。

| 警告 `code` | 触发条件 | 清除条件 |
| --- | --- | --- |
| `stalled` | run 为 `running` 且距最后一次可观察进展超过有效阈值：基础阈值为 `stallWarnAfterMs`（默认 180000，即 3 分钟；看不到日志的 launcher-only run 为 2 倍）；若最后一个含工具的步骤中仍有工具 `status === 'running'`（工具在途），有效阈值为 `max(基础阈值, 15 分钟)`。日志 run 以最近一次日志更新/新步骤/token 变化（以及 launcher 记录的外部 id 等启动进展）判断；合并视图里合成的 running updatedAt 不参与判断 | 有新的日志进展，或 run 变为 `done` / `failed` |
| `possibleLoop` | 最近步骤（最多 60 步）中工具调用按顺序出现同一 `name + args` 的**连续**重复达到 `loopWarnRepeats`（默认 5）次（中间允许夹着工具结果/助手步骤，但不跨不同参数的调用；只看末尾仍在持续的连续重复，被不同工具或参数调用打断即清除） | 重复中断或 run 结束 |

- 仅 `running` 的 run 会带警告；`done` / `failed` 的 `warnings` 恒为空数组。
- 看不到日志的 launcher-only running run 用启动时间/launcher 记录的最后活动时间判断 `stalled`，阈值放宽为 `stallWarnAfterMs` 的 2 倍，避免误报（无步骤时仍为 6 分钟）。
- 工具在途放宽：从步骤末尾向前找到最后一个 `tools` 非空的步骤，只要其中任一工具 `status === 'running'`，有效阈值 = `Math.max(基础阈值, IN_FLIGHT_STALL_WARN_MS)`，其中 `IN_FLIGHT_STALL_WARN_MS = 900000`（15 分钟）；只看最后一个含工具的步骤，后续无工具的 tool_result / assistant / thinking 步骤不会遮蔽该判定，更早步骤残留的 running 也不会永久锁死阈值。watchdog、`mergeLauncherRuns` / 面板快照与告警 episode 起点使用同一有效阈值。
- watchdog 每次巡检都会自行读取 `monitor.snapshot()` 刷新 run 与日志的匹配观测（与面板合并共用同一匹配/进展逻辑），不依赖面板轮询；合并函数 `mergeLauncherRuns` 仍为纯函数，不产生通知副作用。
- 每个 run 视图始终包含 `warnings`（无警告为 `[]`），跨会话合并时警告随各自 run 输出，不泄漏到其它会话。巡检定时器在插件启动时创建，插件卸载/`stop()` 时清理，重复启动不会创建多个定时器。
- 限制：这只是基于日志活动时间和工具调用参数重复的启发式提示，**无法真正判断语义上的循环**（例如不断换参数的无效重试不会触发 `possibleLoop`）；纯日志 run 仍会随 `staleAfterMs`（默认 5 分钟）被监控判为 `done` 并自动清除警告；无日志的 launcher-only run 也看不到真实步骤。警告本身不会立即停止运行；需要在超时前停止时请手动点击卡片上的「停止」按钮（或调用 `stop_external_agent` 工具）；只有在提醒真正进入会话后用户超时未响应才会自动停止该 Launcher run（下文），纯日志 run 没有进程句柄，无法通过插件停止。

### 主会话提醒

某个 running run 出现**新的警告 code** 时，watchdog 除了更新面板状态，还会向**发起该运行的 DSH 会话**推送一条提醒消息（默认启用，提醒进入会话后的自动停止超时由 `warningAutoStopAfterMs` 控制，默认 5 分钟）：

- 通知目标取自 run 的 `sessionId`（不是当前打开的面板会话，跨会话运行不会发错会话）：Host 通过 `ctx.get('agents')?.get(sessionId)` 获取该会话的 live Agent，再调用 `agent.followup(...)` 写入一条用户可见消息（`source.kind` 为 `antigravity-monitor`），排队下一轮并唤醒主会话（空闲会话也会被唤醒），让主会话的 AI 助手提醒用户。`agent.followup` 入队时会触发 `agent/inbox/inserted`，但消息要等主会话当前 turn/长工具结束后才作为 `session/event`（`type: 'user/message'`）真正进入会话并对用户可见；自动停止计时只在后者发生后才开始。
- 消息为中文，包含：`[外部运行告警]` 标题、harness、运行短 id、模型与思考强度、工作目录、`runId`、告警类型与详情（疑似卡住持续时长 / 疑似死循环的工具名与重复次数），并明确告诉主会话 AI 与用户「若用户在 N 分钟内未回复，系统会自动停止该运行；请提醒用户及时回应/确认；用户回复后不再自动停止；用户确认后仍可立即调用 `stop_external_agent({ runId })` 或在面板点击停止」（N 由 `warningAutoStopAfterMs` 换算为易读时长，默认「5 分钟」）。
- 去重与重新触发：仅当该 run 出现新的警告 code 时通知一次（`stalled` + `possibleLoop` 同时出现会合并为一条汇总当前全部警告的消息）；同一警告 episode 内，**已成功发出的**提醒不会重复推送，也不会重置/延长自动停止定时器；警告消失（有进展 / 不再重复）后再次出现会重新通知并重新计时；run 变为 `done` / `failed` / 取消后清理通知状态与定时器。
- 失败处理：若发起会话当前没有 live Agent（会话未打开 / 已关闭）、`agents` 服务不可用、`followup` 抛错或异步失败，本次提醒会被跳过并记入 Launcher 诊断（`launcher.diag`，不抛错）；该警告 code **不会被记为已通知**，下一个巡检周期继续重试（返回的 Promise 仍 pending 时不会重复发送）。面板警告、run 状态与后续巡检均不受影响，**不会启动自动停止计时器，也不会自动停止运行**。
- 提醒入队后若会话一直繁忙、Agent 被销毁或提醒始终没有真正进入会话（未收到对应的 `session/event` `user/message`），**不开始计时、不会自动停止**——这是有意语义：宁可不停，也不在用户尚未看到提醒时停止运行。

### 告警提醒后超时自动停止

- 配置：`warningAutoStopAfterMs`，默认 `300000`（5 分钟），范围 `5000–3600000`（5 秒–1 小时），在插件 Config / `cordis.patch.yml` 中设置；提醒文案按该值换算易读时长（如「5 分钟内未回复」）。
- 启动计时：仅当向发起会话的提醒成功发送（`notify` 无异常、无异步失败）**并且**该提醒真正进入会话——Host 在 `session/event` 收到 `type: 'user/message'` 且 `source.kind === 'antigravity-monitor'` 的消息，从消息文本的 `- runId：<runId>` 行匹配到该会话内仍 `running` 且 `warnings` 非空的对应 run——才对该 run 的当前告警 episode 启动一次性超时定时器。同一 episode 内多个 warning code 合并为一条提醒并共用一个定时器；同一警告持续期间后续巡检不会重复通知，也不会重置/延长定时器。
- 不启动计时：没有 live Agent、`agents` 服务不可用、`followup` 抛错或异步失败（下个巡检周期重试）；提醒仅入队但未真正进入会话（会话一直忙 / Agent 被销毁）、文本不含对应 runId、sessionId 不匹配，或警告已消失时，都不启动自动停止定时器、不自动停止，仅保留面板警告（失败时附带诊断记录）。
- 清除计时：警告消失（有进展 / 不再重复）、run 变为 `done` / `failed` / 被取消，或插件卸载/`stop()` 时清除定时器；之后同一 run 再次出现新告警 episode 时会重新通知并重新计时。
- 用户响应取消：计时窗口内，只要发起该 run 的 DSH 会话收到真实用户消息（`user/message` / `agent/inbox/inserted` 中 `message.source.kind === 'user'`，无论排队、进入 inbox 还是提交），即取消该会话对应 run 的自动停止定时器，运行继续；其它会话的用户消息不影响。插件自身提醒（`source.kind` 为 `antigravity-monitor`）、`schedule` 等其它 source 不算用户响应（插件的会话内提醒只用于启动计时）。为消除与巡检的竞态，Launcher 会为会话内所有 running run 记录最近真实用户回复时间；若回复时间不早于当前警告 episode 的开始时间（`stalled` 为最后进展时间加有效阈值（含工具在途的 15 分钟下限；无日志 run 基础阈值为 2 倍）；`possibleLoop` 为检测时刻），即使当时尚未检测到警告，武装计时时也视为用户已回应，直接取消该 episode、不武装。取消后该告警 episode 内不再自动停止，直到新 episode。
- 超时行为：定时器到点时，先用最新 `monitor.snapshot()` 刷新观测并重新计算该 run 的警告（快照失败只记诊断）：若警告已消失（例如最后 < `watchdogIntervalMs` 内有新进展），清空计时器与已通知 code、**不停止运行**；仍成立且 run 仍为 `running`、该 episode 未收到用户响应（未被取消）才自动停止：状态置为 `failed`、`errorCode` 为 `warningTimeout`、`error` 为英文说明 `The run was stopped automatically because no user response arrived after a warning.`、`errorDetail` 为空；立即 abort 并沿用现有子进程清理，清理定时器并结算 `run.promise`（等待中的 `wait_external_agent` 与阻塞调用立即返回失败）；面板显示可读错误（中文文案：告警提醒后用户超时未响应，运行已自动停止）。不影响其它 run，已结束的 run 不会被覆盖；自动停止会记入 `launcher.diag`（含 run 短 id 与 `warningTimeout`）。

## 后台运行完成通知

由 `start_external_agent` 启动的后台运行（`Launcher.startBackground`）进入终态（`done`，或 `failed`：取消、`warningTimeout`、超时、外部 agent 报错等）后，Host 会向**发起该运行的 DSH 会话**推送一条完成通知，主会话不再只能靠 `wait_external_agent` / `list_external_agent_runs` 查询：

- 范围：只通知 `start_external_agent` 的后台运行；阻塞工具 `run_external_agent`（`Launcher.runAndWait`）不通知（结果已在工具返回中）；插件卸载/`Launcher.stop()` 中止运行时不通知。
- 通知方式：与告警提醒共用同一 followup 实现（`ctx.get('agents')?.get(sessionId)` → `agent.followup(...)`），写入发起会话的 live Agent，`source.kind` 为 `antigravity-monitor-completion`（独立于用户消息 `user` 与告警提醒 `antigravity-monitor`）。该通知即使进入会话也**不**被当作真实用户回复（不会取消告警自动停止计时），也不会启动或重置告警自动停止计时器，不改变 run 的状态与 warnings。
- 消息内容（中文）：`[外部运行完成]` 标题；成功（`done`）给出最终回答摘要（复用 `clipSummary`，有界，最多 4000 字符）；失败给出 `errorCode`、`error` 与 `errorDetail`（截断至 500 字符）；每个运行列出状态、harness、运行短 id、完整 `runId`、模型与思考强度、工作目录、截断的任务标题，并说明这是插件自动通知而非用户回复、请主会话 AI 向用户汇报、完整结果可调用 `wait_external_agent({ runIds: [...] })`（消息末尾直接给出可复制的 runIds 数组）或 `list_external_agent_runs` 查看。
- 去重与合并：每个后台运行只通知一次（`finishRun` 被重复调用也不会重复通知），通知在 run 的终态与结果/错误字段确定之后才排队；同一会话内多个后台运行在 500 ms 窗口内先后结束时合并为一条 followup 消息（列出每个运行），不同会话各自发送；窗口为常量 `COMPLETION_BATCH_MS`（不提供用户配置）；定时器使用 `Launcher.timers` 并 `unref`。
- 已消费结果的抑制：`wait_external_agent` 返回时，对其中已终态（`status !== 'running'`）的运行抑制完成通知（若已在合并队列中会被移除，定时器无剩余项时立即清除）；仍 `running`（等待超时）的运行不受影响，之后真正完成仍会通知。`stop_external_agent` 返回停止结果时同样抑制该运行的通知；面板「停止」按钮（`POST /antigravity-monitor/cancel`）没有工具返回值，因此仍会通知（`failed` / `cancelled`）；`list_external_agent_runs` 不抑制通知。
- 失败处理：通知是信息性的，单次尝试不重试；若发起会话当前没有 live Agent（会话未打开/已关闭）、`agents` 服务不可用、`followup` 抛错或异步 reject，不会抛错、不改变 run 状态/warnings/告警计时，也不影响后续运行；失败记入 `launcher.diag`（`completion notify <短 id>: ...`），队列与定时器照常清理，后续运行仍会尝试通知。`Launcher` 构造参数 `notifyCompletion`（默认 `null`，回调签名 `(sessionId, text)`）为可选的完成通知回调；未注入时后台运行照常结束但不发送通知。

## 默认模型、权限与子代理设置

面板里的 **默认模型** 设置区（点击展开）有 Antigravity 和 Codex 各一行，可选择默认模型、默认思考强度、运行权限（只读 / 允许），并配置该 harness 的子代理限制后一起保存；Codex 每个模型支持的思考强度不同，切换模型时会同步更新思考强度选项。设置区还提供一个全局的「自动压缩阈值（token）」输入框（见下文「原生 auto-compaction 阈值」），与这些设置一起保存。

- 先显示、后台探测：展开后前端立即读取非阻塞 `GET /antigravity-monitor/options` 快照并先渲染完整可操作表单（优先使用已有/已保存值；冷启动用内置回退模型列表占位）。探测在 Host 后台只启动一次，前端在 `pending: true` 期间定时轻量轮询；此时表单只显示低调的「正在后台探测可用模型…」，不禁用选择、阈值、权限或子代理输入，也不把进行中显示成探测失败。最终成功时静默刷新为实时列表；只有最终确实失败（`source: fallback` 且 `pending: false`）才显示原有的回退警告。后台结果只刷新用户未修改的字段，不覆盖编辑中或刚保存的值。
- 刷新模型列表：默认模型卡片的固定标题栏始终渲染「刷新模型列表」按钮（带刷新图标、可访问名称与跳过缓存的 `title` 提示），折叠、首次加载、后台探测、live、回退失败、加载失败与保存期间都不消失，也不随内部表单滚动；窄右栏 `300px` / `313px` 下中英文标题与按钮不重叠、不截断。点击会按需自动展开卡片并发送一次 `GET /antigravity-monitor/options?...&refresh=1`，Host 跳过 5 分钟 live / 30 秒 fallback 缓存并只启动一个共享后台探测，立即返回 `pending: true` 与旧缓存（或内置占位）。刷新期间保留当前选项与用户编辑、表单仍可编辑，只显示探测中状态并隐藏旧的橙色回退警告；按钮保持可见但禁用/忙碌，连续点击、在途请求、pending 与保存中都不会重复触发。收到正常响应后清除强制刷新意图，后续 pending 轮询与保存后的对账均为普通 GET（不带 `refresh=1`）；网络或 HTTP 失败重试会保留 `refresh=1` 直到正常响应。最终 live 更新未编辑字段，最终失败重新显示回退警告；之后再次点击仍会真正重探，不会被旧 fallback 缓存挡住。
- 固定配置窗口：展开后的默认模型卡片是固定高度 `360px`（宽度随宿主）的窗口，标题栏固定可见（含始终显示的「刷新模型列表」按钮，折叠时也保留），只有 `.agm-defaults-form` 内容区在窗口内部滚动（细滚动条，滚轮/触控到边界不向外层链式滚动）。首次加载、后台探测、最终 live、最终 fallback 与保存提示等不同内容状态不会改变窗口外框或把整张卡片撑高；折叠后只保留标题栏并恢复自适应高度。窄右栏中权限仍保持左侧标签、右侧 112px 下拉的一行布局；极窄到放不下下拉固定宽度时才在窗口内折为两行并保持标签靠左、下拉靠右。
- 存储位置：插件自己的 JSON 文件 `$DSH_HOME/subagent-monitor/defaults.json`（未设置 `DSH_HOME` 时为 `~/.dsh/subagent-monitor/defaults.json`），结构为 `{ version, harnesses: {...}, autoCompactThresholdTokens? }`（阈值仅在面板保存后出现）。不写入 `~/.dsh/antigravity-monitor/`，也不修改 profile 的 `cordis.patch.yml`。
- 写入方式：先写同目录临时文件再重命名（原子写入）；读取时对缺失、损坏或形状不对的文件宽容处理，回退为没有保存值。
- 校验规则：当某个 harness 的选项探测成功且已完成（`source: live`）时，保存的 model 必须在可选模型列表中，effort 必须在该模型的可选思考强度列表中；当选项探测失败、使用内置回退列表时，允许保存格式合法的值但不做列表校验（界面会提示）。后台探测 `pending: true` 时，`POST /defaults` 不等待慢探测、也不因整张表单被锁而阻塞：已有可信 live 快照时按该快照校验，仅缓存占位或回退列表时沿用失败探测的信任规则，格式合法的保存值立即落盘；最终 live 到达后恢复列表校验与 `resolveDefaults`。`permission` 只接受 `readonly` / `allow`，非法值返回 `invalidPermission`。保存接口返回可读错误码。
- 默认值解析：没有保存过时使用探测结果里的默认值（current/default）；保存过就用保存的值。若之后选项探测成功但保存的模型/思考强度已不在实时列表中，则回退到探测默认值；探测失败时信任格式合法的保存值。运行权限按 harness 独立解析：已保存且合法的 `permission` 优先，否则回退插件 Config 的 `defaultPermission`（默认 `readonly`）。
- 选项探测结果缓存：两个 harness 都探测成功（`source: live`）时缓存 5 分钟；存在回退结果（探测失败）时仅缓存 30 秒以便更快重试探测。`force` 可跳过缓存。`Launcher.getOptions()` 保持原阻塞式语义（等待探测完成，供 AI 工具等调用方使用）；`getOptionsSnapshot()` 与面板 `GET /options` 使用非阻塞快照：冷启动、缓存过期或 `force: true` 时返回 `pending: true` 与可用缓存/内置占位并只启动一次共享后台探测，完成后返回 `pending: false` 与最终缓存。只要后台探测仍在途（包括在新鲜缓存之上发起的强制刷新），普通快照也保持 `pending: true`，避免轮询提前命中旧的新鲜缓存而误判完成。前端轮询请求去重，关闭、卸载或切换会话会取消定时器并忽略过期响应；只有 `refresh=1` 触发强制刷新，普通轮询与最终对账不带该参数。
- 模型与思考强度只影响 AI 工具的默认选择；`permission` 决定外部运行的实际权限；这些设置均不会改动 `~/.gemini` 或 `~/.codex` 的原生配置。

### 运行权限（每个 harness 独立）

| 字段 | 未保存时回退 | 取值 | 含义 |
| --- | --- | --- | --- |
| `permission` | 插件 Config 的 `defaultPermission`（默认 `readonly`） | `readonly` / `allow` | 外部 agent 运行时只读，或允许修改文件与执行命令 |

- 面板里按 harness 选择「只读 / 允许」，与默认模型一起保存在 `defaults.json` 的该 harness 条目中；保存时非法值返回 `invalidPermission`。旧版本写出的文件缺少该字段或值非法时读取不报错，解析时回退到 Config。
- 这是**用户级设置**：`run_external_agent` 的参数没有 `permission` 字段，AI 不能通过工具参数更改权限。

### 子代理限制（每个 harness 独立）

| 字段 | 默认值 | 取值范围 | 含义 |
| --- | --- | --- | --- |
| `allowSubagents` | `true` | 布尔 | 是否允许该外部 agent 再启动子代理 |
| `maxDepth` | `1` | 0–8 的整数 | 在该外部 agent 之下最多嵌套几层子代理。`0` = 不允许再启动子代理（等同于禁止）；`1` = 可启动直接子代理，但子代理不能再启动子代理 |
| `maxConcurrent` | `4` | 1–16 的整数 | 同时存活/运行的子代理数量上限（不包含发起任务的根 agent） |

- 这些值是**用户级设置**，不是 AI 工具参数：`run_external_agent` 的参数没有变化，AI 不能通过调用参数放宽限制。保存后下一次运行立即生效，不需要重启。
- 与默认模型一起保存在 `$DSH_HOME/subagent-monitor/defaults.json` 的每个 harness 条目里。旧版本写出的文件只有 `model`/`effort`（可能还有可选的 `permission`），读取时缺少的子代理字段按默认值补齐；字段类型/范围不合法的已保存值也会回退到默认值。
- 写入/读取接口会校验范围，非法值返回 `invalidAllowSubagents` / `invalidMaxDepth` / `invalidMaxConcurrent`；面板在输入框失焦和保存时也会校验并显示可读提示。
- **Codex（硬性限制）**：每次启动 `codex app-server --stdio` 时追加 `-c` 覆盖，只对本次运行生效，不修改 `~/.codex/config.toml`：
  - 允许子代理：`-c features.multi_agent=true -c features.multi_agent_v2=false -c agents.enabled=true -c agents.max_depth=<maxDepth> -c agents.max_concurrent_threads_per_session=<maxConcurrent>`；
  - 禁止子代理：`-c features.multi_agent=false -c features.multi_agent_v2=false -c agents.enabled=false`，此时模型看不到 `spawn_agent` 等子代理工具。
  - `agents.max_threads` 是 `agents.max_concurrent_threads_per_session` 的旧别名，同时传入会报重复字段警告，插件只使用后者；`agents.max_depth` 对 V1 多代理后端生效，因此同时显式关闭 `features.multi_agent_v2` 以保证深度限制不被绕过。
- **Antigravity（软约束，非硬性拦截）**：`agy acp` 的 ACP `session/new` 只有 model / thought_level / mode 选项，没有子代理开关，命令行也没有嵌套/并发参数。因此插件在发送 `session/prompt` 前，在原始 prompt 前面附加一段明确的用户级指令（说明禁止子代理或限制嵌套层数与并发数），由模型自行遵守；**这不是协议层拦截，无法保证模型 100% 遵守**。面板里该行也有对应说明。监控解析 Antigravity 日志时会剥离这段前置指令，运行标题与 prompt 归属匹配仍使用原始任务文本。

## 原生 auto-compaction 阈值

阈值有两种来源，**优先级：面板保存值（`defaults.json` 顶层 `autoCompactThresholdTokens`）> 插件 Config 的 `autoCompactThresholdTokens`**。未在面板保存时使用插件 Config 的值；插件 Config 默认 `320000`，`0` 表示禁用；合法值为 `0` 或正整数，正整数四舍五入后限制在 `10000–10000000`。该阈值只对**插件 Launcher 启动的外部运行**生效，用于让外部 agent 自己执行原生 auto-compaction（不会新起 agent 或生成交接文档）；保存后对**新启动的运行**生效，不改变运行中的 run。**该阈值目前仅对 Codex 生效（已验证）**：

- Codex：启动 `codex app-server --stdio` 时在子代理配置参数后追加 `-c model_auto_compact_token_limit=<阈值>`（阈值 > 0 时）；阈值 `0` 时不传。实测 32k 与 128k 都会触发 Codex 原生压缩。
- Antigravity：启动 `agy acp` 时仍会在本次子进程环境中传入 `AGY_CLI_AUTO_COMPACT_OVERRIDE=<阈值>`（阈值 > 0 时；阈值 `0` 时不传），但 `agy` 1.5.31 的 ACP 模式**不读取**该环境变量——它只在交互式 TUI 与 `agy --print`（stream-json）模式生效，`agy acp` 不初始化对应存储、也没有任何 ACP flag/配置项/协议选项可覆盖压缩阈值（ACP 只支持 mode/model/thought_level）。实测 Hydrogen 与 Neon 在 ACP 模式下上下文到 ~164k token 仍未触发压缩（阈值设 32k/128k 结果相同）。因此 Antigravity 运行继续使用其默认自动压缩阈值；插件**未实现** `--print` 通道，也不会自动注入 `/compact`，Antigravity 仍会显示上下文占用。保留环境变量注入仅为兼容未来 agy 版本。
- 面板保存：默认模型设置区的「自动压缩阈值（token）」输入框初值取自 `GET /antigravity-monitor/options` 返回的生效值，保存到 `$DSH_HOME/subagent-monitor/defaults.json` 顶层 `autoCompactThresholdTokens` 字段（与 harness 条目平级；不按 harness 区分，`0` 会原样保存，未保存时该字段缺失）。写入/读取接口校验：`0` 或正整数（四舍五入后限制在 10000–10000000）；非数字、空值、负值等非法输入返回 400 与 `invalidAutoCompactThreshold` 可读提示，不会静默回退默认值；已保存的旧文件缺少该字段或值非法时不报错，回退插件 Config。只保存模型/权限/子代理时不会丢失已保存的阈值；提交未带阈值时保留已保存值。
- 面板里该输入框附近有说明：`0` 禁用；目前仅 Codex 生效，Antigravity（`agy acp` 1.5.31）忽略该阈值、只显示上下文占用；保存后对新启动的运行生效。
- 不修改 `~/.dsh` profile、`~/.codex`、`~/.gemini`，不影响 `probeCodex` / `probeAntigravity` 与 DSH 原生子代理；原生子代理继续使用其自身配置。
- 启动前不会读取模型上下文窗口校验阈值，也不保证外部 CLI 一定遵守该配置；当前默认 `320000` 低于常见窗口（如 Hydrogen 1048576、Codex 380000）。

## AI 工具

六个工具由 Host 通过 `ctx.tools` 注册（可选依赖 tools 服务：没有 tools 服务的 profile 只少这些工具，监控、路由和设置照常工作）。工具描述使用英文，便于中英文模型理解。

### `list_external_agent_models`

可选参数 `{ agent?: 'antigravity' | 'codex' }`（省略则列出两者）。返回两个 agent 的可选模型、每个模型可用的思考强度（标出模型默认值）、当前生效的默认模型/思考强度、每个 harness 的固定运行权限、当前子代理策略以及并发/长度/超时限制，并提示 `run_external_agent` / `start_external_agent` 的调用签名、`directory` 约束与后台工具用法。AI 在指定模型前应先调用它，或用户询问有哪些外部模型时调用。

### `run_external_agent`

参数 `{ agent: 'antigravity' | 'codex', prompt: string, model?: string, effort?: string, directory?: string }`。

- 省略 `model` / `effort` 使用用户保存或探测得到的默认值；显式传入则覆盖。只传 `model` 时，`effort` 优先用该模型的默认思考强度。
- 校验 model/effort：选项探测成功时必须是列表中的值，无效时返回可读错误并列出可用值，提示调用 `list_external_agent_models`；探测失败时只校验格式。prompt 不能为空，最长 20000 字符。
- 权限使用该 harness 解析后的默认权限（已保存的 `defaults.json` 值优先，否则回退插件 Config 的 `defaultPermission`，默认 `readonly`）；**工具参数里没有 `permission` 字段，AI 不能通过参数提权**。
- `directory` 可选，只允许已登记的 git worktree 根目录：必须是绝对路径，并对目标目录做真实路径解析后与 worktree 列表（`git worktree list --porcelain`，各根目录同样做真实路径解析）中的某一项完全相等；Windows 下比较不区分大小写。会话 cwd 在 git 仓库内时，只接受与会话 cwd 同一 git 仓库的已登记 worktree 根目录，其它仓库的 worktree、worktree 子目录、指向非 worktree 的符号链接都会被拒绝；会话 cwd 不在 git 仓库内时，改为在目标目录自身所属仓库中校验它是否是已登记的 worktree 根目录（普通目录、非仓库子目录仍拒绝）。不接受相对路径、不存在的路径、非目录；会话不在 git 仓库且无法从目标目录读取 worktree 列表时同样拒绝。校验失败会返回可读错误（会话仓库不匹配时列出允许的 worktree 路径），不会启动外部 agent。省略时使用会话工作目录。
- 校验通过的 `directory` 作为外部 agent 的 cwd 传给 Launcher（ACP `session/new` / Codex `thread/start` 的工作目录，也就是沙箱根目录），因此可以在 worktree 中运行而不被沙箱拒绝；省略时保持使用当前 DSH 会话的工作目录（优先使用 workingDirectory 记录，取不到时用会话日志里的 cwd），复用现有 Launcher 的 ACP（`agy acp --process-per-session --sandbox`）或 Codex app-server（`codex app-server --stdio`）启动流程。
- 调用会**等待运行结束**，成功后返回状态行和外部 agent 的最终回答文本；状态行格式为 `External agent completed: <agent> · model <model> · effort <effort> · run <id> · directory <path>`，显式标出本次运行的工作目录。失败时抛出可读错误（包含错误码与原因）。最终回答文本来自 ACP 的 `session/update` 消息块和 Codex app-server 的 agentMessage 通知；上游协议未提供文本时返回状态行加“没有返回文本”的说明。
- 同时运行的任务最多 4 个（超过返回可读错误）；单次运行超时由 `launchTimeoutMs` 控制，超时会终止子进程。
- 工具调用被取消（`exec.signal` 中止）时会中止对应运行并终止其子进程；插件卸载或重组时会 abort 所有探测和运行中的子进程并清理定时器。运行记录只在内存中保留，重载后可从日志重新看到已落盘的任务。
- 需要并行或后台执行时改用 `start_external_agent` + `wait_external_agent` / `list_external_agent_runs` / `stop_external_agent`；本工具保持阻塞行为不变。

### `start_external_agent`

参数与校验同 `run_external_agent`：`{ agent, prompt, model?, effort?, directory? }`，使用相同的默认模型/思考强度、用户级固定权限（无 `permission` 字段）、`directory` git worktree 校验与 prompt 长度限制。校验通过后**立即返回** JSON 文本（`runId`、`harness`、`status: "running"`、`model`、`effort`、`directory`、`startedAt`、`updatedAt`），不等待运行结束；后台运行绑定当前 `sessionId`，因此会出现在面板运行列表中并带「停止」按钮。后台运行不链接工具调用的 `exec.signal`：工具返回或被取消不会中止它；插件卸载/`stop()` 仍会中止全部运行。并发上限 4（与阻塞工具共用），超过返回可读错误（`tooManyRuns`）。`isConcurrencySafe: () => true`，可并行多次调用。后台运行结束时插件会向发起会话发送一条 `[外部运行完成]` 通知（见「后台运行完成通知」）；若用 `wait_external_agent` 或 `stop_external_agent` 取回其结果则不再重复通知。

### `wait_external_agent`

参数 `{ runIds: string[], timeoutMs?: number }`。等待指定 runIds 全部到达终态或超时；`timeoutMs` 默认 30000，范围 0–600000，非法或越界返回可读错误。返回 JSON `{ runs, allDone, timedOut }`，`runs` 顺序与 `runIds` 一致：running 时不含最终文本；done 时含 `finalText` 与 `summary`；failed 时含 `errorCode` / `error` / `errorDetail`。未知 runId 或不属于当前会话的 runId 返回可读错误（不泄露其它会话的运行）。超时不取消运行，可再次等待、查询或停止。`isConcurrencySafe: () => true`。返回时对其中已终态的运行会抑制其完成通知（running 超时的不受影响）。

### `list_external_agent_runs`

可选参数 `{ runId?: string, recentSteps?: number }`。

- 不传 `runId`：行为不变，返回 `{ runs }` JSON，只列当前会话由本插件 Launcher 记录在内存中的运行，最新在前（最多 20 条）：`runId`、`harness`、`status`、`model`、`effort`、`directory`、提示词摘要 `title`、`startedAt` / `updatedAt`、完成时的 `summary`（`clipSummary`）与失败的 `errorCode` / `error` / `errorDetail`；不返回 controller/promise/timer 等内部对象，也不附带任何 `steps`（此时忽略 `recentSteps`）。
- 传 `runId`：按当前会话归属校验（未知或属于其它会话的 runId 返回与 `wait_external_agent` / `stop_external_agent` 一致的可读 notFound 错误），返回 `{ runs: [view] }` 只含该 run，running 与已结束的 run 都可查，便于在告警或 `warningTimeout` 自动停止后排查；`runId` 必须是非空字符串。
- `recentSteps`：仅在传 `runId` 时生效，默认 10；非数字/非法值按 0 处理，其它数值向下取整后 clamp 到 `[0, 20]`（如 `50 → 20`、`3.9 → 3`、`-1 → 0`、`'abc' → 0`）。显式 `0` 或归一化后为 0 时不附加步骤字段。
- 有效 `recentSteps > 0` 时，在该 run 对象上附加：`steps`（按时间正序的最近 N 条，取自内存 `run.observedSteps` 末尾 N 条；每条为映射拷贝，字段白名单 `kind`、`at`、`status`、`tools`（每项 `{ name, args, status }`）、`text`（最多 200 字符）、`error`（最多 200 字符），不返回 `think` / `rawType` / `index` / `tokens` 等内部字段，`args` 沿用解析器已截断的 160 字符摘要）、`totalSteps`（内存保留的 `observedSteps.length`，最多 60）与 `stepsTruncated`（`totalSteps > steps.length`）。步骤直接复用内存记录，不另落盘；`warningTimeout` 自动停止后 `observedSteps` 不被清理，run 在 prune 前仍可查。
- `isConcurrencySafe: () => true`。

### `stop_external_agent`

参数 `{ runId: string }`。取消属于当前会话且仍在运行的 run（复用 `Launcher.cancel`），返回安全视图 JSON（`status: "failed"`、`errorCode: "cancelled"`），等待中的 `wait_external_agent` 立即返回失败；未知、跨会话或非 running 的 run 返回可读错误。与面板的「停止」按钮（`POST /antigravity-monitor/cancel`）作用相同，但通过本工具停止的运行不发送完成通知（面板停止仍会通知）。`isConcurrencySafe: () => true`。

后台工具与阻塞工具共享同一个 Launcher 并发上限（4）和内存运行记录，面板无需额外改动即可显示这些后台运行；运行记录只在内存中保留，插件重载后丢失（已落盘的仍可从日志重新看到）。

对话中可以直接让 AI 指定模型，例如：

- “用 Codex 的 `deepseek-v4.1-flash`、high 思考强度跑一下测试，把结果告诉我。”
- “先看一下外部 agent 有哪些模型和默认值，再用默认模型总结这个仓库。”
- “让 Antigravity 用 `claude-opus-5-5` 检查 README 有没有错别字。”
- “用两个外部 agent 并行检查两个 worktree，先把任务都放到后台，之后统一等结果。” 

## 数据来源（监控只读）

- `~/.gemini/antigravity-cli/brain/<conversation-id>/.system_generated/logs/transcript.jsonl`
- `~/.codex/sessions/**/*.jsonl`
- `~/.dsh/sessions/**/session.v4.jsonl.zstd`（读取派发 prompt 以匹配当前会话、按工具调用归属外部运行，以及当前会话的 cwd）

监控部分按字节偏移增量读取这些文件，解析出的状态只保存在内存中，不会向这些目录写入任何内容。

模型与思考强度来自日志：Antigravity 取最新 `step.model`（如 `gemini-4-neon-high`，解析为 family `gemini-4-neon` + effort `high`，同时保留完整 id）；Codex 取最新 `turn_context` 的 `model` 与 `reasoning_effort` / `effort`（缺失时参考 `thread_settings_applied`）。没有数据时不显示。

上下文占用（`context: { used, window, percent }`，仅用于显示，不改变 `tokens` 语义）：

- Codex 日志：取 `event_msg` 中 `token_count` 的 `info.last_token_usage` 作为已用（优先 `total_tokens`，没有则 `input_tokens + output_tokens`；`cached_input_tokens` 已包含在 `input_tokens` 内不重复相加），`info.model_context_window` 作为窗口；每次 `token_count` 覆盖旧值。遇到压缩事件（顶层 `type: "compacted"`，兼容 `event_msg` 内 `payload.type: "compacted"`）清空为 `null`，等待下一条 `token_count`。
- Antigravity 日志回退：取最新 `PLANNER_RESPONSE` 步骤的 `input_tokens + cache_read_tokens + output_tokens` 作为已用；transcript 没有窗口字段，`window` 与 `percent` 为 `null`。不使用累计 token。
- Antigravity 插件运行实时采集：从 ACP `session/update` 中 `update.sessionUpdate === "usage_update"` 的 `used` / `size` 得到已用与窗口，存到 Launcher 的运行记录；与日志 run 合并时优先使用实时值，ACP 尚无数据时才回退到日志已用值（窗口保持 `null`），不会用日志的 `null` 窗口覆盖 ACP 窗口。
- `percent = window > 0 ? Math.round(used / window * 100) : null`；非法/负数已忽略。DSH 原生子代理不注入也不改配置，只保留日志解析自然得到的结果。

## 路由（均为 owner-only）

| 路由 | 方法 | 用途 |
| --- | --- | --- |
| `/antigravity-monitor/state?sessionId=...` | GET | 当前会话的运行快照：先用完整全局快照与 launcher 记录合并去重（按外部 id / prompt，保留日志 run 的步骤与 token），再只保留绑定到该 `sessionId` 的运行；`sessionId` 缺省或非法时 `runs` 为空。字段包含 `matched`、`matchedTool`、`modelFamily`、`effort`、`errorCode`、`launched`、`permission`、`context`（有上下文数据时的 `{ used, window, percent }`，否则 `null`）等；`matchedCount` 与 `totalRecent` 均为当前会话绑定的运行数，`promptCount` 为会话日志里的调用次数 |
| `/antigravity-monitor/options?sessionId=...` | GET | 两种 harness 的可选模型与思考强度（非阻塞快照：冷启动/过期探测/强制刷新进行中立即返回 `pending: true` 与可用旧缓存或内置占位回退列表，完成后返回 `pending: false` 与最终缓存；只启动一次共享后台探测）。可选 `refresh=1`（只认值 `1`）强制跳过新鲜缓存重新探测，其他值/缺省沿用现有缓存；强制探测在途时普通轮询仍返回 `pending: true`。并附带解析后的 `defaults`（每个 harness 的 `{ model, effort, source, permission, allowSubagents, maxDepth, maxConcurrent }`）、顶层 `defaultPermission` 与顶层 `autoCompactThresholdTokens`（当前生效阈值：面板保存值优先，否则回退插件 Config） |
| `/antigravity-monitor/defaults?sessionId=...` | POST | body `{ autoCompactThresholdTokens?, harnesses: { antigravity?: { model, effort, permission?, allowSubagents?, maxDepth?, maxConcurrent? }, codex?: { model, effort, permission?, allowSubagents?, maxDepth?, maxConcurrent? } } }`，`permission` 为 `readonly` 或 `allow`；`harnesses` 可省略（仅保存阈值时）或与 `autoCompactThresholdTokens` 一起提交；`pending: true` 时不等后台探测，按已有可信 live 快照或信任保存值规则立即落盘；合并保存默认值并返回 `{ ok: true, pending, defaults, saved, autoCompactThresholdTokens }`；只传 `model`/`effort` 时保留已保存的权限、子代理设置与阈值，未传 `autoCompactThresholdTokens` 时保留已保存阈值；`0` 会保存为禁用；校验失败（含非法权限 `invalidPermission`、非法阈值 `invalidAutoCompactThreshold`）返回 400 和 `{ error, message, harness? }` |
| `/antigravity-monitor/cancel` | POST | body `{ sessionId, launchId }`，取消属于该 `sessionId` 且仍在运行的 Launcher 启动记录（立即结算等待中的 AI 工具调用、abort 并清理子进程与定时器），成功返回 `{ ok: true }`；非 owner 403，非法 body 400（`invalidBody` / `invalidSession` / `invalidLaunch` / `invalidJson` / `bodyTooLarge`），未知或跨 session 404 `notFound`，非 running 409 `notRunning` |

原 `POST /antigravity-monitor/launch` 路由已移除。

## 配置

```yaml
- id: antigravity-monitor
  name: '@local/antigravity-monitor'
  config:
    pollIntervalMs: 1000      # Host 轮询间隔，250–60000
    lookbackHours: 24         # 只列出该时间窗内更新过的运行
    maxRuns: 30               # 返回给面板的当前会话运行条数
    staleAfterMs: 300000      # 无终止信号且长时间无更新 => 视为 done
    watchdogIntervalMs: 30000     # Host 巡检间隔（毫秒），5000–600000
    stallWarnAfterMs: 180000      # 多久无进展标「疑似卡住」警告，30000–3600000（日志 run；无日志 launcher run 放宽为 2 倍；工具在途时至少 15 分钟）
    loopWarnRepeats: 5            # 同一工具名 + 参数连续重复多少次标「疑似死循环」警告，整数 2–100
    warningAutoStopAfterMs: 300000  # 告警提醒真正进入会话后用户无响应多久自动停止该 run，5000–3600000（默认 5 分钟；真实用户回复会取消计时）
    agyCommand: agy           # Antigravity CLI 可执行文件（作为 acp 子进程启动）
    codexCommand: codex       # Codex CLI 可执行文件（作为 app-server --stdio 启动）
    probeTimeoutMs: 15000     # 模型选项探测超时，1000–120000
    launchTimeoutMs: 1800000  # 单次 AI 工具派单最长运行时间，超时会终止子进程并标记失败
    defaultPermission: readonly  # 该 harness 未保存合法 permission 时的回退默认权限：readonly 或 allow（面板保存的 defaults.json 优先）
    autoCompactThresholdTokens: 320000  # 插件启动的外部运行的原生 auto-compaction 阈值（token），0 禁用，正整数限制在 10000–10000000；默认 320000；面板 defaults.json 保存值优先（目前仅对 Codex 生效，Antigravity 的 agy acp 忽略）
```

## 限制

- Antigravity 与 Codex 的日志格式、ACP 与 app-server 内部协议都属于内部实现，不是稳定 API；格式或字段一变，解析、最终回答文本提取和派单可能失效，直到本插件更新。
- 会话归属依赖 launcher 记录的调用方会话 id 和 prompt 文本的启发式匹配。prompt 先归一化空白：仅精确相等，或较短者长度 ≥40 且被较长者整段包含（含完整前缀）才算匹配；仅前若干个字符相同不再视作匹配。既没有 launcher 记录、prompt 又被改写或包装到无法识别的运行不会出现在任何会话的列表里（即使仍在 lookbackHours 窗口内）。会话日志缺失时无法按 prompt 匹配，只显示有 launcher 记录绑定的运行。会话日志的 cwd 读取按文件 mtime/size 缓存，文件变化或缺失时重读。
- 状态是推断出来的：Antigravity 依据显式错误，或最后一个不带工具调用的 assistant 步骤；Codex 依据 `task_complete` / 错误事件；否则运行会一直保持 running，直到 `staleAfterMs` 内都没有变化。AI 工具启动的 run 在内存中以启动流程的最终结果为准。
- 默认模型设置是全局的（不按会话区分）。选项探测会创建一个临时 Antigravity 会话后关闭；Codex 探测只启动一次 app-server 并列出模型。
- 子代理限制也是全局、按 harness 分开的用户级设置。Codex 通过启动参数硬性限制；Antigravity 只能通过 prompt 指令软约束，模型可能不遵守。子代理并发上限按单个外部会话计算；嵌套层数取决于各 agent 自身对指令的遵守程度（Antigravity）或 V1 后端的 `agents.max_depth`（Codex）。
- 选项探测仍在后台进行时界面先显示内置占位回退列表与低调的探测中状态，不显示失败警告且表单可操作/保存；只有最终探测确实失败才显示回退警告。最终失败后或任何时候都可点标题栏的「刷新模型列表」重新探测（跳过缓存；折叠时会自动展开）。回退列表下保存不做模型列表校验，AI 工具在最终失败时也只校验格式；如果保存/指定的模型实际不可用，会在启动或运行时报错。真实外部 CLI 探测仍可能耗时较长，面板只是不再等待它才能显示和编辑。
- 运行权限按 harness 保存在面板设置（`defaults.json`）中，属于用户级设置，未保存或值非法时回退插件 Config 的 `defaultPermission`（默认 `readonly`）；AI 工具参数不能更改。只读权限下 Antigravity 对 `session/request_permission` 一律返回 `cancelled`；Codex 使用 `sandbox: "read-only"` + `approvalPolicy: "never"`。配置为 `allow` 时 Antigravity 选择第一个 `allow_once` / `allow_always`，Codex 使用 `workspace-write` + `on-request` 并自动应答审批请求；不会使用 `danger-full-access`。Codex 的最终 sandbox 仍受其自身平台与配置策略影响。
- 只能停止本插件 Launcher 启动且仍为 running 的运行（面板上带 `cancellable: true` 的卡片）。插件重载后内存记录丢失，或 DSH 原生 `subagent_antigravity` / `subagent_codex` 产生的纯日志运行没有进程句柄，无法通过 `/cancel` 取消；已结束的运行返回 409 `notRunning`。
- `directory` 只允许已登记的 git worktree 根目录（会话在 git 仓库内时须与当前会话同一仓库，会话不在 git 仓库内时须是目标目录自身仓库已登记的 worktree 根目录）：不检查 worktree 是否干净或有未提交改动，也不检查分支，派单前请自行保证每个写任务独占独立 worktree；非 git 会话仍可传合法的已登记 git worktree 根目录，否则省略并使用会话工作目录。
- 巡检警告只是启发式提示：无法判断语义上的死循环（不同参数的反复无效重试不会触发 `possibleLoop`）；`stalled` 依赖日志更新时间和步骤/token 变化，看不到日志的 launcher-only run 只能按启动/最后活动时间并以 2 倍阈值宽松判断，最后一个含工具的步骤中仍有工具在途时阈值至少放宽到 15 分钟（若该 running 状态是日志残留，会相应延迟 stalled 告警），且日志-only run 可能随 `staleAfterMs` 变成 `done` 而自动清除警告。警告本身不会立即停止运行；只有在提醒真正进入会话后用户超过 `warningAutoStopAfterMs` 未响应才会自动停止该 Launcher run（提醒失败/无 live Agent/仅入队未真正进入会话不自动停止），否则需要手动点「停止」。
- 该分区和侧边栏标签页只列出当前会话发起的外部运行，不显示其它会话的近期运行，也不读取 git diff。
- Windows 下通过 `.cmd` / `.bat` 启动的命令（如某些 CLI shim）显式经 `cmd.exe /d /s /c` 执行并对可执行路径与参数严格引用；参数包含 `"`、`%`、`!`、`&`、`|`、`<`、`>`、`^`、括号、换行或 NUL 时直接报错拒绝，可执行路径包含 `"`、`%`、`!`、换行或 NUL 时同样拒绝，不会静默转义。
- 上下文占用依赖内部日志/协议字段：Codex 新会话记录 `last_token_usage`/`model_context_window`，旧日志或缺失字段时为 `null`；Antigravity transcript 不提供窗口，日志回退只有 `used`（`percent` 为 `null`），只有 ACP `usage_update` 才给窗口；压缩后 Codex 的上下文会清空直到下一条 `token_count`。自动压缩阈值不在启动前对模型窗口校验，当前仅 Codex 的 `-c model_auto_compact_token_limit` 生效（已实测触发原生压缩）；Antigravity 的 `AGY_CLI_AUTO_COMPACT_OVERRIDE` 对 `agy` 1.5.31 的 `agy acp` 不生效（ACP 模式不读取该环境变量，也无对应参数/配置项），Antigravity 运行仍使用默认压缩阈值并只显示上下文占用。
