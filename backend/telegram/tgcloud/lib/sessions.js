/* Safe validation/view helpers for resumable Telegram sessions. */

import { EndpointError } from 'sdk';
import { normalizeSelection } from './catalog.js';

export function sessionInput(input) {
  const sessionId = String(input && input.sessionId || '');
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(sessionId)) {
    throw new EndpointError('Invalid saved-session id.', { code: 'INVALID_SESSION' });
  }
  const selection = normalizeSelection(input);
  if (!selection) throw new EndpointError('Invalid saved-session selection.', { code: 'INVALID_SESSION' });
  const rawIndex = Math.floor(Number(input && input.index) || 0);
  const index = Number.isFinite(rawIndex) ? Math.max(0, Math.min(selection.limit - 1, rawIndex)) : 0;
  // Reuse the existing position column: older rows naturally resume at index
  // zero, while new rows restore the exact question without a schema migration.
  return { sessionId, selection, index, position: (selection.page - 1) * selection.limit + index };
}

export function sessionView(row) {
  const limit = Math.max(1, Math.min(10, Number(row.pageSize) || 10));
  const position = Math.max(0, Math.floor(Number(row.position) || 0));
  const index = position % limit;
  return {
    sessionId: row.id,
    mode: row.mode,
    exam: row.exam,
    subject: row.subject || '',
    chapter: row.chapter || '',
    paperId: row.paperId || '',
    year: row.year || '',
    type: row.type || '',
    questionType: row.questionType || '',
    position,
    page: Math.floor(position / limit) + 1,
    index,
    limit,
    createdAt: Number(row.createdAt) || 0,
    updatedAt: Number(row.updatedAt) || 0
  };
}
