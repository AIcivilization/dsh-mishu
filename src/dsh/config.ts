import Schema from '@deepseek-ai/schemastery'
import { CLOSING_REASONS, DEFAULT_FEEDBACK, DEFAULT_HOME, FEEDBACK_MAX_INTERVAL, FEEDBACK_MIN_INTERVAL, GITHUB_CLIENT_ID, DEFAULT_LEAD_DAYS, type Category, type Lang, type MarkReadMode } from '../core/index.ts'

export interface MishuConfig {
  /** Where the notebook lives, outside DSH. `~` expands. */
  home: string
  /** Language of everything the secretary says: auto follows the system locale. */
  language: 'auto' | Lang
  github: {
    enabled: boolean
    intervalMinutes: number
    /** Environment variable holding a token; empty to skip. */
    tokenEnv: string
    /** Fall back to `gh auth token` (the GitHub CLI's keychain entry). */
    useGhCli: boolean
    /** Client id of the GitHub OAuth App used by "Sign in with GitHub"; empty hides the button. */
    clientId: string
    /** off: never touch GitHub; shadow: record what would be marked read; on: mark it. */
    markRead: MarkReadMode
    /** Which closing reasons may mark read when `markRead` is on. */
    markReadReasons: string[]
    /**
     * Feedback on your own repos (issues, PRs, replies), read straight from
     * the repos every few minutes so a new one reaches you right away instead
     * of waiting for the next notification sync and the daily brief.
     * The settings page can change all of it; this is the default.
     */
    feedback: {
      enabled: boolean
      intervalMinutes: number
      /** `owner/name` of the repos to read; only these. Usually ticked on the settings page. */
      repos: string[]
      pulls: boolean
      /** GitHub Discussions too (read through GraphQL). */
      discussions: boolean
      team: string[]
    }
  }
  /** Default days of warning per category for things you tell it. */
  leadDays: Record<Category, number>
  /** How far ahead the brief lists things not yet due for a reminder. */
  upcomingDays: number
  /** The top bar's "update plugins": a version must have been out this many days (0: no wait). */
  pluginUpdate: { minAgeDays: number }
  notes: {
    /**
     * Whether a saved note may be handed to the model for a title, points and
     * a date. Off by default: the board's standing promise is that what is in
     * the notebook stays on this computer, and rules already place what they
     * can without asking anyone.
     */
    organise: boolean
  }
  toolbar: {
    /** Whether the page's top bar offers "update DSH plugins" beside "restart DSH". */
    updateButton: boolean
  }
}

export const Config: Schema<MishuConfig> = Schema.object({
  home: Schema.string().default(DEFAULT_HOME).description('Notebook directory (mishu.db)'),
  language: Schema.union(['auto', 'zh', 'en']).default('auto').description('Language: auto (system locale), zh (中文) or en (English)'),
  github: Schema.object({
    enabled: Schema.boolean().default(true).description('Watch GitHub notifications'),
    intervalMinutes: Schema.natural().min(5).default(15).description('Minutes between GitHub syncs'),
    tokenEnv: Schema.string().default('GITHUB_TOKEN').description('Environment variable with a GitHub token'),
    useGhCli: Schema.boolean().default(true).description('Fall back to `gh auth token`'),
    clientId: Schema.string().default(GITHUB_CLIENT_ID).description('GitHub OAuth App client id for "Sign in with GitHub" (device flow)'),
    markRead: Schema.union(['off', 'shadow', 'on']).default('shadow').description('Mark resolved notifications read on GitHub: off / shadow (only record) / on'),
    markReadReasons: Schema.array(Schema.union([...CLOSING_REASONS])).default(['merged', 'closed', 'recovered', 'superseded', 'tag-moved-on', 'ref-gone'])
      .description('Closing reasons allowed to mark read'),
    feedback: Schema.object({
      enabled: Schema.boolean().default(DEFAULT_FEEDBACK.enabled).description('Watch feedback on your own repos (new issues, PRs, replies) and remind you right away'),
      intervalMinutes: Schema.natural().min(FEEDBACK_MIN_INTERVAL).max(FEEDBACK_MAX_INTERVAL).default(DEFAULT_FEEDBACK.intervalMinutes)
        .description('Minutes between looks at your repos'),
      repos: Schema.array(Schema.string()).default([]).description('Repos to watch (owner/name); only these are read, empty reads none. Usually ticked on the settings page'),
      pulls: Schema.boolean().default(DEFAULT_FEEDBACK.pulls).description('Count PRs opened by others as feedback'),
      discussions: Schema.boolean().default(DEFAULT_FEEDBACK.discussions).description('Read GitHub Discussions too'),
      team: Schema.array(Schema.string()).default([]).description('Other accounts whose reply counts as answered (co-maintainers)'),
    }).default({}),
  }).default({}),
  leadDays: Schema.object({
    document: Schema.natural().default(DEFAULT_LEAD_DAYS.document).description('Documents (passport, ID, licence)'),
    bill: Schema.natural().default(DEFAULT_LEAD_DAYS.bill).description('Bills and payments'),
    birthday: Schema.natural().default(DEFAULT_LEAD_DAYS.birthday).description('Birthdays and anniversaries'),
    renewal: Schema.natural().default(DEFAULT_LEAD_DAYS.renewal).description('Renewals (insurance, memberships)'),
    other: Schema.natural().default(DEFAULT_LEAD_DAYS.other).description('Everything else'),
  }).default({}),
  upcomingDays: Schema.natural().min(1).default(30).description('Days ahead the brief looks for upcoming items'),
  pluginUpdate: Schema.object({
    minAgeDays: Schema.natural().default(3).description('Update plugins only to versions out at least this many days (supply-chain guard; 0 turns it off)'),
  }).default({}),
  notes: Schema.object({
    organise: Schema.boolean().default(false)
      .description('Let the model add a title, points and a date to a saved note (sends the note text to the model provider)'),
  }).default({}),
  toolbar: Schema.object({
    updateButton: Schema.boolean().default(true)
      .description('Show "update DSH plugins" next to "restart DSH" on the page\'s top bar'),
  }).default({}),
}) as Schema<MishuConfig>
