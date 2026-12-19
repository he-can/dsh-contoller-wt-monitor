/** Model-facing tools for discovering external agents, delegating tasks, and steering or continuing tracked runs. */

import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { HARNESSES, isWritablePermission, normalizePermission, normalizeSubagentSettings, resolveDefaults } from './defaults.js'
import { CLEANUP_WORKSPACE_TOOL_NAME, WORKSPACE_MODES, WorkspaceError, outsideGit, workspaceGitEnv } from './lease.js'
import { MAX_PROMPT_CHARS, MAX_CONCURRENT_RUNS, LaunchError, runView } from './launcher.js'
import { normalizeConfig } from './monitor.js'

export { CLEANUP_WORKSPACE_TOOL_NAME }
export const CLEANUP_TOOL_NAME = CLEANUP_WORKSPACE_TOOL_NAME

export const LIST_TOOL_NAME = 'list_external_agent_models'
export const RUN_TOOL_NAME = 'run_external_agent'
export const START_TOOL_NAME = 'start_external_agent'
export const WAIT_TOOL_NAME = 'wait_external_agent'
export const LIST_RUNS_TOOL_NAME = 'list_external_agent_runs'
export const STOP_TOOL_NAME = 'stop_external_agent'
export const STEER_TOOL_NAME = 'steer_external_agent'
export const CONTINUE_TOOL_NAME = 'continue_external_agent'

const WORKTREE_LIST_TIMEOUT_MS = 5000
const WORKTREE_LIST_MAX_BYTES = 1024 * 1024

/** Parse `git worktree list --porcelain` output into worktree root paths. */
export function parseWorktreeList(output) {
  const roots = []
  const text = String(output ?? '')
  for (const line of text.split(text.includes('\0') ? '\0' : /\r?\n/)) {
    if (!line.startsWith('worktree ')) continue
    const value = line.slice('worktree '.length)
    if (value) roots.push(value)
  }
  return roots
}

