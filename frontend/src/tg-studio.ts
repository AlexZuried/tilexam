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
    view: 'exams', mode: 'chapter', exam: 'JEE Main', subject: '', chapter: '', paperId: '',
    year: '', type: '', questionType: '', search: '', routeKey: '', routePending: false, booted: false,
    page: 1, index: 0, limit: store.loadSettings().pageSize,
    settings: store.loadSettings(), catalog: [], catalogStorage: 'legacy', selection: null,
    sessionId: '', sessions: store.loadSessions(), questions: [], hasMore: false,
    profile: null, progress: null, recent: [], profileError: '', profileFromCache: false,
    diagnostics: {}, loading: false, loadError: '', lastRead: { roundTrips: 0, fromCache: false },
    introActive: false, introScene: 0
  };
  const current = new Map<string, any>();
  let feedSequence = 0;
  let sessionSaveSequence = 0;
  let sessionSaveTimer: any = null;
  let wired = false;
  let wiredIntro = false;
  let introTimers: any[] = [];
  let introPreviousFocus: any = null;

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

  /* ---------- Skippable, reduced-motion-aware welcome ---------- */
  function introSeen(): boolean {
    try { return window.localStorage.getItem('tilexam.tg.v1.introSeen') === '1'; }
    catch (e) { return false; }
  }
  function setIntroScene(index: number) {
    state.introScene = index;
    const overlay = node('tg-studio-intro');
    if (overlay) overlay.setAttribute('data-scene', String(index));
    if (overlay && typeof overlay.querySelectorAll === 'function') {
      overlay.querySelectorAll('[data-intro-scene]').forEach((scene: any, sceneIndex: number) => {
        const active = sceneIndex === index;
        scene.classList.toggle('is-active', active);
        scene.setAttribute('aria-hidden', active ? 'false' : 'true');
      });
    }
  }
  function introTimer(callback: () => void, delay: number) {
    const timer: any = setTimeout(callback, delay);
    // Node-based offline DOM tests must not be kept alive by preview timers.
    if (timer && typeof timer.unref === 'function') timer.unref();
    introTimers.push(timer);
  }
  function startIntro(replay = false) {
    if (state.introActive || (!replay && introSeen())) return;
    state.introActive = true;
    introPreviousFocus = document.activeElement || null;
    show('tg-studio-intro', true);
    if (document.body.classList) document.body.classList.add('tg-intro-open');
    const reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    setIntroScene(reduced ? 2 : 0);
    const skip = node('tg-studio-intro-skip');
    if (skip && typeof skip.focus === 'function') skip.focus();
    if (!reduced) {
      introTimer(() => { if (state.introActive) setIntroScene(1); }, 2400);
      introTimer(() => { if (state.introActive) setIntroScene(2); }, 4800);
      introTimer(() => dismissIntro(), 7200);
    }
  }
  function dismissIntro() {
    if (!state.introActive) return;
    state.introActive = false;
    introTimers.forEach(timer => clearTimeout(timer)); introTimers = [];
    show('tg-studio-intro', false);
    if (document.body.classList) document.body.classList.remove('tg-intro-open');
    try { window.localStorage.setItem('tilexam.tg.v1.introSeen', '1'); } catch (e) { /* optional preference */ }
    if (introPreviousFocus && typeof introPreviousFocus.focus === 'function') introPreviousFocus.focus();
    introPreviousFocus = null;
  }
  function wireIntro() {
    if (wiredIntro) return; wiredIntro = true;
    const overlay = node('tg-studio-intro');
    // The whole surface is intentionally a skip target, not just the button.
    overlay.addEventListener('click', () => dismissIntro());
    overlay.addEventListener('keydown', (event: any) => {
      if (event.key === 'Escape' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault(); dismissIntro();
      } else if (event.key === 'Tab') {
        event.preventDefault();
        const skip = node('tg-studio-intro-skip'); if (skip && skip.focus) skip.focus();
      }
    });
    node('tg-studio-replay-intro').addEventListener('click', () => startIntro(true));
  }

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

  /* ---------- Link-first catalog and selection ---------- */
  function examView(): any { return state.catalog.find((exam: any) => exam.name === state.exam) || null; }
  function currentExam(): any { return examView() || state.catalog[0] || null; }
  function slug(value: any): string {
    return MX.slugify ? MX.slugify(String(value || '')) : String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  }
  function renderMode() {
    html('tg-studio-mode', [
      { id: 'chapter', title: 'Chapters', text: 'Sections with chapters inline' },
      { id: 'paper', title: 'Papers', text: 'Complete papers by year' }
    ].map(mode => '<button type="button" class="tg-browse-tab' + (state.mode === mode.id ? ' is-active' : '') +
      '" data-studio-mode="' + mode.id + '" aria-pressed="' + (state.mode === mode.id) + '"><strong>' + mode.title +
      '</strong><small>' + mode.text + '</small></button>').join(''));
  }
  function renderExams() {
    html('tg-studio-exams', state.catalog.length ? state.catalog.map((exam: any) =>
      '<article class="tg-exam-card" data-exam-card="' + escapeHTML(slug(exam.name)) + '"><a class="tg-exam-card-link" href="#' + pathFor({ view: 'catalog', mode: 'chapter', exam: exam.name }) +
      '" data-studio-exam="' + escapeHTML(exam.name) + '" data-studio-mode="chapter"><span class="tg-exam-card-head"><span class="tg-exam-mark">' +
      escapeHTML(exam.name.slice(0, 1)) + '</span><span class="tg-exam-card-title"><strong>' + escapeHTML(exam.name) + '</strong><small>Previous-year questions and papers</small></span></span>' +
      '<span class="tg-exam-stats"><span><strong>' + Number(exam.questionCount || 0).toLocaleString() + '</strong> questions</span><span><strong>' +
      Number(exam.paperCount || 0) + '</strong> papers</span><span><strong>' + (exam.subjects || []).length + '</strong> sections</span></span>' +
      '<span class="tg-exam-card-action">Explore ' + escapeHTML(exam.name) + ' ' + icon('arrowRight', 17) + '</span></a></article>').join('') :
      '<div class="tg-catalog-loading"><span class="tg-spinner"></span><p>Loading exams…</p></div>');
  }
  function selectOptions(values: any[], selected: string, allLabel: string): string {
    return '<option value="">' + escapeHTML(allLabel) + '</option>' + values.map(value => {
      const item = typeof value === 'object' ? value : { value: String(value), label: String(value) };
      return '<option value="' + escapeHTML(item.value) + '"' + (String(item.value) === String(selected) ? ' selected' : '') + '>' + escapeHTML(item.label) + '</option>';
    }).join('');
  }
  function renderFilters() {
    const exam = currentExam();
    if (!exam || state.view === 'exams') { html('tg-studio-filters', ''); return; }
    const years = (exam.years || []).map((year: any) => ({ value: year.year, label: year.year + ' · ' + year.paperCount + ' papers' }));
    const types = Array.from(new Set((exam.papers || []).map((paper: any) => paper.type).filter(Boolean))).sort();
    const questionTypes = (exam.types || []).map((type: any) => ({ value: type.name, label: prettySlug(type.name) + ' · ' + Number(type.questionCount || 0) }));
    html('tg-studio-filters', '<div class="tg-filter-head"><strong>Filter this catalog</strong><button type="button" class="tg-text-button" data-studio-action="clear-filters">Clear all</button></div><div class="tg-filter-grid">' +
      '<label><span>Year</span><select class="input" data-studio-filter="year" aria-label="Filter by year">' + selectOptions(years, state.year, 'All years') + '</select></label>' +
      (state.mode === 'chapter' ? '<label><span>Question type</span><select class="input" data-studio-filter="questionType" aria-label="Filter by question type">' + selectOptions(questionTypes, state.questionType, 'All question types') + '</select></label>' :
      '<label><span>Paper type</span><select class="input" data-studio-filter="type" aria-label="Filter by paper type">' + selectOptions(types, state.type, 'All paper types') + '</select></label>') +
      '</div><p class="tg-filter-note">Filters are applied when you open a chapter or paper.</p>');
  }
  function pathFor(selection: any): string {
    if (selection.view === 'exams') return 'exams';
    if (selection.view === 'saved' || selection.view === 'profile') return selection.view;
    const paper = selection.mode === 'paper';
    const parts = [paper ? 'papers' : 'chapters', slug(selection.exam || state.exam)];
    if (paper) {
      if (selection.year) parts.push(String(selection.year));
      if (selection.paperId) parts.push(slug(selection.paperId));
    } else {
      if (selection.subject) parts.push(slug(selection.subject));
      if (selection.chapter) parts.push(slug(selection.chapter));
    }
    const query: string[] = [];
    if (selection.year && !paper) query.push('year=' + encodeURIComponent(selection.year));
    if (selection.type && paper) query.push('type=' + encodeURIComponent(selection.type));
    if (selection.questionType && !paper) query.push('questionType=' + encodeURIComponent(selection.questionType));
    return parts.join('/') + (query.length ? '?' + query.join('&') : '');
  }
  function queryValue(query: string, key: string): string {
    const pair = String(query || '').split('&').map(part => part.split('=')).find(parts => parts[0] === key);
    if (!pair) return '';
    try { return decodeURIComponent((pair[1] || '').replace(/\+/g, ' ')); } catch (e) { return ''; }
  }
  function currentExamBySlug(value: string): any { return state.catalog.find((exam: any) => slug(exam.name) === value) || null; }
  function findChapter(exam: any, subjectName: string, key: string): any {
    for (const subject of (exam && exam.subjects) || []) {
      if (subjectName && subject.name !== subjectName) continue;
      for (const unit of subject.units || []) {
        const chapter = (unit.chapters || []).find((item: any) => item.key === key || slug(item.key) === key);
        if (chapter) return chapter;
      }
    }
    return null;
  }
  function readRoute(): any {
    const raw = String(window.location.hash || '').replace(/^#\/?/, '');
    if (!raw || raw === 'exams') return { view: 'exams' };
    if (raw === 'saved' || raw === 'profile') return { view: raw };
    const split = raw.split('?'), path = split[0].split('/').filter(Boolean);
    const mode = path[0] === 'papers' ? 'paper' : path[0] === 'chapters' ? 'chapter' : '';
    if (!mode || path.length < 2) return null;
    const exam = currentExamBySlug(path[1]);
    if (!exam) return null;
    const yearQuery = queryValue(split[1], 'year');
    const route: any = { view: 'catalog', mode, exam: exam.name, subject: '', chapter: '', paperId: '',
      year: /^\d{4}$/.test(yearQuery) ? yearQuery : '', type: queryValue(split[1], 'type'), questionType: queryValue(split[1], 'questionType').toLowerCase() };
    if (!['online', 'offline', 'practice', 'other'].includes(route.type)) route.type = '';
    if (route.questionType && !(exam.types || []).some((type: any) => String(type.name).toLowerCase() === route.questionType)) route.questionType = '';
    if (mode === 'chapter') {
      if (path.length > 4) return null;
      if (path[2]) {
        const subject = (exam.subjects || []).find((item: any) => slug(item.name) === path[2]);
        if (!subject) return null;
        route.subject = subject.name;
      }
      if (path[3]) {
        const chapter = findChapter(exam, route.subject, path[3]);
        if (!chapter) return null;
        route.chapter = chapter.key; route.view = 'practice';
        if (!route.subject) {
          const owner = (exam.subjects || []).find((subject: any) => (subject.units || []).some((unit: any) => (unit.chapters || []).some((item: any) => item.key === chapter.key)));
          route.subject = owner ? owner.name : '';
        }
      }
    } else {
      let paperPart = '';
      if (path[2] && /^\d{4}$/.test(path[2])) { route.year = path[2]; paperPart = path[3] || ''; if (path.length > 4) return null; }
      else { paperPart = path[2] || ''; if (path.length > 3) return null; }
      if (paperPart) {
        const paper = (exam.papers || []).find((item: any) => slug(item.paperId) === paperPart);
        if (!paper || (route.year && String(paper.year) !== route.year)) return null;
        route.paperId = paper.paperId; route.year = paper.year; route.view = 'practice';
      }
    }
    return route;
  }
  function navigate(selection: any, start = false) {
    const next = Object.assign({ view: state.view, mode: state.mode, exam: state.exam, subject: state.subject, chapter: state.chapter,
      paperId: state.paperId, year: state.year, type: state.type, questionType: state.questionType }, selection);
    if (next.mode !== state.mode || next.exam !== state.exam) {
      next.subject = selection.subject || ''; next.chapter = selection.chapter || ''; next.paperId = selection.paperId || '';
      next.year = selection.year || ''; next.type = selection.type || ''; next.questionType = selection.questionType || '';
    }
    next.view = selection.view || ((next.chapter || next.paperId) ? 'practice' : 'catalog');
    if (next.view === 'exams') {
      next.subject = ''; next.chapter = ''; next.paperId = ''; next.year = ''; next.type = ''; next.questionType = '';
    }
    clearAttempt();
    Object.assign(state, next, { page: 1, index: 0, search: '' });
    const hash = '#' + pathFor(next); state.routeKey = hash;
    if (window.location.hash !== hash) {
      try {
        if (window.history && typeof window.history.pushState === 'function') window.history.pushState(null, '', hash);
        else window.location.hash = hash;
      } catch (e) { window.location.hash = hash; }
    }
    renderCatalogAll();
    if (start || next.view === 'practice') startSelection(1, 0);
    else { try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) { window.scrollTo(0, 0); } }
  }
  function applyRoute() {
    const hash = String(window.location.hash || '');
    if (hash === state.routeKey) return;
    const raw = hash.replace(/^#\/?/, '');
    if (!state.catalog.length && raw && !['exams', 'saved', 'profile'].includes(raw)) return;
    const route = readRoute();
    // Account screens are view changes, not new practice selections. Preserve
    // the loaded set and its exact offset while the learner visits them.
    if (route && ['saved', 'profile'].includes(route.view)) {
      Object.assign(state, { view: route.view, routeKey: hash, routePending: false });
      renderCatalogAll();
      if (route.view === 'saved') renderSessions();
      else { renderProfile(); renderSettings(); }
      return;
    }
    const selectionKeys = ['mode', 'exam', 'subject', 'chapter', 'paperId', 'year', 'type', 'questionType'];
    const resumeCurrent = !!(route && route.view === 'practice' && state.selection && ['saved', 'profile'].includes(state.view) &&
      selectionKeys.every(key => String(route[key] || '') === String(state.selection[key] || '')));
    const page = resumeCurrent ? state.page : 1, index = resumeCurrent ? state.index : 0;
    if (!resumeCurrent) clearAttempt();
    if (!route) {
      Object.assign(state, { view: 'exams', subject: '', chapter: '', paperId: '', year: '', type: '', questionType: '', search: '', routeKey: hash });
      renderCatalogAll(); return;
    }
    Object.assign(state, { subject: '', chapter: '', paperId: '', year: '', type: '', questionType: '', search: '' }, route,
      { routeKey: hash, page, index });
    state.routePending = route.view === 'practice';
    renderCatalogAll();
    if (state.booted && state.routePending) { state.routePending = false; startSelection(page, index); }
  }
  function clearAttempt() {
    // Invalidate an in-flight response even when the user only changes screens;
    // an old page must never paint into a cleared or newer selection.
    feedSequence++; state.loading = false; state.loadError = '';
    state.selection = null; state.sessionId = ''; state.questions = []; current.clear();
    state.page = 1; state.index = 0; state.hasMore = false;
    show('tg-studio-question-area', false);
  }
  function chapterCardHTML(chapter: any, subject: any): string {
    const latest = chapter.latestYear || (chapter.years || [])[0] || '';
    const yearCount = (chapter.years || []).length;
    return '<a class="tg-chapter-link" href="#' + pathFor({ mode: 'chapter', exam: state.exam, subject: subject.name, chapter: chapter.key, year: state.year, questionType: state.questionType }) +
      '" data-chapter-choice="' + escapeHTML(chapter.key) + '" data-chapter-subject="' + escapeHTML(subject.name) + '"><span class="tg-chapter-link-icon">' + icon('book', 19) + '</span>' +
      '<span class="tg-chapter-link-copy"><strong>' + escapeHTML(chapter.name) + '</strong><small>' + (latest ? 'Latest ' + escapeHTML(latest) + ' · ' : '') +
      Number(chapter.questionCount || 0).toLocaleString() + ' questions' + (yearCount > 1 ? ' · ' + yearCount + ' years' : '') + '</small></span><span class="tg-link-arrow">' + icon('arrowRight', 16) + '</span></a>';
  }
  function renderChapterCatalog(exam: any): string {
    const query = String(state.search || '').trim().toLowerCase();
    const summary = '<div class="tg-catalog-tools"><label class="tg-search"><span class="sr-only">Search chapters</span>' + icon('search', 18) + '<input type="search" value="' + escapeHTML(state.search || '') +
      '" data-studio-search placeholder="Search chapters or sections" autocomplete="off"></label></div>';
    const subjects = (exam.subjects || []).filter((subject: any) => !state.subject || subject.name === state.subject).map((subject: any) => {
      const seen = new Set<string>();
      const units = (subject.units || []).map((unit: any) => ({ name: unit.name, chapters: (unit.chapters || []).filter((chapter: any) => {
        const haystack = (chapter.name + ' ' + subject.name + ' ' + unit.name).toLowerCase();
        if (query && !haystack.includes(query)) return false;
        if (seen.has(chapter.key)) return false;
        seen.add(chapter.key); return true;
      }) })).filter((unit: any) => unit.chapters.length);
      return { subject, units };
    }).filter((entry: any) => entry.units.length);
    if (!subjects.length) return summary + emptyState('search', 'No chapters found', 'Try another chapter name or section.');
    const shown = subjects.reduce((sum: number, entry: any) => sum + entry.units.reduce((inner: number, unit: any) => inner + unit.chapters.length, 0), 0);
    return summary + (state.subject ? '<a class="tg-back-link" href="#' + pathFor({ view: 'catalog', mode: 'chapter', exam: state.exam, year: state.year, questionType: state.questionType }) + '" data-subject-back>' + icon('arrowLeft', 13) + ' All ' + escapeHTML(exam.name) + ' sections</a>' : '') +
      '<div class="tg-result-count">' + shown + ' chapter links</div><div class="tg-section-list">' + subjects.map((entry: any) =>
      '<details class="tg-subject-section" open><summary class="tg-subject-heading"><span class="tg-subject-icon">' + escapeHTML(entry.subject.name.slice(0, 1)) + '</span><span class="tg-subject-heading-copy"><strong>' + escapeHTML(entry.subject.name) +
      '</strong><small>' + Number(entry.subject.questionCount || 0).toLocaleString() + ' questions · ' + entry.units.reduce((sum: number, unit: any) => sum + unit.chapters.length, 0) + ' chapters</small></span><span class="tg-section-chevron">' + icon('chevronDown', 17) + '</span></summary><div class="tg-subject-body">' +
      entry.units.map((unit: any) => '<div class="tg-unit-group"><h3>' + escapeHTML(unit.name) + '<span>' + unit.chapters.length + '</span></h3><div class="tg-chapter-links">' +
      unit.chapters.map((chapter: any) => chapterCardHTML(chapter, entry.subject)).join('') + '</div></div>').join('') + '</div></details>').join('') + '</div>';
  }
  function paperCardHTML(paper: any): string {
    const subjects = Object.keys(paper.subjectCounts || {}).filter(key => Number(paper.subjectCounts[key]) > 0);
    return '<a class="tg-paper-link" href="#' + pathFor({ mode: 'paper', exam: state.exam, year: paper.year, paperId: paper.paperId, type: state.type }) +
      '" data-paper-choice="' + escapeHTML(paper.paperId) + '"><span class="tg-paper-icon">' + icon('calendar', 20) + '</span><span class="tg-paper-copy"><strong>' + escapeHTML(paper.title) +
      '</strong><small>' + escapeHTML(paper.date || formatPaperDate(paper)) + (paper.shift ? ' · ' + escapeHTML(paper.shift) : '') + '</small><span class="tg-paper-tags"><span>' +
      escapeHTML(prettySlug(paper.type)) + '</span><span>' + Number(paper.questionCount || 0) + ' questions</span>' + subjects.map(subject => '<span>' + escapeHTML(subject) + ' ' +
      Number(paper.subjectCounts[subject]) + '</span>').join('') + '</span></span><span class="tg-paper-practice">Practice ' + icon('arrowRight', 14) + '</span></a>';
  }
  function renderPaperCatalog(exam: any): string {
    const papers = (exam.papers || []).filter((paper: any) => {
      if (state.year && String(paper.year) !== String(state.year)) return false;
      if (state.type && paper.type !== state.type) return false;
      if (state.subject && paper.subjectCounts && !Object.prototype.hasOwnProperty.call(paper.subjectCounts, state.subject)) return false;
      return true;
    }).slice().sort((a: any, b: any) => ((Number(b.dateTs) || -Infinity) - (Number(a.dateTs) || -Infinity)) ||
      (Number(b.shiftRank) - Number(a.shiftRank)) || (Number(b.year) - Number(a.year)) || String(a.paperId).localeCompare(String(b.paperId)));
    const years = new Map<string, any[]>();
    papers.forEach((paper: any) => { const key = String(paper.year || 'Other'); if (!years.has(key)) years.set(key, []); years.get(key).push(paper); });
    return '<div class="tg-catalog-tools"><span class="tg-result-count">' + papers.length + ' papers · newest first</span></div>' +
      (papers.length ? Array.from(years.entries()).map(([year, items]) => '<section class="tg-year-section"><div class="tg-year-heading"><h3>' + escapeHTML(year) + '</h3><span>' +
        items.length + ' papers · ' + items.reduce((sum, paper) => sum + Number(paper.questionCount || 0), 0).toLocaleString() + ' questions</span></div><div class="tg-paper-links">' +
        items.map(paperCardHTML).join('') + '</div></section>').join('') : emptyState('search', 'No papers found', 'Try another year, subject, or paper type.'));
  }
  function renderCatalog() {
    const exam = currentExam(), chapterMode = state.mode === 'chapter';
    html('tg-studio-catalog-title', chapterMode ? 'Browse chapters' : 'Browse papers');
    html('tg-studio-catalog-subtitle', chapterMode ? 'Sections with chapters inline' : 'Year groups with date, shift, type and subject counts');
    if (!exam) {
      html('tg-studio-catalog', state.catalogError ? emptyState('info', 'Catalog unavailable', friendlyError(state.catalogError)) : '<div class="tg-catalog-loading"><span class="tg-spinner"></span><p>Loading the question catalog…</p></div>');
      return;
    }
    html('tg-studio-catalog', chapterMode ? renderChapterCatalog(exam) : renderPaperCatalog(exam));
  }
  function makeSelection(page = state.page): any {
    return { mode: state.mode, exam: state.exam, subject: state.subject, chapter: state.chapter,
      paperId: state.paperId, year: state.year, type: state.type, questionType: state.questionType,
      page, limit: state.limit };
  }
  function selectionLabel(selection: any): string {
    if (!selection) return '';
    const exam = state.catalog.find((item: any) => item.name === selection.exam);
    if (selection.mode === 'chapter') {
      const chapter = exam && findChapter(exam, selection.subject, selection.chapter);
      return selection.exam + ' · ' + selection.subject + ' · ' + (chapter ? chapter.name : prettySlug(selection.chapter));
    }
    const paper = exam && (exam.papers || []).find((item: any) => item.paperId === selection.paperId);
    return selection.exam + ' · ' + (paper ? paper.title : selection.paperId);
  }
  function renderHeader() {
    const exam = currentExam();
    const content: any = {
      exams: ['YOUR TILEXAM STUDY SPACE', 'Make every question count.', 'A quieter, more focused way to master previous-year papers.'],
      catalog: ['EXAM CATALOG', exam ? exam.name : 'Exam catalog', 'Sections and chapters stay together—no extra subject step.'],
      practice: ['FOCUSED PRACTICE', 'Focus session', 'One question at a time. Everything else can wait.'],
      saved: ['YOUR STUDY SPACE', 'Saved progress', 'Resume the exact question where you stopped.'],
      profile: ['YOUR STUDY SPACE', 'Profile & settings', 'Progress, appearance, and playback preferences.']
    }[state.view] || ['YOUR TILEXAM STUDY SPACE', 'Make every question count.', 'A quieter, more focused way to master previous-year papers.'];
    html('tg-studio-heading-eyebrow', escapeHTML(content[0]));
    html('tg-studio-title', escapeHTML(content[1]));
    html('tg-studio-subtitle', escapeHTML(content[2]));
  }
  function syncView() {
    const screens: any = { exams: 'tg-studio-exams-view', catalog: 'tg-studio-catalog-view', practice: 'tg-studio-practice', saved: 'tg-studio-saved', profile: 'tg-studio-profile' };
    const root = node('tg-studio-root'); if (root) root.dataset.view = state.view;
    Object.keys(screens).forEach(name => show(screens[name], state.view === name));
    // Practice has its own Back control and the header profile chip remains
    // available; remove the duplicate mobile bar so it never covers answers.
    show('tg-studio-nav', state.view !== 'practice');
    document.querySelectorAll('[data-studio-view]').forEach((button: any) => {
      const section = ['catalog', 'practice'].includes(state.view) ? 'exams' : state.view;
      const active = button.dataset.studioView === section;
      button.classList.toggle('is-active', active); button.setAttribute('aria-current', active ? 'page' : 'false');
    });
  }
  function renderCatalogAll() {
    renderHeader(); renderMode(); renderExams(); renderFilters(); renderCatalog();
    if (state.selection) renderQuestionHeader();
    syncView();
  }
  async function loadCatalog(force = false) {
    if (!force) {
      const cached = store.loadCatalog();
      if (cached && cached.exams) {
        state.catalog = cached.exams; state.catalogStorage = cached.storage || 'legacy';
        if (!examView() && state.catalog.length) state.exam = state.catalog[0].name;
        applyRoute(); renderCatalogAll(); return;
      }
    }
    try {
      const response = await callEndpoint('getCatalog', {});
      store.recordRead(response.readRoundTrips == null ? 1 : response.readRoundTrips, 0);
      state.catalog = response.exams || []; state.catalogStorage = response.storage || 'legacy'; state.catalogError = '';
      store.saveCatalog(state.catalog, state.catalogStorage);
      if (!examView() && state.catalog.length) state.exam = state.catalog[0].name;
      applyRoute(); renderCatalogAll(); renderMetrics();
    } catch (error) {
      state.catalogError = error; renderCatalogAll();
    }
  }

  /* ---------- Saved sessions: local first, Serverless on cache miss ---------- */
  function sessionTitle(session: any): string { return selectionLabel(session); }
  function renderSessions() {
    html('tg-studio-sessions', state.sessions.length ? '<div class="tg-session-list">' + state.sessions.map((session: any) =>
      '<article class="tg-session-card"><span class="tg-session-icon">' + icon(session.mode === 'chapter' ? 'book' : 'calendar', 20) + '</span><div><strong>' + escapeHTML(sessionTitle(session)) +
      '</strong><small>Saved ' + escapeHTML(formatTime(session.updatedAt)) + ' · resume this exact question' +
      (session.year ? ' · ' + escapeHTML(session.year) : '') + (session.type ? ' · ' + escapeHTML(session.type) : '') + '</small></div>' +
      '<button class="btn btn--primary btn--sm" type="button" data-resume-session="' + escapeHTML(session.sessionId) + '">Resume ' + icon('arrowRight', 14) + '</button></article>').join('') + '</div>' :
      emptyState('bookmark', 'No saved sets yet', 'Choose a chapter or paper. Your position is cached on this device and saved to Telegram Serverless for cache-miss recovery.'));
  }
  function persistSession(immediate = false) {
    if (!state.selection || !state.sessionId) return;
    const selection = makeSelection(state.page);
    state.selection = selection;
    const index = Math.max(0, Math.min(selection.limit - 1, Number(state.index) || 0));
    const session = Object.assign({}, selection, { sessionId: state.sessionId, index,
      position: (selection.page - 1) * selection.limit + index, updatedAt: Date.now() });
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
    state.index = Math.max(0, Math.min(state.limit - 1, Number(session.index) || (Number(session.position) % state.limit) || 0));
    const hash = '#' + pathFor(session); state.routeKey = hash;
    try {
      if (window.history && typeof window.history.replaceState === 'function') window.history.replaceState(null, '', hash);
      else window.location.hash = hash;
    } catch (e) { window.location.hash = hash; }
    state.view = 'practice'; renderCatalogAll(); applyTheme();
    startSelection(Number(session.page) || 1, state.index);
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
  function currentQuestion(): any { return state.questions[state.index] || null; }
  function cardHTML(q: any): string {
    const attempted = !!q.attempt;
    const yourLabels = q.selected.length ? q.selected : q.integerValue ? [q.integerValue] : [];
    return '<article class="q-card" data-uid="' + escapeHTML(q.uid) + '">' + questionHeadHTML(q, { yearBadge: true, focusMode: true }) +
      '<div class="tg-answer-area">' + answerAreaHTML(q) + '</div>' + resultHTML(q) +
      (q.selfPrompt && !attempted ? '<div class="tg-answer-actions tg-self-verdict"><span class="small muted">Were you right?</span><button class="btn btn--success btn--sm" data-action="self-yes" type="button">I got it right</button><button class="btn btn--danger btn--sm" data-action="self-no" type="button">I got it wrong</button></div>' : '') +
      '<div class="tg-explain' + (q.revealed ? '' : ' hidden') + '"><div class="explain-title">' + icon('info', 17) + ' Solution</div>' + explanationHTML(q, yourLabels) + '</div>' +
      '<div class="tg-card-footer"><span class="tg-save-state' + (attempted ? ' is-saved' : '') + '">' + (attempted ? '✓ Saved to Telegram profile' : q.submitting ? 'Saving…' : 'Answer to save progress') + '</span>' +
      '<button class="btn btn--ghost btn--sm" type="button" data-action="toggle-solution">' + (q.revealed ? 'Hide solution' : 'Show answer') + '</button></div></article>';
  }
  function refreshCard(q: any) {
    if (current.get(q.uid) !== q) return; // a completed old request must not paint a newer set
    if (currentQuestion() === q) renderList();
  }
  function renderList() {
    const list = node('tg-studio-list'), q = currentQuestion();
    if (!q) { list.innerHTML = state.loading ? '<div class="tg-loading-card"><span class="tg-spinner"></span><p>Loading questions…</p></div>' : emptyState('search', 'No questions match', 'Change the filters or choose another chapter/paper.'); return; }
    // Deliberately render one card, without the shared renderer's Q-number option.
    list.innerHTML = cardHTML(q);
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
    const q = currentQuestion();
    if (!q || q.attempt || q.attemptRestored || q.attemptsLoading) return;
    const cached = store.loadAttempts([q.uid]), saved = cached.get(q.uid);
    if (saved) {
      applySavedAttempt(q, saved); q.attemptRestored = true;
      if (currentQuestion() === q) renderList();
      return;
    }
    q.attemptsLoading = true;
    try {
      // Restore only the visible question. Other cached-set questions restore
      // lazily when visited instead of causing a batch of account reads.
      const response = await callEndpoint('getAttempts', { questionUids: [q.uid] });
      if (sequence !== feedSequence) return;
      (response.attempts || []).forEach((attempt: any) => {
        store.saveAttempt(attempt);
        const targetQuestion = current.get(attempt.questionUid);
        if (targetQuestion && !targetQuestion.attempt) {
          applySavedAttempt(targetQuestion, attempt); targetQuestion.attemptRestored = true;
        }
      });
      q.attemptRestored = true;
      if (currentQuestion() === q) renderList();
    } catch (error) {
      if (sequence === feedSequence) q.attemptRestored = true; // browsing continues; a fresh set can retry
    } finally {
      q.attemptsLoading = false;
      if (sequence === feedSequence) renderPager();
    }
  }
  function renderQuestionHeader() {
    const selection = state.selection;
    if (!selection) { html('tg-studio-question-header', ''); return; }
    html('tg-studio-question-header', '<div class="tg-question-set-heading"><div><p class="tg-eyebrow">' + (selection.mode === 'chapter' ? 'CHAPTER PRACTICE' : 'PAPER PRACTICE') + '</p><h2>' + escapeHTML(selectionLabel(selection)) + '</h2><p>' +
      escapeHTML([selection.year, selection.type, selection.questionType].filter(Boolean).join(' · ') || 'All years and types') + '</p></div><button class="btn btn--ghost btn--sm" type="button" data-page-action="change">' + icon('arrowLeft', 14) + ' Back to ' + (selection.mode === 'chapter' ? 'chapters' : 'papers') + '</button></div>');
  }
  function renderStatus() {
    const q = currentQuestion();
    if (!q) { html('tg-studio-status', ''); return; }
    html('tg-studio-status', '<span>' + (state.lastRead.fromCache ? 'Cached set · no new question request' : 'Question set ready · progress saves after grading') + '</span>');
  }
  function renderPager() {
    if (state.loadError && !state.loading) {
      html('tg-studio-pager', '<button class="btn btn--primary tg-retry-load" type="button" data-page-action="retry">' + icon('refresh', 15) + ' Try loading again</button>');
      return;
    }
    const first = state.page <= 1 && state.index <= 0;
    const last = !state.hasMore && state.index >= state.questions.length - 1;
    html('tg-studio-pager', '<div class="tg-question-pager"><button class="btn btn--soft" type="button" data-page-action="prev"' + (first || state.loading ? ' disabled' : '') + '>' + icon('arrowLeft', 15) + ' Previous question</button>' +
      '<button class="btn btn--primary" type="button" data-page-action="next"' + (last || state.loading ? ' disabled' : '') + '>Next question ' + icon('arrowRight', 15) + '</button></div>' +
      '<p class="page-info center">One question at a time · movement inside this loaded set uses its local cache</p>');
  }
  async function applyFeed(response: any, fromCache: boolean, sequence: number, targetIndex: any = 0) {
    if (window.MX && MX.Math && MX.Math.ready) await MX.Math.ready;
    if (sequence !== feedSequence) return;
    state.page = Number(response.page) || state.page;
    state.loadError = '';
    state.hasMore = !!response.hasMore;
    state.lastRead = { fromCache, roundTrips: fromCache ? 0 : Number(response.readRoundTrips) || 0 };
    state.questions = (response.questions || []).map(normalizeRow);
    current.clear(); state.questions.forEach(q => current.set(q.uid, q));
    const last = Math.max(0, state.questions.length - 1);
    state.index = targetIndex === 'last' ? last : Math.max(0, Math.min(last, Number(targetIndex) || 0));
    renderQuestionHeader(); renderStatus(); renderList(); renderPager(); renderMetrics();
    persistSession();
    await restoreAttempts(sequence);
    if (sequence === feedSequence) renderPager();
  }
  async function loadPage(force = false, targetIndex: any = 0) {
    if (!state.selection) return;
    // A new selection/page supersedes older work. The sequence check, rather
    // than a loading lock, prevents stale responses from winning the race.
    const sequence = ++feedSequence;
    state.loading = true; state.loadError = '';
    const selection = makeSelection(state.page); state.selection = selection;
    show('tg-studio-question-area', true);
    if (!force) {
      const cached = store.loadSet(selection);
      if (cached) {
        try { await applyFeed(cached, true, sequence, targetIndex); } finally { if (sequence === feedSequence) { state.loading = false; renderPager(); } }
        return;
      }
    }
    html('tg-studio-list', '<div class="tg-loading-card"><span class="tg-spinner"></span><p>Loading questions…</p></div>');
    renderPager();
    try {
      const response = await callEndpoint('getQuestionSet', selection);
      if (sequence !== feedSequence) return;
      store.recordRead(response.readRoundTrips, response.returnedQuestions);
      store.saveSet(selection, response);
      await applyFeed(response, false, sequence, targetIndex);
    } catch (error) {
      if (sequence === feedSequence) {
        state.loadError = friendlyError(error);
        html('tg-studio-list', emptyState('info', 'Could not load these questions', escapeHTML(state.loadError)));
      }
    } finally { if (sequence === feedSequence) { state.loading = false; renderPager(); } }
  }
  function startSelection(page = 1, index = 0) {
    if (state.mode === 'chapter' && (!state.subject || !state.chapter)) return;
    if (state.mode === 'paper' && !state.paperId) return;
    state.page = Math.max(1, Number(page) || 1);
    state.index = Math.max(0, Math.min(state.limit - 1, Number(index) || 0));
    state.selection = makeSelection(state.page);
    if (!state.sessionId) state.sessionId = store.randomId();
    state.view = 'practice';
    show('tg-studio-question-area', true);
    renderHeader(); renderQuestionHeader(); syncView(); persistSession();
    loadPage(false, state.index);
    try { node('tg-studio-question-header').scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) { /* optional */ }
  }
  function showCurrentQuestion() {
    renderStatus(); renderList(); renderPager(); persistSession();
    restoreAttempts(feedSequence);
    try { node('tg-studio-question-header').scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) { /* optional */ }
  }
  function goQuestion(direction: number) {
    if (state.loading || !state.selection || !state.questions.length) return;
    const last = state.questions.length - 1;
    if (direction > 0 && state.index < last) { state.index++; showCurrentQuestion(); return; }
    if (direction < 0 && state.index > 0) { state.index--; showCurrentQuestion(); return; }
    if (direction > 0 && !state.hasMore) return;
    if (direction < 0 && state.page <= 1) return;
    // Only crossing a set boundary can require I/O. The response remains a
    // ten-question (or user-selected) cache unit; one-question taps do not
    // repeatedly execute the expensive legacy chapter query with limit=1.
    state.page += direction > 0 ? 1 : -1;
    state.index = direction > 0 ? 0 : state.limit - 1;
    state.selection = makeSelection(state.page);
    state.questions = []; current.clear();
    html('tg-studio-list', '<div class="tg-loading-card"><span class="tg-spinner"></span><p>Loading questions…</p></div>');
    loadPage(false, direction > 0 ? 0 : 'last');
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
    if (q) return q.paperTitle + (q.chapterDisplay ? ' · ' + q.chapterDisplay : '');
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
      '<div class="tg-profile-badges"><span class="tg-profile-badge">Level ' + Number(pr.level) + '</span><span class="tg-profile-badge">' + Number(pr.xp).toLocaleString() + ' XP</span><span class="tg-profile-badge">' + (state.profileFromCache ? 'Cached profile' : 'Server verified') + '</span></div>' +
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
    if (view === 'exams') { navigate({ view: 'exams' }); return; }
    if (!['saved', 'profile'].includes(view)) return;
    // Opening an account screen must not discard the current practice set;
    // the existing session remains resumable when the learner returns.
    state.view = view;
    const hash = '#' + view; state.routeKey = hash;
    if (window.location.hash !== hash) {
      try {
        if (window.history && typeof window.history.pushState === 'function') window.history.pushState(null, '', hash);
        else window.location.hash = hash;
      } catch (e) { window.location.hash = hash; }
    }
    renderHeader(); syncView();
    if (view === 'saved') renderSessions();
    if (view === 'profile') { renderProfile(); renderSettings(); }
    try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) { window.scrollTo(0, 0); }
  }
  function takeover() {
    show('tg-app', true); show('tg-studio-root', true); show('tg-legacy-root', false);
    show('tg-bottom-nav', false); show('tg-studio-nav', true); show('tg-lock', false);
  }
  function lockView() {
    show('tg-app', false); show('tg-studio-nav', false); show('tg-bottom-nav', false); show('tg-lock', true); show('tg-studio-intro', false);
    html('tg-lock', '<h3>' + icon('info', 20) + ' Telegram only</h3><p>Open Tilexam from the bot with <b>/practice</b> or <b>/resume</b>. Every endpoint uses Telegram-signed initData.</p><p>Your cached progress is used first; Telegram Serverless restores it if the cache is deleted.</p>');
  }
  function wire() {
    if (wired) return; wired = true; wireIntro();
    document.querySelectorAll('[data-studio-view]').forEach((button: any) => button.addEventListener('click', () => setView(button.dataset.studioView)));
    node('tg-user-chip').addEventListener('click', () => setView('profile'));
    node('tg-studio-theme').addEventListener('click', () => {
      const dark = document.documentElement.getAttribute('data-theme') === 'dark';
      state.settings = store.saveSettings({ theme: dark ? 'light' : 'dark', pageSize: state.limit }); state.limit = state.settings.pageSize; applyTheme();
    });
    node('tg-studio-refresh').addEventListener('click', () => { loadCatalog(true); loadProfile(true); loadSessions(true); if (state.selection) loadPage(true, state.index); });
    node('tg-studio-catalog-view').addEventListener('click', (event: any) => {
      const button = target(event) && target(event).closest('[data-catalog-action="exams"]'); if (!button) return;
      navigate({ view: 'exams' });
    });
    node('tg-studio-mode').addEventListener('click', (event: any) => {
      const button = target(event) && target(event).closest('[data-studio-mode]'); if (!button) return;
      if (event.preventDefault) event.preventDefault();
      navigate({ view: 'catalog', mode: button.dataset.studioMode, subject: '', chapter: '', paperId: '' });
    });
    node('tg-studio-exams').addEventListener('click', (event: any) => {
      const button = target(event) && target(event).closest('[data-studio-exam]'); if (!button) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (event.preventDefault) event.preventDefault();
      navigate({ view: 'catalog', exam: button.dataset.studioExam, mode: button.dataset.studioMode || 'chapter', subject: '', chapter: '', paperId: '', year: '', type: '', questionType: '' });
    });
    node('tg-studio-filters').addEventListener('change', (event: any) => {
      const filter = event.target && event.target.dataset ? event.target.dataset.studioFilter : '';
      if (!['year', 'type', 'questionType'].includes(filter)) return;
      const selection: any = { view: 'catalog', subject: '', chapter: '', paperId: '' }; selection[filter] = event.target.value;
      navigate(selection);
    });
    node('tg-studio-filters').addEventListener('click', (event: any) => {
      const button = target(event) && target(event).closest('[data-studio-action="clear-filters"]'); if (!button) return;
      navigate({ view: 'catalog', subject: '', chapter: '', paperId: '', year: '', type: '', questionType: '' });
    });
    node('tg-studio-catalog').addEventListener('click', (event: any) => {
      const element = target(event); if (!element) return;
      const chapter = element.closest('[data-chapter-choice]'), paper = element.closest('[data-paper-choice]');
      if (!chapter && !paper && !element.closest('[data-subject-back]')) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (event.preventDefault) event.preventDefault();
      if (element.closest('[data-subject-back]')) { navigate({ view: 'catalog', subject: '', chapter: '' }); return; }
      if (chapter) { navigate({ view: 'practice', subject: chapter.dataset.chapterSubject || state.subject, chapter: chapter.dataset.chapterChoice, paperId: '' }, true); return; }
      if (paper) {
        const exam = currentExam();
        const selected = exam && (exam.papers || []).find((item: any) => item.paperId === paper.dataset.paperChoice);
        navigate({ view: 'practice', paperId: paper.dataset.paperChoice, chapter: '', subject: '', year: selected ? selected.year : state.year }, true);
      }
    });
    node('tg-studio-catalog').addEventListener('input', (event: any) => {
      const input = event.target;
      if (!input || typeof input.matches !== 'function' || !input.matches('[data-studio-search]')) return;
      state.search = input.value; renderCatalog();
      const replacement = node('tg-studio-catalog').querySelector('[data-studio-search]');
      if (replacement) {
        replacement.focus();
        if (typeof replacement.setSelectionRange === 'function') replacement.setSelectionRange(state.search.length, state.search.length);
      }
    });
    if (typeof window.addEventListener === 'function') {
      window.addEventListener('hashchange', applyRoute);
      window.addEventListener('popstate', applyRoute);
    }
    node('tg-studio-question-header').addEventListener('click', (event: any) => {
      const button = target(event) && target(event).closest('[data-page-action="change"]'); if (!button) return;
      navigate({ view: 'catalog', subject: '', chapter: '', paperId: '' });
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
      if (state.selection && state.view === 'practice') { state.page = 1; state.index = 0; state.sessionId = store.randomId(); startSelection(1, 0); }
      renderSettings();
    });
    node('tg-studio-pager').addEventListener('click', (event: any) => {
      const button = target(event) && target(event).closest('[data-page-action]'); if (!button || button.disabled) return;
      const action = button.dataset.pageAction;
      if (action === 'prev') goQuestion(-1); else if (action === 'next') goQuestion(1);
      else if (action === 'retry') loadPage(true, state.index);
      else if (action === 'batch') submitBatch(); else if (action === 'change') navigate({ view: 'catalog', subject: '', chapter: '', paperId: '' });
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
      if (state.selection) markingReady.then(() => loadPage(true, state.index));
    });
  }
  async function init() {
    if (!initData) { takeover(); lockView(); window.MX.TgStudio.active = true; return; }
    takeover(); applyTheme(); renderCatalogAll(); renderSessions(); renderProfile();
    wireIntro(); startIntro();
    // Account screens are independent of the public catalog. Apply their
    // deep links immediately instead of waiting for a catalog response.
    applyRoute();
    if (tg) { try { tg.ready(); tg.expand(); } catch (e) {} }
    const loading = Promise.all([loadCatalog(), loadProfile(), loadSessions()]);
    // Cached catalog cards can render immediately, but must not normalize a
    // slim question with [1, 0] while the real marking table is still loading.
    await store.loadMarking(true);
    wire();
    await loading;
    renderCatalogAll(); renderSettings(); renderSessions(); renderProfile();
    state.booted = true;
    if (state.routePending) { state.routePending = false; startSelection(1, 0); }
    window.MX.TgStudio.active = true;
  }

  window.MX = window.MX || {};
  window.MX.TgStudio = {
    active: 'pending',
    _test: { makeSelection, normalizeRow, selectionLabel, formatPaperDate, answerFor,
      goQuestion, startIntro, dismissIntro, currentQuestion, resumeSession,
      getState: () => state, setCatalog: (exams: any[]) => { state.catalog = exams; } }
  };
  const start = () => { init().catch(() => {
    window.MX.TgStudio.active = false;
    dismissIntro();
    show('tg-studio-root', false); show('tg-legacy-root', true); show('tg-studio-nav', false); show('tg-bottom-nav', true);
    document.dispatchEvent(new Event('tg-studio-fallback'));
  }); };
  if (document.body.dataset.page === 'tg') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
  }
})();
