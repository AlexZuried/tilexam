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
const navigationCatalog = JSON.parse(JSON.stringify(catalog));
navigationCatalog[0].questionCount = 4;
navigationCatalog[0].paperCount = 2;
navigationCatalog[0].years.push({ year: '2025', paperCount: 1, questionCount: 2 });
navigationCatalog[0].subjects[0].questionCount = 4;
navigationCatalog[0].subjects[0].units[0].chapters.push({ key: 'waves', name: 'Waves', unit: 'Mechanics', questionCount: 2, latestYear: '2025', years: ['2025'] });
navigationCatalog[0].papers.push({ exam: 'JEE Main', year: '2025', paperId: 'p2', title: 'JEE Main 2025 Morning Shift', date: 'Wed, Jan 29, 2025 9:00 AM', dateTs: 1738144800000, shift: 'Morning shift', shiftRank: 40, type: 'online', questionCount: 2, subjectCounts: { Physics: 2 } });

async function boot(sharedStorage = new Storage(), ownerId = 123456, options = {}) {
  if (!options.showIntro) sharedStorage.setItem('tilexam.tg.v1.introSeen', '1');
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
  let savedAttemptCount = 0;
  const failedPages = new Set();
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
      questionHeadHTML: (q, opts = {}) => '<div class="q-top">' + (opts.index == null ? '' : '<span class="q-num">Q' + (opts.index + 1) + '</span>') + escapeHTML(q.chapterDisplay) + '</div>', explanationHTML: () => '',
      mrender: value => escapeHTML(value), toast: (message, type) => toasts.push({ message, type })
    }
  };
  const profilePayload = () => {
    const payload = JSON.parse(JSON.stringify(profile));
    payload.progress.attempts = savedAttemptCount; payload.progress.correct = savedAttemptCount;
    payload.progress.xp = savedAttemptCount * 10; payload.progress.accuracy = savedAttemptCount ? 100 : 0;
    return payload;
  };
  const tg = {
    initData: 'signed-test-init-data', initDataUnsafe: { user: { id: ownerId } }, colorScheme: 'light', ready() {}, expand() {}, setHeaderColor() {}, setBackgroundColor() {},
    Serverless: { call(name, input, callback) {
      const copied = JSON.parse(JSON.stringify(input || {}));
      calls.push({ name, input: copied });
      const respond = () => {
        if (name === 'getCatalog') callback(null, { ok: true, exams: options.catalog || catalog, storage: 'normalized', readRoundTrips: 1, returnedQuestions: 0 });
        else if (name === 'getProfile') callback(null, profilePayload());
        else if (name === 'getSessions') callback(null, { ok: true, sessions: options.sessions || [] });
        else if (name === 'saveSession') {
          const limit = copied.limit || 10, index = Math.max(0, Math.min(limit - 1, copied.index || 0));
          const position = copied.position == null ? ((copied.page || 1) - 1) * limit + index : copied.position;
          callback(null, { ok: true, session: Object.assign({}, copied, { position, index, limit, page: Math.floor(position / limit) + 1, updatedAt: Math.floor(Date.now() / 1000) }) });
        }
        else if (name === 'getAttempts') callback(null, { ok: true, attempts: [] });
        else if (name === 'getQuestionSet') {
          const page = copied.page || 1, limit = copied.limit || 10;
          if ((options.failPages || []).includes(page) && !failedPages.has(page)) {
            failedPages.add(page); callback(new Error('Fixture question failure'), null); return;
          }
          const count = options.batchSize == null ? limit : options.batchSize;
          const questions = Array.from({ length: count }, (_, offset) => {
            const number = offset + 1;
            return {
              uid: 'p' + page + '-q' + number, exam: copied.exam || 'JEE Main', year: copied.year || '2026', paper_id: copied.paperId || 'p1', paper_title: 'JEE Main 2026 Evening Shift',
              paper_date: 'Wed, Apr 8, 2026 9:30 AM', shift: 'Evening shift', subject: copied.subject || 'Physics', number: String((page - 1) * limit + number),
              chapter: copied.chapter || 'units-and-measurements', chapter_name: copied.chapter === 'waves' ? 'Waves' : 'Units & Measurements', type: 'mcq', difficulty: 'Moderate',
              grading: { mode: 'server', answerType: 'choice', answerInferred: false },
              data: { id: 'q' + page + '-' + number, question: { text: ['Practice prompt ' + page + '.' + number], options: [{ label: 'A', text: ['A'], correct: true },{ label: 'B', text: ['B'], correct: false }] }, solution: { answer: { correct_options: ['A'], text: ['A'] } } }
            };
          });
          callback(null, { ok: true, selection: copied, page, limit, hasMore: options.hasMore === false ? false : true, questions, storage: 'normalized', readRoundTrips: 1, returnedQuestions: questions.length });
        } else if (name === 'recordAttempt') {
          const answer = copied.answer || {}, correct = answer.type === 'choice' ? (answer.values || []).includes('A') : true;
          savedAttemptCount++;
          const attempt = { id: copied.attemptId, questionUid: copied.questionUid, correct, gradeable: true, gradingMode: 'server', correctLabels: ['A'], answerInferred: false, answerText: 'A', xpAwarded: correct ? 10 : 0, marks: [4, -1], score: correct ? 4 : -1 };
          callback(null, Object.assign({ ok: true, attempt, duplicate: false, correctLabels: ['A'], answerInferred: false, answerText: 'A', gradeable: true, readRoundTrips: 1, returnedQuestions: 1 }, profilePayload()));
        } else if (name === 'recordAttempts') {
          const attempts = copied.attempts.map(attempt => ({ ok: true, duplicate: false, attempt: { id: attempt.attemptId, correct: true, gradeable: true, gradingMode: 'server', correctLabels: ['A'], answerInferred: false, answerText: 'A', xpAwarded: 10, marks: [4, -1], score: 4 }, correctLabels: ['A'], answerInferred: false, answerText: 'A', gradeable: true }));
          savedAttemptCount += copied.attempts.length;
          callback(null, Object.assign({ ok: true, attempts, readRoundTrips: 1, returnedQuestions: copied.attempts.length }, profilePayload()));
        } else callback(new Error('Unexpected endpoint ' + name), null);
      };
      if (name === 'getQuestionSet' && options.deferQuestions) deferredQuestions.push(respond);
      else if (name === 'saveSession' && options.deferSessionSaves) deferredSessionSaves.push(respond);
      else queueMicrotask(respond);
    } }
  };
  const location = { host: 'app123.tgcloud.ai', hash: options.initialHash || '' };
  const windowHandlers = {};
  const window = {
    MX, location, Telegram: { WebApp: tg }, localStorage: sharedStorage,
    history: {
      pushState(_state, _title, hash) { location.hash = String(hash); },
      replaceState(_state, _title, hash) { location.hash = String(hash); }
    },
    addEventListener(name, handler) { (windowHandlers[name] ||= []).push(handler); },
    dispatchEvent(name) { (windowHandlers[name] || []).forEach(handler => handler({ type: name })); },
    matchMedia: query => ({ matches: !!options.reducedMotion && String(query).includes('prefers-reduced-motion') }), scrollTo() {}, crypto: null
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
  assert.ok(rendered.includes('NEET') && rendered.includes('Chemistry') && rendered.includes('Structure of Atom'), 'legacy question context regressed');
  const focused = MX.UI.questionHeadHTML(question, { focusMode: true, yearBadge: true });
  assert.equal(focused.includes('NEET'), false, 'focus mode repeated the exam badge');
  assert.equal(focused.includes('Chemistry'), false, 'focus mode repeated the subject badge');
  assert.equal(focused.includes('Structure of Atom'), false, 'focus mode repeated the chapter badge');
  assert.ok(focused.includes('Moderate') && focused.includes('+4 / -1.33'), 'focus mode removed useful question metadata');
  const slim = Object.assign({}, question); delete slim.marks;
  assert.doesNotThrow(() => MX.UI.questionHeadHTML(slim), 'missing slim marks crashed the shared renderer');
  assert.equal(MX.UI.questionHeadHTML(slim).includes('+1 / 0'), true);
}

