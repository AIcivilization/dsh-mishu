/**
 * The secretary's notebook: one SQLite file under the mishu home.
 *
 * Matters are what you see ("things to handle"); messages are the evidence
 * that opened, updated or closed them; series are the things you told it to
 * remember. Only metadata and short notes are kept — never message bodies or
 * tokens. Core code must not import anything from DSH.
 */

import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Category, Repeat } from './recur.ts'

const SCHEMA_VERSION = 6

const SCHEMA = `
CREATE TABLE IF NOT EXISTS matters (
  id          INTEGER PRIMARY KEY,
  key         TEXT    NOT NULL UNIQUE,
  source      TEXT    NOT NULL,
  kind        TEXT    NOT NULL,
  title       TEXT    NOT NULL,
  note        TEXT,
  url         TEXT,
  status      TEXT    NOT NULL CHECK (status IN ('open', 'done', 'dismissed')),
  reason      TEXT,
  closed_by   TEXT    CHECK (closed_by IN ('rule', 'source', 'user')),
  due_day     TEXT,
  remind_day  TEXT,
  series_id   INTEGER REFERENCES series(id),
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  closed_at   INTEGER,
  activity_at INTEGER,
  override_at INTEGER,
  snooze_until TEXT,
  explain     TEXT
);
CREATE TABLE IF NOT EXISTS messages (
  id              TEXT    PRIMARY KEY,
  source          TEXT    NOT NULL,
  matter_key      TEXT    NOT NULL,
  subject_type    TEXT,
  why             TEXT,
  repo            TEXT,
  title           TEXT    NOT NULL,
  updated_at      INTEGER NOT NULL,
  unread          INTEGER NOT NULL,
  verdict_status  TEXT    NOT NULL,
  verdict_reason  TEXT    NOT NULL,
  seen_at         INTEGER NOT NULL,
  would_mark_read INTEGER NOT NULL DEFAULT 0,
  marked_read_at  INTEGER
);
CREATE TABLE IF NOT EXISTS series (
  id         INTEGER PRIMARY KEY,
  title      TEXT    NOT NULL,
  category   TEXT    NOT NULL,
  first_due  TEXT    NOT NULL,
  repeat     TEXT    NOT NULL,
  every      INTEGER NOT NULL,
  lead_days  INTEGER NOT NULL,
  note       TEXT,
  next_k     INTEGER NOT NULL DEFAULT 0,
  active     INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  stopped_at INTEGER
);
CREATE TABLE IF NOT EXISTS kv (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS log (
  id   INTEGER PRIMARY KEY,
  at   INTEGER NOT NULL,
  type TEXT    NOT NULL,
  data TEXT
);
CREATE TABLE IF NOT EXISTS rule_stats (
  reason    TEXT    PRIMARY KEY,
  fired     INTEGER NOT NULL DEFAULT 0,
  corrected INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS drafts (
  id          TEXT    PRIMARY KEY,
  account     INTEGER NOT NULL,
  revision    INTEGER NOT NULL,
  to_addr     TEXT    NOT NULL DEFAULT '',
  cc_addr     TEXT    NOT NULL DEFAULT '',
  bcc_addr    TEXT    NOT NULL DEFAULT '',
  subject     TEXT    NOT NULL DEFAULT '',
  text        TEXT    NOT NULL DEFAULT '',
  html        TEXT,
  attachments TEXT    NOT NULL DEFAULT '[]',
  reply       TEXT,
  state       TEXT    NOT NULL DEFAULT 'draft',
  send_at     INTEGER,
  error       TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  sent_at     INTEGER
);
CREATE TABLE IF NOT EXISTS notes (
  id              TEXT    PRIMARY KEY,
  rev             INTEGER NOT NULL,
  text            TEXT    NOT NULL,
  category        TEXT    NOT NULL DEFAULT '未分类',
  category_source TEXT    NOT NULL DEFAULT 'rule' CHECK (category_source IN ('rule', 'model', 'user')),
  tags            TEXT    NOT NULL DEFAULT '[]',
  ai_state        TEXT    NOT NULL DEFAULT 'skipped' CHECK (ai_state IN ('pending', 'running', 'done', 'failed', 'skipped')),
  ai_title        TEXT,
  ai_points       TEXT    NOT NULL DEFAULT '[]',
  ai_todos        TEXT    NOT NULL DEFAULT '[]',
  ai_due_hint     TEXT,
  ai_prompt_rev   INTEGER NOT NULL DEFAULT 0,
  ai_based_on_rev INTEGER NOT NULL DEFAULT 0,
  due_day         TEXT,
  series_id       INTEGER,
  status          TEXT    NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'archived', 'deleted')),
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  deleted_at      INTEGER
);
CREATE TABLE IF NOT EXISTS note_sends (
  id      INTEGER PRIMARY KEY,
  note_id TEXT    NOT NULL,
  at      INTEGER NOT NULL,
  target  TEXT    NOT NULL,
  text    TEXT
);
CREATE INDEX IF NOT EXISTS matters_by_status ON matters(status, closed_at);
CREATE INDEX IF NOT EXISTS drafts_by_account ON drafts(account, updated_at);
CREATE INDEX IF NOT EXISTS drafts_by_time ON drafts(state, send_at);
CREATE INDEX IF NOT EXISTS messages_by_matter ON messages(matter_key);
CREATE INDEX IF NOT EXISTS messages_unread ON messages(source, unread);
CREATE INDEX IF NOT EXISTS notes_by_status ON notes(status, updated_at);
CREATE INDEX IF NOT EXISTS notes_by_series ON notes(series_id);
CREATE INDEX IF NOT EXISTS note_sends_by_note ON note_sends(note_id);
`

