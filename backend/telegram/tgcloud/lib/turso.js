/* Minimal Turso (libSQL) client for Telegram serverless modules.
   Speaks SQL-over-HTTP v2 (POST {url}/v2/pipeline) with the platform `fetch`.
   Zero dependencies - the runtime allows exactly `sdk` + project modules, so
   there is no npm client here; this is the same wire protocol the browser's
   frontend/src/turso.ts and scripts/turso/upload.mjs speak.

   Schema (created by scripts/turso/upload.mjs - docs/turso.md):
     papers(exam, year, paper_id, title, date, languages, listed, subject_counts, pdf_url, url)
     questions(uid, exam, year, paper_id, subject, number, chapter, type, difficulty, data)
   Legacy web tables may still exist, but Telegram profiles/attempts/XP/levels
   are stored in Serverless SQLite (schema.js), not written here.
   `questions.data` holds the raw source-format question JSON; the Mini App
   rebuilds the display shape from it (frontend/src/tg-app.ts). */

import { fetch } from 'sdk';
import { TURSO_DATABASE_URL, TURSO_AUTH_TOKEN } from './turso-config.js';

function httpUrl(raw) {
  return String(raw || '').trim()
    .replace(/^libsql:\/\//i, 'https://')
    .replace(/^turso:\/\//i, 'https://')
    .replace(/\/+$/, '');
}

const DB_URL = httpUrl(TURSO_DATABASE_URL);

export function configured() {
  return !!(DB_URL && TURSO_AUTH_TOKEN);
}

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
  switch (cell.type) {
    case 'null': return null;
    case 'integer':
    case 'float': return cell.value === null ? null : Number(cell.value);
    case 'blob': return cell.base64 || null; // unused by this schema
    default: return cell.value;              // text
  }
}

/* One round trip: execute every statement, then close. Returns one decoded
   result per statement, in order: { cols, rows, affectedRowCount }. */
export async function pipeline(statements) {
  if (!configured()) {
    throw new Error('turso: fill tgcloud/lib/turso-config.js locally before deploying (docs/turso.md section 1)');
  }
  const body = {
    requests: statements.map(stmt => ({ type: 'execute', stmt })).concat([{ type: 'close' }])
  };
  const res = await fetch(DB_URL + '/v2/pipeline', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + TURSO_AUTH_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.text()).slice(0, 200); } catch (e) { /* ignore */ }
    throw new Error('turso: HTTP ' + res.status + (detail ? ' - ' + detail : ''));
  }
  const payload = await res.json();
  const results = (payload && payload.results) || [];
  const out = [];
  for (let i = 0; i < statements.length; i++) {
    const r = results[i];
    if (!r) throw new Error('turso: missing result for statement ' + i);
    if (r.type === 'error') throw new Error('turso: ' + (r.error || 'statement failed'));
    if (r.type !== 'ok' || !r.response || r.response.type !== 'execute') {
      throw new Error('turso: unexpected result type ' + (r.type || '?'));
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

/* One statement -> { cols, rows }. */
export async function query(sqlStr, args) {
  const [res] = await pipeline([{ sql: sqlStr, args: (args || []).map(encodeArg) }]);
  return { cols: res.cols, rows: res.rows };
}

/* Statement builder (positional args). */
export const q = (sql, args = []) => ({ sql, args: args.map(encodeArg) });

/* Chunked execution for larger statement lists. */
export async function execBatch(statements, chunkSize) {
  const size = chunkSize || 100;
  let affected = 0;
  for (let i = 0; i < statements.length; i += size) {
    (await pipeline(statements.slice(i, i + size))).forEach(r => { affected += r.affectedRowCount || 0; });
  }
  return affected;
}
