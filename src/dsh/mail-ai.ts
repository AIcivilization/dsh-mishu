/**
 * Writing a mail from your points, when you ask for it.
 *
 * Nothing here runs on its own. You type a few points ("agree; quote by next
 * Wednesday; price still open") and press +AI; only then do the original
 * message (cut to a few thousand characters) and your points go to the model
 * the conversation is using. The answer lands in the compose box as a draft:
 * nothing is sent until you press Send and confirm, as with any other mail.
 *
 * No model selected means no draft — never a quiet fallback to another
 * provider than the one you chose.
 */

import type { Context } from '@deepseek-ai/cordis'
import { bi, type Lang } from '../core/i18n.ts'
import type { MailBody } from '../core/index.ts'

/** A reply is a few paragraphs; this leaves room without inviting an essay. */
const MAX_TOKENS = 1200
/** How much of the original goes into the prompt. */
export const ORIGINAL_CHARS = 6000

export const TONES = ['normal', 'formal', 'brief', 'warm'] as const
export type Tone = typeof TONES[number]

const TONE_WORDS: Record<Tone, string> = {
  normal: '自然、礼貌，像平时工作往来那样',
  formal: '正式、得体，适合对外或对上级',
  brief: '尽量简短，三五句话说清楚',
  warm: '亲切、客气，语气柔和',
}

export interface ReplyRequest {
  /** What you want to say, in your own words. */
  points: string
  tone: Tone
  /** reply / reply-all / forward answer `original`; new writes from scratch. */
  mode: 'reply' | 'reply-all' | 'forward' | 'new'
  original?: Pick<MailBody, 'subject' | 'from' | 'text' | 'date'>
  /** For a new mail: the subject you typed, if any. */
  subject?: string
  /** The address you write from, so the model does not sign as the other side. */
  me: string
}

/**
 * The prompt. It insists on two things that go wrong otherwise: the draft
 * says what your points say and nothing more (no invented dates, prices or
 * promises), and it never makes up a name to sign with.
 */
export function buildReplyPrompt(request: ReplyRequest): string {
  const { original, points, tone, mode } = request
  const job = mode === 'forward'
    ? '用户要把下面这封邮件转发给别人，请按用户的要点写一段转发附言。'
    : mode === 'new'
      ? '用户要写一封新邮件，请按用户的要点写出正文。'
      : '用户要回复下面这封邮件，请按用户的要点写出回复正文。'
  const lines = [
    '你是邮件写作助手。' + job,
    '',
    '规则：',
    '1. 只写正文，不要写主题行、不要写"以下是草稿"之类的说明，不要用 markdown。',
    mode === 'new'
      ? '2. 用要点所用的语言写（要点是中文就写中文，是英文就写英文）。'
      : '2. 用原邮件的语言写（原信是中文就写中文，是英文就写英文），称呼对方用原信署名或发件人名字。',
    '3. 要点里的每一条都要写到；要点没说的事实（日期、金额、承诺、附件）一律不要编。',
    '   需要补充信息才能写完整的地方，用【请补充：…】标出来，让用户自己填。',
    '4. 不要编造署名里的人名、职位、电话。结尾用简单的致意即可，不署名。',
    `5. 语气：${TONE_WORDS[tone]}。`,
    '6. 不要复述整封原信，不要附上原信引用。',
    '',
    `用户的邮箱：${request.me}`,
  ]
  if (mode === 'new' && request.subject !== undefined && request.subject.trim() !== '') lines.push(`邮件主题：${request.subject.trim()}`)
  if (original !== undefined && mode !== 'new') {
    const from = original.from === null ? '（未知）' : original.from.name !== '' ? `${original.from.name} <${original.from.address}>` : original.from.address
    lines.push(
      '',
      '原邮件：',
      `发件人：${from}`,
      `主题：${original.subject}`,
      '"""',
      original.text.slice(0, ORIGINAL_CHARS),
      '"""',
    )
  }
  lines.push('', '用户的要点：', '"""', points.trim().slice(0, 2000), '"""')
  return lines.join('\n')
}

/** The model's answer as a mail body: fences and a stray "Subject:" line taken off. */
export function cleanDraft(raw: string): string {
  let text = raw.trim()
  const fenced = text.match(/^```[a-z]*\s*\n([\s\S]*?)\n```$/i)
  if (fenced?.[1] !== undefined) text = fenced[1].trim()
  text = text.replace(/^(主题|标题|subject)\s*[:：].*\n+/i, '')
  return text.trim()
}

interface StreamChunk { delta?: string; text?: string }

interface LlmScope {
  llm: { stream(options: Record<string, unknown>): AsyncIterable<StreamChunk> }
  agentDefaultModel?: { currentSelection(): { provider?: string; model?: string } }
}

export interface ReplyWriter {
  /** "provider/model" when a model is selected, else undefined. */
  model(): string | undefined
  /** Write a draft; throws a sentence the user can read. */
  write(request: ReplyRequest, lang: Lang): Promise<{ text: string; model: string }>
}

export function createReplyWriter(ctx: Context, logger: { info(message: string): void }): ReplyWriter {
  let scope: LlmScope | undefined

  const pick = (): { provider: string; model: string } | undefined => {
    const current = scope?.agentDefaultModel?.currentSelection()
    if (current?.provider === undefined || current.model === undefined || current.provider === '' || current.model === '') return undefined
    return { provider: current.provider, model: current.model }
  }

  ctx.inject(['llm'], (inner) => {
    scope = inner as unknown as LlmScope
    logger.info('dsh-mishu: replies can be drafted by the model')
    inner.effect(() => () => { scope = undefined })
  })

  return {
    model: () => {
      const target = pick()
      return target === undefined ? undefined : `${target.provider}/${target.model}`
    },

    async write(request: ReplyRequest, lang: Lang) {
      const target = pick()
      if (scope === undefined || target === undefined) {
        throw new Error(bi('没有选中的模型，写不了草稿：先在 DSH 里选一个对话模型。', 'No model is selected, so no draft: pick a chat model in DSH first.')[lang])
      }
      if (request.points.trim() === '') throw new Error(bi('先写几句要点，比如"同意，下周三前给报价"。', 'Write a few points first, e.g. "agreed; quote by next Wednesday".')[lang])
      let answer = ''
      try {
        for await (const chunk of scope.llm.stream({
          provider: target.provider,
          model: target.model,
          messages: [{ role: 'user', content: [{ type: 'text', text: buildReplyPrompt(request) }] }],
          maxTokens: MAX_TOKENS,
          purpose: 'mishu-mail-reply',
        })) answer += chunk.delta ?? chunk.text ?? ''
      } catch (error) {
        throw new Error(bi(`草稿没写成：${(error as Error).message}`, `The draft did not work: ${(error as Error).message}`)[lang])
      }
      const text = cleanDraft(answer)
      if (text === '') throw new Error(bi('模型没有给出内容，再试一次。', 'The model returned nothing; try again.')[lang])
      return { text, model: `${target.provider}/${target.model}` }
    },
  }
}
