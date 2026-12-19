/* Return the verified Telegram user's safe profile and progress.
 * The first call creates the profile automatically; no client-supplied user
 * id, chat id, role, XP, or correctness value is trusted. */

import { ensureTelegramProfile, profilePayload, requireTelegramUser } from '../lib/users.js';

export default async function (input, ctx) {
  const { user, chat } = requireTelegramUser(ctx);
  const row = await ensureTelegramProfile(user, chat);
  if (!row) {
    throw new Error('Telegram profile upsert returned no row');
  }
  return profilePayload(row, user);
}
