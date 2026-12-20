import vm from 'node:vm';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BACKEND = path.join(ROOT, 'backend', 'telegram', 'tgcloud');

const tables = { telegram_profiles: [], telegram_attempts: [] };
const column = key => ({ key });
const table = (name, keys) => ({ name, ...Object.fromEntries(keys.map(key => [key, column(key)])) });
const schema = {
  telegramProfiles: table('telegram_profiles', ['accountId','tgId','chatId','username','displayName','role','memberNumber','memberNumberStatus','memberNumberRequestedAt','memberNumberReviewedAt','memberNumberReviewedBy','xp','level','attemptCount','correctCount','currentStreak','longestStreak','lastActiveDay','createdAt','updatedAt','lastSeenAt']),
  telegramAttempts: table('telegram_attempts', ['id','accountId','questionUid','answer','correct','gradingMode','correctLabels','answerInferred','answerText','xpAwarded','marks','score','mode','createdAt'])
};
const ops = {
  eq: (col, value) => ({ op: 'eq', col, value }),
  and: (...conditions) => ({ op: 'and', conditions }),
  desc: col => ({ op: 'desc', col }),
  inArray: (col, values) => ({ op: 'in', col, values })
};
function matches(row, condition) {
  if (!condition) return true;
  if (condition.op === 'and') return condition.conditions.every(c => matches(row, c));
  if (condition.op === 'eq') return row[condition.col.key] === condition.value;
  if (condition.op === 'in') return condition.values.includes(row[condition.col.key]);
  return true;
}
const clone = row => row == null ? row : ({ ...row });
class Select {
  constructor(projection) { this.projection = projection; }
  from(table) {
    if (table.name === 'telegram_attempts' && !this.projection) {
      throw new Error('Attempt reads must use an explicit legacy/normalized projection');
    }
    this.table = table; return this;
  }
  where(condition) { this.condition = condition; return this; }
  orderBy(order) { this.order = order; return this; }
  limit(n) { this.limitN = n; return this; }
  rows() {
    let rows = tables[this.table.name].filter(row => matches(row, this.condition));
    if (this.order) rows = rows.slice().sort((a,b) => (a[this.order.col.key] - b[this.order.col.key]) * (this.order.op === 'desc' ? -1 : 1));
    if (this.limitN != null) rows = rows.slice(0, this.limitN);
    return rows.map(row => {
      if (!this.projection) return clone(row);
      return Object.fromEntries(Object.entries(this.projection).map(([key,col]) => [key, row[col.key]]));
    });
  }
  async all() { return this.rows(); }
  async get() { return this.rows()[0] || null; }
}
class Insert {
  constructor(table) { this.table = table; }
  values(values) { this.value = values; return this; }
  onConflictDoUpdate(config) { this.updateConflict = config; return this; }
  onConflictDoNothing(config) { this.ignoreConflict = config; return this; }
  returning(projection) { this.returningProjection = projection || true; return this; }
  async run() {
    const rows = tables[this.table.name];
    const value = this.value;
    const uniqueKeys = this.table.name === 'telegram_profiles' ? ['accountId','tgId','memberNumber'] : ['id'];
    const conflict = rows.find(row => uniqueKeys.some(key => value[key] != null && row[key] === value[key]));
    if (conflict) {
      if (this.updateConflict) {
        const target = this.updateConflict.target.key;
        if (conflict[target] !== value[target]) throw new Error('unique conflict');
        Object.assign(conflict, this.updateConflict.set);
        return this.returningProjection ? [clone(conflict)] : { rowsAffected: 1 };
      }
      if (this.ignoreConflict) return this.returningProjection ? [] : { rowsAffected: 0 };
      throw new Error('unique conflict');
    }
    const row = { ...value };
    rows.push(row);
    return this.returningProjection ? [clone(row)] : { rowsAffected: 1 };
  }
}
class Update {
  constructor(table) { this.table = table; }
  set(values) { this.values = values; return this; }
  where(condition) { this.condition = condition; return this; }
  async run() {
    let count = 0;
    tables[this.table.name].forEach(row => { if (matches(row, this.condition)) { Object.assign(row, this.values); count++; } });
    return { rowsAffected: count };
  }
}
const db = {
  select: projection => new Select(projection),
  insert: table => new Insert(table),
  update: table => new Update(table),
  $count: async table => tables[table.name].length,
  run: async (sql, params) => {
    const row = tables.telegram_profiles.find(row => row.accountId === params[':accountId']);
    if (!row) return { rowsAffected: 0 };
    if (sql.includes('attempt_count = attempt_count + 1')) {
      row.attemptCount++;
      row.correctCount += params[':correctDelta'];
      row.xp += params[':xpDelta'];
      row.updatedAt = params[':now']; row.lastSeenAt = params[':now'];
    } else throw new Error('Unexpected raw SQL: ' + sql);
    return { rowsAffected: 1 };
  }
};
const endpointQuestions = new Map();
const endpointMetadata = new Map();
const queryLog = [];
const feedQuestions = Array.from({ length: 10 }, (_, index) => ({
  uid: 'feed/q' + (index + 1), exam: 'JEE Main', year: 2026, paper_id: 'paper', paper_title: 'Paper',
  subject: 'Physics', number: index + 1, chapter: 'Units', type: 'mcq', difficulty: 'easy',
  data: { type: 'mcq', question: { options: [{ label: 'A', text: ['A'], correct: true }] }, solution: { answer: { correct_options: ['A'], text: ['A'] } } }
}));
const feedOffsets = [];
const turso = {
  configured: () => true,
  q: (sql, args = []) => ({ sql, args }),
  pipeline: async statements => statements.map(statement => {
    const { sql, args } = statement;
    if (sql.startsWith('SELECT COUNT(*) FROM questions q')) return { rows: [[feedQuestions.length]] };
    if (sql.startsWith('SELECT q.uid, q.exam, q.year, q.paper_id')) {
      const limit = args[args.length - 2];
      const offset = args[args.length - 1];
      feedOffsets.push(offset);
      const rows = feedQuestions.slice(offset, offset + limit).map(row => [
        row.uid, row.exam, row.year, row.paper_id, row.paper_title, row.subject, row.number,
        row.chapter, row.type, row.difficulty, JSON.stringify(row.data)
      ]);
      return { rows };
    }
    throw new Error('Unexpected Turso pipeline query: ' + sql);
  }),
  query: async (sql, args) => {
    queryLog.push({ sql, args: args.slice() });
    if (sql.startsWith('SELECT data, type FROM questions WHERE uid = ?')) {
      const raw = endpointQuestions.get(args[0]);
      return { rows: raw ? [[JSON.stringify(raw), raw.type || null]] : [] };
    }
    if (sql.startsWith('SELECT uid, data, type, exam, paper_id, subject FROM questions WHERE uid IN') ||
        sql.startsWith('SELECT uid, payload, type, exam, paper_id, subject FROM catalog_questions WHERE uid IN')) {
      return { rows: args.filter(uid => endpointQuestions.has(uid)).map(uid => {
        const raw = endpointQuestions.get(uid);
        const metadata = endpointMetadata.get(uid) || { exam: 'JEE Main', paperId: 'paper', subject: 'Physics', type: raw.type || 'mcq' };
        return [uid, JSON.stringify(raw), metadata.type || raw.type || null, metadata.exam, metadata.paperId, metadata.subject];
      }) };
    }
    if (sql.startsWith('SELECT uid, data, type FROM questions WHERE uid IN')) {
      return { rows: args.filter(uid => endpointQuestions.has(uid)).map(uid => {
        const raw = endpointQuestions.get(uid);
        return [uid, JSON.stringify(raw), raw.type || null];
      }) };
    }
    throw new Error('Unexpected Turso query: ' + sql);
  }
};
const context = vm.createContext({ console, __db: db, __ops: ops, __schema: schema, __turso: turso });
context.globalThis = context;
const cache = new Map();
function synthetic(identifier, source) {
  const mod = new vm.SourceTextModule(source, { context, identifier });
  cache.set(identifier, mod);
  return mod;
}
synthetic('sdk', `export const db = globalThis.__db; export class EndpointError extends Error { constructor(message, parameters) { super(message); this.parameters = parameters; } }`);
synthetic('sdk/db', `export const eq=globalThis.__ops.eq; export const and=globalThis.__ops.and; export const desc=globalThis.__ops.desc; export const inArray=globalThis.__ops.inArray;`);
synthetic('schema', `export const telegramProfiles=globalThis.__schema.telegramProfiles; export const telegramAttempts=globalThis.__schema.telegramAttempts;`);
synthetic('config', `export const ACCOUNT_ID_SECRET='12345678901234567890123456789012'; export const ADMIN_ID='999'; export let QUESTION_STORAGE='legacy'; export function setQuestionStorage(value) { QUESTION_STORAGE=value; } export function isAdmin(user) { return String(user && user.id) === ADMIN_ID; }`);
synthetic('turso', `export const configured=globalThis.__turso.configured; export const query=globalThis.__turso.query; export const pipeline=globalThis.__turso.pipeline; export const q=globalThis.__turso.q;`);
async function load(filename) {
  if (cache.has(filename)) return cache.get(filename);
  const mod = new vm.SourceTextModule(fs.readFileSync(filename, 'utf8'), { context, identifier: filename });
  cache.set(filename, mod);
  await mod.link(async (specifier, referencing) => {
    if (specifier === 'sdk' || specifier === 'sdk/db') return cache.get(specifier);
    if (specifier === '../schema.js') return cache.get('schema');
    if (specifier === './turso-config.js' || specifier === '../lib/turso-config.js') return cache.get('config');
    if (specifier === '../lib/turso.js' || specifier === './turso.js') return cache.get('turso');
    if (specifier.startsWith('.')) {
      return load(path.resolve(path.dirname(referencing.identifier), specifier));
    }
    throw new Error('Unexpected import ' + specifier + ' from ' + referencing.identifier);
  });
  return mod;
}
const usersModule = await load(path.join(BACKEND, 'lib', 'users.js'));
await usersModule.evaluate();
const users = usersModule.namespace;
const legacyAttemptProjection = users.attemptProjection();
assert.equal('marks' in legacyAttemptProjection, false, 'legacy projection selected unmigrated marks');
assert.equal('score' in legacyAttemptProjection, false, 'legacy projection selected unmigrated score');
assert.equal('marks' in users.attemptProjection(false), false);
const telegramUser = { id: 123456, first_name: 'Ada', last_name: 'Lovelace', username: 'ada' };
const profile = await users.ensureTelegramProfile(telegramUser, { id: 777 });
assert.ok(Number.isInteger(profile.accountId));
assert.equal(profile.username, 'ada');
assert.equal(profile.tgId, '123456');
const publicView = users.publicProfile(profile, telegramUser);
assert.equal(publicView.accountId, profile.accountId);
assert.equal(publicView.username, 'ada');
for (const privateKey of ['tgId','chatId','ACCOUNT_ID_SECRET']) assert.equal(JSON.stringify(publicView).includes(privateKey), false, privateKey);
const originalId = profile.accountId;
const refreshed = await users.ensureTelegramProfile({ ...telegramUser, username: 'ada_new', first_name: 'Ada' }, { id: 777 });
assert.equal(refreshed.accountId, originalId);
assert.equal(refreshed.username, 'ada_new');
assert.equal(refreshed.xp, 0);
const other = await users.ensureTelegramProfile({ id: 987654, first_name: 'Grace' }, null);
assert.notEqual(other.accountId, originalId);

