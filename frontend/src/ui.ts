/* Tilexam - ui.js
   UI kit: icons, theme, nav, toasts, modals, shared question renderers,
   scroll reveal. Depends on utils.js, auth.js (optional data.js). */
'use strict';

(function () {
  const { $, $$, escapeHTML, store } = MX;

  /* ---------- Icons (24x24 stroke, inline SVG) ---------- */
  const ICONS = {
    check: '<polyline points="20 6 9 17 4 12"/>',
    x: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
    star: '<path d="M12 2l3.09 6.26L22 9.27l-5 4.87L18.18 22 12 18.56 5.82 22 7 14.14 2 9.27l6.91-1.01z"/>',
    clock: '<circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/>',
    user: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
    users: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42 1.42"/>',
    moon: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>',
    menu: '<line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/>',
    search: '<circle cx="11" cy="11" r="7"/><line x1="21" y1="11" x2="16.65" y2="16.65"/>',
    trash: '<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 0 2 2v2"/>',
    edit: '<path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4z"/>',
    plus: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
    eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>',
    eyeOff: '<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24a9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/>',
    arrowRight: '<line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/>',
    arrowLeft: '<line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>',
    dashboard: '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
    bookmark: '<path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>',
    refresh: '<polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>',
    play: '<polygon points="6 3 20 12 6 21 6 3"/>',
    flag: '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/>',
    chart: '<line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/>',
    trophy: '<path d="M8 21h8"/><path d="M12 17v4"/><path d="M7 4h10v4a5 5 0 0 1-10 0z"/><path d="M17 5h3a2 2 0 0 1-2 4"/><path d="M7 5H4a2 2 0 0 0 2 4"/>',
    target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
    zap: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
    book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>',
    briefcase: '<rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 7V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2"/>',
    bank: '<path d="M3 22h18"/><path d="M6 22V11"/><path d="M10 22V11"/><path d="M14 22V11"/><path d="M18 22V11"/><path d="M12 2L3 7h18z"/>',
    train: '<rect x="4" y="3" width="16" height="14" rx="3"/><path d="M4 11h16"/><circle cx="9" cy="14" r="0.7"/><circle cx="15" cy="14" r="0.7"/><path d="M8 21l2-4"/><path d="M16 21l-2-4"/>',
    landmark: '<line x1="3" y1="22" x2="21" y2="22"/><line x1="6" y1="18" x2="6" y2="11"/><line x1="10" y1="18" x2="10" y2="11"/><line x1="14" y1="18" x2="14" y2="11"/><line x1="18" y1="18" x2="18" y2="11"/><polygon points="12 2 20 7 4 7"/>',
    atom: '<circle cx="12" cy="12" r="1.4"/><ellipse cx="12" cy="12" rx="10" ry="4.2"/><ellipse cx="12" cy="12" rx="10" ry="4.2" transform="rotate(60 12 12)"/><ellipse cx="12" cy="12" rx="10" ry="4.2" transform="rotate(120 12 12)"/>',
    flask: '<path d="M10 2v7L4.5 19a2 2 0 0 0 1.8 3h11.4a2 2 0 0 0 1.8-3L14 9V2"/><line x1="8" y1="2" x2="16" y2="2"/><line x1="7" y1="15" x2="17" y2="15"/>',
    calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>',
    fire: '<path d="M12 22c4.4 0 8-3.6 8-8 0-3.5-2-6.6-4-8.5.3 2-.4 3.6-1.5 4.7C14 7 13 4.5 10 2c.5 3-1 5-2.5 6.5C6 10 4 12 4 14c0 4.4 3.6 8 8 8z"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
    upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>',
    share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/>',
    chevronDown: '<polyline points="6 9 12 15 18 9"/>',
    info: '<circle cx="12" cy="12" r="9"/><line x1="12" y1="11" x2="12" y2="16"/><circle cx="12" cy="8" r="0.6"/>',
    layers: '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>',
    list: '<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><circle cx="4" cy="6" r="0.7"/><circle cx="4" cy="12" r="0.7"/><circle cx="4" cy="18" r="0.7"/>',
    fileText: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/>',
    helpCircle: '<circle cx="12" cy="12" r="9"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><circle cx="12" cy="17" r="0.6"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
    heart: '<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>',
  };
  const FILLED = new Set(['star', 'bookmark', 'play']);

  function icon(name, size) {
    const body = ICONS[name] || ICONS.helpCircle;
    const s = size || 18;
    const fill = FILLED.has(name) ? 'currentColor' : 'none';
    const stroke = FILLED.has(name) ? 'none' : 'currentColor';
    return '<svg class="ic" width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="' + fill +
      '" stroke="' + stroke + '" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + body + '</svg>';
  }

  /* ---------- Theme ---------- */
  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    store.set('mx_theme', theme);
    $$('.theme-toggle').forEach(btn => {
      btn.innerHTML = icon(theme === 'dark' ? 'sun' : 'moon');
      btn.setAttribute('aria-label', theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode');
      btn.setAttribute('title', theme === 'dark' ? 'Light mode' : 'Dark mode');
    });
  }

  function initTheme() {
    const saved = store.get('mx_theme', null);
    const prefers = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    applyTheme(saved || prefers);
    document.addEventListener('click', e => {
      if (e.target.closest('.theme-toggle')) {
        applyTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
      }
    });
  }

  /* ---------- Toasts ---------- */
  function toast(msg, type) {
    type = type || 'info';
    const root = $('#toast-root');
    if (!root) return;
    const el = document.createElement('div');
    el.className = 'toast toast--' + type;
    el.setAttribute('role', 'status');
    el.innerHTML = icon(type === 'success' ? 'check' : type === 'error' ? 'x' : 'info') + '<span>' + escapeHTML(msg) + '</span>';
    root.appendChild(el);
    setTimeout(() => { el.classList.add('hide'); setTimeout(() => el.remove(), 260); }, 3200);
  }

  /* ---------- Modals ---------- */
  // modal-root is a persistent element: without these module-level handles every
  // modal() call stacked a new keydown/backdrop listener on top of the old ones
  let modalEscHandler = null;
  let modalBackdropHandler = null;
  let modalTrapHandler = null;
  let modalLastFocus = null;
  let modalOnClose = null;

  function focusables(root) {
    return Array.from(root.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'))
      .filter(el => !el.disabled && el.getClientRects().length > 0);
  }

  function closeModal() {
    const root = $('#modal-root');
    if (root) { root.innerHTML = ''; root.removeAttribute('class'); }
    if (modalEscHandler) { document.removeEventListener('keydown', modalEscHandler); modalEscHandler = null; }
    if (modalBackdropHandler && root) { root.removeEventListener('click', modalBackdropHandler); modalBackdropHandler = null; }
    if (modalTrapHandler) { document.removeEventListener('keydown', modalTrapHandler, true); modalTrapHandler = null; }
    const cb = modalOnClose; modalOnClose = null;
    // P1: restore focus to the element that opened the dialog
    if (modalLastFocus && document.contains(modalLastFocus)) { try { modalLastFocus.focus(); } catch (e) { /* detached */ } }
    modalLastFocus = null;
    document.body.style.overflow = '';
    // P1: confirmModal's promise must settle even when dismissed via Esc,
    // the backdrop or the close button - a hanging promise is a trap
    if (cb) { try { cb(); } catch (e) { console.error(e); } }
  }

  function modal(opts) {
    const root = $('#modal-root');
    if (!root) return null;
    modalLastFocus = document.activeElement;
    modalOnClose = opts.onClose || null;
    root.className = 'modal-root';
    root.innerHTML =
      '<div class="modal" role="dialog" aria-modal="true" tabindex="-1" aria-label="' + escapeHTML(opts.title || 'Dialog') + '">' +
      '<div class="modal-head"><h3>' + escapeHTML(opts.title || '') + '</h3>' +
      (opts.dismissible === false ? '' : '<button class="icon-btn modal-close" aria-label="Close dialog">' + icon('x') + '</button>') + '</div>' +
      '<div class="modal-body">' + (opts.html || '') + '</div>' +
      '<div class="modal-actions"></div></div>';
    document.body.style.overflow = 'hidden';

    const actions = root.querySelector('.modal-actions');
    (opts.actions || [{ label: 'OK', cls: 'btn--primary' }]).forEach(a => {
      const b = document.createElement('button');
      b.className = 'btn ' + (a.cls || 'btn--ghost');
      b.textContent = a.label;
      b.addEventListener('click', () => {
        if (a.onClick) a.onClick(root);
        if (a.close !== false) closeModal();
      });
      actions.appendChild(b);
    });
    const closeBtn = root.querySelector('.modal-close');
    if (closeBtn) closeBtn.addEventListener('click', closeModal);
    if (modalEscHandler) document.removeEventListener('keydown', modalEscHandler);
    if (modalBackdropHandler) root.removeEventListener('click', modalBackdropHandler);
    const esc = e => { if (e.key === 'Escape' && opts.dismissible !== false) closeModal(); };
    document.addEventListener('keydown', esc);
    modalEscHandler = esc;
    modalBackdropHandler = e => {
      if (e.target === root && opts.dismissible !== false) closeModal();
    };
    root.addEventListener('click', modalBackdropHandler);
    // P1: trap Tab inside the dialog and focus it on open
    modalTrapHandler = e => {
      if (e.key !== 'Tab') return;
      const items = focusables(root);
      if (!items.length) return;
      const first = items[0], last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      else if (!root.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', modalTrapHandler, true);
    const dlg = root.querySelector('.modal');
    const items = focusables(root);
    (items[0] || dlg).focus();
    return root;
  }

  function confirmModal(title, html, confirmLabel, danger) {
    return new Promise(resolve => {
      let settled = false;
      const done = v => { if (!settled) { settled = true; resolve(v); } };
      modal({
        title,
        html,
        onClose: () => done(false), // resolves false on Esc / backdrop / X dismissal
        actions: [
          { label: 'Cancel', cls: 'btn--ghost', onClick: () => done(false) },
          { label: confirmLabel || 'Confirm', cls: danger ? 'btn--danger' : 'btn--primary', onClick: () => done(true) }
        ]
      });
    });
  }

  /* ---------- Nav / auth area ---------- */
  let navOutsideHandler = null; // replaced on every re-render, never stacked

  function renderNavAuth(user) {
    const desktop = $('#nav-auth');
    const mobile = $('.mobile-nav .m-nav-auth');
    if (desktop) {
      if (user) {
        const initial = (user.name || 'U').charAt(0).toUpperCase();
        const isAdmin = user.role === 'admin';
        desktop.innerHTML =
          '<div class="user-menu"><button class="user-chip" id="user-chip-btn" aria-haspopup="true" aria-expanded="false">' +
          '<span class="avatar-circle' + (isAdmin ? ' avatar-circle--admin' : '') + '">' + escapeHTML(initial) + '</span>' +
          '<span class="uc-name">' + escapeHTML(user.name.split(' ')[0]) + '</span>' + icon('chevronDown', 14) + '</button>' +
          '<div class="user-dropdown" id="user-dropdown" role="menu">' +
          '<div class="dd-head"><div class="dd-name">' + escapeHTML(user.name) + '</div><div class="dd-mail">' + escapeHTML(user.email) + '</div></div>' +
          '<a class="dd-item" href="dashboard.html" role="menuitem">' + icon('dashboard', 16) + ' Dashboard</a>' +
          '<a class="dd-item" href="bookmarks.html" role="menuitem">' + icon('bookmark', 16) + ' Bookmarks</a>' +
          (isAdmin ? '<a class="dd-item" href="admin.html" role="menuitem">' + icon('settings', 16) + ' Admin panel</a>' : '') +
          '<button class="dd-item dd-item--danger" id="logout-btn" role="menuitem">' + icon('logout', 16) + ' Log out</button>' +
          '</div></div>';
        const chip = desktop.querySelector('#user-chip-btn');
        const dd = desktop.querySelector('#user-dropdown');
        chip.addEventListener('click', e => {
          e.stopPropagation();
          const open = dd.classList.toggle('open');
          chip.setAttribute('aria-expanded', open);
        });
        if (navOutsideHandler) document.removeEventListener('click', navOutsideHandler);
        navOutsideHandler = e => {
          if (!dd.contains(e.target) && e.target !== chip) { dd.classList.remove('open'); chip.setAttribute('aria-expanded', 'false'); }
        };
        document.addEventListener('click', navOutsideHandler);
        desktop.querySelector('#logout-btn').addEventListener('click', () => {
          MX.Auth.logout();
          toast('Logged out. See you soon!', 'info');
        });
      } else {
        desktop.innerHTML =
          '<a class="btn btn--ghost btn--sm" href="login.html">Log in</a>' +
          '<a class="btn btn--primary btn--sm" href="register.html">Sign up free</a>';
      }
    }
    if (mobile) {
      mobile.innerHTML = user
        ? '<a class="btn btn--ghost" href="dashboard.html">Dashboard</a><button class="btn btn--danger" id="m-logout">Log out</button>'
        : '<a class="btn btn--ghost" href="login.html">Log in</a><a class="btn btn--primary" href="register.html">Sign up free</a>';
      const mb = mobile.querySelector('#m-logout');
      if (mb) mb.addEventListener('click', () => MX.Auth.logout());
    }
  }

  function initNav() {
    const burger = $('#nav-burger');
    const panel = $('#mobile-nav');
    if (burger && panel) {
      if (!burger.innerHTML) burger.innerHTML = icon('menu', 20); // visible before first toggle
      panel.setAttribute('role', 'navigation');
      panel.setAttribute('aria-label', 'Mobile');
      const setMenu = (open, returnFocus) => {
        panel.classList.toggle('open', open);
        burger.setAttribute('aria-expanded', String(open));
        burger.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
        burger.innerHTML = icon(open ? 'x' : 'menu', 20);
        if (!open && returnFocus) burger.focus();
      };
      burger.addEventListener('click', () => setMenu(!panel.classList.contains('open'), false));
      panel.addEventListener('click', e => { if (e.target.closest('a')) setMenu(false, false); });
      document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && panel.classList.contains('open')) setMenu(false, true);
      });
      document.addEventListener('click', e => {
        // The toggle replaces its SVG on open, so the original click target is
        // detached by the time this bubble listener runs. composedPath still
        // identifies that click as inside the button; contains() alone does not.
        const eventPath = typeof e.composedPath === 'function' ? e.composedPath() : [];
        if (panel.classList.contains('open') && !panel.contains(e.target) &&
          !burger.contains(e.target) && !eventPath.includes(burger)) setMenu(false, false);
      });
      window.addEventListener('resize', () => { if (window.innerWidth > 1080) setMenu(false, false); });
    }
    const currentFile = location.pathname.split('/').pop() || 'index.html';
    const navAliases = { 'exam.html': 'exams.html', 'mock-test.html': 'mock-tests.html' };
    const activeFile = navAliases[currentFile] || currentFile;
    $$('.nav-link[href]').forEach(link => {
      const file = link.getAttribute('href').split('?')[0];
      if (file === activeFile) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
    if (MX.Auth) {
      MX.Auth.onChange(renderNavAuth);
      MX.Auth.ready.then(() => renderNavAuth(MX.Auth.user())).catch(console.error);
    }
    const y = $('.footer-year');
    if (y) y.textContent = new Date().getFullYear();
  }

  /* ---------- Shared question rendering ---------- */
  function examAccent(examName) {
    if (window.MX && MX.Bank && MX.Bank.exams) {
      const m = MX.Bank.exams.find(e => e.name === examName);
      if (m && m.accent) return m.accent;
    }
    const palette = ['#0F5257', '#904D00', '#0E7490', '#15803D', '#B45309', '#003A3E', '#52606D'];
    let h = 0;
    for (let i = 0; i < examName.length; i++) h = (h * 31 + examName.charCodeAt(i)) >>> 0;
    return palette[h % palette.length];
  }

  function examBadge(examName) {
    const accent = examAccent(examName);
    return '<span class="badge badge--exam" style="--exam-accent:' + accent + '">' + escapeHTML(examName) + '</span>';
  }

  function typeLabel(t) {
    return { mcq: 'MCQ', mcqm: 'Multi-correct', integer: 'Numerical', subjective: 'Subjective', 'fill-blanks': 'Fill blanks', 't/f': 'True / False' }[t] || t;
  }

  /* Short paper label for badges: strips the exam name and year already
     shown elsewhere on the card ("JEE Main 2026 (Online) 8th April Evening Shift"
     -> "(Online) 8th April Evening Shift"). */
  function paperShortTitle(q) {
    let t = String(q.paperTitle || '');
    if (q.exam) t = t.replace(q.exam, ' ');
    if (q.year) t = t.replace(new RegExp('(\\b' + q.year + '\\b)'), ' ');
    t = t.replace(/\s+/g, ' ').trim().replace(/^[-\u2013\u00b7\s]+/, '');
    return t ? q.year + ' \u00b7 ' + (t.length > 40 ? t.slice(0, 40) + '\u2026' : t) : String(q.year || '');
  }

  function questionHeadHTML(q, opts) {
    opts = opts || {};
    // Studio/normalized rows resolve marks through TgStore before rendering;
    // older callers may still omit them. Never crash the whole question card.
    const marks = Array.isArray(q.marks) && q.marks.length === 2 && q.marks.every(Number.isFinite)
      ? q.marks.map(Number) : [1, 0];
    // Studio already names the exam, subject, and chapter above the card.
    // Focus mode omits that repeated context without changing legacy callers.
    return '<div class="q-top"><div class="q-tags">' +
      (opts.index != null ? '<span class="q-num">Q' + (opts.index + 1) + (opts.total ? ' <span class="muted">/ ' + opts.total + '</span>' : '') + '</span>' : '') +
      (opts.focusMode ? '' : examBadge(q.exam) +
        '<span class="badge">' + escapeHTML(q.subject) + '</span>' +
        '<span class="badge">' + escapeHTML(q.chapterDisplay) + '</span>') +
      '<span class="badge diff-chip diff-' + escapeHTML(q.difficulty) + '">' + escapeHTML(q.difficulty) + '</span>' +
      '<span class="badge">' + escapeHTML(typeLabel(q.type)) + '</span>' +
      (opts.yearBadge && q.year ? '<span class="badge badge--primary">' + escapeHTML(paperShortTitle(q)) + '</span>' : '') +
      '<span class="badge badge--primary" title="Marks: +' + marks[0] + ' correct, ' + marks[1] + ' wrong">+' + marks[0] + ' / ' + marks[1] + '</span>' +
      '</div><div class="q-actions"></div></div>' +
      '<div class="q-text">' + questionTextHTML(q) + '</div>';
  }

  /* Question text: typeset math, then swap [Image N] markers for real figures
     from q.images (hotlinked, lazy). Markers without a matching image become
     a subtle "Figure" chip so students know a diagram belongs there. */
  function figureHTML(img, n) {
    if (img && img.url) {
      return '<figure class="q-figure"><img src="' + escapeHTML(img.url) + '" alt="' +
        escapeHTML(img.alt || ('Figure ' + n)) + '" loading="lazy" referrerpolicy="no-referrer"></figure>';
    }
    return '<span class="q-figure-missing">Figure ' + n + ' unavailable</span>';
  }

  function questionTextHTML(q) {
    let html = mrender(q.text);
    const images = q.images || [];
    html = html.replace(/\[Image (\d+)\]/g, (all, n) => {
      const img = images[parseInt(n, 10) - 1];
      return img && img.url ? '<span class="q-fig-wrap">' + figureHTML(img, n) + '</span>' : ' <span class="q-figure-missing">Figure ' + n + ' below</span> ';
    });
    if (images.length && !/\[Image \d+\]/.test(q.text || '')) {
      html += images.map((img, i) => figureHTML(img, i + 1)).join('');
    }
    return html;
  }

  function optionsStaticHTML(q, opts) {
    opts = opts || {};
    return '<div class="options options--static">' + q.options.map(o =>
      '<div class="opt' + (opts.reveal && o.correct ? ' is-correct' : '') + '">' +
      '<span class="opt-label">' + escapeHTML(o.label) + '</span>' +
      '<span class="opt-text">' + mrender(o.text) + '</span>' +
      '<span class="opt-state">' + icon('check', 18) + '</span></div>'
    ).join('') + '</div>';
  }

  function answerDisplay(q) {
    if (q.correctLabels.length) return q.correctLabels.join(', ');
    const nums = (q.answerText || '').match(/-?\d+(?:\.\d+)?/g);
    if (nums && nums.length) return nums.join(' or ');
    return q.answerText || '\u2014';
  }

  /* Math-aware rendering with graceful fallback when js/math.js is absent. */
  function mrender(text) {
    if (window.MX && MX.Math && MX.Math.render) return MX.Math.render(text);
    return escapeHTML(text).replace(/\n/g, '<br>');
  }

  function explanationHTML(q, yourLabels) {
    let html = '';
    if (q.hasAnswer || q.answerText) {
      html += '<div class="answer-tag">' + icon('check', 15) + ' Correct answer: <span class="answer-tag-math">' + mrender(answerDisplay(q)) + '</span>' +
        (q.answerInferred ? ' <span style="font-weight:500;opacity:.85">(matched from solution)</span>' : '') + '</div>';
    }
    if (yourLabels && yourLabels.length) {
      html += '<p class="small" style="margin:0 0 10px">Your answer: <strong>' + escapeHTML(yourLabels.join(', ')) + '</strong></p>';
    }
    if (q.solutionText) {
      const solImgs = q.solutionImages || [];
      html += '<div class="explain-body">' + q.solutionText.split(/\n+/).filter(Boolean).map(par => {
        // same [Image N] substitution as questionTextHTML; markers whose
        // image is missing are dropped (solutions stay quiet, no chip noise)
        const ph = mrender(par).replace(/\[Image (\d+)\]/g, (all, n) => {
          const img = solImgs[parseInt(n, 10) - 1];
          return img && img.url ? figureHTML(img, n) : ' ';
        });
        return '<p>' + ph + '</p>';
      }).join('') + '</div>';
    } else if (!q.hasAnswer) {
      html += '<div class="explain-body muted">No solution is available for this question yet.</div>';
    }
    return html;
  }

  function bookmarkBtn(uid) {
    const btn = document.createElement('button');
    btn.className = 'icon-btn bm-btn';
    btn.type = 'button';
    btn.setAttribute('aria-label', 'Bookmark question');
    btn.dataset.uid = uid;
    const paint = () => {
      const on = MX.Auth.isLoggedIn() && MX.UserData.isBookmarked(uid);
      btn.classList.toggle('is-active', on);
      btn.innerHTML = icon('star', 18);
      btn.querySelector('svg').setAttribute('fill', on ? 'currentColor' : 'none');
      btn.setAttribute('aria-label', on ? 'Remove bookmark' : 'Bookmark question');
    };
    paint();
    btn.addEventListener('click', () => {
      if (!MX.Auth.isLoggedIn()) {
        toast('Log in to save bookmarks.', 'info');
        window.location.href = 'login.html?next=' + encodeURIComponent(window.location.pathname.split('/').pop() + window.location.search);
        return;
      }
      const on = MX.UserData.toggleBookmark(uid);
      paint();
      toast(on ? 'Added to your revision list.' : 'Removed from bookmarks.', on ? 'success' : 'info');
      btn.dispatchEvent(new CustomEvent('bmchange', { bubbles: true, detail: { uid, on } }));
    });
    return btn;
  }

  /* F-5/P4: report a wrong answer or broken figure straight to the repo -
     21,906 questions with partially inferred keys need a user quality loop. */
  const REPORT_URL = 'https://github.com/alexzuried/tilexam/issues/new';

  function reportBtn(uid, q) {
    const a = document.createElement('a');
    a.className = 'btn btn--ghost btn--sm';
    a.href = REPORT_URL +
      '?title=' + encodeURIComponent('Question report: ' + uid) +
      '&body=' + encodeURIComponent(
        'Question UID: ' + uid +
        '\nExam: ' + ((q && q.exam) || '') +
        '\nPaper: ' + ((q && q.paperTitle) || '') +
        '\n\nWhat is wrong? (wrong answer / missing figure / typo / broken math)\n');
    a.target = '_blank';
    a.rel = 'noopener';
    a.innerHTML = icon('flag', 14) + ' Report';
    a.setAttribute('aria-label', 'Report a problem with this question');
    return a;
  }

  /* F-9: shareable per-question deep link (pyq.html?q=uid). */
  function shareBtn(uid) {
    const btn = document.createElement('button');
    btn.className = 'btn btn--ghost btn--sm';
    btn.type = 'button';
    btn.innerHTML = icon('share', 14) + ' Share';
    btn.setAttribute('aria-label', 'Copy a link to this question');
    btn.addEventListener('click', () => {
      const url = location.origin + location.pathname + '?q=' + encodeURIComponent(uid);
      const copied = () => toast('Question link copied.', 'success');
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(copied, () => toast(url, 'info'));
      } else {
        const ta = document.createElement('textarea');
        ta.value = url;
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); copied(); } catch (e) { toast(url, 'info'); }
        ta.remove();
      }
    });
    return btn;
  }

  function emptyState(iconName, title, text, cta) {
    return '<div class="empty"><div class="empty-ic">' + icon(iconName, 26) + '</div><h3>' + escapeHTML(title) + '</h3><p>' +
      (text || '') + '</p>' + (cta || '') + '</div>';
  }

  /* ---------- Scroll reveal ---------- */
  function initReveal() {
    const els = $$('.reveal');
    if (!('IntersectionObserver' in window)) { els.forEach(el => el.classList.add('in-view')); return; }
    const io = new IntersectionObserver(entries => {
      entries.forEach(en => { if (en.isIntersecting) { en.target.classList.add('in-view'); io.unobserve(en.target); } });
    }, { threshold: 0.12 });
    els.forEach(el => io.observe(el));
  }

  /* ---------- Login-guard card for gated pages ---------- */
  function loginPrompt(title, text) {
    return '<div class="panel center" style="padding:48px 28px">' +
      '<div class="empty-ic">' + icon('user', 26) + '</div>' +
      '<h3 style="margin-bottom:8px">' + escapeHTML(title) + '</h3>' +
      '<p class="muted" style="max-width:42ch;margin:0 auto 20px">' + (text || 'Log in to view your personalized data.') + '</p>' +
      '<div class="flex" style="justify-content:center">' +
      '<a class="btn btn--primary" href="login.html?next=' + encodeURIComponent(location.pathname.split('/').pop() + location.search) + '">Log in</a>' +
      '<a class="btn btn--ghost" href="register.html">Create free account</a></div></div>';
  }

  document.addEventListener('DOMContentLoaded', () => {
    initTheme();
    initNav();
    initReveal();
  });

  window.MX = window.MX || {};
  window.MX.UI = { icon, toast, modal, confirmModal, closeModal, examBadge, examAccent, typeLabel, questionHeadHTML, questionTextHTML, optionsStaticHTML, explanationHTML, bookmarkBtn, emptyState, loginPrompt, mrender, ICONS, reportBtn, shareBtn };
})();
