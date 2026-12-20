#!/usr/bin/env node
/* Tilexam - Turso bulk importer
   ----------------------------------------------------------------------------
   Uploads the whole question corpus (frontend/data/banks/**.json +
   frontend/data/general-*.json) into a Turso (libSQL) database so the
   Telegram Mini App feed (backend/telegram/tgcloud) can serve banks from it.
   The web frontend is a pure static site and needs none of this - no token
   ever ships to a browser.

   Zero dependencies - uses Node 18+ global fetch against POST /v2/pipeline.

   Setup:
     turso db create tilexam
     turso db tokens create tilexam          # WRITE token for this script
     export TURSO_DATABASE_URL=$(turso db show tilexam --http-url)
     export TURSO_AUTH_TOKEN=<write token>

   Usage (from the repo root):
     node scripts/turso/upload.mjs                 # full corpus upsert
     node scripts/turso/upload.mjs --dry-run       # count rows, send nothing
     node scripts/turso/upload.mjs --schema-only   # just create tables/indexes
     node scripts/turso/upload.mjs --exam "JEE Main" --year 2025
     node scripts/turso/upload.mjs --wipe          # clear tables first
     node scripts/turso/upload.mjs --batch 150     # statements per HTTP call

   Manifest shard paths are PUBLIC URL paths ("data/banks/...") - on disk the
   shards live under frontend/data/banks; resolveRepoPath() handles both the
   pre- and post-restructure layouts. Idempotent: papers/questions are
   upserted (ON CONFLICT DO UPDATE keyed by (exam, paper_id) and question uid),
   so re-running after a corpus refresh simply updates changed questions and
   leaves user data untouched. */

'use strict';

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/* Standalone copies of the pure catalog rules in tgcloud/lib/catalog.js.
 * The importer must remain copyable on its own for schema-only recovery.
 * scripts/ci/test-telegram-catalog.mjs checks representative parity. */
function chapterKey(value) {
  return String(value == null ? 'general' : value).normalize('NFKD').toLowerCase()
    .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'general';
}
function chapterName(value) {
  return String(value || 'general').replace(/[-_]+/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase()) || 'General';
}
function questionNumber(value) {
  const number = Number.parseFloat(String(value == null ? '' : value).trim());
  return Number.isFinite(number) ? number : Number.MAX_SAFE_INTEGER;
}
const MONTHS = { jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3, may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11 };
function utcTimestamp(year, month, day, hour = 0, minute = 0) {
  const timestamp = Date.UTC(year, month, day, hour, minute);
  const date = new Date(timestamp);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month && date.getUTCDate() === day && date.getUTCHours() === hour && date.getUTCMinutes() === minute ? timestamp : null;
}
function parsePaperDate(value) {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const text = String(value == null ? '' : value).trim();
  if (!text) return null;
  if (/^\d{4}$/.test(text)) return utcTimestamp(Number(text), 0, 1);
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/);
  if (iso) return utcTimestamp(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]), Number(iso[4] || 0), Number(iso[5] || 0));
  const clean = text.replace(/^[A-Za-z]{3,9},\s*/, '');
  let match = clean.match(/^([A-Za-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?,\s*(\d{4})(?:\s+(\d{1,2}):(\d{2})\s*(AM|PM))?/i);
  let monthName, day, year, hour, minute, meridiem;
  if (match) {
    monthName = match[1]; day = Number(match[2]); year = Number(match[3]);
    hour = Number(match[4] || 0); minute = Number(match[5] || 0); meridiem = match[6];
  } else {
    match = clean.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]+),?\s*(\d{4})(?:\s+(\d{1,2}):(\d{2})\s*(AM|PM))?/i);
    if (!match) return null;
    day = Number(match[1]); monthName = match[2]; year = Number(match[3]);
    hour = Number(match[4] || 0); minute = Number(match[5] || 0); meridiem = match[6];
  }
  const month = MONTHS[monthName.toLowerCase()];
  if (month == null || hour > 23 || minute > 59) return null;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    hour = hour % 12 + (/pm/i.test(meridiem) ? 12 : 0);
  }
  return utcTimestamp(year, month, day, hour, minute);
}
function paperShift(paper) {
  const text = [paper && paper.title, paper && paper.paper_id, paper && paper.id, paper && paper.date].filter(Boolean).join(' ').toLowerCase();
  if (/re-?examination|re-neet/.test(text)) return { label: 'Re-examination', rank: 60 };
  if (/phase\s*2|paper\s*2|evening|second\s+shift/.test(text)) return { label: /phase\s*2/.test(text) ? 'Phase 2' : /paper\s*2/.test(text) ? 'Paper 2' : 'Evening shift', rank: 50 };
  if (/phase\s*1|paper\s*1|morning|first\s+shift/.test(text)) return { label: /phase\s*1/.test(text) ? 'Phase 1' : /paper\s*1/.test(text) ? 'Paper 1' : 'Morning shift', rank: 40 };
  if (/afternoon/.test(text)) return { label: 'Afternoon shift', rank: 30 };
  if (/screening/.test(text)) return { label: 'Screening', rank: 20 };
  if (/mains/.test(text)) return { label: 'Mains', rank: 20 };
  return { label: 'Standard', rank: 10 };
}
function paperKind(paper) {
  const text = [paper && paper.title, paper && paper.paper_id, paper && paper.id].filter(Boolean).join(' ').toLowerCase();
  if (/online|computer/.test(text)) return 'online';
  if (/offline|pen/.test(text)) return 'offline';
  if (/practice|general|cuet|ibps|rrb|ssc|upsc/.test(text)) return 'practice';
  return 'other';
}
function slimPayload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const payload = Object.assign({}, raw);
  delete payload.marks;
  delete payload.chapter;
  delete payload.type;
  return payload;
}

