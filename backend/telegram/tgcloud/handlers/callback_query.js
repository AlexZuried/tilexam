/* Inline-button updates for the stateless Study Compass. Telegram routes
 * CallbackQuery payloads here; always acknowledge them to stop the client's
 * progress indicator, including stale or malformed buttons. */

import { api } from 'sdk';
import { isAdmin, MINI_APP_URL } from '../lib/turso-config.js';
import { configuredMiniAppUrl, PLAN_CALLBACK_PREFIX } from '../lib/message-content.js';
import { resolvePlanCallback } from '../lib/study-planner.js';

const CONFIGURED_MINI_APP_URL = configuredMiniAppUrl(MINI_APP_URL);

async function answer(query, text = '', showAlert = false) {
  const payload = { callback_query_id: query.id };
  if (text) payload.text = text;
  if (showAlert) payload.show_alert = true;
  await api.answerCallbackQuery(payload);
}

export default async function (callbackQuery) {
  const query = callbackQuery || {};
  if (!query.id) return;
  const data = typeof query.data === 'string' ? query.data : '';

  if (!data.startsWith(PLAN_CALLBACK_PREFIX)) {
    await answer(query, 'This button is no longer available.');
    return;
  }

  const message = query.message, chat = message && message.chat;
  if (!message || !chat || message.message_id == null) {
    await answer(query, 'This planner message is unavailable. Send /plan to start again.', true);
    return;
  }
  if (chat.type && chat.type !== 'private') {
    await answer(query, 'Study Compass opens Tilexam in a private chat. Please message the bot directly.', true);
    return;
  }
  if (!CONFIGURED_MINI_APP_URL) {
    const admin = isAdmin(query.from || {});
    await answer(query, admin
      ? 'Study Compass is unavailable: MINI_APP_URL is missing or invalid. Redeploy the same-origin Mini App.'
      : 'Study Compass is temporarily unavailable. Please contact the bot administrator.', true);
    return;
  }

  const step = resolvePlanCallback(data, CONFIGURED_MINI_APP_URL);
  if (!step) {
    await answer(query, 'This Study Compass option is unavailable. Send /plan to start again.');
    return;
  }

  // Acknowledge before editing so a slow edit never leaves a spinner running.
  await answer(query, step.notice);
  await api.editMessageText({
    chat_id: chat.id,
    message_id: message.message_id,
    text: step.text,
    parse_mode: 'HTML',
    reply_markup: step.reply_markup
  });
}
