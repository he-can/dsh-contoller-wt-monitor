# Antigravity 与 Codex 监控插件

一个 DSH bundle。会话面板的 **外部运行** 分区监控当前会话发起的 Antigravity 与 Codex 运行，并提供默认模型、思考强度、运行权限与子代理设置。右侧边栏的 **外部运行** 标签页可浏览本机用户有外部运行记录的会话。

当前版本**不再提供用户手动填写任务的启动表单**，Host 也不再注册面向客户端的 `POST /antigravity-monitor/launch` 路由。派发、等待、停止外部 agent 任务，以及运行中接管、结束后续跑和清理托管工作树，只通过下面九个模型可见的工具完成。需要用户处理的审批（Codex `auto` 越界请求）与全部用户提问保持 user-only，由用户在面板 RunCard 直接处理（不是模型工具，AI 不能代答或批准）；三档权限顺序为 `readonly` → `auto` → `allow`（对齐 DSH 的仅可查看 / 工作区内修改 / 完全权限），仅用户本人可在面板按 harness 保存。

## 显示位置

在 Chat 视图的标题栏打开会话面板（会话工具按钮旁边的面板开关）。该分区显示：

- harness、简短的外部会话 id、状态（running / done / failed）、模型与思考强度，
- 总结：已完成运行的最终回答文本（Antigravity 取最后一个不带工具调用的 assistant 回答；Codex 取最后一个 assistant 消息；数据层最多 4000 字符）。同一 run 经 `steer_external_agent` 排队或 `continue_external_agent` 续跑多轮时，最终回答只保留最后一轮文本。展开时显示在卡片内容最上方（带「总结」标签，长文本区可滚动），收起时在卡片头下方显示总结开头（最多两行截断）；没有总结时收起态退回显示最后一步。launcher 记录中的最终回答会在日志 run 缺少总结时补上。
- 最后一步，以及带工具名和紧凑参数的步骤列表、每步状态、耗时与增量、思考摘要，
- token 总计（输入、缓存读取、输出）以及任何错误。
- 上下文占用（数据源提供时）：右侧边栏「外部运行」会话工作区在选中会话内容区的最上方（会话标题/元信息 header 之后、默认模型表单之前）显示「上下文 used / window (percent%)」；窗口未知时显示「上下文 used（窗口未知）」；无数据时不显示。同一顶部条还会显示所选会话全部 run 的 token 汇总（输入 / 缓存 / 输出 / 合计，按各 run 的 tokens.input / tokens.cacheRead / tokens.output / tokens.total 求和，随所选会话切换）；没有有效 context 但存在 token 汇总时也显示，两者都没有时不显示。顶部取该会话最新的有效 context：有运行中且带 context 的 run 时取其中最新的一条，否则取 runs 顺序里第一条有效 context（通常是最新回复）。内嵌会话面板的 RunCard 仍在 token 行下方显示同一份上下文占用。它不改变累计 token 统计，来源见下文「数据来源」。

运行中的卡片在疑似卡住或疑似死循环时会在卡片头下方、操作区上方显示可见的警告标记（收起时也可见）；警告本身只做标记，但告警提醒发出后若用户超过 `warningAutoStopAfterMs`（默认 5 分钟）未回复，Host 会自动停止该运行（下文「巡检警告」「主会话提醒」）。需要立即停止时仍可使用卡片上的「停止」按钮。

由本插件 Launcher 启动且仍在运行的卡片（运行中且带 `launchId` / `cancellable: true`）会显示 **停止** 按钮（位置在卡片头下方，点击不会折叠卡片）：点击后请求 `POST /antigravity-monitor/cancel`，请求中按钮禁用并显示「停止中…」，成功后显示「已请求停止」并等待轮询刷新为失败（`cancelled`），失败时在卡片内显示可读错误并可重试。DSH 原生 `subagent_antigravity` / `subagent_codex` 产生的纯日志运行没有进程句柄，不显示停止按钮。Launcher 记录与日志 run 合并前后卡片使用稳定的 `launch:<id>` key，展开状态与停止请求状态不会因合并而丢失；run 变为非 running 后清除「已请求停止」状态。

运行中的卡片默认展开；已完成（done）和失败（failed）的卡片默认收起。点卡片头可以手动展开或收起，运行中的卡片结束时会自动收起（手动切换过的状态会保留）。

会话面板只显示当前会话发起的外部运行。侧边栏的内容区按所选会话读取同一运行快照。归属来自两条路径：

- AI 调用 `run_external_agent`：Launcher 在内存记录里保存调用方会话 id（`sessionId`），并优先按外部会话 id（其次按 prompt）与外部日志里的 run 去重合并，把该 run 绑定到发起会话；日志文件缺失或尚未落盘时显示内存里的运行记录。
- DSH 自带的 `subagent_antigravity` / `subagent_codex`：读取当前 DSH 会话日志中的工具调用参数，把 prompt 与外部日志里的第一条用户 prompt 做比较；`run_external_agent` 与 `start_external_agent` 也按参数 `agent`（或 `name`）映射到 Antigravity 或 Codex，Host/插件重启后后台启动的运行仍能按 prompt 归属到发起会话。

快照只包含绑定到请求所指定会话的运行。无法匹配的运行不会进入快照，请求没有有效 `sessionId` 时返回空的 `runs`。

## 侧边栏标签页

侧边栏的 **外部运行** 标签页将本机插件账本与 Launcher 中有运行记录的外部 agent 会话按**父工作区**分组：以 DSH workspace registry 中该会话（`sessionId`）所属工作区的标题为组名，worktree 里的外部会话归到它所属的原父工作区（例如 dsh-contoller 的各 worktree 会话都归到 dsh-contoller 组），不再按 `workspace` 的 worktree 目录名各分一组；找不到所属工作区时回退到原 `workspace` 目录名（空目录为「未找到目录」）。Codex 与 Antigravity 会话同样按父工作区归组：每一条 = 同一 `harness` + 同一原生 `externalId` 的外部会话（同一外部原生 thread，续跑、续轮归同一条），不再按 DSH sessionId 聚合。同一条内所有 run 的 harness 相同，只显示一个 CLI 与模型，不会把 Antigravity 和 Codex 混在一条里；同一 DSH 会话可以有多条单 CLI 会话。默认选中 `sessionId === 当前 DSH 会话` 的条目中 `updatedAt` 最新的一条，没有则选全局第一条；「本会话」标记只表示归属当前 DSH 会话（可多条），不是唯一的「当前会话」。搜索即时匹配会话标题、父工作区名与目录名，列表显示会话数、模型、活动时间与运行状态。只有纯日志运行的当前会话也能从运行快照按同样规则加入列表。

侧栏容器宽度达到 580px 时，左侧列表与右侧会话内容并排并各自滚动。窄栏默认打开默认选中的外部会话内容，可通过顶部「会话列表」返回列表，选中任一条目后进入该会话。右栏只显示选中条目的 `conversationId` 的 run。内容区显示任务气泡、执行者、模型、思考强度、状态和最终回答或最新进展。可以折叠回复、停止运行、处理待审批和提问，或展开「输出与变更」按需查看命令、测试、文件读取和 Diff。内容区顶部（会话标题/元信息 header 下方、默认模型表单之前）显示所选会话最新的上下文进度条，同一顶部条还会显示所选会话全部 run 的 token 汇总（输入 / 缓存 / 输出 / 合计，按各 run 的 tokens 求和）；切换会话时先清空，随所选会话的快照更新。用量和耗时仍随所选会话的快照更新。

侧栏和内嵌卡片默认显示任务标题。点「展开完整派单内容（共 N 行）」可查看首轮派单：展开内容按 Markdown 渲染（与最终回答相同的块级和行内语法），保留换行和空行，长内容在气泡内滚动。只有账本标题的历史运行不提供全文按钮。会话列表、搜索和 AI 工具继续使用有界标题。

多轮运行在侧栏和内嵌卡片中按「第 1 轮提示词 → 第 1 轮回答 → 第 2 轮提示词 → 第 2 轮回答」排列。折叠时仍可查看各轮对白预览，有原文的提示词可独立展开。运行状态、操作和步骤明细由各轮共用。单轮显示保持不变。

首轮沿用 `taskText`，所属会话的 `/state` 另用 `followUps` 返回最近 32 个已开始的续跑或出队轮次（`turn`、`taskText`，每轮上限 20,000 字符）。等待中的指令和轮内注入不单独计轮。续跑原文只在内存中保留。客户端按 `steps` 中的用户消息划分轮次，跳过 AGENTS.md 等注入说明，取每轮最后一条不带工具调用的非空助手文本作为回答预览。已完成的末轮优先显示 `summary`。重启后可从日志恢复对白，日志仅提供最近 60 个步骤，每条文本预览最多 240 字符。历史缺失、截断或无法配对时，部分内容可能不可用。

最终回答、侧栏进展和折叠摘要预览都使用 Markdown。展开回复后，最终回答与侧栏进展支持 Markdown 段落、换行、标题、列表、引用、分隔线、粗体、斜体、删除线、行内代码、围栏代码块、链接和表格（GFM pipe table，含表头与对齐，窄屏内部横向滚动），代码块独立横向滚动。折叠摘要预览（摘要、进展与思考）为简化的行内渲染：标题显示为粗体，粗体、斜体、删除线、行内代码会渲染，列表显示为 • 文本，链接只显示文字不可点击，表格显示为 · 分隔的纯文本行，不渲染块级结构。HTML 标签按文字显示，只有 HTTP、HTTPS 和 mailto 链接可点击。展开的派单内容同样按 Markdown 渲染；步骤、命令输出和 Diff 仍按纯文本显示。

- 在会话面板的「外部运行」分区点 **在侧边栏打开**；侧边栏未展开时会自动展开并聚焦该标签页，重复点击只聚焦同一个标签页。
- 或在右侧边栏的引导页（添加按钮打开的页面）里选择 **外部运行** 入口。
- 切换所选外部会话时，状态、详情、停止和作答都使用该条目的 DSH `sessionId`，右栏只过滤出该 `conversationId` 的 run。当前 DSH 会话有条目、正在看历史条目时，仍可从列表点「本会话」返回默认选中的一条。切换 DSH 会话会按默认规则重新选中本会话最新的一条。默认模型设置继续由所在 DSH 会话提供选项上下文。
- 标签页关闭或卸载时停止轮询。切换所选会话会取消前一个会话的状态与已打开的详情轮询。
- 会话列表每 5 秒刷新，有运行中会话时改为每 2 秒。内容快照按 `poll.intervalMs` 刷新，通常约 1 秒。页面不可见时两种轮询均至少间隔 5 秒，恢复可见时立即刷新。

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
- 轮次隔离：首轮保持原观测；`continueRun` 或排队转入新轮时重置 `observedSteps=[]` / `logSignature=''` 并记录 `roundStartedAt`（新轮开始时间）。`observeLaunchProgress` 在该字段存在时只采纳 `step.at` 为数值且 `>= roundStartedAt - 1000` 的步骤（1 秒容差应对日志时间戳精度），上一轮遗留步骤不会触发新轮 `possibleLoop` / `stalled` 告警或通知；monitor 给出新时间戳步骤后恢复正常巡检与告警。`mergeLauncherRuns` 对匹配日志的 run 使用同一个过滤后的 `launch.observedSteps`（缺失时才回退 `run.steps`），面板快照与 watchdog 判断一致。
- 每个 run 视图始终包含 `warnings`（无警告为 `[]`），跨会话合并时警告随各自 run 输出，不泄漏到其它会话。巡检定时器在插件启动时创建，插件卸载/`stop()` 时清理，重复启动不会创建多个定时器。
- 待处理交互抑制：run 为 `running` 且仍有 `pending` 的审批 / 提问时，watchdog 跳过该 run 的警告评估并清空当前 `warnings`、告警 episode、已通知 / 待通知 code 与 `warningAutoStop` 计时器，不报 `stalled` / `possibleLoop`，也不会因此自动停止；合并后的面板快照同样清除该 run 的 `warnings`。用户作答后待处理数清零并刷新 `lastActivityAt`，下一次巡检从作答时间重新计时并恢复普通告警；运行停止、超时、子进程退出或请求过期 / 取消后也恢复普通语义。
- 限制：这只是基于日志活动时间和工具调用参数重复的启发式提示，**无法真正判断语义上的循环**（例如不断换参数的无效重试不会触发 `possibleLoop`）；纯日志 run 仍会随 `staleAfterMs`（默认 5 分钟）被监控判为 `done` 并自动清除警告；无日志的 launcher-only run 也看不到真实步骤。警告本身不会立即停止运行；需要在超时前停止时请手动点击卡片上的「停止」按钮（或调用 `stop_external_agent` 工具）；只有在提醒真正进入会话后用户超时未响应才会自动停止该 Launcher run（下文），纯日志 run 没有进程句柄，无法通过插件停止。

### 主会话提醒

某个 running run 出现**新的警告 code** 时，watchdog 除了更新面板状态，还会向**发起该运行的 DSH 会话**推送一条提醒消息（默认启用，提醒进入会话后的自动停止超时由 `warningAutoStopAfterMs` 控制，默认 5 分钟）：

