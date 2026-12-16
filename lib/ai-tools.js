/** Model-facing tools for discovering external agents and delegating one-shot tasks to them. */

import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { HARNESSES, normalizePermission, normalizeSubagentSettings, resolveDefaults } from './defaults.js'
import { MAX_PROMPT_CHARS, MAX_CONCURRENT_RUNS, LaunchError, runView } from './launcher.js'
import { normalizeConfig } from './monitor.js'

export const LIST_TOOL_NAME = 'list_external_agent_models'
export const RUN_TOOL_NAME = 'run_external_agent'
export const START_TOOL_NAME = 'start_external_agent'
export const WAIT_TOOL_NAME = 'wait_external_agent'
export const LIST_RUNS_TOOL_NAME = 'list_external_agent_runs'
export const STOP_TOOL_NAME = 'stop_external_agent'

const WORKTREE_LIST_TIMEOUT_MS = 5000
const WORKTREE_LIST_MAX_BYTES = 1024 * 1024

/** Parse `git worktree list --porcelain` output into worktree root paths. */
export function parseWorktreeList(output) {
  const roots = []
  for (const line of String(output ?? '').split(/\r?\n/)) {
    if (!line.startsWith('worktree ')) continue
    const value = line.slice('worktree '.length)
    if (value) roots.push(value)
  }
  return roots
}

/** Run `git worktree list --porcelain` for the repository containing cwd without a shell. */
export function listGitWorktrees(cwd) {
  return new Promise((resolve, reject) => {
    execFile('git', ['-C', cwd, 'worktree', 'list', '--porcelain'], {
      encoding: 'utf8',
      timeout: WORKTREE_LIST_TIMEOUT_MS,
      maxBuffer: WORKTREE_LIST_MAX_BYTES,
      windowsHide: true,
    }, (error, stdout) => {
      if (error) {
        reject(error)
        return
      }
      resolve(parseWorktreeList(stdout))
    })
  })
}

function samePath(left, right) {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

async function realWorktreeRoots(roots) {
  const allowed = []
  for (const root of Array.isArray(roots) ? roots : []) {
    if (typeof root !== 'string' || !root) continue
    try {
      allowed.push(await fs.realpath(root))
    } catch {
      // Skip prunable worktrees whose directory no longer exists.
    }
  }
  return allowed
}

/**
 * Validate that directory is an exact, real-path git worktree root registered in
 * the repository containing sessionCwd. When sessionCwd is not inside a git
 * repository, validate against the repositories registering directory itself.
 * Returns the resolved real path.
 */
export async function resolveWorktreeDirectory(directory, sessionCwd, { listWorktrees = listGitWorktrees } = {}) {
  if (typeof directory !== 'string' || !directory.trim()) {
    throw new Error('The directory argument must be a non-empty absolute path to an existing registered git worktree root. Omit directory to use the session working directory.')
  }
  const requested = directory.trim()
  if (!path.isAbsolute(requested)) {
    throw new Error('The directory argument must be an absolute path (got "' + requested + '"); it must be an existing registered git worktree root. Omit directory to use the session working directory.')
  }
  let stats
  try {
    stats = await fs.stat(requested)
  } catch {
    throw new Error('The directory "' + requested + '" does not exist; directory must be an absolute path to an existing registered git worktree root.')
  }
  if (!stats.isDirectory()) {
    throw new Error('The directory "' + requested + '" is not a directory; directory must be an absolute path to an existing registered git worktree root.')
  }
  let requestedReal
  try {
    requestedReal = await fs.realpath(requested)
  } catch {
    throw new Error('The directory "' + requested + '" could not be resolved; directory must be an absolute path to an existing registered git worktree root.')
  }
  let roots
  let sessionInGit = true
  try {
    roots = await listWorktrees(sessionCwd)
  } catch {
    sessionInGit = false
  }
  if (sessionInGit) {
    const allowed = await realWorktreeRoots(roots)
    const match = allowed.find(root => samePath(root, requestedReal))
    if (!match) {
      throw new Error('The directory "' + requested + '" is not a registered git worktree root of the current repository. Allowed worktrees: ' + (allowed.length ? allowed.join(', ') : '(none)') + '. Omit directory to use the session working directory.')
    }
    return match
  }
  try {
    roots = await listWorktrees(requestedReal)
  } catch {
    throw new Error('The directory "' + requested + '" is not a registered git worktree root: git worktrees could not be read for the session directory "' + sessionCwd + '" or the target directory "' + requested + '". Omit directory to use the session working directory.')
  }
  const allowed = await realWorktreeRoots(roots)
  const match = allowed.find(root => samePath(root, requestedReal))
  if (!match) {
    throw new Error('The directory "' + requested + '" is not a registered git worktree root. Allowed worktrees: ' + (allowed.length ? allowed.join(', ') : '(none)') + '. Omit directory to use the session working directory.')
  }
  return match
}

const textOutput = () => ({
  schema: { type: 'string' },
  render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : String(value) }],
})