const input = { attemptId: 'attempt_0001', questionUid: 'jee/q1', answer: { type: 'choice', values: ['A'] }, mode: 'practice' };
const first = await users.appendAttempt(refreshed, telegramUser, input, { gradeable: true, correct: true });
assert.equal(first.duplicate, false);
assert.equal(first.attempt.xpAwarded, 10);
assert.equal(first.profile.progress.xp, 10);
assert.equal(first.profile.progress.xpPerCorrectAnswer, 10);
assert.equal(first.profile.progress.attempts, 1);
assert.equal(first.profile.progress.correct, 1);
const duplicate = await users.appendAttempt(refreshed, telegramUser, input, { gradeable: true, correct: false });
assert.equal(duplicate.duplicate, true);
assert.equal(duplicate.attempt.correct, true);
assert.equal(duplicate.attempt.xpAwarded, 10);
assert.equal(duplicate.profile.progress.xp, 10);
assert.equal(duplicate.profile.progress.attempts, 1);
await assert.rejects(users.appendAttempt(refreshed, telegramUser, { ...input, questionUid: 'jee/other' }, { gradeable: true, correct: true }), error => error.parameters && error.parameters.code === 'ATTEMPT_CONFLICT');
let incorrectAward = null;
for (let i = 2; i <= 10; i++) {
  const result = await users.appendAttempt(refreshed, telegramUser, { ...input, attemptId: 'attempt_' + String(i).padStart(4,'0') }, { gradeable: true, correct: i % 2 === 0 });
  if (i === 3) incorrectAward = result.attempt.xpAwarded;
}
assert.equal(incorrectAward, 0);
const afterMistakes = await users.profilePayload(await users.ensureTelegramProfile(telegramUser, null), telegramUser);
assert.equal(afterMistakes.progress.xp, 60);
assert.equal(afterMistakes.progress.level, 1);
assert.equal(afterMistakes.progress.attempts, 10);
assert.equal(afterMistakes.progress.correct, 6);
const self = await users.appendAttempt(refreshed, telegramUser, { ...input, attemptId: 'attempt_self', answer: { type: 'self', selfCorrect: true } }, { gradeable: false, correct: true });
assert.equal(self.attempt.gradingMode, 'self');
assert.equal(self.attempt.xpAwarded, 0);
assert.equal(self.profile.progress.xp, 60);
assert.equal(self.profile.progress.attempts, 11);
for (let i = 0; i < 4; i++) {
  await users.appendAttempt(refreshed, telegramUser, { ...input, attemptId: 'attempt_level_' + i }, { gradeable: true, correct: true });
}
const leveled = await users.profilePayload(await users.ensureTelegramProfile(telegramUser, null), telegramUser);
assert.equal(leveled.progress.xp, 100);
assert.equal(leveled.progress.level, 2);
assert.equal(leveled.progress.attempts, 15);