export type MatterStatus = 'open' | 'done' | 'dismissed'
export type ClosedBy = 'rule' | 'source' | 'user'

export interface Matter {
  id: number
  key: string
  source: string
  kind: string
  title: string
  note: string | null
  url: string | null
  status: MatterStatus
  /** Reason code for the current status (`merged`, `ci-failing`, `manual`, …). */
  reason: string | null
  closedBy: ClosedBy | null
  dueDay: string | null
  remindDay: string | null
  seriesId: number | null
  createdAt: number
  updatedAt: number
  closedAt: number | null
  /** Latest activity seen at the source. */
  activityAt: number | null
  /** When you last set the status by hand; the source cannot override it until newer activity arrives. */
  overrideAt: number | null
  /** Day you asked to be reminded again; off the to-do list until then. */
  snoozeUntil: string | null
  /** JSON of the rule's explanation (what / why / fix / link), bilingual. */
  explain: string | null
}

export interface NewMatter {
  key: string
  source: string
  kind: string
  title: string
  note?: string | null
  url?: string | null
  status: MatterStatus
  reason?: string | null
  closedBy?: ClosedBy | null
  dueDay?: string | null
  remindDay?: string | null
  seriesId?: number | null
  activityAt?: number | null
  explain?: string | null
}

export interface Message {
  id: string
  source: string
  matterKey: string
  subjectType: string | null
  /** Why the source sent it (GitHub's `reason`: author, mention, ci_activity…). */
  why: string | null
  repo: string | null
  title: string
  updatedAt: number
  unread: boolean
  verdictStatus: 'open' | 'done'
  verdictReason: string
  seenAt: number
  wouldMarkRead: boolean
  markedReadAt: number | null
}

export interface Series {
  id: number
  title: string
  category: Category
  firstDue: string
  repeat: Repeat
  every: number
  leadDays: number
  note: string | null
  /** Index of the next occurrence not yet turned into a matter. */
  nextK: number
  active: boolean
  createdAt: number
  stoppedAt: number | null
}

export interface NewSeries {
  title: string
  category: Category
  firstDue: string
  repeat: Repeat
  every: number
  leadDays: number
  note?: string | null
}

export interface RuleStats {
  reason: string
  fired: number
  corrected: number
}

/** A note: what you jotted down, plus what was worked out about it. */
export interface Note {
  /** `2026-11-15T09-14-22-a3f1` — created once, never renamed. */
  id: string
  /** Bumped on every write; the only basis for merging two tabs' copies. */
  rev: number
  /** Your words. Nothing rewritten by a model ever lands here. */
  text: string
  category: string
  /** Once `user`, nothing but you changes it again. */
  categorySource: 'rule' | 'model' | 'user'
  tags: string[]
  aiState: NoteAiState
  aiTitle: string | null
  aiPoints: string[]
  aiTodos: string[]
  aiDueHint: string | null
  /** Which prompt produced the AI half, so an old note can be told apart. */
  aiPromptRev: number
  /** The `rev` the AI half was written for; older than `rev` means "based on an earlier version". */
  aiBasedOnRev: number
  /** The day a reminder would fall on, when one was worked out. */
  dueDay: string | null
  /** The repeating thing this note became, if it did. */
  seriesId: number | null
  status: NoteStatus
  createdAt: number
  updatedAt: number
  deletedAt: number | null
}

export type NoteStatus = 'live' | 'archived' | 'deleted'
export type NoteAiState = 'pending' | 'running' | 'done' | 'failed' | 'skipped'

