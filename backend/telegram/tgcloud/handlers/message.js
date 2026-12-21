/* Update handler: incoming messages.
   /start and /practice reply with sectioned Mini App shortcuts; /plan opens
   the guided Study Compass; /help lists every bot command; /id tells you your
   numeric Telegram user id (set it as ADMIN_ID in tgcloud/lib/turso-config.js to become
   the admin); /stats shows per-exam question counts to the ADMIN ONLY.
   The Mini App creates a profile and saves progress on the first verified visit.
   The bot token is NOT in this code - api.* calls run on Telegram's own
   infrastructure with the platform's own credentials. */

import { api } from 'sdk';
import { isAdmin, MINI_APP_URL } from '../lib/turso-config.js';
import { configured, query } from '../lib/turso.js';
import {
  START_TEXT, PRACTICE_TEXT, HELP_TEXT, FALLBACK_TEXT,
  buildAppKeyboard, configuredMiniAppUrl
} from '../lib/message-content.js';
import { PLAN_EXAM_TEXT, buildPlanExamKeyboard } from '../lib/study-planner.js';

/* Must match the Mini App URL set in BotFather (docs/telegram.md). Endpoint
   calls use the page's own origin, so a Pages/frontend + Telegram/API split is
   intentionally rejected instead of producing HTTP 405 for every endpoint. */
const CONFIGURED_MINI_APP_URL = configuredMiniAppUrl(MINI_APP_URL);

async function sendAppMessage(message, text, replyMarkup) {
  const chatId = message.chat.id;
  if (!CONFIGURED_MINI_APP_URL) {
    const admin = isAdmin(message.from || {});
    await api.sendMessage({
      chat_id: chatId,
      text: admin
        ? 'Admin configuration error: MINI_APP_URL is missing or is not https://app<app_id>.tgcloud.ai/. Build and deploy the static Mini App with npm run tg:push, then set the same URL in BotFather. The current split host cannot serve POST /api endpoints.'
        : 'The Mini App is temporarily unavailable because its hosting is not configured. Please contact the bot administrator.'
    });
    return;
  }
  await api.sendMessage({
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    reply_markup: replyMarkup || buildAppKeyboard(CONFIGURED_MINI_APP_URL)
  });
}

export default async function (message) {
  const chatId = message.chat.id;
  const from = message.from || {};
  const text = (message.text || '').trim();
  const lower = text.toLowerCase();

  if (lower.startsWith('/start')) {
    await sendAppMessage(message, START_TEXT);
    return;
  }

  if (lower.startsWith('/plan')) {
    if (message.chat.type && message.chat.type !== 'private') {
      await api.sendMessage({
        chat_id: chatId,
        text: '<b>Study Compass</b>\nOpen a private chat with Tilexam to build your guided session.',
        parse_mode: 'HTML'
      });
      return;
    }
    await sendAppMessage(message, PLAN_EXAM_TEXT, buildPlanExamKeyboard(CONFIGURED_MINI_APP_URL));
    return;
  }

  if (lower.startsWith('/practice')) {
    await sendAppMessage(message, PRACTICE_TEXT);
    return;
  }

  if (lower.startsWith('/help')) {
    await sendAppMessage(message, HELP_TEXT);
    return;
  }

  if (lower.startsWith('/id')) {
    await api.sendMessage({
      chat_id: chatId,
      text: 'Your Telegram user id: ' + (from.id || 'unknown') +
        '\nPut this number in ADMIN_ID (backend/telegram/tgcloud/lib/turso-config.js) to make yourself the admin.'
    });
    return;
  }

  if (lower.startsWith('/stats')) {
    if (!isAdmin(from)) {
      await api.sendMessage({ chat_id: chatId, text: 'Question counts are visible to the admin only.' });
      return;
    }
    if (!configured()) {
      await api.sendMessage({ chat_id: chatId, text: 'Database not configured yet - fill tgcloud/lib/turso-config.js locally and run npx tgcloud push tgcloud.' });
      return;
    }
    const res = await query('SELECT exam, COUNT(*) FROM questions GROUP BY exam');
    const lines = res.rows.map(r => r[0] + ': ' + Number(r[1]).toLocaleString() + ' questions');
    await api.sendMessage({
      chat_id: chatId,
      text: lines.length ? 'Question bank:\n' + lines.join('\n') : 'The database has no questions yet.'
    });
    return;
  }

  if (text) {
    await sendAppMessage(message, FALLBACK_TEXT);
  }
}