// Exercise the actual endpoint modules with the same offline SDK double.
const mcqUid = 'endpoint/mcq';
endpointQuestions.set(mcqUid, {
  type: 'mcq',
  question: { options: [
    { label: 'A', text: ['Wrong'], correct: false },
    { label: 'B', text: ['Right'], correct: true }
  ] },
  solution: { answer: { correct_options: ['B'], text: ['B'] } }
});
const recordModule = await load(path.join(BACKEND, 'endpoints', 'recordAttempt.js'));
await recordModule.evaluate();
const record = recordModule.namespace.default;
const ctx = { initData: { user: telegramUser, chat: { id: 777 } } };
const beforeEndpoint = (await users.ensureTelegramProfile(telegramUser, null)).attemptCount;
const endpointResult = await record({
  attemptId: 'endpoint_0001', questionUid: mcqUid, mode: 'practice',
  answer: { type: 'choice', values: ['B'] }
}, ctx);
assert.equal(endpointResult.attempt.correct, true);
assert.equal(endpointResult.attempt.gradingMode, 'server');
assert.equal(endpointResult.attempt.xpAwarded, 10);
assert.deepEqual(Array.from(endpointResult.correctLabels), ['B']);
assert.equal(endpointResult.progress.attempts, beforeEndpoint + 1);
endpointQuestions.set(mcqUid, {
  type: 'mcq',
  question: { options: [
    { label: 'A', text: ['New key'], correct: true },
    { label: 'B', text: ['Old key'], correct: false }
  ] },
  solution: { answer: { correct_options: ['A'], text: ['New explanation'] } }
});
const replayAfterCorpusEdit = await record({
  attemptId: 'endpoint_0001', questionUid: mcqUid, mode: 'practice',
  answer: { type: 'choice', values: ['B'] }
}, ctx);
assert.equal(replayAfterCorpusEdit.duplicate, true);
assert.equal(replayAfterCorpusEdit.attempt.correct, true);
assert.equal(replayAfterCorpusEdit.attempt.xpAwarded, 10);
assert.equal(replayAfterCorpusEdit.progress.xp, endpointResult.progress.xp);
assert.deepEqual(Array.from(replayAfterCorpusEdit.correctLabels), ['B']);
assert.equal(replayAfterCorpusEdit.answerText, endpointResult.answerText);
assert.equal(replayAfterCorpusEdit.progress.attempts, beforeEndpoint + 1);
await assert.rejects(record({
  attemptId: 'endpoint_0002', questionUid: mcqUid, mode: 'practice',
  answer: { type: 'choice', values: ['Z'] }
}, ctx), error => error.parameters && error.parameters.code === 'INVALID_ANSWER');
assert.equal((await users.ensureTelegramProfile(telegramUser, null)).attemptCount, beforeEndpoint + 1);
endpointQuestions.delete(mcqUid);
const replayDeletedQuestion = await record({
  attemptId: 'endpoint_0001', questionUid: mcqUid, mode: 'practice',
  answer: { type: 'choice', values: ['B'] }
}, ctx);
assert.equal(replayDeletedQuestion.duplicate, true);
assert.equal(replayDeletedQuestion.attempt.correct, true);
assert.equal(replayDeletedQuestion.attempt.xpAwarded, 10);
assert.equal(replayDeletedQuestion.progress.attempts, beforeEndpoint + 1);

