/** Safe, bounded Chinese notification builder for pending human-in-the-loop requests. */

import { clipSummary, truncateText } from './parser.js'

const MAX_TITLE_CHARS = 120
const MAX_SUMMARY_CHARS = 280
const MAX_OPTION_LABEL_CHARS = 60
const MAX_OPTION_HINTS = 6
const MAX_QUESTION_HINT_CHARS = 80
const MAX_QUESTION_HINTS = 4

function shortIdFor(run, request) {
  const harness = request?.harness || run?.harness || ''
  const textId = String(run?.externalId || run?.id || request?.runId || '')
  const short = harness === 'codex' ? textId.slice(-8) : textId.slice(0, 8)
  return short || '--------'
}

/** Build a bounded Chinese notice reminding the user to resolve a pending request in DSH. */
export function buildInteractionNotice(run, request) {
  if (!request || typeof request !== 'object') return ''
  const harness = request.harness || run?.harness || '未知'
  const runId = request.runId || run?.id || ''
  const requestId = request.requestId || ''
  const shortId = shortIdFor(run, request)
  const isQuestion = request.type === 'question'
  const typeLabel = isQuestion ? '回答问题（question）' : '权限审批（approval）'
  const title = truncateText(request.title || '（无标题）', MAX_TITLE_CHARS) || '（无标题）'
  const summary = clipSummary(request.summary || '', MAX_SUMMARY_CHARS)

  const lines = [
    '[外部运行待决请求]',
    '这是插件自动发出的待决请求提醒，不是用户回复或授权。AI 不要替用户批准或作答，请仅提醒用户本人处理。',
    '- harness：' + harness,
    '- 短 id：' + shortId,
    '- runId：' + runId,
    '- requestId：' + requestId,
    '- 类型：' + typeLabel,
    '- 标题：' + title,
  ]
  if (summary) lines.push('- 摘要：' + summary)

  if (!isQuestion && Array.isArray(request.options) && request.options.length > 0) {
    const labels = request.options
      .slice(0, MAX_OPTION_HINTS)
      .map((opt) => truncateText(opt?.label || opt?.id || '', MAX_OPTION_LABEL_CHARS))
      .filter(Boolean)
    if (labels.length > 0) {
      const more = request.options.length > MAX_OPTION_HINTS ? ' 等 ' + request.options.length + ' 项' : ''
      lines.push('- 可选项：' + labels.join(' / ') + more)
    }
  } else if (isQuestion && Array.isArray(request.questions) && request.questions.length > 0) {
    const prompts = request.questions
      .slice(0, MAX_QUESTION_HINTS)
      .map((q) => truncateText(q?.header || q?.question || q?.id || '', MAX_QUESTION_HINT_CHARS))
      .filter(Boolean)
    if (prompts.length > 0) {
      const more = request.questions.length > MAX_QUESTION_HINTS ? ' 等 ' + request.questions.length + ' 个问题' : ''
      lines.push('- 问题提示：' + prompts.join('；') + more)
    }
  }

  lines.push('请用户前往 DSH「外部运行」面板或对应运行卡片（RunCard）直接选择审批结果或填写并提交回答。')
  return lines.join('\n')
}
