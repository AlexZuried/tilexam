/* Cacheable exam -> subject/unit/chapter and newest-first paper catalog.
 * One Turso pipeline, no question JSON and no profile write. Legacy getMeta
 * keeps its admin-only count behavior; this public corpus metadata is required
 * for the new selection UI and contains no user information. */

import { EndpointError } from 'sdk';
import { configured, pipeline, q } from '../lib/turso.js';
import { requireTelegramUser } from '../lib/users.js';
import { normalizedStorage } from '../lib/question-store.js';
import { chapterKey, chapterName, comparePapersNewest, paperView } from '../lib/catalog.js';

function text(value, max = 100) {
  const result = String(value == null ? '' : value).trim();
  return result.length <= max ? result : '';
}

function parseObject(value) {
  if (value && typeof value === 'object') return value;
  try { return JSON.parse(value || '{}'); } catch (error) { return {}; }
}

function emptyExam(name) {
  return { name, questionCount: 0, paperCount: 0, years: [], types: [], subjects: [], papers: [] };
}

function buildCatalog(paperRows, paperCountRows, chapterRows, typeRows, normalized) {
  const exams = new Map();
  const exam = name => {
    if (!exams.has(name)) exams.set(name, emptyExam(name));
    return exams.get(name);
  };
  const paperCounts = new Map();
  paperCountRows.forEach(row => paperCounts.set(row[0] + '\u0000' + row[1], Number(row[2]) || 0));

  paperRows.forEach(row => {
    const name = text(row[0], 80);
    if (!name) return;
    const raw = normalized ? {
      exam: row[0], year: row[1], paper_id: row[2], title: row[3], date: row[4],
      date_ts: row[5], shift: row[6], shift_rank: row[7], paper_type: row[8],
      subject_counts: parseObject(row[9]), question_count: row[10]
    } : {
      exam: row[0], year: row[1], paper_id: row[2], title: row[3], date: row[4],
      subject_counts: parseObject(row[5])
    };
    const view = paperView(raw);
    if (!normalized) view.questionCount = paperCounts.get(name + '\u0000' + view.paperId) || 0;
    const target = exam(name);
    target.papers.push(view);
    target.paperCount++;
    target.questionCount += view.questionCount;
  });

  const subjects = new Map();
  chapterRows.forEach(row => {
    const count = Number(row[3]) || 0;
    // Additive imports retain old rows; a moved question can therefore leave a
    // refreshed zero-count chapter. Never offer an empty set after cutover.
    if (normalized && count <= 0) return;
    const examName = text(row[0], 80), subjectName = text(row[1], 80);
    const rawChapter = text(row[2], 160) || 'general';
    if (!examName || !subjectName) return;
    const key = chapterKey(rawChapter);
    const scope = examName + '\u0000' + subjectName + '\u0000' + key;
    if (!subjects.has(scope)) {
      subjects.set(scope, {
        exam: examName, subject: subjectName, key,
        name: normalized && row[5] ? text(row[5], 160) : chapterName(key),
        unit: normalized && row[4] ? text(row[4], 100) : 'General',
        questionCount: 0, latestYear: '', years: new Set()
      });
    }
    const chapter = subjects.get(scope);
    // Legacy rows are grouped by raw chapter; normalized rows are already unique.
    chapter.questionCount += count;
    const year = String(normalized ? row[6] : row[4] || '');
    if (year && (!chapter.latestYear || Number(year) > Number(chapter.latestYear))) chapter.latestYear = year;
    if (year) chapter.years.add(year);
  });

  subjects.forEach(chapter => {
    const target = exam(chapter.exam);
    let subject = target.subjects.find(item => item.name === chapter.subject);
    if (!subject) {
      subject = { name: chapter.subject, questionCount: 0, units: [] };
      target.subjects.push(subject);
    }
    let unit = subject.units.find(item => item.name === chapter.unit);
    if (!unit) {
      unit = { name: chapter.unit, chapters: [] };
      subject.units.push(unit);
    }
    // The scoped map above guarantees one entry even when raw spellings differ.
    if (!unit.chapters.some(item => item.key === chapter.key)) {
      unit.chapters.push({
        key: chapter.key, name: chapter.name, unit: chapter.unit,
        questionCount: chapter.questionCount, latestYear: chapter.latestYear,
        years: Array.from(chapter.years).sort((a, b) => Number(b) - Number(a))
      });
      subject.questionCount += chapter.questionCount;
    }
  });

  typeRows.forEach(row => {
    const target = exam(text(row[0], 80));
    target.types.push({ name: text(row[1], 40) || 'mcq', questionCount: Number(row[2]) || 0 });
  });

  const result = Array.from(exams.values());
  result.forEach(item => {
    item.papers.sort(comparePapersNewest);
    const years = new Map();
    item.papers.forEach(paper => {
      if (!years.has(paper.year)) years.set(paper.year, { year: paper.year, paperCount: 0, questionCount: 0 });
      const year = years.get(paper.year);
      year.paperCount++;
      year.questionCount += paper.questionCount;
    });
    item.years = Array.from(years.values()).sort((a, b) => Number(b.year) - Number(a.year) || String(b.year).localeCompare(String(a.year)));
    item.subjects.sort((a, b) => a.name.localeCompare(b.name));
    item.subjects.forEach(subject => {
      subject.units.sort((a, b) => a.name.localeCompare(b.name));
      subject.units.forEach(unit => unit.chapters.sort((a, b) =>
        (Number(b.latestYear) || 0) - (Number(a.latestYear) || 0) || a.name.localeCompare(b.name)));
    });
    item.types.sort((a, b) => b.questionCount - a.questionCount || a.name.localeCompare(b.name));
  });
  const preferred = ['JEE Main', 'JEE Advanced', 'NEET'];
  result.sort((a, b) => {
    const ai = preferred.indexOf(a.name), bi = preferred.indexOf(b.name);
    return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi) || a.name.localeCompare(b.name);
  });
  return result;
}