const wrongUid = 'endpoint/wrong';
endpointQuestions.set(wrongUid, { type: 'mcq', question: { options: [
  { label: 'A', text: ['Wrong'], correct: false },
  { label: 'B', text: ['Right'], correct: true }
] } });
const wrongResult = await record({
  attemptId: 'endpoint_0005', questionUid: wrongUid, mode: 'practice',
  answer: { type: 'choice', values: ['A'] }
}, ctx);
assert.equal(wrongResult.attempt.correct, false);
assert.equal(wrongResult.attempt.gradingMode, 'server');
assert.equal(wrongResult.attempt.xpAwarded, 0);
assert.equal(wrongResult.progress.xp, endpointResult.progress.xp);

const inferredUid = 'endpoint/inferred';
endpointQuestions.set(inferredUid, {
  type: 'mcq',
  question: { options: [{ label: 'A', text: ['A'] }, { label: 'B', text: ['B'] }] },
  solution: { text: ['Option (B) is correct'] }
});
await assert.rejects(record({
  attemptId: 'endpoint_0006', questionUid: inferredUid, mode: 'practice',
  answer: { type: 'choice', values: ['B'] }
}, ctx), error => error.parameters && error.parameters.code === 'SELF_ASSESSMENT_REQUIRED');
const inferredSelf = await record({
  attemptId: 'endpoint_0007', questionUid: inferredUid, mode: 'practice',
  answer: { type: 'self', selfCorrect: true, response: { type: 'choice', values: ['B'] } }
}, ctx);
assert.equal(inferredSelf.attempt.gradingMode, 'self');
assert.equal(inferredSelf.attempt.gradeable, false);
assert.equal(inferredSelf.attempt.xpAwarded, 0);
assert.equal(inferredSelf.progress.xp, endpointResult.progress.xp);

