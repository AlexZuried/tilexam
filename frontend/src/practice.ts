/* Tilexam - practice.js
   Configurable practice page: filter by exam / year / subject / topic / difficulty,
   or practice a whole paper (?paper=), or practice bookmarks (?mode=bookmarks).
   Large per-year banks are lazy-loaded when the corresponding year is selected. */
'use strict';

(function () {
  const { $, escapeHTML, getParams, seededPick, store } = MX;
  const { icon, toast, emptyState } = MX.UI;

  let currentLoad = null; // {exam, year, promise} - the bank file being fetched in the background
  let urlChapter = '';    // F3: ?chapter= deep link that must survive repopulation

  function populateExamSelect(sel) {
    sel.innerHTML = '<option value="">All exams</option>' + MX.Bank.exams.map(e =>
      '<option value="' + escapeHTML(e.name) + '">' + escapeHTML(e.name) + '</option>').join('');
  }

  function populateYearSelect(sel, exam) {
    const years = MX.Bank.years(exam);
    if (!years.length) { sel.innerHTML = '<option value="">All years</option>'; return; }
    let totalBytes = 0, totalQ = 0;
    let html = years.map(y => {
      const ym = MX.Bank.yearMeta(exam, y);
      if (ym) { totalBytes += ym.bytes; totalQ += ym.questions; }
      return '<option value="' + y + '">' + y + ' - ' + (ym ? ym.questions + ' questions' : '') + '</option>';
    }).join('');
    const mb = (totalBytes / 1048576).toFixed(1);
    html += '<option value="">All years (' + totalQ + ' questions, ~' + mb + ' MB)</option>';
    sel.innerHTML = html;
    sel.value = years[0]; // default: latest year
  }

  function populateSubjectSelect(sel, exam, year) {
    // one pass over the bank instead of one full filter per subject option
    const counts = {};
    if (year) {
      MX.Bank.all().forEach(q => {
        if (q.exam === exam && q.year === String(year)) counts[q.subject] = (counts[q.subject] || 0) + 1;
      });
    }
    const subjects = MX.Bank.subjects(exam || null).filter(s => !year || (counts[s] || 0) > 0);
    sel.innerHTML = '<option value="">All subjects</option>' +
      subjects.map(s => '<option value="' + escapeHTML(s) + '">' + escapeHTML(s) + '</option>').join('');
  }

  function populateChapterSelect(sel, exam, subject, year, keepChapter) {
    // F3: count within the SELECTED year - the old code counted any year, so
    // the "hide chapters with 0 questions" filter never actually fired
    const counts = {};
    if (year && exam) {
      MX.Bank.all().forEach(q => {
        if (q.exam === exam && q.year === String(year)) counts[q.chapter] = (counts[q.chapter] || 0) + 1;
      });
    }
    const chapters = MX.Bank.chapters(exam || null, subject || null)
      .filter(c => !year || !exam || (counts[c.chapter] || 0) > 0)
      .sort((a, b) => a.display.localeCompare(b.display));
    // F3: a weak-chapter deep link (dashboard -> practice.html?...&chapter=…)
    // must never silently degrade to practicing the whole subject. If the
    // linked chapter has no questions in the preselected year, keep it.
    if (keepChapter && !chapters.some(c => c.chapter === keepChapter)) {
      chapters.push({ chapter: keepChapter, display: MX.prettifySlug(keepChapter), unit: '', count: 0, subject: subject || '' });
      chapters.sort((a, b) => a.display.localeCompare(b.display));
    }
    sel.innerHTML = '<option value="">All topics</option>' + chapters.map(c => {
      const emptyThisYear = year && exam && (counts[c.chapter] || 0) === 0;
      return '<option value="' + escapeHTML(c.chapter) + '">' + escapeHTML(c.display) +
        (emptyThisYear ? ' (0 this year)' : (c.count ? ' (' + c.count + ')' : '')) + '</option>';
    }).join('');
    sel.disabled = !chapters.length;
  }

  /* Load the bank file(s) for the current selection in the background so the
     preview and the subject/chapter selects reflect real data. */
  function backgroundLoad(exam, year) {
    if (!exam || !MX.Bank.isManifestExam(exam)) { currentLoad = null; return; }
    if (currentLoad && currentLoad.exam === exam && currentLoad.year === year) return;
    let promise;
    if (year) {
      promise = MX.Bank.loadYear(exam, year);
    } else {
      promise = Promise.resolve(); // "all years" loads on Start only
    }
    currentLoad = { exam, year, promise };
    if (year) {
      updatePreviewLoading();
      promise.then(() => { refreshDependents(); });
    }
  }

  function refreshDependents() {
    const exam = $('#f-exam').value, year = $('#f-year') ? $('#f-year').value : '';
    populateSubjectSelect($('#f-subject'), exam, year || null);
    $('#f-subject').value = '';
    populateChapterSelect($('#f-chapter'), exam, '', year || null, urlChapter);
    updateCountPreview(readCfg());
  }

  function updatePreviewLoading() {
    const el = $('#p-preview');
    if (el) el.innerHTML = icon('refresh', 15) + ' Loading question bank for this year…';
    const start = $('#p-start');
    if (start) { start.disabled = true; start.innerHTML = icon('refresh', 15) + ' Loading…'; }
  }

  function updateCountPreview(cfg) {
    const el = $('#p-preview');
    if (!el) return;
    const start = $('#p-start');
    const list = MX.Bank.filter(cfg);
    if (list.length) {
      const total = MX.Bank.counts().total;
      const loaded = MX.Bank.all().length;
      const partialScope = !cfg.exam && total > loaded;
      el.innerHTML = icon('zap', 15) + ' <b>' + list.length + '</b> question' + (list.length === 1 ? '' : 's') + ' match your filters' +
        (partialScope ? '<span class="preview-scope">Showing the loaded general banks only. Select an exam to search the full ' + total.toLocaleString() + '-question catalog.</span>' : '');
    } else {
      const meta = cfg.exam && cfg.year ? MX.Bank.yearMeta(cfg.exam, cfg.year) : null;
      el.innerHTML = icon('info', 15) + ' No questions match - try widening the filters' +
        (meta ? ' (this year has ' + meta.questions + ' questions)' : '');
    }
    if (start) {
      start.disabled = !list.length;
      start.innerHTML = icon('play', 15) + ' Start practicing';
    }
  }

  function readCfg() {
    const yearSel = $('#f-year');
    return {
      exam: $('#f-exam').value,
      year: yearSel && yearSel.closest('#f-year-wrap') && !yearSel.closest('#f-year-wrap').hidden && yearSel.value ? yearSel.value : null,
      subject: $('#f-subject').value,
      chapter: $('#f-chapter').value,
      difficulty: $('#f-difficulty').value,
      type: $('#f-type') ? $('#f-type').value : '',
      count: parseInt($('#f-count').value, 10) || 0
    };
  }

  async function ensureLoaded(cfg, progressCb) {
    if (!cfg.exam || !MX.Bank.isManifestExam(cfg.exam)) return;
    if (cfg.year) {
      await MX.Bank.loadYear(cfg.exam, cfg.year);
    } else if (currentLoad && currentLoad.exam === cfg.exam && currentLoad.promise) {
      await currentLoad.promise;
    } else {
      await MX.Bank.loadExamAll(cfg.exam, progressCb);
    }
  }

  function startSession(questions, meta) {
    const area = $('#practice-area');
    const config = $('#practice-config');
    config.classList.add('hidden');
    area.classList.remove('hidden');
    area.innerHTML = '';
    const session = new MX.PracticeSession({
      questions, mode: 'practice', title: meta.title, subtitle: meta.subtitle,
      sessionId: 'practice' // F1: survive a refresh, resumable via banner
    });
    session.mount(area);
    session.scrollToQuestion();
    const back = document.createElement('button');
    back.className = 'btn btn--ghost btn--sm session-back';
    back.innerHTML = icon('arrowLeft', 15) + ' Change filters';
    back.addEventListener('click', () => {
      session.destroy();
      area.classList.add('hidden');
      config.classList.remove('hidden');
      updateCountPreview(readCfg());
      const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      config.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
      const exam = $('#f-exam');
      if (exam) exam.focus({ preventScroll: true });
    });
    area.appendChild(back);
  }

  /* F1: resume banner. Rebuilding the session from the saved uid list lets the
     engine restore answers, the current question and the elapsed clock. */
  function showResumeBanner(slot) {
    const saved = store.get('mx_practicestate_' + slot, null);
    if (!saved || saved.v !== 1 || !Array.isArray(saved.uids) || !saved.uids.length) return;
    const config = $('#practice-config');
    if (!config || !config.parentNode) return;
    const answered = (saved.results || []).length;
    const banner = document.createElement('div');
    banner.className = 'panel';
    banner.style.cssText = 'margin-bottom:18px;display:flex;gap:12px;align-items:center;flex-wrap:wrap;border-left:4px solid var(--primary,#0F5257)';
    banner.innerHTML =
      '<div style="flex:1;min-width:220px"><b>Unfinished session</b>' +
      '<p class="muted small mb-0" style="margin:2px 0 0">' + escapeHTML(saved.title || 'Practice session') +
      ' · question ' + ((saved.idx || 0) + 1) + ' of ' + saved.uids.length +
      ' · ' + answered + ' answered</p></div>' +
      '<div class="flex"><button class="btn btn--primary btn--sm" id="resume-yes">Resume</button>' +
      '<button class="btn btn--ghost btn--sm" id="resume-no">Discard</button></div>';
    config.parentNode.insertBefore(banner, config);
    $('#resume-yes', banner).addEventListener('click', async () => {
      banner.remove();
      const qs = (await Promise.all(saved.uids.map(uid => MX.Bank.getAsync(uid)))).filter(Boolean);
      if (qs.length !== saved.uids.length) {
        store.remove('mx_practicestate_' + slot);
        toast('Some questions in that session are no longer available - starting fresh.', 'info');
        return;
      }
      $('#practice-config').classList.add('hidden');
      const area = $('#practice-area');
      area.classList.remove('hidden');
      area.innerHTML = '';
      const session = new MX.PracticeSession({
        questions: qs, mode: saved.mode || 'practice',
        title: saved.title || 'Practice session', sessionId: slot
      });
      session.mount(area);
      session.scrollToQuestion();
    });
    $('#resume-no', banner).addEventListener('click', () => {
      store.remove('mx_practicestate_' + slot);
      banner.remove();
    });
  }

  function init() {
    Promise.all([MX.Bank.ready, MX.Auth.ready]).then(async () => {
      const params = getParams();
      urlChapter = params.get('chapter') || '';

      /* ---- Resume banner (F1): an unfinished session survives a refresh ---- */
      const resumeSlot = params.get('mode') === 'bookmarks' ? 'bookmarks' : 'practice';
      if (!params.get('paper') && params.get('mode') !== 'weakset') showResumeBanner(resumeSlot);

      /* ---- Paper mode ---- */
      if (params.get('paper')) {
        const paper = await MX.Bank.loadPaper(params.get('paper'));
        if (paper) {
          $('#practice-config').classList.add('hidden');
          $('#practice-area').classList.remove('hidden');
          new MX.PracticeSession({
            questions: seededPick(paper.questions, paper.questions.length, paper.id),
            mode: 'practice',
            title: paper.title,
            subtitle: 'Full paper practice',
            sessionId: 'paper-' + paper.id // F1: full papers resume after a refresh
          }).mount($('#practice-area'));
          return;
        }
        toast('Paper not found - showing the practice builder instead.', 'error');
      }

      /* ---- Bookmarks mode ---- */
      if (params.get('mode') === 'bookmarks') {
        $('#practice-config').classList.add('hidden');
        const area = $('#practice-area');
        area.classList.remove('hidden');
        // F5b: same situation, same message - bookmarks.html shows a login
        // prompt for this state; practice.html?mode=bookmarks used to show
        // "No bookmarks yet" without offering login at all.
        if (!MX.Auth.isLoggedIn()) {
          area.innerHTML = MX.UI.loginPrompt('Log in to practice your bookmarks',
            'Your revision list belongs to your account. Log in to rehearse the questions you saved.');
          return;
        }
        const saved = store.get('mx_practicestate_bookmarks', null);
        if (saved && saved.v === 1 && Array.isArray(saved.uids) && saved.uids.length) {
          // an unfinished revision exists - the resume banner above handles it
          return;
        }
        const uids = MX.UserData.getBookmarks();
        const qs = (await Promise.all(uids.map(uid => MX.Bank.getAsync(uid)))).filter(Boolean);
        if (qs.length) {
          new MX.PracticeSession({
            questions: qs, mode: 'bookmarks', title: 'Bookmark revision', subtitle: 'Your saved questions',
            sessionId: 'bookmarks'
          }).mount(area);
        } else {
          area.innerHTML = emptyState('star', 'No bookmarks yet',
            'Bookmark questions while practicing to build your personal revision list.',
            '<a class="btn btn--primary" href="practice.html">Start practicing</a>');
        }
        return;
      }

      /* ---- Weak-spots drill (F-6): the dashboard queues uids, this runs them ---- */
      if (params.get('mode') === 'weakset') {
        $('#practice-config').classList.add('hidden');
        const area = $('#practice-area');
        area.classList.remove('hidden');
        const uids = store.get('mx_weakset', []);
        store.remove('mx_weakset');
        const qs = (await Promise.all(uids.map(uid => MX.Bank.getAsync(uid)))).filter(Boolean).slice(0, 10);
        if (qs.length) {
          new MX.PracticeSession({
            questions: qs, mode: 'practice', title: 'Weak-spots drill',
            subtitle: 'Chapters your dashboard flagged for focus'
          }).mount(area);
        } else {
          area.innerHTML = emptyState('target', 'No weak spots queued',
            'Open your dashboard and press "Practice my weak spots" to build a targeted 10-question drill.',
            '<a class="btn btn--primary" href="dashboard.html">Go to dashboard</a>');
        }
        return;
      }

      /* ---- Normal config mode ---- */
      const examSel = $('#f-exam'), subjSel = $('#f-subject'), chapSel = $('#f-chapter'), yearSel = $('#f-year'), yearWrap = $('#f-year-wrap');
      populateExamSelect(examSel);
      populateSubjectSelect(subjSel, null, null);
      populateChapterSelect(chapSel, null, null, null);

      const onExamChange = () => {
        const exam = examSel.value;
        if (exam && MX.Bank.isManifestExam(exam)) {
          yearWrap.hidden = false;
          populateYearSelect(yearSel, exam);
          backgroundLoad(exam, yearSel.value);
        } else {
          yearWrap.hidden = true;
          currentLoad = null;
          populateSubjectSelect(subjSel, exam || null, null);
          populateChapterSelect(chapSel, exam || null, null, null);
          updateCountPreview(readCfg());
        }
      };

      // preselect from query params (links from exam pages etc.)
      if (params.get('exam')) { examSel.value = params.get('exam'); }
      onExamChange();
      if (params.get('year') && !yearWrap.hidden) { yearSel.value = params.get('year'); backgroundLoad(examSel.value, yearSel.value); }
      if (params.get('subject')) { subjSel.value = params.get('subject'); }
      populateChapterSelect(chapSel, examSel.value, subjSel.value, readCfg().year, urlChapter);
      if (params.get('chapter')) chapSel.value = params.get('chapter');
      if (params.get('difficulty')) $('#f-difficulty').value = params.get('difficulty');
      if (params.get('count')) $('#f-count').value = params.get('count');
      if (currentLoad && currentLoad.promise) {
        currentLoad.promise.then(() => {
          // reapply subject preselect once the year data is in
          if (params.get('subject')) { populateSubjectSelect(subjSel, examSel.value, readCfg().year); subjSel.value = params.get('subject'); }
          populateChapterSelect(chapSel, examSel.value, subjSel.value, readCfg().year, urlChapter);
          if (params.get('chapter')) chapSel.value = params.get('chapter');
          updateCountPreview(readCfg());
        });
      } else {
        updateCountPreview(readCfg());
      }

      examSel.addEventListener('change', onExamChange);
      yearSel.addEventListener('change', () => {
        const exam = examSel.value;
        subjSel.value = ''; chapSel.innerHTML = '<option value="">All topics</option>';
        backgroundLoad(exam, yearSel.value);
        updatePreviewLoading();
        if (!yearSel.value) {
          // "All years" - subject/chapter selects from aggregate metadata
          populateSubjectSelect(subjSel, exam, null);
          populateChapterSelect(chapSel, exam, subjSel.value, null);
        }
      });
      subjSel.addEventListener('change', () => {
        populateChapterSelect(chapSel, examSel.value, subjSel.value, readCfg().year);
        updateCountPreview(readCfg());
      });
      chapSel.addEventListener('change', () => updateCountPreview(readCfg()));
      $('#f-difficulty').addEventListener('change', () => updateCountPreview(readCfg()));
      const typeSel = $('#f-type');
      if (typeSel) typeSel.addEventListener('change', () => updateCountPreview(readCfg()));

      $('#p-form').addEventListener('submit', async e => {
        e.preventDefault();
        const startBtn = $('#p-start');
        const cfg = readCfg();
        startBtn.disabled = true;
        startBtn.innerHTML = icon('refresh', 15) + ' Loading questions…';
        try {
          await ensureLoaded(cfg, (done, total) => {
            startBtn.innerHTML = icon('refresh', 15) + ' Loading ' + done + '/' + total + ' years…';
          });
          let usedYear = cfg.year;
          let list = MX.Bank.filter(cfg);
          if (!list.length && cfg.chapter && cfg.exam) {
            // F3: the chapter exists but has no questions in the preselected
            // year - widen to all years instead of failing silently
            await MX.Bank.loadExamAll(cfg.exam, (done, total) => {
              startBtn.innerHTML = icon('refresh', 15) + ' Loading ' + done + '/' + total + ' years…';
            });
            list = MX.Bank.filter(Object.assign({}, cfg, { year: null }));
            if (list.length) {
              usedYear = null;
              toast('No questions for this topic in ' + cfg.year + ' - practicing all years instead.', 'info');
            }
          }
          if (!list.length) { toast('No questions match these filters.', 'error'); return; }
          const questions = MX.Bank.practiceSet(Object.assign({}, cfg, { year: usedYear, count: cfg.count, seed: 'p' + Date.now() }));
          const bits = [cfg.exam || 'All exams'];
          if (usedYear) bits.push(usedYear);
          if (cfg.subject) bits.push(cfg.subject);
          if (cfg.chapter) bits.push(MX.Bank.chapters(cfg.exam, null).find(c => c.chapter === cfg.chapter) ? MX.Bank.chapters(cfg.exam, null).find(c => c.chapter === cfg.chapter).display : cfg.chapter);
          if (cfg.difficulty) bits.push(cfg.difficulty);
          startSession(questions, { title: bits.join(' · ') });
        } finally {
          startBtn.disabled = false;
          startBtn.innerHTML = icon('play', 15) + ' Start practicing';
        }
      });
    }).catch(err => { console.error(err); toast('Could not load the question bank.', 'error'); });
  }

  if (document.body.dataset.page === 'practice') document.addEventListener('DOMContentLoaded', init);
})();
