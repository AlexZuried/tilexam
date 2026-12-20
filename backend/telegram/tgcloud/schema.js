/* Telegram Serverless built-in SQLite schema.
 *
 * Questions remain in Turso. This database is the canonical store for Telegram
 * profiles and progress. Review/apply additive changes with the approved
 * migration workflow and verify the local schema before a targeted code push;
 * pushing code never migrates the database.
 *
 * There are deliberately no foreign keys: Serverless runs with foreign keys
 * disabled.  Endpoints enforce the accountId relationship in application code.
 */

import { table, text, integer, boolean, json, real, index, sql } from 'sdk/db';

/* Generic key/value table for bot-local settings. */
export const appMeta = table('app_meta', {
  key: text('key').primaryKey(),
  value: text('value')
});

/* Private identity columns (tgId/chatId) must never be returned by an
 * endpoint.  accountId is a non-sequential numeric public identifier; the
 * separate memberNumber is reserved for top-admin approval. */
export const telegramProfiles = table('telegram_profiles', {
  accountId: integer('account_id').primaryKey(),
  tgId: text('tg_id').notNull().unique(),
  chatId: text('chat_id'),
  username: text('username').notNull().default(''),
  displayName: text('display_name').notNull(),
  role: text('role').notNull().default('student'),

  /* Reserved for the controlled, top-admin-approved member-number workflow
   * described in ideas.md.  It is independent of the automatic accountId. */
  memberNumber: text('member_number').unique(),
  memberNumberStatus: text('member_number_status').notNull().default('none'),
  memberNumberRequestedAt: integer('member_number_requested_at'),
  memberNumberReviewedAt: integer('member_number_reviewed_at'),
  memberNumberReviewedBy: text('member_number_reviewed_by'),

  xp: integer('xp').notNull().default(0),
  level: integer('level').notNull().default(1),
  attemptCount: integer('attempt_count').notNull().default(0),
  correctCount: integer('correct_count').notNull().default(0),
  currentStreak: integer('current_streak').notNull().default(0),
  longestStreak: integer('longest_streak').notNull().default(0),
  lastActiveDay: text('last_active_day'),

  createdAt: integer('created_at').notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at').notNull().default(sql`(unixepoch())`),
  lastSeenAt: integer('last_seen_at').notNull().default(sql`(unixepoch())`)
}, t => ({
  tgIdIdx: index('idx_telegram_profiles_tg_id').on(t.tgId),
  memberNumberIdx: index('idx_telegram_profiles_member_number').on(t.memberNumber),
  createdAtIdx: index('idx_telegram_profiles_created_at').on(t.createdAt)
}));

/* Resumable chapter/paper selections. The browser cache is used first for a
 * fast restart; these rows are the fallback when that cache is cleared. Answer
 * grades and XP remain in telegram_attempts/telegram_profiles, never here. */
export const telegramSessions = table('telegram_sessions', {
  id: text('id').primaryKey(),
  accountId: integer('account_id').notNull(),
  mode: text('mode').notNull(),
  exam: text('exam').notNull(),
  subject: text('subject').notNull().default(''),
  chapter: text('chapter').notNull().default(''),
  paperId: text('paper_id').notNull().default(''),
  year: text('year').notNull().default(''),
  type: text('type').notNull().default(''),
  questionType: text('question_type').notNull().default(''),
  position: integer('position').notNull().default(0),
  pageSize: integer('page_size').notNull().default(10),
  createdAt: integer('created_at').notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at').notNull().default(sql`(unixepoch())`)
}, t => ({
  accountUpdatedIdx: index('idx_telegram_sessions_account_updated').on(t.accountId, t.updatedAt)
}));

/* One row per submitted answer. The client supplies a random attemptId so
 * retries are idempotent; correctness, marking, score, and XP are calculated
 * by the backend. marks/score are nullable for pre-normalized historical rows.
 * Legacy projections and writes omit them until the reviewed additive migration;
 * normalized replay/restoration includes them only after that migration. */
export const telegramAttempts = table('telegram_attempts', {
  id: text('id').primaryKey(),
  accountId: integer('account_id').notNull(),
  questionUid: text('question_uid').notNull(),
  answer: json('answer').notNull(),
  correct: boolean('correct').notNull(),
  gradingMode: text('grading_mode').notNull().default('server'),
  /* Snapshot the key used for this attempt; later corpus edits must not
   * rewrite the meaning of an idempotent retry or an old progress row. */
  correctLabels: json('correct_labels'),
  answerInferred: boolean('answer_inferred'),
  answerText: text('answer_text'),
  xpAwarded: integer('xp_awarded').notNull().default(0),
  marks: json('marks'),
  score: real('score'),
  mode: text('mode').notNull().default('practice'),
  createdAt: integer('created_at').notNull().default(sql`(unixepoch())`)
}, t => ({
  accountCreatedIdx: index('idx_telegram_attempts_account_created').on(t.accountId, t.createdAt),
  questionIdx: index('idx_telegram_attempts_question').on(t.questionUid)
}));