const integerUid = 'endpoint/integer';
endpointQuestions.set(integerUid, { type: 'integer', solution: { answer: { text: ['Correct answer is 42'] } } });
await assert.rejects(record({
  attemptId: 'endpoint_0003', questionUid: integerUid, mode: 'practice',
  answer: { type: 'integer', value: '12abc' }
}, ctx), error => error.parameters && error.parameters.code === 'INVALID_ANSWER');
const integerResult = await record({
  attemptId: 'endpoint_0004', questionUid: integerUid, mode: 'practice',
  answer: { type: 'integer', value: '42' }
}, ctx);
assert.equal(integerResult.attempt.correct, true);
assert.equal(integerResult.attempt.xpAwarded, 10);
assert.equal(integerResult.progress.attempts, beforeEndpoint + 4);

const attemptsModule = await load(path.join(BACKEND, 'endpoints', 'getAttempts.js'));
await attemptsModule.evaluate();
const restored = await attemptsModule.namespace.default({ questionUids: [mcqUid, integerUid] }, ctx);
assert.equal(restored.attempts.length, 2);
const restoredMcq = restored.attempts.find(attempt => attempt.questionUid === mcqUid);
assert.equal(restoredMcq.answer.values[0], 'B');
assert.equal(restoredMcq.correct, true);
assert.deepEqual(Array.from(restoredMcq.correctLabels), ['B']);
assert.equal(restoredMcq.answerText, endpointResult.answerText);
const restoredInteger = restored.attempts.find(attempt => attempt.questionUid === integerUid);
assert.equal(restoredInteger.answer.value, '42');

