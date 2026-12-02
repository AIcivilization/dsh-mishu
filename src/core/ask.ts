/**
 * "+AI": what to put in a new chat so the model can help you understand
 * something on the board.
 *
 * One builder for every place the button appears — a card in any column,
 * the summary, a source error, a mail provider's setup — so the wording and
 * what is shared stay consistent. The text goes into the chat's input box
 * unsent: you see exactly what would go to the model, can edit it, and
 * decide whether to send. Passwords and tokens are never included.
 */

import { buildDetail, type MatterDetail } from './board.ts'
import type { GithubSyncReport, MarkReadMode } from './github/sync.ts'
import { MishuError, bi, decode, type Lang } from './i18n.ts'
import { presetById, type MailAccount } from './mail/account.ts'
import { mailReportKey, type MailSyncReport } from './mail/sync.ts'
import { isActive } from './matters.ts'
import { CATEGORY_LABELS, describeRepeat, occurrence, remindDay, type Category } from './recur.ts'
import type { Matter, MishuStore } from './store.ts'
import { buildReview, reviewText, type Period } from './review.ts'
import { dayOf, formatMoment } from './time.ts'
import { ACTION_LABELS, compareTriaged, triage, URGENCY_LABELS } from './triage.ts'
import { watchById, watchReportKey } from './watch/source.ts'
import type { WatchReport } from './watch/source.ts'

export type AskRequest =
  | { kind: 'matter'; id: number }
  | { kind: 'series'; id: number }
  | { kind: 'summary' }
  | { kind: 'review'; period: Period; offset: number }
  | { kind: 'github-error' }
  | { kind: 'mail-error'; accountId: number }
  | { kind: 'mail-setup'; preset: string; error?: string }
  | { kind: 'watch-error'; watchId: number }
  | { kind: 'watch-setup' }

export interface AskOptions {
  now: number
  lang: Lang
  markRead: MarkReadMode
  accounts: MailAccount[]
}

/** The tools the model can use in that chat, so it can look further and act only with your OK. */
function toolsHint(lang: Lang, id?: number): string {
  return lang === 'zh'
    ? `\n\n（你可以用 mishu_detail 工具查${id === undefined ? '事项' : ` #${id} `}的完整记录，用 mishu_list 看整个看板。要改状态的话先问我，我同意了再用 mishu_update。）`
    : `\n\n(You can use the mishu_detail tool to look up ${id === undefined ? 'an item' : `#${id}`} in full, and mishu_list for the whole board. Ask me before changing anything; only then use mishu_update.)`
}

function lines(label: string, value: string | null | undefined): string {
  return value === null || value === undefined || value === '' ? '' : `\n${label}${value}`
}

function sourceContext(matter: Matter, lang: Lang): string {
  if (matter.source === 'github') {
    let repo: string | undefined
    if (matter.url !== null) {
      try {
        const parts = new URL(matter.url).pathname.split('/').filter(Boolean)
        if (parts.length >= 2) repo = `${parts[0]}/${parts[1]}`
      } catch { /* Keep the source label if an old record has a malformed URL. */ }
    }
    return repo === undefined ? 'GitHub' : `GitHub ${repo}`
  }
  if (matter.source === 'mail') return lang === 'zh' ? '邮件' : 'Mail'
  if (matter.source === 'watch') return lang === 'zh' ? '关注页' : 'Watched page'
  const category = CATEGORY_LABELS[matter.kind as Category]?.[lang]
  return lang === 'zh' ? `待办${category === undefined ? '' : `·${category}`}` : `To-do${category === undefined ? '' : ` · ${category}`}`
}

