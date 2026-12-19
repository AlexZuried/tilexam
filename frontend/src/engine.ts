/* Tilexam - engine.js
   PracticeSession: interactive MCQ engine with instant verification,
   explanations, score tracking, keyboard shortcuts and a session summary.
   Supports mcq, mcqm (multi-correct), integer (numeric) and self-assessed types. */
'use strict';

(function () {
  const { $, $$, escapeHTML, fmtClock, pct, store } = MX;
  const { icon, toast, questionHeadHTML, explanationHTML, bookmarkBtn } = MX.UI;

  const TYPE_LABEL = { mcq: 'MCQ', mcqm: 'Multi-correct', integer: 'Numerical', subjective: 'Subjective', 'fill-blanks': 'Fill blanks', 't/f': 'True or False' };

  class PracticeSession {
    // Type-only field declarations keep the existing JavaScript-style constructor
    // intact while giving TypeScript the class shape (declare emits no JS fields).
    declare questions: any[];
    declare mode: string;
    declare title: string;
    declare subtitle: string;
    declare record: boolean;
    declare sessionId: string | null;
    declare _unloadHandler: ((event: any) => void) | null;
    declare _keyHandler: ((event: KeyboardEvent) => void) | null;
    declare idx: number;
    declare startedAt: number;
    declare results: Map<string, any>;
    declare finished: boolean;
    declare _timerInt: ReturnType<typeof setInterval> | null;
    declare el: HTMLElement;

    /**
     * @param {object} cfg
     * @param {Array}  cfg.questions  flat normalized question objects
     * @param {string} cfg.mode       practice | daily | bookmarks | paper
     * @param {string} cfg.title
     * @param {string} cfg.subtitle
     * @param {bool}   cfg.record     record attempts to the logged-in user (default true)
     * @param {string} [cfg.sessionId] when set, the session survives a refresh (F1)
     */
    constructor(cfg) {
      this.questions = cfg.questions || [];
      this.mode = cfg.mode || 'practice';
      this.title = cfg.title || 'Practice session';
      this.subtitle = cfg.subtitle || '';
      this.record = cfg.record !== false;
      // F1: when set, the session survives a refresh (practice/daily/bookmarks/paper)
      this.sessionId = cfg.sessionId || null;
      this._unloadHandler = null;
      this.idx = 0;
      this.startedAt = Date.now();
      this.results = new Map(); // uid -> {status:'correct'|'wrong'|'skipped', picked:[]}
      this.finished = false;
      this._timerInt = null;
    }

    mount(container) {
      this.el = container;
      container.classList.add('session');
      // F1: restore a saved session before the first paint so scorebar, dots
      // and answered states come back exactly as the student left them
      this._restoreSession();
      this._render();
      this._startClock();
      this._bindKeys();
      this._bindUnload();
    }

    destroy() {
      this._stopClock();
      this._unbindKeys();
      this._unbindUnload();
      if (this.el) this.el.innerHTML = '';
    }

    /* ---------- session persistence (F1) ----------
       Mocks already resume (mx_mockstate_* in mock.js); practice, daily and
       bookmark-revision sessions kept nothing - a refresh at Q48/100 erased
       everything. State is keyed by sessionId and validated against the exact
       question list, so a different set never resumes stale answers. */
    _sessionKey() { return this.sessionId ? 'mx_practicestate_' + this.sessionId : null; }

    _saveSession() {
      const key = this._sessionKey();
      if (!key || this.finished || !this.questions.length) return;
      store.set(key, {
        v: 1, mode: this.mode, title: this.title,
        uids: this.questions.map(q => q.uid),
        idx: this.idx,
        elapsed: Date.now() - this.startedAt,
        results: Array.from(this.results.entries()),
        savedAt: Date.now()
      });
    }

    _restoreSession() {
      const key = this._sessionKey();
      if (!key) return;
      const saved = store.get(key, null);
      if (!saved || saved.v !== 1 || !Array.isArray(saved.uids)) return;
      if (Date.now() - (saved.savedAt || 0) > 30 * 24 * 3600 * 1000) { store.remove(key); return; }
      if (saved.uids.length !== this.questions.length) return;
      for (let i = 0; i < saved.uids.length; i++) if (saved.uids[i] !== this.questions[i].uid) return;
      this.results = new Map(saved.results || []);
      this.idx = MX.clamp(saved.idx || 0, 0, this.questions.length - 1);
      if (typeof saved.elapsed === 'number' && saved.elapsed >= 0) this.startedAt = Date.now() - saved.elapsed;
    }

    _clearSession() {
      const key = this._sessionKey();
      if (key) store.remove(key);
    }

    _bindUnload() {
      if (!this._sessionKey()) return;
      this._unloadHandler = e => {
        this._saveSession();
        if (this.finished) return;
        e.preventDefault(); e.returnValue = '';
      };
      window.addEventListener('beforeunload', this._unloadHandler);
      window.addEventListener('pagehide', this._unloadHandler);
    }
    _unbindUnload() {
      if (!this._unloadHandler) return;
      window.removeEventListener('beforeunload', this._unloadHandler);
      window.removeEventListener('pagehide', this._unloadHandler);
      this._unloadHandler = null;
    }

    /* ---------- data helpers ---------- */
    get current() { return this.questions[this.idx]; }
    get answeredCount() { return this.results.size; }
    get correctCount() {
      let n = 0; this.results.forEach(r => { if (r.status === 'correct') n++; }); return n;
    }
    get score() {
      let s = 0;
      this.results.forEach((r, uid) => {
        const q = MX.Bank.get(uid) || this.questions.find(x => x.uid === uid);
        if (!q) return;
        if (r.status === 'correct') s += q.marks[0];
        else if (r.status === 'wrong') s += q.marks[1];
      });
      return Math.round(s * 100) / 100;
    }
    get maxScore() { return this.questions.reduce((a, q) => a + q.marks[0], 0); }

    /* ---------- rendering ---------- */
    _render() {
      this.el.innerHTML =
        '<div class="scorebar"><div class="scorebar-top">' +
        '<div class="scorebar-title">' + icon('target', 18) + '<span>' + escapeHTML(this.title) + '</span></div>' +
        '<div class="score-chips">' +
        '<span class="score-chip">Answered <b id="sb-answered">0</b>/' + this.questions.length + '</span>' +
        '<span class="score-chip score-chip--ok">Correct <b id="sb-correct">0</b></span>' +
        '<span class="score-chip score-chip--bad">Wrong <b id="sb-wrong">0</b></span>' +
        '<span class="score-chip">Score <b id="sb-score">0</b></span>' +
        '<span class="score-chip score-chip--time">' + icon('clock', 14) + ' <b id="sb-time">00:00</b></span>' +
        '</div></div><div class="progress"><i id="sb-progress"></i></div></div>' +
        '<div id="q-area"></div>' +
        '<div class="q-footer">' +
        '<button class="btn btn--ghost" id="btn-prev">' + icon('arrowLeft', 16) + ' Previous</button>' +
        '<div class="q-dots" id="q-dots" role="group" aria-label="Question navigation"></div>' +
        '<div class="flex">' +
        '<button class="btn btn--primary" id="btn-next">Next ' + icon('arrowRight', 16) + '</button>' +
        '<button class="btn btn--soft" id="btn-finish">Finish</button></div></div>';

      $('#btn-prev', this.el).addEventListener('click', () => this.prev());
      $('#btn-next', this.el).addEventListener('click', () => this.next());
      $('#btn-finish', this.el).addEventListener('click', () => this.finish());
      this._renderQuestion();
      this._updateScorebar();
    }

    _renderQuestion() {
      const q = this.current;
      const area = $('#q-area', this.el);
      if (!q) return;
      const res = this.results.get(q.uid);

      area.innerHTML = '<div class="q-card" data-uid="' + escapeHTML(q.uid) + '" tabindex="-1" role="group" aria-label="Question ' + (this.idx + 1) + ' of ' + this.questions.length + '">' +
        questionHeadHTML(q, { index: this.idx, total: this.questions.length }) +
        '<div class="q-input-area"></div>' +
        '<div class="explain hidden" id="explain"></div></div>';
      const qActions = area.querySelector('.q-actions');
      qActions.appendChild(bookmarkBtn(q.uid));
      qActions.appendChild(MX.UI.reportBtn(q.uid, q)); // F-5

      const inputArea = area.querySelector('.q-input-area');
      if (q.type === 'mcqm') this._renderMulti(inputArea, q, res);
      else if (q.type === 'integer') this._renderInteger(inputArea, q, res);
      else if ((q.type === 'subjective' || q.type === 'fill-blanks') && !q.options.length) this._renderSelfAssess(inputArea, q, res);
      else this._renderMCQ(inputArea, q, res); // mcq / t-f / fallback

      // A resumed answered question must retain its feedback as well as its
      // score; otherwise the card looks answered but the solution is blank.
      if (res && (q.hasAnswer || q.solutionText)) this._showExplain(q, res.picked);
      this._renderDots();
      this._updateScorebar();
      const prev = $('#btn-prev', this.el), next = $('#btn-next', this.el);
      if (prev) prev.disabled = this.idx === 0;
      if (next) next.disabled = this.idx === this.questions.length - 1;
      this._saveSession();
    }

    _renderMCQ(container, q, res) {
      const answered = !!res;
      container.innerHTML = '<div class="options">' + q.options.map((o, i) =>
        '<button class="opt" data-label="' + escapeHTML(o.label) + '" type="button" aria-pressed="false">' +
        '<span class="opt-label">' + escapeHTML(o.label) + '</span>' +
        '<span class="opt-text">' + MX.UI.mrender(o.text) + '</span>' +
        '<span class="opt-state">' + icon('check', 18) + '</span></button>'
      ).join('') + '</div>' +
      (answered ? '' :
        '<div class="check-row mt-16"><button class="btn btn--primary" id="mcq-check" type="button" disabled>' + icon('check', 16) + ' Check answer</button>' +
        '<span class="hint check-hint" style="margin:0">Pick an option, then check.</span></div>');

      const btns = Array.from(container.querySelectorAll('.opt'));
      const checkBtn = container.querySelector('#mcq-check');
      const select = label => {
        if (this.results.get(q.uid)) return;
        btns.forEach(b => {
          const on = b.dataset.label === label;
          b.classList.toggle('is-selected', on);
          b.setAttribute('aria-pressed', on);
        });
        if (checkBtn) checkBtn.disabled = false;
      };
      btns.forEach(btn => btn.addEventListener('click', () => {
        if (!q.hasAnswer) { this._selfAssess(q, [btn.dataset.label]); return; }
        select(btn.dataset.label);
      }));
      if (checkBtn) checkBtn.addEventListener('click', () => {
        if (this.results.get(q.uid)) return;
        const picked = btns.filter(b => b.classList.contains('is-selected')).map(b => b.dataset.label);
        if (!picked.length) { toast('Select an option first.', 'info'); return; }
        this._grade(q, picked);
      });
      if (res) this._paintAnswered(q, res);
    }

    _renderMulti(container, q, res) {
      container.innerHTML = '<div class="options">' + q.options.map(o =>
        '<button class="opt" data-label="' + escapeHTML(o.label) + '" type="button" aria-pressed="false">' +
        '<span class="opt-label">' + escapeHTML(o.label) + '</span>' +
        '<span class="opt-text">' + MX.UI.mrender(o.text) + '</span>' +
        '<span class="opt-state">' + icon('check', 18) + '</span></button>'
      ).join('') + '</div>' +
      '<div class="mt-16"><button class="btn btn--primary btn--sm" id="multi-check" type="button">Check answer</button>' +
      '<span class="hint check-hint" style="display:inline-block;margin-left:10px">Select all correct options, then check.</span></div>';

      const btns = container.querySelectorAll('.opt');
      btns.forEach(b => b.addEventListener('click', () => {
        if (this.results.get(q.uid)) return;
        b.classList.toggle('is-selected');
        b.setAttribute('aria-pressed', b.classList.contains('is-selected'));
      }));
      container.querySelector('#multi-check').addEventListener('click', () => {
        if (this.results.get(q.uid)) return;
        const picked = Array.from(btns).filter(b => b.classList.contains('is-selected')).map(b => b.dataset.label);
        if (!picked.length) { toast('Select at least one option.', 'info'); return; }
        if (!q.hasAnswer) { this._selfAssess(q, picked); return; }
        this._grade(q, picked);
      });
      if (res) { this._paintAnswered(q, res); }
    }

    _renderInteger(container, q, res) {
      container.innerHTML =
        '<div class="flex mt-16" style="gap:10px">' +
        '<input class="input" id="int-input" type="text" inputmode="decimal" placeholder="Enter your answer (number)" style="max-width:320px"' +
        (res ? ' disabled' : '') + '>' +
        '<button class="btn btn--primary btn--sm" id="int-check" type="button"' + (res ? ' disabled' : '') + '>Check</button></div>';
      const check = () => {
        if (this.results.get(q.uid)) return;
        const val = container.querySelector('#int-input').value.trim();
        if (val === '') { toast('Type your answer first.', 'info'); return; }
        if (!q.hasAnswer) { this._selfAssess(q, [val]); return; }
        // compare against every number mentioned in the official answer text
        const ansText = (q.correctLabels.length ? q.correctLabels.join(', ') : q.answerText) || '';
        const targets = (ansText.match(/-?\d+(?:\.\d+)?/g) || []).map(Number);
        const given = parseFloat(val);
        const correct = !isNaN(given) && targets.some(t => Math.abs(t - given) < 1e-6);
        this._grade(q, [val], correct);
      };
      container.querySelector('#int-check').addEventListener('click', check);
      container.querySelector('#int-input').addEventListener('keydown', e => { if (e.key === 'Enter') check(); });
      if (res) this._paintAnswered(q, res);
    }

    _renderSelfAssess(container, q, res) {
      container.innerHTML =
        '<div class="mt-16 flex" style="gap:10px;flex-wrap:wrap">' +
        (res ? '' : '<button class="btn btn--soft btn--sm" id="sa-show" type="button">Show solution</button>') + '</div>' +
        '<div id="sa-verdict" class="mt-16' + (res ? '' : ' hidden') + '">' +
        (res ? '<p class="small" style="margin:0 0 10px"><b>Your call:</b> ' + escapeHTML(res.status) + '</p>' : '') +
        '</div>';
      const show = container.querySelector('#sa-show');
      if (show) show.addEventListener('click', () => {
        this._showExplain(q, []);
        const verdict = container.querySelector('#sa-verdict');
        verdict.classList.remove('hidden');
        verdict.innerHTML = '<p class="small" style="margin:0 0 10px">Were you right?</p>' +
          '<button class="btn btn--success btn--sm" id="sa-yes">I got it right</button> ' +
          '<button class="btn btn--danger btn--sm" id="sa-no" style="margin-left:8px">I got it wrong</button>';
        verdict.querySelector('#sa-yes').addEventListener('click', () => this._grade(q, ['self'], true));
        verdict.querySelector('#sa-no').addEventListener('click', () => this._grade(q, ['self'], false));
      });
    }

    _answerMCQ(q, label) { this._grade(q, [label]); }
    /* _answerMCQ kept for compatibility - MCQs now grade through the
       explicit Check answer button (see _renderMCQ). */

    /* Questions whose official key is not machine-readable: reveal the solution
       and let the student self-assess honestly. */
    _selfAssess(q, picked) {
      this._paintAnswered(q, { picked });
      this._showExplain(q, picked);
      const ex = this.el.querySelector('#explain');
      if (!ex || this.results.get(q.uid)) return;
      const verdict = document.createElement('div');
      verdict.className = 'mt-16';
      verdict.style.cssText = 'display:flex;gap:10px;align-items:center;flex-wrap:wrap';
      verdict.innerHTML =
        '<span class="small" style="font-weight:600;color:var(--muted)">Official key unavailable - were you right?</span>' +
        '<button class="btn btn--success btn--sm" type="button">I got it right</button>' +
        '<button class="btn btn--danger btn--sm" type="button" style="margin-left:0">I got it wrong</button>';
      const [yes, no] = verdict.querySelectorAll('button');
      yes.addEventListener('click', () => { this._grade(q, picked, true); verdict.remove(); });
      no.addEventListener('click', () => { this._grade(q, picked, false); verdict.remove(); });
      ex.appendChild(verdict);
      this._renderDots();
    }

    _grade(q, picked, forceStatus) {
      let status;
      if (typeof forceStatus === 'boolean') status = forceStatus ? 'correct' : 'wrong';
      else if (q.type === 'mcqm') {
        const correct = q.correctLabels.slice().sort().join('|');
        status = picked.slice().sort().join('|') === correct ? 'correct' : 'wrong';
      } else if (q.type === 'integer') {
        status = forceStatus != null ? (forceStatus ? 'correct' : 'wrong') : 'wrong';
      } else {
        status = q.correctLabels.includes(picked[0]) ? 'correct' : 'wrong';
      }
      this.results.set(q.uid, { status, picked });
      if (this.record && MX.Auth.isLoggedIn()) {
        MX.UserData.addAttempt({
          uid: q.uid, exam: q.exam, subject: q.subject, chapter: q.chapter,
          correct: status === 'correct' ? 1 : 0, mode: this.mode
        });
      } else if (this.mode === 'daily' && MX.UserData.recordLocalDaily) {
        MX.UserData.recordLocalDaily(); // F5: guests keep a real local streak
      }
      this._paintAnswered(q, this.results.get(q.uid));
      this._showExplain(q, picked);
      this._updateScorebar();
      this._renderDots();
      this._saveSession();
    }

    _paintAnswered(q, res) {
      const card = this.el.querySelector<HTMLElement>('.q-card[data-uid="' + CSS.escape(q.uid) + '"]');
      if (!card) return;
      card.querySelectorAll<HTMLButtonElement>('.opt').forEach(btn => {
        const label = btn.dataset.label;
        const isCorrectOpt = q.correctLabels.includes(label);
        const isPicked = res.picked.includes(label);
        btn.disabled = true;
        btn.classList.remove('is-selected');
        if (isCorrectOpt && q.hasAnswer) btn.classList.add('is-correct');
        if (isPicked && !isCorrectOpt && q.hasAnswer) btn.classList.add('is-wrong');
        if (isPicked && !q.hasAnswer) btn.classList.add('is-selected');
      });
      const intIn = card.querySelector<HTMLInputElement>('#int-input');
      if (intIn) intIn.disabled = true;
      const intChk = card.querySelector<HTMLButtonElement>('#int-check');
      if (intChk) { intChk.disabled = true; }
      const mcqChk = card.querySelector<HTMLButtonElement>('#mcq-check');
      if (mcqChk) { mcqChk.disabled = true; mcqChk.innerHTML = 'Checked'; }
      const multiChk = card.querySelector<HTMLButtonElement>('#multi-check');
      if (multiChk) { multiChk.disabled = true; multiChk.innerHTML = 'Checked'; }
      const hint = card.querySelector('.check-hint');
      if (hint) hint.textContent = '';
    }

    _showExplain(q, picked) {
      const ex = this.el.querySelector('#explain');
      if (!ex) return;
      ex.innerHTML = '<div class="explain-title">' + icon('info', 17) + ' Solution</div>' +
        explanationHTML(q, picked && picked.length && picked[0] !== 'self' ? picked : null);
      ex.classList.remove('hidden');
    }

    /* ---------- navigation ---------- */
    next() { if (this.idx < this.questions.length - 1) { this.idx++; this._renderQuestion(); this._scrollTop(); } }
    prev() { if (this.idx > 0) { this.idx--; this._renderQuestion(); this._scrollTop(); } }
    jump(i) { this.idx = MX.clamp(i, 0, this.questions.length - 1); this._renderQuestion(); this._scrollTop(); }
    scrollToQuestion() { this._scrollTop(); }
    _scrollTop() {
      const header = document.querySelector('.site-header');
      const offset = (header ? header.getBoundingClientRect().height : 0) + 12;
      // Measure the non-sticky session container. A stuck scorebar reports its
      // viewport position, which would preserve the old mid-question scroll.
      const top = Math.max(0, this.el.getBoundingClientRect().top + window.scrollY - offset);
      const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      window.scrollTo({ top, behavior: reduce ? 'auto' : 'smooth' });
      const card = this.el.querySelector<HTMLElement>('.q-card');
      if (card) card.focus({ preventScroll: true });
    }

    _renderDots() {
      const wrap = $('#q-dots', this.el);
      if (!wrap) return;
      const n = this.questions.length;
      const dot = i => {
        const r = this.results.get(this.questions[i].uid);
        let cls = 'q-dot';
        if (i === this.idx) cls += ' q-dot--current';
        if (r) cls += r.status === 'correct' ? ' q-dot--done' : ' q-dot--wrong';
        return '<button class="' + cls + '" data-i="' + i + '" aria-label="Go to question ' + (i + 1) + '"' +
          (i === this.idx ? ' aria-current="step"' : '') + '>' + (i + 1) + '</button>';
      };
      if (n <= 30) {
        wrap.innerHTML = this.questions.map((_, i) => dot(i)).join('');
      } else {
        // C3: a 75-question paper used to lose palette navigation entirely.
        // Window it like the pyq pagination: edges plus the current window.
        const nums = new Set([0, 1, n - 2, n - 1, this.idx - 1, this.idx, this.idx + 1]);
        const ordered = Array.from(nums).filter(i => i >= 0 && i < n).sort((a, b) => a - b);
        let html = '', last = -2;
        ordered.forEach(i => {
          if (i - last > 1) html += '<span class="q-dot-gap" aria-hidden="true">\u2026</span>';
          html += dot(i);
          last = i;
        });
        wrap.innerHTML = html;
      }
      wrap.querySelectorAll('.q-dot').forEach(d => d.addEventListener('click', () => this.jump(parseInt(d.dataset.i, 10))));
    }

    _updateScorebar() {
      const answered = this.answeredCount, correct = this.correctCount;
      const wrong = answered - correct;
      const a = $('#sb-answered', this.el), c = $('#sb-correct', this.el), w = $('#sb-wrong', this.el), p = $('#sb-progress', this.el), s = $('#sb-score', this.el);
      if (a) a.textContent = answered;
      if (c) c.textContent = correct;
      if (w) w.textContent = wrong;
      if (s) s.textContent = this.score; // C4: live score with negative marking
      if (p) p.style.width = pct(answered, this.questions.length) + '%';
    }

    _startClock() {
      this._stopClock();
      this._timerInt = setInterval(() => {
        const t = $('#sb-time', this.el);
        if (t) t.textContent = fmtClock((Date.now() - this.startedAt) / 1000);
      }, 1000);
    }
    _stopClock() { if (this._timerInt) { clearInterval(this._timerInt); this._timerInt = null; } }

    _bindKeys() {
      this._keyHandler = e => {
        if (this.finished) return;
        const target = e.target as HTMLElement | null;
        const tag = (target?.tagName || '').toLowerCase();
        if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return;
        const q = this.current;
        if (!q) return;
        const keyMap = { '1': 'A', '2': 'B', '3': 'C', '4': 'D', a: 'A', b: 'B', c: 'C', d: 'D' };
        const k = e.key.toLowerCase();
        if (keyMap[k] && !this.results.get(q.uid)) {
          const btn = this.el.querySelector<HTMLButtonElement>('.q-card .opt[data-label="' + keyMap[k] + '"]');
          if (btn && !btn.disabled) { btn.click(); return; }
          e.preventDefault();
        }
        if (e.key === 'Enter' && !this.results.get(q.uid)) {
          const chk = this.el.querySelector<HTMLButtonElement>('#mcq-check') || this.el.querySelector<HTMLButtonElement>('#multi-check');
          if (chk && !chk.disabled) { e.preventDefault(); chk.click(); return; }
        }
        if (e.key === 'ArrowRight') this.next();
        if (e.key === 'ArrowLeft') this.prev();
      };
      document.addEventListener('keydown', this._keyHandler);
    }
    _unbindKeys() { if (this._keyHandler) document.removeEventListener('keydown', this._keyHandler); }

    /* ---------- finish ---------- */
    finish() {
      const unanswered = this.questions.length - this.answeredCount;
      const doFinish = () => {
        this.finished = true;
        this._stopClock();
        this._unbindKeys();
        this._unbindUnload();
        this._clearSession();
        // record skips
        this.questions.forEach(q => {
          if (!this.results.has(q.uid)) this.results.set(q.uid, { status: 'skipped', picked: [] });
        });
        this._renderSummary();
      };
      if (unanswered > 0) {
        MX.UI.confirmModal('Finish session?',
          '<p>' + unanswered + ' question' + (unanswered === 1 ? ' is' : 's are') + ' still unanswered. They will be marked as skipped.</p>',
          'Finish & see summary').then(ok => { if (ok) doFinish(); });
      } else doFinish();
    }

    _renderSummary() {
      let correct = 0, wrong = 0, skipped = 0;
      this.results.forEach(r => {
        if (r.status === 'correct') correct++;
        else if (r.status === 'wrong') wrong++;
        else skipped++;
      });
      const attempted = correct + wrong;
      const accuracy = pct(correct, attempted);
      const timeTaken = fmtClock((Date.now() - this.startedAt) / 1000);
      const score = this.score, max = this.maxScore;

      const list = this.questions.map((q, i) => {
        const r = this.results.get(q.uid) || { status: 'skipped' };
        const ic = r.status === 'correct' ? '<span class="ri-status ri-status--ok">' + icon('check', 15) + '</span>'
          : r.status === 'wrong' ? '<span class="ri-status ri-status--bad">' + icon('x', 15) + '</span>'
            : '<span class="ri-status ri-status--skip">–</span>';
        const ansTxt = q.hasAnswer
          ? (q.correctLabels.join(', ') || ((q.answerText.match(/-?\d+(?:\.\d+)?/g) || [q.answerText]).join(', ')))
          : '—';
        return '<div class="review-item">' + ic +
          '<span class="ri-text">Q' + (i + 1) + '. ' + (window.MX.Math ? MX.Math.renderPlain(q.text.replace(/\s+/g, ' ').slice(0, 90)) : escapeHTML(q.text.replace(/\s+/g, ' ').slice(0, 90))) + (q.text.length > 90 ? '…' : '') + '</span>' +
          '<span class="ri-ans">Ans: ' + (window.MX.Math ? MX.Math.renderPlain(ansTxt) : escapeHTML(ansTxt)) + '</span></div>';
      }).join('');

      this.el.innerHTML =
        '<div class="panel summary-panel">' +
        '<div class="flex between" style="margin-bottom:18px;flex-wrap:wrap">' +
        '<div><h3 style="margin:0">Session complete</h3><p class="muted small mb-0">' + escapeHTML(this.title) + ' · ' + this.questions.length + ' questions · ' + timeTaken + '</p></div>' +
        '<div class="flex">' +
        (wrong ? '<button class="btn btn--primary btn--sm" id="sum-wrong">' + icon('target', 15) + ' Retry wrong (' + wrong + ')</button>' : '') +
        '<button class="btn btn--ghost btn--sm" id="sum-retry">' + icon('refresh', 15) + ' Retry set</button>' +
        '<button class="btn btn--soft btn--sm" id="sum-new">New practice</button></div></div>' +
        '<div class="grid-4">' +
        '<div class="stat-card"><div class="stat-value">' + score + '<span class="muted" style="font-size:1rem"> / ' + max + '</span></div><div class="stat-label">Score (with negative marking)</div></div>' +
        '<div class="stat-card"><div class="stat-value" style="color:var(--success)">' + correct + '</div><div class="stat-label">Correct</div></div>' +
        '<div class="stat-card"><div class="stat-value" style="color:var(--danger)">' + wrong + '</div><div class="stat-label">Wrong</div></div>' +
        '<div class="stat-card"><div class="stat-value">' + accuracy + '%</div><div class="stat-label">Accuracy (' + attempted + ' attempted)</div></div>' +
        '</div>' +
        (skipped ? '<p class="small muted mt-16">' + skipped + ' skipped</p>' : '') +
        (!MX.Auth.isLoggedIn() ? '<p class="small muted mt-16">Log in to save attempts to your dashboard and track progress over time.</p>' : '') +
        '<h4 class="mt-24" style="margin-bottom:12px">Review</h4><div class="review-list">' + list + '</div></div>';

      const wrongBtn = $('#sum-wrong', this.el);
      if (wrongBtn) wrongBtn.addEventListener('click', () => {
        // F-2: close the practice loop on the mistakes themselves
        const qs = this.questions.filter(q => {
          const r = this.results.get(q.uid);
          return r && r.status === 'wrong';
        });
        if (!qs.length) return;
        this._clearSession();
        this.destroy();
        const s = new PracticeSession({ mode: this.mode, title: this.title + ' \u00b7 wrong answers', record: this.record, questions: qs });
        s.mount(this.el);
      });
      $('#sum-retry', this.el).addEventListener('click', () => {
        const qs = this.questions.slice();
        this._clearSession();
        this.destroy();
        const s = new PracticeSession(Object.assign({}, this._cfg(), { questions: qs }));
        s.mount(this.el);
      });
      $('#sum-new', this.el).addEventListener('click', () => { window.location.href = this.mode === 'daily' ? 'exams.html' : 'practice.html'; });
    }

    _cfg() { return { mode: this.mode, title: this.title, subtitle: this.subtitle, record: this.record, sessionId: this.sessionId }; }
  }

  window.MX = window.MX || {};
  window.MX.PracticeSession = PracticeSession;
})();