export type NotePatch = Partial<Omit<Note, 'id' | 'createdAt'>> & { rev?: number }

/** One delivery of a note into a chat, kept so the card can say where it went. */
export interface NoteSend {
  at: number
  /** `new-chat`, `current-chat` or `clipboard`. */
  target: string
  text: string | null
}

/** Note field → column, for the patch builder. */
const NOTE_COLUMNS: Record<keyof Omit<Note, never>, string> = {
  id: 'id',
  rev: 'rev',
  text: 'text',
  category: 'category',
  categorySource: 'category_source',
  tags: 'tags',
  aiState: 'ai_state',
  aiTitle: 'ai_title',
  aiPoints: 'ai_points',
  aiTodos: 'ai_todos',
  aiDueHint: 'ai_due_hint',
  aiPromptRev: 'ai_prompt_rev',
  aiBasedOnRev: 'ai_based_on_rev',
  dueDay: 'due_day',
  seriesId: 'series_id',
  status: 'status',
  createdAt: 'created_at',
  updatedAt: 'updated_at',
  deletedAt: 'deleted_at',
}

/** Lists are stored as JSON: a comma is part of a sentence, not a separator. */
const NOTE_JSON_FIELDS = new Set<keyof Note>(['tags', 'aiPoints', 'aiTodos'])

function noteValue(key: keyof Note, value: unknown): string | number | null {
  if (NOTE_JSON_FIELDS.has(key)) return JSON.stringify(value)
  if (typeof value === 'boolean') return value ? 1 : 0
  return value as string | number | null
}

/** A message being written: kept until it is sent or thrown away. */
export interface Draft {
  id: string
  account: number
  /** Bumped on every save; a save that names an older one is refused. */
  revision: number
  to: string
  cc: string
  bcc: string
  subject: string
  text: string
  html: string | null
  /** Attachment paths, as typed. */
  attachments: string[]
  /** The message this replies to or forwards, when it is one. */
  reply: { folder: string; uid: number; mode: 'reply' | 'reply-all' | 'forward' } | null
  /** `scheduled` means: a draft with `sendAt` set, waiting for the clock. */
  state: DraftState
  /** When a scheduled draft goes, in epoch milliseconds; null otherwise. */
  sendAt: number | null
  /** Why a scheduled send failed, in the user's words; cleared on the next try. */
  error: string | null
  createdAt: number
  updatedAt: number
  sentAt: number | null
}

/** Where a draft is in its life. */
export type DraftState = 'draft' | 'scheduled' | 'sending' | 'sent'

export interface NewDraft {
  id: string
  account: number
  to?: string
  cc?: string
  bcc?: string
  subject?: string
  text?: string
  html?: string | null
  attachments?: string[]
  reply?: Draft['reply']
}

/** What a draft update may change; `revision` must match the stored one. */
export interface DraftPatch {
  to?: string
  cc?: string
  bcc?: string
  subject?: string
  text?: string
  html?: string | null
  attachments?: string[]
  reply?: Draft['reply']
  state?: Draft['state']
  sendAt?: number | null
  error?: string | null
}

type Row = Record<string, unknown>

const str = (v: unknown) => (v === null || v === undefined ? null : String(v))
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v))

function toNote(row: Row): Note {
  return {
    id: String(row.id),
    rev: Number(row.rev),
    text: String(row.text),
    category: String(row.category),
    categorySource: row.category_source as Note['categorySource'],
    tags: jsonList(row.tags),
    aiState: row.ai_state as NoteAiState,
    aiTitle: str(row.ai_title),
    aiPoints: jsonList(row.ai_points),
    aiTodos: jsonList(row.ai_todos),
    aiDueHint: str(row.ai_due_hint),
    aiPromptRev: Number(row.ai_prompt_rev),
    aiBasedOnRev: Number(row.ai_based_on_rev),
    dueDay: str(row.due_day),
    seriesId: num(row.series_id),
    status: row.status as NoteStatus,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    deletedAt: num(row.deleted_at),
  }
}

function jsonList(value: unknown): string[] {
  if (typeof value !== 'string' || value === '') return []
  try {
    const parsed = JSON.parse(value) as unknown
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    // A hand-edited database row must not take the whole list down.
    return []
  }
}

