/* Pure bot-message content shared by the Telegram handler and local preview.
 * Bot API 9.4+ supports primary/success/danger inline-button styles. Emoji
 * labels remain useful on older clients; red is reserved for destructive actions. */

export const REMINDER_SECTION = [
  '⏰ 24-HOUR CHECK-IN',
  'Please send /start again after 24 hours.',
  'If Telegram Serverless becomes unresponsive, try /start or another command to reconnect.'
].join('\n');

export const START_TEXT = [
  '🎉 WELCOME TO TILEXAM',
  'Your focused JEE & NEET practice space.',
  '',
  '📚 PRACTICE YOUR WAY',
  '• JEE Main, JEE Advanced & NEET',
  '• Chapters inline or papers grouped by year',
  '• One question at a time, with saved progress',
  '',
  '🏆 YOUR PROGRESS',
  'Your verified profile, XP and saved position stay ready for your next visit.',
  '',
  REMINDER_SECTION,
  '',
  '💬 NEED HELP?',
  'Send /help for commands or /practice to reopen the app.',
  '',
  '👇 Choose a shortcut below'
].join('\n');

export const PRACTICE_TEXT = [
  '🚀 READY TO PRACTICE?',
  'Open Tilexam and choose your exam, chapter or paper.',
  '',
  '📚 CHAPTERS',
  'Browse subjects and chapters without an extra subject screen.',
  '',
  '📄 PAPERS',
  'Open complete papers grouped by year, newest first.',
  '',
  REMINDER_SECTION,
  '',
  '👇 Pick a destination below'
].join('\n');

export const HELP_TEXT = [
  '💬 TILEXAM COMMANDS',
  '',
  '🚀 /start — welcome and app shortcuts',
  '📚 /practice — open practice and your progress',
  '💬 /help — this command guide',
  '🆔 /id — show your numeric Telegram user id',
  '📊 /stats — per-exam question counts (admin only)',
  '',
  '🏆 YOUR PROGRESS',
  'Your verified Telegram identity creates your profile automatically and saves progress for your next visit.',
  '',
  REMINDER_SECTION,
  '',
  '👇 Open a section below'
].join('\n');

export const FALLBACK_TEXT = [
  '💬 TILEXAM',
  'Send /practice to open the question feed, or /help to see all commands.',
  '',
  REMINDER_SECTION
].join('\n');

const DESTINATIONS = [
  { text: '🚀 Open Tilexam', route: '', style: 'primary' },
  { text: '📚 Chapters', route: 'chapters/jee-main', style: 'success' },
  { text: '📄 Papers', route: 'papers/jee-main', style: 'primary' },
  { text: '💾 Saved progress', route: 'saved', style: 'success' },
  { text: '🏆 My profile', route: 'profile', style: 'primary' }
];

export function miniAppRoute(baseUrl, route = '') {
  const base = String(baseUrl || '').replace(/#.*$/, '');
  const cleanRoute = String(route || '').replace(/^#/, '');
  return base + (cleanRoute ? '#' + cleanRoute : '');
}

export function buildAppKeyboard(baseUrl) {
  const button = destination => ({
    text: destination.text,
    style: destination.style,
    web_app: { url: miniAppRoute(baseUrl, destination.route) }
  });
  return {
    inline_keyboard: [
      [button(DESTINATIONS[0])],
      [button(DESTINATIONS[1]), button(DESTINATIONS[2])],
      [button(DESTINATIONS[3]), button(DESTINATIONS[4])]
    ]
  };
}

export const _test = { DESTINATIONS };
