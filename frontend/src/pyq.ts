/* Tilexam - pyq.js
   Previous-year papers browser + full question bank search.
   Papers for large banks come from the manifest (no download needed);
   the year's questions are fetched only when a paper is opened or searched. */
'use strict';

(function () {
  const { $, escapeHTML, getParams, debounce } = MX;
  const { icon, toast, emptyState, questionHeadHTML, optionsStaticHTML, explanationHTML, bookmarkBtn } = MX.UI;

  const PER_PAGE = 8;
  const SORTS = [
    ['latest', 'Newest year first'],
    ['oldest', 'Oldest year first'],
    ['subject', 'Subject A-Z'],
    ['difficulty', 'Easy to Hard']
  ];
  const DIFF_ORDER = { Easy: 0, Moderate: 1, Hard: 2 };
  let state = { tab: 'papers', exam: '', year: '', subject: '', difficulty: '', type: '', search: '', page: 1, paperId: null, sort: 'latest', deepUid: '' };

  function sortedList(list) {
    const by = state.sort;
    const out = list.slice();
    if (by === 'latest') out.sort((a, b) => b.year.localeCompare(a.year) || (a.number || 0) - (b.number || 0));
    else if (by === 'oldest') out.sort((a, b) => a.year.localeCompare(b.year) || (a.number || 0) - (b.number || 0));
    else if (by === 'subject') out.sort((a, b) => a.subject.localeCompare(b.subject) || b.year.localeCompare(a.year));
    else if (by === 'difficulty') out.sort((a, b) => (DIFF_ORDER[a.difficulty] ?? 9) - (DIFF_ORDER[b.difficulty] ?? 9) || b.year.localeCompare(a.year));
    return out;
  }

  function paperCount(p) { return p.questionCount != null ? p.questionCount : p.questions.length; }

  function papersView() {
    const main = $('#pyq-main');
    const papers = MX.Bank.papersFor(state.exam || null)
      .filter(p => !state.year || p.year === state.year)
      .filter(p => !state.subject || (p.subjects && p.subjects[state.subject]) || (p.subjectCounts && p.subjectCounts[state.subject]));

    if (!papers.length) {
      main.innerHTML = emptyState('fileText', 'No papers found', 'Try clearing the filters - new papers are added to the bank regularly.');
      return;
    }
    const byYear = {};
    papers.forEach(p => { (byYear[p.year] = byYear[p.year] || []).push(p); });
    main.innerHTML = Object.keys(byYear).sort((a, b) => b.localeCompare(a)).map(year =>
      '<div><h3 class="year-group-title">' + icon('calendar', 18) + ' ' + escapeHTML(year) +
      '<span class="badge">' + byYear[year].length + ' paper' + (byYear[year].length === 1 ? '' : 's') + '</span></h3>' +
      '<div class="grid-2">' + byYear[year].map(p => paperCard(p)).join('') + '</div></div>'
    ).join('<div class="mt-16"></div>');

    main.querySelectorAll('[data-paper]').forEach(btn =>
      btn.addEventListener('click', async () => {
        state.tab = 'questions'; state.paperId = btn.dataset.paper; state.page = 1;
        syncTabs(); await renderQuestions();
      }));
  }

  function paperCard(p) {
    const langs = (p.languages || []).join(', ');
    const subjects = p.subjects ? Object.keys(p.subjects) : Object.keys(p.subjectCounts || {});
    return '<article class="paper-card">' +
      '<div class="paper-info"><h3>' + escapeHTML(p.title) + '</h3>' +
      '<div class="paper-meta">' +
      '<span class="badge badge--exam" style="--exam-accent:' + MX.UI.examAccent(p.exam) + '">' + escapeHTML(p.exam) + '</span>' +
      '<span class="badge">' + paperCount(p) + ' questions</span>' +
      (langs ? '<span class="badge">' + escapeHTML(langs) + '</span>' : '') +
      (subjects.length ? '<span class="badge">' + escapeHTML(subjects.join(' · ')) + '</span>' : '') +
      '</div></div>' +
      '<div class="paper-actions">' +
      '<a class="btn btn--soft btn--sm" href="practice.html?paper=' + encodeURIComponent(p.id) + '">' + icon('play', 14) + ' Practice</a>' +
      '<button class="btn btn--ghost btn--sm" data-paper="' + escapeHTML(p.id) + '">' + icon('list', 14) + ' Browse</button>' +
      '</div></article>';
  }

  async function renderQuestions() {
    const main = $('#pyq-main');
    let list;
    let paper = null;
    let scopeNote = '';

    if (state.deepUid) {
      // F-9: per-question deep link (pyq.html?q=uid) - shareable card view
      main.innerHTML = '<div class="center muted" style="padding:40px">' + icon('refresh', 18) + ' Loading question…</div>';
      const dq = await MX.Bank.getAsync(state.deepUid);
      if (!dq) {
        main.innerHTML = emptyState('search', 'Question not found',
          'This question link points to a question that is no longer in the bank.',
          '<button class="btn btn--primary btn--sm" id="q-clear-deep">Show all questions</button>');
      } else {
        main.innerHTML =
          '<div class="flex between mb-16" style="flex-wrap:wrap">' +
          '<button class="btn btn--ghost btn--sm" id="q-clear-deep">' + icon('arrowLeft', 15) + ' All questions</button>' +
          '<span class="badge badge--primary">Shared question</span></div>' +
          questionReviewHTML(dq, 0);
      }
      const clr = $('#q-clear-deep');
      if (clr) clr.addEventListener('click', () => { state.deepUid = ''; renderQuestions(); });
      wireCards();
      return;
    }

    if (state.paperId) {
      paper = MX.Bank.paperById(state.paperId);
      if (!paper) { state.paperId = null; papersView(); return; }
      if (paper.metaOnly) {
        main.innerHTML = '<div class="center muted" style="padding:40px">' + icon('refresh', 18) + ' Loading paper…</div>';
        paper = await MX.Bank.loadPaper(state.paperId);
        if (!paper) { main.innerHTML = emptyState('fileText', 'Could not load this paper', 'The bank chunk file is missing. Ask the repository admin to run the split-bank workflow (see README).'); return; }
      }
      list = paper.questions;
    } else {
      // question search across the selected scope
      if (state.exam && MX.Bank.isManifestExam(state.exam)) {
        main.innerHTML = '<div class="center muted" style="padding:40px">' + icon('refresh', 18) + ' Loading ' + escapeHTML(state.exam) + (state.year ? ' ' + state.year : '') + ' questions…</div>';
        if (state.year) {
          await MX.Bank.loadYear(state.exam, state.year);
        } else {
          await MX.Bank.loadExamAll(state.exam);
        }
      }
      list = sortedList(MX.Bank.filter({ exam: state.exam, year: state.year, subject: state.subject, difficulty: state.difficulty, type: state.type, search: state.search }));
      // F2: "All exams" only searches the five eagerly loaded general banks -
      // disclose the real scope instead of a misleading "No questions found"
      const totalBank = MX.Bank.counts().total;
      const loaded = MX.Bank.all().length;
      scopeNote = (!state.exam && totalBank > loaded)
        ? 'Searching ' + loaded.toLocaleString() + ' of ' + totalBank.toLocaleString() + ' questions - pick an exam (and year) to include the full archive.'
        : '';
    }

    const totalPages = Math.max(1, Math.ceil(list.length / PER_PAGE));
    state.page = MX.clamp(state.page, 1, totalPages);
    const slice = list.slice((state.page - 1) * PER_PAGE, state.page * PER_PAGE);

    let html = '';
    if (state.paperId) {
      html += '<div class="flex between mb-16" style="flex-wrap:wrap">' +
        '<button class="btn btn--ghost btn--sm" id="q-back">' + icon('arrowLeft', 15) + ' All papers</button>' +
        '<a class="btn btn--primary btn--sm" href="practice.html?paper=' + encodeURIComponent(state.paperId) + '">' + icon('play', 14) + ' Practice this paper</a></div>' +
        '<h3 class="year-group-title" style="margin-top:6px">' + escapeHTML(paper.title) +
        '<span class="badge">' + list.length + ' questions</span></h3>';
    } else {
      const sortLabel = (SORTS.find(s => s[0] === state.sort) || SORTS[0])[1];
      const from = list.length ? (state.page - 1) * PER_PAGE + 1 : 0;
      const to = Math.min(state.page * PER_PAGE, list.length);
      html += '<div class="results-bar"><span class="results-count">' +
        icon('list', 15) + ' Showing <b>' + from + '\u2013' + to + '</b> of <b>' + list.length.toLocaleString() + '</b> question' + (list.length === 1 ? '' : 's') + '</span>' +
        '<span class="results-sort">' + icon('layers', 15) + ' ' + escapeHTML(sortLabel) + '</span></div>' +
        (scopeNote ? '<p class="hint" style="margin:6px 0 14px">' + escapeHTML(scopeNote) + '</p>' : '');
    }
    if (!slice.length) {
      html += emptyState('search', 'No questions found', 'Adjust the filters or search with a different keyword.');
    } else {
      html += '<div id="q-list">' + slice.map((q, i) =>
        questionReviewHTML(q, (state.page - 1) * PER_PAGE + i)).join('') + '</div>';
      if (totalPages > 1) {
        html += '<div class="pagination">' +
          '<button class="page-btn" id="pg-prev"' + (state.page <= 1 ? ' disabled' : '') + ' aria-label="Previous page">&larr;</button>' +
          pageButtons(state.page, totalPages) +
          '<button class="page-btn" id="pg-next"' + (state.page >= totalPages ? ' disabled' : '') + ' aria-label="Next page">&rarr;</button></div>' +
          '<div class="page-info center">Page ' + state.page + ' of ' + totalPages + ' · ' + list.length + ' questions</div>';
      }
    }
    main.innerHTML = html;

    const back = $('#q-back');
    if (back) back.addEventListener('click', () => { state.paperId = null; state.tab = 'papers'; syncTabs(); papersView(); });
    const prev = $('#pg-prev'); if (prev) prev.addEventListener('click', () => { state.page--; renderQuestions(); });
    const next = $('#pg-next'); if (next) next.addEventListener('click', () => { state.page++; renderQuestions(); });
    main.querySelectorAll('[data-page-jump]').forEach(btn => btn.addEventListener('click', () => {
      state.page = parseInt(btn.dataset.pageJump, 10); renderQuestions();
    }));

    wireCards();
  }

  /* Shared per-card wiring: reveal toggle, bookmark, share, report. */
  function wireCards() {
    const main = $('#pyq-main');
    main.querySelectorAll('.qa-toggle').forEach(btn => btn.addEventListener('click', () => {
      const card = btn.closest('.q-card');
      const q = cardQuestion(card);
      if (!q) return; // question no longer indexed - nothing to reveal
      const reveal = !card.dataset.revealed;
      card.dataset.revealed = reveal ? '1' : '';
      card.querySelector('.opt-zone').innerHTML = optionsStaticHTML(q, { reveal });
      const ex = card.querySelector('.explain');
      if (reveal) { ex.innerHTML = explainInner(q); ex.classList.remove('hidden'); }
      else ex.classList.add('hidden');
      btn.textContent = reveal ? 'Hide answer' : 'Show answer';
      btn.setAttribute('aria-expanded', String(reveal));
    }));
    main.querySelectorAll('.q-card .q-actions').forEach(z => {
      const uid = z.closest('.q-card').dataset.uid;
      const q = MX.Bank.get(uid);
      z.appendChild(bookmarkBtn(uid));
      if (q) z.appendChild(MX.UI.shareBtn(uid)); // F-9
      z.appendChild(MX.UI.reportBtn(uid, q));    // F-5
    });
  }

  function cardQuestion(card) { return MX.Bank.get(card.dataset.uid); }
  function explainInner(q) {
    return '<div class="explain-title">' + icon('info', 17) + ' Solution</div>' + explanationHTML(q);
  }

  /* Windowed page numbers: 1 ... p-1 p p+1 ... last */
  function pageButtons(page, total) {
    const nums = new Set([1, total, page - 1, page, page + 1]);
    const ordered = Array.from(nums).filter(n => n >= 1 && n <= total).sort((a, b) => a - b);
    let html = '', last = 0;
    ordered.forEach(n => {
      if (last && n - last > 1) html += '<span class="page-ellipsis">\u2026</span>';
      html += '<button class="page-btn' + (n === page ? ' current' : '') + '" data-page-jump="' + n + '"' + (n === page ? ' aria-current="page"' : '') + '>' + n + '</button>';
      last = n;
    });
    return html;
  }

  function questionReviewHTML(q, index) {
    // ARIA ID references are token lists, so raw UIDs (which may contain
    // whitespace) are unsafe here. The rendered index is unique within a view.
    const answerId = 'answer-q-' + (index + 1);
    return '<div class="q-card mb-16" data-uid="' + escapeHTML(q.uid) + '" style="margin-bottom:16px">' +
      questionHeadHTML(q, { yearBadge: true }) +
      '<div class="opt-zone">' + optionsStaticHTML(q, {}) + '</div>' +
      '<div class="explain hidden" id="' + answerId + '"></div>' +
      '<div class="mt-16"><button class="btn btn--soft btn--sm qa-toggle" type="button" aria-expanded="false" aria-controls="' + answerId + '">Show answer</button></div></div>';
  }

  function syncTabs() {
    const papers = state.tab === 'papers';
    const paperTab = $('#tab-papers'), questionTab = $('#tab-questions'), panel = $('#pyq-main');
    paperTab.classList.toggle('active', papers);
    questionTab.classList.toggle('active', !papers);
    paperTab.setAttribute('aria-selected', String(papers));
    questionTab.setAttribute('aria-selected', String(!papers));
    paperTab.tabIndex = papers ? 0 : -1;
    questionTab.tabIndex = papers ? -1 : 0;
    panel.setAttribute('aria-labelledby', papers ? 'tab-papers' : 'tab-questions');
  }

  function init() {
    MX.Bank.ready.then(() => {
      const params = getParams();
      state.exam = params.get('exam') || '';
      state.subject = params.get('subject') || '';
      if (params.get('paper')) { state.tab = 'questions'; state.paperId = params.get('paper'); }
      if (params.get('q')) { state.tab = 'questions'; state.deepUid = params.get('q'); } // F-9 deep link
      if (params.get('year')) state.year = params.get('year');

      const examSel = $('#pf-exam'), yearSel = $('#pf-year'), subjSel = $('#pf-subject'), diffSel = $('#pf-difficulty'), typeSel = $('#pf-type'), search = $('#pf-search'), sortSel = $('#pf-sort');
      sortSel.innerHTML = SORTS.map(s => '<option value="' + s[0] + '">' + s[1] + '</option>').join('');
      sortSel.value = state.sort;
      sortSel.addEventListener('change', () => { state.sort = sortSel.value; state.page = 1; if (state.tab === 'questions') renderQuestions(); });
      const fillYears = () => {
        const years = MX.Bank.years(state.exam || null);
        yearSel.innerHTML = '<option value="">All years</option>' + years.map(y => '<option>' + escapeHTML(y) + '</option>').join('');
        // for large banks default to the latest year to keep searches fast
        if (state.exam && MX.Bank.isManifestExam(state.exam) && years.length) {
          state.year = state.year || years[0];
        }
        yearSel.value = state.year || '';
      };
      const fillSubjects = () => {
        const subs = MX.Bank.subjects(state.exam || null);
        subjSel.innerHTML = '<option value="">All subjects</option>' + subs.map(s => '<option>' + escapeHTML(s) + '</option>').join('');
        subjSel.value = state.subject || '';
      };
      examSel.innerHTML = '<option value="">All exams</option>' + MX.Bank.exams.map(e => '<option>' + escapeHTML(e.name) + '</option>').join('');
      examSel.value = state.exam;
      fillYears(); fillSubjects();
      diffSel.value = state.difficulty;
      if (typeSel) typeSel.value = state.type;
      if (state.search) search.value = state.search;

      examSel.addEventListener('change', () => {
        state.exam = examSel.value; state.subject = ''; state.year = '';
        fillYears(); fillSubjects();
        rerender();
      });
      yearSel.addEventListener('change', () => { state.year = yearSel.value; rerender(); });
      subjSel.addEventListener('change', () => { state.subject = subjSel.value; rerender(); });
      diffSel.addEventListener('change', () => { state.difficulty = diffSel.value; rerender(); });
      if (typeSel) typeSel.addEventListener('change', () => { state.type = typeSel.value; rerender(); });
      search.addEventListener('input', debounce(() => {
        state.search = search.value.trim();
        if (state.search) { state.tab = 'questions'; state.paperId = null; }
        syncTabs(); rerender();
      }, 300));
      $('#pf-reset').addEventListener('click', () => {
        state = { tab: 'papers', exam: '', year: '', subject: '', difficulty: '', type: '', search: '', page: 1, paperId: null, sort: state.sort, deepUid: '' };
        examSel.value = ''; fillYears(); fillSubjects(); diffSel.value = ''; if (typeSel) typeSel.value = ''; search.value = '';
        syncTabs(); papersView();
      });

      $('#tab-papers').addEventListener('click', () => { state.tab = 'papers'; state.paperId = null; syncTabs(); papersView(); });
      $('#tab-questions').addEventListener('click', () => { state.tab = 'questions'; state.page = 1; syncTabs(); renderQuestions(); });
      const tabButtons = [$('#tab-papers'), $('#tab-questions')];
      tabButtons.forEach((tab, i) => tab.addEventListener('keydown', e => {
        let next = null;
        if (e.key === 'ArrowRight') next = (i + 1) % tabButtons.length;
        else if (e.key === 'ArrowLeft') next = (i + tabButtons.length - 1) % tabButtons.length;
        else if (e.key === 'Home') next = 0;
        else if (e.key === 'End') next = tabButtons.length - 1;
        if (next === null) return;
        e.preventDefault();
        tabButtons[next].focus();
        tabButtons[next].click();
      }));

      syncTabs();
      if (state.tab === 'questions') renderQuestions(); else papersView();

      function rerender() {
        state.page = 1; state.paperId = null;
        if (state.tab === 'questions') renderQuestions(); else papersView();
      }
    }).catch(err => { console.error(err); toast('Could not load the question bank.', 'error'); });
  }

  if (document.body.dataset.page === 'pyq') document.addEventListener('DOMContentLoaded', init);
})();