function toMatter(row: Row): Matter {
  return {
    id: Number(row.id),
    key: String(row.key),
    source: String(row.source),
    kind: String(row.kind),
    title: String(row.title),
    note: str(row.note),
    url: str(row.url),
    status: row.status as MatterStatus,
    reason: str(row.reason),
    closedBy: str(row.closed_by) as ClosedBy | null,
    dueDay: str(row.due_day),
    remindDay: str(row.remind_day),
    seriesId: num(row.series_id),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    closedAt: num(row.closed_at),
    activityAt: num(row.activity_at),
    overrideAt: num(row.override_at),
    snoozeUntil: str(row.snooze_until),
    explain: str(row.explain),
  }
}

function toMessage(row: Row): Message {
  return {
    id: String(row.id),
    source: String(row.source),
    matterKey: String(row.matter_key),
    subjectType: str(row.subject_type),
    why: str(row.why),
    repo: str(row.repo),
    title: String(row.title),
    updatedAt: Number(row.updated_at),
    unread: Number(row.unread) === 1,
    verdictStatus: row.verdict_status as 'open' | 'done',
    verdictReason: String(row.verdict_reason),
    seenAt: Number(row.seen_at),
    wouldMarkRead: Number(row.would_mark_read) === 1,
    markedReadAt: num(row.marked_read_at),
  }
}

function toSeries(row: Row): Series {
  return {
    id: Number(row.id),
    title: String(row.title),
    category: row.category as Category,
    firstDue: String(row.first_due),
    repeat: row.repeat as Repeat,
    every: Number(row.every),
    leadDays: Number(row.lead_days),
    note: str(row.note),
    nextK: Number(row.next_k),
    active: Number(row.active) === 1,
    createdAt: Number(row.created_at),
    stoppedAt: num(row.stopped_at),
  }
}

function toDraft(row: Row): Draft {
  let attachments: string[] = []
  try {
    const parsed = JSON.parse(String(row.attachments ?? '[]')) as unknown
    if (Array.isArray(parsed)) attachments = parsed.filter((v): v is string => typeof v === 'string')
  } catch {
    attachments = []
  }
  let reply: Draft['reply'] = null
  if (row.reply !== null && row.reply !== undefined) {
    try {
      reply = JSON.parse(String(row.reply)) as Draft['reply']
    } catch {
      reply = null
    }
  }
  return {
    id: String(row.id),
    account: Number(row.account),
    revision: Number(row.revision),
    to: String(row.to_addr ?? ''),
    cc: String(row.cc_addr ?? ''),
    bcc: String(row.bcc_addr ?? ''),
    subject: String(row.subject ?? ''),
    text: String(row.text ?? ''),
    html: str(row.html),
    attachments,
    reply,
    state: (row.state ?? 'draft') as Draft['state'],
    sendAt: num(row.send_at),
    error: str(row.error),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    sentAt: num(row.sent_at),
  }
}

/** Columns a matter update may touch. */
export type MatterPatch = Partial<Pick<Matter,
  'title' | 'note' | 'url' | 'status' | 'reason' | 'closedBy' | 'closedAt' | 'activityAt' | 'overrideAt' | 'kind' | 'snoozeUntil' | 'explain'>>

const PATCH_COLUMNS: Record<keyof MatterPatch, string> = {
  title: 'title',
  note: 'note',
  url: 'url',
  status: 'status',
  reason: 'reason',
  closedBy: 'closed_by',
  closedAt: 'closed_at',
  activityAt: 'activity_at',
  overrideAt: 'override_at',
  kind: 'kind',
  snoozeUntil: 'snooze_until',
  explain: 'explain',
}

export class MishuStore {
  readonly path: string
  private readonly db: DatabaseSync
  /** How many `transaction()` calls are open; see the note there. */
  private depth = 0

  private constructor(path: string, db: DatabaseSync) {
    this.path = path
    this.db = db
  }

  /** Open (creating if needed) the notebook at `path`; `:memory:` for tests. */
  static open(path: string): MishuStore {
    // Owner-only on POSIX (ignored on Windows): the notebook says what you are dealing with.
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    const db = new DatabaseSync(path)
    db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;')
    const version = Number((db.prepare('PRAGMA user_version').get() as Row).user_version)
    if (version > SCHEMA_VERSION) {
      db.close()
      throw new Error(`dsh-mishu: ${path} has schema ${version}, this build only knows ${SCHEMA_VERSION}`)
    }
    db.exec(SCHEMA)
    // v1 → v2: matters gained snooze_until; v2 → v3: explain; v3 → v4: drafts
    // (a new table, so `CREATE TABLE IF NOT EXISTS` above was the whole migration);
    // v4 → v5: drafts gained send_at (scheduled mail) and error (why a scheduled
    // send failed, so the panel can say it instead of retrying silently).
    const columns = (db.prepare('PRAGMA table_info(matters)').all() as Row[]).map(c => String(c.name))
    if (!columns.includes('snooze_until')) db.exec('ALTER TABLE matters ADD COLUMN snooze_until TEXT')
    if (!columns.includes('explain')) db.exec('ALTER TABLE matters ADD COLUMN explain TEXT')
    const draftColumns = (db.prepare('PRAGMA table_info(drafts)').all() as Row[]).map(c => String(c.name))
    if (!draftColumns.includes('send_at')) db.exec('ALTER TABLE drafts ADD COLUMN send_at INTEGER')
    if (!draftColumns.includes('error')) db.exec('ALTER TABLE drafts ADD COLUMN error TEXT')
    db.exec('CREATE INDEX IF NOT EXISTS drafts_by_time ON drafts(state, send_at)')
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
    return new MishuStore(path, db)
  }