/** Render the model, effort, default, permission and limit information the model needs. */
export function formatModelList({
  options,
  defaults,
  agent,
  permission = 'readonly',
  maxConcurrent = MAX_CONCURRENT_RUNS,
  maxPromptChars = MAX_PROMPT_CHARS,
  timeoutMs = 1800000,
} = {}) {
  const names = agent ? [agent] : HARNESSES
  const lines = []
  lines.push('External agents available to ' + RUN_TOOL_NAME + ': ' + names.join(', ') + '.')
  lines.push('Fixed permission is a user setting per external agent; tool arguments cannot change it.')
  lines.push('Limits: up to ' + maxConcurrent + ' concurrent runs; prompt up to ' + maxPromptChars + ' characters; each run is aborted after ' + Math.round(timeoutMs / 1000) + ' seconds.')
  for (const name of names) {
    const harnessOptions = options?.harnesses?.[name] ?? null
    const choice = defaults?.[name] ?? { model: '', effort: '' }
    const subagents = normalizeSubagentSettings(choice)
    const subagentText = subagents.allowSubagents
      ? 'allowed (max depth ' + subagents.maxDepth + ', max concurrent ' + subagents.maxConcurrent + ')'
      : 'not allowed'
    const harnessPermission = normalizePermission(choice.permission)
      || normalizePermission(options?.defaultPermission)
      || normalizePermission(permission)
      || 'readonly'
    lines.push('')
    lines.push(name + ' — default model: ' + (choice.model || '(none)') + ' · default effort: ' + (choice.effort || '(none)') + ' · subagents: ' + subagentText + ' · fixed permission: ' + harnessPermission)
    if (harnessOptions?.source === 'fallback') {
      lines.push('  (live model detection failed; showing the built-in fallback list)')
    }
    const models = Array.isArray(harnessOptions?.models) ? harnessOptions.models : []
    if (!models.length) {
      lines.push('  (no models available)')
      continue
    }
    for (const model of models) {
      const efforts = Array.isArray(model.efforts) ? model.efforts : []
      const effortText = efforts.length
        ? efforts.map((effort) => effort.id + (effort.id === model.defaultEffort ? ' (model default)' : '')).join(', ')
        : '(none)'
      const nameText = model.name && model.name !== model.id ? ' (' + model.name + ')' : ''
      lines.push('  - ' + model.id + nameText + ' — efforts: ' + effortText)
    }
  }
  lines.push('')
  lines.push('Call ' + RUN_TOOL_NAME + ' with { agent, prompt, model?, effort?, directory? } to run a task and wait for the final answer. Omitted model or effort uses the defaults above; explicit values override them. directory is optional and must be an absolute path to a registered git worktree root: of the current repository when the session is inside a git repository, otherwise of the directory\'s own git repository; omit it to use the session working directory.')
  lines.push('For parallel or background work call ' + START_TOOL_NAME + ' with the same arguments: it returns { runId, harness, status, model, effort, directory, ... } immediately without waiting. Then use ' + WAIT_TOOL_NAME + '({ runIds: string[], timeoutMs? }) to wait (default 30000 ms, timeout does not cancel), ' + LIST_RUNS_TOOL_NAME + '() to list the current session\'s runs, and ' + STOP_TOOL_NAME + '({ runId }) to cancel one. Up to ' + maxConcurrent + ' runs can be active at once.')
  return lines.join('\n')
}

