/** Model-facing tools for discovering external agents and delegating one-shot tasks to them. */

import { HARNESSES, normalizePermission, normalizeSubagentSettings, resolveDefaults } from './defaults.js'
import { MAX_PROMPT_CHARS, MAX_CONCURRENT_RUNS, LaunchError } from './launcher.js'
import { normalizeConfig } from './monitor.js'

export const LIST_TOOL_NAME = 'list_external_agent_models'
export const RUN_TOOL_NAME = 'run_external_agent'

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
  lines.push('Call ' + RUN_TOOL_NAME + ' with { agent, prompt, model?, effort? }. Omitted model or effort uses the defaults above; explicit values override them.')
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

/**
 * Build the two model-facing tool definitions using the plain DSH tool contract
 * ({ name, description, parameters, output, execute }) so no DSH package import is needed.
 */
export function createExternalToolDefinitions({ launcher, defaultsStore, monitor, config, getDirectory } = {}) {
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
    description: 'List the Antigravity and Codex models and reasoning efforts available to run_external_agent, including the user-configured default model and effort, the current fixed run permission for each agent, and run limits. Call this before choosing a model or effort, or when the user asks which external models are available.',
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
    description: 'Delegate a one-shot task to a local external agent (Antigravity or Codex) in the current session workspace, wait for it to finish, and return its final answer text (or an error). Use it when the user asks to run something with Antigravity or Codex, mentions an external model, or when an independent second agent is useful. Omitted model and effort use the user\'s configured defaults; the user may ask for a specific model, so pass model/effort when requested. Call list_external_agent_models for valid models, efforts, defaults, and limits. The run uses the fixed permission configured by the user for that agent (read-only unless the user set otherwise); there is no permission argument and the AI cannot change it through this tool.',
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
      throwIfAborted()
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
        throw new Error(RUN_TOOL_NAME + ' requires a calling agent session (no exec.agent session was available).')
      }
      if (!context.cwd) {
        throw new Error('Could not determine the current session working directory for the external agent.')
      }
      const options = await launcher.getOptions({ cwd: context.cwd })
      throwIfAborted()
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
      const input = {
        sessionId: context.sessionId,
        harness: agent,
        model,
        effort,
        permission: defaults.permission,
        prompt,
      }
      let run
      try {
        run = await launcher.runAndWait(input, { cwd: context.cwd, signal })
      } catch (error) {
        throw launchErrorMessage(error)
      }
      throwIfAborted()
      if (run?.status !== 'done') {
        const code = run?.errorCode ? ' [' + run.errorCode + ']' : ''
        const detail = run?.errorDetail ? ' — ' + String(run.errorDetail).slice(0, 300) : ''
        throw new Error('External agent run failed' + code + ' (' + agent + ' · ' + model + ' · effort ' + effort + '): ' + (run?.error || 'the run did not finish') + detail)
      }
      const finalText = typeof run.finalText === 'string' ? run.finalText.trim() : ''
      const header = 'External agent completed: ' + agent + ' · model ' + model + ' · effort ' + effort + ' · run ' + run.id
      return header + '\n' + (finalText || '(The external agent finished without returning a text answer.)')
    },
  }

  return [listTool, runTool]
}
