/* Restore saved chapter/paper positions after local browser cache is cleared. */

import { desc, eq } from 'sdk/db';
import { db } from 'sdk';
import { telegramSessions } from '../schema.js';
import { ensureTelegramProfile, requireTelegramUser } from '../lib/users.js';
import { sessionView } from '../lib/sessions.js';

export default async function (input, ctx) {
  const { user, chat } = requireTelegramUser(ctx);
  const profile = await ensureTelegramProfile(user, chat);
  const rows = await db.select().from(telegramSessions)
    .where(eq(telegramSessions.accountId, profile.accountId))
    .orderBy(desc(telegramSessions.updatedAt)).limit(30).all();
  return { ok: true, sessions: rows.map(sessionView) };
}