function matterBlock(detail: MatterDetail, lang: Lang, url: string | null): string {
  const zh = lang === 'zh'
  const e = detail.explain
  let text = zh ? `【#${detail.id}】${detail.title}` : `[#${detail.id}] ${detail.title}`
  text += lines(zh ? '状态：' : 'Status: ', detail.reason)
  if (e !== null) {
    text += lines(zh ? '是什么：' : 'What: ', e.what)
    text += lines(detail.status === 'open' ? (zh ? '问题在哪：' : 'The problem: ') : (zh ? '为什么关掉：' : 'Why it was closed: '), e.why)
    text += lines(zh ? '小秘书的建议：' : "The secretary's suggestion: ", e.fix)
  }
  text += lines(zh ? '链接：' : 'Link: ', e?.link?.url ?? url)
  if (detail.did.length > 0) text += lines(zh ? '小秘书做了什么：' : 'What the secretary did: ', detail.did.join(zh ? '' : ' '))
  if (detail.messages.length > 0) {
    const shown = detail.messages.slice(0, 10)
    text += zh ? `\n相关通知（${detail.messages.length} 条）：` : `\nRelated notifications (${detail.messages.length}):`
    for (const m of shown) text += `\n- ${m.at} ${m.title}`
    if (detail.messages.length > shown.length) text += zh ? `\n- ……还有 ${detail.messages.length - shown.length} 条` : `\n- …and ${detail.messages.length - shown.length} more`
  }
  return text
}

/** One item in full, for the agent's mishu_detail tool. */
export function detailText(store: MishuStore, id: number, options: Pick<AskOptions, 'now' | 'lang' | 'markRead'>): string | undefined {
  const matter = store.matterById(id)
  const detail = buildDetail(store, id, options)
  return matter === undefined || detail === undefined ? undefined : matterBlock(detail, options.lang, matter.url)
}

