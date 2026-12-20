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
  return { sessionId, selection, position: (selection.page - 1) * selection.limit };
}

export function sessionView(row) {
  const limit = Math.max(1, Math.min(10, Number(row.pageSize) || 10));
  const position = Math.max(0, Number(row.position) || 0);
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
    limit,
    createdAt: Number(row.createdAt) || 0,
    updatedAt: Number(row.updatedAt) || 0
  };
}