/** Run `git worktree list --porcelain` for the repository containing cwd without a shell. */
export function listGitWorktrees(cwd) {
  return new Promise((resolve, reject) => {
    execFile('git', ['-C', cwd, 'worktree', 'list', '--porcelain', '-z'], {
      env: workspaceGitEnv(),
      encoding: 'utf8',
      timeout: WORKTREE_LIST_TIMEOUT_MS,
      maxBuffer: WORKTREE_LIST_MAX_BYTES,
      windowsHide: true,
    }, (error, stdout, stderr) => {
      if (error) {
        error.stderr = stderr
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
    throw new Error('The directory argument must be a non-empty absolute path to an existing registered git worktree root. Omit directory to use the default workspace policy.')
  }
  const requested = directory.trim()
  if (!path.isAbsolute(requested)) {
    throw new Error('The directory argument must be an absolute path (got "' + requested + '"); it must be an existing registered git worktree root. Omit directory to use the default workspace policy.')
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
  } catch (error) {
    if (listWorktrees === listGitWorktrees && !outsideGit(sessionCwd, error)) {
      throw new Error('Could not verify the current repository with Git. Check the session directory and Git configuration.')
    }
    sessionInGit = false
  }
  if (sessionInGit) {
    const allowed = await realWorktreeRoots(roots)
    const match = allowed.find(root => samePath(root, requestedReal))
    if (!match) {
      throw new Error('The directory "' + requested + '" is not a registered git worktree root of the current repository. Allowed worktrees: ' + (allowed.length ? allowed.join(', ') : '(none)') + '. Omit directory to use the default workspace policy.')
    }
    return match
  }
  try {
    roots = await listWorktrees(requestedReal)
  } catch {
    throw new Error('The directory "' + requested + '" is not a registered git worktree root: git worktrees could not be read for the session directory "' + sessionCwd + '" or the target directory "' + requested + '". Omit directory to use the default workspace policy.')
  }
  const allowed = await realWorktreeRoots(roots)
  const match = allowed.find(root => samePath(root, requestedReal))
  if (!match) {
    throw new Error('The directory "' + requested + '" is not a registered git worktree root. Allowed worktrees: ' + (allowed.length ? allowed.join(', ') : '(none)') + '. Omit directory to use the default workspace policy.')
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
  lines.push('Permission modes: "readonly" (read-only), "auto" (writable, workspace auto-approve: Antigravity keeps --sandbox and auto-approves requests internally though --sandbox may be unavailable on some Windows versions; Codex uses workspace-write + on-request so out-of-workspace approvals still pause for the user), "allow" (writable, full access: removes sandbox and auto-approves all tool permissions; Codex uses danger-full-access + never and Antigravity passes --dangerously-skip-permissions without --sandbox). Questions always wait for the user.')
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
  lines.push('Call ' + RUN_TOOL_NAME + ' with { agent, prompt, model?, effort?, directory?, workspace? } to run a task and wait for the final answer. Omitted model or effort uses the defaults above; explicit values override them. directory is optional and must be an absolute path to a registered git worktree root: of the current repository when the session is inside a git repository, otherwise of the directory\'s own git repository; omit it to use the workspace policy. workspace is optional ("auto" default or "in-place"), cannot be combined with directory, and never changes permission: with a fixed writable permission ("auto" or "allow"), "auto" creates a new plugin-managed linked Git worktree (new branch, inherited uncommitted changes) when the session directory is a Git working tree, or degrades to an in-place leased run when it is not; "in-place" runs in the session directory under a write lease; read-only runs never create a worktree and never take a lease. Explicit directory always runs in place under the same lease rules. Use ' + CLEANUP_WORKSPACE_TOOL_NAME + '({ runId, confirm? }) to preview (default) and explicitly remove a clean plugin-owned worktree; the branch is always kept and dirty/ignored/active worktrees are refused.')
  lines.push('For parallel or background work call ' + START_TOOL_NAME + ' with the same arguments: it returns { runId, harness, status, model, effort, directory, ... } immediately without waiting. Then use ' + WAIT_TOOL_NAME + '({ runIds: string[], timeoutMs? }) to wait (default 30000 ms, timeout does not cancel), ' + LIST_RUNS_TOOL_NAME + '() to list the current session\'s runs, and ' + STOP_TOOL_NAME + '({ runId }) to cancel one. Up to ' + maxConcurrent + ' runs can be active at once. Plugin notices (interaction reminders, watchdog warnings, completion notices) are delivered with the host Agent\'s next-step steer so an active turn receives them at its next step boundary. A blocking ' + RUN_TOOL_NAME + ' or ' + WAIT_TOOL_NAME + ' for that session yields early only when a notice is accepted through the live Agent\'s next-step steer handoff (a followup-only fallback still enqueues but does not yield); ' + WAIT_TOOL_NAME + ' then returns { runs, allDone: false, timedOut: false, attention } and the still-running work is not cancelled. Read the steered notice and act on it instead of immediately waiting again; attention only identifies the notice type and run/request ids, never its text.')
  lines.push('While a run is active, call ' + STEER_TOOL_NAME + '({ runId, prompt }) to send additional instructions to it. On Codex, when the app-server control handle is ready, the instruction is injected natively mid-turn and delivery is "injected". If that handle is not ready yet, the turn just ended, or the harness is Antigravity (which has no steer RPC and is queued by the Launcher), the instruction is queued FIFO and delivered automatically as the next turn of the same native session after the current turn finishes (delivery "queued"). Calls for the same run are serialized in arrival order, so an already queued instruction makes later steer calls queue behind it. Steering does not create a new runId and cannot change model, effort or permission.')
  lines.push('After a run finishes (done or failed/stopped) — including a finished run restored from the plugin\'s persistent ledger after a reload — call ' + CONTINUE_TOOL_NAME + '({ runId, prompt }) to run another turn in the same native external session under the same runId. It requires a native session id (otherwise notResumable), inherits the original harness, model, effort, working directory, fixed permission, subagent settings and auto-compaction threshold snapshotted on the run\'s first attempt (no override or permission arguments; later changes to saved defaults do not affect it), counts toward the ' + maxConcurrent + '-run limit, returns immediately like ' + START_TOOL_NAME + ' with { runId, harness, status, model, effort, directory, startedAt, updatedAt, turn }, and notifies on background completion; wait for the new turn with ' + WAIT_TOOL_NAME + '({ runIds: [runId] }). Runs that were still in progress during a host/plugin reload are recorded as interrupted and cannot be continued (they require verifying the original native session and task state first). Queued steer instructions, pending interactions and unanswered prompts are not restored after a reload. Use ' + STEER_TOOL_NAME + ' instead while a run is still running.')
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
    case 'workspaceBusy':
      return new Error('workspaceBusy: ' + (error.detail || 'Another active writable external agent run is already using this workspace. Wait for it to finish (or use a different worktree); read-only runs are not blocked.'))
    case 'workspaceLeaseCorrupt':
      return new Error(error.detail || 'The workspace write lease record is corrupt or unreadable; inspect it before retrying a writable run.')
    case 'workspaceUnavailable':
      return new Error(error.detail || 'The working directory or plugin workspace state for this writable run is unavailable; no run was started.')
    default:
      return new Error('The external agent run could not start: ' + error.code)
  }
}

function workspaceRefusalDetail(error, fallback = 'Workspace management is unavailable in this host.') {
  if (error instanceof WorkspaceError) return error.message || fallback
  if (error instanceof Error && error.message) return error.message
  return fallback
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
    if (error.code === 'workspaceBusy' || error.code === 'workspaceLeaseCorrupt' || error.code === 'workspaceUnavailable') {
      return launchErrorMessage(error)
    }
  }
  return error instanceof Error ? error : new Error(String(error))
}

function truncateErrorDetail(value, max = 300) {
  const text = String(value ?? '')
  return text.length > max ? text.slice(0, max) + '…' : text
}

function steerErrorMessage(error) {
  if (!(error instanceof LaunchError)) return error instanceof Error ? error : new Error(String(error))
  if (error.code === 'notFound') return lookupErrorMessage(error)
  if (error.code === 'tooManyRuns' || error.code === 'unavailable') return launchErrorMessage(error)
  if (error.code === 'notRunning') {
    return new Error('External agent run is not running (it already finished or was stopped). Use ' + CONTINUE_TOOL_NAME + '({ runId, prompt }) to resume it for another turn when it has a native session id, or ' + LIST_RUNS_TOOL_NAME + ' to inspect the current session\'s runs.')
  }
  if (error.code === 'steerFailed') {
    const detail = truncateErrorDetail(error.detail || 'the external agent rejected the steer request')
    return new Error('Steering the running external agent failed: ' + detail + ' The run itself was not cancelled; check ' + LIST_RUNS_TOOL_NAME + ' or retry.')
  }
  return new Error('Could not steer the external agent run: ' + error.code)
}

function continueErrorMessage(error) {
  if (!(error instanceof LaunchError)) return error instanceof Error ? error : new Error(String(error))
  if (error.code === 'notFound') return lookupErrorMessage(error)
  if (error.code === 'tooManyRuns' || error.code === 'unavailable') return launchErrorMessage(error)
  if (error.code === 'stillRunning') {
    return new Error('External agent run is still running. Use ' + STEER_TOOL_NAME + '({ runId, prompt }) to send additional instructions to the active run instead of continuing it.')
  }
  if (error.code === 'interrupted') {
    return new Error('This external agent run was interrupted by a host/plugin reload while it was still in progress; its outcome is unverified and it will not be resumed automatically. Verify the original native session and task state first, then decide whether to start a new run with ' + START_TOOL_NAME + ' or ' + RUN_TOOL_NAME + ' (the interrupted run id stays recorded as interrupted).')
  }
  if (error.code === 'notResumable') {
    return new Error('This external agent run cannot be continued because it never established a native external session id (it may have failed before the session started). Start a new run with ' + START_TOOL_NAME + ' or ' + RUN_TOOL_NAME + ' instead.')
  }
  if (error.code === 'workspaceBusy') {
    return new Error('workspaceBusy: ' + (error.detail || 'Another active writable external agent run is already using this workspace.') + ' If this run\'s previous turn is still winding down, wait until it has fully settled before calling ' + CONTINUE_TOOL_NAME + ' again.')
  }
  if (error.code === 'workspaceLeaseCorrupt' || error.code === 'workspaceUnavailable') {
    return launchErrorMessage(error)
  }
  return new Error('The external agent run could not be continued: ' + error.code)
}

function resolveRunInstruction(args, exec, toolName, readSessionContext) {
  const runId = typeof args?.runId === 'string' ? args.runId.trim() : ''
  if (!runId) throw new Error('runId must be a non-empty string.')
  const prompt = typeof args?.prompt === 'string' ? args.prompt : ''
  if (!prompt.trim()) throw new Error('The prompt cannot be empty.')
  if (prompt.length > MAX_PROMPT_CHARS) {
    throw new Error('The prompt is too long (' + prompt.length + ' characters; maximum ' + MAX_PROMPT_CHARS + ').')
  }
  const context = readSessionContext(exec)
  if (!context?.sessionId) {
    throw new Error(toolName + ' requires a calling agent session (no exec.agent session was available).')
  }
  return { runId, prompt, sessionId: context.sessionId }
}

async function discardPreparedWorkspace(workspaces, created) {
  if (!created?.workspaceId || typeof workspaces?.discardCreated !== 'function') return { ok: true, problems: [] }
  try {
    return await workspaces.discardCreated(created.workspaceId)
  } catch (error) {
    return { ok: false, problems: [String(error?.message || error).slice(0, 200)] }
  }
}

function rollbackFailureNote(result) {
  if (!result || result.ok) return ''
  const problems = Array.isArray(result.problems) && result.problems.length ? result.problems.join('; ') : 'unknown rollback error'
  return ' Automatic rollback of the new worktree/branch could not complete (' + problems.slice(0, 260) + '); inspect with ' + CLEANUP_WORKSPACE_TOOL_NAME + ' preview or "git worktree list" before retrying.'
}

function workspaceResultNote(workspace, runId) {
  if (!workspace || typeof workspace !== 'object') return ''
  if (workspace.mode === 'worktree' && workspace.owned) {
    const branch = typeof workspace.branch === 'string' && workspace.branch ? workspace.branch : 'unknown'
    return ' · workspace: plugin-managed worktree (branch ' + branch + '; kept after the run; preview cleanup with ' + CLEANUP_WORKSPACE_TOOL_NAME + '({ runId: "' + runId + '" }) and confirm:true to remove it only when clean — the branch is always kept)'
  }
  if (workspace.degraded === 'notGit') {
    return ' · workspace: in-place leased (auto worktree degraded: the session directory is not inside a Git worktree; nothing was copied or created)'
  }
  if (workspace.writable) return ' · workspace: in-place leased'
  return ''
}

async function resolveRunRequest(args, exec, {
  launcher, defaultsStore, sessionContext, listWorktrees, toolName, workspaces = null, signal = null, checkAborted = () => {},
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
  const workspaceArg = args?.workspace
  if (workspaceArg !== undefined) {
    if (typeof workspaceArg !== 'string' || !WORKSPACE_MODES.includes(workspaceArg)) {
      throw new Error('workspace must be "auto" or "in-place".')
    }
    if (!workspaces) {
      throw new Error('Workspace management is unavailable in this host; omit workspace or use a host with workspace support.')
    }
    if (args?.directory !== undefined) {
      throw new Error('The workspace argument cannot be combined with directory. Omit workspace when choosing a registered directory with directory (explicit directories always run in place), or omit directory when using workspace.')
    }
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
  let workspaceMeta = null
  let createdWorkspace = null
  if (workspaces) {
    const allowWrite = isWritablePermission(defaults.permission)
    if (!allowWrite) {
      workspaceMeta = { mode: 'in-place', owned: false, writable: false, leased: false }
    } else if (args?.directory !== undefined || workspaceArg === 'in-place') {
      workspaceMeta = { mode: 'in-place', owned: false, writable: true, leased: false }
    } else {
      let created
      try {
        created = await workspaces.createForRun({ sourceCwd: context.cwd, sessionId: context.sessionId, signal })
      } catch (error) {
        throw new Error(workspaceRefusalDetail(error, 'Could not create an isolated plugin-managed worktree.'))
      }
      try {
        checkAborted()
      } catch (error) {
        const rollback = await discardPreparedWorkspace(workspaces, created)
        const note = rollbackFailureNote(rollback)
        if (note) error.message += note
        throw error
      }
      if (created?.degraded === 'notGit') {
        workspaceMeta = { mode: 'in-place', owned: false, writable: true, leased: false, degraded: 'notGit' }
      } else if (created?.mode === 'worktree' && typeof created.path === 'string' && created.path) {
        createdWorkspace = created
        runCwd = created.path
        workspaceMeta = {
          mode: 'worktree',
          owned: true,
          writable: true,
          leased: false,
          branch: created.branch,
          baseCommit: created.baseCommit,
          workspaceId: created.workspaceId,
        }
      } else {
        const rollback = await discardPreparedWorkspace(workspaces, created)
        throw new Error('The workspace manager returned incomplete worktree metadata; no run was started.' + rollbackFailureNote(rollback))
      }
    }
  }
  return {
    agent,
    prompt,
    model,
    effort,
    context,
    runCwd,
    workspace: workspaceMeta,
    createdWorkspace,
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
export function createExternalToolDefinitions({ launcher, defaultsStore, monitor, config, getDirectory, listWorktrees, workspaces = null } = {}) {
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
    description: 'List the Antigravity and Codex models and reasoning efforts available to run_external_agent, start_external_agent, steer_external_agent and continue_external_agent, including the user-configured default model and effort, the current fixed run permission for each agent, and run limits. Call this before choosing a model or effort, or when the user asks which external models are available. Runs tracked by the plugin launcher (live or restored from its persistent ledger) may be steered while live and continued after finishing; interrupted runs require verification and cannot be continued.',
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
    description: 'Delegate a task to a local external agent (Antigravity or Codex) in the current session workspace, wait for it to finish, and return its final answer text (or an error). Use it when the user asks to run something with Antigravity or Codex, mentions an external model, or when an independent second agent is useful. Omitted model and effort use the user\'s configured defaults; the user may ask for a specific model, so pass model/effort when requested. Call list_external_agent_models for valid models, efforts, defaults, and limits. The run uses the fixed permission configured by the user for that agent (read-only unless the user set "auto" for workspace auto-approve or "allow" for full access without sandbox; questions remain user-only); there is no permission argument and the AI cannot change it through this tool. The run uses the auto workspace policy by default; optional directory must be an absolute path to a registered git worktree root — of the current repository (the repository containing the session working directory) when the session is inside a git repository, otherwise of the directory\'s own git repository — and is passed to the external agent as its working directory and sandbox root. Omit directory to use the workspace policy. Subdirectories, paths that are not registered git worktree roots, and non-git directories are rejected. Optional workspace ("auto" default when omitted, or "in-place") cannot be combined with directory and never changes permission: with a fixed writable permission ("auto" or "allow"), "auto" creates a new plugin-managed linked Git worktree with a new branch from the session working tree\'s current HEAD, inheriting uncommitted non-ignored changes, sparse-checkout and initialized submodules, and runs there; when the session directory is not inside a Git working tree it degrades explicitly to a leased in-place run; "in-place" runs in the session directory under a write lease; read-only runs never create a worktree and never take a lease. Only one active writable run may use the same physical working tree at a time (workspaceBusy). Plugin-created worktrees and branches are kept after the run; the completion header names the managed branch and cleanup_external_agent_workspace({ runId }) can preview and explicitly remove a clean inactive plugin-owned worktree (branches are always kept). This call normally blocks until the run finishes. If a plugin notice (interaction reminder, watchdog warning or completion notice for a promoted run) is accepted through the calling live Agent\'s next-step steer handoff while this call is waiting, it yields early instead of keeping the notice behind a long tool call: the still-running run is detached from this tool call\'s abort signal, promoted to a background run, and returned as a non-failure JSON result with status "running", attention, continuedInBackground: true and a note. A notice only enqueued through the older followup fallback, or accepted by an unflagged/legacy notifier result, does not yield or promote this run; it keeps blocking normally. That is not a final completion and not a failure. Read and act on the steered notice (tell the user; for an interaction reminder the user must approve or answer it themselves, never on their behalf), then use wait_external_agent({ runIds: [runId] }) later to wait for the continued run or list_external_agent_runs / stop_external_agent to inspect or stop it. The promoted run sends its normal background completion notice when it finishes unless a later wait_external_agent consumes its result first. To run several tasks in parallel or work while an agent runs, use start_external_agent and then wait_external_agent / list_external_agent_runs / stop_external_agent. While the run is active it may be steered with steer_external_agent; after it finishes, continue_external_agent can run another turn on the same tracked run when it has a native session id (finished/failed runs, their bounded summaries and native ids persist in the plugin ledger across reloads, so done/failed runs with a native session id can still be continued; in-flight runs become interrupted and cannot be continued, and queued steer instructions are not persisted).',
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
          description: 'Optional absolute path to a registered git worktree root: of the current repository (the repository containing the session working directory) when the session is inside a git repository, otherwise of the directory\'s own git repository. The external agent runs with this directory as its working directory and sandbox root. Must be the exact worktree root after resolving real paths; subdirectories, paths that are not registered git worktree roots, and non-git directories are rejected. Omit to use the workspace policy. Cannot be combined with workspace; an explicit directory always runs in place.',
        },
        workspace: {
          type: 'string',
          enum: [...WORKSPACE_MODES],
          description: 'Optional workspace mode, "auto" (default when omitted) or "in-place". Cannot be combined with directory. With a fixed writable permission ("auto" or "allow"), "auto" creates a new plugin-managed linked Git worktree with a new branch from the session working tree\'s HEAD and inherited working state (degrading explicitly to a leased in-place run when the session directory is not inside a Git working tree), while "in-place" runs in the session working directory under a write lease. Read-only runs never create a worktree and never take a lease. Never changes permission.',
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
        workspaces,
        signal,
        toolName: RUN_TOOL_NAME,
        checkAborted: throwIfAborted,
      })
      let run
      try {
        const launchContext = { cwd: prepared.runCwd, signal }
        if (prepared.workspace) launchContext.workspace = prepared.workspace
        run = await launcher.runAndWait(prepared.input, launchContext)
      } catch (error) {
        let rollbackNote = ''
        if (prepared.createdWorkspace) {
          rollbackNote = rollbackFailureNote(await discardPreparedWorkspace(workspaces, prepared.createdWorkspace))
        }
        const mapped = launchErrorMessage(error)
        if (rollbackNote) mapped.message += rollbackNote
        throw mapped
      }
      if (run?.attention) {
        const note = 'A plugin notice (' + run.attention.type + ') was handed to the live session, so this blocking call yielded early. The external run ' + run.runId + ' is still running in the background and was not cancelled or failed. Read the steered notice now and act on it: relay warnings or completion information to the user; for an interaction reminder, tell the user to approve or answer it themselves in DSH (never answer on their behalf). Use wait_external_agent({ runIds: ["' + run.runId + '"] }) later to wait for this run, list_external_agent_runs to inspect it, or stop_external_agent to cancel it. This result is not the final completion.'
        return JSON.stringify({ ...run, note }, null, 2)
      }
      throwIfAborted()
      if (run?.status !== 'done') {
        const code = run?.errorCode ? ' [' + run.errorCode + ']' : ''
        const detail = run?.errorDetail ? ' — ' + String(run.errorDetail).slice(0, 300) : ''
        const note = prepared.workspace ? workspaceResultNote(run?.workspace || prepared.workspace, run?.id || prepared.createdWorkspace?.workspaceId || '') : ''
        throw new Error('External agent run failed' + code + ' (' + prepared.agent + ' · ' + prepared.model + ' · effort ' + prepared.effort + '): ' + (run?.error || 'the run did not finish') + detail + (prepared.createdWorkspace ? ' · directory ' + prepared.runCwd : '') + note)
      }
      const finalText = typeof run.finalText === 'string' ? run.finalText.trim() : ''
      const note = prepared.workspace ? workspaceResultNote(run?.workspace || prepared.workspace, run.id) : ''
      const header = 'External agent completed: ' + prepared.agent + ' · model ' + prepared.model + ' · effort ' + prepared.effort + ' · run ' + run.id + ' · directory ' + prepared.runCwd + note
      return header + '\n' + (finalText || '(The external agent finished without returning a text answer.)')
    },
  }

  const startTool = {
    name: START_TOOL_NAME,
    description: 'Start a local external agent (Antigravity or Codex) run in the background in the current session workspace and return immediately with a runId, without waiting for the result. Arguments and validation are the same as run_external_agent: omitted model and effort use the user\'s configured defaults, and the fixed user-configured permission applies ("readonly", "auto" for workspace auto-approve, or "allow" for full access without sandbox; questions remain user-only; there is no permission argument). directory is optional and must be an absolute path to a registered git worktree root (of the current repository when the session is inside a git repository, otherwise of the directory\'s own git repository); omit it to use the workspace policy. The run is bound to the current session and appears in the session panel with its Stop button. It is not cancelled when this tool call ends; running agents and plugin unload still cancel it. Optional workspace ("auto" default or "in-place") behaves like run_external_agent (cannot be combined with directory; never raises permission; writable permission "auto" or "allow" + "auto" in a Git working tree creates a new plugin-managed linked worktree and runs there, degrading explicitly to a leased in-place run outside Git; readonly never creates or leases). The JSON result adds bounded workspace metadata (mode, owned, branch, baseCommit, writable, leased, degraded, workspaceId) when workspace management is active; managed worktrees are kept at run ending and can be previewed or explicitly removed only when clean and inactive via cleanup_external_agent_workspace({ runId, confirm }). Up to 4 runs can be active at once. After starting, continue with other work and use wait_external_agent to wait for results, list_external_agent_runs to inspect the current session\'s runs, or stop_external_agent to cancel one. While a run is active, steer_external_agent can send it additional instructions (Codex injects them mid-turn when its control handle is ready; otherwise they are queued for the next turn of the same native session). After the run finishes, continue_external_agent can resume it for another turn under the same runId when it has a native session id; the continued turn inherits the original model, effort, directory, fixed permission, subagent settings and auto-compaction threshold snapshotted on its first attempt and is also a background run with completion notification. A foreground run_external_agent that yields early because a plugin notice was handed to the session is likewise promoted to a background run when accepted through a next-step steer handoff and sends the same completion notice when it finishes; a followup-only fallback does not promote it. Finished/failed run metadata (bounded summary, native session id and snapshot) persists in the plugin ledger across reloads and can be continued after a reload; a run still running during a reload is recorded as interrupted and cannot be continued, and queued steer instructions or pending prompts are not restored.',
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
          description: 'Optional absolute path to a registered git worktree root: of the current repository (the repository containing the session working directory) when the session is inside a git repository, otherwise of the directory\'s own git repository. The external agent runs with this directory as its working directory and sandbox root. Must be the exact worktree root after resolving real paths; subdirectories, paths that are not registered git worktree roots, and non-git directories are rejected. Omit to use the workspace policy. Cannot be combined with workspace; an explicit directory always runs in place.',
        },
        workspace: {
          type: 'string',
          enum: [...WORKSPACE_MODES],
          description: 'Optional workspace mode, "auto" (default when omitted) or "in-place". Cannot be combined with directory. With a fixed writable permission ("auto" or "allow"), "auto" creates a new plugin-managed linked Git worktree with a new branch from the session working tree\'s HEAD and inherited working state (degrading explicitly to a leased in-place run when the session directory is not inside a Git working tree), while "in-place" runs in the session working directory under a write lease. Read-only runs never create a worktree and never take a lease. Never changes permission.',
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
        workspaces,
        toolName: START_TOOL_NAME,
      })
      let run
      try {
        const launchContext = { cwd: prepared.runCwd }
        if (prepared.workspace) launchContext.workspace = prepared.workspace
        run = launcher.startBackground(prepared.input, launchContext)
      } catch (error) {
        let rollbackNote = ''
        if (prepared.createdWorkspace) {
          rollbackNote = rollbackFailureNote(await discardPreparedWorkspace(workspaces, prepared.createdWorkspace))
        }
        const mapped = launchErrorMessage(error)
        if (rollbackNote) mapped.message += rollbackNote
        throw mapped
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
        ...(view.workspace ? { workspace: view.workspace } : {}),
        ...(view.cleanupHint ? { cleanupHint: view.cleanupHint } : {}),
      }, null, 2)
    },
  }

  const waitTool = {
    name: WAIT_TOOL_NAME,
    description: 'Wait until all specified external agent runs started by the current session reach a final state (done or failed/cancelled, or interrupted after a host reload) or the timeout elapses. Pass run ids returned by start_external_agent in runIds; results are returned in the same order with status, metadata and (when done) finalText, or (when failed) errorCode/error/errorDetail; interrupted means the host reloaded mid-run and its outcome is unverified. Persisted done runs restored from the ledger only retain a bounded summary (finalText is empty after reload). allDone tells whether every run finished. If a plugin notice (interaction reminder, watchdog warning or completion notice) is actually accepted through the calling session\'s live Agent next-step steer handoff while waiting, this tool yields promptly without cancelling or settling any run: the JSON then adds attention (bounded type "interaction" | "watchdog" | "completion", runId, and requestId for interactions or runIds for completion), with allDone: false and timedOut: false. Read the delivered notice and act on it (relay it to the user; never approve or answer an interaction on the user\'s behalf) instead of immediately waiting again. A notice that was suppressed, failed, not accepted by a live Agent, only enqueued through the older followup fallback, or confirmed from historical/legacy non-steer results does not yield; keep waiting until a genuine attention, terminal state or timeout. The timeout (default 30000 ms, range 0-600000 ms) does not cancel runs; still-running runs remain active and can be waited on again, inspected with list_external_agent_runs, or stopped with stop_external_agent. Unknown run ids and runs owned by other sessions return an error. A run that finished and is then resumed with continue_external_agent becomes running again on the same runId; waiting on it again waits for the new turn until its next final state.',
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
    description: 'List external agent runs started by the current session and tracked by the plugin launcher, newest first, including runs restored from the plugin\'s persistent ledger after a reload. Returns each run\'s runId, harness, status, model, effort, working directory, prompt title, start/update times, final summary for completed runs, and error details for failed or interrupted runs. Use it to recover context or check background runs started with start_external_agent. Persisted records contain only bounded control metadata (run/session ids, harness/model/effort/permission, directory, native external id, timestamps, turn count, status/error/summary, snapshot settings); full final text, raw prompts, observed steps, queued steer instructions and interaction records are never persisted, and a run still running during a reload is listed as interrupted with an unverified outcome. Optionally pass runId to return only one run owned by the current session together with its most recent observed steps (recentSteps defaults to 10, clamped to 0-20; 0 omits steps); restored runs have no steps, and unknown or other-session run ids return a readable error. Runs from other sessions are not returned. While tracked, a running run may be steered with steer_external_agent and a finished done/failed run may be continued with continue_external_agent (also after a reload when it has a native session id); interrupted runs cannot be continued until the user verifies the original native session and task state. A run shows turnCount once it has run more than one turn. Each run view may include bounded workspace metadata (mode, owned, writable, leased, branch, baseCommit, degraded, workspaceId); plugin-managed worktrees are kept after runs end and are never auto-deleted, so use cleanup_external_agent_workspace({ runId }) to preview and explicitly remove a clean inactive one (branches are always kept).',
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
    description: 'Stop (cancel) a running external agent run started by the current session via start_external_agent or run_external_agent. Returns the run\'s safe view with status failed and errorCode cancelled; any pending wait_external_agent on it resolves immediately. Stopping also discards any queued steer instructions waiting for the next turn, and a stopped run cannot deliver them later. Unknown run ids, runs owned by other sessions, and runs that are not running return a readable error.',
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

  const steerTool = {
    name: STEER_TOOL_NAME,
    description: 'Send an additional instruction to a currently running external agent run owned by the current session, without starting a new run or changing its runId, model, effort, directory or fixed permission. Calls for the same run are serialized in arrival order, so an instruction already queued before the Codex handle is ready makes later steer calls queue behind it, and a steer call waits for earlier steer calls to settle. On Codex, when the app-server control handle is ready and no instruction is queued, the instruction is injected natively mid-turn (turn/steer) and delivery is "injected". If the Codex control handle is not ready yet, the current turn has just ended, or the harness is Antigravity (which has no steer RPC; the Launcher queues for it), the instruction is queued FIFO and delivered automatically as the next turn of the same native external session after the current turn finishes (delivery "queued"). A successful turn/steer reply with a different non-empty turnId is a steer failure (steerFailed), not a queued next turn; only real turn-ended results or RPC errors yield queued. Only live running runs currently tracked by this plugin Launcher and owned by the calling session can be steered (runs restored from the ledger as done/failed/interrupted are not live); log-only runs from native DSH subagents are not supported. Finished or stopped runs return a readable notRunning error (use continue_external_agent to resume a done/failed run that has a native session id; interrupted runs require verifying the original native session and task state first). There is no permission argument and steering can never raise permissions. Returns JSON { runId, harness, status: "running", delivery: "injected" | "queued", acceptedAt, note }.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        runId: {
          type: 'string',
          description: 'Run id returned by start_external_agent or run_external_agent (or the runId of a run continued with continue_external_agent) for a run owned by the current session.',
        },
        prompt: {
          type: 'string',
          description: 'The additional instruction for the running external agent. It cannot be empty and is limited to ' + MAX_PROMPT_CHARS + ' characters. It is injected into the active turn on Codex when possible, otherwise queued as the next turn of the same session.',
        },
      },
      required: ['runId', 'prompt'],
    },
    output: textOutput(),
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const { runId, prompt, sessionId } = resolveRunInstruction(args, exec, STEER_TOOL_NAME, sessionContext)
      let harness = ''
      let result
      try {
        if (typeof launcher.getRun === 'function') {
          const view = launcher.getRun(runId, sessionId)
          if (view && typeof view.harness === 'string') harness = view.harness
        }
        result = await launcher.steerRun(runId, sessionId, prompt)
      } catch (error) {
        throw steerErrorMessage(error)
      }
      if (!harness && result && typeof result.harness === 'string') harness = result.harness
      const delivery = result?.delivery === 'injected' ? 'injected' : 'queued'
      const acceptedAt = typeof launcher.now === 'function' ? launcher.now() : Date.now()
      const note = delivery === 'injected'
        ? 'Injected as a native Codex mid-turn steer instruction into the active turn.'
        : 'Queued for the next turn of the same external session; it will be delivered automatically after the current turn ends.'
      return JSON.stringify({ runId, harness, status: 'running', delivery, acceptedAt, note }, null, 2)
    },
  }

  const continueTool = {
    name: CONTINUE_TOOL_NAME,
    description: 'Resume a finished (done) or failed/stopped external agent run owned by the current session and run another turn in the same native external session, reusing the same runId instead of creating a new run. This works for live runs and for done/failed runs restored from the plugin\'s persistent ledger (same runId, same native session resume). The run must have established a native session id (Codex thread id or Antigravity session id); a run that never got one returns a readable notResumable error. A run recorded as interrupted (it was still running when the host/plugin reloaded) is refused with a readable interrupted error and is never resumed automatically: verify the original native session and task state first, then decide whether to start a new run. The new turn inherits the original harness, model, effort, working directory, fixed user-configured permission, subagent settings and auto-compaction threshold snapshotted on the run\'s first attempt: there are no model, effort, directory or permission arguments, the AI cannot raise permissions, and later changes to saved defaults do not affect this run. Native resume failure is reported as a normal failed turn (protocol errorCode/errorDetail) while preserving the original external id. The run returns to status "running" with its turn count incremented, counts toward the 4-run concurrency limit, gets a fresh per-turn launch timeout, and clears the previous error, result, final text, warnings and any queued steer instructions. Returns immediately with JSON { runId, harness, status: "running", model, effort, directory, startedAt, updatedAt, turn }; the new turn runs in the background like start_external_agent and sends one background completion notice when it reaches a terminal state. Use wait_external_agent({ runIds: [runId] }) to wait for the new turn to finish. If the run is still running use steer_external_agent instead (stillRunning error). Only runs tracked by this plugin Launcher and owned by the calling session can be continued; queued steer instructions and unanswered prompts are not restored after a reload. Continuation has no workspace argument and never creates another worktree or changes working directory: a writable run reacquires the write lease on its original working directory/worktree (returning a readable workspaceBusy error if another active writable run holds it or the previous turn\'s runner is still winding down), and the managed worktree/branch remain after the turn ends until explicitly cleaned with cleanup_external_agent_workspace.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        runId: {
          type: 'string',
          description: 'Run id of a finished (done or failed) run owned by the current session that has a native external session id.',
        },
        prompt: {
          type: 'string',
          description: 'The next-turn instruction for the same external session. It cannot be empty and is limited to ' + MAX_PROMPT_CHARS + ' characters.',
        },
      },
      required: ['runId', 'prompt'],
    },
    output: textOutput(),
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const { runId, prompt, sessionId } = resolveRunInstruction(args, exec, CONTINUE_TOOL_NAME, sessionContext)
      let run
      try {
        run = launcher.continueRun(runId, sessionId, prompt)
      } catch (error) {
        throw continueErrorMessage(error)
      }
      const view = runView(run)
      const turn = Number.isFinite(run?.turnCount) && run.turnCount > 0 ? run.turnCount : 1
      return JSON.stringify({
        runId: run?.id || runId,
        harness: run?.harness || '',
        status: 'running',
        model: run?.model || '',
        effort: run?.effort || '',
        directory: run?.cwd || run?.directory || '',
        startedAt: run?.startedAt ?? 0,
        updatedAt: run?.updatedAt ?? 0,
        turn,
        ...(view.workspace ? { workspace: view.workspace } : {}),
        ...(view.cleanupHint ? { cleanupHint: view.cleanupHint } : {}),
      }, null, 2)
    },
  }

  const cleanupTool = {
    name: CLEANUP_WORKSPACE_TOOL_NAME,
    description: 'Preview or explicitly clean up the plugin-managed Git worktree of an external agent run owned by the current session. Requires runId. Default (confirm omitted or false) is a read-only preview: reports the recorded workspace path, branch, base commit, current HEAD, state, whether the directory exists, lease/active state, Git lock state, initialized submodules, cleanliness and bounded lists/counts of modified/untracked/ignored/conflicted/submodule paths, whether removal is allowed and why not. confirm: true removes ONLY a plugin-owned worktree that is currently clean according to Git (no modified, untracked or ignored files and no submodule changes), not active/leased, not locked, and registered normally, using non-force git worktree remove; the branch and its commits are always kept and the registry state is updated. Dirty, untracked, ignored, submodule-bearing, locked, active, missing or metadata-inconsistent worktrees are refused with a readable error and left untouched (never force-removed, never deleting branches). Only worktrees created by this plugin for the calling session\'s writable runs are eligible; runs executed in place are never deleted, cross-session or unknown runIds return a notFound-style error, and cleanup works for terminal/hydrated runs through the durable registry even after the run ledger is pruned. Normal completion, cancellation, reload and steering never auto-delete a worktree.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        runId: {
          type: 'string',
          description: 'Run id of an external agent run owned by the current session whose plugin-managed worktree should be previewed or removed.',
        },
        confirm: {
          type: 'boolean',
          description: 'Omit or pass false for a read-only preview. Pass true to actually remove the eligible clean, inactive, unlocked, plugin-owned worktree; the branch is always kept.',
        },
      },
      required: ['runId'],
    },
    output: textOutput(),
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      if (!args || typeof args !== 'object' || Array.isArray(args)) {
        throw new Error(CLEANUP_WORKSPACE_TOOL_NAME + ' expects an object with runId.')
      }
      const runId = typeof args.runId === 'string' ? args.runId.trim() : ''
      if (!runId) throw new Error('runId must be a non-empty string.')
      if (args.confirm !== undefined && typeof args.confirm !== 'boolean') {
        throw new Error('confirm must be a boolean when provided.')
      }
      const confirm = args.confirm === true
      const context = sessionContext(exec)
      if (!context?.sessionId) {
        throw new Error(CLEANUP_WORKSPACE_TOOL_NAME + ' requires a calling agent session (no exec.agent session was available).')
      }
      if (!workspaces || typeof workspaces.cleanup !== 'function') {
        throw new Error('Workspace management is unavailable in this host; no plugin-managed worktree can be cleaned up.')
      }
      let report
      try {
        report = await workspaces.cleanup({ runId, sessionId: context.sessionId, confirm })
      } catch (error) {
        if (error instanceof WorkspaceError) throw new Error(error.message)
        throw error
      }
      return JSON.stringify(report, null, 2)
    },
  }

  return [listTool, runTool, startTool, waitTool, listRunsTool, stopTool, steerTool, continueTool, cleanupTool]
}
