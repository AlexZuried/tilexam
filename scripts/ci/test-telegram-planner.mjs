#!/usr/bin/env node
/* Offline Study Compass protocol and CallbackQuery handler tests. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tgcloud = path.join(ROOT, 'backend', 'telegram', 'tgcloud');
const paths = {
  content: path.join(tgcloud, 'lib', 'message-content.js'),
  planner: path.join(tgcloud, 'lib', 'study-planner.js'),
  handler: path.join(tgcloud, 'handlers', 'callback_query.js')
};
const sources = Object.fromEntries(Object.entries(paths).map(([name, file]) => [name, fs.readFileSync(file, 'utf8')]));
const validUrl = 'https://app123.tgcloud.ai/';
const plain = value => JSON.parse(JSON.stringify(value));

async function loadPlanner(miniAppUrl = validUrl, adminId = '123456') {
  const answers = [], edits = [], calls = [];
  const api = {
    async answerCallbackQuery(payload) { answers.push(plain(payload)); calls.push('answerCallbackQuery'); return { ok: true }; },
    async editMessageText(payload) { edits.push(plain(payload)); calls.push('editMessageText'); return { ok: true }; }
  };
  const context = vm.createContext({ console });
  const sdk = new vm.SyntheticModule(['api'], function () { this.setExport('api', api); }, { context, identifier: 'sdk' });
  const config = new vm.SyntheticModule(['isAdmin', 'MINI_APP_URL'], function () {
    this.setExport('isAdmin', user => !!adminId && String(user && user.id) === adminId);
    this.setExport('MINI_APP_URL', miniAppUrl);
  }, { context, identifier: 'turso-config' });
  const modules = {
    content: new vm.SourceTextModule(sources.content, { context, identifier: paths.content }),
    planner: new vm.SourceTextModule(sources.planner, { context, identifier: paths.planner }),
    handler: new vm.SourceTextModule(sources.handler, { context, identifier: paths.handler })
  };
  await modules.handler.link(async specifier => {
    if (specifier === 'sdk') return sdk;
    if (specifier === '../lib/turso-config.js') return config;
    if (specifier === '../lib/message-content.js' || specifier === './message-content.js') return modules.content;
    if (specifier === '../lib/study-planner.js') return modules.planner;
    throw new Error('Unexpected planner import: ' + specifier);
  });
  await modules.handler.evaluate();
  return { handler: modules.handler.namespace.default, planner: modules.planner.namespace, answers, edits, calls };
}

function verifyKeyboard(keyboard) {
  assert.ok(Array.isArray(keyboard.inline_keyboard) && keyboard.inline_keyboard.length > 0);
  const actions = ['callback_data', 'web_app', 'url', 'login_url', 'switch_inline_query',
    'switch_inline_query_current_chat', 'switch_inline_query_chosen_chat', 'copy_text', 'callback_game', 'pay'];
  for (const button of keyboard.inline_keyboard.flat()) {
    assert.ok(button.text && typeof button.text === 'string');
    assert.ok(!button.style || ['primary', 'success', 'danger'].includes(button.style), 'unknown button style');
    assert.equal(actions.filter(field => button[field] != null).length, 1, 'button must have exactly one action: ' + button.text);
    assert.equal(button.icon_custom_emoji_id, undefined, 'custom emoji eligibility must not be assumed');
    if (button.callback_data) {
      assert.ok(Buffer.byteLength(button.callback_data) >= 1 && Buffer.byteLength(button.callback_data) <= 64);
      assert.ok(button.callback_data.startsWith('tilexam:plan:'));
    }
    if (button.web_app) assert.ok(button.web_app.url.startsWith('https://app123.tgcloud.ai/'));
  }
}

const query = (data, extra = {}) => Object.assign({
  id: 'callback-1', from: { id: 999 },
  message: { message_id: 77, chat: { id: 42, type: 'private' } }, data
}, extra);

const pure = await loadPlanner();
const resolve = (data, base = validUrl) => {
  const value = pure.planner.resolvePlanCallback(data, base);
  return value ? plain(value) : null;
};
const exams = Array.from(pure.planner._test.EXAMS, exam => plain(exam));
const modes = Array.from(pure.planner._test.MODES, mode => plain(mode));
const validCallbacks = ['tilexam:plan:exam', 'tilexam:plan:cancel'];

const examStep = resolve('tilexam:plan:exam');
assert.equal(examStep.step, 'exam');
assert.ok(examStep.text.includes('Step 1 of 3'));
assert.deepEqual(examStep.reply_markup.inline_keyboard.map(row => row.length), [2, 2]);
verifyKeyboard(examStep.reply_markup);

const cancelStep = resolve('tilexam:plan:cancel');
assert.equal(cancelStep.step, 'cancel');
assert.ok(cancelStep.text.includes('No choices were saved.'));
assert.equal(cancelStep.reply_markup.inline_keyboard[0][0].callback_data, 'tilexam:plan:exam');
verifyKeyboard(cancelStep.reply_markup);

for (const exam of exams) {
  const modeCallback = 'tilexam:plan:mode:' + exam.id;
  validCallbacks.push(modeCallback);
  const modeStep = resolve(modeCallback);
  assert.equal(modeStep.step, 'mode');
  assert.ok(modeStep.text.includes(exam.name) && modeStep.text.includes('Step 2 of 3'));
  assert.deepEqual(modeStep.reply_markup.inline_keyboard.map(row => row.length), [1, 1, 2]);
  const modeButtons = modeStep.reply_markup.inline_keyboard.flat();
  assert.deepEqual(modeButtons.map(button => button.style), ['primary', 'primary', undefined, 'danger']);
  assert.equal(modeButtons[2].callback_data, 'tilexam:plan:exam');
  assert.equal(modeButtons[3].callback_data, 'tilexam:plan:cancel');
  verifyKeyboard(modeStep.reply_markup);

  for (const mode of modes) {
    const openCallback = 'tilexam:plan:open:' + exam.id + ':' + mode.id;
    validCallbacks.push(openCallback);
    const ready = resolve(openCallback);
    assert.equal(ready.step, 'ready');
    assert.ok(ready.text.includes(exam.name) && ready.text.includes(mode.id + ' session'));
    const buttons = ready.reply_markup.inline_keyboard.flat();
    assert.equal(buttons[0].style, 'success', 'starting a session should use positive green');
    assert.equal(buttons[0].web_app.url, validUrl + '#' + mode.route + '/' + exam.id);
    assert.equal(buttons[1].style, undefined, 'changing style is a neutral action');
    assert.equal(buttons[2].style, 'danger', 'clearing a plan should be the only red action');
    assert.equal(buttons[2].callback_data, 'tilexam:plan:cancel');
    verifyKeyboard(ready.reply_markup);
  }
}

for (const invalid of [null, '', 'tilexam:plan:', 'tilexam:plan:unknown', 'tilexam:plan:mode:unknown',
  'tilexam:plan:open:jee-main:unknown', 'tilexam:plan:open:jee-main:chapter:extra',
  'Tilexam:plan:exam', 'tilexam:plan:exam:' + 'x'.repeat(65)]) {
  assert.equal(resolve(invalid), null, 'unsafe callback was accepted: ' + invalid);
}
const aliasReady = resolve('tilexam:plan:open:jee-advanced:chapter', 'https://app123.tgcloud.ai/tg.html');
assert.equal(aliasReady.reply_markup.inline_keyboard[0][0].web_app.url,
  'https://app123.tgcloud.ai/tg.html#chapters/jee-advanced');

// Every valid callback is acknowledged before its message edit.
for (const data of validCallbacks) {
  const app = await loadPlanner();
  await app.handler(query(data));
  assert.deepEqual(app.calls, ['answerCallbackQuery', 'editMessageText'], data + ' was not acknowledged first');
  assert.equal(app.answers.length, 1);
  assert.equal(app.answers[0].callback_query_id, 'callback-1');
  assert.ok(app.answers[0].text.length <= 200, 'callback notice exceeds Telegram limit');
  assert.equal(app.edits.length, 1);
  assert.equal(app.edits[0].chat_id, 42);
  assert.equal(app.edits[0].message_id, 77);
  assert.equal(app.edits[0].parse_mode, 'HTML');
  verifyKeyboard(app.edits[0].reply_markup);
}

for (const data of ['other:action', 'tilexam:plan:mode:unknown', 'tilexam:plan:open:jee-main:invalid']) {
  const app = await loadPlanner();
  await app.handler(query(data));
  assert.equal(app.answers.length, 1, 'stale callback was not acknowledged');
  assert.equal(app.edits.length, 0, 'stale callback edited a message');
  assert.ok(app.answers[0].text.includes('no longer available') || app.answers[0].text.includes('unavailable'));
}

{
  const app = await loadPlanner();
  await app.handler(query('tilexam:plan:exam', { message: { message_id: 77, chat: { id: 42, type: 'group' } } }));
  assert.equal(app.edits.length, 0);
  assert.equal(app.answers[0].show_alert, true);
  assert.ok(app.answers[0].text.includes('private chat'));
}
{
  const app = await loadPlanner();
  const missing = query('tilexam:plan:exam'); delete missing.message;
  await app.handler(missing);
  assert.equal(app.edits.length, 0);
  assert.equal(app.answers[0].show_alert, true);
}
{
  const app = await loadPlanner();
  await app.handler(query('tilexam:plan:exam', { id: '' }));
  assert.deepEqual(app.calls, [], 'missing callback id should not edit or call the API');
}
for (const fromId of [123456, 999]) {
  const app = await loadPlanner('https://maxelit.pages.dev/tg.html');
  await app.handler(query('tilexam:plan:exam', { from: { id: fromId } }));
  assert.equal(app.edits.length, 0);
  assert.equal(app.answers[0].show_alert, true);
  assert.equal(JSON.stringify(app.answers).includes('maxelit.pages.dev'), false, 'raw misconfigured URL was echoed');
  assert.equal(app.answers[0].text.includes('MINI_APP_URL'), fromId === 123456, 'admin/learner configuration detail leaked');
}

console.log('Study Compass tests passed: ' + validCallbacks.length + ' valid flows, semantic colors, safe deep links, callback limits, acknowledgement order, and stale/group/config handling.');
