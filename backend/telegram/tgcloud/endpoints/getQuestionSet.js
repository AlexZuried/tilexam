/* Newest-first chapter/paper question sets with selectable 1–10 page sizes.
 * Normalized storage and legacy paper sets: one Turso round trip per page.
 * Legacy chapter sets need a metadata pass plus one payload pass because the
 * old schema has no parsed paper date/shift columns. `readRoundTrips` makes
 * that compatibility cost visible instead of claiming a universal one-read. */

import { EndpointError } from 'sdk';
import { configured, pipeline, q } from '../lib/turso.js';
import { requireTelegramUser } from '../lib/users.js';
import { normalizedStorage, parseQuestionPayload } from '../lib/question-store.js';
import { gradingCapability, withQuestionType } from '../lib/answers.js';
import {
  chapterKey, chapterName, comparePapersNewest, compareQuestionsNewest,
  normalizeSelection, paperKind, paperShift, paperView
} from '../lib/catalog.js';

const COLUMNS = 'q.uid, q.exam, q.year, q.paper_id, p.title, p.date, ' +
  'p.date_ts, p.shift, p.shift_rank, p.paper_type, q.subject, q.number, ' +
  'q.chapter_key, c.chapter_name, c.unit, q.type, q.difficulty, q.payload';
const LEGACY_COLUMNS = 'q.uid, q.exam, q.year, q.paper_id, p.title, p.date, ' +
  'NULL, \'\', 0, \'\', q.subject, q.number, q.chapter, \'\', \'\', q.type, q.difficulty, q.data';
const NORMALIZED_JOIN = ' FROM catalog_questions q JOIN catalog_papers p ON p.exam = q.exam AND p.paper_id = q.paper_id ' +
  'LEFT JOIN catalog_chapters c ON c.exam = q.exam AND c.subject = q.subject AND c.chapter_key = q.chapter_key';
const LEGACY_JOIN = ' FROM questions q LEFT JOIN papers p ON p.exam = q.exam AND p.paper_id = q.paper_id';
/* SQLite CAST accepts the same numeric prefix as parseFloat for corpus values,
 * but maps blank/malformed text to zero and overflow to Infinity. Detect a
 * numeric prefix and finite value so this expression matches questionNumber:
 * numeric values ascending, then blank/malformed/overflow values by UID. */
const LEGACY_NUMBER_TEXT = "TRIM(q.number, ' ' || char(9) || char(10) || char(11) || char(12) || char(13))";
const LEGACY_NUMBER_PREFIX = '(' + [
  '[0-9]*', '+[0-9]*', '-[0-9]*', '.[0-9]*', '+.[0-9]*', '-.[0-9]*'
].map(pattern => LEGACY_NUMBER_TEXT + " GLOB '" + pattern + "'").join(' OR ') + ')';
const LEGACY_NUMBER_SORT = 'CASE WHEN ' + LEGACY_NUMBER_PREFIX +
  ' AND ABS(CAST(' + LEGACY_NUMBER_TEXT + ' AS REAL)) < 1e999 THEN CAST(' +
  LEGACY_NUMBER_TEXT + ' AS REAL) ELSE 9007199254740991 END';

function toQuestion(row, normalized) {
  const data = parseQuestionPayload(row[17], row[15]);
  if (!data) return null;
  const paper = paperView({
    exam: row[1], year: row[2], paper_id: row[3], title: row[4], date: row[5],
    date_ts: row[6], shift: row[7], shift_rank: row[8], paper_type: row[9]
  });
  const key = chapterKey(row[12] || 'general');
  return {
    uid: row[0], exam: row[1], year: String(row[2]), paper_id: row[3],
    paper_title: row[4] || row[3], paper_date: row[5] || '', date_ts: paper.dateTs,
    shift: paper.shift, paper_type: paper.type,
    subject: row[10], number: row[11], chapter: key,
    chapter_name: row[13] || chapterName(key), unit: row[14] || 'General',
    type: row[15] || data.type || 'mcq', difficulty: row[16] || 'Moderate',
    data: withQuestionType(data, row[15]), storage: normalized ? 'slim' : 'legacy',
    grading: gradingCapability(data)
  };
}

function normalizedStatement(selection, normalized) {
  const where = ['q.exam = ?'];
  const args = [selection.exam];
  if (selection.mode === 'chapter') {
    where.push('q.subject = ?', 'q.chapter_key = ?');
    args.push(selection.subject, selection.chapter);
  } else {
    where.push('q.paper_id = ?');
    args.push(selection.paperId);
    if (selection.subject) { where.push('q.subject = ?'); args.push(selection.subject); }
  }
  if (selection.year) { where.push('q.year = ?'); args.push(selection.year); }
  if (selection.type) { where.push('p.paper_type = ?'); args.push(selection.type); }
  if (selection.questionType) { where.push('q.type = ?'); args.push(selection.questionType); }
  const order = selection.mode === 'chapter'
    ? 'p.date_ts DESC, p.shift_rank DESC, CAST(p.year AS INTEGER) DESC, p.paper_id DESC, q.number_sort, q.uid'
    : 'q.subject, q.number_sort, q.uid';
  const offset = (selection.page - 1) * selection.limit;
  args.push(selection.limit + 1, offset);
  return q('SELECT ' + COLUMNS + NORMALIZED_JOIN + ' WHERE ' + where.join(' AND ') +
    ' ORDER BY ' + order + ' LIMIT ? OFFSET ?', args);
}

