/* Tilexam Telegram Mini App.
 *
 * The browser never supplies identity to the backend: Telegram verifies
 * initData before every endpoint call.  Questions come from Turso through
 * Telegram Serverless; profiles, attempts, XP and levels come from the bot's
 * built-in SQLite database. No database credential or
 * account-ID secret is included in this file.
 */
'use strict';

(function () {
  const PAGE_SIZE = 8;
  const EXAMS: string[] = ['JEE Main', 'JEE Advanced', 'NEET'];

  interface Grading {
    mode: string;
    answerType: string;
    answerInferred?: boolean;
  }

  interface FeedQuestion {
    uid: string;
    exam: string;
    year: string | number;
    paper_id: string;
    paper_title?: string;
    subject: string;
    number?: string;
    chapter?: string;
    type?: string;
    difficulty?: string;
    data: any;
    grading?: Grading;
  }

  interface FeedResponse {
    ok: boolean;
    exam: string;
    subject: string;
    page: number;
    limit: number;
    hasMore?: boolean;
    questions?: FeedQuestion[];
    pages?: number;
    total?: number;
  }

  interface Profile {
    accountId: number;
    username: string;
    displayName: string;
    role: string;
    isAdmin: boolean;
    memberNumber?: string | null;
    memberNumberStatus?: string;
    createdAt: number;
    lastSeenAt: number;
  }

  interface Progress {
    attempts: number;
    correct: number;
    accuracy: number;
    xp: number;
    xpPerCorrectAnswer: number;
    level: number;
    currentStreak: number;
    longestStreak: number;
    levelFloorXp: number;
    nextLevelXp: number;
    xpIntoLevel: number;
    xpForNextLevel: number;
    levelProgress: number;
  }

  interface SavedAttempt {
    id: string;
    questionUid?: string;
    answer?: any;
    correct: boolean;
    gradeable?: boolean;
    gradingMode: string;
    xpAwarded: number;
    mode?: string;
    createdAt?: number;
    correctLabels?: string[];
    answerInferred?: boolean;
    answerText?: string;
  }

  interface ProfilePayload {
    ok?: boolean;
    profile: Profile;
    progress: Progress;
    recentAttempts?: SavedAttempt[];
  }

  interface NormalizedQuestion {
    uid: string;
    exam: string;
    examSlug: string;
    year: string;
    paperId: string;
    paperTitle: string;
    paperDate: string;
    subject: string;
    chapter: string;
    chapterDisplay: string;
    number: string;
    type: string;
    difficulty: string;
    marks: number[];
    text: string;
    images: any[];
    options: { label: string; text: string; correct: boolean }[];
    hasAnswer: boolean;
    correctLabels: string[];
    answerInferred: boolean;
    answerText: string;
    solutionText: string;
    solutionImages: any[];
    hasSolution: boolean;
    custom: boolean;
    qid?: string;
    grading: Grading;
    attempt?: SavedAttempt;
    selected: string[];
    integerValue: string;
    attemptId?: string;
    revealed: boolean;
    selfPrompt: boolean;
    submitting: boolean;
  }

  const tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
  const initData: string = tg && typeof tg.initData === 'string' ? tg.initData : '';
  const state = {
    exam: EXAMS[0],
    subject: '',
    page: 1,
    pages: 0,
    total: 0,
    hasMore: true,
    loading: false,
    view: 'practice',
    profile: null as Profile | null,
    progress: null as Progress | null,
    recent: [] as SavedAttempt[],
    profileError: '',
    diagnostics: {} as { [endpoint: string]: any },
    adminLoaded: false,
    adminLoading: false
  };
  const current = new Map<string, NormalizedQuestion>();
  let pageQuestions: NormalizedQuestion[] = [];
  let booted = false;
  let feedSequence = 0;
  let profileSequence = 0;

  const { $, escapeHTML } = MX;
  const { icon, emptyState, questionHeadHTML, explanationHTML, toast } = MX.UI;

  /* ---------- Telegram-gated endpoint calls + safe diagnostics ---------- */
  function endpointFailure(name: string, err: any, fallbackType: string): any {
    const source = err && typeof err === 'object' ? err : {};
    // Keep only the fields needed for classification. In particular, do not
    // retain the raw SDK error, request parameters, initData, or answer body.
    let diagnostic: any;
    try {
      diagnostic = MX.TgDiagnostics.describe(name, {
        type: source.type || fallbackType,
        code: source.code,
        parameters: source.parameters,
        status: source.status,
        httpStatus: source.httpStatus,
        statusCode: source.statusCode,
        message: source.message
      }, window.location.host);
    } catch (e) {
      // A missing/broken diagnostics script must never leave the SDK promise
      // pending. This fallback contains no raw error or browser-provided text.
      const endpoint = /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name) ? name : 'unknown';
      const time = new Date().toISOString();
      diagnostic = {
        endpoint,
        status: null,
        host: 'unknown',
        category: 'CLIENT_ERROR',
        code: 'ERROR',
        message: 'The Mini App could not complete the request. Reload and try again.',
        adminHint: 'Reload the Mini App and inspect the named Serverless endpoint. Raw SDK errors and initData are deliberately omitted.',
        time,
        report: 'Tilexam Mini App admin diagnostic\nTime: ' + time + '\nRequest: POST /api/' + endpoint +
          '\nHTTP status: unavailable\nHost: unknown\nCategory: CLIENT_ERROR\nError code: ERROR'
      };
    }
    const e: any = new Error(diagnostic.message);
    e.endpoint = name;
    e.type = diagnostic.code;
    e.status = diagnostic.status;
    e.category = diagnostic.category;
    e.diagnostic = diagnostic;
    try { reportDiagnostic(diagnostic); } catch (e) { /* UI rendering cannot block rejection */ }
    return e;
  }

  function callEndpoint(name: string, input: any): Promise<any> {
    return new Promise((resolve, reject) => {
      let settled = false;
      if (!tg || !tg.Serverless || typeof tg.Serverless.call !== 'function') {
        reject(endpointFailure(name, { type: 'NO_BRIDGE' }, 'NO_BRIDGE'));
        return;
      }
      try {
        tg.Serverless.call(name, input || {}, (err: any, result: any) => {
          if (settled) return;
          settled = true;
          if (err) {
            reject(endpointFailure(name, err, 'ENDPOINT_ERROR'));
          } else {
            try { clearDiagnostic(name); } catch (e) { /* UI rendering cannot block success */ }
            // Current Telegram clients unwrap `result`; accept the raw envelope
            // too so older clients do not break the profile contract.
            const value = result && result.ok === true && result.result &&
              typeof result.result === 'object' && !result.profile && !result.questions
              ? result.result : result;
            resolve(value);
          }
        });
      } catch (err) {
        if (!settled) {
          settled = true;
          reject(endpointFailure(name, err, 'CLIENT_ERROR'));
        }
      }
    });
  }

  function updateConnectionPill() {
    const pill = $('#tg-connection-pill');
    if (!pill) return;
    const failed = Object.keys(state.diagnostics).length > 0;
    pill.classList.toggle('is-error', failed);
    const label = pill.querySelector('span');
    if (label) label.textContent = failed ? 'Connection issue' : state.profile ? 'Profile connected' : 'Connecting…';
    pill.setAttribute('title', failed ? 'See the safe admin diagnostic below' : 'Telegram Serverless connection status');
  }

  function reportDiagnostic(diagnostic: any) {
    state.diagnostics[diagnostic.endpoint] = diagnostic;
    // This report is constructed exclusively from fixed text and safe metadata.
    console.warn('Tilexam Mini App diagnostic:\n' + diagnostic.report);
    renderDiagnostics();
  }

  function clearDiagnostic(endpoint: string) {
    if (!state.diagnostics[endpoint]) return;
    delete state.diagnostics[endpoint];
    renderDiagnostics();
  }

  function renderDiagnostics() {
    const root = $('#tg-diagnostics');
    if (!root) return;
    const diagnostics = Object.keys(state.diagnostics).map(key => state.diagnostics[key]);
    root.classList.toggle('hidden', diagnostics.length === 0);
    updateConnectionPill();
    if (!diagnostics.length) {
      root.innerHTML = '';
      return;
    }
    root.innerHTML = '<div class="tg-diagnostics-heading">' + icon('info', 19) +
      '<div><strong>Telegram connection problem</strong><p>Practice and profile saving may be unavailable. Share the safe technical report with the bot administrator.</p></div></div>' +
      diagnostics.map(diagnostic => '<article class="tg-diagnostic-item"><p>' + escapeHTML(diagnostic.message) + '</p>' +
        '<p class="tg-diagnostic-admin"><b>Admin:</b> ' + escapeHTML(diagnostic.adminHint) + '</p>' +
        '<details><summary>Safe technical report · ' + escapeHTML(diagnostic.endpoint) + ' · HTTP ' +
          (diagnostic.status === null ? 'unavailable' : Number(diagnostic.status)) + '</summary><pre>' + escapeHTML(diagnostic.report) + '</pre></details></article>').join('') +
      '<div class="tg-answer-actions"><button class="btn btn--soft btn--sm" id="tg-diagnostics-retry" type="button">Retry connection</button>' +
      '<button class="btn btn--ghost btn--sm" id="tg-diagnostics-copy" type="button">Copy safe admin report</button></div>';
    const retry = $('#tg-diagnostics-retry');
    if (retry) retry.addEventListener('click', retryConnection);
    const copy = $('#tg-diagnostics-copy');
    if (copy) copy.addEventListener('click', copyDiagnostics);
  }

  function retryConnection() {
    loadProfile();
    refreshMeta();
    loadPage();
  }

  async function copyDiagnostics() {
    const report = Object.keys(state.diagnostics).map(key => state.diagnostics[key].report).join('\n\n');
    if (!report) return;
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(report);
      toast('Safe admin report copied. It contains no initData, answers, tokens, or user IDs.', 'success');
    } catch (e) {
      toast('Copy is unavailable. Open the technical report and screenshot it instead.', 'info');
    }
  }

  function randomId(): string {
    const bytes = new Uint8Array(18);
    if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
      window.crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  function textOf(value: any): string {
    return Array.isArray(value) ? value.join('\n') : String(value == null ? '' : value);
  }

  function prettifySlug(slug: string): string {
    return String(slug || 'general').replace(/-/g, ' ').replace(/\b\w/g, (c: string) => c.toUpperCase());
  }

  function chapterDisplay(_exam: string, chapter: string): string {
    // Deliberately do not load data.js here: its ready promise fetches eager
    // question shards.  The Mini App's only question path is Serverless.
    return prettifySlug(chapter || 'general');
  }

  /* ---------- Raw Turso question -> display shape ---------- */
  function normalizeRow(row: FeedQuestion): NormalizedQuestion {
    const q = row.data || {};
    const options = ((q.question && q.question.options) || []).map((o: any, i: number) => ({
      label: String(o.label || String.fromCharCode(65 + i)),
      text: textOf(o.text),
      correct: !!o.correct
    }));
    let correctLabels: string[] = options.filter((o: any) => o.correct).map((o: any) => o.label);
    const answer = (q.solution && q.solution.answer) || {};
    if (!correctLabels.length && Array.isArray(answer.correct_options) && answer.correct_options.length) {
      correctLabels = answer.correct_options.map(String);
    }
    const answerText = Array.isArray(answer.text) ? answer.text.join(', ') : textOf(answer.text);
    const solutionText = q.solution && q.solution.text ? textOf(q.solution.text) : '';
    const type = row.type || q.type || 'mcq';
    const grading: Grading = row.grading || {
      mode: correctLabels.length || (type === 'integer' && /-?\d/.test(answerText)) ? 'server' : 'self',
      answerType: type === 'integer' ? 'integer' : 'choice',
      answerInferred: false
    };
    return {
      uid: row.uid,
      exam: row.exam,
      examSlug: MX.slugify ? MX.slugify(row.exam) : String(row.exam).toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      year: String(row.year),
      paperId: row.paper_id,
      paperTitle: row.paper_title || row.paper_id,
      paperDate: '',
      subject: row.subject,
      chapter: row.chapter || 'general',
      chapterDisplay: chapterDisplay(row.exam, row.chapter || 'general'),
      number: String(row.number || ''),
      type,
      difficulty: row.difficulty || 'Moderate',
      marks: Array.isArray(q.marks) && q.marks.length === 2 && q.marks.every(Number.isFinite) ? q.marks.map(Number) : [1, 0],
      text: textOf(q.question && q.question.text),
      images: q.question && Array.isArray(q.question.images) ? q.question.images : [],
      options,
      hasAnswer: grading.mode === 'server' || correctLabels.length > 0 || /-?\d/.test(answerText),
      correctLabels,
      answerInferred: !!grading.answerInferred,
      answerText,
      solutionText,
      solutionImages: q.solution && Array.isArray(q.solution.images) ? q.solution.images : [],
      hasSolution: !!solutionText,
      custom: false,
      qid: q.id,
      grading,
      selected: [],
      integerValue: '',
      revealed: false,
      selfPrompt: false,
      submitting: false
    };
  }

  /* ---------- Question rendering and interaction ---------- */
  function findCard(uid: string): HTMLElement | null {
    const cards = document.querySelectorAll('#tg-list .q-card');
    for (let i = 0; i < cards.length; i++) {
      const card = cards[i] as HTMLElement;
      if (card.dataset.uid === uid) return card;
    }
    return null;
  }

  function optionHTML(q: NormalizedQuestion, option: { label: string; text: string; correct: boolean }): string {
    const attempted = !!q.attempt;
    const selected = q.selected.indexOf(option.label) >= 0;
    const serverGraded = attempted && q.attempt && q.attempt.gradeable !== false;
    const isCorrect = serverGraded && q.correctLabels.indexOf(option.label) >= 0;
    const isWrong = serverGraded && selected && q.correctLabels.length > 0 && !isCorrect;
    const classes = ['opt'];
    if (selected) classes.push('is-selected');
    if (isCorrect) classes.push('is-correct');
    if (isWrong) classes.push('is-wrong');
    return '<button type="button" class="' + classes.join(' ') + '" data-option="' + escapeHTML(option.label) + '"' +
      ' aria-pressed="' + (selected ? 'true' : 'false') + '"' + (attempted || q.submitting ? ' disabled' : '') + '>' +
      '<span class="opt-label">' + escapeHTML(option.label) + '</span>' +
      '<span class="opt-text">' + MX.UI.mrender(option.text) + '</span>' +
      '<span class="opt-state">' + icon(isWrong ? 'x' : 'check', 18) + '</span></button>';
  }

  function responseFor(q: NormalizedQuestion): any {
    if (q.type === 'integer') return { type: 'integer', value: q.integerValue };
    if (q.options.length) return { type: 'choice', values: q.selected.slice() };
    return null;
  }

  function answerAreaHTML(q: NormalizedQuestion): string {
    const attempted = !!q.attempt;
    const disabled = attempted || q.submitting;
    if (q.type === 'integer' || q.grading.answerType === 'integer') {
      return '<div class="tg-integer-row"><input class="input" data-integer-input type="text" inputmode="decimal" ' +
        'autocomplete="off" placeholder="Enter a numeric answer" value="' + escapeHTML(q.integerValue) + '"' +
        (disabled ? ' disabled' : '') + ' aria-label="Your numeric answer">' +
        (!attempted && q.grading.mode === 'server' ? '<button class="btn btn--primary" type="button" data-action="submit"' +
          (q.submitting ? ' disabled' : '') + '>' + (q.submitting ? 'Saving…' : 'Check answer') + '</button>' : '') + '</div>' +
        (!attempted && q.grading.mode === 'self' ? '<div class="tg-answer-actions"><button class="btn btn--soft btn--sm" type="button" data-action="self-prompt">Show solution & self-assess</button></div>' : '');
    }
    if (q.options.length) {
      let html = '<div class="options">' + q.options.map(option => optionHTML(q, option)).join('') + '</div>';
      if (!attempted && q.grading.mode === 'server') {
        html += '<div class="tg-answer-actions"><button class="btn btn--primary btn--sm" type="button" data-action="submit"' +
          (q.submitting ? ' disabled' : '') + '>' + (q.submitting ? 'Saving…' : (q.type === 'mcqm' ? 'Check selected answers' : 'Check answer')) + '</button>' +
          (q.type === 'mcqm' ? '<span class="small muted">Select all correct options.</span>' : '') + '</div>';
      } else if (!attempted && q.grading.mode === 'self') {
        html += '<div class="tg-answer-actions"><button class="btn btn--soft btn--sm" type="button" data-action="self-prompt">Show solution & self-assess</button></div>';
      }
      return html;
    }
    if (!attempted) {
      return '<div class="tg-self-note">' + icon('info', 17) + '<span>This question has no reliable machine-readable key. Open the solution, then assess your answer honestly.</span></div>' +
        '<div class="tg-answer-actions"><button class="btn btn--soft btn--sm" type="button" data-action="self-prompt">Show solution & self-assess</button></div>';
    }
      return '<div class="tg-self-note">' + icon('info', 17) + '<span>Self-assessed attempt saved. It earns 0 XP and is not a server-verified grade.</span></div>';
  }

  function resultHTML(q: NormalizedQuestion): string {
    const attempt = q.attempt;
    if (!attempt) return '';
    const self = attempt.gradingMode === 'self' || attempt.gradeable === false;
    const cls = self ? 'tg-result--self' : attempt.correct ? 'tg-result--correct' : 'tg-result--wrong';
    const label = self ? 'Self-assessed · ' + (attempt.correct ? 'you marked it right' : 'you marked it wrong')
      : attempt.correct ? 'Correct answer' : 'Not quite — review the solution';
    return '<div class="tg-result ' + cls + '">' + icon(self ? 'info' : attempt.correct ? 'check' : 'x', 17) +
      '<span>' + escapeHTML(label) + '</span>' + (Number(attempt.xpAwarded || 0) > 0
        ? '<small>+' + Number(attempt.xpAwarded) + ' XP</small>' : '') + '</div>';
  }

  function cardHTML(q: NormalizedQuestion): string {
    const attempted = !!q.attempt;
    const showSolution = q.revealed;
    const yourLabels = q.selected.length ? q.selected : (q.integerValue ? [q.integerValue] : []);
    return '<article class="q-card" data-uid="' + escapeHTML(q.uid) + '">' +
      questionHeadHTML(q, { yearBadge: true }) +
      '<div class="tg-answer-area">' + answerAreaHTML(q) + '</div>' +
      resultHTML(q) +
      (q.selfPrompt && !attempted ? '<div class="tg-answer-actions tg-self-verdict"><span class="small muted">Were you right?</span>' +
        '<button class="btn btn--success btn--sm" type="button" data-action="self-yes">I got it right</button>' +
        '<button class="btn btn--danger btn--sm" type="button" data-action="self-no">I got it wrong</button></div>' : '') +
      '<div class="tg-explain' + (showSolution ? '' : ' hidden') + '"><div class="explain-title">' + icon('info', 17) + ' Solution</div>' +
        explanationHTML(q, yourLabels) + '</div>' +
      '<div class="tg-card-footer"><span class="tg-save-state' + (attempted ? ' is-saved' : '') + '">' +
        (attempted ? '✓ Saved to your Telegram profile' : q.submitting ? 'Saving attempt…' : 'Answer to save progress') + '</span>' +
        '<button class="btn btn--ghost btn--sm" type="button" data-action="toggle-solution">' + (showSolution ? 'Hide solution' : 'Show answer') + '</button></div>' +
      '</article>';
  }

  function refreshCard(q: NormalizedQuestion) {
    const old = findCard(q.uid);
    if (!old) return;
    old.outerHTML = cardHTML(q);
    const next = findCard(q.uid);
    if (next) {
      wireCard(next, q);
    }
  }

  function wireCard(card: HTMLElement, q: NormalizedQuestion) {
    card.querySelectorAll('[data-option]').forEach((btn: HTMLElement) => {
      btn.addEventListener('click', () => {
        if (q.attempt || q.submitting) return;
        const label = btn.dataset.option || '';
        if (q.type === 'mcqm') {
          const at = q.selected.indexOf(label);
          if (at >= 0) q.selected.splice(at, 1); else q.selected.push(label);
        } else q.selected = [label];
        card.querySelectorAll('[data-option]').forEach((other: HTMLElement) => {
          const on = q.selected.indexOf(other.dataset.option || '') >= 0;
          other.classList.toggle('is-selected', on);
          other.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
      });
    });
    const integer = card.querySelector('[data-integer-input]') as HTMLInputElement | null;
    if (integer) integer.addEventListener('input', () => { q.integerValue = integer.value; });
    const submit = card.querySelector('[data-action="submit"]');
    if (submit) submit.addEventListener('click', () => submitAnswer(q));
    const prompt = card.querySelector('[data-action="self-prompt"]');
    if (prompt) prompt.addEventListener('click', () => {
      q.selfPrompt = true;
      q.revealed = true;
      refreshCard(q);
    });
    const yes = card.querySelector('[data-action="self-yes"]');
    if (yes) yes.addEventListener('click', () => submitAnswer(q, true));
    const no = card.querySelector('[data-action="self-no"]');
    if (no) no.addEventListener('click', () => submitAnswer(q, false));
    const toggle = card.querySelector('[data-action="toggle-solution"]');
    if (toggle) toggle.addEventListener('click', () => {
      q.revealed = !q.revealed;
      refreshCard(q);
    });
  }

  function renderList() {
    const list = $('#tg-list');
    if (!pageQuestions.length) {
      list.innerHTML = emptyState('search', 'No questions here yet', 'Pick another exam or clear the filter. New questions appear after the Turso bank is loaded.');
      return;
    }
    list.innerHTML = pageQuestions.map(cardHTML).join('');
    pageQuestions.forEach(q => {
      const card = findCard(q.uid);
      if (card) wireCard(card, q);
    });
  }

  function applySavedAttempt(q: NormalizedQuestion, attempt: SavedAttempt) {
    q.attempt = attempt;
    q.correctLabels = attempt.correctLabels || q.correctLabels;
    q.answerInferred = !!attempt.answerInferred;
    if (attempt.answerText != null) q.answerText = attempt.answerText;
    q.hasAnswer = q.correctLabels.length > 0 || !!q.answerText || attempt.gradeable !== false;
    q.revealed = true;
    q.selfPrompt = false;
    const answer = attempt.answer || {};
    if (answer.type === 'choice' && Array.isArray(answer.values)) q.selected = answer.values.map(String);
    if (answer.type === 'integer') q.integerValue = String(answer.value == null ? '' : answer.value);
    if (answer.type === 'self' && answer.response) {
      if (answer.response.type === 'choice' && Array.isArray(answer.response.values)) q.selected = answer.response.values.map(String);
      if (answer.response.type === 'integer') q.integerValue = String(answer.response.value == null ? '' : answer.response.value);
    }
  }

  async function submitAnswer(q: NormalizedQuestion, selfCorrect?: boolean) {
    if (q.attempt || q.submitting) return;
    let answer: any;
    if (typeof selfCorrect === 'boolean') {
      answer = { type: 'self', selfCorrect, response: responseFor(q) };
    } else if (q.grading.mode === 'server' && q.grading.answerType === 'integer') {
      const value = q.integerValue.trim();
      if (!value) { toast('Type your answer first.', 'info'); return; }
      answer = { type: 'integer', value };
    } else if (q.grading.mode === 'server') {
      if (!q.selected.length) { toast('Select an answer first.', 'info'); return; }
      answer = { type: 'choice', values: q.selected.slice() };
    } else {
      q.selfPrompt = true;
      q.revealed = true;
      refreshCard(q);
      return;
    }
    q.submitting = true;
    q.attemptId = q.attemptId || randomId();
    refreshCard(q);
    try {
      const res = await callEndpoint('recordAttempt', {
        attemptId: q.attemptId,
        questionUid: q.uid,
        mode: 'practice',
        answer
      });
      const saved: SavedAttempt = Object.assign({}, res.attempt, {
        answer,
        correctLabels: Array.isArray(res.correctLabels) ? res.correctLabels : q.correctLabels,
        answerInferred: !!res.answerInferred,
        answerText: res.answerText != null ? res.answerText : q.answerText,
        gradeable: !!res.gradeable
      });
      applySavedAttempt(q, saved);
      applyProfilePayload(res);
      toast(res.duplicate ? 'Attempt was already saved.'
        : Number(res.attempt.xpAwarded || 0) > 0 ? 'Attempt saved · +' + Number(res.attempt.xpAwarded) + ' XP'
        : 'Attempt saved.', 'success');
    } catch (err) {
      // callEndpoint published the safe diagnostic; never log the raw error or
      // answer payload here. The attempt ID remains available for a safe retry.
      toast(friendlyError(err), 'error');
    } finally {
      q.submitting = false;
      refreshCard(q);
    }
  }

  /* ---------- Feed ---------- */
  function renderStatus(res: FeedResponse, shown: number) {
    const from = shown ? (res.page - 1) * (res.limit || PAGE_SIZE) + 1 : 0;
    const to = from ? from + shown - 1 : 0;
    let html = icon('list', 15) + ' Showing <b>' + from + '–' + to + '</b>';
    if (res.total != null) html += ' of <b>' + Number(res.total).toLocaleString() + '</b>';
    html += ' ' + escapeHTML(res.exam) + (state.subject ? ' / ' + escapeHTML(state.subject) : '') + ' questions';
    $('#tg-status').innerHTML = '<span class="results-count">' + html + '</span>';
  }

  function pageButtons(page: number, total: number): string {
    const nums = new Set([1, total, page - 1, page, page + 1]);
    const ordered = Array.from(nums).filter(n => n >= 1 && n <= total).sort((a, b) => a - b);
    let html = '', last = 0;
    ordered.forEach(n => {
      if (last && n - last > 1) html += '<span class="page-ellipsis">…</span>';
      html += '<button class="page-btn' + (n === page ? ' current' : '') + '" data-page-jump="' + n + '"' +
        (n === page ? ' aria-current="page"' : '') + '>' + n + '</button>';
      last = n;
    });
    return html;
  }

  function renderPager() {
    const pager = $('#tg-pager');
    let html = '<div class="pagination">' +
      '<button class="page-btn" id="tgp-prev"' + (state.page <= 1 ? ' disabled' : '') + ' aria-label="Previous page">←</button>';
    if (state.pages > 1) html += pageButtons(state.page, state.pages);
    html += '<button class="page-btn" id="tgp-next"' + ((state.pages ? state.page >= state.pages : state.hasMore === false) ? ' disabled' : '') + ' aria-label="Next page">→</button></div>' +
      '<div class="page-info center">Page ' + state.page + (state.pages ? ' of ' + state.pages : '') + ' · 8 per page' +
      (state.total ? ' · ' + Number(state.total).toLocaleString() + ' questions' : '') + '</div>';
    pager.innerHTML = html;
    const prev = $('#tgp-prev'), next = $('#tgp-next');
    if (prev) prev.addEventListener('click', () => { if (state.page > 1) { state.page--; loadPage(); } });
    if (next) next.addEventListener('click', () => {
      const more = state.pages ? state.page < state.pages : state.hasMore !== false;
      if (more) { state.page++; loadPage(); }
    });
    pager.querySelectorAll('[data-page-jump]').forEach((btn: HTMLElement) => btn.addEventListener('click', () => {
      state.page = parseInt(btn.dataset.pageJump, 10); loadPage();
    }));
  }

  function friendlyError(err: any): string {
    if (err && err.diagnostic) return err.diagnostic.message;
    // Errors from the endpoint boundary already carry a safe diagnostic. This
    // fallback also prevents an unexpected raw error message from being painted
    // into the page or copied into an admin report.
    if (MX.TgDiagnostics && typeof MX.TgDiagnostics.describe === 'function') {
      return MX.TgDiagnostics.describe(err && err.endpoint || 'unknown', err, window.location.host).message;
    }
    return 'The Mini App could not complete the request. Reload and try again.';
  }

  async function loadAttempts(qs: NormalizedQuestion[], sequence: number) {
    if (!qs.length) return;
    try {
      const res = await callEndpoint('getAttempts', { questionUids: qs.map(q => q.uid) });
      if (sequence !== feedSequence) return;
      let changed = false;
      (res.attempts || []).forEach((attempt: SavedAttempt) => {
        const q = current.get(attempt.questionUid || '');
        // Do not overwrite a newer submission made while restoration was in flight.
        if (q && !q.attempt) { applySavedAttempt(q, attempt); changed = true; }
      });
      if (changed) renderList();
    } catch (e) {
      // Restoration is an enhancement; callEndpoint keeps the failure visible
      // in the diagnostic panel without exposing question or identity data.
    }
  }

  async function loadPage() {
    if (state.loading) return;
    state.loading = true;
    const sequence = ++feedSequence;
    const list = $('#tg-list');
    list.innerHTML = '<div class="tg-loading-card"><span class="tg-spinner"></span><p>Loading questions…</p></div>';
    try {
      const res: FeedResponse = await callEndpoint('getQuestions', {
        exam: state.exam, page: state.page, subject: state.subject || ''
      });
      if (sequence !== feedSequence) return;
      // UI.mrender() typesets question text while building the HTML. Wait for
      // the self-hosted math renderer, never for Bank.ready or question shards.
      if (window.MX && MX.Math && MX.Math.ready) await MX.Math.ready;
      if (sequence !== feedSequence) return;
      state.page = res.page || 1;
      state.pages = res.pages || 0;
      state.total = res.total || 0;
      state.hasMore = res.hasMore !== false;
      current.clear();
      pageQuestions = (res.questions || []).map(normalizeRow);
      pageQuestions.forEach(q => current.set(q.uid, q));
      renderStatus(res, pageQuestions.length);
      renderList();
      renderPager();
      await loadAttempts(pageQuestions, sequence);
    } catch (err) {
      if (sequence !== feedSequence) return;
      pageQuestions = [];
      current.clear();
      list.innerHTML = emptyState('info', 'Could not load questions', escapeHTML(friendlyError(err)));
      renderPager();
    } finally {
      if (sequence === feedSequence) state.loading = false;
    }
  }

  async function refreshMeta() {
    try {
      const res = await callEndpoint('getMeta', {});
      const exams = res.exams || {};
      $('#tg-tabs').querySelectorAll('[data-exam]').forEach((btn: HTMLElement) => {
        const n = exams[btn.dataset.exam];
        btn.textContent = btn.dataset.exam + (n != null ? ' · ' + Number(n).toLocaleString() : '');
      });
    } catch (e) { /* Badges are cosmetic; callEndpoint shows the safe error. */ }
  }

  /* ---------- Profile ---------- */
  function formatDate(seconds: number): string {
    if (!seconds) return 'Today';
    try { return new Date(Number(seconds) * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); }
    catch (e) { return 'Recently'; }
  }

  function initials(name: string): string {
    const parts = String(name || 'T').trim().split(/\s+/).filter(Boolean);
    return (parts.slice(0, 2).map(part => part.charAt(0)).join('') || 'T').toUpperCase();
  }

  function recentLabel(attempt: SavedAttempt): string {
    const q = current.get(attempt.questionUid || '');
    if (q) return q.paperTitle + (q.number ? ' · Q' + q.number : '');
    const parts = String(attempt.questionUid || '').split('/').filter(Boolean);
    if (parts.length >= 2) return parts[parts.length - 2] + ' · ' + parts[parts.length - 1];
    return 'Saved practice question';
  }

  function renderProfile() {
    const root = $('#tg-profile-content');
    if (!root) return;
    if (!state.profile) {
      root.innerHTML = state.profileError
        ? '<div class="tg-profile-error">' + escapeHTML(state.profileError) + '<div class="tg-answer-actions"><button class="btn btn--soft btn--sm" id="tg-profile-retry" type="button">Try again</button></div></div>'
        : '<div class="tg-loading-card"><span class="tg-spinner"></span><p>Loading your Telegram profile…</p></div>';
      const retry = $('#tg-profile-retry');
      if (retry) retry.addEventListener('click', () => loadProfile());
      return;
    }
    const p = state.profile;
    const pr = state.progress || {
      attempts: 0, correct: 0, accuracy: 0, xp: 0, xpPerCorrectAnswer: 10, level: 1,
      currentStreak: 0, longestStreak: 0, levelFloorXp: 0, nextLevelXp: 100,
      xpIntoLevel: 0, xpForNextLevel: 100, levelProgress: 0
    } as Progress;
    const username = p.username ? '@' + p.username : 'No Telegram username set';
    const member = p.memberNumberStatus === 'approved' && p.memberNumber
      ? 'Member No. <strong>' + escapeHTML(String(p.memberNumber)) + '</strong>'
      : 'Member number <strong>Not assigned</strong>';
    const recent = (state.recent || []).map(attempt => {
      const self = attempt.gradingMode === 'self' || attempt.gradeable === false;
      const cls = self ? 'tg-recent-icon--self' : attempt.correct ? 'tg-recent-icon--ok' : 'tg-recent-icon--bad';
      const status = self ? 'Self-assessed' : attempt.correct ? 'Correct' : 'Reviewed';
      return '<div class="tg-recent-item"><span class="tg-recent-icon ' + cls + '">' + icon(self ? 'info' : attempt.correct ? 'check' : 'x', 15) + '</span>' +
        '<div class="tg-recent-copy"><strong>' + escapeHTML(recentLabel(attempt)) + '</strong><small>' + escapeHTML(status + ' · ' + (attempt.mode || 'practice') + (attempt.createdAt ? ' · ' + formatDate(attempt.createdAt) : '')) + '</small></div>' +
        (Number(attempt.xpAwarded || 0) > 0 ? '<span class="tg-recent-xp">+' + Number(attempt.xpAwarded) + ' XP</span>' : '') + '</div>';
    }).join('');
    root.innerHTML =
      '<section class="tg-profile-hero"><div class="tg-profile-identity"><div class="tg-avatar">' + escapeHTML(initials(p.displayName)) + '</div>' +
      '<div class="tg-profile-name"><h2>' + escapeHTML(p.displayName) + '</h2><p>' + escapeHTML(username) + '</p></div></div>' +
      '<div class="tg-profile-badges"><span class="tg-profile-badge">Level ' + Number(pr.level) + '</span>' +
      '<span class="tg-profile-badge">' + Number(pr.xp).toLocaleString() + ' XP</span></div>' +
      '<div class="tg-profile-meta"><span>Account ID <strong>#' + Number(p.accountId) + '</strong></span><span>' + member + '</span><span>Joined <strong>' + escapeHTML(formatDate(p.createdAt)) + '</strong></span></div></section>' +
      '<div class="tg-stat-grid">' +
      '<div class="tg-stat"><span class="tg-stat-icon">' + icon('list', 19) + '</span><strong class="tg-stat-value">' + Number(pr.attempts).toLocaleString() + '</strong><span class="tg-stat-label">Attempts</span></div>' +
      '<div class="tg-stat"><span class="tg-stat-icon">' + icon('target', 19) + '</span><strong class="tg-stat-value">' + Number(pr.accuracy) + '%</strong><span class="tg-stat-label">Accuracy</span></div>' +
      '<div class="tg-stat"><span class="tg-stat-icon">' + icon('check', 19) + '</span><strong class="tg-stat-value">' + Number(pr.correct).toLocaleString() + '</strong><span class="tg-stat-label">Correct</span></div>' +
      '<div class="tg-stat"><span class="tg-stat-icon">' + icon('fire', 19) + '</span><strong class="tg-stat-value">' + Number(pr.currentStreak) + 'd</strong><span class="tg-stat-label">Day streak</span></div></div>' +
      '<section class="tg-progress-card"><div class="tg-progress-card-head"><div><h3>Level ' + Number(pr.level) + ' · ' + Number(pr.xp).toLocaleString() + ' XP</h3><p>Correct machine-graded answers earn ' + Number(pr.xpPerCorrectAnswer || 10) + ' XP. Incorrect and self-assessed attempts earn 0 XP.</p></div><span class="tg-progress-number">' + Number(pr.levelProgress) + '%</span></div>' +
      '<div class="tg-progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + Number(pr.levelProgress) + '"><i style="width:' + Number(pr.levelProgress) + '%"></i></div>' +
      '<div class="tg-progress-foot"><span>' + Number(pr.xpIntoLevel).toLocaleString() + ' / ' + Number(pr.nextLevelXp - pr.levelFloorXp).toLocaleString() + ' XP this level</span><span>' + Number(pr.xpForNextLevel).toLocaleString() + ' XP to level ' + (Number(pr.level) + 1) + '</span></div></section>' +
      '<section class="tg-recent-card"><h3>Recent attempts</h3><p>Your latest saved activity, restored from the server.</p><div class="tg-recent-list">' +
      (recent || '<div class="tg-empty-recent">No attempts yet. Solve your first question and it will appear here.</div>') + '</div></section>';
  }

  function applyProfilePayload(payload: ProfilePayload) {
    if (!payload || !payload.profile || !payload.progress) return;
    // A slow profile response must not paint over a newer attempt response.
    if (state.progress && (payload.progress.attempts < state.progress.attempts ||
      payload.progress.xp < state.progress.xp)) return;
    state.profile = payload.profile;
    state.progress = payload.progress;
    state.recent = payload.recentAttempts || state.recent;
    state.profileError = '';
    updateConnectionPill();
    const displayName = payload.profile.displayName || 'Telegram learner';
    const name = $('#tg-user-name');
    if (name) name.textContent = displayName;
    const chip = $('#tg-user-chip');
    if (chip) chip.setAttribute('aria-label', 'Open profile for ' + displayName);
    renderProfile();
    if (payload.profile.isAdmin && !state.adminLoaded && !state.adminLoading) loadAdminOverview();
  }

  async function loadProfile() {
    const sequence = ++profileSequence;
    state.profileError = '';
    try {
      const res: ProfilePayload = await callEndpoint('getProfile', {});
      if (sequence !== profileSequence) return;
      applyProfilePayload(res);
    } catch (err) {
      if (sequence !== profileSequence) return;
      state.profileError = friendlyError(err);
      renderProfile();
    }
  }

  async function loadAdminOverview() {
    if (!state.profile || !state.profile.isAdmin || state.adminLoading || state.adminLoaded) return;
    state.adminLoading = true;
    const root = $('#tg-admin-overview');
    try {
      const res = await callEndpoint('getAdminOverview', {});
      state.adminLoaded = true;
      const exams = Object.keys(res.exams || {}).map(exam => '<span>' + escapeHTML(exam) + ': ' + Number(res.exams[exam]).toLocaleString() + '</span>').join('');
      const users = (res.recentUsers || []).map((user: any) => '<div class="tg-admin-user"><span><strong>' + escapeHTML(user.displayName) + '</strong> · #' + Number(user.accountId) + '</span><span>Lv ' + Number(user.level) + ' · ' + Number(user.xp).toLocaleString() + ' XP</span></div>').join('');
      root.innerHTML = '<h3>Top-admin overview</h3><p>Read-only totals from the verified admin endpoint. Role delegation is not enabled yet.</p>' +
        '<div class="tg-admin-totals"><span>' + Number(res.totals.users).toLocaleString() + ' profiles</span><span>' + Number(res.totals.attempts).toLocaleString() + ' attempts</span>' + exams + '</div>' +
        (users || '<p class="muted">No profiles yet.</p>');
      root.classList.remove('hidden');
    } catch (e) {
      root.innerHTML = '<p class="tg-profile-error">' + escapeHTML(friendlyError(e)) + '</p>';
      root.classList.remove('hidden');
    } finally { state.adminLoading = false; }
  }

  /* ---------- Navigation and boot ---------- */
  function setView(view: string) {
    state.view = view === 'profile' ? 'profile' : 'practice';
    const profile = state.view === 'profile';
    $('#tg-practice-view').classList.toggle('hidden', profile);
    $('#tg-profile-view').classList.toggle('hidden', !profile);
    document.querySelectorAll('[data-view]').forEach((btn: HTMLElement) => {
      const active = btn.dataset.view === state.view;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-current', active ? 'page' : 'false');
    });
    if (profile) {
      renderProfile();
      if (state.profile && state.profile.isAdmin) loadAdminOverview();
    }
    try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) { window.scrollTo(0, 0); }
  }

  function wireNavigation() {
    document.querySelectorAll('[data-view]').forEach((btn: HTMLElement) => btn.addEventListener('click', () => setView(btn.dataset.view || 'practice')));
    const chip = $('#tg-user-chip');
    if (chip) chip.addEventListener('click', () => setView('profile'));
    const refresh = $('#tg-refresh');
    if (refresh) refresh.addEventListener('click', () => {
      loadProfile();
      refreshMeta();
      loadPage();
    });
  }

  function syncTabs() {
    $('#tg-tabs').querySelectorAll('[data-exam]').forEach((btn: HTMLElement) => {
      const active = btn.dataset.exam === state.exam;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
  }

  function wireTabs() {
    $('#tg-tabs').querySelectorAll('[data-exam]').forEach((btn: HTMLElement) => btn.addEventListener('click', () => {
      if (state.exam === btn.dataset.exam) return;
      state.exam = btn.dataset.exam || EXAMS[0];
      state.page = 1;
      syncTabs();
      loadPage();
    }));
  }

  function lockView() {
    $('#tg-app').classList.add('hidden');
    $('#tg-bottom-nav').classList.add('hidden');
    const lock = $('#tg-lock');
    lock.classList.remove('hidden');
    lock.innerHTML = '<h3>' + icon('info', 20) + ' Telegram only</h3>' +
      '<p>This Mini App uses Telegram\'s signed initData for every request. Open it from the bot with <b>/practice</b> or the bot menu button.</p>' +
      '<p>Your profile and progress are created automatically on your first verified visit.</p>';
  }

  async function init() {
    if (booted) return;
    const studio = window.MX && MX.TgStudio;
    if (studio && studio.active === 'pending') {
      document.addEventListener('tg-studio-fallback', () => { studio.active = false; init(); }, { once: true });
      return;
    }
    if (studio && studio.active === true) return;
    booted = true;
    if (typeof $ !== 'function' || !MX.UI) return;
    if (tg) {
      try { tg.ready(); tg.expand(); } catch (e) { /* older clients */ }
      try {
        if (typeof tg.setHeaderColor === 'function') tg.setHeaderColor('#0F5257');
        if (typeof tg.setBackgroundColor === 'function') tg.setBackgroundColor('#f5f8f7');
        if (tg.colorScheme === 'dark' && !localStorage.getItem('mx_theme')) document.documentElement.setAttribute('data-theme', 'dark');
      } catch (e) { /* storage/theme is optional */ }
    }
    if (!initData) { lockView(); return; }
    $('#tg-app').classList.remove('hidden');
    $('#tg-bottom-nav').classList.remove('hidden');
    wireNavigation();
    wireTabs();
    syncTabs();
    setView('practice');
    updateConnectionPill();
    await loadProfile();
    refreshMeta();
    loadPage();
  }

  if (document.body.dataset.page === 'tg') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
  }
})();