- 通知目标取自 run 的 `sessionId`（不是当前打开的面板会话，跨会话运行不会发错会话）：Host 通过 `ctx.get('agents')?.get(sessionId)` 获取该会话的 live Agent，再优先调用 `agent.steer(...)` 把一条有界用户可见消息（`source.kind` 为 `antigravity-monitor`，`role: "user"`、稳定 `id`）写入 DSH 的 **next-step inbox 并唤醒 driver**（空闲 Agent 同样会被唤醒）。DSH 在下一个 step 边界领取它：当前插件工具调用返回后，主会话下一 step 即可收到提醒；不会等整个 turn 结束。旧宿主/测试 Mock 没有 `steer` 时才回退 `agent.followup`。`steer` 入队触发 `agent/inbox/inserted`，消息真正作为 `session/event`（`type: 'user/message'`）进入会话并对用户可见后才确认 `delivered`；自动停止计时只在后者发生后才开始。只有通过 `steer` 的成功交接才会唤醒同一会话里正在阻塞等待的插件工具；`followup` 回退即使入队并完成投递也不会触发 attention 让出，见「[通知投递与阻塞等待让出（attention yield）](#通知投递与阻塞等待让出attention-yield)」。
- 消息为中文，包含：`[外部运行告警]` 标题、harness、运行短 id、模型与思考强度、工作目录、`runId`、告警类型与详情（疑似卡住持续时长 / 疑似死循环的工具名与重复次数），并明确告诉主会话 AI 与用户「若用户在 N 分钟内未回复，系统会自动停止该运行；请提醒用户及时回应/确认；用户回复后不再自动停止；用户确认后仍可立即调用 `stop_external_agent({ runId })` 或在面板点击停止」（N 由 `warningAutoStopAfterMs` 换算为易读时长，默认「5 分钟」）。
- 去重与重新触发：仅当该 run 出现新的警告 code 时通知一次（`stalled` + `possibleLoop` 同时出现会合并为一条汇总当前全部警告的消息）；同一警告 episode 内，**已成功发出的**提醒不会重复推送，也不会重置/延长自动停止定时器；警告消失（有进展 / 不再重复）后再次出现会重新通知并重新计时；run 变为 `done` / `failed` / 取消后清理通知状态与定时器；经 `steer_external_agent` 排队转入下一轮或 `continue_external_agent` 续跑时也会清空旧告警状态、已通知/待通知 code 与旧计时器，下一轮重新开始巡检与告警。
- 失败处理：若发起会话当前没有 live Agent（会话未打开 / 已关闭）、`agents` 服务不可用、`steer`（或旧宿主回退的 `followup`）抛错或异步失败，本次提醒不会被接受并记入 Launcher 诊断（`launcher.diag`，不抛错）；`steer` 存在但失败时**不会**再调用 `followup` 重复投递，两者都不存在时抛现有 `code: "followup_unavailable"` 形状。持久 Outbox 模式下失败条目保留并按退避重试，该警告 code 在真正确认前**不会被记为已通知**；普通直接通知模式保留下个巡检周期重试的旧语义（返回的 Promise 仍 pending 时不重复发送）。失败/离线不会触发下文 attention 让出。面板警告、run 状态与后续巡检均不受影响，**不会启动自动停止计时器，也不会自动停止运行**。
- 提醒已交给 live Agent 但尚未成为会话 `user/message`（例如主会话正在执行其它非插件长工具，或 Agent 被销毁）时，**不开始计时、不会自动停止**——这是有意语义：宁可不停，也不在用户尚未看到提醒时停止运行。提醒的 next-step 入队本身还会让同一会话中阻塞的插件等待提前返回（attention yield），但让出不是用户回复，也不是用户批准。

### 告警提醒后超时自动停止

- 配置：`warningAutoStopAfterMs`，默认 `300000`（5 分钟），范围 `5000–3600000`（5 秒–1 小时），在插件 Config / `cordis.patch.yml` 中设置；提醒文案按该值换算易读时长（如「5 分钟内未回复」）。
- 启动计时：仅当向发起会话的提醒成功发送（`notify` 无异常、无异步失败）**并且**该提醒真正进入会话——Host 在 `session/event` 收到 `type: 'user/message'` 且 `source.kind === 'antigravity-monitor'` 的消息，从消息文本的 `- runId：<runId>` 行匹配到该会话内仍 `running` 且 `warnings` 非空的对应 run——才对该 run 的当前告警 episode 启动一次性超时定时器。同一 episode 内多个 warning code 合并为一条提醒并共用一个定时器；同一警告持续期间后续巡检不会重复通知，也不会重置/延长定时器。
- 不启动计时：没有 live Agent、`agents` 服务不可用、`steer`（或旧宿主回退的 `followup`）抛错或异步失败（持久 Outbox 按退避重试）；通知仅被接受到 inbox 但尚未真正进入会话（例如主会话仍在其它工具调用中 / Agent 被销毁）、文本不含对应 runId、sessionId 不匹配，或警告已消失时，都不启动自动停止定时器、不自动停止，仅保留面板警告（失败时附带诊断记录）。通过 `steer` next-step 成功入队触发的 attention 让出只影响阻塞等待提前返回，不改变这里的布防条件；`followup` 回退不触发让出。
- 清除计时：警告消失（有进展 / 不再重复）、run 变为 `done` / `failed` / 被取消，或插件卸载/`stop()` 时清除定时器；之后同一 run 再次出现新告警 episode 时会重新通知并重新计时。
- 用户响应取消：计时窗口内，只要发起该 run 的 DSH 会话收到真实用户消息（`user/message` / `agent/inbox/inserted` 中 `message.source.kind === 'user'`，无论排队、进入 inbox 还是提交），即取消该会话对应 run 的自动停止定时器，运行继续；其它会话的用户消息不影响。插件自身提醒（`source.kind` 为 `antigravity-monitor`）、`schedule` 等其它 source 不算用户响应（插件的会话内提醒只用于启动计时）。为消除与巡检的竞态，Launcher 会为会话内所有 running run 记录最近真实用户回复时间；若回复时间不早于当前警告 episode 的开始时间（`stalled` 为最后进展时间加有效阈值（含工具在途的 15 分钟下限；无日志 run 基础阈值为 2 倍）；`possibleLoop` 为检测时刻），即使当时尚未检测到警告，武装计时时也视为用户已回应，直接取消该 episode、不武装。取消后该告警 episode 内不再自动停止，直到新 episode。
- 超时行为：定时器到点时，先用最新 `monitor.snapshot()` 刷新观测并重新计算该 run 的警告（快照失败只记诊断）：若警告已消失（例如最后 < `watchdogIntervalMs` 内有新进展），清空计时器与已通知 code、**不停止运行**；仍成立且 run 仍为 `running`、该 episode 未收到用户响应（未被取消）才自动停止：状态置为 `failed`、`errorCode` 为 `warningTimeout`、`error` 为英文说明 `The run was stopped automatically because no user response arrived after a warning.`、`errorDetail` 为空；立即 abort 并沿用现有子进程清理，清理定时器并结算 `run.promise`（等待中的 `wait_external_agent` 与阻塞调用立即返回失败）；面板显示可读错误（中文文案：告警提醒后用户超时未响应，运行已自动停止）。不影响其它 run，已结束的 run 不会被覆盖；自动停止会记入 `launcher.diag`（含 run 短 id 与 `warningTimeout`）；同时清空该 run 的待续指令队列与活动控制句柄，被清空的排队指令之后绝不会再启动新轮。

## 后台运行完成通知

由 `start_external_agent` 启动的后台运行（`Launcher.startBackground`）进入终态（`done`，或 `failed`：取消、`warningTimeout`、超时、外部 agent 报错等）后，Host 会向**发起该运行的 DSH 会话**推送一条完成通知，主会话不再只能靠 `wait_external_agent` / `list_external_agent_runs` 查询：

- 范围：只通知 `start_external_agent` 的后台运行、`continue_external_agent` 续跑的运行（续跑总是后台运行，即使原 run 来自阻塞的 `run_external_agent`），以及后台运行被 `steer_external_agent` 排队后自动转入的下一轮；阻塞工具 `run_external_agent`（`Launcher.runAndWait`）的首轮通常不通知（结果已在工具返回中）；**唯一例外是它因插件通知经 next-step `steer` 实际交接而提前让出 attention（`followup` 回退不让出、不提升）**：此时仍 running 的首轮被提升为后台运行（`background=true`），之后正常终态按后台规则发送完成通知，除非被后续 `wait_external_agent` 等消费；若原调用在让出前已被调用方取消则取消优先、不提升也不通知。同一 run 内排队转入的中间轮不单独通知，只在最终终态通知；插件卸载/`Launcher.stop()` 中止运行时不通知。
- 通知方式：与告警提醒、待决提醒共用同一持久通知 Outbox 与 next-step steer 实现（`ctx.get('agents')?.get(sessionId)` → 有 `steer` 时 `agent.steer(message)`，仅缺失时兼容回退 `agent.followup(message)`；携带 Launcher 生成的稳定 `messageId`），写入发起会话的 live Agent，`source.kind` 为 `antigravity-monitor-completion`（独立于用户消息 `user` 与告警提醒 `antigravity-monitor`）。`steer` 把消息放进 next-step inbox 并唤醒 driver，主会话当前工具调用返回后的下一个 step 边界即可看到，而不是等到当前 turn 结束；`steer`/`followup` 同步返回仅代表进入 live inbox（Outbox 进入 `sent` 等待本地接受记录），只有 `session/event` 的真实 `user/message`（同 id、同 source.kind）才确认 `delivered`。该通知即使进入会话也**不**被当作真实用户回复（不会取消告警自动停止计时），也不会启动或重置告警自动停止计时器，不改变 run 的状态与 warnings；但只有通过 `steer` 的成功交接会唤醒同一会话的阻塞插件等待，见下节；`followup` 回退只按旧语义入队，不会让出。
- 消息内容（中文）：`[外部运行完成]` 标题；成功（`done`）给出最终回答摘要（复用 `clipSummary`，有界，最多 4000 字符）；失败给出 `errorCode`、`error` 与 `errorDetail`（截断至 500 字符）；每个运行列出状态、harness、运行短 id、完整 `runId`、模型与思考强度、工作目录、截断的任务标题，并说明这是插件自动通知而非用户回复、请主会话 AI 向用户汇报、完整结果可调用 `wait_external_agent({ runIds: [...] })`（消息末尾直接给出可复制的 runIds 数组）或 `list_external_agent_runs` 查看。
- 去重与合并：每个后台运行的每个最终终态只通知一次（`finishRun` 被重复调用也不会重复通知），run 进入终态时先把合并批 Outbox 条目（`completion:<sessionId>:<batchId>`、`runIds`）**落盘**，再保留 500 ms 短窗合并；同一会话内多个后台运行在 500 ms 窗口内先后结束时合并为一条 next-step 通知消息（列出每个运行），不同会话各自发送；窗口为常量 `COMPLETION_BATCH_MS`（不提供用户配置）；定时器使用 `Launcher.timers` 并 `unref`。`continue_external_agent` 会清除/持久 supersede 上一终态尚未发出的通知队列并重置 `completionNotified` / `suppressCompletion`，因此续跑后只在新的最终终态按后台运行规则通知一次。`delivered` 项重载后绝不重发，hydrated done 不产生新通知；恢复的 done 通知摘要来自账本有界 `summary`。**500ms 批次封口**：强制对账/`agent/created`/`retryOutbox` 不会提前发送仍在合并窗内的完成批次（`isCompletionBatchOpen` 让条目等待自己的 500ms timer flush，`flushCompletion` 显式 finalize）；批次一旦 `sent`/`delivered`/`superseded` 就封闭，后续终态必须新建下一 batch/entry，不再向非 pending 批次追加 runIds。
- 已消费结果的抑制：`wait_external_agent` 返回时，对其中已终态（`status !== 'running'`）的运行抑制完成通知（若已在合并队列中会被移除，定时器无剩余项时立即清除）；仍 `running`（等待超时）的运行不受影响，之后真正完成仍会通知。`stop_external_agent` 返回停止结果时同样抑制该运行的通知；面板「停止」按钮（`POST /antigravity-monitor/cancel`）没有工具返回值，因此仍会通知（`failed` / `cancelled`）；`list_external_agent_runs` 不抑制通知。
- 失败处理与补投：持久 Outbox 模式下失败**不再丢弃**。若发起会话当前没有 live Agent（会话未打开/已关闭）、`agents` 服务不可用、`steer`（旧宿主回退的 `followup`）抛错或异步 reject，不会抛错、不改变 run 状态/warnings/告警计时，也不影响后续运行，且**不会触发 attention 让出**；`steer` 失败不会回退到 `followup` 重复投递，两者都不存在时保留现有 `followup_unavailable` 错误类别（名称仅兼容历史账本）；条目保持 `pending`，记录有界 `attempts`/`nextAttemptAt` 与**固定安全类别** `lastError`（白名单如 `agent_offline` / `followup_unavailable` / `missing_session` / `notifier_failed`，另含 `message_discarded` / `agent_disposed` / `reconcile_unavailable` / `unconfirmed_on_reload`；任意异常原文一律归为安全类别，绝不写账本/Outbox），原始异常文本只允许出现在有界内存 `launcher.diag`（`completion notify <短 id>: ...`），按 1s→2s→4s→8s→16s 退避重试（上限 16s）。`agent/created` 或启动对账/`reconcileOutbox` 发现 live agent 时立即补投；`agent/inbox/discarded`/`agent/disposed` 把未确认项恢复重试并生成新的独立 `messageId`，`delivered` 不重发。旧注入 fake notifier 返回 `undefined`/Promise（无显式 ack）时仍按旧测试语义视为已送达；`index.js` 生产 notifier 在 `steer` 被接受后返回显式 ack，因此进入 `sent` 等待 session 事件确认。只有能证明 next-step steer 实际交接的结果才产生一次该 `messageId` 的 attention：生产 notifier 仅在 `steer` ack 上带 `yieldable: true`（异步 steer thenable 也同步带该标记并在 resolve 的 ack 上保留），Outbox `settleAck` 只认这种带标记的 ack；`followup` 回退、旧式 `undefined`/Promise 无显式 ack、旧 ack Mock 缺少该标记，仍可照旧把条目置为 `sent`/`delivered`，但都不发 attention。失败、离线、已 supersede 的晚到 ack 也不产生。直接无 store 路径同样只认带标记的 ack 或带标记的 thenable/其 resolve 结果。`Launcher` 构造参数 `notifyCompletion`（默认 `null`，兼容回调签名 `(sessionId, text, options?)`）为可选的完成通知回调；未注入时后台运行照常结束但不发送通知。无 `store` 的内存构造仍走旧直接通知/单次尝试语义以保持向后兼容。
- 与待决请求提醒的关系：审批 / 提问的 `[外部运行待决请求]` 使用独立 `notifyInteraction` 与 source `antigravity-monitor-interaction`（见「待处理交互（审批与提问）」），作为同一持久 Outbox 的 `interaction` 类型独立跟踪、不合并进完成通知批次，也不会抑制或替代后台运行的终态完成通知；待决提醒成功或失败都不改变完成通知，完成通知仍只按上述规则对后台运行终态发送一次。完成通知成功交给 live 会话时可能让同一会话中等待**其它仍 running 的运行**的阻塞调用提前返回 attention（`attention.type = "completion"`、`runIds` 为通知内实际列出的后台运行）；让出不会消费那些已完成运行的最终结果，也不会抑制同一批通知。若另一个等待本身已用 `wait_external_agent` 消费了该结果，则对应 completion outbox 项先被 supersede，不再发送也不再让出。

## 通知投递与阻塞等待让出（attention yield）

### 为什么改为 next-step steer

用户反馈审批/交互提醒、watchdog 告警和后台完成通知一直排队，只有主 turn 最终结束后才出现。根因是旧实现调用 `agent.followup(...)`：在 DSH 0.3.0-rc.4 的 `dsh-agent-loop/src/agent.ts` 中，`followup` 等价于 `send(message, 'next-turn', true)`，而运行中的 turn 只会在整轮结束后才领取 next-turn。主会话的 AI 若正阻塞在本插件的 `wait_external_agent` 或 `run_external_agent` 里等待一个需要用户审批的外部运行，提醒就排在这个工具调用之后，外部运行又等用户，于是形成死锁。

现在 `index.js` 的通知函数（内部名仍为 `followupToSession` 以兼容调用方）在 live Agent 提供 `steer` 时调用 `agent.steer(message)`：DSH 中它等价于 `send(message, 'next-step', true)`，把提醒放入 next-step inbox 并唤醒 driver，空闲 Agent 启动新 turn，忙 Agent 在**下一个 step 边界**领取。消息形状仍是 `{ id, role: 'user', content: [{ type: 'text', text }], source: { kind } }`，`id` 保留 Launcher 提供的稳定 `messageId`，三种 `source.kind` 不变。只有 Agent 没有 `steer` 方法时才回退 `agent.followup`；`steer` 存在但抛错时直接按失败处理，不静默再发一次 `followup`；两者都不存在时抛 `code: "followup_unavailable"`、消息 `agent followup unavailable`（持久错误类别名保持不变）。只有 `steer` 的 ack 携带 `yieldable: true`；`followup` 回退的 ack 结构保持原样、不带该标记。若 Agent 的 `steer` 返回 thenable，notifier 返回带 `yieldable: true` 标记的 thenable，其 resolve 的 ack 也带同一标记；`followup` 的 thenable 及 ack 都没有该标记。该标记只用于判断阻塞等待能否让出，不改变 `sent`/`delivered` 确认。新宿主不会修改 DSH 安装文件或 inbox，只是调用公开的 Agent 方法。

`steer` 只改变“何时领取”；它没有回执或跨重启去重。Outbox 仍把显式 ack 仅当作已被 live inbox 接受（`sent`），只有真实 `session/event` 的 `user/message` 且 `id`、`source.kind` 都匹配才转为 `delivered`。watchdog 自动停止仍只由这个真实事件布防；待决提醒的 `role: "user"` 只是 DSH 消息格式，不是用户回复、批准或答案，作答仍只能由用户通过 RunCard / `POST /antigravity-monitor/answer` 完成。

### 插件等待如何让出

Launcher 维护仅运行时的会话级通知交接序号与等待者集合。**只有能证明通知经过 next-step `steer` 实际交接的结果才发出一次不含正文的 `attention`**：Outbox 中即 `settleAck` 收到带 `yieldable: true` 的显式 ack（同步或异步 resolve 均可），或生产 notifier 的带标记 steer thenable 在确认先到时已表明可让出。`followup` 回退、`undefined`/Promise 无显式 ack 的旧式 notifier、缺少标记的旧 ack Mock 即使把消息送进 inbox 并把条目推进到 `sent`/`delivered`，也绝不发出 attention、不唤醒等待者、不提升前台运行。同步 throw、异步 reject、无 live Agent、尚未 resolve 且未带标记的异步 notifier、已 supersede/suppressed 的条目都不发。

**当前运行时的确认竞态与历史区分。** Launcher 用仅运行时的 `WeakMap outboxRuntimeDispatches` 记录“本次 Launcher 当前进程真正派发过的尝试”：`{ messageId, yieldable, awaiting, confirmationPending }`。`reconcileOutbox` 从持久 `sessionData` 历史确认旧 completion（hydrated 的 `sent` + 旧 `messageId`）只把条目置 `delivered`，**绝不发 attention**。`noteNotificationConfirmed` 也只为当前运行时派发且可让出的条目发事件：hydrated 旧条目、或只从账本恢复的条目没有当前派发标记，延迟到达的旧 `user/message` 只完成确认、不让出。某次当前运行时尝试若后来被 discard/dispose 重试，新尝试覆盖为新 `messageId`，只有新尝试再次经 steer 交接才可再发一次。生产 `steer` 若返回带标记的 thenable，而 `user/message` 确认先于 thenable resolve，则确认可让出一次，迟到的带标记 ack 按同一 `messageId` 去重；自定义的无标记异步 thenable 若确认先到，则先记下待确认，等该 Promise 真正 resolve 为带 `yieldable: true` 的 steer ack 时才让出一次；若 resolve 为无标记/旧式结果则永不让出。等待开始时记录当时序号，所以更早发生的通知不会让后来才开始的等待立刻返回。

`attention` 字段有界、无正文、无 secret、无原始错误，只含：

| 通知类型 `type` | 附加标识 |
| --- | --- |
| `interaction` | `runId`、`requestId` |
| `watchdog` | `runId` |
| `completion` | `runId`（首个）、`runIds`（该通知实际列出的后台运行，按顺序、最多 32 个） |

`wait_external_agent`（`Launcher.waitRuns`）保留 `runs`、`allDone`、`timedOut` 与原有 timeout 默认值/范围。若等待期间同一会话有经 next-step `steer` 实际交接的提醒且仍有运行未结束，立即返回 `{ runs, allDone: false, timedOut: false, attention }`；`followup` 回退、无标记旧 ack/legacy notifier、或历史/重放确认不会让等待提前返回。`runs` 仍按原顺序给出当前视图，仍在运行的没有 `finalText`。这不是超时：原等待计时器被清除。若同时已有运行终态，仍沿用返回时对其中已终态运行抑制完成通知的规则；若全部已结束则按正常终态返回，不附加 attention。没有通知时超时仍返回 `timedOut: true` 且不取消运行。

让出**不会**取消或 abort 外部运行、不会把它标成 failed/done、不会结算或替换 `run.promise`、不会释放写租约、不会消费用户专属的审批/提问，也不会提前抑制该运行之后真正的完成通知。对同一会话的每个活动等待者，一次交接各唤醒一次；不同会话完全隔离。等待在正常完成、超时、通知让出或 `Launcher.stop()` 时都会注销监听并清除计时器；`stop()` 只唤醒等待让其读到已取消的终态，不伪造 attention。停止后运行仍按原语义失败并释放资源。

### `run_external_agent` 的提前返回与后台提升

阻塞工具 `run_external_agent`（`Launcher.runAndWait`）同样监听本会话的 yieldable 通知交接。只有能证明 next-step `steer` 实际交接的结果才会触发这里的让出；仅 `followup` 回退接受时，等待照常阻塞、原 `exec.signal` 监听保持、前台运行不提升，直到正常运行结束/失败/调用方取消。若可让出交接发生时该前台运行仍是当前 generation 的 `running`，并且原调用信号尚未中止，则：

- 解除该 run 与本次工具调用 `exec.signal` 的取消监听（`unlinkSignal` 置空），把 `run.background = true`，把它提升为后台运行。之后原工具调用的 signal 被中止也不会误杀已提升的运行；`stop_external_agent`、面板停止、外部超时、告警超时、插件 `stop()` 仍可照常终止它。
- `runAndWait` 返回仍 running 的运行视图并附加 `attention` 与 `continuedInBackground: true`，不是最终结果也不是失败。工具返回**正常非失败 JSON**，含 `runId`、`harness`、`status: "running"`、模型/强度/目录/时间、`title`、可用时的 `workspace`、`attention`、`continuedInBackground: true` 和 `note`；`note` 明确要求 AI 阅读并转达刚送入会话的通知（交互提醒必须由用户本人在 DSH 作答，AI 不得代答），不要把它当完成或失败，可用 `wait_external_agent({ runIds: [runId] })` 稍后等待，或 `list_external_agent_runs` / `stop_external_agent`。不会走原来的 `status !== "done"` 失败分支。
- 提升后的运行继续占用原并发名额与写租约，正常结束时会像后台运行一样安排完成通知。若模型随后立即调用 `wait_external_agent` 并一直等到结果，该等待在返回时抑制仍在合并窗/未确认的 completion outbox 项，因此不会再多发一条完成通知。若运行在模型再次等待前已经结束且完成通知已被接受进 live inbox，则与任何已接受消息一样无法撤回；后来的等待仍会返回最终结果，这是“结果 + 已入队通知”的重叠而非重复通知。
- 若通知交接与调用方中止在同一 tick 竞争，已中止的运行不会提升，`runAndWait` 等它按原取消路径结束后返回失败；因此让出不会把已被调用方取消的运行偷偷留在后台。没有发生可让出的交接时（包括 `followup` 回退已接受/已送达、旧 ack 或历史确认），普通前台运行仍按原逻辑等待结束，不提升、不发送首轮完成通知。

### 观察边界

- next-step steer 不会抢占正在执行的非插件工具调用，也不会打断正在进行的模型生成；它只保证在**下一个 step 边界**被领取。若主 AI 卡在别的非插件长工具调用里，提醒（以及已经提前返回的插件等待所让出的控制权）仍要等该工具返回后才被处理。插件只让出自身的阻塞等待，不能强制中断宿主或其它工具。
- 外部运行等待用户审批时，运行阶段仍是 running；只有 `steer` next-step 提醒实际交接时，插件等待才提前返回，主循环下一 step 能看到提醒并提示用户，但外部运行仍停在审批，只有用户实际作答后才会继续。仅 `followup` 回退接受时，提醒排在当前 turn 的 next-turn，插件等待不会让出；若主 AI 正卡在别的非插件工具中，`steer` 已入队的提醒也仍等该工具返回。AI 即使被提醒到，也没有批准能力。
- 若提醒 notifier 离线/失败，交接没有发生，插件阻塞等待不会仅因“本该有提醒”而让出；若只有 `followup` 回退把通知放入 next-turn（即便真实 `user/message` 随后确认），同样不算 next-step steer 交接，等待继续到运行结果、原超时或外部取消。`reconcileOutbox` 读持久历史为 hydrated 旧通知补确认、或延迟到达的旧确认事件，只改变 `delivered` 状态，不会让当前等待让出；只有当前运行时真正派发且可让出的 steer 尝试才可能发出一次事件。若主 AI 忽略返回结果里的指示立刻再次调用 `wait_external_agent`，同样会正常等待到下一通知、终态或超时。
- 本修复只通过本地 fake Agent/Launcher、可控 timers 与临时目录自动化验证，没有运行真实 DSH 外部代理端到端。合并到主工作区后仍需用户重启 DSH Desktop，再以真实审批/告警/完成场景实机复验；不能把 Mock 测试当作实机结果。

## 可恢复运行账本与可靠通知 Outbox（M2）

M2 为插件 Launcher 增加了版本化运行账本与持久通知 Outbox。**运行控制元数据、历史摘要与通知状态可跨插件/宿主重载恢复；交互 broker、排队 steer 指令、步骤观测与原生进程仍只在内存/宿主进程中，不能恢复。** 生产 `index.js` 构造 Launcher 时注入插件自有 `LedgerStore`；直接 `new Launcher()` 未注入 `store` 时保持纯内存（兼容既有单测/嵌入用法）。

### 数据位置与结构

- 账本路径：`$DSH_HOME/subagent-monitor/ledger.json`（未设置 `DSH_HOME` 时为 `~/.dsh/subagent-monitor/ledger.json`），与 `defaults.json` 同目录但独立文件；不修改 `defaults.json`、DSH profile、原生 agent 配置，也不改会话日志。
- 单文件 JSON envelope：`{ schemaVersion: 2, updatedAt, revision, runs: [...], outbox: [...] }`（实现见 `lib/ledger.js` 与 `lib/outbox.js`）。当前 `schemaVersion: 2`；读取时对缺字段/畸形条目容错规范化并丢弃未知字段。
- 旧版本迁移：缺少 `schemaVersion`、`schemaVersion: 0` 或 `schemaVersion: 1` 的旧账本经迁移入口升级为 v2 并原子写回，且把旧 `permission: "allow"` 安全迁移为 `"auto"`（旧 `auto` 保持 `"auto"`，`readonly` 不变，避免静默升级为新的完全允许）。**过新或未知 schema**（如 `schemaVersion > 2` 或非整数/负数）保留原文件**一字不改**，记录有界诊断并进入只读降级（`store.readOnly = true`），Launcher 继续纯内存运行、绝不覆盖用户数据。
- 每个 run 只持久化有界控制元数据白名单：`id`（runId）、`sessionId`（归属）、`harness`、`model`、`modelFamily`、`effort`、`permission`、`cwd`、`externalId`（原生 thread/session id）、`startedAt`、`updatedAt`、`turnCount`、`status`、`errorCode`、`error`（≤500）、`errorDetail`（≤500）、`summary`（仅 `done`，由 `finalText` 经 `clipSummary` 截到 ≤4000 字符）、`title`（初始 prompt 的 ≤110 字符截断摘要）、`continuation`（`{ rootRunId, round, source: "start" | "continue" | "steer-queue", startedAt }`，同一 runId 续跑/排队转轮可识别）、`subagentSnapshot`（首次 execute 固定的子代理设置）与 `autoCompactThresholdTokens`。
- **绝不持久化**：完整 `finalText`、原始 `prompt`、`turnPrompt`/续跑指令、`pendingInstructions`、`steps`/`observedSteps`、交互请求/答案/secret、`activeControl`/`controller`/`timer`/`promise`/`Set`/raw 日志/环境变量/密钥。Outbox 条目同样只保存有界诊断元数据（key、type、status、sessionId、runId/runIds、requestId、generation、attempts、createdAt/updatedAt、nextAttemptAt、**固定白名单类别 `lastError`**、messageId、deliveredAt、codes、reason、`suppressedRunIds` 等），通知正文与 notifier 任意错误原文不落盘，发送时由账本/内存安全字段重建。
- 原子写：同目录临时文件（`.<ledger>.tmp`）→ `open` → 写入/`fsync` → `close` → 原子 `rename` 替换；任一步失败都关闭文件句柄、清理临时文件并保留旧账本完整可读。存储层支持注入 `fs` 适配器与 `fault(point, context)` 故障点，测试覆盖写到一半失败/rename 失败旧内容仍完整与临时清理。启动/保存时会清扫同目录遗留的插件 `.ledger.json.*.tmp`。
- 损坏恢复：JSON 解析失败或根不是对象时，把坏文件重命名隔离为 `ledger.json.corrupt-<时间>-<随机>` 保留证据，记录 `ledger corrupt: ... quarantined as ...` 诊断并返回空状态；后续保存写新的合法账本。若隔离重命名失败则转只读，不覆盖证据。
- 容量常量（`lib/ledger.js` / `lib/outbox.js`）：`MAX_LEDGER_RUNS = 100`、`MAX_LEDGER_BYTES = 2 * 1024 * 1024`（2 MiB，按序列化字节计，超限时继续淘汰最旧可淘汰终态 run）、`MAX_OUTBOX_ENTRIES = 200`、`MAX_OUTBOX_TOMBSTONES = 100`、`MAX_OUTBOX_ERROR_CHARS = 200`（兼容导出；持久 `lastError` 现为短固定安全类别，原始异常诊断只在内存且有界）；字符串上限 `title ≤110`、`summary ≤4000`、`error/errorDetail ≤500`。清理只淘汰最旧的 `done`/`failed`/`interrupted` 终态；**不淘汰 `running` run、被 pending/sent outbox 引用的 run、或任何 pending/sent outbox 项**（极端离线积压时活跃项可超过名义条目上限，但单个字段有界）。`Launcher.prune()` 仍按实时 `lookbackHours`/`MAX_TRACKED_RUNS=100` 清理 live 记录并同步写盘；账本恢复的 hydrated 历史不按实时 lookback 立即删除（否则重启会清空全部历史），只受上述容量/字节/显式 prune 约束，`/state` 的 `merge` 也保留 hydrated 历史可读。
- 写盘失败（包括故障/磁盘满/只读降级）不抛给 live run、停止或作答路径，只记录一条有界 `ledger write: ...` 诊断；关键状态变化同步及时落盘：`start`（含首次 execute 在首个 `await` 前同步写入的快照设置）、`onStart` 原生 id、排队转下一轮/显式续跑、正常/失败/取消/`warningTimeout` 终态、`stop()` 中断标记、交互状态/提醒条目状态变化与 outbox 入队/发送前记录/确认/抑制。

### 重载恢复分类与续跑

| 持久化/重载状态 | 行为 |
| --- | --- |
| `running`（宿主崩溃/未正常收尾） | 读取时一律改为 `interrupted`、`errorCode: "interrupted"`、`error: "The host reloaded while this run was in progress; its outcome is unverified."`；不自动重放 prompt/工具/排队指令，不恢复 pending interactions/activeControl，不启动 watchdog/定时器/新进程，不计入 `activeCount` |
| 正常 `Launcher.stop()`/Host 卸载时仍 running | 内存旧契约保持 `failed` + `errorCode: "cancelled"`（旧测试/调用方兼容），但持久化前标记中断，账本写为 `interrupted`；下次加载保持 `interrupted`，不会变成可续跑的 `failed/cancelled` |
| `done` / `failed` 历史 | 持久化模型/effort/cwd/permission/外部 native id/turnCount/`summary` 或错误字段/快照/续跑元数据；`listRuns`/`getRun`/`merge`（`/state`）可读；hydrated 记录不占并发、不跑 runner、不派生完成提醒；`run.promise` 立即 resolve，`waitRuns` 返回安全视图（after reload `done` 只有有界 `summary`，`finalText` 为空是设计限制） |
| `done`/`failed` 且有 `externalId` | `continue_external_agent` 可用：同 `runId` 递增 `turnCount`、`continuation.source="continue"`，Codex 真正发送 `thread/resume`（原 threadId、`excludeTurns: true`），Antigravity 真正发送 `session/resume`/失败降级 `session/load`（原 sessionId）；继承持久化快照的 harness/model/effort/cwd/permission/子代理设置/自动压缩阈值，工具参数不能覆盖/提权；仍走现有执行器、并发限制与完成通知。原生 resume 失败走普通 `failed` + 可读 `errorCode`/`errorDetail`（如 `protocol` mismatch），保留原 `externalId`，账本也持久化失败终态；不会静默换 id |
| `done`/`failed` 但无 `externalId` | 409 `notResumable`（原样） |
| `interrupted` | **不得自动续跑，也不得显式续跑**：`continueRun`/`continue_external_agent` 返回 409 `LaunchError(409, "interrupted")`，工具文案说明原运行被宿主/插件重载中断、结果未核实，必须先核实原原生会话/任务状态再决定是否新开运行；未提供静默恢复机制 |
| 跨会话/未知 run | `getRun`/`listRuns`/`continueRun`/`waitRuns` 等仍按 `sessionId` 严格隔离，未知或其它会话返回 `notFound`（404） |
| 交互 broker / pending / secret / 排队 steer | **仍只在内存**：重启不恢复 pending 或 secret，不把旧请求显示为可作答；`run.requests` 对 hydrated run 为空，旧交互 outbox 条目在加载时标 `superseded`（`reason: "reloaded"`），绝不补发已不存在的待审批提醒；旧 `pendingInstructions` 丢弃且文档说明不能恢复；已完成/失败终态历史仍可读，但原交互记录随 broker 丢失 |

- UI：RunCard 以独立 `data-status="interrupted"` 状态显示中英「已中断·结果待核实」/「Interrupted · verify」与可读错误「宿主/插件重载时该运行仍在进行，结果未经核实；请先确认原外部会话与任务状态。」/对应英文；沿用主题 token 的 warn 色窄栏样式，不伪装成 done/failed，不提供停止按钮。M4-A 另在 `.agm-card-sub` 内增加紧凑可换行的控制条 `.agm-control-strip`（折叠与展开均可见），消费 `/state` 新增的安全只读白名单对象 `run.control`（`turnCount`、`queuedCount`、`pendingApprovalCount`、`pendingQuestionCount`、`continuation: { round, source }`、`recovered`、`nativeShortId`）：显示第 N 轮、轮次来源（续跑/排队转入；首轮不显示）、排队 N 条、审批/提问同时待决时的拆分计数徽标（保留卡片头既有单个 `.agm-awaiting`）、账本恢复标记（`interrupted` 显示「已从账本恢复」/「Recovered」，终态历史显示「账本历史」/「Ledger history」），并仅展示脱敏短标识 `nativeShortId`（DOM 文本与 `title` 不放原始 `externalId`）；`control` 不落盘，账本仍为 `schemaVersion: 2`。M4-B 新增纯内存有界实时输出/Diff/测试结果面板：`/state` 仅带轻量 `run.outputSummary` 计数摘要，展开 RunCard「输出与变更」区后按需轮询 owner-only `GET /antigravity-monitor/details?sessionId=...&runId=...`（支持 ETag/304、单条 16 KiB/单 run 40 条 128 KiB/响应 192 KiB 硬上限、ANSI 清洗与明显密钥保守脱敏，绝不落盘也不进入模型上下文/通知）；Codex 支持 live 命令流式增量/原生退出码/测试通过失败/文件统一 Diff 与日志回退，Antigravity 支持 ACP 工具流式输出/ACP Diff/局部编辑 Diff（标注局部摘要边界）与日志读取；账本恢复的历史记录明确提示不保留实时输出，停止或卸载立即清理内存缓存。`locale/en.json`、`locale/zh.json` 与 `client.js` 内置 zh/en 字典同步 `status.interrupted`、`run.error.interrupted`、`control.*` 与 `details.*`。P2 跨项目历史检索/导出尚未实现。
- 工具：当前有九个模型可见工具；`list_external_agent_runs`/`wait_external_agent` 能读取 `interrupted` 与 hydrated done/failed，`continue_external_agent` 描述与错误映射改为恢复后可读/可续（说明 ledger、persisted snapshot、interrupted 拒绝），`steer_external_agent` 仍只对 live running run 有效。

### 可靠通知 Outbox

- 同一个持久 Outbox 承载三类通知：`completion`（后台完成）、`watchdog`（巡检告警提醒）、`interaction`（待决审批/提问提醒）。稳定 key 规则：`completion:<sessionId>:<batchId>`（500 ms 合并批）、`watchdog:<runId>:<seq>`（警告周期）、`interaction:<requestId>`。状态：`pending` → `sent`（已交给 live Agent 的 inbox 等待确认：生产优先 `steer` next-step，旧宿主/无 `steer` 时回退 `followup` next-turn）→ `delivered`；非活动终态为 `superseded`（带 `reason`，如 `reloaded`/`interactionSettled`/`warningsCleared`/`warningsChanged`/`runEnded`/`roundChanged`/`shutdown`/`suppressed`/`continued`/`runDropped`/`stale`/`notifierUnavailable`/`batchClosed`）。`attempts`、`nextAttemptAt`、固定类别 `lastError`、`messageId`、`deliveredAt`、`suppressedRunIds` 等完整记录，便于诊断。**每次发送尝试有仅运行时的递增 attempt token**；requeue、discard、dispose、supersede、完成确认或 retry 都会让旧 token 失效，晚到的旧异步 ack/reject（包括 legacy undefined 回调）完全忽略，既不能把新尝试改回 `sent`/`delivered`，也不能清掉新尝试的 in-flight 标记或写旧 messageId。
- **确认边界**：`index.js` 的 `followupToSession` 支持第三参数/选项 `{ messageId }`（不传仍生成 UUID，旧 `create*Notifier(ctx)(...)` 兼容），把 Launcher 生成的稳定消息 id 放入同一条有界消息 `{ id, role: "user", content: [{ type: "text", text }], source: { kind } }`，再调用 `agent.steer(message)`（DSH next-step inbox + 唤醒）；仅当 live Agent 没有 `steer` 方法时回退 `agent.followup(message)`。`steer` 存在但失败不会再回退 `followup`；两者都没有时抛 `code: "followup_unavailable"`。调用被接受后：`steer` 返回显式 ack `{ ok: true, messageId, kind, accepted: true, yieldable: true }`（若返回 thenable 则带 `yieldable: true` 标记并在 resolve 的 ack 中保留该标记）；`followup` 回退仍返回原 `{ ok: true, messageId, kind, accepted: true }`（无 `yieldable` 标记）。生产 notifier 返回该 ack 时 Outbox 只进入 **`sent`（等待确认）**，绝不因 `steer` 同步返回就永久标 `delivered`；`yieldable: true` 只决定 attention 让出资格，不影响 ack 的接受语义，缺少该标记的 `followup`/旧 ack Mock 仍可正常进入 `sent`/`delivered` 但永不让出。每次实际发送尝试前先递增 `attempts` 并写盘 `pending + messageId`（先记录再投递），重试才生成新 `messageId`。**只有 `session/event` 中 `type === "user/message"` 且 `data.id === messageId` 且 `data.source.kind` 与类型匹配**（completion=`antigravity-monitor-completion`、watchdog=`antigravity-monitor`、interaction=`antigravity-monitor-interaction`）才标 `delivered` 并写盘。`agent/inbox/inserted` 只代表进入 live inbox，不确认；`agent/inbox/discarded` 按 `payload.message.id/source.kind` 把对应 `sent/pending` 项恢复为 `pending`（清空旧 messageId、记录固定安全类别 `message_discarded`、排退避重试）；`agent/disposed` 将该会话未确认 sent 项恢复可重试（固定安全类别 `agent_disposed`），`agent/created`（新建/恢复上线）触发按会话立即对账补投。`apply` 启动时用 `agents.list()` 获取已在线会话并立即对账，同时启动/补投待发送项。
- **只读回读与恢复 inbox 对账**：生产 `index.js` 向 Launcher 注入只读 `sessionInboxReader`（读取 live `Agent.inbox.nextTurn` / `nextStep` 的 pending 消息 id）与 `sessionEventsReader`（若宿主有 `ctx.get('sessionData')` 且可 `open(sessionId, { mode: 'read' })` 则读取 `readEvents()` 只读快照，在线可回退 `agent.session.readEvents()`）。二者只读：不 `remove`/`replace`/`cancel` 或修改 DSH inbox，不写会话日志，不是模型工具，不改宿主。严格模式（注入了 `sessionInboxReader`）下，重载时带 `messageId` 的持久 completion 一律先恢复为 `sent`（不论落盘是 `sent` 还是发送中断留下的 `pending + messageId`），只有明确 `pending` 且无 `messageId` 的旧离线失败项才直接重试。`reconcileOutbox` 对不在途的不确定 completion 按顺序核对：① 历史 `user/message` 的 `data.id === 原 messageId` 且 `source.kind` 匹配 → 安全标 `delivered`，不重发、`attempts` 不增；② 否则 live inbox 可读（返回 id 数组）且包含原 `messageId`（DSH 已把该通知恢复进 durable inbox 的 pending 投影，可能位于 `nextTurn` 或 `nextStep`）→ 保持 `sent`、保留原 `messageId`、`attempts` 不变，不重发，等待真实 `user/message` 确认或 `discarded`/`disposed` 恢复重试；③ live inbox 可读且不含原 `messageId` → 才清空旧 id 转 `pending` 并用新 `messageId` 重试一次（`sent` 多 run 合并批仍先按 `suppressedRunIds` 剔除已消费 run，全部消费则 `superseded`）；④ live inbox 不可用（无 live Agent、reader 返回 `null`/抛错）→ 保持 `sent` 与原 `messageId`，绝不提前补发，等待后续 `agent/created`/启动/显式 reconcile 可读后再判定；此时即使历史不可读也不清 id。`agent/inbox/inserted` 不确认也不触发重发，新发送只由显式 ack 置 `sent`；`superseded` 项（包括重载后的旧 watchdog/interaction 提醒）收到旧 `user/message` 不改状态、不重试、不布防、不恢复 broker。未注入 `sessionInboxReader` 的旧嵌入/测试 fake 保留旧的“读不到历史即新 id 重试”兼容路径，并明确属于旧接口边界（生产 `index.js` 始终注入真实 reader）。
- **失败退避**：同步 throw、thenable reject、读取 `.then` 抛错都保留 `pending`，持久 `lastError` 只写固定白名单类别（由受控 error.code 或已知受控错误映射导出：`agent_offline` / `followup_unavailable` / `missing_session` / `notifier_failed`；dequeue/reconcile 类别 `message_discarded` / `agent_disposed` / `reconcile_unavailable` / `unconfirmed_on_reload`；**绝不写任意异常 message/reject 原文/正文/secret**，原始信息只落在有界内存诊断），`nextAttemptAt = now + min(1000 * 2^(attempts-1), 16000)`（与旧交互提醒的 1s→2s→4s→8s→16s 一致），记录有界诊断（沿用 `completion notify` / `watchdog notify` / `interaction notify` 前缀）；上线/启动对账可立即强制补投。`followup_unavailable` 是兼容历史账本/事件的固定类别名：现在 `steer` 和 `followup` 都不可用时归入该类别，`steer` 抛出的其他异常仍归为 `notifier_failed`。旧测试/嵌入注入的 fake notifier 返回 `undefined` 或 resolve 的 `Promise` 仍按旧语义直接视为 `delivered`（仅在未返回显式 ack 时兼容），但不再是 attention 让出信号；生产 `index.js` notifier 在 `steer` 被接受后返回带 `yieldable: true` 的显式 ack，在 `followup` 回退时返回不带该标记的显式 ack。`pending/sent` 项绝不删除/淘汰，`delivered/superseded` tombstone 按 `MAX_OUTBOX_TOMBSTONES`/`MAX_OUTBOX_ENTRIES` 保留最新、淘汰最旧。
- **完成通知**：后台 run 进入 done/failed 先持久入 Outbox（`scheduleCompletion` 记录 `runIds`、批次），保留 `COMPLETION_BATCH_MS = 500` 短窗合并：同会话多个 run 合并为一条 `[外部运行完成]（N 个后台运行）`，单 run 保持原格式；flush 后先写尝试记录再发送。前台 `run_external_agent` 因 attention 实际让出而被提升为后台运行时（`background=true`、已解除工具 signal），其终态同样入此批次并通知；普通未让出的前台首轮不入队。离线/失败保留重试，上线/启动对账后补投；已 `delivered` 重载不重发；hydrated done 不产生重复通知。`wait_external_agent`、`stop_external_agent`、`continue_external_agent` 消费/取代旧终态时同时从 pending 批次与 Outbox 持久移除/`superseded`；单 run `sent` 批次可整条 supersede 防重载复活，而**已 `sent` 的多 run 合并批次视为已接受的原子批次**：消费其中一个 run 只把该 run 记入持久 `suppressedRunIds`（保留批次 status/messageId 与其余 run 的确认/丢弃/dispose/重载重试生命周期），discard/dispose 重排时从 `runIds` 剔除已消费 run，只用剩余 run 重建下一次通知；全部 run 都被消费才 supersede 整批。已入 live inbox 的旧合并正文含被消费 run 的部分无法撤回（原消息仍可能最终进入会话历史），但不会牺牲其它 run 或使其无法补投；面板停止仍通知。旧 `suppressCompletion`/`unscheduleCompletion`/`completionNotified` 行为与既有测试保持（无 store 时仍走旧直接通知路径）。恢复后的摘要通知由账本有界 `summary`/错误/title 字段重建，不依赖完整 `finalText`。批次封口规则同上：open 批次不被强制路径提前发送，非 pending 批次不追加。
- **告警提醒**：保留 `checkWatchdog` 判定/arm/delivered 语义与阈值；第一次发现新警告 code 集合时持久入 Outbox（多 code 合并同一条 `[外部运行告警]` 通知），失败/离线持久保留并按退避重试。只有提醒消息真正成为会话 `user/message` 时，`attachUserResponseListeners` 才调用现有 `noteReminderDelivered` 布防 `warningAutoStopAfterMs` 计时；notifier ack、重试、离线、仅 inbox 入队都不 arm/不取消计时，也不是真实用户回复。`steer` 成功交接（带 `yieldable: true` 的 ack，或当前运行时 steer 派发被真实确认先确认）会至多发出一次该 `messageId` 的会话级 attention 供阻塞等待让出，但 `emitOutboxAttention` 不布防、不修改 `notifiedWarningCodes` 或 run 状态；`followup` 回退、旧 ack、历史/延迟确认只完成投递状态，不发 attention。确认后再写 `notifiedWarningCodes` 去重；同一警告 episode 不重复新建。**异步 in-flight 期间新增 warning code**：正文已按旧 codes 生成，绝不回写正在发送条目的 codes/不会把未发送的新码随旧 ack 标为已通知；旧尝试 ack/reject 落定后只为尚未发送的 code 新入队一条（仅含未覆盖 code，不重复已发码）；若旧 code 在 in-flight 中消失则该旧条目 supersede/失效，未发新码立即重新入队。警告消失、轮次切换、交互打开清告警、run 终态/取消/`stop()`/prune、或重启加载时，旧 pending/sent 告警项立即 `superseded`（清定时器），重启后插件不会对已结束/中断 run 补发陈旧告警或布防；但若 DSH 在重启前已接受旧告警进入其 durable inbox，DSH 恢复后仍可能自行投递该旧消息，新 Host 忽略之、不布防（见下文诚实边界）。
- **待决交互提醒**：保留即时提醒 + 指数退避（1s..16s）语义，但条目依赖 broker 内存中仍 `pending` 的同一 request 且 generation 匹配；离线保留并在上线时补投；用户作答/过期/取消/轮次变化/stop/prune 时立即 `superseded`（清定时器，不再发/重试），`delivered` tombstone 保留但不重发。整个宿主重载后 broker 不恢复，加载时所有旧 `interaction` pending/sent 直接 `superseded`（`reason: "reloaded"`、清旧 `messageId`），插件绝不补发不存在的待审批提醒；请求/答案/secret 不落盘，outbox 只有 requestId/runId/generation 等元数据。**已入 DSH durable inbox 的旧提醒无法撤回**：重载前已被 DSH 接受进 durable inbox 的旧 interaction/watchdog 提醒，即使插件 Outbox 项已 `superseded`，DSH 重启恢复后仍可能自行把原旧消息投进会话；新 Host 不会因此补发、布防自动停止计时或恢复 pending 应答（RunCard 无待决请求，旧 `user/message` 不改状态不重试），插件不修改/清空 DSH inbox、不伪造用户回复。该边界属于 DSH 已接受消息的撤回限制，与 completion 对账防止插件再次发送新 id 的修复相区分。
- **限制与诚实边界**：DSH 不提供通用的持久离线 inbox API，`followup`/`steer` 入队也没有跨重启幂等去重历史，因此本实现是“持久 Outbox + 稳定/每次新尝试独立 messageId + 事件确认 + 只读 sessionData 历史 + 重启时核对 DSH 恢复的 durable inbox pending ID”的至少一次交付，不宣称跨外部副作用或所有崩溃场景的绝对 exactly-once。修复后的保证范围：对已持久记录 `messageId` 的 completion，重载后先核对恢复 inbox 与历史；若旧通知已被 DSH 恢复为 pending，则保留原 `messageId` 等待原生 `user/message` 或 `discarded`/`disposed`，不会因为只查历史找不到就重复补发新通知。以下情况仍可能产生新 `messageId` 的重复或不确定性，必须诚实保留：DSH 没有恢复/丢弃该旧 pending 项（live inbox 可读且明确不含旧 id，或旧项已 `discarded`/`disposed`）、live inbox 或历史不可读或长时间无 live Agent（此时保持 `sent` 等待，不提前重发；恢复可读且确实不含旧 id 后才重试）、DSH 在 inbox 快照与历史写入之间的极短竞态、以及未注入 `sessionInboxReader` 的旧嵌入兼容路径。确认事件已发生但写盘失败/进程在写盘前崩溃时，若可读 sessionData 历史能证明则标 `delivered` 不重发，否则可能重试；反向在发送前写盘失败仍继续尝试 live 通知，极端崩溃下可能已送达但账本无记录。**DSH 已接受消息不可撤回**：已被 DSH 接受进 durable inbox 的旧 watchdog/interaction 提醒（以及任何已接受的旧通知）即使插件 Outbox 已 `superseded`/清旧 id，DSH 重启后仍可能投递原旧消息；新 Host 对已 `superseded` 的旧提醒不补发、不布防自动停止计时、不恢复 pending 交互或接受作答（RunCard 无 pending，旧 `user/message` 不改状态不重试）；插件不会修改或清空 DSH inbox，也不会伪造用户回复。旧交互请求、排队 steer 指令、pending secret、步骤观测与原生进程不属于账本恢复范围。已进入 live inbox 的多 run `sent` 合并消息正文包含被消费 run 的部分无法撤回（仅保留批次为其余 run 服务并在重试时重建）；所有跨重试/重载判重依赖 messageId + source.kind、只读历史与恢复 inbox 投影，晚到旧异步 ack/reject 由运行时 attempt token 完全忽略。
- **验证范围**：本地自动化只使用本地 fake 子进程/Mock/可控 timers/temp `os.tmpdir()`（不启动真实外部 agent，不写真实 `~/.dsh`）；证明真实 `acp.js`/`codex.js` 适配器经 `test-fixtures/fake-acp-session.mjs`、`fake-codex-session.mjs` 实际收到 `thread/resume`、`session/resume` 原 id/目录/模型，resume 失败保留原 externalId，Outbox 离线/确认/重载/恢复 inbox pending-ID 对账/抑制/secret 边界与 Host 事件接线。真实 DSH 0.3.0-rc.4 重启验收（由主会话在实机执行）已确认 hydrated done 的 Codex/Antigravity 同 runId 续跑成功，并暴露旧 Host 的两类实机现象：① 已 `sent` 的 completion 原 `messageId` 已被 DSH 恢复进 durable `agent/inbox/spliced` next-turn，但旧 Host 只查历史未见 `user/message` 就换新 id 重试，导致恢复的旧消息先被真实消费、新消息滞留 durable inbox 等待下一轮而重复通知；② 旧 Host 已接受的 interaction 提醒在新 Host 已 `superseded`/`reloaded` 后仍可能被 DSH 恢复并投递，但新 Host 不会布防或接受作答。本 worktree 的修复仅通过本地 fake/Mock 自动化回归验证（恢复 inbox 的 `nextTurn`/`nextStep` 对账、空/不可读 inbox 保持、历史确认优先、未恢复时新 id 仅补投一次、discard/dispose、多 run 抑制、superseded 旧提醒忽略等）；修复后的 Host 仍需合并并由用户重启 DSH 后做实机复验，不能把本地 fake/Mock 当作修复后的实机复验结果。

## 默认模型、权限与子代理设置

面板里的 **默认模型** 设置区（点击展开）有 Antigravity 和 Codex 各一行。默认每个 CLI 只显示 harness 名、默认模型与默认思考强度；运行权限（含权限说明）与该 harness 的子代理限制（允许执行子代理、嵌套层数上限、同时运行上限）默认收起，点该 CLI 自己的「更多设置（权限 · 子代理）」按钮才展开、再点收起（每个 CLI 独立，`aria-expanded` / `aria-controls`，原生 `type=button`）；全局「自动压缩阈值（token）」输入框同样默认收起，点公共的「其他设置（自动压缩阈值）」按钮才展开（见下文「原生 auto-compaction 阈值」）。展开后可选择运行权限（只读 / 工作区内放行 / 完全允许）并配置子代理限制，与上述设置一起保存；Codex 每个模型支持的思考强度不同，切换模型时会同步更新思考强度选项。
- 默认折叠：首次展开设置区时，首屏只有各 CLI 的「默认模型」「默认思考强度」两个下拉、每个 CLI 的「更多设置」入口、公共的「其他设置」入口以及保存按钮；权限选择与权限说明、允许执行子代理、嵌套层数、同时运行上限及相关说明、自动压缩阈值均带 `hidden` 属性（不显示也不可 Tab 到）。折叠/展开只是切换可见性，不改原控件、原 className、原校验、保存 payload 与未保存状态。保存校验失败时，对应的隐藏区会自动重新展开。

- 先显示、后台探测：展开后前端立即读取非阻塞 `GET /antigravity-monitor/options` 快照并先渲染完整可操作表单（优先使用已有/已保存值；冷启动用内置回退模型列表占位）。探测在 Host 后台只启动一次，前端在 `pending: true` 期间定时轻量轮询；此时表单只显示低调的「正在后台探测可用模型…」，不禁用选择、阈值、权限或子代理输入，也不把进行中显示成探测失败。最终成功时静默刷新为实时列表；只有最终确实失败（`source: fallback` 且 `pending: false`）才显示原有的回退警告。后台结果只刷新用户未修改的字段，不覆盖编辑中或刚保存的值。
- 刷新模型列表：默认模型卡片的固定标题栏始终渲染「刷新模型列表」按钮（带刷新图标、可访问名称与跳过缓存的 `title` 提示），折叠、首次加载、后台探测、live、回退失败、加载失败与保存期间都不消失，也不随内部表单滚动；窄右栏 `300px` / `313px` 下中英文标题与按钮不重叠、不截断。点击会按需自动展开卡片并发送一次 `GET /antigravity-monitor/options?...&refresh=1`，Host 跳过 5 分钟 live / 30 秒 fallback 缓存并只启动一个共享后台探测，立即返回 `pending: true` 与旧缓存（或内置占位）。刷新期间保留当前选项与用户编辑、表单仍可编辑，只显示探测中状态并隐藏旧的橙色回退警告；按钮保持可见但禁用/忙碌，连续点击、在途请求、pending 与保存中都不会重复触发。收到正常响应后清除强制刷新意图，后续 pending 轮询与保存后的对账均为普通 GET（不带 `refresh=1`）；网络或 HTTP 失败重试会保留 `refresh=1` 直到正常响应。最终 live 更新未编辑字段，最终失败重新显示回退警告；之后再次点击仍会真正重探，不会被旧 fallback 缓存挡住。
- 固定配置窗口：展开后的默认模型卡片是固定高度 `360px`（宽度随宿主）的窗口，标题栏固定可见（含始终显示的「刷新模型列表」按钮，折叠时也保留），只有 `.agm-defaults-form` 内容区在窗口内部滚动（细滚动条，滚轮/触控到边界不向外层链式滚动）。首次加载、后台探测、最终 live、最终 fallback 与保存提示等不同内容状态不会改变窗口外框或把整张卡片撑高；折叠后只保留标题栏并恢复自适应高度。窄右栏中权限仍保持左侧标签、右侧 112px 下拉的一行布局；极窄到放不下下拉固定宽度时才在窗口内折为两行并保持标签靠左、下拉靠右。
- 存储位置：插件自己的 JSON 文件 `$DSH_HOME/subagent-monitor/defaults.json`（未设置 `DSH_HOME` 时为 `~/.dsh/subagent-monitor/defaults.json`），结构为 `{ version: 2, harnesses: {...}, autoCompactThresholdTokens? }`（阈值仅在面板保存后出现）。读取旧 `version: 1` 或缺省 `version` 时，将旧 `allow` 安全迁移为 `auto`（`auto`/`readonly` 不变），只有 `version: 2` 中的 `allow` 表示新的完全允许。不写入 `~/.dsh/antigravity-monitor/`，也不修改 profile 的 `cordis.patch.yml`。
- 写入方式：先写同目录临时文件再重命名（原子写入）；读取时对缺失、损坏或形状不对的文件宽容处理，回退为没有保存值。
- 校验规则：当某个 harness 的选项探测成功且已完成（`source: live`）时，保存的 model 必须在可选模型列表中，effort 必须在该模型的可选思考强度列表中；当选项探测失败、使用内置回退列表时，允许保存格式合法的值但不做列表校验（界面会提示）。后台探测 `pending: true` 时，`POST /defaults` 不等待慢探测、也不因整张表单被锁而阻塞：已有可信 live 快照时按该快照校验，仅缓存占位或回退列表时沿用失败探测的信任规则，格式合法的保存值立即落盘；最终 live 到达后恢复列表校验与 `resolveDefaults`。`permission` 只接受 `readonly` / `auto` / `allow`，非法值返回 `invalidPermission`。保存接口返回可读错误码。
- 默认值解析：没有保存过时使用探测结果里的默认值（current/default）；保存过就用保存的值。若之后选项探测成功但保存的模型/思考强度已不在实时列表中，则回退到探测默认值；探测失败时信任格式合法的保存值。运行权限按 harness 独立解析：已保存且合法的 `permission` 优先，否则回退插件 Config 的 `defaultPermission`（默认 `readonly`）。
- 选项探测结果缓存：两个 harness 都探测成功（`source: live`）时缓存 5 分钟；存在回退结果（探测失败）时仅缓存 30 秒以便更快重试探测。`force` 可跳过缓存。`Launcher.getOptions()` 保持原阻塞式语义（等待探测完成，供 AI 工具等调用方使用）；`getOptionsSnapshot()` 与面板 `GET /options` 使用非阻塞快照：冷启动、缓存过期或 `force: true` 时返回 `pending: true` 与可用缓存/内置占位并只启动一次共享后台探测，完成后返回 `pending: false` 与最终缓存。只要后台探测仍在途（包括在新鲜缓存之上发起的强制刷新），普通快照也保持 `pending: true`，避免轮询提前命中旧的新鲜缓存而误判完成。前端轮询请求去重，关闭、卸载或切换会话会取消定时器并忽略过期响应；只有 `refresh=1` 触发强制刷新，普通轮询与最终对账不带该参数。
- 模型与思考强度只影响 AI 工具的默认选择；`permission` 决定外部运行的实际权限；这些设置均不会改动 `~/.gemini` 或 `~/.codex` 的原生配置。

### 运行权限（每个 harness 独立）

| 字段 | 未保存时回退 | 取值 | 含义 |
| --- | --- | --- | --- |
| `permission` | 插件 Config 的 `defaultPermission`（默认 `readonly`） | `readonly` / `auto` / `allow` | `readonly`（只读）：禁止写入，拒绝审批；`auto`（工作区内放行）：沿用外部 agent 自身工作区限制并自动放行审批（Codex 越界请求仍暂停询问用户）；`allow`（完全允许）：移除沙箱并自动放行全部审批，高风险 |

- 面板里按 harness 选择「只读 / 工作区内放行 / 完全允许」，与默认模型一起保存在 `defaults.json`（version 2）的该 harness 条目中；保存时非法值返回 `invalidPermission`。读取旧 `version: 1` 或缺省 `version` 文件时，旧 `allow` 自动安全迁移为 `auto`，不会静默升级成完全允许；缺少该字段或值非法时读取不报错，解析时回退到 Config（默认 `readonly`）。
- 这是**用户级设置**：九个模型工具都没有 `permission` 参数，AI 不能通过工具参数更改或提升权限。新启动的运行使用解析后的权限；排队追加指令与 `continue_external_agent` 续跑（含账本恢复）继承首次尝试快照的固定权限（账本 schemaVersion 2；旧 v0/v1 记录中的 `allow` 迁移为 `auto`）。
- 各档实际行为：
  - `readonly` 下 Antigravity 带 `--sandbox` 并对 `session/request_permission` 一律返回 `cancelled`；Codex 使用 `sandbox: "read-only"` + `approvalPolicy: "never"` 并自动拒绝执行/写入审批，不产生待处理记录。
  - `auto`（工作区内放行）为可写权限（M3 自动托管 worktree 与写租约）：**Antigravity** 保持启动参数 `['acp', '--process-per-session', '--sandbox']`，在校验活动会话与选项后按规范化 `kind` 严格优先自动选择精确 `allow_once`、其次精确 `allow_always`（无匹配则 `cancelled`，不调用 `requestDecision`、不产生 pending 或提醒）。注：本机 Windows 11 24H2 上 `agy` 1.5.31 日志可能出现 `Terminal sandbox unavailable`，用户已知悉并选择仍照常自动放行，不新增插件级命令/路径守卫。**Codex** 改为 `approvalPolicy: "on-request"` + `sandbox: "workspace-write"`（`thread/start` 与 `thread/resume` 一致），工作区内自动执行、越界请求走现有交互式暂停/待处理/RunCard/`/answer` 流程；回调缺失或异常时失败关闭（现代 `cancel`/`decline`，旧式 `abort`）。
  - `allow`（完全允许 / Full access）为可写权限，高风险用户级选项：**Antigravity** 移除 `--sandbox` 并传入 `['acp', '--process-per-session', '--dangerously-skip-permissions']`（启动与续跑一致），同时 `requestHandler` 作为防御也在内部按精确 `allow_once`/`allow_always` 自动放行而不调用 `requestDecision`（无匹配则 `cancelled`）。**Codex** 使用 `approvalPolicy: "never"` + `sandbox: "danger-full-access"`（`thread/start` 与 `thread/resume` 一致）；若意外收到现代/旧式审批请求仍失败关闭且不调用回调，`item/permissions/requestApproval` 仍返回 `{ permissions: {}, scope: "turn" }`，`mcpServer/elicitation/request` 仍自动 `decline`。
  - Codex `item/tool/requestUserInput` 在 `readonly`、`auto`、`allow` 三种权限下始终保持 user-only，等待真实用户回答。审批/回答不新增模型工具，由用户通过面板 RunCard 与 owner-only `POST /antigravity-monitor/answer` 完成，详见下文「待处理交互（审批与提问）」与「限制」。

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

## M3 工作树与写租约

`run_external_agent` 和 `start_external_agent` 接受可选参数 `workspace`，默认 `"auto"`，也可指定 `"in-place"`。它与 `directory` 互斥，连显式的 `"auto"` 也不能与目录一起传入。权限始终来自用户为该 harness 保存的设置。

| 权限与选择 | 运行位置 | 插件写租约 |
| --- | --- | --- |
| `readonly` | 会话当前目录或已验证的 `directory`，不建工作树、不复制 | 无，可共享 |
| `auto` / `allow` + `workspace: "auto"`，会话在 Git 工作树内 | 从当前 HEAD 创建 `agm/…` 分支和关联工作树，在新树根目录运行 | 锁定新工作树 |
| `auto` / `allow` + `workspace: "auto"`，确定在 Git 仓库外 | 原地运行，返回 `degraded: "notGit"` | 锁定当前目录 |
| `auto` / `allow` + `workspace: "in-place"` 或仅指定 `directory` | 会话当前目录，或指定的已登记工作树根目录 | 锁定该工作树或目录 |

`directory` 必须是绝对路径，解析真实路径后必须正好是当前仓库登记的根目录之一。会话在仓库外时，按目标自身仓库校验。Git 探测异常、裸仓库、未创建首个提交、未合并的索引、路径冲突或继承失败都会阻止自动派发。插件只回滚本次尚未绑定运行的新增资源。若无法安全回滚，请按错误提示用 `git worktree list` 核对路径、分支和改动，先保存需要的文件及提交。

**新工作树包含什么**

插件保留源工作树和索引，按 Git 索引及磁盘内容还原已跟踪文件的增删、修改、重命名和类型变更，尽量保持已暂存与未暂存的区别。支持 cone 和 non-cone 稀疏检出。只复制 Git 列出的未忽略的未跟踪文件，不复制被忽略的文件或源 `.git`。**未忽略的本地密钥文件也可能随任务复制**。派发前应确认哪些文件可供外部 agent 读取，复制时避免同时编辑源目录。

已初始化的子模块从本地对象递归检出到源子模块当前提交，未初始化的保持未初始化。插件不从远端拉取，子模块内部未提交的改动和未跟踪文件不随之复制。未跟踪的嵌套仓库会被拒绝。工作区复制上限为 50,000 项、2 GiB，已初始化子模块上限为 100 个。

**并发、续跑与清理**

插件按真实路径和 Git 顶层目录识别工作树，Windows 下忽略大小写。一个物理工作树同时只接受一个插件写任务。排队追加指令沿用同一租约，取消、超时或停止后要等执行器真正结束才释放。阻塞等待因 notice attention 提前返回**不是**取消、超时或停止：运行继续持有原租约，只有真正结算时才释放；被提升为后台的前台运行也一样。遇到 `workspaceBusy` 时请等待后重试。`continue_external_agent` 只接受 `runId` 和 `prompt`，沿用原目录和权限，写任务重新获取租约，不新建工作树。完成、取消或重载都不会自动删除工作树。租约无法约束编辑器、命令行或其他客户端。

阻塞结果、后台完成通知和运行视图提供实际路径、托管分支及清理提示；`wait_external_agent` 或 `run_external_agent` 因 attention 提前返回的仍 running 视图同样保留 `workspace`、`leased` 与清理提示，托管工作树不会因让出被删除或解除绑定。第九个工具 `cleanup_external_agent_workspace` 仅接受发起会话的托管运行。即使账本已裁剪该运行，仍可按登记记录清理。

1. 调用 `cleanup_external_agent_workspace({ runId })` 只读预览路径、分支、基准提交与当前 HEAD、租约、锁、可移除性和原因。已修改、未跟踪、被忽略、冲突和子模块变更分别计数，每类最多列出 20 条路径。
2. 保存需要的改动并检查提交。确认不再续跑后，调用 `cleanup_external_agent_workspace({ runId, confirm: true })`。插件重新检查归属、实际路径、Git 登记与干净状态，使用不带强制参数的 `git worktree remove`。**分支与提交保留**，已移除的工作树不能续跑。
3. 写租约占用、锁定、存在改动（包括被忽略的文件）、元数据不一致、目录缺失或存在已初始化子模块时拒绝清理。即便子模块干净，Git 的非强制移除也受限制，需人工检查。

**存储与恢复**

`$DSH_HOME/subagent-monitor/` 下的 `worktrees/` 存放工作树，`workspaces.json` 是原子写入的 v1 登记表（最多 200 条，优先保留活动记录），`leases/` 保存按路径散列命名的写租约。仅在确认持有者已失效时回收旧租约。遇到损坏记录或中断的创建，请先核实进程和 Git 状态，切勿直接删除目录或锁文件。清理工具不会猜测归属。账本 v2 兼容旧 v0/v1 记录（读入旧记录时把 `permission: "allow"` 迁移为 `"auto"`），可选 `workspace` 只含 `mode`、`owned`、`writable`、`leased` 及可选的 `branch`、`baseCommit`、`degraded`、`workspaceId`，落盘及恢复时 `leased` 均为 `false`。租约令牌、提示词、完整回答和交互秘密不进入工作区元数据。

生产 Host 注入共享的 `WorkspaceManager`。未注入管理器的旧测试环境保留原有默认行为，显式工作区参数或清理请求会报能力不可用。M3 基线在 Windows 上运行 `node --test` 为 444 项全部通过；通知交付修复（含复审的两轮边界加固）后为 469 项通过；前一版新增用户级 `auto`（自动批准）权限模式后为 477 项通过；本次权限语义重构（对齐 `readonly` → `auto` → `allow` 三档与 defaults v2 / ledger v2 安全迁移、更新 ACP/Codex 与交互测试并新增 v2 `allow`/旧 v1 `allow→auto` 续跑回归）后，全套 `node --test` 为 **475 项通过、0 失败、0 跳过**（耗时 35.5s；较基线 477 减少 3 项已不适用于 ACP 新语义的旧描述符/缺失回调/合成取消用例，并新增 1 项 v2 `allow` 与 v1 `allow→auto` 迁移续跑回归）。M4-A 新增 `/state` 安全控制态（`control`）、`Launcher.revision` 排队/清空/hydrate/丢弃交互失效、RunCard 控制条与中英窄栏 Chromium 几何回归（新增 5 项测试）后，全套 `node --test` 为 **480 项通过、0 失败、0 跳过**（耗时 35.8s）。M4-B 新增纯内存有界实时输出/Diff/测试结果存储（`lib/artifacts.js`）、双 harness live `onEvent` + 日志解析回退（Codex 同时覆盖 `response_item` 与 `event_msg.item_started`/`item_completed` 富记录及 `exec`/`wait` 形态去重）、owner-only `GET /antigravity-monitor/details` 路由、RunCard 按需轮询输出与红绿 Diff 面板及中英窄栏 Chromium 回归（累计新增 12 项测试）后，全套 `node --test` 为 **492 项通过、0 失败、0 跳过**（耗时 31.6s）。所有测试只使用本地 fake Agent/notifier/runner/假子进程、可控 timers 与临时目录，覆盖 `steer` 优先与回退、带 `yieldable: true` 的 ack/thenable、Outbox 确认/重试、三类通知让出、租约保持、多等待者/跨会话隔离/计时器清理、前台提升与 signal 解绑，以及等待被消费时不重复通知；复审回归还证明仅 `followup` 回退时通知照常入队/送达但 `waitRuns` 与 `runAndWait` 不让出/不提升、无标记旧 ack 与 `undefined`/Promise legacy 结果在 Outbox 与无 store 直连路径都不让出，以及 hydrated 历史对账/延迟确认不让出而当前运行时 steer 确认竞态仍只让出一次。未运行真实外部代理或实机 DSH E2E。工作区测试使用临时 Git 仓库、本地假执行器和 Mock，覆盖继承、租约、通知、恢复及清理，并包含别名数据根规范化与续跑前的托管工作树登记校验。Host 合入后需要重启 DSH Desktop，再做实机端到端验证。

## AI 工具

Host 通过可选服务 `ctx.tools` 注册九个模型工具，未安装 tools 服务时仍可使用监控、路由和设置。M3 新增 `cleanup_external_agent_workspace`，用法见上节。需要用户处理的审批（Codex `auto` 越界请求）与全部用户提问始终由用户在 RunCard 操作，AI 无法代答或提权。

### `list_external_agent_models`

可选参数 `{ agent?: 'antigravity' | 'codex' }`（省略则列出两者）。返回两个 agent 的可选模型、每个模型可用的思考强度（标出模型默认值）、当前生效的默认模型/思考强度、每个 harness 的固定运行权限、当前子代理策略以及并发/长度/超时限制，并提示 `run_external_agent` / `start_external_agent` 的调用签名、`directory` 约束、后台工具用法，以及 `steer_external_agent` / `continue_external_agent` 的调用签名与能力差异（Codex 原生插队 vs Antigravity 排队下一轮；续跑沿用原 run 设置），并说明插件提醒通过 next-step steer 投递，阻塞等待遇到 `attention` 应阅读提醒而非继续空等。AI 在指定模型前应先调用它，或用户询问有哪些外部模型时调用。

### `run_external_agent`

参数 `{ agent: 'antigravity' | 'codex', prompt: string, model?: string, effort?: string, directory?: string, workspace?: 'auto' | 'in-place' }`。

- 省略 `model` / `effort` 使用用户保存或探测得到的默认值；显式传入则覆盖。只传 `model` 时，`effort` 优先用该模型的默认思考强度。
- 校验 model/effort：选项探测成功时必须是列表中的值，无效时返回可读错误并列出可用值，提示调用 `list_external_agent_models`；探测失败时只校验格式。prompt 不能为空，最长 20000 字符。
- 权限使用该 harness 解析后的默认权限（已保存的 `defaults.json` 值优先，否则回退插件 Config 的 `defaultPermission`，取值为 `readonly` / `auto` / `allow`，默认 `readonly`）；**工具参数里没有 `permission` 字段，AI 不能通过参数提权**。
- `directory` 可选，只允许已登记的 git worktree 根目录：必须是绝对路径，并对目标目录做真实路径解析后与 worktree 列表（`git worktree list --porcelain`，各根目录同样做真实路径解析）中的某一项完全相等；Windows 下比较不区分大小写。会话 cwd 在 git 仓库内时，只接受与会话 cwd 同一 git 仓库的已登记 worktree 根目录，其它仓库的 worktree、worktree 子目录、指向非 worktree 的符号链接都会被拒绝；会话 cwd 不在 git 仓库内时，改为在目标目录自身所属仓库中校验它是否是已登记的 worktree 根目录（普通目录、非仓库子目录仍拒绝）。不接受相对路径、不存在的路径、非目录；会话不在 git 仓库且无法从目标目录读取 worktree 列表时同样拒绝。校验失败会返回可读错误（会话仓库不匹配时列出允许的 worktree 路径），不会启动外部 agent。省略时按 `workspace` 选择工作目录。
- 校验通过的 `directory` 作为外部 agent 的 cwd 传给 Launcher（ACP `session/new` / Codex `thread/start` 的工作目录），省略时按 M3 规则解析会话目录（优先使用 workingDirectory 记录，取不到时用会话日志里的 cwd），复用现有 Launcher 的 ACP（`readonly`/`auto` 带 `--sandbox`，`allow` 不带 `--sandbox` 且带 `--dangerously-skip-permissions`）或 Codex app-server（`codex app-server --stdio`）启动流程。
- 调用通常**等待运行结束**，成功后返回状态行和外部 agent 的最终回答文本；状态行格式为 `External agent completed: <agent> · model <model> · effort <effort> · run <id> · directory <path>`，托管工作树另附分支名与清理提示。失败时抛出可读错误（包含错误码与原因）。最终回答文本来自 ACP 的 `session/update` 消息块和 Codex app-server 的 agentMessage 通知；上游协议未提供文本时返回状态行加“没有返回文本”的说明。
- **通知让出（非失败）**：等待期间若有插件的交互提醒、watchdog 告警或完成通知经 `steer` next-step 实际交接给本会话的 live Agent（不是仅 `followup` 回退），而本次前台运行仍 running，则解除它与 `exec.signal` 的取消监听、提升为后台运行，并立即返回正常 JSON：`{ runId, harness, status: "running", model, effort, directory, title, ..., attention, continuedInBackground: true, note }`。`attention` 只含通知类型与 runId/requestId/runIds，不含正文或 secret；`note` 指导 AI 先阅读并转达已送入会话的提醒（交互审批只能由用户本人在 DSH 作答），不要当作最终结果，可用 `wait_external_agent` 后继续等待或用 `list_external_agent_runs` / `stop_external_agent`。这不取消、不结算、不标失败运行，租约继续持有；提升后的运行正常结束时会发送后台完成通知，除非模型随后立即 `wait_external_agent` 消费结果从而抑制尚未发出的通知。若原工具信号已中止则取消优先，不会提升。详见「[通知投递与阻塞等待让出（attention yield）](#通知投递与阻塞等待让出attention-yield)」。
- 同时运行的任务最多 4 个（超过返回可读错误）；单次运行超时由 `launchTimeoutMs` 控制，超时会终止子进程。
- 工具调用被取消（`exec.signal` 中止）时会中止对应运行并终止其子进程；但运行若已因通知让出被提升为后台并解除该 signal，则随后中止原工具调用不会再取消它（可用 `stop_external_agent` 停止）。插件卸载或重组时会 abort 所有探测和运行中的子进程并清理定时器。运行控制元数据（含状态、模型/effort、cwd、原生 `externalId`、轮次/快照与有界摘要/错误）持久化在本插件账本 `$DSH_HOME/subagent-monitor/ledger.json`；完整 `finalText`、原始 prompt、步骤观测、排队指令与交互记录不落盘。重载后 `done`/`failed` 且有原生会话 id 的 run 可通过 `continue_external_agent` 同一 `runId` 续跑；重载时仍在 running 的记录变为 `interrupted`（结果待核实）且不能自动或显式续跑；详见「可恢复运行账本与可靠通知 Outbox（M2）」。
- 需要并行或后台执行时改用 `start_external_agent` + `wait_external_agent` / `list_external_agent_runs` / `stop_external_agent`；本工具平时保持阻塞等待，仅在通知经 next-step `steer` 实际交接给本会话时按上条让出为后台；仅 `followup` 回退接受时保持阻塞与原取消监听，不提升运行。运行中可用 `steer_external_agent` 追加指令，结束后可用 `continue_external_agent` 在同一 `runId` 上续跑（见下文）。

### `start_external_agent`

参数与校验同 `run_external_agent`：`{ agent, prompt, model?, effort?, directory?, workspace? }`，使用相同的默认模型/思考强度、用户级固定权限（无 `permission` 字段）、`directory` git worktree 校验与 prompt 长度限制。校验通过后**立即返回** JSON 文本（`runId`、`harness`、`status: "running"`、`model`、`effort`、`directory`、`startedAt`、`updatedAt`、`workspace`，托管工作树另有 `cleanupHint`），不等待运行结束；后台运行绑定当前 `sessionId`，因此会出现在面板运行列表中并带「停止」按钮。后台运行不链接工具调用的 `exec.signal`：工具返回或被取消不会中止它；插件卸载/`stop()` 仍会中止全部运行。并发上限 4（与阻塞工具共用），超过返回可读错误（`tooManyRuns`）。`isConcurrencySafe: () => true`，可并行多次调用。后台运行结束时插件会向发起会话发送一条 `[外部运行完成]` 通知（见「后台运行完成通知」）；若用 `wait_external_agent` 或 `stop_external_agent` 取回其结果则不再重复通知。由前台 `run_external_agent` 因 attention 让出而提升的后台运行也按同一规则在最终终态通知一次（若随后被 `wait_external_agent` 消费则抑制尚未发出的通知）。运行中可用 `steer_external_agent` 追加指令（Codex 控制句柄就绪时原生插队，否则排队到本轮结束后的下一轮；Antigravity 只能排队）；运行结束后可用 `continue_external_agent` 在同一 `runId` 上续跑（续跑同样以后台方式运行并发送完成通知，继承原模型/思考强度/工作目录/固定权限/首次运行快照的子代理设置与自动压缩阈值）。

### `wait_external_agent`

参数 `{ runIds: string[], timeoutMs?: number }`。等待指定 runIds 全部到达终态、超时，或本会话有插件通知经 next-step `steer` 实际交接而让出（`followup` 回退、旧式/无标记 notifier 结果、历史重放确认都不会触发让出）；`timeoutMs` 默认 30000，范围 0–600000，非法或越界返回可读错误。通常返回 JSON `{ runs, allDone, timedOut }`；让出时附加 `attention`（`{ type: "interaction" | "watchdog" | "completion", runId, ... }`，只含通知类型与有界 id，不含正文/secret），且 `allDone: false`、`timedOut: false`。`runs` 顺序与 `runIds` 一致：running 时不含最终文本；done 时含 `finalText` 与 `summary`（重载恢复的 hydrated done 只有有界 `summary`，`finalText` 为空字符串，因为完整文本不持久化）；failed 时含 `errorCode` / `error` / `errorDetail`；`interrupted`（重载时仍在运行）同样是终态并带 `errorCode: "interrupted"` 与可读未核实说明。未知 runId 或不属于当前会话的 runId 返回可读错误（不泄露其它会话的运行）。超时和通知让出都不取消运行，可再次等待、查询或停止；让出后的下一次等待会正常等待新通知、终态或超时，不会被旧通知立即唤醒。模型看到 `attention` 时应先阅读并转达/处理刚送入会话的提醒（交互提醒必须由用户本人作答，AI 不得代答），不要把它当完成或失败。`isConcurrencySafe: () => true`。返回时对其中已终态的运行会抑制其完成通知（running 超时的不受影响；持久 Outbox 中的旧通知项同时 supersede，重载后不复活）。同一 `runId` 经 `continue_external_agent` 续跑后再次变为 running 并拥有新的 `run.promise`；再次调用 `wait_external_agent({ runIds: [runId] })` 会等待新的这一轮，直到它到达下一个终态（多轮 run 的 `runs[].turnCount` 会显示当前轮次，首轮不出现该字段）。

### `list_external_agent_runs`

可选参数 `{ runId?: string, recentSteps?: number }`。

- 不传 `runId`：返回 `{ runs }` JSON，列当前会话由本插件 Launcher 跟踪的运行（包含从账本恢复的 hydrated 历史），最新在前（最多 20 条）：`runId`、`harness`、`status`（含 `interrupted`）、`model`、`effort`、`directory`、提示词摘要 `title`、`startedAt` / `updatedAt`、完成时的 `summary`（`clipSummary`，账本中 ≤4000 字符）与失败的 `errorCode` / `error` / `errorDetail`（`interrupted` 同样带可读错误字段）；不返回 controller/promise/timer 等内部对象，也不附带任何 `steps`（此时忽略 `recentSteps`）。经排队或续跑进入多轮的 run 额外带 `turnCount`（首轮不含该字段）；`title` 始终是最初的派发任务文本，不会因续跑指令改变。重载后 `done` 只有有界摘要、无完整 `finalText`；重载时仍在运行的记录显示 `interrupted`（结果未核实，需先核实原外部会话/任务状态）。
- 传 `runId`：按当前会话归属校验（未知或属于其它会话的 runId 返回与 `wait_external_agent` / `stop_external_agent` 一致的可读 notFound 错误），返回 `{ runs: [view] }` 只含该 run，running 与已结束的 run 都可查，便于在告警或 `warningTimeout` 自动停止后排查；`runId` 必须是非空字符串。
- `recentSteps`：仅在传 `runId` 时生效，默认 10；非数字/非法值按 0 处理，其它数值向下取整后 clamp 到 `[0, 20]`（如 `50 → 20`、`3.9 → 3`、`-1 → 0`、`'abc' → 0`）。显式 `0` 或归一化后为 0 时不附加步骤字段。
- 有效 `recentSteps > 0` 时，在该 run 对象上附加：`steps`（按时间正序的最近 N 条，取自内存 `run.observedSteps` 末尾 N 条；每条为映射拷贝，字段白名单 `kind`、`at`、`status`、`tools`（每项 `{ name, args, status }`）、`text`（最多 200 字符）、`error`（最多 200 字符），不返回 `think` / `rawType` / `index` / `tokens` 等内部字段，`args` 沿用解析器已截断的 160 字符摘要）、`totalSteps`（内存保留的 `observedSteps.length`，最多 60）与 `stepsTruncated`（`totalSteps > steps.length`）。步骤仅在内存记录，不写入账本；`warningTimeout` 自动停止后 `observedSteps` 不被清理，run 在 prune 前仍可查；重载后的 hydrated run 没有步骤（返回空 `steps`/`totalSteps: 0`）。
- `isConcurrencySafe: () => true`。

### `stop_external_agent`

参数 `{ runId: string }`。取消属于当前会话且仍在运行（live）的 run（复用 `Launcher.cancel`），返回安全视图 JSON（`status: "failed"`、`errorCode: "cancelled"`），等待中的 `wait_external_agent` 立即返回失败；未知、跨会话、hydrated 非 running 或已结束的 run 返回可读错误。停止时同时清空该 run 的待续指令队列与活动控制句柄，并让在途 steer 等待结束（底层返回失败，`steerRun` 因 run 已非 running 报错）；被清空的排队指令在取消/失败后绝不会再启动新轮。与面板的「停止」按钮（`POST /antigravity-monitor/cancel`）作用相同，但通过本工具停止的运行不发送完成通知（面板停止仍会通知）；对旧终态完成通知的抑制会同步写入账本/Outbox，重载后不会复活。`isConcurrencySafe: () => true`。

### `steer_external_agent`

参数 `{ runId: string, prompt: string }`。`runId` 必须是非空字符串，`prompt` 不能为空且不超过 `MAX_PROMPT_CHARS`（20000）字符；需要调用方 agent session。没有 `permission`、`model`、`effort`、`directory` 参数，不能借接管提权或改配置。只能操作**本插件 Launcher 当前 live 跟踪、属于当前会话、仍在 `running`** 的 run（hydrated 的 done/failed/interrupted 都不是 live，不能 steer）；DSH 原生 `subagent_antigravity` / `subagent_codex` 产生的纯日志 run 没有 Launcher 记录与进程句柄，不支持。未知或跨会话 runId 返回可读 notFound；已结束/已停止/已中断返回可读 notRunning（done/failed 可改用 `continue_external_agent` 续跑；interrupted 需先核实原会话/任务状态）。

返回 JSON 文本：`{ runId, harness, status: "running", delivery: "injected" | "queued", acceptedAt, note }`。`isConcurrencySafe: () => true`（调用本身快速；排队/原生插队与并发仍由 Launcher 管理）。

投递语义（Codex 与 Antigravity 的能力差异）：

- **Codex 原生插队（`injected`）**：Codex app-server 在 `thread/start` 或 `thread/resume` 之后、`turn/start` 之前通过 `onControl` 把控制句柄交给 Launcher；Launcher 仅在 run 仍 running 且属于当前轮时把它存为 `activeControl`，该轮 runner 结束即清空。`steerRun` 发现 Codex 且有可用的 `handle.steer` 时调用底层 `turn/steer`（`expectedTurnId` 为当前 turnId）；成功返回 `{ ok: true }` 时本次投递为 `injected`：不新建 run、不重跑 runner，更新 `updatedAt` / `lastActivityAt` / `revision`。指令由 Codex 在活动 turn 内原生处理，最终回答仍是该 turn 的最终回答。
- **排队为下一轮（`queued`）**：以下情况 Launcher 把指令追加到该 run 的 `pendingInstructions` FIFO 队列并返回 `queued`：Antigravity（ACP 没有 steer RPC，也没有 `onControl`，只能由 Launcher 排队）；Codex 控制句柄尚未就绪（进程启动/恢复中、`onControl` 尚未回调）；该 run 已有更早的排队指令（即使控制句柄随后就绪，后到指令也必须排在已排队指令之后）；Codex `handle.steer` 返回 `{ ok: false, reason: "turnEnded" }`（当前 turn 已结束、无活动 turn，或真正 RPC 错误命中 turn-ended 条件）。**注意**：`turn/steer` RPC 成功但返回非空 `turnId` 且与当前 turnId 不一致时归类为 `failed`（`detail` 为 `turn id mismatch: expected ..., got ...`），由 `steerRun` 抛 `steerFailed`，不会排队也不会自动重排下一轮；`turnId` 缺失/为空同样是 `failed`。多条指令按入队顺序依次送达，每条成为同一原生会话的下一轮。
- **串行 steer 调用链**：每个 run 维护 `steerSerial` 门闩，每次 `steerRun` 先等待前一次调用完成（前一次无论成功/失败/排队都会释放门闩，门闩本身不 reject），再基于当前 generation/status/control/队列决定原生注入或入队。因此 A 先排队后即便控制句柄就绪，B 到达仍 `queued`；A 原生在途延迟返回 `turnEnded` 时，B 会等 A 完成并入队后才继续，队列/轮次顺序保持 A→B，A 不会丢失。`continueRun`/`clearPendingTurn` 会重置并隔离旧链；旧 generation 的等待者恢复后 `isLive` 为假，返回 `notRunning` 且绝不入队。
- **自动续轮**：当前轮 runner 正常结束后，若队列非空，Launcher 在同一 `runId`、同一 run 记录上 `shift` 最早一条作为下一轮 prompt，`turnCount += 1`，更新 `updatedAt` / `lastActivityAt`、清空告警状态与旧告警定时器、重置 `observedSteps=[]` / `logSignature=''` 并记录 `roundStartedAt=本轮开始时间`、新建 `AbortController` 并为这一轮重置 `launchTimeoutMs` 定时器（每轮独立 deadline，不沿用上一轮剩余时间），`revision += 1` 后继续同一 `execute` 循环。Codex 下一轮传 `resumeThreadId: run.externalId`（app-server `thread/resume` 后 `turn/start` 到原线程，排除历史回放、只收集新回复）；Antigravity 下一轮传 `resumeSessionId: run.externalId`（`session/resume`，失败降级 `session/load` 并忽略历史回放，不重复发送子代理策略头或 `set_config_option`，原始 prompt 直接发送）。模型、思考强度、cwd、固定权限、子代理设置与自动压缩阈值（原 run 首次 `execute` 读取后固定的快照）全部继承原 run。每轮 `finalText` 只保存本轮，最终 `done` 的 `finalText` / `summary` 是最后一轮文本；中间轮不发送后台完成通知。
- **完成与 steer 的竞态屏障**：Launcher 为每个在途 Codex steer attempt 记录屏障（计数与等待者），并等待该 run 的 `steerSerial` 串行链稳定，因此不仅阻塞在当前 `handle.steer` 上的指令，尚在 `await previous` 的后续调用（如 A 原生在途时到达的 B）也会被等待。runner 正常返回后先等待屏障与串行链稳定，再决定置 done 还是启动下一轮；因此 `turn/completed` 先到、`handle.steer` 随后才返回 `turnEnded` 时指令不会丢失，A 原生在途成功（`injected`）或失败（`steerFailed`）后，已排队的 B 会在旧 `activeControl` 已清空时自动入队并作为下一轮送达，不会因 run 提前 done 而报 `notRunning` 丢失。`clearPendingTurn` / `continueRun` 会释放并重置旧串行 gate：取消/超时路径不会被旧 gate 阻塞，旧 generation 等待者恢复后只报 `notRunning` 且绝不入队。屏障返回后以及每次启动新轮/调用 runner 前都会重新检查本轮 `signal.aborted`：若等待屏障/串行链期间调用方 `AbortSignal` 中止或 `launchTimeoutMs` 到点，当前 run 直接以 `cancelled` / `timeout` 失败并清空刚入队的指令，不会启动下一轮。`armRunTimeout` 回调捕获当时的 controller 与 generation，只有仍指向当前 controller/generation 且 run 为 running 时才 abort，旧计时器不会误杀新轮。底层 `handle.steer` 会等待 turnId 就绪；turn 完成时若有在途 steer，底层宽限约 1 秒等待其应答。
- **steer 失败**：`handle.steer` 返回 `{ ok: false, reason: "failed", detail?, rpcCode? }`、抛错或超时/中止时，`steerRun` 抛出 `LaunchError(502, "steerFailed", detail)`；工具把它映射为可读错误并附带截断到 300 字符的协议 detail。失败的指令不入队、不重启、不取消正在运行的 run。若 `await handle.steer` 期间 run 已变成 failed/done 或被取消/被新续跑取代，`steerRun` 抛 `LaunchError(409, "notRunning")`，绝不把指令排入已终止或已换代的运行。
- **取消/失败/自动停止**：`stop_external_agent`、面板停止、`warningTimeout` 自动停止、插件 `stop()` 以及 runner 抛错都会清空 `pendingInstructions` 与 `activeControl` 并释放屏障；底层在途 steer 等待者返回失败，`steerRun` 因 run 不再 running 报 notRunning；被清空的排队指令之后绝不会再启动新轮。
- **工具错误映射**：`notFound` 同现有 lookup；`notRunning` 明确说明已结束或已停止，并提示可改用 `continue_external_agent` 续跑；`steerFailed` 给出截断后的协议 detail；`tooManyRuns` / `unavailable` 同现有可读错误。错误均以 `Error` 抛出由 DSH 呈现。

### `continue_external_agent`

参数 `{ runId: string, prompt: string }`，校验与 `steer_external_agent` 相同（非空 `runId`、非空且 ≤20000 字符的 `prompt`、需要调用方 session）；没有 `permission` / `model` / `effort` / `directory` / `workspace` 参数。

- **允许的状态**：当前会话、本插件 Launcher 跟踪（live 或账本恢复的 hydrated）的 run 处于 `done` 或 `failed`（包括 `turnFailed`、`timeout`、`cancelled`、`warningTimeout` 等，只要已经拿到原生会话 id `externalId`）都可以尝试续跑；原生会话失效、恢复失败等由底层校验并走普通失败路径（`failed` + `errorCode` / `errorDetail`），保留原 `externalId`。`running` 返回 409 `stillRunning`（提示改用 `steer_external_agent`）；Launcher 正在停止返回 503 `unavailable`；`interrupted`（宿主/插件重载时仍在运行、结果未核实）返回 409 `interrupted`，拒绝自动或显式继续，工具文案要求先核实原原生会话/任务状态再决定是否新开运行；并发已满（`activeCount() >= 4`）返回 429 `tooManyRuns`；从未取得原生会话 id（`!run.externalId`，例如启动阶段就失败或 runner 从未回调 `onStart`）返回 409 `notResumable`。检查顺序为：归属/存在 → 仍 running → stopping → interrupted → 并发 → 可续跑性 → 写租约。
- **同一 run 重开**：不新建 `runId`；把同一 run 记录重新置为 `running`，清空 `errorCode` / `error` / `errorDetail` / `result` / `finalText` / `warnings`、已通知/待通知告警 code、告警 episode、最近用户回复时间、告警计时器与取消标志；`pendingInstructions = []`；`turnCount = (原 turnCount || 1) + 1`（首轮 1 → 2）；创建新的 `AbortController`、新的 `run.promise` 与 `resolveSettled`、`settled = false`；`background = true`（显式续跑也异步立即返回，并按后台运行规则发送完成通知）；`completionNotified = false`、`suppressCompletion = false`，并移除上一终态尚未发出的完成通知；保留原 `startedAt`，更新 `updatedAt` / `lastActivityAt`；`revision += 1`；按这一轮重置 `launchTimeoutMs` 定时器。`generation` 递增用于隔离旧 `execute` 的迟到结算与回调，旧轮不会覆盖新轮状态。每个 run 记录当前/上轮 runner 的 Promise（`inFlightRound`）：可写运行先重新获取租约，若旧执行器仍占用则返回 `workspaceBusy`。通过检查后 `continueRun` 会把 run 置为 `running` 并返回，但新轮 `execute` 调用 runner 前先 `await` 上一轮 Promise settle；底层 `JsonRpcLineClient.dispose()` 缓存并复用同一个清理 Promise（含 stdin 关闭、宽限等待、强制终止进程树与退出等待），取消时 abort 监听与 runner `finally` 都等待同一 Promise，因此旧子进程真正退出后才启动新子进程，不会重叠读写同一原生会话。`waitRuns` / `runAndWait` 在开始时记录 generation，`finishRun` 在 resolve 前把终态不可变快照存入 `settlementSnapshots`；若同一 tick 内被 `continueRun` 重开，旧等待者返回旧 generation 的终态视图/快照（`waitRuns` 的 `allDone: true`、`timedOut: false`），不误抑制新 generation 的完成通知；同 generation 的 `await run.promise` 仍返回原 run 对象以兼容现有调用。
- **续轮参数与继承**：调用同一个多轮 `execute` 循环；因为 `turnCount > 1`，Codex 传 `resumeThreadId: run.externalId`，Antigravity 传 `resumeSessionId: run.externalId`。harness、model、effort、cwd、permission、子代理设置与自动压缩阈值全部继承原 run；子代理设置与阈值在 run 首次 `execute` 读取 `defaults.json`/插件 Config 后固定为 `subagentSnapshot` / `autoCompactThresholdTokens`，同一 `execute` 的排队后续轮与显式 `continueRun` 都复用该快照（首轮结束后再修改保存默认值不影响续跑），新启动的独立 run 仍读取当时最新默认值。不支持可选 model/effort 覆盖，也没有 `permission` 参数，AI 不能提权。Codex `thread/resume` 返回不匹配 thread id 或 Antigravity `session/resume`/`session/load` 返回非空且不匹配的 session id 都会以 `protocol` 失败，Launcher 不会静默改写原 `externalId`。
- **返回与等待**：立即返回 JSON 文本 `{ runId, harness, status: "running", model, effort, directory, startedAt, updatedAt, turn, workspace?, cleanupHint? }`，其中 `startedAt` 是最初派发时间，`turn` 即当前 `turnCount`。用 `wait_external_agent({ runIds: [runId] })` 等待新轮结束；`waitRuns` 在 run 再次 running 后会等待新的 `run.promise`。完成通知只在续跑后的最终终态发送一次（原始阻塞 `run_external_agent` 首轮不通知；续跑本身总是后台运行会通知）。`isConcurrencySafe: () => true`，但实际并发仍受 Launcher 上限 4 拒绝。
- **限制**：只支持本插件 Launcher 记录且属于当前会话的 run；纯日志 / DSH 原生子代理 run 不支持。账本持久化运行控制元数据（含 `done`/`failed` 状态、原生 `externalId`、模型/effort/cwd/permission、子代理/自动压缩快照、轮次来源与有界摘要/错误），因此正常结束/失败的 run 在插件重载后仍可通过本工具续跑；但**重载时仍在运行的 run 记为 `interrupted` 且不可续跑**；排队 steer 指令、pending 交互/答案、完整 `finalText` 与原始 prompt 不持久化，重载后不会恢复（已落盘日志仍可由监控只读展示）。续跑的 running 记录计入并发上限，也会参与面板列表、巡检警告与 `prune`。

### 接管与续跑能力对照

| 能力 | Codex（app-server） | Antigravity（ACP） |
| --- | --- | --- |
| 运行中追加指令 | 控制句柄就绪时原生 `turn/steer` 插队（`injected`）；句柄未就绪或 turn 恰好结束时由 Launcher 排队（`queued`） | 无 steer RPC / 无控制句柄，始终由 Launcher 排队（`queued`），本轮结束后自动作为同一会话下一轮送达 |
| 结束后续跑 | `continue_external_agent` → `thread/resume`（`excludeTurns: true`）后 `turn/start` 到原线程 | `continue_external_agent` → `session/resume`，失败降级 `session/load`（忽略历史回放），不重复配置与策略头 |
| 队列与轮次 | FIFO，多条排队依次成为后续轮次；`turnCount` 递增，最终回答仅最后一轮 | 同左 |
| 取消/自动停止 | 清空队列、活动句柄与在途等待；不会自动再启动新轮 | 同左 |
| 重载后 | `done`/`failed` 且已拿到 `externalId`：同 `runId` 经 `thread/resume` 续跑（继承账本快照）；`interrupted` 拒绝续跑；排队指令不恢复 | 同左（`session/resume`，失败降级 `session/load`） |

后台工具、阻塞工具、接管与续跑共享同一个 Launcher 并发上限（4）和运行记录（live + hydrated），并复用现有 RunCard 显示同一 `runId` 的运行状态与最终回答（`turnCount` 仅在工具返回的 run 视图中于多轮时提供）；接管与续跑本身不需要额外按钮，M1 为审批 / 提问新增的 RunCard 交互与文案见下文「待处理交互（审批与提问）」。运行控制元数据（状态、模型/effort/cwd/权限、原生 `externalId`、轮次、快照、有界摘要/错误）持久化在账本，重载后 done/failed 可续跑、running 变为 interrupted；排队 steer 指令、交互 broker 与步骤观测只在内存，不持久化，重载后丢弃；完整 `finalText`/原始 prompt 不落盘。

对话中可以直接让 AI 指定模型，例如：

- “用 Codex 的 `deepseek-v4.1-flash`、high 思考强度跑一下测试，把结果告诉我。”
- “先看一下外部 agent 有哪些模型和默认值，再用默认模型总结这个仓库。”
- “让 Antigravity 用 `claude-opus-5-5` 检查 README 有没有错别字。”
- “用两个外部 agent 并行检查两个 worktree，先把任务都放到后台，之后统一等结果。” 

## 待处理交互（审批与提问）

外部运行中需要用户决定的请求——即 Codex `auto` 权限下发来的越界审批请求，以及全部权限模式（`readonly` / `auto` / `allow`）下的用户提问——会进入内存中的待处理状态。**这些审批与全部用户提问均保持 user-only**：没有新增模型可调用的回答或审批工具，AI 不能伪造、代答或批准；用户通过 DSH 面板「外部运行」的 RunCard 显式点击选项或提交回答，调用已认证的 owner-only `POST /antigravity-monitor/answer`，由 Launcher / broker 校验后结算原生请求。Antigravity 在 `auto` 与 `allow` 下均在内部按精确 `kind`（`allow_once` → `allow_always`）自动放行且不产生待决提醒；Codex 在 `allow` 下使用 `approvalPolicy: "never"` + `sandbox: "danger-full-access"`，意外审批仍失败关闭。请求进入 `pending` 时 Launcher 会立即向发起会话发送 `[外部运行待决请求]` 自动提醒，状态与历史经 `/state` 的 `run.requests` 下发，RunCard 展示可操作的审批 / 提问表单及回看记录。

- **只读（`readonly`）不产生待处理记录**：Antigravity 带 `--sandbox` 且 `session/request_permission` 一律返回 `cancelled`。Codex 使用只读 sandbox，执行 / 写入审批自动拒绝且不调用决策回调：现代审批通常返回 `decline`（若 `availableDecisions` 不含 `decline` 但含 `cancel`，返回 `cancel`），旧式审批返回 `abort`。
- **工作区内放行（`auto`）**：具备可写与 M3 工作树/写租约语义。**Antigravity** 保持 `['acp', '--process-per-session', '--sandbox']`，收到 `session/request_permission` 时在通过活动会话、`sessionId` 与 `normalizePermissionOptions` 校验后，直接按规范化 `kind` 严格优先选择精确 `allow_once`、其次精确 `allow_always`（回传原始 `optionId`），二者都不存在则安全返回 `cancelled`——不按 label 猜测、不选 reject/custom/unknown/合成 Cancel，不调用 `requestDecision`，不产生 pending 记录或待决提醒（注：本机 Windows 11 24H2 上 `agy` 1.5.31 日志可能出现 `Terminal sandbox unavailable`，用户已知悉并选择仍照常自动放行，插件不新增命令/路径守卫）。**Codex** 在 `thread/start` 与 `thread/resume` 均传入 `approvalPolicy: "on-request"` + `sandbox: "workspace-write"`，工作区内自动执行，越界请求暂停为 `pending` 并走 RunCard / `/answer` 流程；回调缺失、抛错或返回非法结果时失败关闭（现代 `cancel`/`decline`，旧式 `abort`）。**提问（`item/tool/requestUserInput`）在 `auto` 下依然保持 user-only，照常暂停并提醒用户作答，绝不自动代答**。
- **完全允许（`allow`）**：高风险用户级设置，同样具备可写与 M3 工作树/写租约语义，对齐 DSH `danger-full-access + never`。**Antigravity** 启动与续跑均移除 `--sandbox` 并传入 `['acp', '--process-per-session', '--dangerously-skip-permissions']`；同时 `requestHandler` 作为防御也按精确 `allow_once`/`allow_always` 内部放行而不调用 `requestDecision`、不产生 pending（无匹配项则 `cancelled`）。**Codex** 在 `thread/start` 与 `thread/resume` 均传入 `approvalPolicy: "never"` + `sandbox: "danger-full-access"`；若意外收到现代或旧式审批请求仍失败关闭（与 `readonly` 相同的 `decline`/`cancel`/`abort` 且不调回调），`item/permissions/requestApproval` 仍返回 `{ permissions: {}, scope: "turn" }`，`mcpServer/elicitation/request` 仍自动 `decline`。**提问（`item/tool/requestUserInput`）在 `allow` 下依然保持 user-only**。
- **ACP 选项**：harness 提供的选项经防御性规范化（保留原始 `optionId` 与 `kind`，无效、重复、超长条目会被丢弃），并额外追加一个合成的 `Cancel` 选项（`kind: "cancel"`，id 以 `__cancel__` 开头，冲突时追加 `_` 直到唯一）。`auto` 与 `allow` 下均按精确 `kind`（`allow_once` → `allow_always`）内部选定并回传原始 `optionId`，否则 `cancelled`，从不调用 `requestDecision`。ACP 尚无活动会话 id、请求携带非字符串或不匹配的非空 `sessionId`、没有有效选项，或运行为 `readonly`/非法权限时均失败关闭为 `cancelled`；已知活动会话时，请求省略、为 `null` 或为空的 `sessionId` 会被宽松接受。真实 `agy` 尚未端到端跑通上述新档位流程，以上行为仅由本地假子进程测试验证。
- **Codex 审批选项**：仅 `auto` 交互模式下使用。现代审批提供 `accept`（Approve once）、`acceptForSession`（Approve for this session）、`decline`（Decline）、`cancel`（Cancel）；若原生请求带字符串数组 `availableDecisions`，只保留其中可用的上述选项，交集为空时直接返回 `cancel`，不登记待处理。旧式审批提供 `approved`（Approve once）、`approved_for_session`（Approve for this session）、`abort`（Decline / Abort）。策略、网络或 MCP 修订授权绝不会作为选项暴露；`item/permissions/requestApproval` 仍自动应答 `{ permissions: {}, scope: "turn" }`（不授予额外权限），`mcpServer/elicitation/request` 仍自动 `decline`，两者都不登记待处理。`auto` 下缺少决策通道、回调抛错或拒绝、结果不是有效的 `answered` 选项时，审批一律失败关闭为拒绝或取消（现代为 `cancel` 或 `decline`，旧式为 `abort`），绝不自动批准；`readonly` 与 `allow` 下意外审批同样失败关闭而不回调。Codex 请求形状依据本机已安装的 0.177.4，但尚未用真实 Codex turn 跑通新档位流程，验证仅来自本地假子进程。
- **Codex 提问（`item/tool/requestUserInput`）**：在 `readonly`、`auto` 与 `allow` 下都始终等待真实用户答案，不再自动伪造空回答。有效问题保留 `id`、`header`、`question`、选项 `label` / `description`、`isOther`、`isSecret`。缺少决策通道、没有任何有效问题、结果非 `answered`、遗漏任一问题、答案不是非空字符串数组或不是字符串等无效情况，会让该 JSON-RPC 请求返回错误而不会编造答案（本地假协议测试中该轮以 `turnFailed` 失败）。每个问题都必须作答；答案数组非空，`isOther` 为假且提供选项时只能选择原生提供的选项标签，`isOther` 为真时允许自定义文本；`isSecret` 的答案只回传给原生请求，存入记录及所有 API 视图的都是 `[REDACTED]`。
- **等待、恢复与仅内存的交互生命周期**：请求进入 `pending` 后会立即向发起会话发送待决提醒（见下文，M2 起提醒经持久 Outbox 投递/确认），原生请求保持等待。用户通过 RunCard / `POST /antigravity-monitor/answer`（或 Host 内代码调用 `Launcher.answerRequest`）作答后记录变为 `answered`，原生运行继续，run 的 `lastActivityAt` 刷新并重新开始巡检计时。无人作答时，记录仍可能转为终态：显式停止 / 取消（`cancelled` / `cancelled`，迟到回答被拒绝）、每轮 `launchTimeoutMs` 超时（`expired` / `timeout`）、告警后 `warningTimeout` 自动停止（`expired` / `warningTimeout`）、插件卸载或 `Launcher.stop()`（`cancelled` / `shutdown`）、子进程退出或协议 / runner 失败（`expired` / 对应错误码，未知失败为 `failed`），或正常轮结束时仍遗留（`expired` / `roundEnded`）。**待处理交互记录、历史、请求描述符与 secret 答案仍只在 Host 内存 broker 中，不写账本/Outbox**；重载后 broker 清空、pending 不恢复，旧交互 Outbox 提醒条目被 `superseded`；运行账本只持久化无关的 run 元数据（若该 run 在重载时仍 running 则显示 `interrupted`，其 `run.requests` 为空）。

### 用户专用作答路由与 `/state`

- **路由与授权**：新增已认证的 owner-only `POST /antigravity-monitor/answer`（`ANSWER_PATH`）。非 owner（guest）一律 403 `{ error: "forbidden" }`；owner 使用 POST 以外的请求方法返回 405 且 `Allow: POST`；请求体上限 64 KiB，畸形 JSON 或超限返回 400 `invalidJson` / `bodyTooLarge`。模型工具列表不变，没有供 AI 回答或列出待处理项的工具。
- **严格请求体**：只接受恰好四个顶层键 `{ sessionId, runId, requestId, decision }` 的普通 JSON 对象；额外键（如 `permission`、`permissions`、`model`、`effort`、`override`）或非对象返回 400 `invalidBody`，不会到达 Launcher，也不能借作答提权或改模型。三个 id 去除首尾空白后必须匹配 `[A-Za-z0-9_-]{1,128}`，否则分别返回 400 `invalidSession` / `invalidRun` / `invalidRequest`；`decision` 必须是普通对象并原样交给 Launcher / broker 校验，审批为 `{ choice: optionId }`，提问为 `{ answers: { [questionId]: string[] } }`（非空、覆盖全部问题、选项 / 自定义与 secret 规则同上）。非法 decision 返回 400 `invalidDecision`，记录保持 `pending`，可修正后重试。
- **成功与错误映射**：成功返回 200 `{ ok: true, request }`，`request` 为 `answered` 安全视图（secret 仅为 `[REDACTED]`）；请求只结算一次，同时清除该请求的待决提醒重试计时并刷新 run 活动时间与 `revision`。`invalidDecision` 等校验错误 400；未知 run / 跨会话 / 未知或跨 run 的 `requestId` 404 `notFound`；`alreadyAnswered` / `expired` / `cancelled` 409；Launcher 正在停止时 `unavailable` 503；其它异常 500 `{ error: "answerFailed" }` 并只记有界诊断。错误响应只含短错误码，不回显答案、协议 `detail` 或异常详情。
- **`/state` 下发 `run.requests`**：`GET /antigravity-monitor/state` 只在当前请求会话归属的 `launched` run 确实有交互记录时附加 `run.requests`，内容为按请求时间从旧到新的安全视图数组，含 `pending` 与已回答 / 已过期 / 已取消的终态历史。纯日志 run、无交互记录的 run（包括从账本恢复的 hydrated run）没有该字段；其它会话的记录不会泄漏。视图沿用上述安全字段，不含 `sessionId`、原始协议参数、原生请求 id 或线程 / 进程句柄；secret 答案只以 `[REDACTED]` 出现。交互记录与历史仍是内存态，随 run 被 `prune` 或插件重载 / DSH 重启丢失，不做磁盘持久化；run 自身的持久状态/摘要可跨重载读取（见「可恢复运行账本与可靠通知 Outbox（M2）」）。

### RunCard 展示与提交

- **自动展开与多待决**：只要 run 带有待处理交互，RunCard 就自动展开；运行中新出现的 pending 也会再次自动展开（即使之前手动收起）。用户仍可手动折叠，同一待决项不会强制弹回；折叠后头部仍显示本地化的「等待审批」/「等待回答」徽标（多个时带数量）以及首条待决提示。`InteractionPanel` 会渲染全部 pending 审批 / 提问，不只第一条。
- **审批交互**：显示本地化类型与按钮、adapter 提供的标题 / 摘要，以及最多 4 条有界安全 `details` 风险摘要（如命令、cwd、原因等；不展示原始协议载荷）。按钮标签按已知 Codex 选项 id、ACP `kind` 或合成 Cancel 语义本地化；未知选项原样显示 adapter 的 label。提交必须使用原始 `option.id`，不是翻译后的显示文字。发送中按钮禁用且用 ref 防重复点击，当前按钮显示「提交中…」；成功后立即显示「已送达，外部运行继续…」并把该条转为已回答历史（优先用服务端返回的安全视图），不依赖下一次轮询；失败显示本地化可读错误并保留可重试按钮，绝不显示已送达。
- **提问交互**：显示每个问题的 `header` / `question`；带 `options` 时选项为单选按钮并展示 `label` / `description`，有 `isOther` 时选项与自定义文本互斥（选选项清空自定义，输入非空自定义取消已选）；无选项时为自由文本。`isSecret` 的自定义或自由文本输入使用 `type="password"` 且关闭 autocomplete（非敏感自由文本用 textarea）。多题全部必须非空，前端逐题校验并显示本地化必填提示，未通过不发请求；提交 `{ answers: { [qid]: [answer] } }`。secret 草稿只存在组件状态，不写入持久化存储或日志，成功后清空本地输入；失败保留草稿可重试且不显示已送达。
- **历史回看与脱敏**：已回答 / 已过期 / 已取消记录展示本地化状态与已知原因（如超时未响应、当前轮次已结束、已取消、协议连接中断、插件已关闭、告警超时、运行已结束），未知原因仅显示有界首行。已回答审批显示所选选项（已知语义本地化，否则原 id）；普通提问显示问答；`isSecret` 或被标记 `[REDACTED]` 的答案永不回显，记录视图只有 `[REDACTED]`，界面只显示本地化的「已隐藏（敏感答案）」且 DOM 文本不含明文。重新打开面板、重新挂载 RunCard 时由 `/state` 的 `run.requests` 重新读取历史，终态记录在 run 仍被当前内存跟踪期间保留；交互历史不写入账本，插件重载后不会恢复。
- **界面同步与样式边界**：提醒进入会话不等于面板实时推送，RunCard 仍通过既有 `/state` 轮询获取其它操作者或原生侧导致的更新；只有当前页面提交成功时用本地已送达状态立即更新，不等下一轮 poll。中英文文案同步维护在内置字典和 `locale/en.json` / `locale/zh.json`。

### 待决请求提醒与巡检

- **提醒方式与内容**：每次请求进入 `pending` 后，Launcher 立即调用 `notifyInteraction`（由 `index.js` 的 `createInteractionNotifier` 注入），通过 `agent.steer`（next-step inbox，唤醒空闲/运行中 Agent；仅无 `steer` 的旧宿主回退 `agent.followup`）向**发起该 run 的会话**发送一条用户可见的自动提醒，`source.kind` 为 `antigravity-monitor-interaction`。主会话当前工具返回后的下一 step 即可领取；成功交接会让同一会话中阻塞的插件等待提前返回 `attention`，但仅 `steer` 成功交接（带 `yieldable: true` 的 ack）会让同一会话中阻塞的插件等待提前返回 `attention`；`followup` 回退仍会入队/确认但不触发让出，也不会替用户作答或把提醒当作批准；若主 AI 正忙在其它非插件长工具中，仍需等该工具返回的 step 边界。消息以 `[外部运行待决请求]` 开头，明确说明这是插件自动发出的提醒、不是用户回复或授权，要求 AI 不要替用户批准或作答、仅提醒用户本人前往 DSH「外部运行」面板或对应 RunCard 直接选择 / 填写提交。内容有界：harness、短 id、`runId` / `requestId`、类型、截断标题（120 字符）与摘要（280 字符），审批最多列出 6 个选项标签（各 60 字符），提问最多 4 个问题提示（各 80 字符）；绝不含答案、secret、原始协议载荷、`sessionId` 或完整 `details`。
- **投递重试与清理（M2 持久 Outbox）**：回调同步抛错、返回 rejected thenable 或读取 `then` 抛错均视为失败并记有界诊断；只要请求仍 `pending` 且 run 仍 running，经持久 Outbox 按 `1s → 2s → 4s → 8s → 16s` 指数退避重试，之后上限保持 `16s`，失败条目离线保留、上线补投。生产 notifier 显式 ack（带本次 `messageId`）只把条目置为 `sent` 等待确认；只有 `session/event` 的真实 `user/message`（同 `messageId`、`source.kind: "antigravity-monitor-interaction"`）才确认 `delivered` 并不再重发；旧注入 fake notifier 无显式 ack 时仍按旧语义直接视为送达。`agent/inbox/discarded`/`agent/disposed` 可把未确认项恢复重试（新 `messageId`）；两个 pending 请求各自独立。回答立即清除该请求计时并持久 supersede 其提醒项；请求过期 / 取消、run 结束 / 停止 / `prune`、轮次取消或推进同样立即持久 supersede，此后不再投递；整个宿主重载后 broker 不恢复，旧交互 Outbox 项统一 `superseded` 不补发。投递/确认只影响提醒状态，不改变 run 状态、结果、告警计时或后台完成通知；secret 与请求详情不写入 Outbox。`steer` 被接受时向同会话阻塞等待发出内容无关的 attention（只含 `type: "interaction"`、`runId`、`requestId`），让主循环在下一 step 读到提醒并提示用户；该交接不会批准/作答、不会清除 pending 或改变交互状态，实际作答仍只走用户专用的 `/answer` 或 RunCard。
- **不作为用户回复或告警提醒**：`antigravity-monitor-interaction` 既不是真实用户消息 `user`，也不是 watchdog 的 `antigravity-monitor` 提醒；真实用户回复监听器与自动停止计时只认各自的 source，因此待决提醒不会被计入用户已回复，不会取消告警自动停止，也不会启动或重置告警计时。
- **pending 期间抑制巡检**：只要 running run 仍有待处理交互，watchdog 就跳过它的告警评估，清空既有 `warnings`、告警 episode、已通知 / 待通知 code 与自动停止计时器，不报 `stalled` / `possibleLoop`，也不会自动停止；面板合并快照同样清空该 run 的 `warnings`。用户作答后 `pendingCount` 清零且 `lastActivityAt` 更新为作答时间，后续巡检从作答时间重新计时并恢复普通告警。现有告警提醒 / 自动停止与后台完成通知的语义保持不变。

### Launcher 编程 API（Host 进程内）

这些是 Host 进程内的受信任编程 API，不是 DSH 模型工具；`answerRequest` 也是下述 owner-only `POST /antigravity-monitor/answer` 与 RunCard 提交实际调用的路径（浏览器不直接调用 Launcher 对象）。请求的 `runId` 必须仍被该 Launcher 跟踪（live 或账本 hydrated 历史）且归属传入的 `sessionId`，否则以 `notFound` 拒绝（包括跨会话和跨 run 访问）。交互 broker 记录只在内存；M2 另外在 `Launcher` 上提供 outbox 编程方法（如 `reconcileOutbox`/`retryOutbox`/`noteAgentAvailable`/`noteAgentDisposed`/`noteNotificationConfirmed`/`noteNotificationDiscarded`），供 Host 事件接线与受信任代码使用，不是模型工具也没有新增 HTTP 路由。

- `answerRequest(runId, sessionId, requestId, decision)`：对一条 `pending` 记录作答，成功返回更新后的安全视图，并更新 run 的 `updatedAt` / `lastActivityAt` 与 Launcher `revision`。审批用 `{ choice: optionId }`，`optionId` 必须是该记录实际提供的选项 id（包括 ACP 合成 Cancel 的 id）；提问用 `{ answers: { [questionId]: string[] } }`，必须覆盖每个问题且满足上述非空、选项标签 / 自定义文本规则。有效作答只结算一次，记录变为 `answered`，原生请求收到对应决定。
- `listRequests(runId, sessionId)`：按请求时间从旧到新返回该 run 的安全视图数组（含已结算历史）。`getRequest(runId, sessionId, requestId)`：返回单条安全视图；未知或属于其它 run 的 `requestId` 返回 `notFound`。

安全视图字段固定为 `requestId`、`runId`、`harness`、`kind`、`type`、`title`、`summary`、`details`、`options`、`questions`、`status`、`requestedAt`、`resolvedAt`、`reason`、`decision`。`requestId` 是不透明 id；视图不暴露原始协议参数、原生请求 id、`sessionId`、线程 / 进程句柄或回调。标题、摘要、选项 / 问题文本和 `details` 都有长度上限并截断；`details` 只保留有界的、JSON 安全的风险摘要（如命令、cwd、原因、文件变更摘要等），循环引用、非有限数值和不支持的值会被清洗，返回值是快照拷贝。

状态为 `pending`、`answered`、`expired`、`cancelled`，终态历史在 run 仍被跟踪期间保留可查。错误带稳定 `code`：`invalidDecision`（决策不合法，记录保持 `pending`，可用正确决策重试）、`alreadyAnswered`、`expired`、`cancelled`、`notFound`（未知 run / 跨会话由 Launcher 抛出，未知或跨 run 的 `requestId` 由 broker 抛出）；Launcher 正在停止时 `answerRequest` 抛 `unavailable`。run 被 `prune` 淘汰后，其交互记录整体丢弃且不能再查询（`notFound`）。每个 run 默认最多保留 50 条记录，超出时只淘汰最旧的终态记录，永不淘汰 `pending`。

同一 run 的排队 steer 下一轮或 `continueRun` 续跑轮会使用新的请求 generation 与新的 `requestId`，不会让旧轮回调登记进新轮；旧的已回答 / 过期 / 取消历史继续保留。完整状态机、原因码与边界见 [docs/DETAIL.zh.md](docs/DETAIL.zh.md)。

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
| `/antigravity-monitor/conversations?sessionId=...` | GET | 仅 owner 可读。返回 `{ generatedAt, currentSessionId, conversations }`；该会话在 workspace registry 有归属时顶层另带 `currentWorkspace`（`{ id, title }`），供状态快照兜底会话按父工作区归组。每项 = 同一 `harness` + 同一原生 `externalId` 的外部 agent 会话（同一条外部原生 thread，续跑、续轮归同一条；`externalId` 缺失时回退到单条 run 的 `id`），同一条内所有 run 的 harness 必须相同，同一 DSH 会话可以有多条单 CLI 会话。每项包含稳定 `conversationId`（`harness + ':' + (externalId || run.id)`，不显示）、`sessionId`（所属 DSH 会话，客户端拉 `/state?sessionId=` 用）、`isCurrent`（仅表示该条归属当前 DSH 会话，可多条 true）、有界 `title`（同组最早 run 的标题）、工作区文件夹名 `workspace`、`worktree`、父工作区名 `parentWorkspace` 与父工作区 id `parentWorkspaceId`（按该条 `sessionId` 所属的 DSH workspace registry 工作区得出，无归属或 registry 不可用时省略）、`harness`、`model`、`effort`、`runCount`（组内 run 数）、`runningCount`、`updatedAt`、`status`。每次只遍历 Launcher 已加载的 live 和账本记录，响应限于列表字段，省略完整路径、回复、步骤和请求详情。会话 ID 缺失、重复或非法时返回 400，非 owner 返回 403，其它 HTTP 方法返回 405。 |
| `/antigravity-monitor/state?sessionId=...` | GET | 指定会话的运行快照：先用完整全局快照与 launcher 记录（含账本恢复的 hydrated 历史）合并去重（按外部 id / prompt，保留日志 run 的步骤与 token），再只保留绑定到该 `sessionId` 的运行；`sessionId` 缺省或非法时 `runs` 为空。可选只读字段 `runs[].taskText` 保留首轮派单的段落和换行，上限 `MAX_PROMPT_CHARS`（20,000 字符），超限时带 `taskTextTruncated: true`。优先取 Launcher 内存中的初始 `prompt`，缺失时取对应日志中首条用户消息，续跑和排队指令不替换首轮派单。仅从账本恢复且没有匹配日志时只有 `title`（≤110 字符）。所有 `runs[]` 都带 `conversationId`（与 `/conversations` 条目同一规则），客户端据此只把选中外部会话的 run 交给内容区。全文字段仅用于内存和所属会话的快照，不进入 `control`、AI 工具、通知、账本或 Outbox。字段包含 `matched`、`matchedTool`、`modelFamily`、`effort`、`errorCode`、`launched`、`permission`、`context`（有上下文数据时的 `{ used, window, percent }`，否则 `null`）等，状态可为 `running`/`done`/`failed`/`interrupted`；hydrated run 带持久化的摘要/错误/模型/外部 id 等，hydrated 历史不受实时 lookback 过滤。`matchedCount` 与 `totalRecent` 均为指定会话绑定的运行数，`promptCount` 为会话日志里的调用次数。属于指定会话且 `launched` 的 live run 有交互记录时，额外带 `requests`：按请求时间从旧到新排列的 `pending` / `answered` / `expired` / `cancelled` 安全视图数组（字段见「待处理交互（审批与提问）」）；无记录、hydrated 或纯日志 run 不含该字段，跨会话不附加，视图不含 `sessionId` / raw 句柄、secret 仅为 `[REDACTED]`，交互记录仅存内存 |
| `/antigravity-monitor/options?sessionId=...` | GET | 两种 harness 的可选模型与思考强度（非阻塞快照：冷启动/过期探测/强制刷新进行中立即返回 `pending: true` 与可用旧缓存或内置占位回退列表，完成后返回 `pending: false` 与最终缓存；只启动一次共享后台探测）。可选 `refresh=1`（只认值 `1`）强制跳过新鲜缓存重新探测，其他值/缺省沿用现有缓存；强制探测在途时普通轮询仍返回 `pending: true`。并附带解析后的 `defaults`（每个 harness 的 `{ model, effort, source, permission, allowSubagents, maxDepth, maxConcurrent }`）、顶层 `defaultPermission` 与顶层 `autoCompactThresholdTokens`（当前生效阈值：面板保存值优先，否则回退插件 Config） |
| `/antigravity-monitor/defaults?sessionId=...` | POST | body `{ autoCompactThresholdTokens?, harnesses: { antigravity?: { model, effort, permission?, allowSubagents?, maxDepth?, maxConcurrent? }, codex?: { model, effort, permission?, allowSubagents?, maxDepth?, maxConcurrent? } } }`，`permission` 为 `readonly`、`auto` 或 `allow`；`harnesses` 可省略（仅保存阈值时）或与 `autoCompactThresholdTokens` 一起提交；`pending: true` 时不等后台探测，按已有可信 live 快照或信任保存值规则立即落盘；合并保存默认值并返回 `{ ok: true, pending, defaults, saved, autoCompactThresholdTokens }`；只传 `model`/`effort` 时保留已保存的权限、子代理设置与阈值，未传 `autoCompactThresholdTokens` 时保留已保存阈值；`0` 会保存为禁用；校验失败（含非法权限 `invalidPermission`、非法阈值 `invalidAutoCompactThreshold`）返回 400 和 `{ error, message, harness? }` |
| `/antigravity-monitor/cancel` | POST | body `{ sessionId, launchId }`，取消属于该 `sessionId` 且仍在运行的 Launcher 启动记录（立即结算等待中的 AI 工具调用、abort 并清理子进程与定时器），成功返回 `{ ok: true }`；非 owner 403，非法 body 400（`invalidBody` / `invalidSession` / `invalidLaunch` / `invalidJson` / `bodyTooLarge`），未知或跨 session 404 `notFound`，非 running 409 `notRunning` |
| `/antigravity-monitor/answer` | POST | **新增** 用户专用、owner-only 作答路由（AI 无对应模型工具）。body 仅允许四个顶层键 `{ sessionId, runId, requestId, decision }`，id 为去空白后匹配 `[A-Za-z0-9_-]{1,128}` 的字符串，`decision` 为普通对象原样交 Launcher / broker：审批 `{ choice: optionId }`，提问 `{ answers: { [qid]: string[] } }`。成功 200 `{ ok: true, request }`（`answered` 安全视图，secret 仅 `[REDACTED]`，响应不回显答案或 detail）。guest / 非 owner 403 `forbidden`；非 POST 405（`Allow: POST`）；body 非法 / 额外键（如 `permission`、`model`、`override`）400（`invalidBody` / `invalidSession` / `invalidRun` / `invalidRequest` / `invalidDecision`），畸形 / 超 64 KiB 为 `invalidJson` / `bodyTooLarge`；未知、跨会话或跨 run 404 `notFound`；`alreadyAnswered` / `expired` / `cancelled` 409；Launcher 正在停止 `unavailable` 503；未知异常 500 `answerFailed`。仅结算一次并刷新活动时间 / `revision`、清该请求提醒计时 |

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
    launchTimeoutMs: 1800000  # 每轮最长运行时间（首轮、排队转入的下一轮、续跑轮各自重新计时），超时会终止该轮子进程并标记失败
    defaultPermission: readonly  # 该 harness 未保存合法 permission 时的回退默认权限：readonly、auto 或 allow（面板保存的 defaults.json 优先）
    autoCompactThresholdTokens: 320000  # 插件启动的外部运行的原生 auto-compaction 阈值（token），0 禁用，正整数限制在 10000–10000000；默认 320000；面板 defaults.json 保存值优先（目前仅对 Codex 生效，Antigravity 的 agy acp 忽略）
```

## 限制

- Antigravity 与 Codex 的日志格式、ACP 与 app-server 内部协议都属于内部实现，不是稳定 API；格式或字段一变，解析、最终回答文本提取和派单可能失效，直到本插件更新。
- 会话归属依赖 launcher 记录的调用方会话 id 和 prompt 文本的启发式匹配。prompt 先归一化空白：仅精确相等，或较短者长度 ≥40 且被较长者整段包含（含完整前缀）才算匹配；仅前若干个字符相同不再视作匹配。既没有 launcher 记录、prompt 又被改写或包装到无法识别的运行不会出现在任何会话的列表里（即使仍在 lookbackHours 窗口内）。会话日志缺失时无法按 prompt 匹配，只显示有 launcher 记录绑定的运行。会话日志的 cwd 读取按文件 mtime/size 缓存，文件变化或缺失时重读。
- 状态是推断出来的：Antigravity 依据显式错误，或最后一个不带工具调用的 assistant 步骤；Codex 依据 `task_complete` / 错误事件；否则运行会一直保持 running，直到 `staleAfterMs` 内都没有变化。AI 工具启动的 run 在内存中以启动流程的最终结果为准。
- 默认模型设置是全局的（不按会话区分）。选项探测会创建一个临时 Antigravity 会话后关闭；Codex 探测只启动一次 app-server 并列出模型。
- 子代理限制也是全局、按 harness 分开的用户级设置。Codex 通过启动参数硬性限制；Antigravity 只能通过 prompt 指令软约束，模型可能不遵守。子代理并发上限按单个外部会话计算；嵌套层数取决于各 agent 自身对指令的遵守程度（Antigravity）或 V1 后端的 `agents.max_depth`（Codex）。
- 选项探测仍在后台进行时界面先显示内置占位回退列表与低调的探测中状态，不显示失败警告且表单可操作/保存；只有最终探测确实失败才显示回退警告。最终失败后或任何时候都可点标题栏的「刷新模型列表」重新探测（跳过缓存；折叠时会自动展开）。回退列表下保存不做模型列表校验，AI 工具在最终失败时也只校验格式；如果保存/指定的模型实际不可用，会在启动或运行时报错。真实外部 CLI 探测仍可能耗时较长，面板只是不再等待它才能显示和编辑。
- 运行权限按 harness 保存在面板设置（`defaults.json` version 2）中，属于用户级设置，未保存或值非法时回退插件 Config 的 `defaultPermission`（默认 `readonly`）；AI 工具参数不能更改。读取旧 `version: 1`/缺省 `version` 的 `defaults.json` 或旧 `schemaVersion: 0/1` 的 `ledger.json` 时，旧 `allow` 安全迁移为 `auto`，避免静默提权。只读权限下 Antigravity 带 `--sandbox` 并对 `session/request_permission` 一律返回 `cancelled`；Codex 使用 `sandbox: "read-only"` + `approvalPolicy: "never"`，执行/写入审批自动拒绝，不产生待处理记录。`auto`（工作区内放行）为可写权限：Antigravity 保持 `--sandbox` 并在校验会话与选项后仅按精确 `kind`（`allow_once` → `allow_always`）内部放行（无匹配则 `cancelled`，不触发 pending/提醒；注：本机 Windows 11 24H2 上 `agy` 1.5.31 日志可能出现 `Terminal sandbox unavailable`，用户已知悉并选择仍照常自动放行）；Codex 使用 `approvalPolicy: "on-request"` + `sandbox: "workspace-write"`，越界审批暂停等待用户点击（失败关闭）。`allow`（完全允许 / Full access）为高风险可写权限：Antigravity 移除 `--sandbox` 并传 `--dangerously-skip-permissions`（同时 `requestHandler` 防御性内部放行）；Codex 使用 `approvalPolicy: "never"` + `sandbox: "danger-full-access"`，意外审批失败关闭，`item/permissions/requestApproval` 仍返回空权限、`mcpServer/elicitation/request` 仍 `decline`。Codex 的 `item/tool/requestUserInput` 在 `readonly`、`auto`、`allow` 三种权限下都等待真实用户答案。以上新权限语义目前仅通过本地假子进程/Mock 自动化测试验证，合并并重启 DSH Desktop 后仍需实机复验。详见「待处理交互（审批与提问）」。
- 待处理交互现已具备完整用户层：仍不新增模型可调用的回答 / 审批 / 待处理列表工具（审批与回答保持 user-only），而是通过 owner-only `POST /antigravity-monitor/answer`、`/state` 的 `run.requests`、RunCard 表单 / 历史与待决提醒。**交互 broker 记录、历史、pending 请求与 secret 仍只在 Host 内存中，插件重载 / DSH 重启即丢失，不写账本/Outbox**；M2 的持久 Outbox 只保存交互提醒元数据并在重载时 supersede 旧提醒，不恢复待审批/待回答请求。运行账本、状态分类、续跑与 Outbox 的恢复/限制见「可恢复运行账本与可靠通知 Outbox（M2）」。
- 验证边界：M3 之前的 M2 基线为 422 项通过（全部使用本地假子进程 / Mock / 可控 timers / `os.tmpdir()`；Host apply 测试按 host 隔离 `DSH_HOME`，不写真实 `~/.dsh`，不启动真实外部 agent），包括真实 Launcher + 真实 ACP / Codex 适配器 + 本地 fake 子进程 + 真实 `/state` 合并与 `/answer` 路由的端到端流程（审批 / 提问送达、非法决策与越权、跨会话 / 重复作答、只读自动拒绝等），以及新增的账本 schema/迁移/未来版本保护/原子写故障/损坏隔离/容量、hydrated 历史/停止为 interrupted/prune/写盘失败、真实 fake 适配器 `thread/resume`/`session/resume` 成功与失败集成、Outbox 确认/离线/退避/合并/抑制/丢弃/dispose/重载/恢复 inbox pending-ID 对账/secret 与 Host `agents.list`/`sessionData`/事件接线测试（含 superseded 旧提醒被 DSH 延后投递时忽略的回归）。真实 DSH 0.3.0-rc.4 重启验收已由主会话执行，确认 hydrated done 的 Codex/Antigravity 同 runId 续跑成功，并暴露旧 Host 的 completion 重复补发与旧 interaction 提醒延后投递现象（详见上文 M2 限制）；本 worktree 修复仅以本地 fake/Mock 回归验证，修复后的 Host 仍需重启后实机复验。真实 `agy` 与真实 Codex turn 尚未用本修复后的新待处理流程完成最终实机端到端复验；待决提醒现在优先作为进入发起会话的 next-step `steer` 通知，不保证用户已读或点击，也不是面向面板的实时推送专线——面板仍靠既有 `/state` 轮询同步（仅当前页面成功提交后立即本地显示已送达）。不能把本地 fake / mock 测试当作真实供应商端到端已验证。
- 只能停止本插件 Launcher 启动且仍为 running 的 live 运行（面板上带 `cancellable: true` 的卡片）。插件重载后旧的 running 记录变为 `interrupted`（没有存活进程句柄，不可停止、不可续跑），或 DSH 原生 `subagent_antigravity` / `subagent_codex` 产生的纯日志运行没有进程句柄，无法通过 `/cancel` 取消；已结束/已中断的记录返回 409 `notRunning`。
- 显式 `directory` 校验工作树登记，不要求目录干净或处在特定分支。派发前请检查未提交的改动，避免外部客户端同时写入。
- 巡检警告只是启发式提示：无法判断语义上的死循环（不同参数的反复无效重试不会触发 `possibleLoop`）；`stalled` 依赖日志更新时间和步骤/token 变化，看不到日志的 launcher-only run 只能按启动/最后活动时间并以 2 倍阈值宽松判断，最后一个含工具的步骤中仍有工具在途时阈值至少放宽到 15 分钟（若该 running 状态是日志残留，会相应延迟 stalled 告警），且日志-only run 可能随 `staleAfterMs` 变成 `done` 而自动清除警告。警告本身不会立即停止运行；只有在提醒真正进入会话后用户超过 `warningAutoStopAfterMs` 未响应才会自动停止该 Launcher run（提醒失败/无 live Agent/仅入队未真正进入会话不自动停止），否则需要手动点「停止」。
- 会话面板以所在会话为范围。侧栏会话导航以本机插件账本和 Launcher 记录为范围，并补入当前会话的纯日志运行。Diff 来自运行过程捕获的输出。
- Windows 下通过 `.cmd` / `.bat` 启动的命令（如某些 CLI shim）显式经 `cmd.exe /d /s /c` 执行并对可执行路径与参数严格引用；参数包含 `"`、`%`、`!`、`&`、`|`、`<`、`>`、`^`、括号、换行或 NUL 时直接报错拒绝，可执行路径包含 `"`、`%`、`!`、换行或 NUL 时同样拒绝，不会静默转义。
- 上下文占用依赖内部日志/协议字段：Codex 新会话记录 `last_token_usage`/`model_context_window`，旧日志或缺失字段时为 `null`；Antigravity transcript 不提供窗口，日志回退只有 `used`（`percent` 为 `null`），只有 ACP `usage_update` 才给窗口；压缩后 Codex 的上下文会清空直到下一条 `token_count`。自动压缩阈值不在启动前对模型窗口校验，当前仅 Codex 的 `-c model_auto_compact_token_limit` 生效（已实测触发原生压缩）；Antigravity 的 `AGY_CLI_AUTO_COMPACT_OVERRIDE` 对 `agy` 1.5.31 的 `agy acp` 不生效（ACP 模式不读取该环境变量，也无对应参数/配置项），Antigravity 运行仍使用默认压缩阈值并只显示上下文占用。
- 运行中接管只支持本插件 Launcher 当前 live 跟踪且属于当前会话的 run；`continue_external_agent` 还支持账本恢复的 `done`/`failed` run（需有原生 `externalId`），但拒绝 `interrupted`；DSH 原生子代理产生的纯日志 run 没有进程句柄与 Launcher 记录，不支持。`steer_external_agent` / `continue_external_agent` 没有 `permission` 参数，也不能覆盖 model / effort / directory；`continue_external_agent` 继承原 run 持久化快照设置。接管与续跑本身没有专用 HTTP 路由、面板按钮或客户端文案；M1 新增的 `/answer`、RunCard 交互与文案仅用于审批 / 提问，见「待处理交互（审批与提问）」；M2 的账本/恢复/Outbox 见「可恢复运行账本与可靠通知 Outbox（M2）」。
- Antigravity 的 ACP 没有 steer RPC，追加指令只能由 Launcher 按 FIFO 排队，在本轮结束后自动作为同一原生会话的下一轮送达；Codex 控制句柄就绪时原生插队，未就绪或 turn 恰好已结束时同样排队。`steerFailed` 只表示该条追加指令未送达，不会取消正在运行的 run，也不会自动重试或重启；队列在取消、失败、`warningTimeout` 自动停止、插件 `stop()` 时清空，之后绝不会再启动新轮。
- 续跑需要已拿到原生会话 id（`externalId`）；启动阶段即失败或从未建立原生会话的 run 返回 `notResumable`。续跑的 running 记录占用同一并发上限 4，每轮重置 `launchTimeoutMs` 计时并重置告警状态；中间轮不发送完成通知，最终回答与摘要只保留最后一轮文本。新轮启动前会等待上一轮 runner Promise settle（取消时旧子进程真正退出后再启动新轮），并忽略旧 generation 的迟到结算/回调；旧 `waitRuns` / `runAndWait` 等待者返回各自 generation 的不可变终态快照。运行控制元数据（状态、模型/effort/cwd/权限、原生 `externalId`、turnCount/continuation、快照、有界摘要/错误）持久化到账本，重载后 `done`/`failed` 可续跑、`running` 变 `interrupted` 并拒绝续跑；排队 steer 指令、步骤观测、完整 `finalText`/原始 prompt 与交互 broker/答案仍不持久化，重载后丢失。真实 DSH 0.3.0-rc.4 重启验收已由主会话确认 hydrated done 的 Codex/Antigravity 同 runId 续跑成功；原生 resume 协议保持不变，自动测试仍仅用本地 fake 子进程验证适配器确实收到 resume 原 id。
- 通知投递与观察边界：插件通过 DSH 的 next-step `steer` 投递提醒，并在同一会话的阻塞插件等待中触发 attention 让出；它不会抢占正在执行的非插件工具调用或正在生成的模型 step。若主 AI 卡在别的长工具中，或外部运行等待用户审批而通知失败/离线，插件等待仍会正常等到超时/终态/取消，不能把让出当作审批或万能打断。具体语义、提升后的前台运行与已验证范围见「[通知投递与阻塞等待让出（attention yield）](#通知投递与阻塞等待让出attention-yield)」。
- `launchTimeoutMs` 每轮计时器沿用全局 `setTimeout` 并 `unref`（未改为注入 `Launcher.timers`，以保持与既有测试及注入计时器假设一致）；回调捕获当时的 controller 与 generation，只有二者仍匹配且 run 为 running 时才 abort。告警自动停止计时与完成通知批量计时仍使用注入的 `Launcher.timers`。`waitRuns` 的等待超时也沿用全局 `setTimeout` 并 `unref`，在终态、timeout、attention 让出或 `Launcher.stop()` 时清除；attention 等待者集合与交接序号仅运行时存在，不写账本。