function launchErrorMessage(error) {
  if (!(error instanceof LaunchError)) return error
  switch (error.code) {
    case 'tooManyRuns':
      return new Error('Too many external agent runs are active (limit ' + MAX_CONCURRENT_RUNS + '). Wait for one to finish and retry.')
    case 'unavailable':
      return new Error('The external agent launcher is stopping or unavailable. Retry after the plugin reloads.')
    case 'sessionNotFound':
      return new Error('The current session working directory could not be determined.')
    case 'invalidSession':
      return new Error('The calling session id is not valid for external agent attribution.')
    case 'invalidModel':
      return new Error('The selected model is invalid. Call ' + LIST_TOOL_NAME + ' to see available models.')
    case 'invalidEffort':
      return new Error('The selected effort is invalid. Call ' + LIST_TOOL_NAME + ' to see available efforts for the model.')
    default:
      return new Error('The external agent run could not start: ' + error.code)
  }
}

const DEFAULT_RECENT_STEPS = 10
const MAX_RECENT_STEPS = 20

function normalizeRecentSteps(value) {
  if (value === undefined) return DEFAULT_RECENT_STEPS
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  return Math.min(MAX_RECENT_STEPS, Math.max(0, Math.floor(value)))
}

function lookupErrorMessage(error) {
  if (error instanceof LaunchError) {
    if (error.code === 'notFound') {
      return new Error('External agent run not found for the current session. Use ' + LIST_RUNS_TOOL_NAME + ' to see runs started by this session.')
    }
    if (error.code === 'notRunning') {
      return new Error('External agent run is not running (it already finished or was stopped).')
    }
    if (error.code === 'unavailable') {
      return new Error('The external agent launcher is stopping or unavailable. Retry after the plugin reloads.')
    }
  }
  return error instanceof Error ? error : new Error(String(error))
}

async function resolveRunRequest(args, exec, {
  launcher, defaultsStore, sessionContext, listWorktrees, toolName, checkAborted = () => {},
}) {
  checkAborted()
  const agent = typeof args?.agent === 'string' ? args.agent : ''
  if (!HARNESSES.includes(agent)) {
    throw new Error('Unknown external agent "' + agent + '". Valid agents: ' + HARNESSES.join(', ') + '.')
  }
  const prompt = typeof args?.prompt === 'string' ? args.prompt : ''
  if (!prompt.trim()) throw new Error('The prompt cannot be empty.')
  if (prompt.length > MAX_PROMPT_CHARS) {
    throw new Error('The prompt is too long (' + prompt.length + ' characters; maximum ' + MAX_PROMPT_CHARS + ').')
  }
  const context = sessionContext(exec)
  if (!context?.sessionId) {
    throw new Error(toolName + ' requires a calling agent session (no exec.agent session was available).')
  }
  if (!context.cwd) {
    throw new Error('Could not determine the current session working directory for the external agent.')
  }
  let runCwd = context.cwd
  if (args?.directory !== undefined) {
    runCwd = await resolveWorktreeDirectory(args.directory, context.cwd, { listWorktrees })
    checkAborted()
  }
  const options = await launcher.getOptions({ cwd: context.cwd })
  checkAborted()
  const harnessOptions = options?.harnesses?.[agent]
  if (!harnessOptions) throw new Error('No model options are available for ' + agent + '.')
  const defaults = resolveDefaults(options, defaultsStore.read())[agent]
  const models = Array.isArray(harnessOptions.models) ? harnessOptions.models : []
  const explicitModel = typeof args?.model === 'string' && args.model.trim() ? args.model.trim() : ''
  const explicitEffort = typeof args?.effort === 'string' && args.effort.trim() ? args.effort.trim().toLowerCase() : ''
  const model = explicitModel || defaults.model
  if (!model) throw new Error('No default model is configured for ' + agent + '; pass model or call ' + LIST_TOOL_NAME + '.')
  const chosen = models.find((item) => item.id === model)
  let effort = explicitEffort
  if (!effort) {
    if (!explicitModel) effort = defaults.effort
    else effort = (chosen && chosen.defaultEffort) || defaults.effort
    if (!effort && chosen) {
      const efforts = Array.isArray(chosen.efforts) ? chosen.efforts : []
      effort = efforts[0]?.id || ''
    }
  }
  if (harnessOptions.source === 'live') {
    if (!chosen) {
      const available = models.map((item) => item.id).join(', ') || '(none)'
      throw new Error('Unknown model "' + model + '" for ' + agent + '. Available models: ' + available + '. Call ' + LIST_TOOL_NAME + ' for model and effort details.')
    }
    const efforts = Array.isArray(chosen.efforts) ? chosen.efforts : []
    if (efforts.length && !efforts.some((item) => item.id === effort)) {
      throw new Error('Invalid effort "' + effort + '" for ' + agent + ' model ' + model + '. Available efforts: ' + efforts.map((item) => item.id).join(', ') + '. Call ' + LIST_TOOL_NAME + ' for details.')
    }
  }
  if (!effort) throw new Error('No reasoning effort is available for ' + agent + ' model ' + model + '.')
  return {
    agent,
    prompt,
    model,
    effort,
    context,
    runCwd,
    input: {
      sessionId: context.sessionId,
      harness: agent,
      model,
      effort,
      permission: defaults.permission,
      prompt,
    },
  }
}