// Real batch endpoint + real profile/attempt repository: one Turso key read,
// server grading, idempotent replay, and one final profile assembly.
const batchMcq = 'endpoint/batch-mcq';
const batchInteger = 'endpoint/batch-integer';
endpointQuestions.set(batchMcq, { type: 'mcq', question: { options: [
  { label: 'A', text: ['Right'], correct: true }, { label: 'B', text: ['Wrong'], correct: false }
] }, solution: { answer: { correct_options: ['A'], text: ['A'] } } });
endpointQuestions.set(batchInteger, { type: 'integer', solution: { answer: { text: ['Correct answer is 42'] } } });
const batchModule = await load(path.join(BACKEND, 'endpoints', 'recordAttempts.js'));
await batchModule.evaluate();
const batchRecord = batchModule.namespace.default;
const batchInput = { attempts: [
  { attemptId: 'batch_0001', questionUid: batchMcq, mode: 'practice', answer: { type: 'choice', values: ['A'] } },
  { attemptId: 'batch_0002', questionUid: batchInteger, mode: 'practice', answer: { type: 'integer', value: '42' } }
] };
const beforeBatch = await users.ensureTelegramProfile(telegramUser, null);
const beforeBatchQueries = queryLog.length;
const batchResult = await batchRecord(batchInput, ctx);
assert.equal(batchResult.attempts.length, 2);
assert.equal(batchResult.attempts.every(attempt => attempt.attempt.correct && attempt.attempt.gradingMode === 'server'), true);
assert.equal(batchResult.readRoundTrips, 1);
assert.equal(queryLog.length - beforeBatchQueries, 1, 'batch did not use exactly one Turso query');
assert.equal(batchResult.progress.attempts, beforeBatch.attemptCount + 2);
assert.equal(batchResult.progress.xp, beforeBatch.xp + 20);
const beforeReplayQueries = queryLog.length;
const batchReplay = await batchRecord(batchInput, ctx);
assert.equal(batchReplay.attempts.every(attempt => attempt.duplicate), true);
assert.equal(batchReplay.readRoundTrips, 0);
assert.equal(queryLog.length, beforeReplayQueries, 'idempotent batch replay re-read question keys');
assert.equal(batchReplay.progress.attempts, batchResult.progress.attempts);
assert.equal(batchReplay.progress.xp, batchResult.progress.xp);

// Normalized single-answer grading restores slim type + the exact NEET
// subject/question marking exception, then replays its immutable score snapshot.
cache.get('config').namespace.setQuestionStorage('normalized');
const normalizedAttemptProjection = users.attemptProjection();
assert.ok(normalizedAttemptProjection.marks && normalizedAttemptProjection.score,
  'normalized replay projection omitted marking snapshots');