export default async function (input, ctx) {
  requireTelegramUser(ctx);
  if (!configured()) throw new EndpointError('Database not configured on the bot backend yet.', { code: 'DB_NOT_CONFIGURED' });
  const requestedExam = text(input && input.exam, 80);
  const normalized = normalizedStorage();
  const args = requestedExam ? [requestedExam] : [];
  const where = requestedExam ? ' WHERE exam = ?' : '';
  const paperWhere = requestedExam ? ' WHERE p.exam = ?' : '';
  const statements = normalized ? [
    q('SELECT exam, year, paper_id, title, date, date_ts, shift, shift_rank, paper_type, subject_counts, question_count FROM catalog_papers p' + paperWhere, args),
    q('SELECT exam, paper_id, question_count FROM catalog_papers' + where, args),
    q('SELECT exam, subject, chapter_key, question_count, unit, chapter_name, latest_year FROM catalog_chapters' +
      (requestedExam ? ' WHERE exam = ? AND question_count > 0' : ' WHERE question_count > 0'), args),
    q('SELECT exam, type, COUNT(*) FROM catalog_questions' + where + ' GROUP BY exam, type', args)
  ] : [
    q('SELECT exam, year, paper_id, title, date, subject_counts FROM papers p' + paperWhere, args),
    q('SELECT exam, paper_id, COUNT(*) FROM questions' + where + ' GROUP BY exam, paper_id', args),
    q('SELECT exam, subject, chapter, COUNT(*), MAX(year) FROM questions' + where + ' GROUP BY exam, subject, chapter', args),
    q('SELECT exam, type, COUNT(*) FROM questions' + where + ' GROUP BY exam, type', args)
  ];
  const results = await pipeline(statements);
  const exams = buildCatalog(results[0].rows, results[1].rows, results[2].rows, results[3].rows, normalized);
  return { ok: true, storage: normalized ? 'normalized' : 'legacy', exams, readRoundTrips: 1, returnedQuestions: 0 };
}

export const _test = { buildCatalog };
