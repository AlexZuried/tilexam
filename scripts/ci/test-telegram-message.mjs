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
  const handler = new vm.SourceTextModule(handlerSource, { context, identifier: handlerPath });
  await handler.link(async specifier => {
    if (specifier === 'sdk') return sdk;
    if (specifier === '../lib/turso-config.js') return config;
    if (specifier === '../lib/turso.js') return turso;
    throw new Error(`Unexpected handler import: ${specifier}`);
  });
  await handler.evaluate();
  return { handler: handler.namespace.default, sent };
}

const validUrl = 'https://app123.tgcloud.ai/';
const valid = await loadHandler(validUrl);
for (const text of ['/start', '/practice', '/help', 'open the app']) {
  await valid.handler({ chat: { id: 42 }, from: { id: 999 }, text });
  const message = valid.sent.at(-1);
  assert.equal(message.reply_markup.inline_keyboard[0][0].web_app.url, validUrl, `${text} returned the wrong Mini App URL`);
}

const alias = await loadHandler('https://app123.tgcloud.ai/tg.html');
await alias.handler({ chat: { id: 42 }, from: { id: 999 }, text: '/practice' });
assert.equal(alias.sent[0].reply_markup.inline_keyboard[0][0].web_app.url, 'https://app123.tgcloud.ai/tg.html');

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

console.log('Telegram message handler tests passed: same-origin bot buttons and actionable split-host admin errors.');