/* Resolve a public URL path ("data/banks/x.json") to its repo path. The
   restructure moved served data under frontend/, so try that prefix first,
   then fall back to the legacy flat layout. */
function resolveRepoPath(rel) {
  const direct = path.join(ROOT, rel);
  if (existsSync(direct)) return direct;
  const underFrontend = path.join(ROOT, 'frontend', rel);
  if (existsSync(underFrontend)) return underFrontend;
  return direct;
}

function dataDir() {
  const fe = path.join(ROOT, 'frontend', 'data');
  if (existsSync(fe)) return fe;
  return path.join(ROOT, 'data');
}

/* ---------- CLI ---------- */
const argv = process.argv.slice(2);
const getOpt = (name, def) => {
  const hit = argv.find(a => a === name || a.startsWith(name + '='));
  if (!hit) return def;
  if (hit.includes('=')) return hit.split('=').slice(1).join('=');
  const i = argv.indexOf(hit);
  return argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : def;
};
const opts = {
  dryRun: argv.includes('--dry-run'),
  schemaOnly: argv.includes('--schema-only'),
  wipe: argv.includes('--wipe'),
  normalized: argv.includes('--normalized'),
  batch: Math.max(1, parseInt(getOpt('--batch', '100'), 10) || 100),
  exam: getOpt('--exam', null),
  year: getOpt('--year', null)
};

