# Antigravity 与 Codex 监控插件

一个 DSH bundle。它在会话面板中新增 **外部运行** 分区：监控本机的 Antigravity 与 Codex 运行记录，并可以直接在面板里选择模型、思考强度和权限，启动一个外部 agent 任务。
同一个面板也可以在右侧边栏以 **外部运行** 标签页打开。

## 显示位置

在 Chat 视图的标题栏打开会话面板（会话工具按钮旁边的面板开关）。该分区显示：

- harness、简短的外部会话 id、状态（running / done / failed）、模型与思考强度，
- 最后一步，以及带工具名和紧凑参数的步骤列表、每步状态、耗时与增量、思考摘要，
- token 总计（输入、缓存读取、输出）以及任何错误。

运行中的卡片默认展开；已完成（done）和失败（failed）的卡片默认收起。点卡片头可以手动展开或收起，运行中的卡片结束时会自动收起（手动切换过的状态会保留）。

由当前 DSH 会话派发或启动的运行会标记为 **本会话**；派发匹配方式是把 DSH 会话日志中记录的 `subagent_antigravity` / `subagent_codex` prompt 与外部日志里的第一条用户 prompt 做比较。

## 侧边栏标签页

侧边栏里的 **外部运行** 标签页显示与会话面板分区相同的内容（运行列表、折叠、模型与思考强度、启动表单），并绑定标签页所在会话：

- 在会话面板的「外部运行」分区点 **在侧边栏打开**；侧边栏未展开时会自动展开并聚焦该标签页，重复点击只聚焦同一个标签页。
- 或在右侧边栏的引导页（添加按钮打开的页面）里选择 **外部运行** 入口。
- 标签页跟随所在会话：切换 DSH 会话后显示新会话的运行列表与数据；面板占满侧边栏并可独立滚动。
- 关闭标签页、切换会话或卸载/重载插件时轮询会停止，不留定时器。

## 使用外部 agent（派单）

1. 点分区顶部的 **使用外部 agent** 展开表单。首次展开时 Host 会探测一次可用的模型与思考强度并缓存。
2. 选择外部 agent（Antigravity / Codex）、模型、思考强度、权限，填写任务 prompt，点 **启动**。
3. 启动后立刻返回并出现在列表里（即使日志索引还没跟上）；日志出现后会按外部会话 / 线程 id 与运行记录去重合并，不会重复显示。

- Antigravity 通过正式 ACP 客户端（`agy acp --process-per-session --sandbox`）创建会话，用 `session/set_config_option` 设置 `model` 与 `thought_level`，再发送 `session/prompt`。
- Codex 通过 `codex app-server --stdio` 创建线程，用 `turn/start` 携带 `model` 和 `effort`。
- 外部 agent 的 cwd 使用当前 DSH 会话日志里记录的 `cwd`。
- 面板的模型选项来自运行时探测：Antigravity 读取 `session/new` 的 `configOptions`；Codex 调用 `model/list` 读取每个模型支持的 `supportedReasoningEfforts`。探测失败时使用内置静态回退列表。
- 单选权限默认 **只读**：
  - Antigravity：只读时对 `session/request_permission` 一律返回 `cancelled`；选 **允许写文件和命令** 时选择第一个 `allow_once` / `allow_always`（与现有 ACP provider 的 allow 行为一致；Antigravity 的提问也会因此自动选第一项）。
  - Codex：只读使用 `sandbox: "read-only"` + `approvalPolicy: "never"`；允许使用 `sandbox: "workspace-write"` + `approvalPolicy: "on-request"` 并自动应答审批请求。不会使用 `danger-full-access`。
- 限制：prompt 最长 20000 字符；同时运行（启动中）的任务最多 4 个；同一时间只启动一个 prompt turn，面板暂不提供取消、排队或 steer 控件。
- 插件卸载或重组时会终止所有探测和运行中的子进程、清理定时器；启动记录只保存在内存中，重载后可从日志重新看到已落盘的任务。

## 数据来源（监控只读）

- `~/.gemini/antigravity-cli/brain/<conversation-id>/.system_generated/logs/transcript.jsonl`
- `~/.codex/sessions/**/*.jsonl`
- `~/.dsh/sessions/**/session.v4.jsonl.zstd`（读取派发 prompt 以匹配当前会话，以及当前会话的 cwd）

监控部分按字节偏移增量读取这些文件，解析出的状态只保存在内存中，不会向这些目录写入任何内容。派单只会在用户点击 **启动** 后驱动 Antigravity / Codex 自己的会话流程。

模型与思考强度来自日志：Antigravity 取最新 `step.model`（如 `gemini-4-neon-high`，解析为 family `gemini-4-neon` + effort `high`，同时保留完整 id）；Codex 取最新 `turn_context` 的 `model` 与 `reasoning_effort` / `effort`（缺失时参考 `thread_settings_applied`）。没有数据时不显示。

## 路由（均为 owner-only）

| 路由 | 方法 | 用途 |
| --- | --- | --- |
| `/antigravity-monitor/state?sessionId=...` | GET | 运行快照（原有字段不变，新增 `modelFamily`、`effort`、`errorCode`、`launched`、`permission` 等字段） |
| `/antigravity-monitor/options?sessionId=...` | GET | 两种 harness 的可选模型与思考强度（探测结果缓存） |
| `/antigravity-monitor/launch` | POST | body `{ sessionId, harness, model, effort, permission, prompt }`，返回 `{ runId, key, status }`，启动过程异步进行 |

## 配置

```yaml
- id: antigravity-monitor
  name: '@local/antigravity-monitor'
  config:
    pollIntervalMs: 1000      # Host 轮询间隔，250–60000
    lookbackHours: 24         # 只列出该时间窗内更新过的运行
    maxRuns: 30               # 返回给面板的运行条数
    staleAfterMs: 300000      # 无终止信号且长时间无更新 => 视为 done
    agyCommand: agy           # Antigravity CLI 可执行文件（作为 acp 子进程启动）
    codexCommand: codex       # Codex CLI 可执行文件（作为 app-server --stdio 启动）
    probeTimeoutMs: 15000     # 模型选项探测超时，1000–120000
    launchTimeoutMs: 1800000  # 单次派单最长运行时间，超时会终止子进程并标记失败
    defaultPermission: readonly  # 表单默认权限：readonly 或 allow
```

## 限制

- Antigravity 与 Codex 的日志格式、ACP 与 app-server 内部协议都属于内部实现，不是稳定 API；格式或字段一变，解析和派单可能失效，直到本插件更新。
- 会话归属依赖 prompt 文本的启发式匹配。prompt 被改写或包装到无法识别的运行，会在全局近期列表中不带标记显示。
- 状态是推断出来的：Antigravity 依据显式错误，或最后一个不带工具调用的 assistant 步骤；Codex 依据 `task_complete` / 错误事件；否则运行会一直保持 running，直到 `staleAfterMs` 内都没有变化。派单启动的 run 在内存中以启动流程的最终结果为准。
- 选项探测会创建一个临时 Antigravity 会话后关闭；Codex 探测只启动一次 app-server 并列出模型。
- Codex 的最终 sandbox 由 Codex 自身的平台与配置策略决定；插件在「允许写文件和命令」时传入 `workspace-write`，但某些 Codex 版本/平台可能仍把它收敛为只读并改走审批，插件会按上面的策略应答审批请求。
- 该分区列出全局的近期运行，不会只过滤当前会话，也不读取 git diff。
