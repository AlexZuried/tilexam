/* Read-only, server-authorized admin overview for the Mini App.
 * Role delegation and member-number approval are intentionally left for the
 * controlled RBAC phase described in ideas.md. */

import { db, EndpointError } from 'sdk';
import { desc } from 'sdk/db';
import { telegramAttempts, telegramProfiles } from '../schema.js';
import { configured, query } from '../lib/turso.js';
import { isAdmin } from '../lib/turso-config.js';
import { adminProfileView, ensureTelegramProfile, requireTelegramUser } from '../lib/users.js';

export default async function (input, ctx) {
  const { user, chat } = requireTelegramUser(ctx);
  if (!isAdmin(user)) {
    throw new EndpointError('Top-admin access required.', { code: 'FORBIDDEN' });
  }
  await ensureTelegramProfile(user, chat);

  const [users, attempts, recent] = await Promise.all([
    db.$count(telegramProfiles),
    db.$count(telegramAttempts),
    db.select().from(telegramProfiles).orderBy(desc(telegramProfiles.createdAt)).limit(50).all()
  ]);

  let exams = null;
  if (configured()) {
    try {
      const result = await query('SELECT exam, COUNT(*) FROM questions GROUP BY exam');
      exams = {};
      result.rows.forEach(row => { exams[row[0]] = Number(row[1]) || 0; });
    } catch (error) {
      /* The profile database is still useful if the question DB is offline. */
      console.warn('Tilexam: admin question counts unavailable:', error && error.message);
    }
  }

  return {
    ok: true,
    totals: { users: Number(users) || 0, attempts: Number(attempts) || 0 },
    exams,
    recentUsers: recent.map(adminProfileView),
    generatedAt: Math.floor(Date.now() / 1000)
  };
}
