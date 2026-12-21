/* Stateless Study Compass: allowlisted callback data carries only the current
 * exam/mode choice. No profile, answer, or planning data is persisted here. */

import {
  PLAN_CALLBACK_PREFIX, PLAN_EXAM_CALLBACK, miniAppRoute
} from './message-content.js';

const EXAMS = [
  { id: 'jee-main', name: 'JEE Main' },
  { id: 'jee-advanced', name: 'JEE Advanced' },
  { id: 'neet', name: 'NEET' }
];

const MODES = [
  { id: 'chapter', label: 'Learn by chapter', action: 'Start chapter session', route: 'chapters' },
  { id: 'paper', label: 'Test with a paper', action: 'Start paper session', route: 'papers' }
];

export const PLAN_EXAM_TEXT = [
  '<b>Study Compass</b>',
  '<i>Step 1 of 3 · Choose your exam</i>',
  'Which exam are you preparing for? We’ll shape a clear path into your next practice session.'
].join('\n');

export const PLAN_CANCEL_TEXT = [
  '<b>Plan cleared.</b>',
  'No choices were saved. Send <code>/plan</code> whenever you want a fresh Study Compass.'
].join('\n');

function examById(id) { return EXAMS.find(exam => exam.id === id) || null; }
function modeById(id) { return MODES.find(mode => mode.id === id) || null; }

function callbackButton(text, style, data) {
  const button = { text };
  if (style) button.style = style;
  button.callback_data = data;
  return button;
}

function appButton(text, style, baseUrl, route = '') {
  const button = { text };
  if (style) button.style = style;
  button.web_app = { url: miniAppRoute(baseUrl, route) };
  return button;
}

export function planModeText(examId) {
  const exam = examById(examId);
  if (!exam) return '';
  return [
    '<b>' + exam.name + ' selected</b>',
    '<i>Step 2 of 3 · Choose your study style</i>',
    'Learn by chapter for focused practice, or test yourself with a complete paper.'
  ].join('\n');
}

export function planReadyText(examId, modeId) {
  const exam = examById(examId), mode = modeById(modeId);
  if (!exam || !mode) return '';
  const destination = mode.id === 'chapter' ? 'a section and chapter' : 'a year and paper';
  return [
    '<b>Your ' + exam.name + ' ' + mode.id + ' session is ready.</b>',
    '<i>Step 3 of 3 · Open your study space</i>',
    'Choose ' + destination + ' in Tilexam. Your exact question position stays saved for the next visit.'
  ].join('\n');
}

export function buildPlanExamKeyboard(baseUrl) {
  const buttons = EXAMS.map(exam => callbackButton(
    exam.name, 'primary', PLAN_CALLBACK_PREFIX + 'mode:' + exam.id
  ));
  return { inline_keyboard: [
    [buttons[0], buttons[1]],
    [buttons[2], appButton('Open Tilexam', '', baseUrl)]
  ] };
}

export function buildPlanModeKeyboard(examId) {
  const exam = examById(examId);
  if (!exam) return { inline_keyboard: [] };
  const openPrefix = PLAN_CALLBACK_PREFIX + 'open:' + exam.id + ':';
  return { inline_keyboard: [
    [callbackButton(MODES[0].label, 'primary', openPrefix + MODES[0].id)],
    [callbackButton(MODES[1].label, 'primary', openPrefix + MODES[1].id)],
    [
      callbackButton('Back', '', PLAN_EXAM_CALLBACK),
      callbackButton('Clear plan', 'danger', PLAN_CALLBACK_PREFIX + 'cancel')
    ]
  ] };
}

export function buildPlanReadyKeyboard(baseUrl, examId, modeId) {
  const exam = examById(examId), mode = modeById(modeId);
  if (!exam || !mode) return { inline_keyboard: [] };
  return { inline_keyboard: [
    [appButton(mode.action, 'success', baseUrl, mode.route + '/' + exam.id)],
    [
      callbackButton('Change study style', '', PLAN_CALLBACK_PREFIX + 'mode:' + exam.id),
      callbackButton('Clear plan', 'danger', PLAN_CALLBACK_PREFIX + 'cancel')
    ]
  ] };
}

export function buildPlanCancelKeyboard(baseUrl) {
  return { inline_keyboard: [[
    callbackButton('Plan again', 'primary', PLAN_EXAM_CALLBACK),
    appButton('Open Tilexam', '', baseUrl)
  ]] };
}

export function resolvePlanCallback(data, baseUrl) {
  if (typeof data !== 'string' || !data || data.length > 64 || !data.startsWith(PLAN_CALLBACK_PREFIX)) return null;
  const parts = data.slice(PLAN_CALLBACK_PREFIX.length).split(':');

  if (parts.length === 1 && parts[0] === 'exam') {
    return { step: 'exam', notice: 'Choose your exam', text: PLAN_EXAM_TEXT,
      reply_markup: buildPlanExamKeyboard(baseUrl) };
  }
  if (parts.length === 1 && parts[0] === 'cancel') {
    return { step: 'cancel', notice: 'Plan cleared', text: PLAN_CANCEL_TEXT,
      reply_markup: buildPlanCancelKeyboard(baseUrl) };
  }
  if (parts.length === 2 && parts[0] === 'mode' && examById(parts[1])) {
    const exam = examById(parts[1]);
    return { step: 'mode', notice: exam.name + ' selected', text: planModeText(exam.id),
      reply_markup: buildPlanModeKeyboard(exam.id) };
  }
  if (parts.length === 3 && parts[0] === 'open' && examById(parts[1]) && modeById(parts[2])) {
    const exam = examById(parts[1]), mode = modeById(parts[2]);
    return { step: 'ready', notice: 'Your session is ready', text: planReadyText(exam.id, mode.id),
      reply_markup: buildPlanReadyKeyboard(baseUrl, exam.id, mode.id) };
  }
  return null;
}

export const _test = { EXAMS, MODES };