const DB_URL = (process.env.TURSO_DATABASE_URL || '')
  .trim().replace(/^libsql:\/\//i, 'https://').replace(/^turso:\/\//i, 'https://').replace(/\/+$/, '');
const TOKEN = (process.env.TURSO_AUTH_TOKEN || '').trim();

if (opts.normalized && opts.wipe) {
  console.error('Refusing --normalized with --wipe. Normalized cleanup requires a separate reviewed backup/approval workflow; this importer only upserts.');
  process.exit(1);
}

if (!opts.dryRun && (!DB_URL || !TOKEN)) {
  console.error('Missing TURSO_DATABASE_URL / TURSO_AUTH_TOKEN environment variables.');
  console.error('  turso db show tilexam --http-url   -> TURSO_DATABASE_URL');
  console.error('  turso db tokens create tilexam     -> TURSO_AUTH_TOKEN (write token)');
  console.error('(or run --dry-run, which needs no credentials)');
  process.exit(1);
}

/* ---------- wire protocol (same shape as frontend/src/turso.ts) ---------- */
function encodeArg(v) {
  if (v === null || v === undefined) return { type: 'null', value: null };
  if (typeof v === 'number') {
    return Number.isInteger(v) ? { type: 'integer', value: String(v) } : { type: 'float', value: String(v) };
  }
  if (typeof v === 'boolean') return { type: 'integer', value: v ? '1' : '0' };
  return { type: 'text', value: String(v) };
}

function decodeCell(cell) {
  if (!cell || typeof cell !== 'object') return null;
  if (cell.type === 'null') return null;
  if (cell.type === 'integer' || cell.type === 'float') return cell.value === null ? null : Number(cell.value);
  return cell.value;
}

let httpCalls = 0;
async function pipeline(statements) {
  const body = {
    requests: statements.map(stmt => ({ type: 'execute', stmt })).concat([{ type: 'close' }])
  };
  const res = await fetch(DB_URL + '/v2/pipeline', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  httpCalls++;
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.text()).slice(0, 300); } catch (e) { /* ignore */ }
    throw new Error('HTTP ' + res.status + (detail ? ' - ' + detail : ''));
  }
  const payload = await res.json();
  const results = (payload && payload.results) || [];
  const out = [];
  for (let i = 0; i < statements.length; i++) {
    const r = results[i];
    if (!r) throw new Error('missing result for statement ' + i);
    if (r.type === 'error') throw new Error('statement ' + i + ' failed: ' + (r.error || 'unknown'));
    if (r.type !== 'ok' || !r.response || r.response.type !== 'execute') {
      throw new Error('unexpected result type ' + (r.type || '?') + ' for statement ' + i);
    }
    const result = r.response.result || {};
    out.push({
      cols: (result.cols || []).map(c => c.name),
      rows: (result.rows || []).map(row => (row || []).map(decodeCell)),
      affectedRowCount: result.affected_row_count || 0
    });
  }
  return out;
}

async function execBatch(statements, label) {
  let affected = 0;
  for (let i = 0; i < statements.length; i += opts.batch) {
    const chunk = statements.slice(i, i + opts.batch);
    try {
      (await pipeline(chunk)).forEach(r => { affected += r.affectedRowCount || 0; });
    } catch (err) {
      throw new Error('[' + label + '] batch at statement ' + i + ': ' + err.message);
    }
  }
  return affected;
}

