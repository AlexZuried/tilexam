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
   upserted (INSERT OR REPLACE keyed by (exam, paper_id) and question uid),
   so re-running after a corpus refresh simply updates changed questions and
   leaves user data untouched. */

'use strict';

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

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
  batch: Math.max(1, parseInt(getOpt('--batch', '100'), 10) || 100),
  exam: getOpt('--exam', null),
  year: getOpt('--year', null)
};

const DB_URL = (process.env.TURSO_DATABASE_URL || '')
  .trim().replace(/^libsql:\/\//i, 'https://').replace(/^turso:\/\//i, 'https://').replace(/\/+$/, '');
const TOKEN = (process.env.TURSO_AUTH_TOKEN || '').trim();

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

/* ---------- corpus collection ---------- */
function collectPapers() {
  const out = [];
  const manifestPath = resolveRepoPath(path.join('data', 'banks', 'index.json'));
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  for (const [exam, years] of Object.entries(manifest.years || {})) {
    if (opts.exam && exam !== opts.exam) continue;
    for (const [year, ym] of Object.entries(years)) {
      if (opts.year && String(year) !== String(opts.year)) continue;
      const file = resolveRepoPath(ym.file);
      const data = JSON.parse(readFileSync(file, 'utf8'));
      const papers = (((data.questions || {})[exam] || {})[year]) || [];
      papers.forEach(paper => out.push({ exam, year: String(year), paper, from: ym.file }));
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
        papers.forEach(paper => out.push({ exam, year: String(year), paper, from: 'data/' + f }));
      }
    }
  }
  return out;
}

function paperStatements(exam, year, paper) {
  const slugExam = String(exam).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'untitled';
  const stmts = [{
    sql: 'INSERT OR REPLACE INTO papers (exam, year, paper_id, title, date, languages, listed, subject_counts, pdf_url, url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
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
        sql: 'INSERT OR REPLACE INTO questions (uid, exam, year, paper_id, subject, number, chapter, type, difficulty, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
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

/* ---------- main ---------- */
async function main() {
  const t0 = Date.now();
  console.log('Tilexam -> Turso importer');
  console.log('  database : ' + (opts.dryRun ? '(dry run - nothing sent)' : DB_URL));
  if (opts.exam) console.log('  exam     : ' + opts.exam);
  if (opts.year) console.log('  year     : ' + opts.year);
  console.log('');

  const papers = collectPapers();
  let questionRows = 0;
  const allStatements = [];
  for (const { exam, year, paper, from } of papers) {
    const stmts = paperStatements(exam, year, paper);
    questionRows += stmts.length - 1;
    allStatements.push(...stmts);
  }
  console.log('  collected: ' + papers.length + ' papers, ' + questionRows.toLocaleString() + ' questions, ' + allStatements.length + ' statements');
  console.log('');

  if (opts.dryRun) {
    console.log('Dry run complete - no HTTP calls made. Re-run without --dry-run to upload.');
    return;
  }

  console.log('  creating schema (if missing)...');
  await execBatch(SCHEMA.map(sql => ({ sql, args: [] })), 'schema');
  if (opts.schemaOnly) {
    console.log('Schema created (bank + retained legacy web tables). Done in ' + ((Date.now() - t0) / 1000).toFixed(1) + 's.');
    return;
  }

  if (opts.wipe) {
    console.log('  --wipe: clearing existing rows...');
    await execBatch([
      { sql: 'DELETE FROM questions', args: [] },
      { sql: 'DELETE FROM papers', args: [] }
    ], 'wipe');
  }

  console.log('  uploading (' + opts.batch + ' statements per request)...');
  await execBatch(allStatements, 'corpus');

  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  const [verify] = await pipeline([{
    sql: 'SELECT (SELECT COUNT(*) FROM papers), (SELECT COUNT(*) FROM questions)',
    args: []
  }]);
  console.log('');
  console.log('  uploaded : ' + papers.length + ' papers, ' + questionRows.toLocaleString() + ' questions in ' + secs + 's (' + httpCalls + ' HTTP calls)');
  console.log('  DB totals: ' + verify.rows[0][0] + ' papers, ' + Number(verify.rows[0][1]).toLocaleString() + ' questions');
  console.log('');
  console.log('Next steps:');
  console.log('  1. Telegram Mini App: fill backend/telegram/tgcloud/lib/turso-config.js locally');
  console.log('     (Turso URL + WRITE token + ADMIN_ID + ACCOUNT_ID_SECRET), then: npx tgcloud push tgcloud');
  console.log('  2. The web frontend needs nothing - it serves the static shards and no');
  console.log('     token ever ships to the browser.');
}

main().catch(err => {
  console.error('Upload failed:', err.message);
  process.exit(1);
});
