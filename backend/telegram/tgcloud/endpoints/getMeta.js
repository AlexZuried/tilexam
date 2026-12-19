/* getMeta - Mini App tab metadata and server-verified profile summary.
 * Per-exam QUESTION COUNTS remain admin-only.  Profile/progress creation lives
 * in Serverless SQLite; question counts still come from Turso. */

import { EndpointError } from 'sdk';
import { configured, pipeline, q } from '../lib/turso.js';
import { isAdmin } from '../lib/turso-config.js';
import { ensureTelegramProfileBestEffort, publicProfile, requireTelegramUser } from '../lib/users.js';

export default async function (input, ctx) {
  const { user, chat } = requireTelegramUser(ctx);
  if (!configured()) {
    throw new EndpointError('Database not configured on the bot backend yet.', { code: 'DB_NOT_CONFIGURED' });
  }
  const row = await ensureTelegramProfileBestEffort(user, chat);
  const userView = row ? publicProfile(row, user) : {
    username: user.username ? String(user.username).trim() : '',
    displayName: [user.first_name, user.last_name].filter(Boolean).join(' ') || user.username || 'Telegram learner',
    isAdmin: isAdmin(user)
  };

  if (isAdmin(user)) {
    const [metaRes] = await pipeline([q('SELECT exam, COUNT(*) FROM questions GROUP BY exam')]);
    const exams = {};
    metaRes.rows.forEach(r => { exams[r[0]] = Number(r[1]) || 0; });
    return { ok: true, user: userView, exams };
  }

  return { ok: true, user: userView };
}