try {
  const questionCalls = instance => instance.calls.filter(call => call.name === 'getQuestionSet');
  const move = (instance, action) => instance.elements.get('tg-studio-pager').handlers.click[0](eventFor('[data-page-action]', { pageAction: action }));
  const openChapter = async (instance, chapter = 'units-and-measurements') => {
    instance.elements.get('tg-studio-exams').handlers.click[0](eventFor('[data-studio-exam]', { studioExam: 'JEE Main', studioMode: 'chapter' }));
    instance.elements.get('tg-studio-catalog').handlers.click[0](eventFor('[data-chapter-choice]', { chapterChoice: chapter, chapterSubject: 'Physics' }));
    await settle();
  };
  const submitCurrent = instance => {
    const q = instance.MX.TgStudio._test.currentQuestion();
    q.selected = ['A'];
    const card = { dataset: { uid: q.uid }, querySelectorAll: () => [] };
    const action = { dataset: { action: 'submit' } };
    const event = { target: { closest: selector => selector === '.q-card' ? card : selector === '[data-action]' ? action : null } };
    instance.elements.get('tg-studio-list').handlers.click[0](event);
  };
  const cardCount = instance => (instance.elements.get('tg-studio-list').innerHTML.match(/class="q-card"/g) || []).length;

  const first = await boot(new Storage(), 123456, { showIntro: true });
  verifySharedQuestionRenderer(first.outDir);
  assert.equal(first.MX.TgStudio.active, true, 'studio did not initialize');
  assert.equal(first.elements.get('tg-legacy-root').classList.contains('hidden'), true);
  assert.equal(first.elements.get('tg-studio-root').classList.contains('hidden'), false);
  assert.equal(first.state.limit, 10, 'default fetch size is not 10');
  assert.equal(first.state.view, 'exams');
  assert.equal(first.elements.get('tg-studio-root').dataset.view, 'exams', 'home hero scope was not applied');
  assert.equal(first.elements.get('tg-studio-title').innerHTML, 'Make every question count.');
  assert.equal(first.elements.get('tg-studio-exams-view').classList.contains('hidden'), false);
  assert.equal(first.elements.get('tg-studio-catalog-view').classList.contains('hidden'), true);
  assert.equal(first.elements.get('tg-studio-practice').classList.contains('hidden'), true);
  assert.deepEqual(first.calls.map(call => call.name).sort(), ['getCatalog','getProfile','getSessions']);
  assert.equal(first.calls.some(call => call.name === 'getQuestions'), false, 'studio unexpectedly used legacy fixed-eight feed');

  // The welcome is skippable anywhere, can be replayed, and never blocks boot.
  assert.equal(first.state.introActive, true);
  assert.equal(first.elements.get('tg-studio-intro').classList.contains('hidden'), false);
  first.elements.get('tg-studio-intro').handlers.click[0]({});
  assert.equal(first.state.introActive, false);
  assert.equal(first.elements.get('tg-studio-intro').classList.contains('hidden'), true);
  assert.equal(first.storage.getItem('tilexam.tg.v1.introSeen'), '1');
  first.elements.get('tg-studio-replay-intro').handlers.click[0]({});
  assert.equal(first.state.introActive, true, 'profile replay did not restart the intro');
  first.elements.get('tg-studio-intro').handlers.keydown[0]({ key: 'Escape', preventDefault() {} });
  assert.equal(first.state.introActive, false, 'Escape did not dismiss the intro');

  const examCards = first.elements.get('tg-studio-exams').innerHTML;
  assert.ok(examCards.includes('tg-exam-card') && examCards.includes('href="#chapters/jee-main"'));
  assert.ok(examCards.includes('data-exam-card="jee-main"'), 'exam-specific visual accent is missing');
  assert.equal(examCards.includes('href="#papers/jee-main"'), false, 'exam home should open one catalog, not duplicate the old all-in-one actions');
  assert.equal(examCards.includes('weightage'), false, 'unsupported weightage metadata was invented');

  // Exam -> catalog is a distinct screen. Sections and chapters are inline;
  // there is no subject-only card or required subject tap.
  first.elements.get('tg-studio-exams').handlers.click[0](eventFor('[data-studio-exam]', { studioExam: 'JEE Main', studioMode: 'chapter' }));
  assert.equal(first.window.location.hash, '#chapters/jee-main');
  assert.equal(first.state.view, 'catalog');
  assert.equal(first.elements.get('tg-studio-root').dataset.view, 'catalog', 'catalog hero scope was not updated');
  assert.equal(first.state.selection, null);
  assert.equal(questionCalls(first).length, 0);
  assert.equal(first.elements.get('tg-studio-exams-view').classList.contains('hidden'), true);
  assert.equal(first.elements.get('tg-studio-catalog-view').classList.contains('hidden'), false);
  const inlineCatalog = first.elements.get('tg-studio-catalog').innerHTML;
  assert.ok(inlineCatalog.includes('<details class="tg-subject-section" open>'), 'sections are not open by default');
  assert.ok(inlineCatalog.includes('data-chapter-choice="units-and-measurements"'));
  assert.ok(inlineCatalog.includes('href="#chapters/jee-main/physics/units-and-measurements"'));
  assert.equal(inlineCatalog.includes('data-subject-choice'), false, 'subject-only navigation returned');
  assert.equal(inlineCatalog.includes('tg-subject-card'), false, 'subject cards still add an extra tap');

  // Chapter -> one-question practice. Ten rows are fetched underneath, but only
  // one card and no Q-number badge or set pagination are visible.
  const catalogClick = first.elements.get('tg-studio-catalog').handlers.click[0];
  catalogClick(eventFor('[data-chapter-choice]', { chapterChoice: 'units-and-measurements', chapterSubject: 'Physics' }));
  await settle();
  assert.equal(first.window.location.hash, '#chapters/jee-main/physics/units-and-measurements');
  assert.equal(first.state.view, 'practice');
  assert.equal(first.elements.get('tg-studio-root').dataset.view, 'practice', 'practice hero scope was not updated');
  assert.equal(first.elements.get('tg-studio-catalog-view').classList.contains('hidden'), true);
  assert.equal(first.elements.get('tg-studio-practice').classList.contains('hidden'), false);
  assert.equal(first.elements.get('tg-studio-nav').classList.contains('hidden'), true, 'mobile navigation covers the single-question workspace');
  assert.equal(first.state.questions.length, 10);
  assert.equal(first.state.index, 0);
  assert.equal(cardCount(first), 1, 'more than one question card was rendered');
  assert.equal(first.MX.TgStudio._test.currentQuestion().uid, 'p1-q1');
  assert.equal(first.state.selection.mode, 'chapter');
  assert.equal(first.state.selection.limit, 10);
  assert.deepEqual(Array.from(first.state.questions[0].marks), [4,-1], 'frontend marking default not applied to slim row');
  assert.deepEqual(Array.from(first.MX.TgStore.marksFor('NEET', 'neet-2020-phase-1', 'Chemistry', 's28BcYqNxliI1TaJMc1kiue8qv9')), [4,-1.33]);
  assert.deepEqual(Array.from(first.MX.TgStore.marksFor('JEE Advanced', 'iit-jee-1978', 'Physics', 'not-an-exception')), [4,0], 'paper default must override exam default');
  assert.deepEqual(Array.from(first.MX.TgStore.marksFor('NEET', 'neet-2020-phase-1', 'Chemistry', 's28BcYqNxliI1TaJMc1kiue8qv9', [2,-2])), [2,-2], 'legacy raw marks must take precedence');
  assert.equal(questionCalls(first).length, 1);
  assert.equal(questionCalls(first)[0].input.chapter, 'units-and-measurements');
  assert.equal(questionCalls(first)[0].input.limit, 10);
  assert.equal(first.elements.get('tg-studio-list').innerHTML.includes('q-num'), false, 'Q-number badge was rendered');
  assert.equal(first.elements.get('tg-studio-list').innerHTML.includes('Q1'), false);
  assert.ok(first.elements.get('tg-studio-pager').innerHTML.includes('Previous question'));
  assert.ok(first.elements.get('tg-studio-pager').innerHTML.includes('Next question'));
  assert.equal(first.elements.get('tg-studio-pager').innerHTML.includes('Previous set'), false);
  const attemptCalls = first.calls.filter(call => call.name === 'getAttempts');
  assert.equal(attemptCalls.length, 1, 'attempt restoration was not lazy');
  assert.deepEqual(attemptCalls[0].input.questionUids, ['p1-q1'], 'all cached-set attempts were requested at once');

  // Moving inside the fetched set never repeats the legacy question query.
  move(first, 'next'); await settle();
  assert.equal(first.state.index, 1);
  assert.equal(first.MX.TgStudio._test.currentQuestion().uid, 'p1-q2');
  assert.equal(questionCalls(first).length, 1, 'Next question repeated the set endpoint');
  assert.equal(cardCount(first), 1);
  assert.equal(first.calls.filter(call => call.name === 'getAttempts').length, 2, 'new visible question was not restored lazily');
  move(first, 'prev'); await settle();
  assert.equal(first.state.index, 0);
  assert.equal(questionCalls(first).length, 1, 'Previous question repeated the set endpoint');
  assert.equal(first.calls.filter(call => call.name === 'getAttempts').length, 2, 'restored question was requested again');
  for (let index = 0; index < 9; index++) { move(first, 'next'); await settle(); }
  assert.equal(first.state.index, 9);
  assert.equal(questionCalls(first).length, 1, 'nine within-set moves caused another question request');
  move(first, 'next'); await settle();
  assert.equal(first.state.page, 2);
  assert.equal(first.state.index, 0);
  assert.equal(questionCalls(first).length, 2, 'crossing into an uncached set did not fetch exactly once');
  move(first, 'prev'); await settle();
  assert.equal(first.state.page, 1);
  assert.equal(first.state.index, 9, 'Previous did not open the preceding set at its last question');
  assert.equal(first.MX.TgStudio._test.currentQuestion().uid, 'p1-q10');
  assert.equal(questionCalls(first).length, 2, 'cached preceding set caused another Turso endpoint call');
  assert.equal(first.state.lastRead.fromCache, true);
  assert.equal(first.state.lastRead.roundTrips, 0);

  // Local settings retain dark theme and the fetch size; changing size starts
  // a fresh cache key but still renders only one question.
  const themeClick = first.elements.get('tg-studio-theme-options').handlers.click[0];
  themeClick(eventFor('[data-theme-choice]', { themeChoice: 'dark' }));
  assert.equal(first.documentElement.getAttribute('data-theme'), 'dark');
  const sizeChange = first.elements.get('tg-studio-page-size').handlers.change[0];
  sizeChange({ target: { value: '8' } });
  await settle();
  assert.equal(first.state.limit, 8);
  assert.equal(first.state.questions.length, 8);
  assert.equal(cardCount(first), 1);
  assert.equal(questionCalls(first).at(-1).input.limit, 8);
  const savedSettings = JSON.parse(first.storage.getItem('tilexam.tg.v1.settings'));
  assert.equal(savedSettings.pageSize, 8);
  assert.equal(savedSettings.theme, 'dark');

  // Existing server-verified single grading and marking rules are unchanged.
  submitCurrent(first); await settle();
  assert.equal(first.calls.filter(call => call.name === 'recordAttempt').length, 1);
  assert.equal(first.calls.some(call => call.name === 'recordAttempts'), false);
  assert.equal(first.MX.TgStudio._test.currentQuestion().attempt.correct, true);
  assert.equal(first.MX.TgStudio._test.currentQuestion().attempt.score, 4);
  assert.equal(first.elements.get('tg-studio-list').innerHTML.includes('Score +4'), true);
  assert.equal(first.state.progress.xp, 10);
  move(first, 'next'); await settle();
  move(first, 'prev'); await settle();
  assert.equal(first.MX.TgStudio._test.currentQuestion().attempt.correct, true, 'graded answer was lost during question navigation');
  move(first, 'next'); await settle();
  move(first, 'next'); await settle();
  assert.equal(first.state.index, 2);
  first.elements.get('tg-studio-question-header').handlers.click[0](eventFor('[data-page-action="change"]', { pageAction: 'change' }));
  assert.equal(first.state.view, 'catalog');
  assert.equal(first.state.selection, null);
  assert.equal(first.elements.get('tg-studio-practice').classList.contains('hidden'), true, 'Back to chapters did not leave the practice screen');
  assert.equal(first.elements.get('tg-studio-nav').classList.contains('hidden'), false, 'mobile navigation was not restored after practice');

  // Exact-question position uses the existing session position field.
  await new Promise(resolve => setTimeout(resolve, 750));
  assert.ok(first.calls.some(call => call.name === 'saveSession'));
  assert.ok(first.state.sessions.length > 0);
  assert.equal(first.state.sessions[0].page, 1);
  assert.equal(first.state.sessions[0].index, 2);
  assert.equal(first.state.sessions[0].position, 2);
  for (let index = 0; index < first.storage.length; index++) {
    const key = first.storage.key(index);
    if (!key.startsWith('tilexam.tg.v1.profile.')) continue;
    const cached = JSON.parse(first.storage.getItem(key));
    cached.payload.profile.role = 'admin'; cached.payload.profile.isAdmin = true;
    first.storage.setItem(key, JSON.stringify(cached));
  }
  const second = await boot(first.storage);
  assert.equal(second.MX.TgStudio.active, true);
  assert.equal(second.state.view, 'exams');
  assert.equal(second.state.profileFromCache, true);
  assert.equal(second.state.profile.role, 'student');
  assert.equal(second.state.profile.isAdmin, false, 'cached admin role was trusted');
  assert.ok(second.state.sessions.length > 0);
  assert.equal(second.state.sessions[0].index, 2);
  assert.equal(second.calls.some(call => ['getProfile','getSessions','getCatalog','getQuestionSet'].includes(call.name)), false,
    'warm cache did not avoid server/catalog/question reads');
  second.MX.TgStudio._test.resumeSession(second.state.sessions[0].sessionId);
  await settle();
  assert.equal(second.state.view, 'practice');
  assert.equal(second.state.page, 1);
  assert.equal(second.state.index, 2, 'resume did not restore the exact question offset');
  assert.equal(second.MX.TgStudio._test.currentQuestion().uid, 'p1-q3');
  assert.equal(questionCalls(second).length, 0, 'resuming a cached set repeated its question query');
  const otherAccount = await boot(first.storage, 987654);
  assert.equal(otherAccount.state.profileFromCache, false, 'private profile cache leaked across Telegram accounts');
  assert.equal(otherAccount.state.sessions.length, 0, 'private sessions leaked across Telegram accounts');
  assert.equal(otherAccount.calls.some(call => call.name === 'getProfile'), true);
  assert.equal(otherAccount.calls.some(call => call.name === 'getSessions'), true);
  assert.equal(otherAccount.calls.some(call => call.name === 'getCatalog'), false, 'public catalog cache should remain shared');

  // Catalog search, paper groups, filters, and browser back/forward restore the
  // appropriate separate screen without retaining a stale selection.
  const navigation = await boot(new Storage(), 123456, { catalog: navigationCatalog });
  navigation.elements.get('tg-studio-exams').handlers.click[0](eventFor('[data-studio-exam]', { studioExam: 'JEE Main', studioMode: 'chapter' }));
  assert.ok(navigation.elements.get('tg-studio-catalog').innerHTML.includes('Waves'));
  assert.ok(navigation.elements.get('tg-studio-catalog').innerHTML.includes('Units &amp; Measurements'));
  const searchInput = navigation.elements.get('tg-studio-catalog').handlers.input[0];
  const searchEvent = value => ({ target: { value, matches: selector => selector === '[data-studio-search]' } });
  searchInput(searchEvent('waves'));
  assert.ok(navigation.elements.get('tg-studio-catalog').innerHTML.includes('Waves'));
  assert.equal(navigation.elements.get('tg-studio-catalog').innerHTML.includes('Units &amp; Measurements'), false, 'chapter search did not narrow the links');
  searchInput(searchEvent('not-a-chapter'));
  assert.ok(navigation.elements.get('tg-studio-catalog').innerHTML.includes('No chapters found'));
  searchInput(searchEvent(''));
  navigation.elements.get('tg-studio-mode').handlers.click[0](eventFor('[data-studio-mode]', { studioMode: 'paper' }));
  assert.equal(navigation.window.location.hash, '#papers/jee-main');
  assert.equal(navigation.state.view, 'catalog');
  assert.equal((navigation.elements.get('tg-studio-catalog').innerHTML.match(/tg-year-section/g) || []).length, 2, 'papers were not grouped by year');
  assert.ok(navigation.elements.get('tg-studio-catalog').innerHTML.includes('href="#papers/jee-main/2026/p1"'));
  assert.ok(navigation.elements.get('tg-studio-catalog').innerHTML.includes('href="#papers/jee-main/2025/p2"'));
  const filterChange = navigation.elements.get('tg-studio-filters').handlers.change[0];
  filterChange({ target: { dataset: { studioFilter: 'year' }, value: '2025' } });
  assert.equal(navigation.window.location.hash, '#papers/jee-main/2025');
  assert.ok(navigation.elements.get('tg-studio-catalog').innerHTML.includes('data-paper-choice="p2"'));
  assert.equal(navigation.elements.get('tg-studio-catalog').innerHTML.includes('data-paper-choice="p1"'), false, 'year filter retained another year');
  navigation.elements.get('tg-studio-filters').handlers.click[0](eventFor('[data-studio-action="clear-filters"]', { studioAction: 'clear-filters' }));
  assert.equal(navigation.state.year, '');
  assert.ok(navigation.elements.get('tg-studio-catalog').innerHTML.includes('data-paper-choice="p1"'));
  filterChange({ target: { dataset: { studioFilter: 'year' }, value: '2025' } });
  navigation.elements.get('tg-studio-catalog').handlers.click[0](eventFor('[data-paper-choice]', { paperChoice: 'p2' }));
  await settle();
  assert.equal(navigation.state.view, 'practice');
  assert.equal(navigation.state.selection.mode, 'paper');
  assert.equal(navigation.state.selection.paperId, 'p2');
  assert.equal(navigation.state.selection.year, '2025');
  assert.equal(questionCalls(navigation).at(-1).input.paperId, 'p2');
  assert.equal(cardCount(navigation), 1);
  move(navigation, 'next'); await settle();
  assert.equal(navigation.state.index, 1);
  const accountReturnUid = navigation.MX.TgStudio._test.currentQuestion().uid;
  const accountReturnRequests = questionCalls(navigation).length;
  navigation.window.location.hash = '#profile';
  navigation.window.dispatchEvent('hashchange'); await settle();
  assert.equal(navigation.state.view, 'profile');
  assert.equal(navigation.state.selection.paperId, 'p2', 'Profile discarded the current practice selection');
  assert.equal(navigation.state.index, 1, 'Profile discarded the exact question offset');
  navigation.window.location.hash = '#saved';
  navigation.window.dispatchEvent('hashchange'); await settle();
  assert.equal(navigation.state.view, 'saved');
  assert.equal(navigation.state.selection.paperId, 'p2', 'Saved discarded the current practice selection');
  navigation.window.location.hash = '#papers/jee-main/2025/p2';
  navigation.window.dispatchEvent('hashchange'); await settle();
  assert.equal(navigation.state.view, 'practice');
  assert.equal(navigation.state.index, 1, 'returning from account screens did not restore the exact question');
  assert.equal(navigation.MX.TgStudio._test.currentQuestion().uid, accountReturnUid);
  assert.equal(questionCalls(navigation).length, accountReturnRequests, 'account navigation repeated a cached question-set request');
  navigation.window.location.hash = '#papers/jee-main/2025';
  navigation.window.dispatchEvent('hashchange'); await settle();
  assert.equal(navigation.state.view, 'catalog');
  assert.equal(navigation.state.selection, null, 'browser Back retained a stale paper set');
  assert.equal(navigation.elements.get('tg-studio-practice').classList.contains('hidden'), true);
  navigation.window.location.hash = '#papers/jee-main/2025/p2';
  navigation.window.dispatchEvent('hashchange'); await settle();
  assert.equal(navigation.state.view, 'practice');
  assert.equal(navigation.state.selection.paperId, 'p2', 'browser Forward did not restore paper practice');
  navigation.window.location.hash = '#papers/jee-main/2025';
  navigation.window.dispatchEvent('hashchange'); await settle();
  navigation.elements.get('tg-studio-mode').handlers.click[0](eventFor('[data-studio-mode]', { studioMode: 'chapter' }));
  navigation.elements.get('tg-studio-catalog').handlers.click[0](eventFor('[data-chapter-choice]', { chapterChoice: 'waves', chapterSubject: 'Physics' }));
  await settle();
  assert.equal(navigation.state.selection.chapter, 'waves');
  assert.equal(navigation.window.location.hash, '#chapters/jee-main/physics/waves');
  navigation.window.location.hash = '#chapters/jee-main';
  navigation.window.dispatchEvent('hashchange'); await settle();
  assert.equal(navigation.state.view, 'catalog');
  assert.equal(navigation.state.subject, '');
  assert.ok(navigation.elements.get('tg-studio-catalog').innerHTML.includes('Waves'));
  assert.ok(navigation.elements.get('tg-studio-catalog').innerHTML.includes('Units &amp; Measurements'));
  navigation.window.location.hash = '#chapters/jee-main/physics/waves?year=2025&questionType=mcq';
  navigation.window.dispatchEvent('hashchange'); await settle();
  assert.equal(navigation.state.view, 'practice');
  assert.equal(navigation.state.selection.chapter, 'waves');
  assert.equal(navigation.state.selection.year, '2025');
  assert.equal(navigation.state.selection.questionType, 'mcq');
  navigation.window.location.hash = '#chapters/jee-main';
  navigation.window.dispatchEvent('hashchange'); await settle();
  navigation.elements.get('tg-studio-catalog-view').handlers.click[0](eventFor('[data-catalog-action="exams"]', { catalogAction: 'exams' }));
  assert.equal(navigation.state.view, 'exams');
  assert.equal(navigation.state.selection, null);
  assert.equal(navigation.window.location.hash, '#exams');

  // Direct chapter and paper URLs wait for marking rules, then restore the
  // exact selection. Unknown catalog links never request an unscoped set.
  const deepChapter = await boot(new Storage(), 123456, { initialHash: '#/chapters/jee-main/physics/units-and-measurements?year=2026&questionType=mcq' });
  assert.equal(deepChapter.MX.TgStudio.active, true);
  assert.equal(deepChapter.state.view, 'practice');
  assert.equal(deepChapter.state.selection.mode, 'chapter');
  assert.equal(deepChapter.state.selection.subject, 'Physics');
  assert.equal(deepChapter.state.selection.chapter, 'units-and-measurements');
  assert.equal(deepChapter.state.selection.year, '2026');
  assert.equal(cardCount(deepChapter), 1);
  assert.deepEqual(Array.from(deepChapter.state.questions[0].marks), [4,-1]);
  const deepPaper = await boot(new Storage(), 123456, { initialHash: '#/papers/jee-main/2026/p1' });
  assert.equal(deepPaper.state.view, 'practice');
  assert.equal(deepPaper.state.selection.mode, 'paper');
  assert.equal(deepPaper.state.selection.paperId, 'p1');
  assert.equal(deepPaper.state.selection.year, '2026');
  const savedRoute = await boot(new Storage(), 123456, { initialHash: '#saved' });
  assert.equal(savedRoute.MX.TgStudio.active, true);
  assert.equal(savedRoute.state.view, 'saved', 'saved bot shortcut did not restore its screen');
  assert.equal(savedRoute.elements.get('tg-studio-saved').classList.contains('hidden'), false);
  const profileRoute = await boot(new Storage(), 123456, { initialHash: '#profile' });
  assert.equal(profileRoute.MX.TgStudio.active, true);
  assert.equal(profileRoute.state.view, 'profile', 'profile bot shortcut did not restore its screen');
  assert.equal(profileRoute.elements.get('tg-studio-profile').classList.contains('hidden'), false);
  const invalidRoute = await boot(new Storage(), 123456, { initialHash: '#/chapters/jee-main/physics/not-a-chapter' });
  assert.equal(invalidRoute.MX.TgStudio.active, true);
  assert.equal(invalidRoute.state.view, 'exams');
  assert.equal(invalidRoute.state.selection, null);
  assert.equal(questionCalls(invalidRoute).length, 0, 'invalid deep link requested an unscoped question set');

  // A visible warm catalog must not accept slim questions before marking rules
  // have loaded; otherwise an early click permanently normalizes them as [1,0].
  const markingStorage = new Storage();
  markingStorage.setItem('tilexam.tg.v1.catalog', JSON.stringify({ savedAt: Date.now(), exams: catalog, storage: 'normalized' }));
  const delayed = await boot(markingStorage, 123456, { deferMarking: true });
  assert.equal(delayed.MX.TgStudio.active, 'pending');
  assert.equal(delayed.deferredMarking.length, 1);
  assert.ok(delayed.elements.get('tg-studio-catalog').innerHTML.includes('data-chapter-choice'));
  assert.equal(delayed.elements.get('tg-studio-exams').handlers.click, undefined, 'catalog was wired before marking loaded');
  delayed.deferredMarking[0](); await settle();
  assert.equal(delayed.MX.TgStudio.active, true);
  await openChapter(delayed);
  assert.deepEqual(Array.from(delayed.state.questions[0].marks), [4,-1], 'early boot normalized slim marks with the fallback');

  // Reduced motion opens on the static final explanation and remains skippable.
  const reduced = await boot(new Storage(), 123456, { showIntro: true, reducedMotion: true });
  assert.equal(reduced.state.introActive, true);
  assert.equal(reduced.state.introScene, 2);
  reduced.elements.get('tg-studio-intro').handlers.click[0]({});
  assert.equal(reduced.state.introActive, false);

  // Out-of-order responses cannot paint stale questions, and leaving a screen
  // invalidates an in-flight request even when its endpoint later succeeds.
  const racing = await boot(new Storage(), 123456, { deferQuestions: true });
  await openChapter(racing);
  assert.equal(racing.deferredQuestions.length, 1);
  racing.deferredQuestions[0](); await settle();
  for (let index = 0; index < 9; index++) { move(racing, 'next'); await settle(); }
  move(racing, 'next');
  assert.equal(racing.deferredQuestions.length, 2);
  racing.elements.get('tg-studio-refresh').handlers.click[0]({});
  assert.equal(racing.deferredQuestions.length, 3);
  racing.deferredQuestions[1](); await settle(); // older page request arrives after refresh
  assert.equal(racing.state.page, 2);
  assert.equal(racing.state.questions.length, 0, 'stale response painted over the newer request');
  racing.deferredQuestions[2](); await settle();
  assert.equal(racing.state.questions.every(q => q.uid.startsWith('p2-')), true);
  assert.equal(cardCount(racing), 1);
  move(racing, 'prev'); await settle();
  assert.equal(racing.state.page, 1);
  assert.equal(racing.state.index, 9);
  assert.equal(racing.deferredQuestions.length, 3, 'cached previous set added a request');
  for (let index = 0; index < 9; index++) { move(racing, 'prev'); await settle(); }
  racing.elements.get('tg-studio-refresh').handlers.click[0]({});
  assert.equal(racing.deferredQuestions.length, 4);
  racing.elements.get('tg-studio-question-header').handlers.click[0](eventFor('[data-page-action="change"]', { pageAction: 'change' }));
  racing.deferredQuestions[3](); await settle();
  assert.equal(racing.state.view, 'catalog');
  assert.equal(racing.state.selection, null);
  assert.equal(racing.state.questions.length, 0, 'cleared screen was repopulated by an old response');

  // A slow save for an earlier question cannot overwrite a newer exact offset.
  const saves = await boot(new Storage(), 123456, { deferSessionSaves: true });
  await openChapter(saves);
  await new Promise(resolve => setTimeout(resolve, 750));
  assert.equal(saves.deferredSessionSaves.length, 1);
  move(saves, 'next'); await settle();
  await new Promise(resolve => setTimeout(resolve, 750));
  assert.equal(saves.deferredSessionSaves.length, 2);
  assert.equal(saves.state.index, 1);
  assert.equal(saves.state.sessions[0].position, 1);
  assert.equal(saves.state.sessions[0].index, 1);
  saves.deferredSessionSaves[0](); await settle();
  assert.equal(saves.state.sessions[0].position, 1, 'stale save response restored the earlier question');
  saves.deferredSessionSaves[1](); await settle();

  // A failed boundary fetch offers an explicit retry and can recover without
  // leaving the learner stranded on an empty screen.
  const retry = await boot(new Storage(), 123456, { failPages: [2] });
  await openChapter(retry);
  for (let index = 0; index < 9; index++) { move(retry, 'next'); await settle(); }
  move(retry, 'next'); await settle();
  assert.equal(retry.state.page, 2);
  assert.ok(retry.state.loadError);
  assert.ok(retry.elements.get('tg-studio-pager').innerHTML.includes('data-page-action="retry"'));
  move(retry, 'retry'); await settle();
  assert.equal(retry.state.loadError, '');
  assert.equal(retry.state.questions.length, 10);
  assert.equal(cardCount(retry), 1);
  assert.equal(questionCalls(retry).length, 3);

  // A finite set stops at its last question without another endpoint call.
  const finite = await boot(new Storage(), 123456, { batchSize: 2, hasMore: false });
  await openChapter(finite);
  move(finite, 'next'); await settle();
  assert.equal(finite.state.index, 1);
  move(finite, 'next'); await settle();
  assert.equal(finite.state.page, 1);
  assert.equal(finite.state.index, 1);
  assert.equal(questionCalls(finite).length, 1);
  assert.ok(finite.elements.get('tg-studio-pager').innerHTML.includes('data-page-action="next" disabled'));

  console.log('Telegram Studio tests passed: separate screens, inline sections, skippable/reduced-motion intro, one-question navigation, ten-row caching, exact resume, single grading, deep links, account isolation, and stale-response protection.');
} finally {

  fs.rmSync(temporary, { recursive: true, force: true });
}