export function buildAsk(store: MishuStore, request: AskRequest, options: AskOptions): string {
  const { now, lang } = options
  const zh = lang === 'zh'
  const notFound = () => new MishuError(bi('找不到要问的这一项', 'that item no longer exists'))

  switch (request.kind) {
    case 'matter': {
      const matter = store.matterById(request.id)
      const detail = buildDetail(store, request.id, { now, lang, markRead: options.markRead })
      if (matter === undefined || detail === undefined) throw notFound()
      const today = dayOf(now)
      const intro = matter.status !== 'open'
        ? (zh ? '小秘书把下面这件事关掉了，帮我看看它的判断对不对、我还需不需要做什么：' : 'The secretary closed the item below. Help me check whether that was right and whether anything is left for me to do:')
        : !isActive(matter, today)
          ? (zh ? '下面这件事我说过"明天再说"，帮我看看它要不要紧、我该什么时候处理：' : 'I put the item below off until later. Help me judge how urgent it is and when I should deal with it:')
          : (zh ? '我在小秘书看板的"要你处理"里看到下面这件事，帮我弄明白它是怎么回事、我该怎么处理：' : 'This item is under "To handle" on my secretary board. Help me understand what is going on and how to deal with it:')
      return `${intro}\n\n${matterBlock(detail, lang, matter.url)}${toolsHint(lang, matter.id)}`
    }

    case 'series': {
      const series = store.seriesById(request.id)
      if (series === undefined) throw notFound()
      const due = occurrence(series, series.nextK)
      const category = CATEGORY_LABELS[series.category][lang]
      let text = zh
        ? `这是我交代给小秘书的一件事，帮我看看需要提前准备什么、有什么容易忘的：\n\n【交代 #${series.id}】${series.title}\n类别：${category}\n重复：${describeRepeat(series, lang)}`
        : `This is something I told my secretary about. Help me see what to prepare in advance and what is easy to forget:\n\n[Series #${series.id}] ${series.title}\nCategory: ${category}\nRepeats: ${describeRepeat(series, lang)}`
      if (due !== undefined) {
        text += zh ? `\n下一次到期：${due}（${remindDay(due, series.leadDays)} 开始提醒）` : `\nNext due: ${due} (reminders from ${remindDay(due, series.leadDays)})`
      }
      text += lines(zh ? '备注：' : 'Note: ', series.note)
      return text
    }

    case 'summary': {
      const today = dayOf(now)
      // Same order as the board, with the level and its reason, so the ranking starts from the rules.
      const triaged = store.openMatters().filter(m => isActive(m, today)).map(m => ({ m, t: triage(m, today, now) })).sort(compareTriaged)
      const open = triaged.map(x => x.m)
      const level = new Map(triaged.map(({ m, t }) => [m.id, `${URGENCY_LABELS[t.urgency][lang]} · ${ACTION_LABELS[t.action][lang]} · ${t.why[lang]}`]))
      if (open.length === 0) {
        return zh ? '小秘书看板上现在没有要我处理的事。帮我想想，有没有什么到期的、该续费的、该回复的事情我可能漏交代了？' : 'My secretary board has nothing for me to handle right now. Help me think: is there anything due, up for renewal or waiting for a reply that I may have forgotten to tell it about?'
      }
      let text = zh
        ? `请先逐条用中文说清下面每件待处理事项：它来自哪个仓库或来源、标题具体指什么、为什么现在要我处理、最近动态以及建议的下一步。不要只把它们概括成“有 GitHub 问题”；资料不够时用 mishu_detail 或 mishu_list 核对，并明确说出不确定之处。最后再按紧急程度排序、估计处理时间，并指出可以一起处理的事项。清单共 ${open.length} 件：`
        : `Explain every item below in plain language: its repository or source, what the title refers to, why it needs attention now, recent activity, and a concrete next step. Do not reduce the list to a generic count of GitHub issues. If the supplied context is insufficient, check mishu_detail or mishu_list and state what remains uncertain. Then rank the items by urgency, estimate effort, and group work that can be done together. There are ${open.length} items:`
      for (const m of open) {
        const detail = buildDetail(store, m.id, { now, lang, markRead: options.markRead })
        const explain = detail?.explain
        const due = m.dueDay === null ? '' : (zh ? `；${m.dueDay} 到期` : `; due ${m.dueDay}`)
        const link = explain?.link?.url ?? m.url
        text += `\n\n- #${m.id} [${level.get(m.id)}] [${sourceContext(m, lang)} · ${detail?.reason ?? ''}] ${decode(m.title, lang)}${due}`
        text += lines(zh ? '  是什么：' : '  What: ', explain?.what)
        text += lines(zh ? '  为什么待处理：' : '  Why it needs attention: ', explain?.why)
        text += lines(zh ? '  建议：' : '  Suggested next step: ', explain?.fix)
        text += lines(zh ? '  链接：' : '  Link: ', link)
        if (m.source === 'github' && detail !== undefined && detail.messages.length > 0) {
          const recent = detail.messages.slice(0, 2).map(message =>
            `${message.at} ${message.title}${message.why === null ? '' : ` — ${message.why}`}`,
          ).join(zh ? '；' : '; ')
          text += lines(zh ? '  最近关联动态：' : '  Recent related activity: ', recent)
        }
      }
      return text + toolsHint(lang)
    }

    case 'review': {
      const review = buildReview(store, { now, lang, period: request.period, offset: request.offset })
      const intro = zh
        ? `下面是小秘书对「${review.label}」的回顾，数字都是按固定规则从记事本里数出来的。请用几段话帮我总结：这段时间我处理得怎么样、和上一段比有什么变化；哪些事拖着、该先怎么处理；小秘书做错的地方是偶然还是规则有问题，要不要让某条规则以后先问我。只根据下面的内容说，拿不准的地方直接说拿不准。\n\n`
        : `Below is the secretary's look back at "${review.label}"; the numbers are counted from its notebook by fixed rules. In a few paragraphs: how did I do and what changed from the period before; what is dragging and what to do first; are the secretary's mistakes one-offs or a rule that is wrong, and should a rule ask me first from now on. Only go by what is below, and say plainly where you are unsure.\n\n`
      return intro + reviewText(review, lang) + toolsHint(lang)
    }

    case 'github-error': {
      const report = store.get<GithubSyncReport>('github.lastSync')
      const error = report?.error?.[lang] ?? (zh ? '（没有记录到错误）' : '(no error recorded)')
      return zh
        ? `小秘书同步 GitHub 通知时出错了，帮我弄明白是什么原因、怎么解决：\n\n时间：${report === undefined ? '?' : formatMoment(report.at, now)}\n报错：${error}\n\n小秘书取 GitHub token 的顺序：先读环境变量，没有就用 gh auth token（GitHub CLI 的登录）。`
        : `My secretary failed to sync GitHub notifications. Help me understand why and how to fix it:\n\nWhen: ${report === undefined ? '?' : formatMoment(report.at, now)}\nError: ${error}\n\nThe secretary gets its GitHub token from an environment variable first, then from gh auth token (the GitHub CLI login).`
    }

    case 'mail-error': {
      const account = options.accounts.find(a => a.id === request.accountId)
      if (account === undefined) throw notFound()
      const report = store.get<MailSyncReport>(mailReportKey(account.id))
      const preset = presetById(account.preset)
      const error = report?.error?.[lang] ?? (zh ? '（没有记录到错误）' : '(no error recorded)')
      return zh
        ? `小秘书收我的邮箱时出错了，帮我弄明白是什么原因、怎么解决（我不会把密码发给你）：\n\n邮箱服务商：${preset.label.zh}\nIMAP 服务器：${account.host}:${account.port}（${account.secure ? 'SSL/TLS' : '不加密'}）\n用户名：${account.user}\n报错：${error}\n\n小秘书怎么连：只读打开收件箱，用的是我在设置页填的客户端授权码。该服务商的说明：${preset.howTo.zh}`
        : `My secretary could not check my mailbox. Help me understand why and how to fix it (I will not share the password):\n\nProvider: ${preset.label.en}\nIMAP server: ${account.host}:${account.port} (${account.secure ? 'SSL/TLS' : 'no TLS'})\nUser name: ${account.user}\nError: ${error}\n\nHow it connects: read-only, with the app password I entered on the settings page. The provider's note: ${preset.howTo.en}`
    }

    case 'mail-setup': {
      const preset = presetById(request.preset)
      return zh
        ? `我想让小秘书只读地查看我的「${preset.label.zh}」收件箱，需要开通 IMAP 并拿到客户端授权码（或应用专用密码）。请一步步教我怎么做，包括在网页上点哪里、要注意什么。\n\n小秘书给的说明：${preset.howTo.zh}\nIMAP 服务器：${preset.host || '（自己填）'}:${preset.port}${lines('\n测试连接时报错：', request.error)}`
        : `I want my secretary to read my ${preset.label.en} inbox (read-only), which needs IMAP turned on and an app password. Walk me through it step by step, including where to click and what to watch out for.\n\nThe secretary's note: ${preset.howTo.en}\nIMAP server: ${preset.host || '(enter your own)'}:${preset.port}${lines('\nThe connection test said: ', request.error)}`
    }

    case 'watch-error': {
      const source = watchById(store, request.watchId)
      if (source === undefined) throw notFound()
      const report = store.get<WatchReport>(watchReportKey(source.id))
      const error = report?.error?.[lang] ?? (zh ? '（没有记录到错误）' : '(no error recorded)')
      return zh
        ? `我让小秘书盯着「${source.label}」这个网址，但它读不到内容，帮我弄明白原因、怎么解决：\n\n网址：${source.url}\n多久看一次：${source.intervalMinutes} 分钟\n我关注的字：${source.keywords.length === 0 ? '（没设，有任何变化就告诉我）' : source.keywords.join('、')}\n报错：${error}\n\n小秘书是怎么读的：普通 GET，20 秒超时，能读 RSS/Atom、JSON 列表或普通网页。如果这个网站要登录才能看，或者防爬，告诉我该怎么办。`
        : `I asked my secretary to keep an eye on ${source.url}, but it cannot read it. Help me understand why and what to do:\n\nAddress: ${source.url}\nCheck every: ${source.intervalMinutes} minutes\nWords I watch for: ${source.keywords.length === 0 ? '(none — tell me about any change)' : source.keywords.join(', ')}\nError: ${error}\n\nHow it reads: a plain GET with a 20-second timeout, working on RSS/Atom, a JSON list or a plain page. If the site needs a login or blocks robots, tell me what to do instead.`
    }

    case 'watch-setup': {
      return zh
        ? '我想让小秘书帮我盯着一些我自己关心的东西：某个公告页、某个商品的价格、某个职位的招聘页、某个订阅源。请告诉我：哪些网址它读得到、哪些读不到（要登录的、全靠 JS 渲染的、防爬的），RSS 和普通网页分别会怎么处理，关键词该怎么写才能不漏也不吵，检查间隔设多长合适。'
        : 'I want my secretary to watch a few things I care about myself: a page of announcements, the price of something, a job posting, a feed. Tell me which addresses it can read and which it cannot (login walls, JS-only pages, bot blocking), how it treats a feed versus a plain page, how to write the words I watch for so nothing is missed and nothing is noisy, and how often to check.'
    }
  }
}