/**
 * Build the model-facing tool definitions using the plain DSH tool contract
 * ({ name, description, parameters, output, execute }) so no DSH package import is needed.
 */
export function createExternalToolDefinitions({ launcher, defaultsStore, monitor, config, getDirectory, listWorktrees } = {}) {
  const effectiveConfig = config?.defaultPermission !== undefined && config?.launchTimeoutMs !== undefined
    ? config
    : normalizeConfig(config ?? launcher?.config ?? {})

  const sessionContext = (exec) => {
    const session = exec?.agent?.session
    const sessionId = typeof session?.id === 'string' ? session.id : ''
    if (!sessionId) return null
    let cwd = ''
    if (typeof getDirectory === 'function') {
      try {
        const value = getDirectory(session)
        if (typeof value === 'string' && value) cwd = value
      } catch {
        // Fall back to the session log cwd below.
      }
    }
    if (!cwd && typeof monitor?.sessionCwd === 'function') {
      try { cwd = monitor.sessionCwd(sessionId) || '' } catch { cwd = '' }
    }
    return { sessionId, cwd }
  }

  const listTool = {
    name: LIST_TOOL_NAME,
    description: 'List the Antigravity and Codex models and reasoning efforts available to run_external_agent and start_external_agent, including the user-configured default model and effort, the current fixed run permission for each agent, and run limits. Call this before choosing a model or effort, or when the user asks which external models are available.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        agent: {
          type: 'string',
          enum: HARNESSES,
          description: 'Only list this external agent. Omit to list both.',
        },
      },
    },
    output: textOutput(),
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const agent = typeof args?.agent === 'string' ? args.agent : undefined
      if (agent !== undefined && !HARNESSES.includes(agent)) {
        throw new Error('Unknown external agent "' + agent + '". Valid agents: ' + HARNESSES.join(', ') + '.')
      }
      const context = sessionContext(exec)
      const options = await launcher.getOptions({ cwd: context?.cwd || undefined })
      const defaults = resolveDefaults(options, defaultsStore.read())
      return formatModelList({
        options,
        defaults,
        agent,
        permission: effectiveConfig.defaultPermission,
        maxConcurrent: MAX_CONCURRENT_RUNS,
        maxPromptChars: MAX_PROMPT_CHARS,
        timeoutMs: effectiveConfig.launchTimeoutMs,
      })
    },
  }

  const runTool = {
    name: RUN_TOOL_NAME,
    description: 'Delegate a one-shot task to a local external agent (Antigravity or Codex) in the current session workspace, wait for it to finish, and return its final answer text (or an error). Use it when the user asks to run something with Antigravity or Codex, mentions an external model, or when an independent second agent is useful. Omitted model and effort use the user\'s configured defaults; the user may ask for a specific model, so pass model/effort when requested. Call list_external_agent_models for valid models, efforts, defaults, and limits. The run uses the fixed permission configured by the user for that agent (read-only unless the user set otherwise); there is no permission argument and the AI cannot change it through this tool. The run works in the session working directory by default; optional directory must be an absolute path to a registered git worktree root — of the current repository (the repository containing the session working directory) when the session is inside a git repository, otherwise of the directory\'s own git repository — and is passed to the external agent as its working directory and sandbox root. Omit directory to use the session working directory; subdirectories, paths that are not registered git worktree roots, and non-git directories are rejected. This call blocks until the run finishes; to run several tasks in parallel or work while an agent runs, use start_external_agent and then wait_external_agent / list_external_agent_runs / stop_external_agent.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        agent: {
          type: 'string',
          enum: HARNESSES,
          description: 'External agent to run: antigravity (ACP) or codex (app-server).',
        },
        prompt: {
          type: 'string',
          description: 'The task text for the external agent. It cannot be empty and is limited to ' + MAX_PROMPT_CHARS + ' characters.',
        },
        model: {
          type: 'string',
          description: 'Model id. Omit to use the user\'s default model. Valid ids and their efforts are listed by ' + LIST_TOOL_NAME + '.',
        },
        effort: {
          type: 'string',
          description: 'Reasoning effort id for the selected model. Omit to use the default (the model default when only model is set). Valid values depend on the model; see ' + LIST_TOOL_NAME + '.',
        },
        directory: {
          type: 'string',
          description: 'Optional absolute path to a registered git worktree root: of the current repository (the repository containing the session working directory) when the session is inside a git repository, otherwise of the directory\'s own git repository. The external agent runs with this directory as its working directory and sandbox root. Must be the exact worktree root after resolving real paths; subdirectories, paths that are not registered git worktree roots, and non-git directories are rejected. Omit to use the session working directory.',
        },
      },
      required: ['agent', 'prompt'],
    },
    output: textOutput(),
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const signal = exec?.signal
      const throwIfAborted = () => {
        if (signal?.aborted) {
          const error = new Error('External agent run cancelled')
          error.name = 'AbortError'
          throw error
        }
      }
      const prepared = await resolveRunRequest(args, exec, {
        launcher,
        defaultsStore,
        sessionContext,
        listWorktrees,
        toolName: RUN_TOOL_NAME,
        checkAborted: throwIfAborted,
      })
      let run
      try {
        run = await launcher.runAndWait(prepared.input, { cwd: prepared.runCwd, signal })
      } catch (error) {
        throw launchErrorMessage(error)
      }
      throwIfAborted()
      if (run?.status !== 'done') {
        const code = run?.errorCode ? ' [' + run.errorCode + ']' : ''
        const detail = run?.errorDetail ? ' — ' + String(run.errorDetail).slice(0, 300) : ''
        throw new Error('External agent run failed' + code + ' (' + prepared.agent + ' · ' + prepared.model + ' · effort ' + prepared.effort + '): ' + (run?.error || 'the run did not finish') + detail)
      }
      const finalText = typeof run.finalText === 'string' ? run.finalText.trim() : ''
      const header = 'External agent completed: ' + prepared.agent + ' · model ' + prepared.model + ' · effort ' + prepared.effort + ' · run ' + run.id + ' · directory ' + prepared.runCwd
      return header + '\n' + (finalText || '(The external agent finished without returning a text answer.)')
    },
  }

  const startTool = {
    name: START_TOOL_NAME,
    description: 'Start a local external agent (Antigravity or Codex) run in the background in the current session workspace and return immediately with a runId, without waiting for the result. Arguments and validation are the same as run_external_agent: omitted model and effort use the user\'s configured defaults, and the fixed user-configured permission applies (there is no permission argument). directory is optional and must be an absolute path to a registered git worktree root (of the current repository when the session is inside a git repository, otherwise of the directory\'s own git repository); omit it to use the session working directory. The run is bound to the current session and appears in the session panel with its Stop button. It is not cancelled when this tool call ends; running agents and plugin unload still cancel it. Up to 4 runs can be active at once. After starting, continue with other work and use wait_external_agent to wait for results, list_external_agent_runs to inspect the current session\'s runs, or stop_external_agent to cancel one.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        agent: {
          type: 'string',
          enum: HARNESSES,
          description: 'External agent to run: antigravity (ACP) or codex (app-server).',
        },
        prompt: {
          type: 'string',
          description: 'The task text for the external agent. It cannot be empty and is limited to ' + MAX_PROMPT_CHARS + ' characters.',
        },
        model: {
          type: 'string',
          description: 'Model id. Omit to use the user\'s default model. Valid ids and their efforts are listed by ' + LIST_TOOL_NAME + '.',
        },
        effort: {
          type: 'string',
          description: 'Reasoning effort id for the selected model. Omit to use the default (the model default when only model is set). Valid values depend on the model; see ' + LIST_TOOL_NAME + '.',
        },
        directory: {
          type: 'string',
          description: 'Optional absolute path to a registered git worktree root: of the current repository (the repository containing the session working directory) when the session is inside a git repository, otherwise of the directory\'s own git repository. The external agent runs with this directory as its working directory and sandbox root. Must be the exact worktree root after resolving real paths; subdirectories, paths that are not registered git worktree roots, and non-git directories are rejected. Omit to use the session working directory.',
        },
      },
      required: ['agent', 'prompt'],
    },
    output: textOutput(),
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const prepared = await resolveRunRequest(args, exec, {
        launcher,
        defaultsStore,
        sessionContext,
        listWorktrees,
        toolName: START_TOOL_NAME,
      })
      let run
      try {
        run = launcher.startBackground(prepared.input, { cwd: prepared.runCwd })
      } catch (error) {
        throw launchErrorMessage(error)
      }
      const view = runView({
        cwd: prepared.runCwd,
        harness: prepared.agent,
        model: prepared.model,
        effort: prepared.effort,
        status: 'running',
        ...run,
      })
      return JSON.stringify({
        runId: view.runId,
        harness: view.harness,
        status: view.status,
        model: view.model,
        effort: view.effort,
        directory: view.directory,
        startedAt: view.startedAt,
        updatedAt: view.updatedAt,
      }, null, 2)
    },
  }

  const waitTool = {
    name: WAIT_TOOL_NAME,
    description: 'Wait until all specified external agent runs started by the current session reach a final state (done or failed/cancelled) or the timeout elapses. Pass run ids returned by start_external_agent in runIds; results are returned in the same order with status, metadata and (when done) finalText, or (when failed) errorCode/error/errorDetail. allDone tells whether every run finished. The timeout (default 30000 ms, range 0-600000 ms) does not cancel runs; still-running runs remain active and can be waited on again, inspected with list_external_agent_runs, or stopped with stop_external_agent. Unknown run ids and runs owned by other sessions return an error.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        runIds: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          description: 'Run ids returned by start_external_agent. Results are returned in this order.',
        },
        timeoutMs: {
          type: 'integer',
          minimum: 0,
          maximum: 600000,
          description: 'Maximum time to wait in milliseconds (default 30000, range 0-600000). On timeout the runs keep running.',
        },
      },
      required: ['runIds'],
    },
    output: textOutput(),
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const raw = args?.runIds
      if (!Array.isArray(raw) || !raw.length) {
        throw new Error('runIds must be a non-empty array of external agent run ids.')
      }
      const runIds = raw.map((item) => (typeof item === 'string' ? item.trim() : ''))
      if (runIds.some((item) => !item)) {
        throw new Error('Each runId in runIds must be a non-empty string.')
      }
      let timeoutMs = 30000
      if (args?.timeoutMs !== undefined) {
        if (typeof args.timeoutMs !== 'number' || !Number.isInteger(args.timeoutMs)
          || args.timeoutMs < 0 || args.timeoutMs > 600000) {
          throw new Error('timeoutMs must be an integer between 0 and 600000 (milliseconds).')
        }
        timeoutMs = args.timeoutMs
      }
      const context = sessionContext(exec)
      if (!context?.sessionId) {
        throw new Error(WAIT_TOOL_NAME + ' requires a calling agent session (no exec.agent session was available).')
      }
      let result
      try {
        result = await launcher.waitRuns(runIds, context.sessionId, { timeoutMs })
      } catch (error) {
        throw lookupErrorMessage(error)
      }
      return JSON.stringify(result, null, 2)
    },
  }

  const listRunsTool = {
    name: LIST_RUNS_TOOL_NAME,
    description: 'List external agent runs started by the current session and still tracked in memory by the plugin launcher, newest first. Returns each run\'s runId, harness, status, model, effort, working directory, prompt title, start/update times, final summary for completed runs, and error details for failed runs. Use it to recover context or check background runs started with start_external_agent. Optionally pass runId to return only one run owned by the current session together with its most recent observed steps (recentSteps defaults to 10, clamped to 0-20; 0 omits steps); unknown or other-session run ids return a readable error. Runs from other sessions are not returned; records live only in memory and disappear after a plugin reload.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        runId: {
          type: 'string',
          description: 'Optional run id of a run owned by the current session. When provided, returns only that run; unknown or other-session run ids return a readable error.',
        },
        recentSteps: {
          type: 'integer',
          description: 'When runId is provided, include up to this many of the most recent observed steps (default 10, clamped to 0-20; 0 omits steps). Ignored when runId is omitted.',
        },
      },
    },
    output: textOutput(),
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const context = sessionContext(exec)
      if (!context?.sessionId) {
        throw new Error(LIST_RUNS_TOOL_NAME + ' requires a calling agent session (no exec.agent session was available).')
      }
      if (args?.runId === undefined) {
        return JSON.stringify({ runs: launcher.listRuns(context.sessionId) }, null, 2)
      }
      const runId = typeof args.runId === 'string' ? args.runId.trim() : ''
      if (!runId) throw new Error('runId must be a non-empty string.')
      let runs
      try {
        runs = launcher.listRuns(context.sessionId, { runId, recentSteps: normalizeRecentSteps(args?.recentSteps) })
      } catch (error) {
        throw lookupErrorMessage(error)
      }
      return JSON.stringify({ runs }, null, 2)
    },
  }

  const stopTool = {
    name: STOP_TOOL_NAME,
    description: 'Stop (cancel) a running external agent run started by the current session via start_external_agent or run_external_agent. Returns the run\'s safe view with status failed and errorCode cancelled; any pending wait_external_agent on it resolves immediately. Unknown run ids, runs owned by other sessions, and runs that are not running return a readable error.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        runId: {
          type: 'string',
          description: 'Run id returned by start_external_agent (or the run id of a blocking run_external_agent call).',
        },
      },
      required: ['runId'],
    },
    output: textOutput(),
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const runId = typeof args?.runId === 'string' ? args.runId.trim() : ''
      if (!runId) throw new Error('runId must be a non-empty string.')
      const context = sessionContext(exec)
      if (!context?.sessionId) {
        throw new Error(STOP_TOOL_NAME + ' requires a calling agent session (no exec.agent session was available).')
      }
      let view
      try {
        view = launcher.stopRun(runId, context.sessionId)
      } catch (error) {
        throw lookupErrorMessage(error)
      }
      return JSON.stringify(view, null, 2)
    },
  }

  return [listTool, runTool, startTool, waitTool, listRunsTool, stopTool]
}
