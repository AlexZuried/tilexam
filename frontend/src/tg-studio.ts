/* Tilexam Telegram Studio: chapter/paper catalog, resumable sets, local-first
 * settings/progress, and server-verified grading. The legacy tg-app remains a
 * fallback if this progressive enhancement cannot initialize. */
'use strict';

(function () {
  const tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
  const initData = tg && typeof tg.initData === 'string' ? tg.initData : '';
  const store = MX.TgStore;
  if (!store) return;
  const { $, escapeHTML } = MX;
  const { icon, emptyState, questionHeadHTML, explanationHTML, toast } = MX.UI;
  const state: any = {
    view: 'practice', mode: 'chapter', exam: 'JEE Main', subject: '', chapter: '', paperId: '',
    year: '', type: '', questionType: '', page: 1, limit: store.loadSettings().pageSize,
    settings: store.loadSettings(), catalog: [], catalogStorage: 'legacy', selection: null,
    sessionId: '', sessions: store.loadSessions(), questions: [], hasMore: false,
    profile: null, progress: null, recent: [], profileError: '', profileFromCache: false,
    diagnostics: {}, loading: false, lastRead: { roundTrips: 0, fromCache: false }
  };
  const current = new Map<string, any>();
  let feedSequence = 0;
  let sessionSaveSequence = 0;
  let sessionSaveTimer: any = null;
  let wired = false;

  function node(id: string): any { return $('#' + id); }
  function html(id: string, value: string) { const element = node(id); if (element) element.innerHTML = value; }
  function show(id: string, visible: boolean) { const element = node(id); if (element) element.classList.toggle('hidden', !visible); }
  function target(event: any): any { return event && event.target && typeof event.target.closest === 'function' ? event.target : null; }
  function textOf(value: any): string { return Array.isArray(value) ? value.join('\n') : String(value == null ? '' : value); }
  function prettySlug(value: string): string { return String(value || 'general').replace(/[-_]+/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase()); }
  function formatPaperDate(paper: any): string {
    if (!paper || !paper.dateTs) return String(paper && paper.date || 'Date not supplied');
    try { return new Date(Number(paper.dateTs)).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }); }
    catch (e) { return String(paper.date || 'Date not supplied'); }
  }
  function formatTime(milliseconds: number): string {
    if (!milliseconds) return 'Recently';
    try { return new Date(milliseconds).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); }
    catch (e) { return 'Recently'; }
  }
  function formatProfileDate(seconds: number): string { return formatTime(Number(seconds) * 1000); }

  /* ---------- Safe Telegram endpoint boundary ---------- */
  function friendlyError(error: any): string {
    if (error && error.diagnostic) return error.diagnostic.message;
    return 'The Mini App could not complete the request. Reload and try again.';
  }
  function renderDiagnostics() {
    const items = Object.keys(state.diagnostics).map(key => state.diagnostics[key]);
    show('tg-studio-diagnostics', items.length > 0);
    if (!items.length) { html('tg-studio-diagnostics', ''); return; }
    html('tg-studio-diagnostics', items.map(item =>
      '<article class="tg-diagnostic-item"><strong>' + escapeHTML(item.endpoint) + '</strong><p>' + escapeHTML(item.message) + '</p>' +
      '<details><summary>Safe technical report</summary><pre>' + escapeHTML(item.report) + '</pre></details></article>').join('') +
      '<button class="btn btn--soft btn--sm" type="button" data-studio-action="retry">Retry connection</button>');
  }
  function endpointFailure(name: string, error: any): any {
    const source = error && typeof error === 'object' ? error : {};
    let diagnostic: any;
    try {
      diagnostic = MX.TgDiagnostics.describe(name, {
        type: source.type || 'ENDPOINT_ERROR', code: source.code, parameters: source.parameters,
        status: source.status || source.httpStatus || source.statusCode, message: source.message
      }, window.location.host);
    } catch (e) {
      diagnostic = { endpoint: name, message: friendlyError(null), report: 'Tilexam Mini App diagnostic\nRequest: POST /api/' + name + '\nRaw error omitted.' };
    }
    state.diagnostics[name] = diagnostic;
    renderDiagnostics();
    const wrapped: any = new Error(diagnostic.message);
    wrapped.diagnostic = diagnostic;
    return wrapped;
  }
  function callEndpoint(name: string, input: any): Promise<any> {
    return new Promise((resolve, reject) => {
      let settled = false;
      if (!tg || !tg.Serverless || typeof tg.Serverless.call !== 'function') {
        reject(endpointFailure(name, { type: 'NO_BRIDGE' })); return;
      }
      try {
        tg.Serverless.call(name, input || {}, (error: any, result: any) => {
          if (settled) return;
          settled = true;
          if (error) { reject(endpointFailure(name, error)); return; }
          delete state.diagnostics[name];
          renderDiagnostics();
          const value = result && result.ok === true && result.result && typeof result.result === 'object' &&
            !result.profile && !result.questions && !result.exams ? result.result : result;
          resolve(value);
        });
      } catch (error) { if (!settled) { settled = true; reject(endpointFailure(name, error)); } }
    });
  }

  /* ---------- Theme and settings ---------- */
  function applyTheme() {
    const choice = state.settings.theme;
    const dark = choice === 'dark' || (choice === 'system' && ((tg && tg.colorScheme === 'dark') ||
      (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches)));
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    try {
      if (choice === 'system') window.localStorage.removeItem('mx_theme');
      else window.localStorage.setItem('mx_theme', choice);
    } catch (e) { /* local settings are optional */ }
    try {
      if (tg && typeof tg.setHeaderColor === 'function') tg.setHeaderColor(dark ? '#102f31' : '#0F5257');
      if (tg && typeof tg.setBackgroundColor === 'function') tg.setBackgroundColor(dark ? '#102322' : '#f5f8f7');
    } catch (e) { /* older Telegram clients */ }
    renderSettings();
  }
  function renderSettings() {
    const selector = node('tg-studio-page-size');
    if (selector) {
      if (!selector.options || !selector.options.length) {
        selector.innerHTML = Array.from({ length: 10 }, (_, index) => '<option value="' + (index + 1) + '">' + (index + 1) + (index === 9 ? ' (default)' : '') + '</option>').join('');
      }
      selector.value = String(state.limit);
    }
    document.querySelectorAll('[data-theme-choice]').forEach((button: any) => {
      const active = button.dataset.themeChoice === state.settings.theme;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    renderMetrics();
  }
  function renderMetrics() {
    const value = store.getMetrics();
    html('tg-studio-metrics', '<strong>This visit:</strong> ' + value.cacheHits + ' cache hits · ' + value.dbRoundTrips +
      ' Turso pipeline round trips · ' + value.questionsReceived + ' questions received.<small>Round trips count backend HTTP pipelines, not Telegram/Turso internal billed row reads. Cached pages report 0 new round trips.</small>');
  }

  /* ---------- Catalog and selection ---------- */
  function examView(): any { return state.catalog.find((exam: any) => exam.name === state.exam) || null; }
  function renderMode() {
    html('tg-studio-mode', [
      { id: 'chapter', icon: '🧭', title: 'Chapter-wise', text: 'Subject → chapter → newest year and shift' },
      { id: 'paper', icon: '📄', title: 'Paper-wise', text: 'Full papers → newest date and shift first' }
    ].map(mode => '<button type="button" class="tg-mode-card' + (state.mode === mode.id ? ' is-active' : '') +
      '" data-studio-mode="' + mode.id + '" aria-pressed="' + (state.mode === mode.id) + '"><span>' + mode.icon + '</span><strong>' + mode.title + '</strong><small>' + mode.text + '</small></button>').join(''));
  }
  function renderExams() {
    html('tg-studio-exams', state.catalog.length ? state.catalog.map((exam: any) =>
      '<button class="tg-exam-tab' + (exam.name === state.exam ? ' is-active' : '') + '" type="button" role="tab" data-studio-exam="' + escapeHTML(exam.name) +
      '" aria-selected="' + (exam.name === state.exam) + '">' + escapeHTML(exam.name) + '<small>' + Number(exam.paperCount || 0) + ' papers</small></button>').join('') :
      '<span class="muted small">Loading available exams…</span>');
  }
  function selectOptions(values: any[], selected: string, allLabel: string): string {
    return '<option value="">' + escapeHTML(allLabel) + '</option>' + values.map(value => {
      const item = typeof value === 'object' ? value : { value: String(value), label: String(value) };
      return '<option value="' + escapeHTML(item.value) + '"' + (String(item.value) === String(selected) ? ' selected' : '') + '>' + escapeHTML(item.label) + '</option>';
    }).join('');
  }
  function renderFilters() {
    const exam = examView();
    if (!exam) { html('tg-studio-filters', ''); return; }
    const years = (exam.years || []).map((year: any) => ({ value: year.year, label: year.year + ' · ' + year.paperCount + ' papers' }));
    const types = Array.from(new Set((exam.papers || []).map((paper: any) => paper.type).filter(Boolean))).sort();
    const questionTypes = (exam.types || []).map((type: any) => ({ value: type.name, label: prettySlug(type.name) + ' · ' + Number(type.questionCount || 0) }));
    let content = '<label><span>Year</span><select class="input" data-studio-filter="year">' + selectOptions(years, state.year, 'All years') + '</select></label>' +
      '<label><span>Paper type</span><select class="input" data-studio-filter="type">' + selectOptions(types, state.type, 'All paper types') + '</select></label>' +
      '<label><span>Question type</span><select class="input" data-studio-filter="questionType">' + selectOptions(questionTypes, state.questionType, 'All question types') + '</select></label>';
    if (state.mode === 'paper') {
      const subjects = (exam.subjects || []).map((subject: any) => ({ value: subject.name, label: subject.name + ' · ' + Number(subject.questionCount || 0) }));
      content += '<label><span>Subject</span><select class="input" data-studio-filter="subject">' + selectOptions(subjects, state.subject, 'All subjects') + '</select></label>';
    }
    html('tg-studio-filters', content);
  }
  function clearAttempt() {
    // Invalidate an in-flight response even when the user only closes/changes
    // the selector; an old page must never paint into a cleared/newer set.
    feedSequence++; state.loading = false;
    state.selection = null; state.sessionId = ''; state.questions = []; current.clear();
    state.page = 1; state.hasMore = false;
    show('tg-studio-question-area', false);
  }
  function renderCatalog() {
    const exam = examView();
    const chapterMode = state.mode === 'chapter';
    html('tg-studio-catalog-title', chapterMode ? 'Choose a subject and chapter' : 'Choose a paper');
    html('tg-studio-catalog-subtitle', chapterMode ? 'One scoped entry per chapter · latest year first' : 'Newest date and shift first · date, shift, and type shown on every paper');
    if (!exam) { html('tg-studio-catalog', '<div class="tg-loading-card"><span class="tg-spinner"></span><p>Loading catalog metadata…</p></div>'); return; }
    if (chapterMode) {
      if (!state.subject) {
        html('tg-studio-catalog', '<div class="tg-subject-grid">' + (exam.subjects || []).map((subject: any) =>
          '<button type="button" class="tg-subject-card" data-subject-choice="' + escapeHTML(subject.name) + '"><span>📚</span><strong>' + escapeHTML(subject.name) +
          '</strong><small>' + Number(subject.questionCount || 0).toLocaleString() + ' questions · ' + (subject.units || []).length + ' units</small></button>').join('') + '</div>');
        return;
      }
      const subject = (exam.subjects || []).find((item: any) => item.name === state.subject);
      if (!subject) { state.subject = ''; renderCatalog(); return; }
      const unique = new Map<string, any>();
      (subject.units || []).forEach((unit: any) => (unit.chapters || []).forEach((chapter: any) => {
        if (!unique.has(chapter.key)) unique.set(chapter.key, Object.assign({}, chapter, { unit: unit.name }));
      }));
      const chapters = Array.from(unique.values()).sort((a, b) => (Number(b.latestYear) || 0) - (Number(a.latestYear) || 0) || a.name.localeCompare(b.name));
      html('tg-studio-catalog', '<button type="button" class="btn btn--ghost btn--sm tg-back-button" data-subject-back>← All subjects</button>' +
        '<div class="tg-selected-subject"><strong>' + escapeHTML(subject.name) + '</strong><span>' + chapters.length + ' chapters</span></div>' +
        '<div class="tg-chapter-list">' + chapters.map((chapter: any) =>
          '<button type="button" class="tg-chapter-card" data-chapter-choice="' + escapeHTML(chapter.key) + '"><span class="tg-chapter-arrow">→</span><span><strong>' + escapeHTML(chapter.name) +
          '</strong><small>' + escapeHTML(chapter.unit || 'General') + ' · ' + Number(chapter.questionCount || 0).toLocaleString() + ' questions</small></span><span class="tg-year-badge">' + escapeHTML(chapter.latestYear || '—') + '</span></button>').join('') + '</div>');
      return;
    }
    const papers = (exam.papers || []).filter((paper: any) => {
      if (state.year && String(paper.year) !== String(state.year)) return false;
      if (state.type && paper.type !== state.type) return false;
      if (state.subject && paper.subjectCounts && !Object.prototype.hasOwnProperty.call(paper.subjectCounts, state.subject)) return false;
      return true;
    }).sort((a: any, b: any) => ((Number(b.dateTs) || -Infinity) - (Number(a.dateTs) || -Infinity)) ||
      (Number(b.shiftRank) - Number(a.shiftRank)) || (Number(b.year) - Number(a.year)) ||
      (String(a.paperId) === String(b.paperId) ? 0 : String(a.paperId) < String(b.paperId) ? 1 : -1));
    html('tg-studio-catalog', papers.length ? '<div class="tg-paper-list">' + papers.map((paper: any) =>
      '<button type="button" class="tg-paper-card" data-paper-choice="' + escapeHTML(paper.paperId) + '"><span class="tg-paper-date"><strong>' + escapeHTML(formatPaperDate(paper)) +
      '</strong><small>' + escapeHTML(paper.shift || 'Standard') + ' · ' + escapeHTML(paper.type || 'other') + '</small></span><span class="tg-paper-copy"><strong>' + escapeHTML(paper.title) +
      '</strong><small>' + escapeHTML(paper.date || '') + '</small></span><span class="tg-paper-count">' + Number(paper.questionCount || 0) + '<small>questions</small></span></button>').join('') + '</div>' :
      emptyState('search', 'No papers match', 'Clear a year, type, or subject filter and try again.'));
  }
  function makeSelection(page = state.page): any {
    return { mode: state.mode, exam: state.exam, subject: state.subject, chapter: state.chapter,
      paperId: state.paperId, year: state.year, type: state.type, questionType: state.questionType,
      page, limit: state.limit };
  }
  function selectionLabel(selection: any): string {
    if (!selection) return '';
    if (selection.mode === 'chapter') return selection.exam + ' · ' + selection.subject + ' · ' + prettySlug(selection.chapter);
    const exam = examView();
    const paper = exam && (exam.papers || []).find((item: any) => item.paperId === selection.paperId);
    return selection.exam + ' · ' + (paper ? paper.title : selection.paperId);
  }
  function renderSelection() {
    if (!state.selection) {
      html('tg-studio-selection', '<span>👆 ' + (state.mode === 'chapter' ? 'Choose a chapter to start your set.' : 'Choose a paper to start your set.') + '</span>');
      return;
    }
    html('tg-studio-selection', '<div><small>CURRENT SELECTION</small><strong>' + escapeHTML(selectionLabel(state.selection)) + '</strong></div>' +
      '<div class="tg-answer-actions"><button class="btn btn--soft btn--sm" type="button" data-selection-action="restart">↻ Restart set</button>' +
      '<button class="btn btn--ghost btn--sm" type="button" data-selection-action="change">Change</button></div>');
  }
  function renderCatalogAll() { renderMode(); renderExams(); renderFilters(); renderCatalog(); renderSelection(); }

  async function loadCatalog(force = false) {
    if (!force) {
      const cached = store.loadCatalog();
      if (cached) { state.catalog = cached.exams; state.catalogStorage = cached.storage; renderCatalogAll(); return; }
    }
    try {
      const response = await callEndpoint('getCatalog', {});
      store.recordRead(response.readRoundTrips == null ? 1 : response.readRoundTrips, 0);
      state.catalog = response.exams || []; state.catalogStorage = response.storage || 'legacy';
      store.saveCatalog(state.catalog, state.catalogStorage);
      if (!examView() && state.catalog.length) state.exam = state.catalog[0].name;
      renderCatalogAll(); renderMetrics();
    } catch (error) {
      html('tg-studio-catalog', emptyState('info', 'Catalog unavailable', escapeHTML(friendlyError(error))));
    }
  }

  /* ---------- Saved sessions: local first, Serverless on cache miss ---------- */
  function sessionTitle(session: any): string {
    if (session.mode === 'chapter') return session.exam + ' · ' + (session.subject || '') + ' · ' + prettySlug(session.chapter);
    const exam = state.catalog.find((item: any) => item.name === session.exam);
    const paper = exam && (exam.papers || []).find((item: any) => item.paperId === session.paperId);
    return session.exam + ' · ' + (paper ? paper.title : session.paperId);
  }
  function renderSessions() {
    html('tg-studio-sessions', state.sessions.length ? '<div class="tg-session-list">' + state.sessions.map((session: any) =>
      '<article class="tg-session-card"><span class="tg-session-icon">' + (session.mode === 'chapter' ? '🧭' : '📄') + '</span><div><strong>' + escapeHTML(sessionTitle(session)) +
      '</strong><small>Set ' + Number(session.page || 1) + ' · ' + Number(session.limit || 10) + ' questions · saved ' + escapeHTML(formatTime(session.updatedAt)) +
      (session.year ? ' · ' + escapeHTML(session.year) : '') + (session.type ? ' · ' + escapeHTML(session.type) : '') + '</small></div>' +
      '<button class="btn btn--primary btn--sm" type="button" data-resume-session="' + escapeHTML(session.sessionId) + '">Resume →</button></article>').join('') + '</div>' :
      emptyState('bookmarks', 'No saved sets yet', 'Choose a chapter or paper. Your position is cached on this device and saved to Telegram Serverless for cache-miss recovery.'));
  }
  function persistSession(immediate = false) {
    if (!state.selection || !state.sessionId) return;
    const selection = makeSelection(state.page);
    state.selection = selection;
    const session = Object.assign({}, selection, { sessionId: state.sessionId, position: (selection.page - 1) * selection.limit, updatedAt: Date.now() });
    const saveSequence = ++sessionSaveSequence;
    state.sessions = store.upsertSession(session);
    renderSessions();
    if (sessionSaveTimer) clearTimeout(sessionSaveTimer);
    const send = () => {
      callEndpoint('saveSession', session).then(response => {
        // A slower response for an older page must not replace the newer local
        // position while its own debounced save is still pending.
        if (saveSequence !== sessionSaveSequence) return;
        if (response && response.session) state.sessions = store.upsertSession(response.session);
        renderSessions();
      }).catch(() => { /* Local progress remains; the safe diagnostic is visible. No offline answer queue. */ });
    };
    if (immediate) send(); else sessionSaveTimer = setTimeout(send, 600);
  }
  async function loadSessions(force = false) {
    if (!force && state.sessions.length) { renderSessions(); return; }
    try {
      const response = await callEndpoint('getSessions', {});
      state.sessions = store.saveSessions(response.sessions || []);
      renderSessions();
    } catch (error) { if (!state.sessions.length) renderSessions(); }
  }
  function resumeSession(sessionId: string) {
    const session = state.sessions.find(item => item.sessionId === sessionId);
    if (!session) return;
    state.mode = session.mode; state.exam = session.exam; state.subject = session.subject || '';
    state.chapter = session.chapter || ''; state.paperId = session.paperId || '';
    state.year = session.year || ''; state.type = session.type || ''; state.questionType = session.questionType || '';
    state.limit = store.saveSettings(Object.assign({}, state.settings, { pageSize: session.limit })).pageSize;
    state.settings = store.loadSettings(); state.sessionId = session.sessionId;
    setView('practice'); renderCatalogAll(); applyTheme();
    startSelection(Number(session.page) || 1);
  }

  /* ---------- Question normalization/rendering ---------- */
  function normalizeRow(row: any): any {
    const raw = row.data || {};
    const options = ((raw.question && raw.question.options) || []).map((option: any, index: number) => ({
      label: String(option.label || String.fromCharCode(65 + index)), text: textOf(option.text), correct: !!option.correct
    }));
    let correctLabels = options.filter((option: any) => option.correct).map((option: any) => option.label);
    const answer = (raw.solution && raw.solution.answer) || {};
    if (!correctLabels.length && Array.isArray(answer.correct_options)) correctLabels = answer.correct_options.map(String);
    const answerText = Array.isArray(answer.text) ? answer.text.join(', ') : textOf(answer.text);
    const solutionText = raw.solution && raw.solution.text ? textOf(raw.solution.text) : '';
    const type = row.type || raw.type || 'mcq';
    const grading = row.grading || { mode: correctLabels.length ? 'server' : 'self', answerType: type === 'integer' ? 'integer' : 'choice', answerInferred: false };
    return {
      uid: row.uid, exam: row.exam, examSlug: MX.slugify ? MX.slugify(row.exam) : row.exam.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      year: String(row.year), paperId: row.paper_id, paperTitle: row.paper_title || row.paper_id,
      paperDate: row.paper_date || '', shift: row.shift || '', subject: row.subject,
      chapter: row.chapter || 'general', chapterDisplay: row.chapter_name || prettySlug(row.chapter),
      number: String(row.number || ''), type, difficulty: row.difficulty || 'Moderate',
      marks: store.marksFor(row.exam, row.paper_id, row.subject, raw.id, raw.marks),
      text: textOf(raw.question && raw.question.text), images: raw.question && Array.isArray(raw.question.images) ? raw.question.images : [],
      options, hasAnswer: grading.mode === 'server' || correctLabels.length > 0 || /-?\d/.test(answerText),
      correctLabels, answerInferred: !!grading.answerInferred, answerText, solutionText,
      solutionImages: raw.solution && Array.isArray(raw.solution.images) ? raw.solution.images : [],
      hasSolution: !!solutionText, custom: false, qid: raw.id, grading,
      selected: [], integerValue: '', attempt: null, revealed: false, selfPrompt: false, submitting: false, attemptId: ''
    };
  }
  function findCard(uid: string): any {
    const cards = node('tg-studio-list').querySelectorAll('.q-card');
    for (let index = 0; index < cards.length; index++) if (cards[index].dataset.uid === uid) return cards[index];
    return null;
  }
  function optionHTML(q: any, option: any): string {
    const attempted = !!q.attempt, selected = q.selected.includes(option.label);
    const graded = attempted && q.attempt.gradeable !== false;
    const correct = graded && q.correctLabels.includes(option.label);
    const wrong = graded && selected && q.correctLabels.length && !correct;
    return '<button type="button" class="opt' + (selected ? ' is-selected' : '') + (correct ? ' is-correct' : '') + (wrong ? ' is-wrong' : '') +
      '" data-option="' + escapeHTML(option.label) + '" aria-pressed="' + selected + '"' + (attempted || q.submitting ? ' disabled' : '') + '>' +
      '<span class="opt-label">' + escapeHTML(option.label) + '</span><span class="opt-text">' + MX.UI.mrender(option.text) + '</span><span class="opt-state">' + icon(wrong ? 'x' : 'check', 18) + '</span></button>';
  }
  function responseFor(q: any): any {
    if (q.type === 'integer' || q.grading.answerType === 'integer') return { type: 'integer', value: q.integerValue };
    if (q.options.length) return { type: 'choice', values: q.selected.slice() };
    return null;
  }
  function answerAreaHTML(q: any): string {
    const attempted = !!q.attempt, disabled = attempted || q.submitting;
    if (q.type === 'integer' || q.grading.answerType === 'integer') {
      return '<div class="tg-integer-row"><input class="input" data-integer-input type="text" inputmode="decimal" autocomplete="off" placeholder="Enter a numeric answer" value="' +
        escapeHTML(q.integerValue) + '"' + (disabled ? ' disabled' : '') + ' aria-label="Your numeric answer">' +
        (!attempted && q.grading.mode === 'server' ? '<button class="btn btn--primary" type="button" data-action="submit"' + (q.submitting ? ' disabled' : '') + '>' + (q.submitting ? 'Saving…' : 'Check answer') + '</button>' : '') + '</div>' +
        (!attempted && q.grading.mode === 'self' ? '<div class="tg-answer-actions"><button class="btn btn--soft btn--sm" data-action="self-prompt" type="button">Show solution & self-assess</button></div>' : '');
    }
    if (q.options.length) {
      let content = '<div class="options">' + q.options.map((option: any) => optionHTML(q, option)).join('') + '</div>';
      if (!attempted && q.grading.mode === 'server') content += '<div class="tg-answer-actions"><button class="btn btn--primary btn--sm" type="button" data-action="submit"' + (q.submitting ? ' disabled' : '') + '>' + (q.submitting ? 'Saving…' : q.type === 'mcqm' ? 'Check selected answers' : 'Check answer') + '</button></div>';
      else if (!attempted) content += '<div class="tg-answer-actions"><button class="btn btn--soft btn--sm" type="button" data-action="self-prompt">Show solution & self-assess</button></div>';
      return content;
    }
    return attempted ? '<div class="tg-self-note">Self-assessed attempt saved · 0 XP</div>' :
      '<div class="tg-self-note">' + icon('info', 17) + '<span>No reliable machine-readable key. Open the solution, then assess your answer honestly.</span></div><div class="tg-answer-actions"><button class="btn btn--soft btn--sm" data-action="self-prompt" type="button">Show solution & self-assess</button></div>';
  }
  function resultHTML(q: any): string {
    if (!q.attempt) return '';
    const attempt = q.attempt, self = attempt.gradingMode === 'self' || attempt.gradeable === false;
    const label = self ? 'Self-assessed · ' + (attempt.correct ? 'marked right' : 'marked wrong') : attempt.correct ? 'Correct answer' : 'Not quite — review the solution';
    const hasScore = attempt.score != null && Number.isFinite(Number(attempt.score));
    const score = hasScore ? Number(attempt.score) : 0;
    const scoreLabel = score < 0 ? '−' + Math.abs(score) : (score > 0 ? '+' + score : '0');
    return '<div class="tg-result ' + (self ? 'tg-result--self' : attempt.correct ? 'tg-result--correct' : 'tg-result--wrong') + '">' + icon(self ? 'info' : attempt.correct ? 'check' : 'x', 17) +
      '<span>' + escapeHTML(label) + '</span>' + (hasScore ? '<small>Score ' + scoreLabel + '</small>' : '') +
      (Number(attempt.xpAwarded || 0) > 0 ? '<small>+' + Number(attempt.xpAwarded) + ' XP</small>' : '') + '</div>';
  }
  function cardHTML(q: any, index: number): string {
    const attempted = !!q.attempt;
    const yourLabels = q.selected.length ? q.selected : q.integerValue ? [q.integerValue] : [];
    return '<article class="q-card" data-uid="' + escapeHTML(q.uid) + '">' + questionHeadHTML(q, { yearBadge: true, index, total: state.questions.length }) +
      '<div class="tg-question-context">' + escapeHTML(q.paperDate || '') + (q.shift ? ' · ' + escapeHTML(q.shift) : '') + '</div>' +
      '<div class="tg-answer-area">' + answerAreaHTML(q) + '</div>' + resultHTML(q) +
      (q.selfPrompt && !attempted ? '<div class="tg-answer-actions tg-self-verdict"><span class="small muted">Were you right?</span><button class="btn btn--success btn--sm" data-action="self-yes" type="button">I got it right</button><button class="btn btn--danger btn--sm" data-action="self-no" type="button">I got it wrong</button></div>' : '') +
      '<div class="tg-explain' + (q.revealed ? '' : ' hidden') + '"><div class="explain-title">' + icon('info', 17) + ' Solution</div>' + explanationHTML(q, yourLabels) + '</div>' +
      '<div class="tg-card-footer"><span class="tg-save-state' + (attempted ? ' is-saved' : '') + '">' + (attempted ? '✓ Saved to Telegram profile' : q.submitting ? 'Saving…' : 'Answer to save progress') + '</span>' +
      '<button class="btn btn--ghost btn--sm" type="button" data-action="toggle-solution">' + (q.revealed ? 'Hide solution' : 'Show answer') + '</button></div></article>';
  }
  function refreshCard(q: any) {
    if (current.get(q.uid) !== q) return; // a completed old request must not paint a newer set
    const card = findCard(q.uid); if (card) card.outerHTML = cardHTML(q, state.questions.indexOf(q));
  }
  function renderList() {
    const list = node('tg-studio-list');
    if (!state.questions.length) { list.innerHTML = emptyState('search', 'No questions match', 'Change the year/type filters or choose another chapter/paper.'); return; }
    list.innerHTML = state.questions.map(cardHTML).join('');
  }
  function applySavedAttempt(q: any, attempt: any) {
    q.attempt = attempt;
    q.correctLabels = attempt.correctLabels || q.correctLabels;
    q.answerInferred = !!attempt.answerInferred;
    if (attempt.answerText != null) q.answerText = attempt.answerText;
    q.hasAnswer = q.correctLabels.length > 0 || !!q.answerText || attempt.gradeable !== false;
    q.revealed = true; q.selfPrompt = false;
    const answer = attempt.answer || {};
    if (answer.type === 'choice' && Array.isArray(answer.values)) q.selected = answer.values.map(String);
    if (answer.type === 'integer') q.integerValue = String(answer.value == null ? '' : answer.value);
    if (answer.type === 'self' && answer.response) {
      if (answer.response.type === 'choice' && Array.isArray(answer.response.values)) q.selected = answer.response.values.map(String);
      if (answer.response.type === 'integer') q.integerValue = String(answer.response.value == null ? '' : answer.response.value);
    }
  }
  async function restoreAttempts(sequence: number) {
    const uids = state.questions.map(q => q.uid);
    const cached = store.loadAttempts(uids);
    let changed = false;
    state.questions.forEach(q => { const attempt = cached.get(q.uid); if (attempt && !q.attempt) { applySavedAttempt(q, attempt); changed = true; } });
    if (changed) renderList();
    const missing = uids.filter(uid => !cached.has(uid));
    if (!missing.length) return;
    try {
      const response = await callEndpoint('getAttempts', { questionUids: missing });
      if (sequence !== feedSequence) return;
      (response.attempts || []).forEach((attempt: any) => {
        store.saveAttempt(attempt);
        const q = current.get(attempt.questionUid);
        if (q && !q.attempt) { applySavedAttempt(q, attempt); changed = true; }
      });
      if (changed) renderList();
    } catch (error) { /* Safe diagnostics are visible; question browsing continues. */ }
  }
  function renderQuestionHeader() {
    const selection = state.selection;
    html('tg-studio-question-header', '<div class="tg-question-set-heading"><div><p class="tg-eyebrow">' + (selection.mode === 'chapter' ? '🧭 CHAPTER SET' : '📄 PAPER SET') + '</p><h2>' + escapeHTML(selectionLabel(selection)) + '</h2><p>' +
      escapeHTML([selection.year, selection.type, selection.questionType].filter(Boolean).join(' · ') || 'All years and types') + '</p></div><button class="btn btn--ghost btn--sm" type="button" data-page-action="change">Change selection</button></div>');
  }
  function renderStatus(fromCache: boolean, roundTrips: number) {
    const start = state.questions.length ? (state.page - 1) * state.limit + 1 : 0;
    const end = start ? start + state.questions.length - 1 : 0;
    html('tg-studio-status', '<span class="results-count">Showing <b>' + start + '–' + end + '</b> · ' + state.limit + ' per set · ' +
      (fromCache ? '⚡ Local cache · 0 new Turso reads' : '↻ ' + roundTrips + ' Turso ' + (roundTrips === 1 ? 'read' : 'reads') + ' · ' + state.catalogStorage) + '</span>');
  }
  function renderPager() {
    const answered = state.questions.filter(q => !q.attempt && !q.submitting && q.grading.mode === 'server' && responseFor(q) && (q.selected.length || q.integerValue.trim())).length;
    html('tg-studio-pager', '<div class="tg-set-pager"><button class="btn btn--soft" type="button" data-page-action="prev"' + (state.page <= 1 ? ' disabled' : '') + '>← Previous set</button>' +
      '<span>Set <strong>' + state.page + '</strong><small>' + state.limit + ' questions per set</small></span>' +
      '<button class="btn btn--primary" type="button" data-page-action="next"' + (!state.hasMore ? ' disabled' : '') + '>Next set →</button></div>' +
      (answered ? '<button class="btn btn--success tg-batch-submit" type="button" data-page-action="batch">✓ Check ' + answered + ' answered in one batch</button>' : '') +
      '<p class="page-info center">Default 10 · choose 1–10 in Profile settings · progress saves after verified grading</p>');
  }
  async function applyFeed(response: any, fromCache: boolean, sequence: number) {
    if (window.MX && MX.Math && MX.Math.ready) await MX.Math.ready;
    if (sequence !== feedSequence) return;
    state.page = Number(response.page) || state.page;
    state.hasMore = !!response.hasMore;
    state.lastRead = { fromCache, roundTrips: fromCache ? 0 : Number(response.readRoundTrips) || 0 };
    state.questions = (response.questions || []).map(normalizeRow);
    current.clear(); state.questions.forEach(q => current.set(q.uid, q));
    renderQuestionHeader(); renderStatus(fromCache, state.lastRead.roundTrips); renderList(); renderPager(); renderMetrics();
    await restoreAttempts(sequence);
    if (sequence === feedSequence) renderPager();
  }
  async function loadPage(force = false) {
    if (!state.selection) return;
    // A new selection/page supersedes older work. The sequence check, rather
    // than a loading lock, prevents stale responses from winning the race.
    const sequence = ++feedSequence;
    state.loading = true;
    const selection = makeSelection(state.page); state.selection = selection;
    show('tg-studio-question-area', true);
    if (!force) {
      const cached = store.loadSet(selection);
      if (cached) {
        try { await applyFeed(cached, true, sequence); } finally { if (sequence === feedSequence) state.loading = false; }
        return;
      }
    }
    html('tg-studio-list', '<div class="tg-loading-card"><span class="tg-spinner"></span><p>Loading ' + state.limit + ' questions…</p></div>');
    try {
      const response = await callEndpoint('getQuestionSet', selection);
      if (sequence !== feedSequence) return;
      store.recordRead(response.readRoundTrips, response.returnedQuestions);
      store.saveSet(selection, response);
      await applyFeed(response, false, sequence);
    } catch (error) {
      if (sequence === feedSequence) html('tg-studio-list', emptyState('info', 'Could not load this set', escapeHTML(friendlyError(error))));
    } finally { if (sequence === feedSequence) state.loading = false; }
  }
  function startSelection(page = 1) {
    if (state.mode === 'chapter' && (!state.subject || !state.chapter)) return;
    if (state.mode === 'paper' && !state.paperId) return;
    state.page = Math.max(1, Number(page) || 1);
    state.selection = makeSelection(state.page);
    if (!state.sessionId) state.sessionId = store.randomId();
    show('tg-studio-question-area', true);
    renderSelection(); persistSession();
    loadPage();
    try { node('tg-studio-question-header').scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) { /* optional */ }
  }
  function goPage(page: number) {
    if (page < 1 || (page > state.page && !state.hasMore)) return;
    state.page = page; state.selection = makeSelection(page);
    persistSession(); loadPage();
  }

  /* ---------- Verified single/batch grading ---------- */
  function answerFor(q: any, selfCorrect?: boolean): any {
    if (typeof selfCorrect === 'boolean') return { type: 'self', selfCorrect, response: responseFor(q) };
    if (q.grading.mode !== 'server') return null;
    if (q.grading.answerType === 'integer' || q.type === 'integer') {
      const value = q.integerValue.trim();
      return value ? { type: 'integer', value } : null;
    }
    return q.selected.length ? { type: 'choice', values: q.selected.slice() } : null;
  }
  function applyProfilePayload(payload: any, fromCache = false) {
    if (!payload || !payload.profile || !payload.progress) return;
    if (state.progress && (payload.progress.attempts < state.progress.attempts || payload.progress.xp < state.progress.xp)) return;
    state.profile = payload.profile; state.progress = payload.progress; state.recent = payload.recentAttempts || state.recent;
    state.profileFromCache = fromCache; state.profileError = '';
    if (!fromCache) store.saveProfile(payload);
    const name = node('tg-user-name'); if (name) name.textContent = payload.profile.displayName || 'Telegram learner';
    renderProfile();
  }
  async function submitAnswer(q: any, selfCorrect?: boolean) {
    if (q.attempt || q.submitting) return;
    const answer = answerFor(q, selfCorrect);
    if (!answer) {
      if (q.grading.mode !== 'server') { q.selfPrompt = true; q.revealed = true; refreshCard(q); return; }
      toast('Choose or enter an answer first.', 'info'); return;
    }
    q.submitting = true; q.attemptId = q.attemptId || store.randomId(); refreshCard(q); renderPager();
    try {
      const response = await callEndpoint('recordAttempt', { attemptId: q.attemptId, questionUid: q.uid, mode: 'practice', answer });
      const saved = Object.assign({}, response.attempt, { questionUid: q.uid, answer,
        correctLabels: response.correctLabels || q.correctLabels, answerInferred: !!response.answerInferred,
        answerText: response.answerText != null ? response.answerText : q.answerText, gradeable: !!response.gradeable });
      applySavedAttempt(q, saved); store.saveAttempt(saved); applyProfilePayload(response); persistSession(true);
      toast(response.duplicate ? 'Attempt was already saved.' : Number(response.attempt.xpAwarded || 0) > 0 ? 'Saved · +' + Number(response.attempt.xpAwarded) + ' XP' : 'Attempt saved.', 'success');
    } catch (error) { toast(friendlyError(error), 'error'); }
    finally { q.submitting = false; refreshCard(q); renderPager(); }
  }
  async function submitBatch() {
    const pending = state.questions.filter(q => !q.attempt && !q.submitting && q.grading.mode === 'server' && answerFor(q));
    if (!pending.length) { toast('Answer at least one machine-graded question first.', 'info'); return; }
    const answers = new Map<string, any>();
    pending.forEach(q => { q.submitting = true; q.attemptId = q.attemptId || store.randomId(); answers.set(q.attemptId, answerFor(q)); refreshCard(q); });
    renderPager();
    try {
      const response = await callEndpoint('recordAttempts', { attempts: pending.map(q => ({ attemptId: q.attemptId, questionUid: q.uid, mode: 'practice', answer: answers.get(q.attemptId) })) });
      store.recordRead(response.readRoundTrips, response.returnedQuestions);
      (response.attempts || []).forEach((item: any) => {
        const q = pending.find(candidate => candidate.attemptId === item.attempt.id);
        if (!q) return;
        const saved = Object.assign({}, item.attempt, { questionUid: q.uid, answer: answers.get(q.attemptId), correctLabels: item.correctLabels || q.correctLabels,
          answerInferred: !!item.answerInferred, answerText: item.answerText != null ? item.answerText : q.answerText, gradeable: !!item.gradeable });
        applySavedAttempt(q, saved); store.saveAttempt(saved);
      });
      applyProfilePayload(response); persistSession(true); renderList(); renderMetrics();
      toast('Batch saved with server-verified grading · ' + Number(response.readRoundTrips || 0) + ' Turso ' + (Number(response.readRoundTrips) === 1 ? 'read' : 'reads') + '.', 'success');
    } catch (error) { toast(friendlyError(error), 'error'); }
    finally { pending.forEach(q => { q.submitting = false; refreshCard(q); }); renderPager(); }
  }

  /* ---------- Profile ---------- */
  function initials(name: string): string { return String(name || 'T').trim().split(/\s+/).filter(Boolean).slice(0, 2).map(part => part.charAt(0)).join('').toUpperCase() || 'T'; }
  function recentLabel(attempt: any): string {
    const q = current.get(attempt.questionUid || '');
    if (q) return q.paperTitle + (q.number ? ' · Q' + q.number : '');
    const parts = String(attempt.questionUid || '').split('/').filter(Boolean);
    return parts.length > 1 ? parts[parts.length - 2] + ' · ' + parts[parts.length - 1] : 'Saved practice question';
  }
  function renderProfile() {
    if (!state.profile) {
      html('tg-studio-profile-content', state.profileError ? '<div class="tg-profile-error">' + escapeHTML(state.profileError) + '</div>' : '<div class="tg-loading-card"><span class="tg-spinner"></span><p>Restoring profile from Telegram Serverless…</p></div>');
      return;
    }
    const p = state.profile, pr = state.progress;
    const recent = (state.recent || []).map((attempt: any) => '<div class="tg-recent-item"><span class="tg-recent-icon ' + (attempt.correct ? 'tg-recent-icon--ok' : 'tg-recent-icon--bad') + '">' + icon(attempt.correct ? 'check' : 'x', 15) + '</span><div class="tg-recent-copy"><strong>' + escapeHTML(recentLabel(attempt)) + '</strong><small>' + escapeHTML((attempt.correct ? 'Correct' : 'Reviewed') + ' · ' + (attempt.mode || 'practice')) + '</small></div>' + (Number(attempt.xpAwarded || 0) ? '<span class="tg-recent-xp">+' + Number(attempt.xpAwarded) + ' XP</span>' : '') + '</div>').join('');
    html('tg-studio-profile-content', '<section class="tg-profile-hero"><div class="tg-profile-identity"><div class="tg-avatar">' + escapeHTML(initials(p.displayName)) + '</div><div class="tg-profile-name"><h2>' + escapeHTML(p.displayName) + '</h2><p>' + escapeHTML(p.username ? '@' + p.username : 'Telegram learner') + '</p></div></div>' +
      '<div class="tg-profile-badges"><span class="tg-profile-badge">Level ' + Number(pr.level) + '</span><span class="tg-profile-badge">' + Number(pr.xp).toLocaleString() + ' XP</span><span class="tg-profile-badge">' + (state.profileFromCache ? '⚡ Cached profile' : '✓ Server verified') + '</span></div>' +
      '<div class="tg-profile-meta"><span>Account <strong>#' + Number(p.accountId) + '</strong></span><span>Joined <strong>' + escapeHTML(formatProfileDate(p.createdAt)) + '</strong></span></div></section>' +
      '<div class="tg-stat-grid"><div class="tg-stat"><strong class="tg-stat-value">' + Number(pr.attempts) + '</strong><span class="tg-stat-label">Attempts</span></div><div class="tg-stat"><strong class="tg-stat-value">' + Number(pr.accuracy) + '%</strong><span class="tg-stat-label">Accuracy</span></div><div class="tg-stat"><strong class="tg-stat-value">' + Number(pr.correct) + '</strong><span class="tg-stat-label">Correct</span></div><div class="tg-stat"><strong class="tg-stat-value">' + Number(pr.currentStreak) + 'd</strong><span class="tg-stat-label">Streak</span></div></div>' +
      '<section class="tg-progress-card"><div class="tg-progress-card-head"><div><h3>Level ' + Number(pr.level) + ' · ' + Number(pr.xp) + ' XP</h3><p>Correct machine-graded answers earn ' + Number(pr.xpPerCorrectAnswer || 10) + ' XP. Self-assessed answers earn 0 XP.</p></div><span class="tg-progress-number">' + Number(pr.levelProgress) + '%</span></div><div class="tg-progress-track"><i style="width:' + Number(pr.levelProgress) + '%"></i></div><div class="tg-progress-foot"><span>' + Number(pr.xpIntoLevel) + ' XP this level</span><span>' + Number(pr.xpForNextLevel) + ' XP to next level</span></div></section>' +
      '<section class="tg-recent-card"><h3>Recent attempts</h3><p>Latest server-verified activity.</p><div class="tg-recent-list">' + (recent || '<div class="tg-empty-recent">No attempts yet.</div>') + '</div></section>');
  }
  async function loadProfile(force = false) {
    if (!force) {
      const cached = store.loadProfile();
      if (cached) { applyProfilePayload(cached, true); return; }
    }
    try { applyProfilePayload(await callEndpoint('getProfile', {})); }
    catch (error) { state.profileError = friendlyError(error); renderProfile(); }
  }

  /* ---------- Navigation, events, and boot ---------- */
  function setView(view: string) {
    state.view = ['practice', 'saved', 'profile'].includes(view) ? view : 'practice';
    ['practice', 'saved', 'profile'].forEach(name => show('tg-studio-' + name, state.view === name));
    document.querySelectorAll('[data-studio-view]').forEach((button: any) => {
      const active = button.dataset.studioView === state.view;
      button.classList.toggle('is-active', active); button.setAttribute('aria-current', active ? 'page' : 'false');
    });
    if (state.view === 'saved') renderSessions();
    if (state.view === 'profile') { renderProfile(); renderSettings(); }
    try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) { window.scrollTo(0, 0); }
  }
  function takeover() {
    show('tg-app', true); show('tg-studio-root', true); show('tg-legacy-root', false);
    show('tg-bottom-nav', false); show('tg-studio-nav', true); show('tg-lock', false);
  }
  function lockView() {
    show('tg-app', false); show('tg-studio-nav', false); show('tg-bottom-nav', false); show('tg-lock', true);
    html('tg-lock', '<h3>' + icon('info', 20) + ' Telegram only</h3><p>Open Tilexam from the bot with <b>/practice</b> or <b>/resume</b>. Every endpoint uses Telegram-signed initData.</p><p>Your cached progress is used first; Telegram Serverless restores it if the cache is deleted.</p>');
  }
  function wire() {
    if (wired) return; wired = true;
    document.querySelectorAll('[data-studio-view]').forEach((button: any) => button.addEventListener('click', () => setView(button.dataset.studioView)));
    node('tg-user-chip').addEventListener('click', () => setView('profile'));
    node('tg-studio-theme').addEventListener('click', () => {
      const dark = document.documentElement.getAttribute('data-theme') === 'dark';
      state.settings = store.saveSettings({ theme: dark ? 'light' : 'dark', pageSize: state.limit }); state.limit = state.settings.pageSize; applyTheme();
    });
    node('tg-studio-refresh').addEventListener('click', () => { loadCatalog(true); loadProfile(true); loadSessions(true); if (state.selection) loadPage(true); });
    node('tg-studio-mode').addEventListener('click', (event: any) => {
      const button = target(event) && target(event).closest('[data-studio-mode]'); if (!button) return;
      state.mode = button.dataset.studioMode; state.subject = ''; state.chapter = ''; state.paperId = ''; clearAttempt(); renderCatalogAll();
    });
    node('tg-studio-exams').addEventListener('click', (event: any) => {
      const button = target(event) && target(event).closest('[data-studio-exam]'); if (!button) return;
      state.exam = button.dataset.studioExam; state.subject = ''; state.chapter = ''; state.paperId = ''; state.year = ''; state.type = ''; state.questionType = '';
      clearAttempt(); renderCatalogAll();
    });
    node('tg-studio-filters').addEventListener('change', (event: any) => {
      const filter = event.target && event.target.dataset ? event.target.dataset.studioFilter : '';
      if (!filter) return;
      state[filter] = event.target.value; state.chapter = ''; state.paperId = ''; clearAttempt(); renderCatalogAll();
    });
    node('tg-studio-catalog').addEventListener('click', (event: any) => {
      const element = target(event); if (!element) return;
      const subject = element.closest('[data-subject-choice]'), chapter = element.closest('[data-chapter-choice]'), paper = element.closest('[data-paper-choice]');
      if (element.closest('[data-subject-back]')) { state.subject = ''; state.chapter = ''; clearAttempt(); renderCatalogAll(); return; }
      if (subject) { state.subject = subject.dataset.subjectChoice; state.chapter = ''; clearAttempt(); renderCatalogAll(); return; }
      if (chapter) { clearAttempt(); state.chapter = chapter.dataset.chapterChoice; state.paperId = ''; startSelection(1); return; }
      if (paper) { clearAttempt(); state.paperId = paper.dataset.paperChoice; state.chapter = ''; startSelection(1); }
    });
    node('tg-studio-selection').addEventListener('click', (event: any) => {
      const button = target(event) && target(event).closest('[data-selection-action]'); if (!button) return;
      if (button.dataset.selectionAction === 'restart') { state.page = 1; state.sessionId = store.randomId(); startSelection(1); }
      else { show('tg-studio-question-area', false); try { node('tg-studio-catalog').scrollIntoView({ behavior: 'smooth' }); } catch (e) {} }
    });
    node('tg-studio-sessions').addEventListener('click', (event: any) => {
      const button = target(event) && target(event).closest('[data-resume-session]'); if (button) resumeSession(button.dataset.resumeSession);
    });
    node('tg-studio-theme-options').addEventListener('click', (event: any) => {
      const button = target(event) && target(event).closest('[data-theme-choice]'); if (!button) return;
      state.settings = store.saveSettings({ theme: button.dataset.themeChoice, pageSize: state.limit }); state.limit = state.settings.pageSize; applyTheme();
    });
    node('tg-studio-page-size').addEventListener('change', (event: any) => {
      state.limit = Math.max(1, Math.min(10, Number(event.target.value) || 10));
      state.settings = store.saveSettings({ theme: state.settings.theme, pageSize: state.limit });
      if (state.selection) { state.page = 1; state.sessionId = store.randomId(); startSelection(1); }
      renderSettings();
    });
    node('tg-studio-pager').addEventListener('click', (event: any) => {
      const button = target(event) && target(event).closest('[data-page-action]'); if (!button || button.disabled) return;
      const action = button.dataset.pageAction;
      if (action === 'prev') goPage(state.page - 1); else if (action === 'next') goPage(state.page + 1);
      else if (action === 'batch') submitBatch(); else if (action === 'change') show('tg-studio-question-area', false);
    });
    node('tg-studio-list').addEventListener('click', (event: any) => {
      const element = target(event); if (!element) return;
      const card = element.closest('.q-card'); if (!card) return;
      const q = current.get(card.dataset.uid); if (!q) return;
      const option = element.closest('[data-option]');
      if (option && !q.attempt && !q.submitting) {
        const label = option.dataset.option;
        if (q.type === 'mcqm') { const at = q.selected.indexOf(label); if (at >= 0) q.selected.splice(at, 1); else q.selected.push(label); }
        else q.selected = [label];
        card.querySelectorAll('[data-option]').forEach((button: any) => { const active = q.selected.includes(button.dataset.option); button.classList.toggle('is-selected', active); button.setAttribute('aria-pressed', String(active)); });
        renderPager(); return;
      }
      const action = element.closest('[data-action]'); if (!action) return;
      const name = action.dataset.action;
      if (name === 'submit') submitAnswer(q); else if (name === 'self-yes') submitAnswer(q, true); else if (name === 'self-no') submitAnswer(q, false);
      else if (name === 'self-prompt') { q.selfPrompt = true; q.revealed = true; refreshCard(q); }
      else if (name === 'toggle-solution') { q.revealed = !q.revealed; refreshCard(q); }
    });
    node('tg-studio-list').addEventListener('input', (event: any) => {
      const card = event.target && event.target.closest ? event.target.closest('.q-card') : null;
      if (!card || !event.target.matches('[data-integer-input]')) return;
      const q = current.get(card.dataset.uid); if (q) { q.integerValue = event.target.value; renderPager(); }
    });
    node('tg-studio-diagnostics').addEventListener('click', (event: any) => {
      const button = target(event) && target(event).closest('[data-studio-action="retry"]');
      if (!button) return;
      const markingReady = store.loadMarking(true);
      loadCatalog(true); loadProfile(true); loadSessions(true);
      // Slim rows must be normalized again after an offline marking failure
      // recovers; refreshing only the catalog would retain fallback marks.
      if (state.selection) markingReady.then(() => loadPage(true));
    });
  }
  async function init() {
    if (!initData) { takeover(); lockView(); window.MX.TgStudio.active = true; return; }
    takeover(); applyTheme(); renderCatalogAll(); renderSessions(); renderProfile();
    if (tg) { try { tg.ready(); tg.expand(); } catch (e) {} }
    const loading = Promise.all([loadCatalog(), loadProfile(), loadSessions()]);
    // Cached catalog cards can render immediately, but must not normalize a
    // slim question with [1, 0] while the real marking table is still loading.
    await store.loadMarking(true);
    wire();
    await loading;
    renderCatalogAll(); renderSettings(); renderSessions(); renderProfile();
    window.MX.TgStudio.active = true;
  }

  window.MX = window.MX || {};
  window.MX.TgStudio = {
    active: 'pending',
    _test: { makeSelection, normalizeRow, selectionLabel, formatPaperDate, answerFor,
      getState: () => state, setCatalog: (exams: any[]) => { state.catalog = exams; } }
  };
  const start = () => { init().catch(() => {
    window.MX.TgStudio.active = false;
    show('tg-studio-root', false); show('tg-legacy-root', true); show('tg-studio-nav', false); show('tg-bottom-nav', true);
    document.dispatchEvent(new Event('tg-studio-fallback'));
  }); };
  if (document.body.dataset.page === 'tg') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
  }
})();