function legacyPaperStatement(selection) {
  const where = ['q.exam = ?', 'q.paper_id = ?'];
  const args = [selection.exam, selection.paperId];
  if (selection.subject) { where.push('q.subject = ?'); args.push(selection.subject); }
  if (selection.year) { where.push('q.year = ?'); args.push(selection.year); }
  if (selection.questionType) { where.push('q.type = ?'); args.push(selection.questionType); }
  // paper_type is derived from title/id in the compatibility path. Fetch the
  // small paper when that filter is present, then apply it in memory.
  const filtered = !!selection.type;
  const order = 'q.subject, ' + LEGACY_NUMBER_SORT + ', q.uid';
  if (!filtered) args.push(selection.limit + 1, (selection.page - 1) * selection.limit);
  return q('SELECT ' + LEGACY_COLUMNS + LEGACY_JOIN + ' WHERE ' + where.join(' AND ') +
    ' ORDER BY ' + order + (filtered ? '' : ' LIMIT ? OFFSET ?'), args);
}

async function legacyChapter(selection) {
  const args = [selection.exam, selection.subject];
  let metadataWhere = ' WHERE q.exam = ? AND q.subject = ?';
  if (selection.year) { metadataWhere += ' AND q.year = ?'; args.push(selection.year); }
  if (selection.questionType) { metadataWhere += ' AND q.type = ?'; args.push(selection.questionType); }
  const [paperResult, metadataResult] = await pipeline([
    q('SELECT exam, year, paper_id, title, date, subject_counts FROM papers WHERE exam = ?', [selection.exam]),
    q('SELECT uid, exam, year, paper_id, subject, number, chapter, type, difficulty FROM questions q' + metadataWhere, args)
  ]);
  const papers = new Map();
  paperResult.rows.forEach(row => {
    const view = paperView({ exam: row[0], year: row[1], paper_id: row[2], title: row[3], date: row[4], subject_counts: row[5] });
    papers.set(view.paperId, view);
  });
  const metadata = metadataResult.rows.map(row => ({
    uid: row[0], exam: row[1], year: String(row[2]), paper_id: row[3], subject: row[4],
    number: row[5], chapter: chapterKey(row[6]), type: row[7], difficulty: row[8]
  })).filter(row => {
    if (row.chapter !== selection.chapter) return false;
    if (selection.questionType && row.type !== selection.questionType) return false;
    if (!selection.type) return true;
    const paper = papers.get(row.paper_id);
    return paper && paper.type === selection.type;
  }).sort((a, b) => compareQuestionsNewest(a, b, papers));
  const offset = (selection.page - 1) * selection.limit;
  const page = metadata.slice(offset, offset + selection.limit);
  if (!page.length) return { rows: [], hasMore: false, readRoundTrips: 2 };
  const placeholders = page.map(() => '?').join(',');
  const result = await pipeline([q('SELECT ' + LEGACY_COLUMNS + LEGACY_JOIN +
    ' WHERE q.uid IN (' + placeholders + ')', page.map(row => row.uid))]);
  const order = new Map(page.map((row, index) => [row.uid, index]));
  const rows = result[0].rows.sort((a, b) => (order.get(a[0]) || 0) - (order.get(b[0]) || 0));
  return { rows, hasMore: offset + selection.limit < metadata.length, readRoundTrips: 2 };
}

export default async function (input, ctx) {
  requireTelegramUser(ctx);
  if (!configured()) throw new EndpointError('Database not configured on the bot backend yet.', { code: 'DB_NOT_CONFIGURED' });
  const selection = normalizeSelection(input);
  if (!selection) throw new EndpointError('Choose a valid exam and chapter or paper.', { code: 'INVALID_SELECTION' });
  const normalized = normalizedStorage();
  let rows, hasMore, readRoundTrips = 1;
  if (!normalized && selection.mode === 'chapter') {
    ({ rows, hasMore, readRoundTrips } = await legacyChapter(selection));
  } else {
    const statement = normalized ? normalizedStatement(selection, true) : legacyPaperStatement(selection);
    const result = await pipeline([statement]);
    rows = result[0].rows;
    if (!normalized && selection.type) {
      rows = rows.filter(row => paperKind({ title: row[4], paper_id: row[3] }) === selection.type);
      const offset = (selection.page - 1) * selection.limit;
      hasMore = rows.length > offset + selection.limit;
      rows = rows.slice(offset, offset + selection.limit);
    } else {
      hasMore = rows.length > selection.limit;
      rows = rows.slice(0, selection.limit);
    }
  }
  const questions = rows.map(row => toQuestion(row, normalized)).filter(Boolean);
  return {
    ok: true, selection, page: selection.page, limit: selection.limit,
    hasMore: !!hasMore, questions, storage: normalized ? 'normalized' : 'legacy',
    readRoundTrips, returnedQuestions: questions.length
  };
}

export const _test = { toQuestion, normalizedStatement, legacyPaperStatement, LEGACY_NUMBER_SORT };
