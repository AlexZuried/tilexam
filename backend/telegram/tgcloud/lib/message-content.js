/* Pure bot-message content shared by the Telegram handlers and local preview.
 * Telegram controls the font. Bot API 9.4+ supplies primary/success/danger
 * button colors; older clients show the same clear text labels without styling. */

export const PLAN_CALLBACK_PREFIX = 'tilexam:plan:';
export const PLAN_EXAM_CALLBACK = PLAN_CALLBACK_PREFIX + 'exam';

export function configuredMiniAppUrl(value) {
  const url = String(value || '');
  return /^https:\/\/app\d+\.tgcloud\.ai\/(?:tg\.html)?$/.test(url) ? url : '';
}

export const REMINDER_SECTION = [
  '<b>Coming back later?</b>',
  'If 24 hours have passed, rerun <code>/start</code>.',
  'If the bot stops responding, send <code>/start</code> or another command to reconnect.'
].join('\n');

export const START_TEXT = [
  '<b>Tilexam</b>',
  '<i>Previous-year practice, beautifully focused.</i>',
  '',
  '<b>Your study space</b>',
  'JEE Main · JEE Advanced · NEET',
  '• Inline chapters and year-grouped papers',
  '• One question at a time, with saved progress',
  '',
  '<b>Pick up where you left off</b>',
  'Your verified profile, XP, answers, and exact question position stay ready for your next visit.',
  '',
  REMINDER_SECTION,
  '',
  '<b>Need a shortcut?</b>',
  'Send <code>/plan</code> for a guided session, <code>/practice</code> to practice, or <code>/help</code> for commands.',
  '',
  'Choose your next step:'
].join('\n');

export const PRACTICE_TEXT = [
  '<b>Practice, refined.</b>',
  '<i>Choose a chapter or paper. One question at a time.</i>',
  '',
  '<b>Chapters</b>',
  'Browse sections and chapters without an extra subject screen.',
  '',
  '<b>Papers</b>',
  'Open complete papers grouped by year, newest first.',
  '',
  REMINDER_SECTION,
  '',
  'Choose your next step:'
].join('\n');

export const HELP_TEXT = [
  '<b>Tilexam commands</b>',
  '<i>Everything you need, without the clutter.</i>',
  '',
  '<code>/start</code> — Welcome and app shortcuts',
  '<code>/plan</code> — Build a guided Study Compass session',
  '<code>/practice</code> — Open practice and your progress',
  '<code>/help</code> — This command guide',
  '<code>/id</code> — Show your numeric Telegram user id',
  '<code>/stats</code> — Per-exam question counts (admin only)',
  '',
  '<b>Your progress</b>',
  'Your verified Telegram identity creates your profile automatically and saves progress for your next visit.',
  '',
  REMINDER_SECTION,
  '',
  'Open a section below:'
].join('\n');

export const FALLBACK_TEXT = [
  '<b>Tilexam</b>',
  'Send <code>/practice</code> to open practice or <code>/help</code> to see every command.',
  '',
  REMINDER_SECTION
].join('\n');

const DESTINATIONS = [
  { text: 'Open Tilexam', route: '', style: 'primary' },
  { text: 'Browse chapters', route: 'chapters/jee-main', style: 'success' },
  { text: 'Practice papers', route: 'papers/jee-main', style: 'primary' },
  { text: 'Saved progress', route: 'saved', style: 'success' },
  { text: 'Profile & settings', route: 'profile', style: 'primary' }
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
      [
        { text: 'Plan my session', style: 'primary', callback_data: PLAN_EXAM_CALLBACK },
        button(DESTINATIONS[0])
      ],
      [button(DESTINATIONS[1]), button(DESTINATIONS[2])],
      [button(DESTINATIONS[3]), button(DESTINATIONS[4])]
    ]
  };
}

export const _test = { DESTINATIONS };
