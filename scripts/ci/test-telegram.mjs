#!/usr/bin/env node
/* Dependency-free regression tests for Telegram identity and grading rules.
 * Run with: node scripts/ci/test-telegram.mjs
 * No Telegram, Turso, or other network service is contacted. */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
async function loadPure(relative) {
  const source = fs.readFileSync(path.join(ROOT, relative), 'utf8');
  return import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
}

const identity = await loadPure('backend/telegram/tgcloud/lib/identity.js');
const answers = await loadPure('backend/telegram/tgcloud/lib/answers.js');
const secret = '12345678901234567890123456789012';

// Compare the runtime-independent HMAC implementation with Node's crypto.
for (const [key, message] of [
  [secret, 'tilexam/account/v1/123456'],
  ['pässword-12345678901234567890123456', 'hello 🌍'],
  ['x'.repeat(100), 'abc'],
  ['secret-\ud800-12345678901234567890', 'unpaired surrogate']
]) {
  const expected = crypto.createHmac('sha256', key).update(message).digest('base64url');
  const actual = identity._test.base64Url(identity._test.hmacSha256Bytes(key, message));
  assert.equal(actual, expected, 'HMAC-SHA256 mismatch');
}
assert.equal(identity._test.utf8Bytes('é'.repeat(16)).length, 32);
assert.doesNotThrow(() => identity.assertIdentitySecret('é'.repeat(16)));
assert.throws(() => identity.assertIdentitySecret('short'), /at least 32/);
assert.throws(() => identity.normalizeTelegramId('-123'), /Invalid Telegram user id/);
assert.throws(() => identity.normalizeTelegramId('0'), /Invalid Telegram user id/);
assert.equal(identity.normalizeTelegramId('123456'), '123456');
assert.equal(identity.normalizeTelegramId('000123'), '123');

// Public automatic IDs are numeric, bounded, and not an incrementing sequence.
const ids = new Set();
for (let i = 0; i < 100; i++) {
  const id = identity.accountIdCandidate(String(1000 + i), secret, 0);
  assert.ok(Number.isInteger(id) && id >= 100000 && id <= 999999);
  ids.add(id);
}
assert.ok(ids.size > 90, 'account ID candidates should be well distributed');
assert.notEqual(identity.accountIdCandidate('1000', secret, 0), identity.accountIdCandidate('1000', secret, 1));

// Cumulative thresholds: 0, 100, 300, 600, 1000... XP.
assert.deepEqual([1, 2, 3, 4, 5].map(identity.xpForLevel), [0, 100, 300, 600, 1000]);
assert.equal(identity.levelForXp(0), 1);
assert.equal(identity.levelForXp(99), 1);
assert.equal(identity.levelForXp(100), 2);
assert.equal(identity.levelForXp(299), 2);
assert.equal(identity.levelForXp(300), 3);
assert.equal(identity.nextLevelXp(3), 600);

assert.equal(identity.XP_PER_CORRECT_ANSWER, 10);

const range = { type: 'integer', solution: { answer: { text: ['Correct answer is 890 to 900'] } } };
for (const [value, expected] of [['890', true], ['895', true], ['900', true], ['901', false], ['895abc', false]]) {
  assert.equal(answers.gradeAnswer(range, { type: 'integer', value }).correct, expected, value);
}
const alternatives = { type: 'integer', solution: { answer: { text: ['Correct answer is 3 or 9'] } } };
assert.equal(answers.gradeAnswer(alternatives, { value: '3' }).correct, true);
assert.equal(answers.gradeAnswer(alternatives, { value: '9' }).correct, true);
assert.equal(answers.gradeAnswer(alternatives, { value: '4' }).correct, false);
const ambiguous = { type: 'integer', solution: { answer: { text: ['Correct answer is 42. In 2024, 10 students chose 42.'] } } };
assert.equal(answers.gradingCapability(ambiguous).mode, 'self');
assert.equal(answers.gradeAnswer(ambiguous, { value: '10' }).gradeable, false);
const incidentalRange = { type: 'integer', solution: { answer: { text: ['Correct answer is 42. From 2020 to 2021, the formula changed.'] } } };
assert.equal(answers.gradingCapability(incidentalRange).mode, 'self');
const inferredMcq = { type: 'mcq', question: { options: [{ text: ['a'] }, { text: ['b'] }] }, solution: { text: ['Option (B) is correct'] } };
assert.deepEqual(answers.normalizeAnswer(inferredMcq).correctLabels, ['B']);
assert.equal(answers.normalizeAnswer(inferredMcq).answerInferred, true);
assert.equal(answers.gradeAnswer(inferredMcq, { values: ['B'] }).gradeable, false);
assert.equal(answers.gradingCapability(inferredMcq).mode, 'self');
const mcq = { type: 'mcq', question: { options: [
  { label: 'A', text: ['a'], correct: false },
  { label: 'B', text: ['b'], correct: true }
] } };
assert.equal(answers.gradeAnswer(mcq, { values: ['B'] }).correct, true);
assert.equal(answers.gradingCapability(mcq).mode, 'server');
const ambiguousMcq = { type: 'mcq', question: { options: [
  { label: 'A', text: ['a'], correct: true },
  { label: 'B', text: ['b'], correct: true }
] } };
assert.equal(answers.gradingCapability(ambiguousMcq).mode, 'self');
assert.equal(answers.gradeAnswer(ambiguousMcq, { values: ['A'] }).gradeable, false);
const unknownMcqKey = { type: 'mcq', question: { options: [{ label: 'A', text: ['a'] }] }, solution: { answer: { correct_options: ['Z'] } } };
assert.equal(answers.gradingCapability(unknownMcqKey).mode, 'self');
const subjective = { type: 'subjective', solution: { answer: { text: ['42'] } } };
assert.equal(answers.gradingCapability(subjective).mode, 'self');
assert.equal(answers.isValidNumericInput('12abc'), false);
assert.equal(answers.isValidNumericInput('-.5'), true);
assert.deepEqual(answers.optionLabels(mcq), ['A', 'B']);
assert.equal(answers.gradingCapability(answers.withQuestionType({ solution: { answer: { text: ['42'] } } }, 'integer')).answerType, 'integer');

console.log('Telegram identity/grading tests passed.');