assert.equal('marks' in users.attemptProjection(false), false, 'profile projection selected unnecessary snapshots');
const normalizedUid = 'neet/neet-2020-phase-1/s28BcYqNxliI1TaJMc1kiue8qv9';
endpointMetadata.set(normalizedUid, { exam: 'NEET', paperId: 'neet-2020-phase-1', subject: 'Chemistry', type: 'mcq' });
endpointQuestions.set(normalizedUid, { id: 's28BcYqNxliI1TaJMc1kiue8qv9', question: { options: [
  { label: 'A', text: ['Right'], correct: true }, { label: 'B', text: ['Wrong'], correct: false }
] }, solution: { answer: { correct_options: ['A'], text: ['A'] } } });
const normalizedInput = { attemptId: 'normalized_0001', questionUid: normalizedUid, mode: 'practice', answer: { type: 'choice', values: ['B'] } };
const normalizedResult = await record(normalizedInput, ctx);
assert.equal(normalizedResult.attempt.correct, false);
assert.deepEqual(Array.from(normalizedResult.attempt.marks), [4, -1.33]);
assert.equal(normalizedResult.attempt.score, -1.33);
assert.equal(normalizedResult.attempt.xpAwarded, 0);
assert.ok(queryLog.at(-1).sql.startsWith('SELECT uid, payload, type, exam, paper_id, subject FROM catalog_questions'));
const normalizedReplayQueries = queryLog.length;
endpointQuestions.delete(normalizedUid);
const normalizedReplay = await record(normalizedInput, ctx);
assert.equal(normalizedReplay.duplicate, true);
assert.deepEqual(Array.from(normalizedReplay.attempt.marks), [4, -1.33]);
assert.equal(normalizedReplay.attempt.score, -1.33);
assert.equal(queryLog.length, normalizedReplayQueries, 'normalized replay re-read a deleted slim row');

// A pre-snapshot attempt still restores its key through the normalized store.
const oldNormalizedUid = 'neet/neet-2020-phase-1/old-question';
endpointMetadata.set(oldNormalizedUid, { exam: 'NEET', paperId: 'neet-2020-phase-1', subject: 'Chemistry', type: 'mcq' });
endpointQuestions.set(oldNormalizedUid, { id: 'old-question', question: { options: [
  { label: 'A', text: ['Right'], correct: true }, { label: 'B', text: ['Wrong'], correct: false }
] }, solution: { answer: { correct_options: ['A'], text: ['A'] } } });
tables.telegram_attempts.push({ id: 'normalized_old1', accountId: originalId, questionUid: oldNormalizedUid,
  answer: { type: 'choice', values: ['A'] }, correct: true, gradingMode: 'server', correctLabels: null,
  answerInferred: null, answerText: null, xpAwarded: 0, mode: 'practice', createdAt: 1 });
const oldNormalizedRestore = await attemptsModule.namespace.default({ questionUids: [oldNormalizedUid] }, ctx);
assert.deepEqual(Array.from(oldNormalizedRestore.attempts[0].correctLabels), ['A']);
assert.ok(queryLog.at(-1).sql.startsWith('SELECT uid, payload, type, exam, paper_id, subject FROM catalog_questions'));
tables.telegram_attempts.pop();

