/* Local-first cache/settings/marking helpers for the Telegram studio.
 * Serverless SQLite remains canonical for profile/attempts/sessions. Cached
 * profile data is for immediate display only and never grants admin rights. */
'use strict';

(function () {
  const PREFIX = 'tilexam.tg.v1.';
  // initDataUnsafe is used ONLY to partition this device's private cache. It is
  // never treated as authentication or as proof of role/admin status.
  const CACHE_OWNER = (() => {
    const unsafe = window.Telegram && window.Telegram.WebApp && window.Telegram.WebApp.initDataUnsafe;
    const id = unsafe && unsafe.user && unsafe.user.id;
    return id == null ? '' : String(id).slice(0, 32);
  })();
  const volatilePrivate = new Map<string, any>();
  const memory = new Map<string, string>();
  const metrics = { cacheHits: 0, cacheMisses: 0, dbRoundTrips: 0, questionsReceived: 0 };
  let markingTable: any = null;

  function rawGet(key: string): string | null {
    try {
      const value = window.localStorage.getItem(PREFIX + key);
      if (value != null) { memory.set(key, value); return value; }
    } catch (e) { /* memory fallback below */ }
    return memory.has(key) ? memory.get(key) || null : null;
  }
  function rawSet(key: string, value: string) {
    memory.set(key, value);
    try { window.localStorage.setItem(PREFIX + key, value); } catch (e) { /* private mode/quota */ }
  }
  function rawRemove(key: string) {
    memory.delete(key);
    try { window.localStorage.removeItem(PREFIX + key); } catch (e) { /* optional */ }
  }
  function readJSON(key: string): any {
    const raw = rawGet(key);
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (e) { rawRemove(key); return null; }
  }
  function writeJSON(key: string, value: any) {
    try { rawSet(key, JSON.stringify(value)); return true; } catch (e) { return false; }
  }
  function readPrivateJSON(key: string): any {
    if (!CACHE_OWNER) return volatilePrivate.get(key) || null;
    const cached = readJSON(key + '.' + hash(CACHE_OWNER));
    return cached && cached.owner === CACHE_OWNER ? cached : null;
  }
  function writePrivateJSON(key: string, value: any): boolean {
    if (!CACHE_OWNER) { volatilePrivate.set(key, value); return true; }
    return writeJSON(key + '.' + hash(CACHE_OWNER), Object.assign({}, value, { owner: CACHE_OWNER }));
  }
  function validPageSize(value: any): number {
    const number = Math.floor(Number(value));
    return Number.isFinite(number) ? Math.max(1, Math.min(10, number || 10)) : 10;
  }
  function slug(value: any): string {
    return String(value == null ? '' : value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  }

  function loadSettings() {
    const saved = readJSON('settings') || {};
    return {
      theme: ['dark', 'light', 'system'].includes(saved.theme) ? saved.theme : 'system',
      pageSize: validPageSize(saved.pageSize)
    };
  }
  function saveSettings(settings: any) {
    const value = { theme: ['dark', 'light', 'system'].includes(settings.theme) ? settings.theme : 'system', pageSize: validPageSize(settings.pageSize) };
    writeJSON('settings', value);
    return value;
  }

  function loadProfile(): any {
    const cached = readPrivateJSON('profile');
    if (!cached || !cached.payload || !cached.payload.profile || !cached.payload.progress) return null;
    if (Date.now() - Number(cached.savedAt || 0) > 30 * 86400000) return null;
    // Never trust a cached admin flag for privileged endpoint/UI behavior.
    const payload = Object.assign({}, cached.payload, {
      profile: Object.assign({}, cached.payload.profile, { isAdmin: false, role: 'student' })
    });
    return payload;
  }
  function saveProfile(payload: any) {
    if (!payload || !payload.profile || !payload.progress) return;
    writePrivateJSON('profile', { savedAt: Date.now(), payload });
  }

  function cleanSession(session: any): any {
    if (!session || !['chapter', 'paper'].includes(session.mode) || !session.exam) return null;
    const limit = validPageSize(session.limit || session.pageSize);
    const savedPosition = Math.max(0, Math.floor(Number(session.position) || 0));
    const page = Math.floor(savedPosition / limit) + 1;
    const savedIndex = session.index == null ? savedPosition % limit : Math.floor(Number(session.index) || 0);
    const index = Math.max(0, Math.min(limit - 1, savedIndex));
    const position = (page - 1) * limit + index;
    return {
      sessionId: String(session.sessionId || session.id || ''), mode: session.mode,
      exam: String(session.exam), subject: String(session.subject || ''),
      chapter: String(session.chapter || ''), paperId: String(session.paperId || ''),
      year: String(session.year || ''), type: String(session.type || ''),
      questionType: String(session.questionType || ''),
      position, page, index, limit,
      updatedAt: (() => { const value = Number(session.updatedAt) || 0; return value > 0 && value < 1000000000000 ? value * 1000 : value || Date.now(); })()
    };
  }
  function loadSessions(): any[] {
    const saved = readPrivateJSON('sessions');
    const list = saved && Array.isArray(saved.sessions) ? saved.sessions : [];
    return list.map(cleanSession).filter(Boolean).slice(0, 30);
  }
  function saveSessions(sessions: any[]) {
    const clean = sessions.map(cleanSession).filter(Boolean).slice(0, 30);
    writePrivateJSON('sessions', { sessions: clean });
    return clean;
  }
  function upsertSession(session: any): any[] {
    const clean = cleanSession(session);
    const sessions = loadSessions().filter(item => item.sessionId !== clean.sessionId);
    sessions.unshift(clean);
    return saveSessions(sessions);
  }

  function loadCatalog(): any {
    const cached = readJSON('catalog');
    if (!cached || !Array.isArray(cached.exams) || Date.now() - Number(cached.savedAt || 0) > 6 * 3600000) return null;
    metrics.cacheHits++;
    return cached;
  }
  function saveCatalog(exams: any[], storage: string) {
    const value = { savedAt: Date.now(), exams, storage };
    writeJSON('catalog', value);
    return value;
  }

  function hash(value: string): string {
    let hash = 2166136261;
    for (let i = 0; i < value.length; i++) { hash ^= value.charCodeAt(i); hash = Math.imul(hash, 16777619); }
    return (hash >>> 0).toString(36);
  }
  function selectionKey(selection: any): string {
    return [selection.mode, selection.exam, selection.subject, selection.chapter, selection.paperId,
      selection.year, selection.type, selection.questionType, selection.page, validPageSize(selection.limit)].map(value => String(value || '')).join('|');
  }
  function loadSet(selection: any): any {
    const key = 'set.' + hash(selectionKey(selection));
    const cached = readJSON(key);
    if (!cached || !cached.response || Date.now() - Number(cached.savedAt || 0) > 10 * 60000) return null;
    metrics.cacheHits++;
    return cached.response;
  }
  function saveSet(selection: any, response: any) {
    const key = 'set.' + hash(selectionKey(selection));
    writeJSON(key, { savedAt: Date.now(), response });
    // Bound question-answer payloads to eight recently used pages.
    try {
      const keys: { key: string, savedAt: number }[] = [];
      for (let i = 0; i < window.localStorage.length; i++) {
        const full = window.localStorage.key(i) || '';
        if (!full.startsWith(PREFIX + 'set.')) continue;
        const item = readJSON(full.slice(PREFIX.length));
        keys.push({ key: full.slice(PREFIX.length), savedAt: Number(item && item.savedAt) || 0 });
      }
      keys.sort((a, b) => b.savedAt - a.savedAt);
      keys.slice(8).forEach(item => rawRemove(item.key));
    } catch (e) { /* memory fallback is already bounded by the browser session */ }
  }

  function readAttemptMap(): any {
    const saved = readPrivateJSON('attempts');
    return saved && saved.attempts && typeof saved.attempts === 'object' && !Array.isArray(saved.attempts) ? saved.attempts : {};
  }
  function loadAttempts(uids: string[]): Map<string, any> {
    const cached = readAttemptMap();
    const result = new Map<string, any>();
    uids.forEach(uid => { if (cached[uid]) result.set(uid, cached[uid]); });
    if (result.size) metrics.cacheHits++;
    return result;
  }
  function saveAttempt(attempt: any) {
    if (!attempt || !attempt.questionUid) return;
    const cached = readAttemptMap();
    cached[attempt.questionUid] = attempt;
    const keys = Object.keys(cached);
    if (keys.length > 500) keys.slice(0, keys.length - 500).forEach(key => delete cached[key]);
    writePrivateJSON('attempts', { attempts: cached });
  }

  async function loadMarking(force = false): Promise<any> {
    if (markingTable && !force) return markingTable;
    const cached = readJSON('marking');
    const usable = (table: any) => table && table.version === 1 && table.schemes && table.exams;
    if (!force && usable(cached && cached.table) && Date.now() - Number(cached.savedAt || 0) < 7 * 86400000) {
      markingTable = cached.table;
      return markingTable;
    }
    try {
      const response = await fetch('marking-schemes.json', { credentials: 'same-origin', cache: 'no-cache' });
      if (!response.ok) throw new Error('Marking table unavailable');
      const table = await response.json();
      if (!usable(table)) throw new Error('Invalid marking table');
      markingTable = table;
      writeJSON('marking', { savedAt: Date.now(), table });
    } catch (e) {
      // Boot forces a fresh same-origin fetch so a corpus update cannot leave a
      // week-old scoring table paired with new server grades. Offline, retain
      // the last valid table rather than silently inventing [1, 0] rules.
      if (!usable(markingTable) && usable(cached && cached.table)) markingTable = cached.table;
      markingTable = markingTable || { version: 1, schemes: {}, exams: {}, papers: {} };
    }
    return markingTable;
  }
  function marksFor(exam: string, paperId: string, subject: string, qid: string, fallback?: any): number[] {
    // Legacy payloads are authoritative even if the generated table is stale.
    // Slim payloads omit marks and therefore use the versioned table below.
    if (Array.isArray(fallback) && fallback.length === 2 && fallback.every(Number.isFinite)) return fallback.map(Number);
    const table = markingTable;
    let scheme: any = null;
    if (table) {
      const paper = table.papers && table.papers[slug(exam) + '/' + paperId];
      const exception = paper && paper.exceptions && paper.exceptions[subject + '/' + qid];
      const key = exception || (paper && paper.default) || (table.exams && table.exams[exam]);
      scheme = key && table.schemes && table.schemes[key];
    }
    if (Array.isArray(scheme) && scheme.length === 2 && scheme.every(Number.isFinite)) return scheme.map(Number);
    return [1, 0];
  }
  function markingLabel(marks: number[]): string {
    const wrong = Number(marks[1]) || 0;
    return '+' + Number(marks[0]) + ' / ' + (wrong < 0 ? '−' + Math.abs(wrong) : String(wrong));
  }
  function recordRead(roundTrips: number, questions: number) {
    metrics.dbRoundTrips += Math.max(0, Number(roundTrips) || 0);
    metrics.questionsReceived += Math.max(0, Number(questions) || 0);
  }
  function randomId(): string {
    const bytes = new Uint8Array(18);
    if (window.crypto && typeof window.crypto.getRandomValues === 'function') window.crypto.getRandomValues(bytes);
    else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    return Array.from(bytes).map(value => value.toString(16).padStart(2, '0')).join('');
  }

  window.MX = window.MX || {};
  window.MX.TgStore = {
    loadSettings, saveSettings, loadProfile, saveProfile,
    loadSessions, saveSessions, upsertSession,
    loadCatalog, saveCatalog, loadSet, saveSet, selectionKey,
    loadAttempts, saveAttempt, loadMarking, marksFor, markingLabel,
    recordRead, randomId, metrics,
    getMetrics: () => Object.assign({}, metrics)
  };
})();
