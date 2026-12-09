/**
 * The DSH shell: opens the notebook, syncs every source and ticks the
 * reminders on timers, and exposes `/mishu`, the agent tools and the page's
 * API. Shared state lives in `Runtime`.
 *
 * Everything hangs off `ctx.effect`, so disabling or uninstalling the plugin
 * stops the timers and closes the notebook. It writes only under its home
 * (and, for passwords you enter, the system keychain).
 */

import type { Context } from '@deepseek-ai/cordis'
import {
  bi, dayOf, describeActiveSeries, remindDatedNotes, detectLang, mishuPaths, MishuStore, pick, renderClosed, setStatusByUser, stopSeries, tickManual,
  type Lang, type MatterStatus,
} from '../core/index.ts'
import type { MishuConfig } from './config.ts'
import { API_BASE, apiHandlers, handle } from './api.ts'
import { Runtime } from './runtime.ts'
import type { ScheduleLike } from './schedule.ts'
import { ApprovalRefused, MAIL_APPROVAL_TOOLS, mailApproval, registerMailTools, type MailToolDeps } from './mail-tools.ts'
import { watchPluginManager } from './plugin-manager.ts'
import { noteHandlers } from './notes-api.ts'
import { createOrganiser } from './notes-ai.ts'
import { createReplyWriter } from './mail-ai.ts'
import { registerNoteTools } from './notes-tools.ts'
import { ADD_TOOL, addApproval, describeChange, registerTools } from './tools.ts'

interface CommandsLike {
  register(definition: {
    name: string
    description: string
    input?: { hint: string }
    handler: (invocation: { rawInput: string }) => Promise<{ kind: 'success' | 'error'; text: string }>
  }): () => void
}

interface ConnectionLike {
  fetch: {
    register(route: { path: string; methods: string[]; requestBody: 'buffered'; fetch: (request: Request) => Promise<Response> }): () => void
  }
}

interface ToolsCtx {
  tools: { register(definition: unknown): unknown }
  on(event: 'tools/pre-execute', listener: (exec: { name: string; arguments: unknown }, next: () => Promise<{ kind: string }>) => Promise<unknown>): () => void
}

const TICK_MS = 10 * 60_000
/** Scheduled mail looks at the clock this often. */
const SEND_TICK_MS = 30_000

const HELP = bi([
  '/mishu — 简报：要处理的、快到了的、替你关掉了什么',
  '/mishu 同步 — 立刻同步一次（GitHub 和邮箱）',
  '/mishu 完成 <编号> · /mishu 忽略 <编号> · /mishu 恢复 <编号>',
  '/mishu 已关闭 — 最近 3 天关掉的事项和理由（判错了就恢复）',
  '/mishu 交代 — 你交代过的事；/mishu 停止 <交代编号>',
  '要交代新的事，直接在对话里说，比如"护照 2027 年 3 月 10 日到期"。邮箱和其他设置在左侧栏"小秘书"页面的"设置"里。',
  '中英文命令都可以用：sync、done、dismiss、reopen、closed、series、stop。',
].join('\n'), [
  '/mishu — brief: what needs you, what is coming up, what was closed for you',
  '/mishu sync — sync now (GitHub and mail)',
  '/mishu done <id> · /mishu dismiss <id> · /mishu reopen <id>',
  '/mishu closed — items closed in the last 3 days and why (reopen any that are wrong)',
  '/mishu series — things you told me; /mishu stop <series id>',
  'To tell me something new, just say it in the chat, e.g. "my passport expires on 2027-03-10". Mail accounts and other settings are under Settings on the "Secretary" page in the left sidebar.',
  'Chinese commands work too: 同步, 完成, 忽略, 恢复, 已关闭, 交代, 停止.',
].join('\n'))

/** Command words in both languages, mapped to one verb. */
const VERBS: Record<string, string> = {
  '': 'brief', brief: 'brief', 简报: 'brief',
  sync: 'sync', 同步: 'sync',
  done: 'done', 完成: 'done',
  dismiss: 'dismiss', 忽略: 'dismiss',
  reopen: 'reopen', 恢复: 'reopen',
  closed: 'closed', 已关闭: 'closed',
  series: 'series', 交代: 'series',
  stop: 'stop', 停止: 'stop',
}

