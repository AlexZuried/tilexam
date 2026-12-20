/* Read both the original corpus and the opt-in normalized/slim corpus.
 * Every batch uses one Turso pipeline request; no browser credentials exist. */

import { QUESTION_STORAGE } from './turso-config.js';
import { query } from './turso.js';
import { slimPayload } from './catalog.js';
import { withQuestionType } from './answers.js';
import { withMarkingRules } from './marking.js';

export function normalizedStorage() {
  return QUESTION_STORAGE === 'normalized';
}

export function parseQuestionPayload(text, type) {
  try {
    const parsed = JSON.parse(text);
    return withQuestionType(parsed, type);
  } catch (error) {
    return null;
  }
}

function placeholders(values) {
  return values.map(() => '?').join(',');
}

/* Return source-shaped questions for server grading. withQuestionType restores
 * the relocated type column; normalized rows also recover their versioned
 * exam/paper/subject/question marking rule without reading legacy payloads. */
export async function rawQuestionsByUids(uids) {
  const unique = Array.from(new Set((uids || []).filter(uid => typeof uid === 'string' && uid)));
  const result = new Map();
  if (!unique.length) return result;
  const normalized = normalizedStorage();
  const sql = normalized
    ? 'SELECT uid, payload, type, exam, paper_id, subject FROM catalog_questions WHERE uid IN (' + placeholders(unique) + ')'
    : 'SELECT uid, data, type, exam, paper_id, subject FROM questions WHERE uid IN (' + placeholders(unique) + ')';
  const response = await query(sql, unique);
  response.rows.forEach(row => {
    const parsed = parseQuestionPayload(row[1], row[2]);
    const raw = withMarkingRules(parsed, { exam: row[3], paperId: row[4], subject: row[5] }, normalized);
    if (raw) result.set(row[0], raw);
  });
  return result;
}

/* Exported for importer/fixtures that need to verify the exact payload codec. */
export { slimPayload };
