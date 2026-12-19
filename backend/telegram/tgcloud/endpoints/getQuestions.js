/* getQuestions - the Telegram-only question feed (8 per page).
   Called by the Mini App (tg.html) with Telegram.WebApp.Serverless.call.
   The platform rejects any call without valid initData (401) BEFORE this
   code runs and endpoints can ONLY be called from this bot's Mini App by a
   Telegram user - there is no public URL to protect and no login to build.
   The explicit guard below stays as defense in depth.

   Question counts are admin-only: `total` and `pages` are included ONLY for
   ADMIN_ID. Everyone else gets `hasMore` (derived by over-fetching one row),
   so pagination still works without revealing the size of the bank - the
   COUNT(*) query is skipped entirely for non-admins.

   Input:  { exam: 'JEE Main' | 'JEE Advanced' | 'NEET', page?: 1, subject?: '' }
   Output: { ok, exam, subject, page, limit: 8, questions: [...], hasMore }
           + { total, pages } when the caller is the admin. Each question also
           carries server-computed grading capability (never a client grade).

   Normal feeds use one Turso pipeline round trip; an out-of-range admin page
   is fetched again after clamping so its SQL OFFSET matches the returned page.
   Profile creation is best-effort so a rolling schema deployment does not take
   down question browsing. Page size is fixed server-side. */

import { EndpointError } from 'sdk';
import { configured, pipeline, q } from '../lib/turso.js';
import { isAdmin } from '../lib/turso-config.js';
import { ensureTelegramProfileBestEffort, requireTelegramUser } from '../lib/users.js';
import { gradingCapability, withQuestionType } from '../lib/answers.js';

const PAGE_SIZE = 8;
const EXAMS = ['JEE Main', 'JEE Advanced', 'NEET'];

const BASE_SQL =
  'SELECT q.uid, q.exam, q.year, q.paper_id, p.title, q.subject, q.number, q.chapter, q.type, q.difficulty, q.data ' +
  'FROM questions q LEFT JOIN papers p ON p.exam = q.exam AND p.paper_id = q.paper_id';

function safeParse(text) {
  try { return JSON.parse(text); } catch (e) { return null; }
}

function toQuestion(r) {
  const data = withQuestionType(safeParse(r[10]), r[8]);
  return {
    uid: r[0], exam: r[1], year: r[2], paper_id: r[3], paper_title: r[4],
    subject: r[5], number: r[6], chapter: r[7], type: r[8], difficulty: r[9],
    data,
    grading: data ? gradingCapability(data) : { mode: 'self', answerType: 'self', answerInferred: false }
  };
}

export default async function (input, ctx) {
  const { user: tgUser, chat } = requireTelegramUser(ctx);
  if (!configured()) {
    throw new EndpointError('Database not configured on the bot backend yet.', { code: 'DB_NOT_CONFIGURED' });
  }

  const exam = input && EXAMS.indexOf(input.exam) >= 0 ? input.exam : EXAMS[0];
  const subject = input && typeof input.subject === 'string' ? input.subject : '';
  const page = Math.max(1, Math.floor(Number(input && input.page) || 1));
  const admin = isAdmin(tgUser);

  const where = subject ? ' WHERE q.exam = ? AND q.subject = ?' : ' WHERE q.exam = ?';
  const whereArgs = subject ? [exam, subject] : [exam];
  // Over-fetch by one row for non-admins so `hasMore` needs no COUNT(*).
  const fetchLimit = admin ? PAGE_SIZE : PAGE_SIZE + 1;
  const selectPage = pageNumber => q(
    BASE_SQL + where + ' ORDER BY q.paper_id, CAST(q.number AS INTEGER), q.uid LIMIT ? OFFSET ?',
    whereArgs.concat([fetchLimit, (pageNumber - 1) * PAGE_SIZE])
  );

  await ensureTelegramProfileBestEffort(tgUser, chat);

  if (!admin) {
    const [rowsRes] = await pipeline([selectPage(page)]);
    const questions = rowsRes.rows.slice(0, PAGE_SIZE).map(toQuestion).filter(row => row.data);
    return {
      ok: true, exam, subject,
      page, limit: PAGE_SIZE,
      hasMore: rowsRes.rows.length > PAGE_SIZE,
      questions
    };
  }

  // Admin: same feed plus the counts for the dashboard-style pager.
  const [countRes, initialRowsRes] = await pipeline([
    q('SELECT COUNT(*) FROM questions q' + where, whereArgs),
    selectPage(page)
  ]);
  const total = Number(countRes.rows[0] && countRes.rows[0][0]) || 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const safePage = Math.min(page, pages);
  const rowsRes = safePage === page
    ? initialRowsRes
    : (await pipeline([selectPage(safePage)]))[0];
  const questions = rowsRes.rows.slice(0, PAGE_SIZE).map(toQuestion).filter(row => row.data);
  return {
    ok: true, exam, subject,
    page: safePage, pages, total, limit: PAGE_SIZE,
    hasMore: safePage < pages,
    questions
  };
}
