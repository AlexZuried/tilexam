#!/usr/bin/env node
/* Offline Telegram Mini App build, diagnostic-redaction, and SDK-boundary tests.
 * No Telegram, Turso, production data, or real initData is contacted/used.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { buildTelegramMiniApp } from './build-telegram-mini-app.mjs';
import { verifyTelegramMiniApp } from './smoke-telegram-mini-app.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
let esbuildModule = process.env.ESBUILD_MODULE || '';
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--esbuild-module' && i + 1 < argv.length) esbuildModule = argv[++i];
  else throw new Error(`Unknown or incomplete argument: ${argv[i]}`);
}
if (!esbuildModule) esbuildModule = require.resolve('esbuild');

const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tilexam-tg-frontend-'));
const SECRET = 'DO_NOT_LEAK_signed-initData-or-token_123456';

function flush() {
  return new Promise(resolve => setImmediate(resolve));
}

async function settle() {
  for (let i = 0; i < 10; i++) await flush();
}

try {
  const outDir = path.join(temporaryRoot, 'dist');
  await buildTelegramMiniApp(['--out-dir', outDir, '--esbuild-module', esbuildModule]);
  const diagnosticsSource = fs.readFileSync(path.join(outDir, 'dist', 'tg-diagnostics.js'), 'utf8');
  const appSource = fs.readFileSync(path.join(outDir, 'dist', 'tg-app.js'), 'utf8');
  const html = fs.readFileSync(path.join(outDir, 'tg.html'), 'utf8');
  assert.equal(fs.readFileSync(path.join(outDir, 'index.html'), 'utf8'), html, 'root URL and /tg.html differ');
  assert.ok(html.indexOf('dist/tg-diagnostics.js') < html.indexOf('dist/tg-app.js'), 'diagnostics must load before the app');
  assert.ok(html.includes('id="tg-diagnostics"'));
  assert.ok(html.includes('id="tg-connection-pill"'));
  assert.equal(html.includes('<i></i> Saved to your profile'), false, 'unverified saving claim returned');

  // Pure diagnostic classification and redaction.
  const diagnosticContext = { window: { MX: {} } };
  vm.createContext(diagnosticContext);
  vm.runInContext(diagnosticsSource, diagnosticContext, { filename: 'tg-diagnostics.js' });
  const describe = diagnosticContext.window.MX.TgDiagnostics.describe;
  for (const endpoint of ['getProfile', 'getMeta', 'getQuestions', 'recordAttempt']) {
    const diagnostic = describe(endpoint, {
      type: 'ENDPOINT_ERROR',
      message: `Unexpected response from endpoint ${endpoint} (HTTP 405); initData=${SECRET}`,
      parameters: { code: 'ENDPOINT_ERROR', initData: SECRET }
    }, 'maxelit.pages.dev');
    assert.equal(diagnostic.endpoint, endpoint);
    assert.equal(diagnostic.status, 405);
    assert.equal(diagnostic.host, 'maxelit.pages.dev');
    assert.equal(diagnostic.category, 'HOSTING_MISCONFIGURATION');
    assert.ok(diagnostic.report.includes(`POST /api/${endpoint}`));
    assert.ok(diagnostic.report.includes('HTTP status: 405'));
    assert.ok(diagnostic.report.includes('Host: maxelit.pages.dev'));
    assert.ok(diagnostic.adminHint.includes('tgcloud'));
    assert.ok(diagnostic.adminHint.includes('migration does not fix HTTP 405'));
    assert.equal(JSON.stringify(diagnostic).includes(SECRET), false, `${endpoint} leaked signed data`);
  }

  const backend = describe('getQuestions', {
    type: 'ENDPOINT_ERROR',
    code: 'ENDPOINT_ERROR',
    status: 400, // Telegram's documented envelope for a deliberate EndpointError
    message: `https://user:${SECRET}@turso.invalid/private`,
    parameters: { code: 'DB_NOT_CONFIGURED', token: SECRET }
  }, 'app123.tgcloud.ai');
  assert.equal(backend.code, 'DB_NOT_CONFIGURED');
  assert.equal(backend.status, 400);
  assert.equal(backend.category, 'BACKEND_CONFIGURATION');
  assert.ok(backend.message.includes('question database is not configured'));
  assert.equal(JSON.stringify(backend).includes(SECRET), false);
  assert.equal(JSON.stringify(backend).includes('turso.invalid'), false);

  const unknown = describe('getProfile', {
    type: SECRET,
    code: SECRET,
    message: SECRET,
    parameters: { code: SECRET }
  }, `maxelit.pages.dev/?initData=${SECRET}`);
  assert.equal(unknown.code, 'ERROR');
  assert.equal(unknown.host, 'unknown');
  assert.equal(JSON.stringify(unknown).includes(SECRET), false);
  assert.equal(describe('getProfile', { type: 'NO_BRIDGE' }, 'app123.tgcloud.ai').category, 'BRIDGE_UNAVAILABLE');
  assert.equal(describe('getProfile', { status: 503, message: SECRET }, 'app123.tgcloud.ai').category, 'BACKEND_UNAVAILABLE');

  // The live smoke helper is also rehearsed offline: ten credential-free POSTs
  // must reach the documented 401 gate, and a wrong-host 405 must be actionable.
  const smokeCalls = [];
  const smokeFetch = async (url, options = {}) => {
    const parsed = new URL(url);
    smokeCalls.push({ url: parsed.pathname, options });
    if (!options.method) return { ok: true, status: 200, text: async () => html };
    return { ok: false, status: 401, text: async () => SECRET };
  };
  const smoke = await verifyTelegramMiniApp('https://app123.tgcloud.ai/', smokeFetch);
  assert.deepEqual(smoke.endpoints, ['getProfile', 'getMeta', 'getQuestions', 'getAttempts', 'recordAttempt', 'getCatalog', 'getQuestionSet', 'getSessions', 'saveSession', 'recordAttempts']);
  const smokePosts = smokeCalls.filter(call => call.options.method === 'POST');
  assert.equal(smokePosts.length, 10);
  for (const call of smokePosts) {
    assert.equal(call.options.body, '{}');
    assert.equal(call.options.headers.authorization, undefined);
    assert.equal(JSON.stringify(call.options).includes(SECRET), false);
  }
  await assert.rejects(verifyTelegramMiniApp('https://app123.tgcloud.ai/', async (url, options = {}) => {
    if (!options.method) return { ok: true, status: 200, text: async () => html };
    return { ok: false, status: 405, text: async () => SECRET };
  }), error => {
    assert.ok(error.message.includes('getProfile'));
    assert.ok(error.message.includes('HTTP 405'));
    assert.ok(error.message.includes('wrong host'));
    assert.equal(error.message.includes(SECRET), false, 'smoke error echoed a response body');
    return true;
  });

  // Boot the real compiled app against a small DOM/Telegram SDK double. The
  // double reproduces the reported Pages 405s, then allows a successful retry.
  class ClassList {
    constructor() { this.values = new Set(); }
    add(name) { this.values.add(name); }
    remove(name) { this.values.delete(name); }
    contains(name) { return this.values.has(name); }
    toggle(name, force) {
      const enabled = force === undefined ? !this.values.has(name) : !!force;
      if (enabled) this.values.add(name); else this.values.delete(name);
      return enabled;
    }
  }
  class Element {
    constructor() {
      this.classList = new ClassList();
      this.dataset = {};
      this.handlers = {};
      this.attributes = {};
      this.innerHTML = '';
      this.textContent = '';
      this.label = null;
    }
    addEventListener(name, handler) { (this.handlers[name] ||= []).push(handler); }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    querySelector(selector) { return selector === 'span' ? this.label : null; }
    querySelectorAll() { return []; }
  }

  const selectors = [
    '#tg-app', '#tg-bottom-nav', '#tg-lock', '#tg-practice-view', '#tg-profile-view',
    '#tg-user-chip', '#tg-refresh', '#tg-tabs', '#tg-list', '#tg-pager', '#tg-status',
    '#tg-profile-content', '#tg-admin-overview', '#tg-diagnostics', '#tg-connection-pill',
    '#tg-user-name'
  ];
  const elements = new Map(selectors.map(selector => [selector, new Element()]));
  const pillLabel = new Element();
  elements.get('#tg-connection-pill').label = pillLabel;
  elements.get('#tg-app').classList.add('hidden');
  elements.get('#tg-bottom-nav').classList.add('hidden');
  elements.get('#tg-lock').classList.add('hidden');
  elements.get('#tg-profile-view').classList.add('hidden');
  elements.get('#tg-diagnostics').classList.add('hidden');

  const escapeHTML = value => String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const warnings = [];
  const toasts = [];
  const MX = {
    $: selector => elements.get(selector) || null,
    escapeHTML,
    slugify: value => String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    TgDiagnostics: diagnosticContext.window.MX.TgDiagnostics,
    Math: { ready: Promise.resolve(true) },
    UI: {
      icon: () => '',
      emptyState: (_icon, title, text) => `<div>${escapeHTML(title)}: ${escapeHTML(text)}</div>`,
      questionHeadHTML: q => '<div class="test-marks">' + q.marks[0] + ' / ' + q.marks[1] + '</div>',
      explanationHTML: () => '',
      toast: (message, type) => toasts.push({ message, type })
    }
  };
  const document = {
    body: { dataset: { page: 'tg' } },
    readyState: 'complete',
    querySelectorAll: () => [],
    addEventListener: () => {}
  };
  const calls = [];
  let mode = 'fail';
  const profilePayload = {
    profile: {
      accountId: 123456, username: 'learner', displayName: 'Test Learner', role: 'student',
      isAdmin: false, createdAt: 0, lastSeenAt: 0
    },
    progress: {
      attempts: 0, correct: 0, accuracy: 0, xp: 0, xpPerCorrectAnswer: 10, level: 1,
      currentStreak: 0, longestStreak: 0, levelFloorXp: 0, nextLevelXp: 100,
      xpIntoLevel: 0, xpForNextLevel: 100, levelProgress: 0
    },
    recentAttempts: []
  };
  const tg = {
    initData: SECRET,
    colorScheme: 'light',
    ready() {}, expand() {}, setHeaderColor() {}, setBackgroundColor() {},
    Serverless: {
      call(name, input, callback) {
        calls.push({ name, input });
        if (mode === 'fail') {
          callback({
            type: 'ENDPOINT_ERROR',
            message: `Unexpected response from endpoint ${name} (HTTP 405); initData=${SECRET}`,
            parameters: { code: 'ENDPOINT_ERROR', initData: SECRET }
          }, null);
          return;
        }
        if (name === 'getProfile') callback(null, profilePayload);
        else if (name === 'getMeta') callback(null, { exams: {} });
        else if (name === 'getQuestions') callback(null, {
          ok: true, exam: 'JEE Main', subject: '', page: 1, limit: 8, hasMore: false, questions: [{
            uid: 'jee-main/p1/q-bad-marks', exam: 'JEE Main', year: '2026', paper_id: 'p1', subject: 'Physics',
            number: '1', type: 'mcq', difficulty: 'Moderate', chapter: 'units',
            grading: { mode: 'self', answerType: 'choice', answerInferred: false },
            data: { id: 'q-bad-marks', marks: ['4', -1], question: { text: ['Bad source marks'], options: [] }, solution: {} }
          }]
        });
        else callback(null, {});
      }
    }
  };
  const window = {
    MX,
    location: { host: 'maxelit.pages.dev' },
    Telegram: { WebApp: tg },
    scrollTo() {},
    crypto: null
  };
  const context = {
    window,
    MX,
    document,
    navigator: {},
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    console: { warn: (...args) => warnings.push(args.join(' ')), log() {}, error() {} }
  };
  vm.createContext(context);
  vm.runInContext(appSource, context, { filename: 'tg-app.js' });
  await settle();

  assert.deepEqual(calls.map(call => call.name).sort(), ['getMeta', 'getProfile', 'getQuestions']);
  const diagnosticHTML = elements.get('#tg-diagnostics').innerHTML;
  for (const endpoint of ['getProfile', 'getMeta', 'getQuestions']) {
    assert.ok(diagnosticHTML.includes(endpoint), `${endpoint} missing from visible diagnostics`);
  }
  assert.ok(diagnosticHTML.includes('HTTP 405'));
  assert.ok(diagnosticHTML.includes('maxelit.pages.dev'));
  assert.ok(diagnosticHTML.includes('HOSTING_MISCONFIGURATION'));
  assert.equal(elements.get('#tg-diagnostics').classList.contains('hidden'), false);
  assert.equal(pillLabel.textContent, 'Connection issue');
  assert.equal(JSON.stringify(calls).includes(SECRET), false, 'SDK input unexpectedly contained initData');
  assert.equal(diagnosticHTML.includes(SECRET), false, 'visible diagnostics leaked signed data');
  assert.equal(warnings.join('\n').includes(SECRET), false, 'console diagnostics leaked signed data');
  assert.equal(elements.get('#tg-profile-content').innerHTML.includes(SECRET), false);

  // A successful retry clears only recovered endpoint errors and restores an
  // honest connection label; no raw response or request data is logged.
  mode = 'success';
  const refreshHandlers = elements.get('#tg-refresh').handlers.click || [];
  assert.equal(refreshHandlers.length, 1);
  refreshHandlers[0]();
  await settle();
  assert.equal(elements.get('#tg-diagnostics').classList.contains('hidden'), true);
  assert.equal(elements.get('#tg-diagnostics').innerHTML, '');
  assert.equal(pillLabel.textContent, 'Profile connected');
  const renderedMarks = elements.get('#tg-list').innerHTML;
  assert.ok(renderedMarks.includes('<div class="test-marks">1 / 0</div>'), 'legacy fallback accepted non-numeric marks');
  assert.equal(renderedMarks.includes('NaN'), false);
  assert.equal(warnings.join('\n').includes(SECRET), false);

  console.log('Telegram frontend tests passed: minimal bundle, 405 classification/redaction, mocked boot/retry, safe reports, and credential-free routing smoke.');
} finally {
  fs.rmSync(temporaryRoot, { recursive: true, force: true });
}