  close(): void {
    if (this.db.isOpen) this.db.close()
  }

  /**
   * Run `fn` in one transaction. Nested calls join the outer one instead of
   * starting a second: several of the operations here are "make a reminder and
   * link the note to it", and SQLite refuses a `BEGIN` inside a `BEGIN`. An
   * inner failure therefore rolls the whole outer unit back, which is what
   * those callers want — a half-written link is worse than a retry.
   */
  transaction<T>(fn: () => T): T {
    if (this.depth > 0) return fn()
    this.db.exec('BEGIN')
    this.depth += 1
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    } finally {
      this.depth -= 1
    }
  }

  // ── matters ─────────────────────────────────────────────

  matterByKey(key: string): Matter | undefined {
    const row = this.db.prepare('SELECT * FROM matters WHERE key = ?').get(key) as Row | undefined
    return row === undefined ? undefined : toMatter(row)
  }

  matterById(id: number): Matter | undefined {
    const row = this.db.prepare('SELECT * FROM matters WHERE id = ?').get(id) as Row | undefined
    return row === undefined ? undefined : toMatter(row)
  }

  insertMatter(m: NewMatter, now: number): Matter {
    const closed = m.status !== 'open'
    const result = this.db.prepare(`
      INSERT INTO matters (key, source, kind, title, note, url, status, reason, closed_by, due_day, remind_day,
        series_id, created_at, updated_at, closed_at, activity_at, explain)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      m.key, m.source, m.kind, m.title, m.note ?? null, m.url ?? null, m.status, m.reason ?? null,
      closed ? (m.closedBy ?? 'rule') : null, m.dueDay ?? null, m.remindDay ?? null, m.seriesId ?? null,
      now, now, closed ? now : null, m.activityAt ?? null, m.explain ?? null,
    )
    return this.matterById(Number(result.lastInsertRowid))!
  }

  updateMatter(id: number, patch: MatterPatch, now: number): Matter {
    const entries = Object.entries(patch).filter(([, v]) => v !== undefined) as Array<[keyof MatterPatch, unknown]>
    if (entries.length > 0) {
      const sets = entries.map(([k]) => `${PATCH_COLUMNS[k]} = ?`).join(', ')
      this.db.prepare(`UPDATE matters SET ${sets}, updated_at = ? WHERE id = ?`)
        .run(...entries.map(([, v]) => v as string | number | null), now, id)
    }
    return this.matterById(id)!
  }

  openMatters(): Matter[] {
    return (this.db.prepare("SELECT * FROM matters WHERE status = 'open' ORDER BY id").all() as Row[]).map(toMatter)
  }

  /** Matters closed (by any party) at or after `since`, newest first. */
  closedSince(since: number): Matter[] {
    return (this.db.prepare("SELECT * FROM matters WHERE status != 'open' AND closed_at >= ? ORDER BY closed_at DESC, id DESC")
      .all(since) as Row[]).map(toMatter)
  }

  /** Every matter, open or closed: the review counts across all of them. */
  allMatters(): Matter[] {
    return (this.db.prepare('SELECT * FROM matters ORDER BY id').all() as Row[]).map(toMatter)
  }

  mattersOfSource(source: string): Matter[] {
    return (this.db.prepare('SELECT * FROM matters WHERE source = ? ORDER BY id').all(source) as Row[]).map(toMatter)
  }

  // ── messages ────────────────────────────────────────────

  messageById(id: string): Message | undefined {
    const row = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Row | undefined
    return row === undefined ? undefined : toMessage(row)
  }

  upsertMessage(m: Omit<Message, 'wouldMarkRead' | 'markedReadAt'>): void {
    this.db.prepare(`
      INSERT INTO messages (id, source, matter_key, subject_type, why, repo, title, updated_at, unread,
        verdict_status, verdict_reason, seen_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET matter_key = excluded.matter_key, subject_type = excluded.subject_type,
        why = excluded.why, repo = excluded.repo, title = excluded.title, updated_at = excluded.updated_at,
        unread = excluded.unread, verdict_status = excluded.verdict_status, verdict_reason = excluded.verdict_reason,
        seen_at = excluded.seen_at`,
    ).run(
      m.id, m.source, m.matterKey, m.subjectType, m.why, m.repo, m.title, m.updatedAt, m.unread ? 1 : 0,
      m.verdictStatus, m.verdictReason, m.seenAt,
    )
  }

  unreadMessages(source: string): Message[] {
    return (this.db.prepare('SELECT * FROM messages WHERE source = ? AND unread = 1 ORDER BY updated_at DESC').all(source) as Row[])
      .map(toMessage)
  }

  messagesOfMatter(key: string): Message[] {
    return (this.db.prepare('SELECT * FROM messages WHERE matter_key = ? ORDER BY updated_at DESC').all(key) as Row[]).map(toMessage)
  }

  setMessageUnread(id: string, unread: boolean): void {
    this.db.prepare('UPDATE messages SET unread = ? WHERE id = ?').run(unread ? 1 : 0, id)
  }

  setWouldMarkRead(id: string, would: boolean): void {
    this.db.prepare('UPDATE messages SET would_mark_read = ? WHERE id = ?').run(would ? 1 : 0, id)
  }

  setMarkedRead(id: string, at: number): void {
    this.db.prepare('UPDATE messages SET marked_read_at = ?, unread = 0, would_mark_read = 0 WHERE id = ?').run(at, id)
  }

  /** Unread messages the shadow run says it would mark read. */
  wouldMarkReadCount(source: string): number {
    return Number((this.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE source = ? AND unread = 1 AND would_mark_read = 1')
      .get(source) as Row).n)
  }

  // ── drafts ──────────────────────────────────────────────

  draftById(id: string): Draft | undefined {
    const row = this.db.prepare('SELECT * FROM drafts WHERE id = ?').get(id) as Row | undefined
    return row === undefined ? undefined : toDraft(row)
  }

  /**
   * Drafts of one account, newest first. Sent rows are left out: they are the
   * record of what left, not something still waiting in the drawer, and a
   * sent draft cannot be sent again. Pass `state` to look at one kind alone.
   */
  drafts(account: number, state?: Draft['state']): Draft[] {
    const rows = (state === undefined
      ? this.db.prepare("SELECT * FROM drafts WHERE account = ? AND state <> 'sent' ORDER BY updated_at DESC").all(account)
      : this.db.prepare('SELECT * FROM drafts WHERE account = ? AND state = ? ORDER BY updated_at DESC').all(account, state)) as Row[]
    return rows.map(toDraft)
  }

  insertDraft(d: NewDraft, now: number): Draft {
    this.db.prepare(`
      INSERT INTO drafts (id, account, revision, to_addr, cc_addr, bcc_addr, subject, text, html, attachments, reply, state, created_at, updated_at)
      VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)`,
    ).run(
      d.id, d.account, d.to ?? '', d.cc ?? '', d.bcc ?? '', d.subject ?? '', d.text ?? '', d.html ?? null,
      JSON.stringify(d.attachments ?? []), d.reply === undefined || d.reply === null ? null : JSON.stringify(d.reply), now, now,
    )
    return this.draftById(d.id)!
  }

  /**
   * Change a draft, if it is still at `revision`. Returns undefined when the
   * draft moved on (another window saved it) or is gone, so a stale editor
   * cannot overwrite a newer draft.
   */
  updateDraft(id: string, revision: number, patch: DraftPatch, now: number): Draft | undefined {
    const entries = Object.entries(patch).filter(([, v]) => v !== undefined) as Array<[keyof DraftPatch, unknown]>
    const columns: Record<keyof DraftPatch, string> = {
      to: 'to_addr', cc: 'cc_addr', bcc: 'bcc_addr', subject: 'subject', text: 'text',
      html: 'html', attachments: 'attachments', reply: 'reply', state: 'state',
      sendAt: 'send_at', error: 'error',
    }
    const sets = entries.map(([k]) => `${columns[k]} = ?`)
    const values = entries.map(([k, v]) => (k === 'attachments' ? JSON.stringify(v) : k === 'reply' ? (v === null ? null : JSON.stringify(v)) : v) as string | number | null)
    const result = this.db.prepare(`UPDATE drafts SET ${sets.length === 0 ? 'revision = revision' : `${sets.join(', ')},`} revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ?`)
      .run(...values, now, id, revision)
    return Number(result.changes) === 0 ? undefined : this.draftById(id)
  }

  deleteDraft(id: string): void {
    this.db.prepare('DELETE FROM drafts WHERE id = ?').run(id)
  }

  /** Scheduled drafts across every account whose time has come, oldest first. */
  dueDrafts(now: number): Draft[] {
    const rows = this.db.prepare(
      "SELECT * FROM drafts WHERE state = 'scheduled' AND send_at IS NOT NULL AND send_at <= ? ORDER BY send_at ASC",
    ).all(now) as Row[]
    return rows.map(toDraft)
  }

  /** Mark a draft sent and stamp it; the row is kept so a late click does not re-send. */
  markDraftSent(id: string, now: number): void {
    this.db.prepare("UPDATE drafts SET state = 'sent', sent_at = ?, updated_at = ?, revision = revision + 1 WHERE id = ?").run(now, now, id)
  }

  // ── series ──────────────────────────────────────────────

  insertSeries(s: NewSeries, now: number): Series {
    const result = this.db.prepare(`
      INSERT INTO series (title, category, first_due, repeat, every, lead_days, note, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(s.title, s.category, s.firstDue, s.repeat, s.every, s.leadDays, s.note ?? null, now)
    return this.seriesById(Number(result.lastInsertRowid))!
  }

  seriesById(id: number): Series | undefined {
    const row = this.db.prepare('SELECT * FROM series WHERE id = ?').get(id) as Row | undefined
    return row === undefined ? undefined : toSeries(row)
  }

  activeSeries(): Series[] {
    return (this.db.prepare('SELECT * FROM series WHERE active = 1 ORDER BY id').all() as Row[]).map(toSeries)
  }

  advanceSeries(id: number, nextK: number, active: boolean, now: number): void {
    this.db.prepare('UPDATE series SET next_k = ?, active = ?, stopped_at = CASE WHEN ? = 0 THEN ? ELSE stopped_at END WHERE id = ?')
      .run(nextK, active ? 1 : 0, active ? 1 : 0, now, id)
  }

  // ── notes ───────────────────────────────────────────────

  /** How many notes sit in each of the three lists, for the tab's own labels. */
  noteCounts(): { live: number; archived: number; deleted: number } {
    const rows = this.db.prepare('SELECT status, COUNT(*) AS n FROM notes GROUP BY status').all() as Row[]
    const out = { live: 0, archived: 0, deleted: 0 }
    for (const row of rows) {
      const status = String(row.status)
      if (status === 'live' || status === 'archived' || status === 'deleted') out[status] = Number(row.n)
    }
    return out
  }

  noteById(id: string): Note | undefined {
    const row = this.db.prepare('SELECT * FROM notes WHERE id = ?').get(id) as Row | undefined
    return row === undefined ? undefined : toNote(row)
  }

  /**
   * Notes for the list, newest first. `trash` and `archived` are the two
   * independent dimensions a note has; both default to "not that one".
   */
  notes(options: { trash?: boolean; archived?: boolean; limit?: number } = {}): Note[] {
    const status = options.trash === true ? 'deleted' : options.archived === true ? 'archived' : 'live'
    const limit = options.limit !== undefined && options.limit > 0 ? options.limit : 500
    return (this.db.prepare('SELECT * FROM notes WHERE status = ? ORDER BY updated_at DESC, id DESC LIMIT ?')
      .all(status, limit) as Row[]).map(toNote)
  }

  /** Every note not deleted — the pool similarity is computed against. */
  liveNotes(limit = 2000): Note[] {
    return (this.db.prepare("SELECT * FROM notes WHERE status != 'deleted' ORDER BY updated_at DESC LIMIT ?")
      .all(limit) as Row[]).map(toNote)
  }

  insertNote(note: Note, now: number): Note {
    this.db.prepare(`
      INSERT INTO notes (id, rev, text, category, category_source, tags, ai_state, ai_title, ai_points, ai_todos,
        ai_due_hint, ai_prompt_rev, ai_based_on_rev, due_day, series_id, status, created_at, updated_at, deleted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      note.id, note.rev, note.text, note.category, note.categorySource, JSON.stringify(note.tags), note.aiState,
      note.aiTitle, JSON.stringify(note.aiPoints), JSON.stringify(note.aiTodos), note.aiDueHint,
      note.aiPromptRev, note.aiBasedOnRev, note.dueDay, note.seriesId, note.status,
      note.createdAt, now, note.status === 'deleted' ? now : null,
    )
    return this.noteById(note.id)!
  }

  /**
   * Write a note back. `rev` goes up by one unless the caller already set it;
   * a caller that names an older `rev` than the one on disk is refused rather
   * than allowed to overwrite whatever the other tab wrote.
   */
  updateNote(id: string, patch: NotePatch, now: number, expectedRev?: number): Note | undefined {
    const current = this.noteById(id)
    if (current === undefined) return undefined
    if (expectedRev !== undefined && current.rev !== expectedRev) return undefined
    const sets: string[] = []
    const values: Array<string | number | null> = []
    for (const [key, value] of Object.entries(patch) as Array<[keyof NotePatch, unknown]>) {
      if (value === undefined) continue
      sets.push(`${NOTE_COLUMNS[key]} = ?`)
      values.push(noteValue(key, value))
    }
    if (sets.length === 0) return current
    const rev = patch.rev ?? current.rev + 1
    this.db.prepare(`UPDATE notes SET ${[...sets, 'rev = ?', 'updated_at = ?'].join(', ')} WHERE id = ?`)
      .run(...values, rev, now, id)
    return this.noteById(id)
  }

  deleteNotePermanently(id: string): void {
    this.db.prepare('DELETE FROM notes WHERE id = ?').run(id)
    this.db.prepare('DELETE FROM note_sends WHERE note_id = ?').run(id)
  }

  insertNoteSend(noteId: string, at: number, target: string, text: string): void {
    this.db.prepare('INSERT INTO note_sends (note_id, at, target, text) VALUES (?, ?, ?, ?)').run(noteId, at, target, text)
  }

  noteSends(noteId: string): NoteSend[] {
    return (this.db.prepare('SELECT * FROM note_sends WHERE note_id = ? ORDER BY at DESC').all(noteId) as Row[])
      .map(row => ({ at: Number(row.at), target: String(row.target), text: str(row.text) }))
  }

  /** Free-text search over the original text, the title, the tags and the category. */
  searchNotes(query: string, options: { limit?: number; includeDeleted?: boolean } = {}): Note[] {
    const limit = options.limit !== undefined && options.limit > 0 ? options.limit : 50
    // `instr` rather than LIKE: a note may contain % or _ and those must match
    // themselves, not act as wildcards. FTS5 is deliberately not used — its
    // default tokenizer treats a whole Chinese sentence as one token, so 护照
    // would not find 护照到期.
    const sql = `SELECT * FROM notes
      WHERE (? = 1 OR status != 'deleted')
        AND (instr(lower(text), lower(?)) > 0 OR instr(lower(coalesce(ai_title, '')), lower(?)) > 0
             OR instr(lower(tags), lower(?)) > 0 OR instr(lower(category), lower(?)) > 0)
      ORDER BY updated_at DESC, id DESC LIMIT ?`
    return (this.db.prepare(sql).all(
      options.includeDeleted === true ? 1 : 0, query, query, query, query, limit,
    ) as Row[]).map(toNote)
  }

  // ── kv, log, rule stats ─────────────────────────────────

  get<T>(key: string): T | undefined {
    const row = this.db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as Row | undefined
    return row === undefined ? undefined : JSON.parse(String(row.value)) as T
  }

  set(key: string, value: unknown): void {
    this.db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, JSON.stringify(value))
  }

  unset(key: string): void {
    this.db.prepare('DELETE FROM kv WHERE key = ?').run(key)
  }

  log(at: number, type: string, data?: unknown): void {
    this.db.prepare('INSERT INTO log (at, type, data) VALUES (?, ?, ?)').run(at, type, data === undefined ? null : JSON.stringify(data))
  }

  logSince(since: number, type?: string): Array<{ at: number; type: string; data: unknown }> {
    const rows = (type === undefined
      ? this.db.prepare('SELECT * FROM log WHERE at >= ? ORDER BY id').all(since)
      : this.db.prepare('SELECT * FROM log WHERE at >= ? AND type = ? ORDER BY id').all(since, type)) as Row[]
    return rows.map(row => ({ at: Number(row.at), type: String(row.type), data: row.data === null ? undefined : JSON.parse(String(row.data)) }))
  }

  bumpRule(reason: string, field: 'fired' | 'corrected'): void {
    this.db.prepare(`INSERT INTO rule_stats (reason, ${field}) VALUES (?, 1)
      ON CONFLICT(reason) DO UPDATE SET ${field} = ${field} + 1`).run(reason)
  }

  ruleStats(): RuleStats[] {
    return (this.db.prepare('SELECT * FROM rule_stats ORDER BY reason').all() as Row[])
      .map(row => ({ reason: String(row.reason), fired: Number(row.fired), corrected: Number(row.corrected) }))
  }
}
