/* Tilexam - dashboard.js
   Student dashboard: overall stats, accuracy donut, 14-day activity trend,
   subject-wise accuracy, weak chapters, mock results and recent activity. */
'use strict';

(function () {
  const { $, escapeHTML, pct, relTime, dateKeyOf, fmtClock, todayStr, store } = MX;
  const { icon, emptyState, loginPrompt, toast } = MX.UI;

  function computeStats(attempts) {
    const total = attempts.length;
    const correct = attempts.filter(a => a.correct).length;
    const wrong = total - correct;
    const bySubject = {};
    const byChapter = {};
    attempts.forEach(a => {
      const s = bySubject[a.subject] = bySubject[a.subject] || { total: 0, correct: 0 };
      s.total++; if (a.correct) s.correct++;
      const c = byChapter[a.chapter] = byChapter[a.chapter] || { total: 0, correct: 0, subject: a.subject, exam: a.exam };
      c.total++; if (a.correct) c.correct++;
    });
    return { total, correct, wrong, accuracy: pct(correct, total), bySubject, byChapter };
  }

  function last14Days(attempts) {
    const days = [];
    for (let i = 13; i >= 0; i--) {
      const d = new Date(); d.setDate(d.getDate() - i);
      const key = dateKeyOf(d.getTime());
      const dayAttempts = attempts.filter(a => dateKeyOf(a.ts) === key);
      const corr = dayAttempts.filter(a => a.correct).length;
      days.push({
        x: (d.getMonth() + 1) + '/' + d.getDate(),
        y: dayAttempts.length,
        correct: corr, wrong: dayAttempts.length - corr
      });
    }
    return days;
  }

  function render() {
    const root = $('#dash-root');
    const user = MX.Auth.user();
    if (!user) { root.innerHTML = loginPrompt('Your dashboard awaits', 'Log in to see your performance analytics, streaks, bookmarks and test history.'); return; }

    const attempts = MX.UserData.getAttempts();
    const results = MX.UserData.getResults();
    const bookmarks = MX.UserData.getBookmarks();
    const stats = computeStats(attempts);
    const streak = MX.UserData.dailyStreak();

    const firstName = user.name.split(' ')[0];
    const initial = firstName.charAt(0).toUpperCase();

    root.innerHTML =
      '<div class="dash-head">' +
      '<div class="avatar-xl">' + escapeHTML(initial) + '</div>' +
      '<div class="grow"><h1 style="font-size:1.6rem;margin-bottom:2px">Welcome back, ' + escapeHTML(firstName) + '</h1>' +
      '<p class="muted small mb-0">Member since ' + MX.fmtDate(user.createdAt) + ' · ' + stats.total + ' questions attempted</p></div>' +
      '<div class="flex" style="gap:10px;flex-wrap:wrap;align-items:center">' +
      '<div class="streak-pill">' + icon('fire', 17) + streak + '-day daily streak</div>' +
      '<button class="btn btn--ghost btn--sm" id="dash-export">' + icon('download', 15) + ' Export</button>' +
      '<button class="btn btn--ghost btn--sm" id="dash-import">' + icon('upload', 15) + ' Import</button>' +
      '</div></div>' +

      '<div class="grid-4 mt-32">' +
      '<div class="stat-card"><div class="stat-ic" style="background:var(--primary-soft);color:var(--primary)">' + icon('target', 19) + '</div><div class="stat-value">' + stats.total + '</div><div class="stat-label">Questions attempted</div></div>' +
      '<div class="stat-card"><div class="stat-ic" style="background:var(--success-soft);color:var(--success)">' + icon('check', 19) + '</div><div class="stat-value" style="color:var(--success)">' + stats.correct + '</div><div class="stat-label">Correct answers</div></div>' +
      '<div class="stat-card"><div class="stat-ic" style="background:var(--danger-soft);color:var(--danger)">' + icon('x', 19) + '</div><div class="stat-value" style="color:var(--danger)">' + stats.wrong + '</div><div class="stat-label">Wrong answers</div></div>' +
      '<div class="stat-card"><div class="stat-ic" style="background:var(--accent-soft);color:#B47700">' + icon('star', 19) + '</div><div class="stat-value">' + bookmarks.length + '</div><div class="stat-label">Bookmarked questions</div></div>' +
      '</div>' +

      '<div class="grid-2 mt-24" style="align-items:stretch">' +
      '<div class="chart-card"><h3>Accuracy</h3><p class="chart-sub">Correct vs wrong across all practice modes</p>' +
      '<div class="chart-wrap center" style="max-width:230px;margin:0 auto"><canvas id="dash-donut"></canvas></div></div>' +
      '<div class="chart-card"><h3>Practice activity</h3><p class="chart-sub">Questions attempted in the last 14 days</p>' +
      '<div class="chart-wrap"><canvas id="dash-line"></canvas></div></div>' +
      '</div>' +

      '<div class="grid-2 mt-24">' +
      '<div class="chart-card"><h3>Subject-wise accuracy</h3><p class="chart-sub">Where you are strong and where to focus</p><div id="dash-subjects"></div></div>' +
      '<div class="chart-card"><h3>Mock test history</h3><p class="chart-sub">Score percentage of your recent timed tests</p><div id="dash-mocks"></div></div>' +
      '</div>' +

      '<div class="grid-2 mt-24" style="align-items:start">' +
      '<div class="chart-card"><h3>Focus areas</h3><p class="chart-sub">Chapters below 60% accuracy (min 3 attempts)</p><div id="dash-weak"></div></div>' +
      '<div class="chart-card"><h3>Recent activity</h3><p class="chart-sub">Your latest answered questions</p><div class="table-wrap"><table class="table"><thead><tr><th>Question</th><th>Mode</th><th>Result</th><th>When</th></tr></thead><tbody id="dash-recent"></tbody></table></div></div>' +
      '</div>';

    // donut
    const donut = $('#dash-donut');
    if (donut && MX.Charts) {
      MX.Charts.donut(donut, [
        { value: stats.correct, color: '#0E9F6E' },
        { value: stats.wrong, color: '#E5484D' }
      ], { size: 210, center: { value: stats.accuracy + '%', label: 'accuracy' }, centerSize: 30 });
    }

    // line
    const line = $('#dash-line');
    if (line && MX.Charts) MX.Charts.line(line, last14Days(attempts), { height: 210 });

    // subject bars
    const subjWrap = $('#dash-subjects');
    const subjects = Object.keys(stats.bySubject).sort((a, b) => stats.bySubject[b].total - stats.bySubject[a].total);
    subjWrap.innerHTML = subjects.length ? subjects.map(s => {
      const v = stats.bySubject[s];
      const acc = pct(v.correct, v.total);
      const color = acc >= 70 ? 'var(--success)' : acc >= 45 ? 'var(--accent)' : 'var(--danger)';
      return '<div class="hbar-row"><div class="hbar-top"><span class="hb-label">' + escapeHTML(s) + '</span><span class="hb-val">' + v.correct + '/' + v.total + ' · ' + acc + '%</span></div>' +
        '<div class="hbar"><i style="width:' + acc + '%;background:' + color + '"></i></div></div>';
    }).join('') : '<p class="muted small">Attempt some questions to see subject-wise accuracy.</p>';

    // mock history
    const mockWrap = $('#dash-mocks');
    const recentTests = results.slice(-8).reverse();
    mockWrap.innerHTML = recentTests.length ? recentTests.map(r => {
      const p = pct(r.score, r.maxScore);
      const color = p >= 70 ? 'var(--success)' : p >= 45 ? 'var(--accent)' : 'var(--danger)';
      return '<div class="hbar-row"><div class="hbar-top"><span class="hb-label">' + escapeHTML(r.title) + '</span><span class="hb-val">' + r.score + '/' + r.maxScore + ' · ' + p + '%</span></div>' +
        '<div class="hbar"><i style="width:' + p + '%;background:' + color + '"></i></div></div>';
    }).join('') + (MX.Auth.isLoggedIn() ? '<a class="btn btn--soft btn--sm mt-8" href="mock-tests.html">Take a mock test</a>' : '') :
      '<p class="muted small">Take timed mock tests to build exam temperament. Your scores will appear here.</p>';

    // weak chapters
    const weak = Object.keys(stats.byChapter)
      .map(c => Object.assign({ chapter: c }, stats.byChapter[c]))
      .filter(c => c.total >= 3 && pct(c.correct, c.total) < 60)
      .sort((a, b) => (a.correct / a.total) - (b.correct / b.total))
      .slice(0, 6);
    $('#dash-weak').innerHTML = weak.length ? weak.map(w =>
      '<div class="review-item"><span class="ri-status ri-status--bad">' + icon('flag', 14) + '</span>' +
      '<span class="ri-text">' + escapeHTML(MX.prettifySlug(w.chapter)) + '<br><span class="muted small">' + escapeHTML(w.subject) + ' · ' + pct(w.correct, w.total) + '% accuracy</span></span>' +
      '<a class="btn btn--soft btn--sm" href="practice.html?exam=' + encodeURIComponent(w.exam) + '&subject=' + encodeURIComponent(w.subject) + '&chapter=' + encodeURIComponent(w.chapter) + '">Practice</a></div>'
    ).join('') : '<p class="muted small">' + (stats.total ? 'No weak areas right now — keep practicing to keep this list empty.' : 'Attempt at least a few questions to unlock focus areas.') + '</p>';

    // F-6: one click turns the flagged chapters into a targeted 10-question drill
    if (weak.length) {
      const weakChapters = new Set(weak.map(w => w.chapter));
      const uids = [];
      const pick = list => list.forEach(a => {
        if (uids.length >= 10 || !weakChapters.has(a.chapter) || uids.indexOf(a.uid) !== -1) return;
        uids.push(a.uid);
      });
      pick(attempts.filter(a => !a.correct).reverse()); // mistakes first
      pick(attempts.slice().reverse());                 // then anything in a weak chapter
      if (uids.length) {
        const cta = document.createElement('a');
        cta.className = 'btn btn--primary btn--sm mt-8';
        cta.href = 'practice.html?mode=weakset';
        cta.innerHTML = icon('zap', 15) + ' Practice my weak spots (' + uids.length + ' Qs)';
        cta.addEventListener('click', () => store.set('mx_weakset', uids));
        $('#dash-weak').appendChild(cta);
      }
    }

    // recent activity
    const recent = attempts.slice(-8).reverse();
    $('#dash-recent').innerHTML = recent.length ? recent.map(a => {
      const q = MX.Bank.get(a.uid);
      // C8: renderPlain typesets LaTeX in snippets instead of showing raw \frac
      const raw = q ? q.text.replace(/\s+/g, ' ').trim() : '';
      const snippet = raw.slice(0, 60);
      const label = q
        ? (window.MX.Math && MX.Math.renderPlain ? MX.Math.renderPlain(snippet) : escapeHTML(snippet)) + (raw.length > 60 ? '…' : '')
        : escapeHTML(a.subject);
      return '<tr><td class="t-strong">' + label + '</td><td>' + escapeHTML(a.mode || 'practice') + '</td>' +
        '<td>' + (a.correct ? '<span class="badge badge--success">Correct</span>' : '<span class="badge badge--danger">Wrong</span>') + '</td>' +
        '<td class="muted small">' + relTime(a.ts) + '</td></tr>';
    }).join('') : '<tr><td colspan="4" class="muted center" style="padding:22px">No activity yet. <a href="practice.html">Start practicing</a>.</td></tr>';

    // T3/F-3: local data deserves an exit door
    const exportBtn = $('#dash-export');
    if (exportBtn) exportBtn.addEventListener('click', () => {
      const data = MX.UserData.exportAll();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'tilexam-progress-' + todayStr() + '.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      toast('Progress exported. Keep the file safe - it restores your data in any browser.', 'success');
    });
    const importBtn = $('#dash-import');
    if (importBtn) importBtn.addEventListener('click', () => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'application/json,.json';
      input.addEventListener('change', async () => {
        const file = input.files && input.files[0];
        if (!file) return;
        try {
          const text = await file.text();
          const n = MX.UserData.importAll(JSON.parse(text));
          toast('Imported ' + n + ' entr' + (n === 1 ? 'y' : 'ies') + '. Your dashboard is up to date.', 'success');
          render();
        } catch (err) {
          toast(err && err.message ? err.message : 'Import failed - is this a Tilexam export file?', 'error');
        }
      });
      input.click();
    });
  }

  function init() {
    Promise.all([MX.Bank.ready, MX.Auth.ready]).then(render).catch(console.error);
    if (MX.Auth) MX.Auth.onChange(() => { if (document.body.dataset.page === 'dashboard') render(); });
  }

  if (document.body.dataset.page === 'dashboard') document.addEventListener('DOMContentLoaded', init);
})();
