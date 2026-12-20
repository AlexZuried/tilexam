/* Server-side counterpart of frontend TgStore.marksFor. The generated table is
 * versioned with the corpus; legacy rows still prefer their original marks. */

import { MARKING_SCHEMES } from './marking-schemes.js';

export function validMarks(value) {
  return Array.isArray(value) && value.length === 2 && value.every(Number.isFinite)
    ? value.map(Number) : null;
}

function slug(value) {
  return String(value == null ? '' : value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function own(object, key) {
  return object && Object.prototype.hasOwnProperty.call(object, key) ? object[key] : null;
}

export function resolveMarks(exam, paperId, subject, questionId, fallback, preferTable = false) {
  const paper = own(MARKING_SCHEMES.papers, slug(exam) + '/' + paperId) || {};
  const exception = own(paper.exceptions, String(subject || '') + '/' + String(questionId == null ? '' : questionId));
  const key = exception || own(paper, 'default') || own(MARKING_SCHEMES.exams, exam);
  const fromTable = validMarks(own(MARKING_SCHEMES.schemes, key));
  const original = validMarks(fallback);
  // Slim/normalized rows use the corpus-versioned rule. Legacy rows retain
  // their source marks even if a generated table has not been refreshed yet.
  return (preferTable && fromTable) || original || fromTable || [1, 0];
}

export function withMarkingRules(raw, metadata, normalized) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const source = metadata || {};
  const marks = resolveMarks(source.exam, source.paperId, source.subject, raw.id, raw.marks, !!normalized);
  return Object.assign({}, raw, { marks });
}

export function scoreForGrade(grade, marks) {
  const valid = validMarks(marks) || [1, 0];
  return {
    marks: valid,
    score: grade && grade.gradeable ? Number(grade.correct ? valid[0] : valid[1]) : 0
  };
}
