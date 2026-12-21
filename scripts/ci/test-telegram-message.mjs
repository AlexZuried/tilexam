#!/usr/bin/env node
/* Offline bot-entry URL tests for the Telegram message handler. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const handlerPath = path.join(ROOT, 'backend', 'telegram', 'tgcloud', 'handlers', 'message.js');
const handlerSource = fs.readFileSync(handlerPath, 'utf8');
const contentPath = path.join(ROOT, 'backend', 'telegram', 'tgcloud', 'lib', 'message-content.js');
const contentSource = fs.readFileSync(contentPath, 'utf8');
const plannerPath = path.join(ROOT, 'backend', 'telegram', 'tgcloud', 'lib', 'study-planner.js');
const plannerSource = fs.readFileSync(plannerPath, 'utf8');

async function loadHandler(miniAppUrl, adminId = '123456') {
  const sent = [];
  const api = {
    async sendMessage(payload) { sent.push(payload); return { ok: true }; }
  };
  const context = vm.createContext({ console });
  const sdk = new vm.SyntheticModule(['api'], function () {
    this.setExport('api', api);
  }, { context, identifier: 'sdk' });
  const config = new vm.SyntheticModule(['isAdmin', 'MINI_APP_URL'], function () {
    this.setExport('isAdmin', user => !!adminId && String(user && user.id) === adminId);
    this.setExport('MINI_APP_URL', miniAppUrl);
  }, { context, identifier: 'turso-config' });
  const turso = new vm.SyntheticModule(['configured', 'query'], function () {
    this.setExport('configured', () => false);
    this.setExport('query', async () => { throw new Error('Unexpected query in message URL test'); });
  }, { context, identifier: 'turso' });
  const content = new vm.SourceTextModule(contentSource, { context, identifier: contentPath });
  const planner = new vm.SourceTextModule(plannerSource, { context, identifier: plannerPath });
  const handler = new vm.SourceTextModule(handlerSource, { context, identifier: handlerPath });
  await handler.link(async specifier => {
    if (specifier === 'sdk') return sdk;
    if (specifier === '../lib/turso-config.js') return config;
    if (specifier === '../lib/turso.js') return turso;
    if (specifier === '../lib/message-content.js' || specifier === './message-content.js') return content;
    if (specifier === '../lib/study-planner.js') return planner;
    throw new Error(`Unexpected handler import: ${specifier}`);
  });
  await handler.evaluate();
  return { handler: handler.namespace.default, sent };
}

function plainText(value) {
  return String(value).replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}

const validUrl = 'https://app123.tgcloud.ai/';
const valid = await loadHandler(validUrl);
const messages = new Map();
for (const text of ['/start', '/practice', '/help', 'open the app']) {
  await valid.handler({ chat: { id: 42 }, from: { id: 999 }, text });
  const message = valid.sent.at(-1);
  messages.set(text, message);
  const plain = plainText(message.text);
  assert.equal(message.parse_mode, 'HTML', `${text} did not enable native Telegram formatting`);
  const tags = Array.from(message.text.matchAll(/<\/?([a-z][a-z0-9]*)>/g), match => match[1]);
  assert.ok(tags.length && tags.every(tag => ['b', 'i', 'code'].includes(tag)), `${text} used unsupported formatting`);
  assert.ok(tags.includes('b') && tags.includes('code'), `${text} omitted bold headings or command typography`);
  assert.equal(/[\u{1F300}-\u{1FAFF}]/u.test(message.text), false, `${text} reintroduced emoji clutter`);
  const rows = message.reply_markup.inline_keyboard;
  assert.equal(rows.length, 3, `${text} did not return separate keyboard sections`);
  assert.deepEqual(Array.from(rows, row => row.length), [2, 2, 2]);
  const buttons = rows.flat();
  assert.equal(buttons.length, 6);
  assert.deepEqual(Array.from(buttons, button => button.text), [
    'Plan my session', 'Open Tilexam', 'Browse chapters', 'Practice papers', 'Saved progress', 'Profile & settings'
  ]);
  assert.deepEqual({ ...buttons[0] }, { text: 'Plan my session', style: 'primary', callback_data: 'tilexam:plan:exam' });
  assert.deepEqual(Array.from(buttons.slice(1), button => button.web_app.url), [
    validUrl,
    validUrl + '#chapters/jee-main',
    validUrl + '#papers/jee-main',
    validUrl + '#saved',
    validUrl + '#profile'
  ]);
  assert.deepEqual(Array.from(buttons, button => button.style), ['primary', 'primary', 'success', 'primary', 'success', 'primary']);
  assert.ok(buttons.every(button => !/[\u{1F300}-\u{1FAFF}]/u.test(button.text)), `${text} reintroduced emoji button clutter`);
  assert.ok(buttons.every(button => !button.callback_data || Buffer.byteLength(button.callback_data) <= 64), `${text} exceeded callback_data limits`);
  assert.ok(plain.includes('If 24 hours have passed, rerun /start.'), `${text} omitted the conditional 24-hour instruction`);
  assert.ok(plain.includes('If the bot stops responding,'), `${text} omitted the unresponsive-bot recovery instruction`);
  assert.ok(plain.includes('another command to reconnect'), `${text} omitted the reconnect explanation`);
  assert.ok(plain.includes('/start or another command'), `${text} omitted the alternative-command recovery instruction`);
  assert.ok(plain.length <= 4096, 'Telegram message text limit exceeded');
}
await valid.handler({ chat: { id: 42 }, from: { id: 999 }, text: '/plan' });
const plan = valid.sent.at(-1);
assert.equal(plan.parse_mode, 'HTML');
assert.ok(plan.text.includes('<b>Study Compass</b>') && plan.text.includes('Step 1 of 3'));
assert.deepEqual(Array.from(plan.reply_markup.inline_keyboard, row => row.length), [2, 2]);
const planButtons = plan.reply_markup.inline_keyboard.flat();
assert.deepEqual(Array.from(planButtons, button => button.text), ['JEE Main', 'JEE Advanced', 'NEET', 'Open Tilexam']);
assert.deepEqual(Array.from(planButtons.slice(0, 3), button => button.callback_data), [
  'tilexam:plan:mode:jee-main', 'tilexam:plan:mode:jee-advanced', 'tilexam:plan:mode:neet'
]);
assert.equal(planButtons[3].web_app.url, validUrl);
assert.equal(planButtons[3].style, undefined, 'neutral exit should not borrow a semantic color');

const group = await loadHandler(validUrl);
await group.handler({ chat: { id: 42, type: 'group' }, from: { id: 999 }, text: '/plan' });
assert.ok(group.sent[0].text.includes('private chat'));
assert.equal(group.sent[0].reply_markup, undefined, 'group /plan offered an unsupported Mini App keyboard');

assert.notEqual(messages.get('/start').text, messages.get('/practice').text, '/start and /practice are not distinct');
assert.ok(messages.get('/start').text.includes('<b>Tilexam</b>'));
assert.ok(messages.get('/start').text.includes('<code>/plan</code>'));
assert.ok(messages.get('/start').text.includes('<i>Previous-year practice, beautifully focused.</i>'));
assert.ok(messages.get('/practice').text.includes('<b>Practice, refined.</b>'));
assert.ok(messages.get('/help').text.includes('<code>/stats</code>'));
assert.ok(messages.get('/help').text.includes('<code>/plan</code>'));
assert.ok(plainText(messages.get('open the app').text).includes('Send /practice'));

const alias = await loadHandler('https://app123.tgcloud.ai/tg.html');
await alias.handler({ chat: { id: 42 }, from: { id: 999 }, text: '/practice' });
assert.equal(alias.sent[0].reply_markup.inline_keyboard[0][1].web_app.url, 'https://app123.tgcloud.ai/tg.html');
assert.equal(alias.sent[0].reply_markup.inline_keyboard[1][0].web_app.url, 'https://app123.tgcloud.ai/tg.html#chapters/jee-main');

for (const badUrl of ['https://maxelit.pages.dev/tg.html', '']) {
  const admin = await loadHandler(badUrl);
  await admin.handler({ chat: { id: 42 }, from: { id: 123456 }, text: '/practice' });
  assert.equal(admin.sent.length, 1);
  assert.ok(admin.sent[0].text.includes('Admin configuration error'));
  assert.ok(admin.sent[0].text.includes('MINI_APP_URL'));
  assert.ok(admin.sent[0].text.includes('npm run tg:push'));
  assert.equal(admin.sent[0].reply_markup, undefined, 'broken hosting returned a Mini App button');
  if (badUrl) assert.equal(admin.sent[0].text.includes(badUrl), false, 'raw misconfigured URL was echoed');

  const learner = await loadHandler(badUrl);
  await learner.handler({ chat: { id: 42 }, from: { id: 999 }, text: '/practice' });
  assert.ok(learner.sent[0].text.includes('contact the bot administrator'));
  assert.equal(learner.sent[0].text.includes('MINI_APP_URL'), false, 'learner received admin configuration detail');
  assert.equal(learner.sent[0].reply_markup, undefined);
}

console.log('Telegram message handler tests passed: native formatting, Study Compass entry, six compact shortcuts, conditional recovery guidance, and safe hosting errors.');