export function apply(ctx: Context, config: MishuConfig, runtime = new Runtime(config, ctx.logger)): void {
  const paths = mishuPaths(config.home)
  const say = (lang: Lang, zh: string, en: string) => pick(bi(zh, en), lang)
  /** Read on every call: the setting lives in the notebook, not in memory. */
  const notesOrganise = () => runtime.store !== undefined && runtime.settings().notes.organise
  const organiser = createOrganiser(ctx, {
    store: () => runtime.store,
    lang: () => runtime.lang(),
    logger: ctx.logger,
    now: Date.now,
    enabled: notesOrganise,
  })
  runtime.replyWriter = createReplyWriter(ctx, ctx.logger)

  ctx.effect(() => {
    runtime.store = MishuStore.open(paths.db)
    const opened = runtime.store
    try {
      const made = remindDatedNotes(opened, Date.now())
      if (made > 0) ctx.logger.info(`dsh-mishu: ${made} dated note(s) put on the board`)
    } catch (error) {
      ctx.logger.warn(`dsh-mishu: dated notes not put on the board (${(error as Error).message})`)
    }
    const tick = () => {
      try {
        const now = Date.now()
        const created = tickManual(opened, dayOf(now), now)
        if (created.length > 0) ctx.logger.info(`dsh-mishu: ${created.length} reminder(s) due`)
      } catch (error) {
        ctx.logger.warn(`dsh-mishu: reminder tick failed (${(error as Error).message})`)
      }
    }
    tick()
    const tickTimer = setInterval(tick, TICK_MS)
    tickTimer.unref()
    const firstSync = setTimeout(() => { void runtime.syncAll() }, 20_000)
    firstSync.unref()
    const syncTimer = setInterval(() => { void runtime.syncAll() }, config.github.intervalMinutes * 60_000)
    syncTimer.unref()
    // Feedback on your own repos is looked at on its own, shorter clock (every
    // few minutes, as set on the settings page), so a new issue or reply
    // reaches you without waiting for the next full sync.
    const feedbackTimer = setInterval(() => { void runtime.feedbackTick() }, 60_000)
    feedbackTimer.unref()
    // Reminders look at the clock every minute: the brief's time, the end of quiet hours.
    const notifyTimer = setInterval(() => { void runtime.notify() }, 60_000)
    notifyTimer.unref()
    // Scheduled mail is checked about every half minute: late by a minute is
    // fine, late by ten is not, and a message due while DSH restarts goes out
    // on the first tick after it is back.
    const sendTimer = setInterval(() => {
      void runtime.sendDueMail().catch(error => ctx.logger.warn(`dsh-mishu: scheduled mail failed (${(error as Error).message})`))
    }, SEND_TICK_MS)
    sendTimer.unref()
    const settings = runtime.settings()
    const feedback = runtime.feedback()
    ctx.logger.info(`dsh-mishu: notebook ${paths.db}; language ${runtime.lang()}; github ${settings.githubEnabled ? `every ${config.github.intervalMinutes} min, mark read ${settings.markRead}, feedback ${feedback.enabled ? `every ${feedback.intervalMinutes} min` : 'off'}` : 'off'}; ${runtime.accounts().length} mail account(s); secrets in ${runtime.secrets.kind}`)
    return async () => {
      clearInterval(tickTimer)
      clearTimeout(firstSync)
      clearInterval(syncTimer)
      clearInterval(feedbackTimer)
      clearInterval(notifyTimer)
      clearInterval(sendTimer)
      organiser.stop()
      await Promise.race([runtime.idle(), new Promise(resolve => setTimeout(resolve, 5000).unref())])
      opened.close()
      runtime.store = undefined
    }
  })

  const mailDeps: MailToolDeps = {
    lang: () => runtime.lang(),
    accounts: () => runtime.accounts(),
    list: (id, options) => runtime.mailList(id, options),
    read: (id, folder, uid, maxChars) => runtime.mailRead(id, folder, uid, maxChars),
    search: (id, options) => runtime.mailSearch(id, options),
    mark: (id, folder, uid, action, destination) => runtime.mailMark(id, folder, uid, action, destination),
    folders: id => runtime.mailFolders(id),
    createFolder: (id, path) => runtime.mailCreateFolder(id, path),
    renameFolder: (id, from, to) => runtime.mailRenameFolder(id, from, to),
    deleteFolder: (id, path) => runtime.mailDeleteFolder(id, path),
    attachment: (id, folder, uid, index) => runtime.mailAttachment(id, folder, uid, index),
    prepare: (id, compose) => runtime.prepareMail(id, compose),
    send: (id, mail) => runtime.sendMail(id, mail),
    drafts: id => runtime.drafts(id),
    saveDraft: (id, input) => runtime.saveDraft(id, input),
    editDraft: (id, draftId, revision, patch) => runtime.editDraft(id, draftId, revision, patch as never),
    sendDraft: (id, draftId, revision) => runtime.sendDraft(id, draftId, revision),
    deleteDraft: draftId => { runtime.deleteDraft(draftId) },
    markMany: (id, folder, uids, action, destination) => runtime.mailMarkMany(id, folder, uids, action, destination),
    scheduleDraft: (id, draftId, revision, sendAt) => runtime.scheduleDraft(id, draftId, revision, sendAt),
    cancelSchedule: (draftId, revision) => runtime.cancelSchedule(draftId, revision),
    inboxDir: paths.attachments,
  }

  ctx.inject(['tools'], (toolsCtx) => {
    const scoped = toolsCtx as unknown as ToolsCtx
    void registerMailTools(scoped.tools, mailDeps).catch(error => ctx.logger.warn(`dsh-mishu: mail tools not registered (${(error as Error).message})`))
    void registerTools(scoped.tools, {
      store: () => runtime.store,
      leadDays: () => runtime.settings().leadDays,
      lang: () => runtime.lang(),
      brief: () => runtime.brief(),
      markRead: () => runtime.settings().markRead,
    }).catch(error => ctx.logger.warn(`dsh-mishu: tools not registered (${(error as Error).message})`))
    void registerNoteTools(scoped.tools, {
      store: () => runtime.store,
      lang: () => runtime.lang(),
    }).catch(error => ctx.logger.warn(`dsh-mishu: note tools not registered (${(error as Error).message})`))
    scoped.on('tools/pre-execute', async (exec, next) => {
      const decision = await next()
      if (decision.kind !== 'allow') return decision
      const lang = runtime.lang()
      let card
      try {
        card = exec.name === ADD_TOOL
          ? addApproval(exec.arguments, runtime.settings().leadDays, Date.now())
          : (MAIL_APPROVAL_TOOLS as readonly string[]).includes(exec.name)
            ? await mailApproval(exec.name, (exec.arguments ?? {}) as Record<string, unknown>, mailDeps)
            : undefined
      } catch (error) {
        // A mail call that needs a card and could not be checked is denied, never let through.
        const reason = error instanceof ApprovalRefused ? error.text[lang] : (lang === 'zh' ? '小秘书没法核对这次操作，所以拦下了。' : 'The secretary could not check this call, so it was stopped.')
        return { kind: 'deny', reason }
      }
      // Invalid arguments run and fail in execute with the reason; nothing is saved or sent.
      if (card === undefined) return decision
      return { kind: 'ask', reason: card[lang], displayReason: { en: card.en, zh: card.zh, 'zh-CN': card.zh } }
    })
  })

  // The page's API, on DSH's own authenticated `/api` channel.
  ctx.inject(['connection'], (webCtx) => {
    const connection = (webCtx as unknown as { connection: ConnectionLike }).connection
    const register = (path: string, handler: Parameters<typeof handle>[0]) => {
      webCtx.effect(() => connection.fetch.register({
        path: `${API_BASE}${path}`,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: request => handle(handler, request, () => runtime.fixedLang()),
      }))
    }
    for (const [path, handler] of Object.entries(apiHandlers(runtime))) register(path, handler)
    for (const [path, handler] of Object.entries(noteHandlers({
      store: lang => {
        const store = runtime.store
        if (store === undefined) throw new Error(say(lang, '小秘书的记事本没有打开', 'The notebook is not open'))
        return store
      },
      organize: (id, lang) => organiser.organise(id, lang),
      hasModel: () => organiser.available(),
      organiseAllowed: () => notesOrganise() && organiser.available(),
      now: Date.now,
      fixedLang: () => runtime.fixedLang(),
      detectLang,
      counts: store => store.noteCounts(),
    }))) register(path, handler)
  })

  // DSH's own plugin manager: the page's "更新 DSH 插件" button goes through it,
  // the same path DSH's plugin page takes. Optional on an older Host.
  watchPluginManager(ctx as unknown as Parameters<typeof watchPluginManager>[0], (updater) => { runtime.updater = updater }, Date.now, config.pluginUpdate.minAgeDays)

  // DSH's own scheduled tasks ("自动化任务"). Optional: a Host without the
  // service simply keeps the brief as a desktop notification.
  ctx.inject(['schedule'], (scheduleCtx) => {
    const service = (scheduleCtx as unknown as { schedule: ScheduleLike }).schedule
    if (service === undefined || service === null) return
    runtime.attachSchedule(service)
    scheduleCtx.effect(() => () => { runtime.schedule = undefined })
  })

  ctx.inject(['commands'], (commandCtx) => {    const commands = (commandCtx as unknown as { commands: CommandsLike }).commands
    commandCtx.effect(() => commands.register({
      name: 'mishu',
      description: 'Secretary · 小秘书: brief, sync, done/dismiss/reopen items, closed items, series',
      input: { hint: '[sync|done N|dismiss N|reopen N|closed|series|stop N|help] · [同步|完成 N|忽略 N|恢复 N|已关闭|交代|停止 N|帮助]' },
      async handler(invocation) {
        const lang = runtime.lang()
        const store = runtime.store
        if (store === undefined) return { kind: 'error', text: say(lang, 'dsh-mishu：记事本没有打开', 'dsh-mishu: the notebook is not open') }
        const [word = '', arg = ''] = invocation.rawInput.trim().split(/\s+/)
        const verb = VERBS[word.toLowerCase()] ?? 'help'
        const id = Number(arg.replace(/^#/, ''))
        const validId = Number.isInteger(id) && id > 0
        const now = Date.now()
        const setStatus = (status: MatterStatus) => {
          if (!validId) return { kind: 'error' as const, text: say(lang, `用法：/mishu ${word} <编号>`, `Usage: /mishu ${word} <id>`) }
          const change = setStatusByUser(store, id, status, now)
          if (change === undefined) return { kind: 'error' as const, text: say(lang, `没有 #${id} 这一项`, `There is no item #${id}`) }
          return { kind: 'success' as const, text: describeChange(id, change.matter.title, status, change.corrected, lang) }
        }
        switch (verb) {
          case 'brief':
            return { kind: 'success', text: runtime.brief(lang) }
          case 'sync':
            await runtime.syncAll()
            return { kind: 'success', text: runtime.brief(lang) }
          case 'done':
            return setStatus('done')
          case 'dismiss':
            return setStatus('dismissed')
          case 'reopen':
            return setStatus('open')
          case 'closed':
            return { kind: 'success', text: renderClosed(store, now, lang) }
          case 'series': {
            const lines = describeActiveSeries(store, dayOf(now), lang)
            if (lines.length === 0) {
              return { kind: 'success', text: say(lang, '还没有交代过事情。在对话里说一句就行，比如"每月 15 号交房租"。', 'Nothing told yet. Just say it in the chat, e.g. "rent is due on the 15th every month".') }
            }
            return { kind: 'success', text: `${say(lang, `你交代过的事（${lines.length}）`, `Things you told me (${lines.length})`)}\n${lines.join('\n')}` }
          }
          case 'stop': {
            const series = validId ? stopSeries(store, id, now) : undefined
            return series === undefined
              ? { kind: 'error', text: say(lang, `没有交代 #${arg}`, `There is no series #${arg}`) }
              : { kind: 'success', text: say(lang, `交代 #${series.id}「${series.title}」不再提醒了。`, `Series #${series.id} "${series.title}" will not remind any more.`) }
          }
          default:
            return { kind: 'success', text: pick(HELP, lang) }
        }
      },
    }))
  })
}
