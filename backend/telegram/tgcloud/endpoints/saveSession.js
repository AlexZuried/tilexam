/* Save one resumable selection for the verified account. Session ids are
 * random client-generated keys; ownership is checked before every upsert. */

import { eq } from 'sdk/db';
import { db, EndpointError } from 'sdk';
import { telegramSessions } from '../schema.js';
import { ensureTelegramProfile, requireTelegramUser } from '../lib/users.js';
import { sessionInput, sessionView } from '../lib/sessions.js';

export default async function (input, ctx) {
  const { user, chat } = requireTelegramUser(ctx);
  const valid = sessionInput(input);
  const profile = await ensureTelegramProfile(user, chat);
  const existing = await db.select().from(telegramSessions)
    .where(eq(telegramSessions.id, valid.sessionId)).get();
  if (existing && Number(existing.accountId) !== Number(profile.accountId)) {
    throw new EndpointError('This saved-session id belongs to another account.', { code: 'SESSION_CONFLICT' });
  }
  const now = Math.floor(Date.now() / 1000);
  const selection = valid.selection;
  const values = {
    id: valid.sessionId,
    accountId: profile.accountId,
    mode: selection.mode,
    exam: selection.exam,
    subject: selection.subject,
    chapter: selection.chapter,
    paperId: selection.paperId,
    year: selection.year,
    type: selection.type,
    questionType: selection.questionType,
    position: valid.position,
    pageSize: selection.limit,
    createdAt: existing ? Number(existing.createdAt) || now : now,
    updatedAt: now
  };
  const mutable = Object.assign({}, values);
  delete mutable.id;
  delete mutable.accountId;
  delete mutable.createdAt;
  await db.insert(telegramSessions).values(values)
    .onConflictDoUpdate({ target: telegramSessions.id, set: mutable }).run();
  return { ok: true, session: sessionView(values) };
}
