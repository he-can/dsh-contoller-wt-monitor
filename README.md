# Antigravity 与 Codex 监控插件

一个只读的 DSH bundle。它在会话面板中新增 **External runs** 分区，列出从本地日志中发现的近期 Antigravity 与 Codex 子 agent 运行记录。

## 显示位置

在 Chat 视图的标题栏打开会话面板（会话工具按钮旁边的面板开关）。该分区显示：

- harness、简短的外部会话 id、状态（running / done / failed），
- 最后一步，以及带工具名和紧凑参数的步骤列表、每步状态、耗时与增量、思考摘要，
- token 总计（输入、缓存读取、输出）以及任何错误。

由当前 DSH 会话派发的运行会被标记为 **This session**；匹配方式是把 DSH 会话日志中记录的 `subagent_antigravity` / `subagent_codex` prompt 与外部日志里的第一条用户 prompt 做比较。

## 数据来源（只读）

- `~/.gemini/antigravity-cli/brain/<conversation-id>/.system_generated/logs/transcript.jsonl`
- `~/.codex/sessions/**/*.jsonl`
- `~/.dsh/sessions/**/session.v4.jsonl.zstd`（仅用于读取派发 prompt，以匹配当前会话）

文件由 Host 按字节偏移增量读取，解析出的状态只保存在内存中。不会向这些目录写入任何内容。面板没有任何 approve、cancel 或 steer 控件。

## 配置

```yaml
- id: antigravity-monitor
  name: '@local/antigravity-monitor'
  config:
    pollIntervalMs: 1000    # Host 轮询间隔，250–60000
    lookbackHours: 24       # 只列出该时间窗内更新过的运行
    maxRuns: 30             # 返回给面板的运行条数
    staleAfterMs: 300000    # 无终止信号且长时间无更新 => 视为 done
```

## 限制

- Antigravity 与 Codex 的日志格式属于内部实现，不是稳定 API；格式一变，解析就会失效，直到本插件更新。
- 会话归属依赖 prompt 文本的启发式匹配。prompt 被改写或包装到无法识别的运行，会在全局近期列表中不带标记显示。
- 状态是推断出来的：Antigravity 依据显式错误，或最后一个不带工具调用的 assistant 步骤；Codex 依据 `task_complete` / 错误事件；否则运行会一直保持 running，直到 `staleAfterMs` 内都没有变化。
- 该分区列出全局的近期运行，不会只过滤当前会话，也不读取 git diff 或发送任何 prompt。
