#!/usr/bin/env node
/* Real compiled store/studio boot, selection, cache, settings, and batch UI tests. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { buildTelegramMiniApp } from './build-telegram-mini-app.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const esbuildArg = process.argv.indexOf('--esbuild-module');
const esbuildModule = (esbuildArg >= 0 && process.argv[esbuildArg + 1]) || process.env.ESBUILD_MODULE || require.resolve('esbuild');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'tilexam-studio-test-'));
const flush = () => new Promise(resolve => setImmediate(resolve));
async function settle() { for (let index = 0; index < 30; index++) await flush(); }

class ClassList {
  constructor() { this.values = new Set(); }
  add(name) { this.values.add(name); }
  remove(name) { this.values.delete(name); }
  contains(name) { return this.values.has(name); }
  toggle(name, force) { const value = force === undefined ? !this.values.has(name) : !!force; if (value) this.values.add(name); else this.values.delete(name); return value; }
}
class Element {
  constructor(id = '') {
    this.id = id; this.classList = new ClassList(); this.dataset = {}; this.handlers = {};
    this.attributes = {}; this.innerHTML = ''; this.textContent = ''; this.value = '';
    this.options = []; this.disabled = false;
  }
  addEventListener(name, handler) { (this.handlers[name] ||= []).push(handler); }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] == null ? null : this.attributes[name]; }
  querySelectorAll() { return []; }
  querySelector() { return null; }
  scrollIntoView() {}
  closest() { return null; }
  matches() { return false; }
}
class Storage {
  constructor() { this.values = new Map(); }
  get length() { return this.values.size; }
  key(index) { return Array.from(this.values.keys())[index] || null; }
  getItem(key) { return this.values.has(key) ? this.values.get(key) : null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
  clear() { this.values.clear(); }
}
const escapeHTML = value => String(value == null ? '' : value).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
const marking = JSON.parse(fs.readFileSync(path.join(ROOT, 'frontend', 'marking-schemes.json'), 'utf8'));
const html = fs.readFileSync(path.join(ROOT, 'frontend', 'tg.html'), 'utf8');

const profile = {
  profile: { accountId: 123456, username: 'learner', displayName: 'Test Learner', role: 'student', isAdmin: false, createdAt: 0, lastSeenAt: 0 },
  progress: { attempts: 0, correct: 0, accuracy: 0, xp: 0, xpPerCorrectAnswer: 10, level: 1, currentStreak: 0, longestStreak: 0, levelFloorXp: 0, nextLevelXp: 100, xpIntoLevel: 0, xpForNextLevel: 100, levelProgress: 0 },
  recentAttempts: []
};
const catalog = [{ name: 'JEE Main', questionCount: 2, paperCount: 1, years: [{ year: '2026', paperCount: 1, questionCount: 2 }], types: [{ name: 'mcq', questionCount: 2 }],
  subjects: [{ name: 'Physics', questionCount: 2, units: [{ name: 'Mechanics', chapters: [{ key: 'units-and-measurements', name: 'Units & Measurements', unit: 'Mechanics', questionCount: 2, latestYear: '2026', years: ['2026'] }] }] }],
  papers: [{ exam: 'JEE Main', year: '2026', paperId: 'p1', title: 'JEE Main 2026 Evening Shift', date: 'Wed, Apr 8, 2026 9:30 AM', dateTs: 1775640600000, shift: 'Evening shift', shiftRank: 50, type: 'online', questionCount: 2, subjectCounts: { Physics: 2 } }]
}];

async function boot(sharedStorage = new Storage(), ownerId = 123456, options = {}) {
  const outDir = path.join(temporary, 'dist-' + Math.random().toString(36).slice(2), 'dist');
  await buildTelegramMiniApp(['--out-dir', outDir, '--esbuild-module', esbuildModule]);
  const elements = new Map();
  for (const match of html.matchAll(/id="([^"]+)"/g)) elements.set(match[1], new Element(match[1]));
  elements.get('tg-app').classList.add('hidden');
  elements.get('tg-studio-root').classList.add('hidden');
  elements.get('tg-studio-nav').classList.add('hidden');
  elements.get('tg-bottom-nav').classList.add('hidden');
  const documentElement = new Element('html');
  const calls = [];
  const toasts = [];
  const deferredQuestions = [];
  const deferredMarking = [];
  const deferredSessionSaves = [];
  const document = {
    body: { dataset: { page: 'tg' } }, readyState: 'complete', documentElement,
    querySelectorAll: () => [], addEventListener() {}, dispatchEvent() {}
  };
  const MX = {
    $: selector => elements.get(String(selector).replace(/^#/, '')) || null,
    escapeHTML, slugify: value => String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    Math: { ready: Promise.resolve(true) },
    TgDiagnostics: { describe: (endpoint, error) => ({ endpoint, message: 'Safe endpoint error', report: 'Safe report for ' + endpoint, adminHint: 'Check deployment', status: 400, code: 'ERROR' }) },
    UI: {
      icon: () => '', emptyState: (_icon, title, text) => '<div>' + escapeHTML(title) + ': ' + escapeHTML(text) + '</div>',
      questionHeadHTML: q => '<div class="q-top">' + escapeHTML(q.chapterDisplay) + '</div>', explanationHTML: () => '',
      mrender: value => escapeHTML(value), toast: (message, type) => toasts.push({ message, type })
    }
  };
  const tg = {
    initData: 'signed-test-init-data', initDataUnsafe: { user: { id: ownerId } }, colorScheme: 'light', ready() {}, expand() {}, setHeaderColor() {}, setBackgroundColor() {},
    Serverless: { call(name, input, callback) {
      const copied = JSON.parse(JSON.stringify(input || {}));
      calls.push({ name, input: copied });
      const respond = () => {
        if (name === 'getCatalog') callback(null, { ok: true, exams: catalog, storage: 'normalized', readRoundTrips: 1, returnedQuestions: 0 });
        else if (name === 'getProfile') callback(null, JSON.parse(JSON.stringify(profile)));
        else if (name === 'getSessions') callback(null, { ok: true, sessions: [] });
        else if (name === 'saveSession') callback(null, { ok: true, session: Object.assign({}, copied, { position: (copied.page - 1) * copied.limit, updatedAt: Math.floor(Date.now() / 1000) }) });
        else if (name === 'getAttempts') callback(null, { ok: true, attempts: [] });
        else if (name === 'getQuestionSet') {
          const page = copied.page || 1;
          const questions = [1,2].map(number => ({
            uid: 'p' + page + '-q' + number, exam: 'JEE Main', year: '2026', paper_id: 'p1', paper_title: 'JEE Main 2026 Evening Shift',
            paper_date: 'Wed, Apr 8, 2026 9:30 AM', shift: 'Evening shift', subject: 'Physics', number: String(number),
            chapter: 'units-and-measurements', chapter_name: 'Units & Measurements', type: 'mcq', difficulty: 'Moderate',
            grading: { mode: 'server', answerType: 'choice', answerInferred: false },
            data: { id: 'q' + number, question: { text: ['Question ' + number], options: [{ label: 'A', text: ['A'], correct: true },{ label: 'B', text: ['B'], correct: false }] }, solution: { answer: { correct_options: ['A'], text: ['A'] } } }
          }));
          callback(null, { ok: true, selection: copied, page, limit: copied.limit, hasMore: true, questions, storage: 'normalized', readRoundTrips: 1, returnedQuestions: 2 });
        } else if (name === 'recordAttempts') {
          const attempts = copied.attempts.map((attempt, index) => ({ ok: true, duplicate: false, attempt: { id: attempt.attemptId, correct: true, gradeable: true, gradingMode: 'server', correctLabels: ['A'], answerInferred: false, answerText: 'A', xpAwarded: 10, marks: [4, -1.33], score: 4 }, correctLabels: ['A'], answerInferred: false, answerText: 'A', gradeable: true }));
          const payload = JSON.parse(JSON.stringify(profile));
          payload.progress.attempts = copied.attempts.length; payload.progress.correct = copied.attempts.length; payload.progress.xp = copied.attempts.length * 10; payload.progress.accuracy = 100;
          callback(null, Object.assign({ ok: true, attempts, readRoundTrips: 1, returnedQuestions: copied.attempts.length }, payload));
        } else callback(new Error('Unexpected endpoint ' + name), null);
      };
      if (name === 'getQuestionSet' && options.deferQuestions) deferredQuestions.push(respond);
      else if (name === 'saveSession' && options.deferSessionSaves) deferredSessionSaves.push(respond);
      else queueMicrotask(respond);
    } }
  };
  const window = {
    MX, location: { host: 'app123.tgcloud.ai' }, Telegram: { WebApp: tg }, localStorage: sharedStorage,
    matchMedia: () => ({ matches: false }), scrollTo() {}, crypto: null
  };
  const context = {
    window, MX, document, localStorage: sharedStorage, navigator: {}, console: { warn() {}, log() {}, error() {} },
    fetch: async (url, fetchOptions) => {
      assert.equal(url, 'marking-schemes.json');
      assert.equal(fetchOptions.cache, 'no-cache');
      if (options.deferMarking) await new Promise(resolve => deferredMarking.push(resolve));
      return { ok: true, json: async () => marking };
    },
    setTimeout, clearTimeout, queueMicrotask, Event, Date, Math, JSON, Map, Set, Promise, Uint8Array, Array, Number, String, Object
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(outDir, 'dist', 'tg-store.js'), 'utf8'), context, { filename: 'tg-store.js' });
  vm.runInContext(fs.readFileSync(path.join(outDir, 'dist', 'tg-studio.js'), 'utf8'), context, { filename: 'tg-studio.js' });
  await settle();
  return { context, window, MX, elements, documentElement, calls, toasts, deferredQuestions, deferredMarking, deferredSessionSaves, outDir, storage: sharedStorage, state: MX.TgStudio._test.getState() };
}
function eventFor(selector, dataset, extra = {}) {
  const button = Object.assign({ dataset, disabled: false }, extra);
  return { target: { closest: requested => requested === selector ? button : null, dataset: extra.dataset || {}, value: extra.value, matches: () => false } };
}
function verifySharedQuestionRenderer(outDir) {
  const MX = { $: () => null, $$: () => [], escapeHTML, store: {} };
  const context = { MX, window: { MX }, document: { addEventListener() {} }, console };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(outDir, 'dist', 'ui.js'), 'utf8'), context, { filename: 'ui.js' });
  const question = { exam: 'NEET', subject: 'Chemistry', chapterDisplay: 'Structure of Atom', difficulty: 'Moderate', type: 'mcq', text: 'Question', images: [], marks: [4, -1.33] };
  const rendered = MX.UI.questionHeadHTML(question);
  assert.equal(rendered.includes('+4 / -1.33'), true);
  const slim = Object.assign({}, question); delete slim.marks;
  assert.doesNotThrow(() => MX.UI.questionHeadHTML(slim), 'missing slim marks crashed the shared renderer');
  assert.equal(MX.UI.questionHeadHTML(slim).includes('+1 / 0'), true);
}

try {
  const first = await boot();
  verifySharedQuestionRenderer(first.outDir);
  assert.equal(first.MX.TgStudio.active, true, 'studio did not initialize');
  assert.equal(first.elements.get('tg-legacy-root').classList.contains('hidden'), true);
  assert.equal(first.elements.get('tg-studio-root').classList.contains('hidden'), false);
  assert.equal(first.state.limit, 10, 'default page size is not 10');
  assert.equal(first.state.mode, 'chapter');
  assert.deepEqual(first.calls.map(call => call.name).sort(), ['getCatalog','getProfile','getSessions']);
  assert.equal(first.calls.some(call => call.name === 'getQuestions'), false, 'studio unexpectedly used legacy fixed-eight feed');

  // Subject -> chapter starts a set immediately.
  const catalogClick = first.elements.get('tg-studio-catalog').handlers.click[0];
  catalogClick(eventFor('[data-subject-choice]', { subjectChoice: 'Physics' }));
  catalogClick(eventFor('[data-chapter-choice]', { chapterChoice: 'units-and-measurements' }));
  await settle();
  assert.equal(first.state.questions.length, 2);
  assert.equal(first.state.selection.mode, 'chapter');
  assert.equal(first.state.selection.limit, 10);
  assert.deepEqual(Array.from(first.state.questions[0].marks), [4,-1], 'frontend marking default not applied to slim row');
  assert.deepEqual(Array.from(first.MX.TgStore.marksFor('NEET', 'neet-2020-phase-1', 'Chemistry', 's28BcYqNxliI1TaJMc1kiue8qv9')), [4,-1.33]);
  assert.deepEqual(Array.from(first.MX.TgStore.marksFor('JEE Advanced', 'iit-jee-1978', 'Physics', 'not-an-exception')), [4,0], 'paper default must override exam default');
  assert.deepEqual(Array.from(first.MX.TgStore.marksFor('NEET', 'neet-2020-phase-1', 'Chemistry', 's28BcYqNxliI1TaJMc1kiue8qv9', [2,-2])), [2,-2], 'legacy raw marks must take precedence');
  const questionCalls = first.calls.filter(call => call.name === 'getQuestionSet');
  assert.equal(questionCalls.length, 1);
  assert.equal(questionCalls[0].input.chapter, 'units-and-measurements');
  assert.equal(first.elements.get('tg-studio-list').innerHTML.includes('q-card'), true);

  // Next set reads once; returning to the cached set adds no question request.
  const pagerClick = first.elements.get('tg-studio-pager').handlers.click[0];
  pagerClick(eventFor('[data-page-action]', { pageAction: 'next' }));
  await settle();
  assert.equal(first.state.page, 2);
  assert.equal(first.calls.filter(call => call.name === 'getQuestionSet').length, 2);
  pagerClick(eventFor('[data-page-action]', { pageAction: 'prev' }));
  await settle();
  assert.equal(first.state.page, 1);
  assert.equal(first.calls.filter(call => call.name === 'getQuestionSet').length, 2, 'cached page caused another Turso endpoint call');
  assert.equal(first.state.lastRead.fromCache, true);
  assert.equal(first.state.lastRead.roundTrips, 0);

  // Local settings retain 8 and dark theme; changing size starts a new set.
  const themeClick = first.elements.get('tg-studio-theme-options').handlers.click[0];
  themeClick(eventFor('[data-theme-choice]', { themeChoice: 'dark' }));
  assert.equal(first.documentElement.getAttribute('data-theme'), 'dark');
  const sizeChange = first.elements.get('tg-studio-page-size').handlers.change[0];
  sizeChange({ target: { value: '8' } });
  await settle();
  assert.equal(first.state.limit, 8);
  assert.equal(first.calls.filter(call => call.name === 'getQuestionSet').at(-1).input.limit, 8);
  const savedSettings = JSON.parse(first.storage.getItem('tilexam.tg.v1.settings'));
  assert.equal(savedSettings.pageSize, 8);
  assert.equal(savedSettings.theme, 'dark');

  // Two answered questions use one batch endpoint and restore saved state.
  first.state.questions.forEach(q => { q.selected = ['A']; });
  pagerClick(eventFor('[data-page-action]', { pageAction: 'batch' }));
  await settle();
  const batchCalls = first.calls.filter(call => call.name === 'recordAttempts');
  assert.equal(batchCalls.length, 1);
  assert.equal(batchCalls[0].input.attempts.length, 2);
  assert.equal(first.calls.some(call => call.name === 'recordAttempt'), false);
  assert.equal(first.state.questions.every(q => q.attempt && q.attempt.correct), true);
  assert.equal(first.state.questions.every(q => q.attempt.score === 4), true);
  assert.equal(first.elements.get('tg-studio-list').innerHTML.includes('Score +4'), true);
  assert.equal(first.state.progress.xp, 20);

  // Allow the debounced session write, then reboot with the same local cache.
  await new Promise(resolve => setTimeout(resolve, 750));
  assert.ok(first.calls.some(call => call.name === 'saveSession'));
  assert.ok(first.state.sessions.length > 0);
  for (let index = 0; index < first.storage.length; index++) {
    const key = first.storage.key(index);
    if (!key.startsWith('tilexam.tg.v1.profile.')) continue;
    const cached = JSON.parse(first.storage.getItem(key));
    cached.payload.profile.role = 'admin'; cached.payload.profile.isAdmin = true;
    first.storage.setItem(key, JSON.stringify(cached));
  }
  const second = await boot(first.storage);
  assert.equal(second.MX.TgStudio.active, true);
  assert.equal(second.state.profileFromCache, true);
  assert.equal(second.state.profile.role, 'student');
  assert.equal(second.state.profile.isAdmin, false, 'cached admin role was trusted');
  assert.ok(second.state.sessions.length > 0);
  assert.equal(second.calls.some(call => ['getProfile','getSessions','getCatalog','getQuestionSet'].includes(call.name)), false,
    'warm cache did not avoid server/catalog/question reads');
  const otherAccount = await boot(first.storage, 987654);
  assert.equal(otherAccount.state.profileFromCache, false, 'private profile cache leaked across Telegram accounts');
  assert.equal(otherAccount.state.sessions.length, 0, 'private sessions leaked across Telegram accounts');
  assert.equal(otherAccount.calls.some(call => call.name === 'getProfile'), true);
  assert.equal(otherAccount.calls.some(call => call.name === 'getSessions'), true);
  assert.equal(otherAccount.calls.some(call => call.name === 'getCatalog'), false, 'public catalog cache should remain shared');

  // A visible warm catalog must not accept slim questions before marking rules
  // have loaded; otherwise an early click permanently normalizes them as [1,0].
  const markingStorage = new Storage();
  markingStorage.setItem('tilexam.tg.v1.catalog', JSON.stringify({ savedAt: Date.now(), exams: catalog, storage: 'normalized' }));
  const delayed = await boot(markingStorage, 123456, { deferMarking: true });
  assert.equal(delayed.MX.TgStudio.active, 'pending');
  assert.equal(delayed.deferredMarking.length, 1);
  assert.ok(delayed.elements.get('tg-studio-catalog').innerHTML.includes('data-subject-choice'));
  assert.equal(delayed.elements.get('tg-studio-catalog').handlers.click, undefined, 'catalog was wired before marking loaded');
  delayed.deferredMarking[0](); await settle();
  assert.equal(delayed.MX.TgStudio.active, true);
  const delayedCatalogClick = delayed.elements.get('tg-studio-catalog').handlers.click[0];
  delayedCatalogClick(eventFor('[data-subject-choice]', { subjectChoice: 'Physics' }));
  delayedCatalogClick(eventFor('[data-chapter-choice]', { chapterChoice: 'units-and-measurements' }));
  await settle();
  assert.deepEqual(Array.from(delayed.state.questions[0].marks), [4,-1], 'early boot normalized slim marks with the fallback');

  // Out-of-order page responses and direct selector changes cannot paint stale
  // questions, and a new selection receives a distinct resumable session id.
  const racing = await boot(new Storage(), 123456, { deferQuestions: true });
  const raceCatalogClick = racing.elements.get('tg-studio-catalog').handlers.click[0];
  raceCatalogClick(eventFor('[data-subject-choice]', { subjectChoice: 'Physics' }));
  raceCatalogClick(eventFor('[data-chapter-choice]', { chapterChoice: 'units-and-measurements' }));
  assert.equal(racing.deferredQuestions.length, 1);
  racing.deferredQuestions[0](); await settle();
  const racePagerClick = racing.elements.get('tg-studio-pager').handlers.click[0];
  racePagerClick(eventFor('[data-page-action]', { pageAction: 'next' }));
  racePagerClick(eventFor('[data-page-action]', { pageAction: 'next' }));
  assert.equal(racing.state.page, 3);
  assert.equal(racing.deferredQuestions.length, 3);
  racing.deferredQuestions[1](); await settle(); // page 2 arrives after page 3 was requested
  assert.equal(racing.state.page, 3);
  assert.equal(racing.state.questions.some(q => q.uid.startsWith('p2-')), false, 'stale page 2 painted over page 3');
  racing.deferredQuestions[2](); await settle();
  assert.equal(racing.state.page, 3);
  assert.equal(racing.state.questions.every(q => q.uid.startsWith('p3-')), true);
  const previousSession = racing.state.sessionId;
  const previousSessionCount = racing.state.sessions.length;
  raceCatalogClick(eventFor('[data-chapter-choice]', { chapterChoice: 'units-and-measurements' }));
  assert.notEqual(racing.state.sessionId, previousSession, 'new selection reused the old session id');
  assert.equal(racing.state.sessions.length, previousSessionCount + 1);
  await settle(); // replacement page 1 is correctly served from the public set cache
  racePagerClick(eventFor('[data-page-action]', { pageAction: 'next' }));
  assert.equal(racing.deferredQuestions.length, 4, 'uncached next page was not requested');
  const pendingAfterClear = racing.deferredQuestions[3];
  racing.elements.get('tg-studio-mode').handlers.click[0](eventFor('[data-studio-mode]', { studioMode: 'paper' }));
  pendingAfterClear(); await settle();
  assert.equal(racing.state.selection, null);
  assert.equal(racing.state.questions.length, 0, 'cleared selector was repopulated by an old response');

  // A slow save for page 1 cannot overwrite page 2's newer local position.
  const saves = await boot(new Storage(), 123456, { deferSessionSaves: true });
  const saveCatalogClick = saves.elements.get('tg-studio-catalog').handlers.click[0];
  saveCatalogClick(eventFor('[data-subject-choice]', { subjectChoice: 'Physics' }));
  saveCatalogClick(eventFor('[data-chapter-choice]', { chapterChoice: 'units-and-measurements' }));
  await new Promise(resolve => setTimeout(resolve, 750));
  assert.equal(saves.deferredSessionSaves.length, 1);
  saves.elements.get('tg-studio-pager').handlers.click[0](eventFor('[data-page-action]', { pageAction: 'next' }));
  await settle();
  assert.equal(saves.state.page, 2);
  assert.equal(saves.state.sessions[0].position, 10);
  saves.deferredSessionSaves[0](); await settle();
  assert.equal(saves.state.sessions[0].position, 10, 'stale save response restored page 1 position');
  await new Promise(resolve => setTimeout(resolve, 750));
  assert.equal(saves.deferredSessionSaves.length, 2);
  saves.deferredSessionSaves[1](); await settle();

  console.log('Telegram Studio tests passed: boot, marking rules, settings, next/cache, batch scoring, warm-cache/account isolation, session identity, and stale-response protection.');
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