// Normalized batches use one catalog query and preserve both a question
// exception and a paper default that differs from the JEE Advanced exam default.
endpointQuestions.set(normalizedUid, { id: 's28BcYqNxliI1TaJMc1kiue8qv9', question: { options: [
  { label: 'A', text: ['Right'], correct: true }, { label: 'B', text: ['Wrong'], correct: false }
] }, solution: { answer: { correct_options: ['A'], text: ['A'] } } });
const normalizedJeeUid = 'jee-advanced/iit-jee-1978/normalized-jee';
endpointMetadata.set(normalizedJeeUid, { exam: 'JEE Advanced', paperId: 'iit-jee-1978', subject: 'Physics', type: 'mcq' });
endpointQuestions.set(normalizedJeeUid, { id: 'normalized-jee', question: { options: [
  { label: 'A', text: ['Right'], correct: true }, { label: 'B', text: ['Wrong'], correct: false }
] }, solution: { answer: { correct_options: ['A'], text: ['A'] } } });
const normalizedBatchInput = { attempts: [
  { attemptId: 'normalized_batch_1', questionUid: normalizedUid, mode: 'practice', answer: { type: 'choice', values: ['A'] } },
  { attemptId: 'normalized_batch_2', questionUid: normalizedJeeUid, mode: 'practice', answer: { type: 'choice', values: ['A'] } }
] };
const normalizedBatchQueries = queryLog.length;
const normalizedBatch = await batchRecord(normalizedBatchInput, ctx);
assert.equal(normalizedBatch.readRoundTrips, 1);
assert.equal(queryLog.length - normalizedBatchQueries, 1);
assert.ok(queryLog.at(-1).sql.startsWith('SELECT uid, payload, type, exam, paper_id, subject FROM catalog_questions'));
assert.deepEqual(Array.from(normalizedBatch.attempts[0].attempt.marks), [4, -1.33]);
assert.deepEqual(Array.from(normalizedBatch.attempts[1].attempt.marks), [4, 0]);
assert.deepEqual(Array.from(normalizedBatch.attempts, item => item.attempt.score), [4, 4]);
const normalizedBatchReplayQueries = queryLog.length;
endpointQuestions.delete(normalizedUid); endpointQuestions.delete(normalizedJeeUid);
const normalizedBatchReplay = await batchRecord(normalizedBatchInput, ctx);
assert.equal(normalizedBatchReplay.readRoundTrips, 0);
assert.equal(queryLog.length, normalizedBatchReplayQueries);
assert.deepEqual(Array.from(normalizedBatchReplay.attempts, item => item.attempt.score), [4, 4]);
cache.get('config').namespace.setQuestionStorage('legacy');
assert.equal('marks' in users.attemptProjection(), false, 'legacy mode did not restore its safe projection');

const feedModule = await load(path.join(BACKEND, 'endpoints', 'getQuestions.js'));
await feedModule.evaluate();
feedOffsets.length = 0;
const adminFeed = await feedModule.namespace.default({ exam: 'JEE Main', page: 99 }, {
  initData: { user: { id: 999, first_name: 'Admin' }, chat: null }
});
assert.equal(adminFeed.page, 2);
assert.equal(adminFeed.pages, 2);
assert.equal(adminFeed.total, 10);
assert.equal(adminFeed.hasMore, false);
assert.deepEqual(Array.from(adminFeed.questions, question => question.uid), ['feed/q9', 'feed/q10']);
assert.deepEqual(feedOffsets, [784, 8]);

// Anonymous profiles never use the private Telegram ID as a display name.
const anonymous = await users.ensureTelegramProfile({ id: 424242 }, null);
assert.equal(anonymous.displayName, 'Telegram learner');
assert.equal(users.publicProfile(anonymous, { id: 424242 }).displayName, 'Telegram learner');

// A database fault is not an ID collision and must not trigger 100 retries.
const originalInsert = db.insert;
let failedProfileWrites = 0;
db.insert = table => {
  const builder = originalInsert(table);
  if (table.name === 'telegram_profiles') {
    builder.run = async () => { failedProfileWrites++; throw new Error('fixture database unavailable'); };
  }
  return builder;
};
await assert.rejects(users.ensureTelegramProfile({ id: 555555, first_name: 'Fault' }, null), error => error.parameters && error.parameters.code === 'IDENTITY_ERROR');
assert.equal(failedProfileWrites, 1);
db.insert = originalInsert;

console.log('mock profile/attempt/XP/endpoint integration OK', { accountId: originalId, otherId: other.accountId, xp: integerResult.progress.xp, level: integerResult.progress.level });
