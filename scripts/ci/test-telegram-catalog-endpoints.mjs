/* Offline integration tests for catalog/question-set/session endpoints. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BACKEND = path.join(ROOT, 'backend', 'telegram', 'tgcloud');
const ctx = { initData: { user: { id: 7, first_name: 'Test' }, chat: null } };

function makeHarness(storage = 'legacy') {
  const sessionRows = [];
  const column = key => ({ key });
  const sessionTable = { name: 'telegram_sessions' };
  for (const key of ['id','accountId','mode','exam','subject','chapter','paperId','year','type','questionType','position','pageSize','createdAt','updatedAt']) sessionTable[key] = column(key);
  const matches = (row, condition) => !condition || row[condition.col.key] === condition.value;
  class Select {
    from(table) { this.table = table; return this; }
    where(condition) { this.condition = condition; return this; }
    orderBy(order) { this.order = order; return this; }
    limit(value) { this.limitN = value; return this; }
    rows() {
      let rows = sessionRows.filter(row => matches(row, this.condition));
      if (this.order) rows = rows.slice().sort((a, b) => (a[this.order.col.key] - b[this.order.col.key]) * (this.order.op === 'desc' ? -1 : 1));
      if (this.limitN != null) rows = rows.slice(0, this.limitN);
      return rows.map(row => Object.assign({}, row));
    }
    async all() { return this.rows(); }
    async get() { return this.rows()[0] || null; }
  }
  class Insert {
    constructor(table) { this.table = table; }
    values(value) { this.value = value; return this; }
    onConflictDoUpdate(config) { this.conflict = config; return this; }
    async run() {
      const index = sessionRows.findIndex(row => row.id === this.value.id);
      if (index >= 0) {
        if (this.conflict) sessionRows[index] = Object.assign({}, sessionRows[index], this.conflict.set);
        return { rowsAffected: 1 };
      }
      sessionRows.push(Object.assign({}, this.value));
      return { rowsAffected: 1 };
    }
  }
  const db = { select: () => new Select(), insert: table => new Insert(table) };
  const context = vm.createContext({ console, __storage: storage, __accountId: 42, __pipeline: async () => { throw new Error('No pipeline fixture'); }, __db: db, __sessionRows: sessionRows });
  context.globalThis = context;
  const cache = new Map();
  const synthetic = (identifier, source) => {
    const module = new vm.SourceTextModule(source, { context, identifier });
    cache.set(identifier, module); return module;
  };
  synthetic('sdk', `export const db=globalThis.__db; export class EndpointError extends Error { constructor(message, parameters) { super(message); this.parameters=parameters; } }`);
  synthetic('sdk/db', `export const eq=(col,value)=>({col,value}); export const desc=col=>({op:'desc',col}); export const and=(...conditions)=>({conditions}); export const inArray=(col,values)=>({col,values});`);
  synthetic('config', `export const QUESTION_STORAGE=globalThis.__storage;`);
  synthetic('turso', `export const configured=()=>true; export const q=(sql,args=[])=>({sql,args}); export const pipeline=statements=>globalThis.__pipeline(statements); export const query=async()=>{throw new Error('Unexpected query')};`);
  synthetic('users', `export const requireTelegramUser=ctx=>({user:ctx.initData.user,chat:ctx.initData.chat}); export const ensureTelegramProfile=async()=>({accountId:globalThis.__accountId});`);
  synthetic('schema', `export const telegramSessions=globalThis.__sessionTable;`);
  context.__sessionTable = sessionTable;
  async function load(filename) {
    if (cache.has(filename)) return cache.get(filename);
    const module = new vm.SourceTextModule(fs.readFileSync(filename, 'utf8'), { context, identifier: filename });
    cache.set(filename, module);
    await module.link(async (specifier, referencing) => {
      if (specifier === 'sdk' || specifier === 'sdk/db') return cache.get(specifier);
      if (specifier === '../schema.js') return cache.get('schema');
      if (specifier === './turso-config.js' || specifier === '../lib/turso-config.js') return cache.get('config');
      if (specifier === '../lib/turso.js' || specifier === './turso.js') return cache.get('turso');
      if (specifier === '../lib/users.js' || specifier === './users.js') return cache.get('users');
      if (specifier.startsWith('.')) return load(path.resolve(path.dirname(referencing.identifier), specifier));
      throw new Error('Unexpected import ' + specifier + ' from ' + referencing.identifier);
    });
    return module;
  }
  async function endpoint(name) {
    const module = await load(path.join(BACKEND, 'endpoints', name + '.js'));
    await module.evaluate(); return module.namespace.default;
  }
  return { context, endpoint, sessionRows };
}

const legacy = makeHarness('legacy');
let catalogCalls = 0;
legacy.context.__pipeline = async statements => {
  catalogCalls++;
  assert.equal(statements.length, 4);
  return statements.map(statement => {
    const sql = statement.sql;
    if (sql.startsWith('SELECT exam, year, paper_id, title, date, subject_counts FROM papers')) return { rows: [
      ['JEE Main','2025','p-old','Old paper','2025-01-01','{}'],
      ['JEE Main','2026','p-new','New paper Evening Shift','Wed, Apr 8, 2026 9:30 AM','{"Physics":2}']
    ] };
    if (sql.startsWith('SELECT exam, paper_id, COUNT(*) FROM questions')) return { rows: [['JEE Main','p-old',3],['JEE Main','p-new',2]] };
    if (sql.startsWith('SELECT exam, subject, chapter, COUNT(*), MAX(year) FROM questions')) return { rows: [
      ['JEE Main','Physics','Units & Measurements',2,'2025'],
      ['JEE Main','Physics','units and measurements',3,'2026'],
      ['JEE Main','Chemistry','units and measurements',4,'2024']
    ] };
    if (sql.startsWith('SELECT exam, type, COUNT(*) FROM questions')) return { rows: [['JEE Main','mcq',5]] };
    throw new Error('Unexpected catalog SQL: ' + sql);
  });
};
const getCatalog = await legacy.endpoint('getCatalog');
const legacyCatalog = await getCatalog({}, ctx);
assert.equal(catalogCalls, 1, 'catalog must use one pipeline');
assert.equal(legacyCatalog.readRoundTrips, 1);
assert.equal(legacyCatalog.storage, 'legacy');
assert.deepEqual(Array.from(legacyCatalog.exams[0].papers, paper => paper.paperId), ['p-new','p-old']);
const physics = legacyCatalog.exams[0].subjects.find(subject => subject.name === 'Physics');
const chemistry = legacyCatalog.exams[0].subjects.find(subject => subject.name === 'Chemistry');
assert.equal(physics.units[0].chapters.length, 1, 'chapter variants were not merged');
assert.equal(physics.units[0].chapters[0].questionCount, 5);
assert.equal(physics.units[0].chapters[0].latestYear, '2026');
assert.equal(chemistry.units[0].chapters.length, 1, 'same slug leaked across subjects');
assert.equal(chemistry.units[0].chapters[0].questionCount, 4);

const normalized = makeHarness('normalized');
normalized.context.__pipeline = async statements => statements.map(statement => {
  const sql = statement.sql;
  if (sql.startsWith('SELECT exam, year, paper_id, title, date, date_ts')) return { rows: [['JEE Main','2026','p-new','New paper','Wed, Apr 8, 2026 9:30 AM',1775640600000,'Evening shift',50,'online','{"Physics":2}',2]] };
  if (sql.startsWith('SELECT exam, paper_id, question_count FROM catalog_papers')) return { rows: [['JEE Main','p-new',2]] };
  if (sql.startsWith('SELECT exam, subject, chapter_key, question_count, unit, chapter_name, latest_year FROM catalog_chapters')) {
    assert.ok(sql.includes('question_count > 0'));
    return { rows: [
      ['JEE Main','Physics','units-and-measurements',2,'Mechanics','Units & Measurements','2026'],
      ['JEE Main','Physics','empty-after-move',0,'Mechanics','Empty after move','2020']
    ] };
  }
  if (sql.startsWith('SELECT exam, type, COUNT(*) FROM catalog_questions')) return { rows: [['JEE Main','mcq',2]] };
  throw new Error('Unexpected normalized catalog SQL: ' + sql);
});
const getNormalizedCatalog = await normalized.endpoint('getCatalog');
const normalizedCatalog = await getNormalizedCatalog({}, ctx);
assert.equal(normalizedCatalog.storage, 'normalized');
assert.equal(normalizedCatalog.exams[0].papers[0].shift, 'Evening shift');
assert.equal(normalizedCatalog.exams[0].subjects[0].units[0].name, 'Mechanics');
assert.equal(normalizedCatalog.exams[0].subjects[0].units[0].chapters[0].name, 'Units & Measurements');
assert.equal(normalizedCatalog.exams[0].subjects.length, 1);
assert.equal(normalizedCatalog.exams[0].subjects[0].units[0].chapters.length, 1, 'zero-count additive chapter was offered');

function rawQuestion(id = 'q1') {
  return { id, type: 'mcq', marks: [4,-1], chapter: 'units', question: { text: ['Question'], options: [{ label: 'A', text: ['A'], correct: true }] }, solution: { answer: { correct_options: ['A'], text: ['A'] } } };
}
function legacyRow(uid, number = '1', paperId = 'p-new') {
  return [uid,'JEE Main','2026',paperId,'New paper Evening Shift','Wed, Apr 8, 2026 9:30 AM',null,'',0,'','Physics',number,'units','','','mcq','Moderate',JSON.stringify(rawQuestion(uid))];
}
legacy.context.__pipeline = async statements => {
  assert.equal(statements.length, 1);
  assert.ok(statements[0].sql.includes('LIMIT ? OFFSET ?'));
  assert.ok(statements[0].sql.includes("GLOB '[0-9]*'"));
  assert.ok(statements[0].sql.includes('ABS(CAST('));
  assert.ok(statements[0].sql.includes('ELSE 9007199254740991 END'));
  return [{ rows: [legacyRow('q1','1'),legacyRow('q2','2'),legacyRow('q3','3')] }];
};
const getQuestionSet = await legacy.endpoint('getQuestionSet');
const legacyPage = await getQuestionSet({ mode: 'paper', exam: 'JEE Main', paperId: 'p-new', page: 1, limit: 2 }, ctx);
assert.equal(legacyPage.questions.length, 2);
assert.equal(legacyPage.hasMore, true);
assert.equal(legacyPage.readRoundTrips, 1);
assert.equal(legacyPage.questions[0].storage, 'legacy');
assert.deepEqual(Array.from(legacyPage.questions[0].data.marks), [4,-1]);
assert.equal(legacyPage.questions[0].shift, 'Evening shift');

// Execute the actual legacy ORDER BY expression in SQLite (Node 20 CI does not
// provide node:sqlite) and compare it with the pure JavaScript question key.
const questionSetSource = fs.readFileSync(path.join(BACKEND, 'endpoints', 'getQuestionSet.js'), 'utf8');
const expressionStart = questionSetSource.indexOf('const LEGACY_NUMBER_TEXT');
const expressionEnd = questionSetSource.indexOf('\n\nfunction toQuestion', expressionStart);
assert.ok(expressionStart >= 0 && expressionEnd > expressionStart, 'legacy number expression was not found');
const numberExpression = vm.runInNewContext(questionSetSource.slice(expressionStart, expressionEnd) + '\nLEGACY_NUMBER_SORT;');
const catalogRules = await import('data:text/javascript;base64,' + Buffer.from(fs.readFileSync(path.join(BACKEND, 'lib', 'catalog.js'), 'utf8')).toString('base64'));
const numberValues = ['', ' ', '1', ' 2.5 ', '1e2', '1e', '1e+', '12abc', 'abc', '.5', '+.5', '-.5', '.e1', '+1', '-1',
  'Infinity', 'NaN', '0x10', '01', '1.2.3', '1e-2', '1e999', '-1e999',
  ...Array.from({ length: 200 }, (_, index) => String(index + 1))];
const python = `
import json, sqlite3, sys
values = json.loads(sys.argv[2])
db = sqlite3.connect(':memory:')
db.execute('CREATE TABLE questions (uid TEXT, number TEXT)')
db.executemany('INSERT INTO questions VALUES (?,?)', [('q' + str(i).zfill(3), value) for i, value in enumerate(values)])
rows = db.execute('SELECT uid, number, ' + sys.argv[1] + ' AS sort FROM questions q ORDER BY sort, uid').fetchall()
print(json.dumps(rows))
`;
const executed = spawnSync('python3', ['-c', python, numberExpression, JSON.stringify(numberValues)], { encoding: 'utf8' });
assert.equal(executed.status, 0, executed.stderr || 'SQLite number-order fixture failed');
const actualOrder = JSON.parse(executed.stdout);
const expectedOrder = numberValues.map((number, index) => ({ uid: 'q' + String(index).padStart(3, '0'), number }))
  .sort((a, b) => catalogRules.questionNumber(a.number) - catalogRules.questionNumber(b.number) || (a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0));
assert.equal(actualOrder.length, expectedOrder.length);
actualOrder.forEach((row, index) => {
  assert.equal(row[0], expectedOrder[index].uid, 'SQLite/JavaScript question order diverged at ' + index);
  assert.equal(row[2], catalogRules.questionNumber(row[1]), 'SQLite/JavaScript number_sort diverged for ' + JSON.stringify(row[1]));
});

normalized.context.__pipeline = async statements => {
  assert.equal(statements.length, 1);
  const statement = statements[0];
  assert.ok(statement.sql.includes('p.date_ts DESC, p.shift_rank DESC, CAST(p.year AS INTEGER) DESC, p.paper_id DESC'));
  assert.ok(statement.sql.includes('q.number_sort, q.uid'));
  assert.equal(statement.sql.includes('CAST(q.number AS INTEGER)'), false);
  assert.ok(statement.sql.includes('q.chapter_key = ?'));
  assert.deepEqual(Array.from(statement.args.slice(-2)), [3,0]);
  const payload = JSON.stringify({ id: 'q1', question: { text: ['Question'], options: [{ label: 'A', text: ['A'], correct: true }] }, solution: { answer: { correct_options: ['A'], text: ['A'] } }, detail_page: 'kept' });
  const row = ['q1','JEE Main','2026','p-new','New paper','Wed, Apr 8, 2026 9:30 AM',1775640600000,'Evening shift',50,'online','Physics','1','units-and-measurements','Units & Measurements','Mechanics','mcq','Moderate',payload];
  return [{ rows: [row,Object.assign([], row, { 0: 'q2' }),Object.assign([], row, { 0: 'q3' })] }];
};
const getNormalizedSet = await normalized.endpoint('getQuestionSet');
const normalizedPage = await getNormalizedSet({ mode: 'chapter', exam: 'JEE Main', subject: 'Physics', chapter: 'units-and-measurements', page: 1, limit: 2 }, ctx);
assert.equal(normalizedPage.questions.length, 2);
assert.equal(normalizedPage.readRoundTrips, 1);
assert.equal(normalizedPage.questions[0].storage, 'slim');
assert.equal(normalizedPage.questions[0].data.type, 'mcq');
assert.equal(normalizedPage.questions[0].data.marks, undefined);
assert.equal(normalizedPage.questions[0].data.detail_page, 'kept');
assert.equal(normalizedPage.questions[0].chapter_name, 'Units & Measurements');

// Legacy chapter fallback: metadata pass, newest-first UID selection, payload pass.
let fallbackCall = 0, fallbackPayloadArgs = [];
legacy.context.__pipeline = async statements => {
  fallbackCall++;
  if (fallbackCall === 1) {
    assert.equal(statements.length, 2);
    return [
      { rows: [['JEE Main','2025','p-old','Old paper','2025-01-01','{}'],['JEE Main','2026','p-new','New paper','Wed, Apr 8, 2026 9:30 AM','{}']] },
      { rows: [
        ['q-old','JEE Main','2025','p-old','Physics','1','units','mcq','Moderate'],
        ['q-new-2','JEE Main','2026','p-new','Physics','2','units','mcq','Moderate'],
        ['q-new-1','JEE Main','2026','p-new','Physics','1','units','mcq','Moderate']
      ] }
    ];
  }
  assert.equal(fallbackCall, 2);
  assert.equal(statements.length, 1);
  fallbackPayloadArgs = statements[0].args.slice();
  return [{ rows: fallbackPayloadArgs.map(uid => legacyRow(uid, uid === 'q-new-1' ? '1' : '2', uid === 'q-old' ? 'p-old' : 'p-new')) }];
};
const fallbackPage = await getQuestionSet({ mode: 'chapter', exam: 'JEE Main', subject: 'Physics', chapter: 'units', page: 1, limit: 2 }, ctx);
assert.equal(fallbackCall, 2);
assert.equal(fallbackPage.readRoundTrips, 2);
assert.deepEqual(Array.from(fallbackPage.questions, question => question.uid), ['q-new-1','q-new-2']);
assert.deepEqual(fallbackPayloadArgs, ['q-new-1','q-new-2']);
assert.equal(fallbackPage.hasMore, true);

// Session validation, position, update, restoration, and ownership.
const saveSession = await legacy.endpoint('saveSession');
const getSessions = await legacy.endpoint('getSessions');
const sessionInput = { sessionId: 'session_0001', mode: 'chapter', exam: 'JEE Main', subject: 'Physics', chapter: 'units', page: 2, limit: 10, questionType: 'mcq' };
const saved = await saveSession(sessionInput, ctx);
assert.equal(saved.session.position, 10);
assert.equal(saved.session.page, 2);
assert.equal(saved.session.index, 0, 'legacy page-start sessions should resume at the first question');
assert.equal(saved.session.questionType, 'mcq');
await saveSession(Object.assign({}, sessionInput, { page: 3, index: 4 }), ctx);
assert.equal(legacy.sessionRows.length, 1, 'session upsert duplicated a row');
const restored = await getSessions({}, ctx);
assert.equal(restored.sessions.length, 1);
assert.equal(restored.sessions[0].position, 24);
assert.equal(restored.sessions[0].page, 3);
assert.equal(restored.sessions[0].index, 4, 'exact-question offset did not survive server restoration');
legacy.context.__accountId = 43;
await assert.rejects(saveSession(sessionInput, ctx), error => error.parameters && error.parameters.code === 'SESSION_CONFLICT');
await assert.rejects(saveSession(Object.assign({}, sessionInput, { sessionId: 'bad' }), ctx), error => error.parameters && error.parameters.code === 'INVALID_SESSION');

console.log('Catalog/question-set/session endpoint integration passed (legacy + normalized, 1/2-read metrics, ownership).');