/* ---------- schema ---------- */
/* Bank tables (read by the Mini App feed via tgcloud/endpoints) ... */
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS papers (
    exam TEXT NOT NULL,
    year TEXT NOT NULL,
    paper_id TEXT NOT NULL,
    title TEXT,
    date TEXT,
    languages TEXT,
    listed INTEGER,
    subject_counts TEXT,
    pdf_url TEXT,
    url TEXT,
    PRIMARY KEY (exam, paper_id)
  )`,
  `CREATE TABLE IF NOT EXISTS questions (
    uid TEXT PRIMARY KEY,
    exam TEXT NOT NULL,
    year TEXT NOT NULL,
    paper_id TEXT NOT NULL,
    subject TEXT NOT NULL,
    number TEXT,
    chapter TEXT,
    type TEXT,
    difficulty TEXT,
    data TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_questions_exam_year ON questions (exam, year)',
  'CREATE INDEX IF NOT EXISTS idx_questions_exam_subject ON questions (exam, subject)',
  'CREATE INDEX IF NOT EXISTS idx_questions_exam_chapter ON questions (exam, chapter)',
  /* Legacy optional web-user tables are retained for backward compatibility
     with older installations.  The Telegram Mini App no longer writes these:
     its profiles, attempts, XP and levels live in Serverless SQLite.
     Do not drop existing tables as part of a corpus upload. */
  `CREATE TABLE IF NOT EXISTS users (
    id         TEXT PRIMARY KEY,
    tg_id      INTEGER UNIQUE,
    email      TEXT,
    name       TEXT NOT NULL,
    username   TEXT DEFAULT '',
    source     TEXT NOT NULL DEFAULT 'telegram',
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS attempts (
    user_id  TEXT NOT NULL,
    uid      TEXT NOT NULL,
    exam     TEXT,
    subject  TEXT,
    chapter  TEXT,
    correct  INTEGER NOT NULL,
    mode     TEXT NOT NULL,
    ts       INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_attempts_user_ts ON attempts(user_id, ts)',
  'CREATE INDEX IF NOT EXISTS idx_attempts_user_chapter ON attempts(user_id, chapter)',
  `CREATE TABLE IF NOT EXISTS bookmarks (
    user_id TEXT NOT NULL,
    uid     TEXT NOT NULL,
    ts      INTEGER NOT NULL,
    PRIMARY KEY (user_id, uid)
  )`,
  `CREATE TABLE IF NOT EXISTS results (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    TEXT NOT NULL,
    test_id    TEXT,
    title      TEXT,
    score      INTEGER NOT NULL,
    max_score  INTEGER NOT NULL,
    duration_s INTEGER,
    ts         INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_results_user_ts ON results(user_id, ts)',
  `CREATE TABLE IF NOT EXISTS streak_days (
    user_id TEXT NOT NULL,
    day     TEXT NOT NULL,
    PRIMARY KEY (user_id, day)
  )`
];

/* Opt-in additive catalog. These tables do not replace or delete the legacy
 * tables above. QUESTION_STORAGE remains "legacy" until staging verifies the
 * dual-written data and the deployment explicitly selects "normalized". */
const NORMALIZED_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS catalog_papers (
    exam TEXT NOT NULL,
    year TEXT NOT NULL,
    paper_id TEXT NOT NULL,
    title TEXT,
    date TEXT,
    date_ts INTEGER,
    shift TEXT,
    shift_rank INTEGER NOT NULL DEFAULT 0,
    paper_type TEXT NOT NULL DEFAULT 'other',
    languages TEXT,
    listed INTEGER,
    subject_counts TEXT,
    pdf_url TEXT,
    url TEXT,
    question_count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (exam, paper_id)
  )`,
  `CREATE TABLE IF NOT EXISTS catalog_chapters (
    exam TEXT NOT NULL,
    subject TEXT NOT NULL,
    chapter_key TEXT NOT NULL,
    chapter_name TEXT NOT NULL,
    unit TEXT NOT NULL DEFAULT 'General',
    question_count INTEGER NOT NULL DEFAULT 0,
    latest_year TEXT,
    latest_date_ts INTEGER,
    PRIMARY KEY (exam, subject, chapter_key)
  )`,
  `CREATE TABLE IF NOT EXISTS catalog_questions (
    uid TEXT PRIMARY KEY,
    exam TEXT NOT NULL,
    year TEXT NOT NULL,
    paper_id TEXT NOT NULL,
    subject TEXT NOT NULL,
    number TEXT,
    number_sort REAL NOT NULL,
    chapter_key TEXT NOT NULL,
    type TEXT,
    difficulty TEXT,
    payload TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_catalog_papers_order ON catalog_papers (exam, date_ts DESC, shift_rank DESC, paper_id DESC)',
  'CREATE INDEX IF NOT EXISTS idx_catalog_chapters_exam ON catalog_chapters (exam, subject, chapter_key)',
  'CREATE INDEX IF NOT EXISTS idx_catalog_questions_chapter ON catalog_questions (exam, subject, chapter_key, year, paper_id)',
  'CREATE INDEX IF NOT EXISTS idx_catalog_questions_paper ON catalog_questions (exam, paper_id, subject, number_sort, uid)'
];

function schemaStatements() {
  return (opts.normalized ? SCHEMA.concat(NORMALIZED_SCHEMA) : SCHEMA)
    .map(sql => ({ sql, args: [] }));
}

/* ---------- corpus collection ---------- */
function* collectPapers() {
  const manifestPath = resolveRepoPath(path.join('data', 'banks', 'index.json'));
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  for (const [exam, years] of Object.entries(manifest.years || {})) {
    if (opts.exam && exam !== opts.exam) continue;
    for (const [year, ym] of Object.entries(years)) {
      if (opts.year && String(year) !== String(opts.year)) continue;
      const file = resolveRepoPath(ym.file);
      const data = JSON.parse(readFileSync(file, 'utf8'));
      const papers = (((data.questions || {})[exam] || {})[year]) || [];
      for (const paper of papers) yield { exam, year: String(year), paper, from: ym.file };
    }
  }
  // eager general banks (SSC CGL, IBPS PO, ...) - same bank-file shape
  const dir = dataDir();
  for (const f of readdirSync(dir).sort()) {
    if (!f.startsWith('general-') || !f.endsWith('.json')) continue;
    const data = JSON.parse(readFileSync(path.join(dir, f), 'utf8'));
    for (const [exam, years] of Object.entries(data.questions || {})) {
      if (opts.exam && exam !== opts.exam) continue;
      for (const [year, papers] of Object.entries(years)) {
        if (opts.year && String(year) !== String(opts.year)) continue;
        for (const paper of papers) yield { exam, year: String(year), paper, from: 'data/' + f };
      }
    }
  }
}

let canonicalChapters = null;
function chapterMetadata() {
  if (canonicalChapters) return canonicalChapters;
  canonicalChapters = new Map();
  const manifestPath = resolveRepoPath(path.join('data', 'banks', 'index.json'));
  if (!existsSync(manifestPath)) return canonicalChapters;
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  for (const [exam, subjects] of Object.entries(manifest.chapters || {})) {
    for (const [subject, chapters] of Object.entries(subjects || {})) {
      for (const [slug, info] of Object.entries(chapters || {})) {
        canonicalChapters.set(JSON.stringify([exam, subject, chapterKey(slug)]), info || {});
      }
    }
  }
  return canonicalChapters;
}

function examSlug(exam) {
  return String(exam).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'untitled';
}

function questionCount(paper) {
  return Object.values(paper.subjects || {}).reduce((sum, list) => sum + (list || []).length, 0);
}

/* Validate and count in one pass without retaining question payloads or SQL.
 * Only the small chapter aggregate is retained for opt-in normalized upserts.
 * A second pass still precedes every schema/write after all shards parse. */
function scanCorpus() {
  let papers = 0, questions = 0;
  const chapters = new Map();
  const seenUids = new Set();
  for (const { exam, year, paper, from } of collectPapers()) {
    if (!paper || !paper.id) throw new Error('Paper without an id in ' + from);
    papers++;
    const dateTs = parsePaperDate(paper.date);
    for (const [subject, list] of Object.entries(paper.subjects || {})) {
      for (const q of list || []) {
        if (!q || !q.id) throw new Error('Question without an id in ' + from + ' / ' + paper.id + ' / ' + subject);
        questions++;
        if (!opts.normalized) continue;
        const uid = examSlug(exam) + '/' + paper.id + '/' + q.id;
        if (seenUids.has(uid)) throw new Error('Duplicate question uid in corpus: ' + uid);
        seenUids.add(uid);
        const key = chapterKey(q.chapter || 'general');
        const scope = JSON.stringify([exam, subject, key]);
        const canonical = chapterMetadata().get(scope) || {};
        if (!chapters.has(scope)) {
          chapters.set(scope, {
            exam, subject, chapterKey: key,
            chapterName: canonical.name || chapterName(key),
            unit: canonical.unit || 'General', questionCount: 0,
            latestYear: String(year), latestDateTs: dateTs
          });
        }
        const chapter = chapters.get(scope);
        chapter.questionCount++;
        if (String(year) > chapter.latestYear) chapter.latestYear = String(year);
        if (dateTs != null && (chapter.latestDateTs == null || dateTs > chapter.latestDateTs)) chapter.latestDateTs = dateTs;
      }
    }
  }
  const legacyStatements = papers + questions;
  return {
    papers, questions, chapters,
    statements: opts.normalized ? legacyStatements * 2 + chapters.size + 1 : legacyStatements
  };
}

function paperStatements(exam, year, paper) {
  const slugExam = examSlug(exam);
  const stmts = [{
    sql: 'INSERT INTO papers (exam, year, paper_id, title, date, languages, listed, subject_counts, pdf_url, url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(exam, paper_id) DO UPDATE SET year=excluded.year, title=excluded.title, date=excluded.date, languages=excluded.languages, listed=excluded.listed, subject_counts=excluded.subject_counts, pdf_url=excluded.pdf_url, url=excluded.url',
    args: [
      exam, year, paper.id, paper.title || paper.id, paper.date || '',
      JSON.stringify(paper.languages || []),
      paper.listed_questions == null ? null : paper.listed_questions,
      JSON.stringify(paper.subject_counts || {}),
      paper.pdf_url || '', paper.url || ''
    ].map(encodeArg)
  }];
  for (const [subj, list] of Object.entries(paper.subjects || {})) {
    for (const q of list || []) {
      stmts.push({
        sql: 'INSERT INTO questions (uid, exam, year, paper_id, subject, number, chapter, type, difficulty, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(uid) DO UPDATE SET exam=excluded.exam, year=excluded.year, paper_id=excluded.paper_id, subject=excluded.subject, number=excluded.number, chapter=excluded.chapter, type=excluded.type, difficulty=excluded.difficulty, data=excluded.data',
        args: [
          slugExam + '/' + paper.id + '/' + q.id,
          exam, year, paper.id, subj,
          q.number == null ? '' : String(q.number),
          q.chapter || 'general', q.type || 'mcq', q.difficulty || 'Moderate',
          JSON.stringify(q)
        ].map(encodeArg)
      });
    }
  }
  return stmts;
}

function normalizedPaperStatements(exam, year, paper) {
  const dateTs = parsePaperDate(paper.date);
  const shift = paperShift(paper);
  const stmts = [{
    sql: 'INSERT INTO catalog_papers (exam, year, paper_id, title, date, date_ts, shift, shift_rank, paper_type, languages, listed, subject_counts, pdf_url, url, question_count) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(exam, paper_id) DO UPDATE SET year=excluded.year, title=excluded.title, date=excluded.date, date_ts=excluded.date_ts, shift=excluded.shift, shift_rank=excluded.shift_rank, paper_type=excluded.paper_type, languages=excluded.languages, listed=excluded.listed, subject_counts=excluded.subject_counts, pdf_url=excluded.pdf_url, url=excluded.url, question_count=excluded.question_count',
    args: [
      exam, String(year), paper.id, paper.title || paper.id, paper.date || '', dateTs,
      shift.label, shift.rank, paperKind(paper), JSON.stringify(paper.languages || []),
      paper.listed_questions == null ? null : paper.listed_questions,
      JSON.stringify(paper.subject_counts || {}), paper.pdf_url || '', paper.url || '',
      questionCount(paper)
    ].map(encodeArg)
  }];
  for (const [subject, list] of Object.entries(paper.subjects || {})) {
    for (const raw of list || []) {
      stmts.push({
        sql: 'INSERT INTO catalog_questions (uid, exam, year, paper_id, subject, number, number_sort, chapter_key, type, difficulty, payload) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(uid) DO UPDATE SET exam=excluded.exam, year=excluded.year, paper_id=excluded.paper_id, subject=excluded.subject, number=excluded.number, number_sort=excluded.number_sort, chapter_key=excluded.chapter_key, type=excluded.type, difficulty=excluded.difficulty, payload=excluded.payload',
        args: [
          examSlug(exam) + '/' + paper.id + '/' + raw.id,
          exam, String(year), paper.id, subject,
          raw.number == null ? '' : String(raw.number), questionNumber(raw.number), chapterKey(raw.chapter || 'general'),
          raw.type || 'mcq', raw.difficulty || 'Moderate', JSON.stringify(slimPayload(raw))
        ].map(encodeArg)
      });
    }
  }
  return stmts;
}

function normalizedChapterStatements(chapters) {
  /* Never write a filtered scan's subset totals over full-database aggregates.
   * Both INSERT and conflict UPDATE derive counts/dates from catalog rows. A
   * final refresh below also handles existing chapters absent from this scan
   * and questions whose chapter changed, without deleting any catalog row. */
  return Array.from(chapters.values()).map(chapter => ({
    sql: `INSERT INTO catalog_chapters (exam, subject, chapter_key, chapter_name, unit, question_count, latest_year, latest_date_ts) VALUES (?, ?, ?, ?, ?,
      (SELECT COUNT(*) FROM catalog_questions q WHERE q.exam = ? AND q.subject = ? AND q.chapter_key = ?),
      (SELECT MAX(q.year) FROM catalog_questions q WHERE q.exam = ? AND q.subject = ? AND q.chapter_key = ?),
      (SELECT MAX(p.date_ts) FROM catalog_questions q JOIN catalog_papers p ON p.exam = q.exam AND p.paper_id = q.paper_id WHERE q.exam = ? AND q.subject = ? AND q.chapter_key = ?))
      ON CONFLICT(exam, subject, chapter_key) DO UPDATE SET chapter_name=excluded.chapter_name, unit=excluded.unit,
      question_count=(SELECT COUNT(*) FROM catalog_questions q WHERE q.exam=catalog_chapters.exam AND q.subject=catalog_chapters.subject AND q.chapter_key=catalog_chapters.chapter_key),
      latest_year=(SELECT MAX(q.year) FROM catalog_questions q WHERE q.exam=catalog_chapters.exam AND q.subject=catalog_chapters.subject AND q.chapter_key=catalog_chapters.chapter_key),
      latest_date_ts=(SELECT MAX(p.date_ts) FROM catalog_questions q JOIN catalog_papers p ON p.exam=q.exam AND p.paper_id=q.paper_id WHERE q.exam=catalog_chapters.exam AND q.subject=catalog_chapters.subject AND q.chapter_key=catalog_chapters.chapter_key)`,
    args: [
      chapter.exam, chapter.subject, chapter.chapterKey, chapter.chapterName, chapter.unit,
      chapter.exam, chapter.subject, chapter.chapterKey,
      chapter.exam, chapter.subject, chapter.chapterKey,
      chapter.exam, chapter.subject, chapter.chapterKey
    ].map(encodeArg)
  }));
}

function normalizedChapterRefreshStatement() {
  return {
    sql: `UPDATE catalog_chapters SET
      question_count=(SELECT COUNT(*) FROM catalog_questions q WHERE q.exam=catalog_chapters.exam AND q.subject=catalog_chapters.subject AND q.chapter_key=catalog_chapters.chapter_key),
      latest_year=(SELECT MAX(q.year) FROM catalog_questions q WHERE q.exam=catalog_chapters.exam AND q.subject=catalog_chapters.subject AND q.chapter_key=catalog_chapters.chapter_key),
      latest_date_ts=(SELECT MAX(p.date_ts) FROM catalog_questions q JOIN catalog_papers p ON p.exam=q.exam AND p.paper_id=q.paper_id WHERE q.exam=catalog_chapters.exam AND q.subject=catalog_chapters.subject AND q.chapter_key=catalog_chapters.chapter_key)`,
    args: []
  };
}

/* ---------- main ---------- */
async function main() {
  const t0 = Date.now();
  console.log('Tilexam -> Turso importer');
  console.log('  database : ' + (opts.dryRun ? '(dry run - nothing sent)' : DB_URL));
  if (opts.exam) console.log('  exam     : ' + opts.exam);
  if (opts.year) console.log('  year     : ' + opts.year);
  if (opts.normalized) console.log('  mode     : additive normalized + legacy dual-write (no deletes)');
  console.log('');

  // Schema-only historically parsed the entire corpus before doing any work.
  // It needs credentials and the schema, not the question JSON.
  if (opts.schemaOnly) {
    if (opts.dryRun) {
      console.log('Dry run complete - no HTTP calls made (schema only).');
      return;
    }
    console.log('  creating schema (if missing)...');
    await execBatch(schemaStatements(), 'schema');
    console.log('Schema created (bank + retained legacy web tables). Done in ' + ((Date.now() - t0) / 1000).toFixed(1) + 's.');
    return;
  }

  const summary = scanCorpus();
  console.log('  collected: ' + summary.papers + ' papers, ' + summary.questions.toLocaleString() + ' questions, ' + summary.statements.toLocaleString() + ' statements');
  console.log('');
  if (opts.dryRun) {
    console.log('Dry run complete - no HTTP calls made. Re-run without --dry-run to upload.');
    return;
  }

  console.log('  creating schema (if missing)...');
  await execBatch(schemaStatements(), 'schema');
  if (opts.wipe) {
    console.log('  --wipe: clearing existing rows (explicit destructive flag)...');
    await execBatch([
      { sql: 'DELETE FROM questions', args: [] },
      { sql: 'DELETE FROM papers', args: [] }
    ], 'wipe');
  }

  // Bound memory to one request plus the current paper instead of retaining
  // every raw question and every encoded statement for the whole corpus.
  console.log('  uploading (' + opts.batch + ' statements per request, streaming)...');
  let pending = [];
  let uploadedPapers = 0, uploadedQuestions = 0;
  for (const { exam, year, paper } of collectPapers()) {
    const legacy = paperStatements(exam, year, paper);
    const stmts = opts.normalized ? legacy.concat(normalizedPaperStatements(exam, year, paper)) : legacy;
    uploadedPapers++;
    uploadedQuestions += questionCount(paper);
    for (const stmt of stmts) {
      pending.push(stmt);
      if (pending.length === opts.batch) {
        await execBatch(pending, 'corpus');
        pending = [];
      }
    }
    if (uploadedPapers % 50 === 0) {
      console.log('  progress : ' + uploadedPapers + '/' + summary.papers + ' papers, ' + uploadedQuestions.toLocaleString() + ' questions');
    }
  }
  if (pending.length) await execBatch(pending, 'corpus');
  if (opts.normalized) {
    const chapterStatements = normalizedChapterStatements(summary.chapters);
    chapterStatements.push(normalizedChapterRefreshStatement());
    await execBatch(chapterStatements, 'chapters');
    console.log('  catalog  : ' + summary.chapters.size + ' scoped chapters upserted; full-database aggregates refreshed (legacy rows retained)');
  }
  if (uploadedPapers !== summary.papers || uploadedQuestions !== summary.questions) {
    throw new Error('Corpus changed between validation and upload; no totals reported. Re-run the importer.');
  }

  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  const verifyStatements = [{
    sql: 'SELECT (SELECT COUNT(*) FROM papers), (SELECT COUNT(*) FROM questions)',
    args: []
  }];
  if (opts.normalized) verifyStatements.push({
    sql: 'SELECT (SELECT COUNT(*) FROM catalog_papers), (SELECT COUNT(*) FROM catalog_questions), (SELECT COUNT(*) FROM catalog_chapters)',
    args: []
  });
  const verification = await pipeline(verifyStatements);
  const [verify] = verification;
  console.log('');
  console.log('  uploaded : ' + uploadedPapers + ' papers, ' + uploadedQuestions.toLocaleString() + ' questions in ' + secs + 's (' + httpCalls + ' HTTP calls)');
  console.log('  DB totals: ' + verify.rows[0][0] + ' papers, ' + Number(verify.rows[0][1]).toLocaleString() + ' questions');
  if (opts.normalized && verification[1]) {
    console.log('  catalog : ' + verification[1].rows[0][0] + ' papers, ' + Number(verification[1].rows[0][1]).toLocaleString() + ' questions, ' + verification[1].rows[0][2] + ' chapters');
    console.log('  cutover : REVIEW staging/backups, then set QUESTION_STORAGE=normalized; no cleanup was performed.');
  }
  console.log('');
  console.log('Next steps:');
  console.log('  1. Telegram Mini App: fill backend/telegram/tgcloud/lib/turso-config.js locally');
  console.log('     (Turso URL + WRITE token + ADMIN_ID + ACCOUNT_ID_SECRET), then: npx tgcloud push tgcloud');
  console.log('  2. Review docs/turso.md before applying any optional index migration.');
}

main().catch(err => {
  console.error('Upload failed:', err.message);
  process.exit(1);
});
