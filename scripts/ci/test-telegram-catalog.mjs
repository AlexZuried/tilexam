#!/usr/bin/env node
/* Pure catalog/date/slim-payload rules + exhaustive frontend marking parity.
 * No SDK, Telegram, Turso, network, or production credentials are used. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
async function loadPure(relative) {
  const source = fs.readFileSync(path.join(ROOT, relative), 'utf8');
  return import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
}
const catalog = await loadPure('backend/telegram/tgcloud/lib/catalog.js');
const asModule = source => 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
const generatedMarkingModule = asModule(fs.readFileSync(path.join(ROOT, 'backend', 'telegram', 'tgcloud', 'lib', 'marking-schemes.js'), 'utf8'));
const serverMarkingSource = fs.readFileSync(path.join(ROOT, 'backend', 'telegram', 'tgcloud', 'lib', 'marking.js'), 'utf8')
  .replace("from './marking-schemes.js'", "from '" + generatedMarkingModule + "'");
const serverMarking = await import(asModule(serverMarkingSource));

// The schema-only importer is intentionally standalone. Execute its duplicated
// pure helper block and compare it with the backend rules on representative
// dates, shifts, kinds, chapter spellings, and unknown-field preservation.
const importerSource = fs.readFileSync(path.join(ROOT, 'scripts', 'turso', 'upload.mjs'), 'utf8');
const helperStart = importerSource.indexOf('function chapterKey(value)');
const helperEnd = importerSource.indexOf('/* Resolve a public URL path');
assert.ok(helperStart >= 0 && helperEnd > helperStart, 'standalone importer helper block moved');
const importerHelpers = await import(asModule(importerSource.slice(helperStart, helperEnd) +
  '\nexport { chapterKey, chapterName, questionNumber, parsePaperDate, paperShift, paperKind, slimPayload };'));
for (const value of [null, '', ' ', '1', ' 2.5 ', '1e2', '12abc', 'abc', Number.MAX_SAFE_INTEGER]) {
  assert.equal(importerHelpers.questionNumber(value), catalog.questionNumber(value), 'importer questionNumber drift: ' + value);
}
assert.equal(catalog.questionNumber(''), Number.MAX_SAFE_INTEGER);
assert.equal(catalog.questionNumber('abc'), Number.MAX_SAFE_INTEGER);
assert.equal(catalog.questionNumber(' 2.5 '), 2.5);
assert.equal(catalog.questionNumber('1e2'), 100);
for (const value of [null, '', 'Units & Measurements', 'units and measurements', '  Heat   and Thermodynamics  ', 'Γενική']) {
  assert.equal(importerHelpers.chapterKey(value), catalog.chapterKey(value), 'importer chapterKey drift: ' + value);
  assert.equal(importerHelpers.chapterName(value), catalog.chapterName(value), 'importer chapterName drift: ' + value);
}
for (const value of [null, '', '2024', '2026-02-28', '2026-02-30', 'Wed, Apr 8, 2026 9:30 AM', '8 April 2026 9:30 PM', 'Sun, May 17, 2026 9:00 AM', 'not a date']) {
  assert.equal(importerHelpers.parsePaperDate(value), catalog.parsePaperDate(value), 'importer parsePaperDate drift: ' + value);
}
for (const paper of [{}, { title: 'JEE Main Morning Shift' }, { title: 'NEET Phase 2' }, { title: 'Re-examination' }, { title: 'UPSC Mains' }, { title: 'JEE Main Online' }, { title: 'IIT JEE Offline' }, { title: 'SSC CGL Practice' }]) {
  assert.deepEqual(importerHelpers.paperShift(paper), catalog.paperShift(paper), 'importer paperShift drift');
  assert.equal(importerHelpers.paperKind(paper), catalog.paperKind(paper), 'importer paperKind drift');
}

assert.equal(catalog.parsePaperDate('Wed, Apr 8, 2026 9:30 AM'), 1775640600000);
assert.equal(catalog.parsePaperDate('Sun, May 17, 2026 9:00 AM'), 1779008400000);
assert.equal(catalog.parsePaperDate('2024'), 1704067200000);
assert.equal(catalog.parsePaperDate('8 April 2026 9:30 PM'), Date.UTC(2026, 3, 8, 21, 30));
assert.equal(catalog.parsePaperDate('2026-02-28'), Date.UTC(2026, 1, 28));
assert.equal(catalog.parsePaperDate('2026-02-30'), null, 'invalid calendar day must not roll over');
assert.equal(catalog.parsePaperDate('not a date'), null);
assert.equal(catalog.chapterKey(' Units & Measurements '), 'units-and-measurements');
assert.equal(catalog.chapterKey('units and measurements'), 'units-and-measurements');
assert.notEqual(catalog.chapterKey('general'), '');

const morning = { exam: 'JEE Main', year: '2026', paper_id: 'morning', title: 'JEE Main Morning Shift', date: '2026-01-01' };
const evening = { exam: 'JEE Main', year: '2026', paper_id: 'evening', title: 'JEE Main Evening Shift', date: '2026-01-01' };
const older = { exam: 'JEE Main', year: '2025', paper_id: 'older', title: 'Older', date: '2025-01-01' };
const unknown = { exam: 'JEE Main', year: '2024', paper_id: 'unknown', title: 'Unknown', date: 'not supplied' };
const sorted = [older, unknown, morning, evening].sort(catalog.comparePapersNewest).map(paper => paper.paper_id);
assert.deepEqual(sorted, ['evening', 'morning', 'older', 'unknown']);
const tieA = { exam: 'JEE Main', year: '2026', paper_id: 'paper-a', title: 'Same Evening Shift', date: '2026-01-01' };
const tieB = { exam: 'JEE Main', year: '2026', paper_id: 'paper-b', title: 'Same Evening Shift', date: '2026-01-01' };
assert.deepEqual([tieA, tieB].sort(catalog.comparePapersNewest).map(paper => paper.paper_id), ['paper-b', 'paper-a'],
  'date/shift/year ties need the same deterministic descending paper-id rule in SQL and JS');
const numberPaper = { exam: 'JEE Main', year: '2026', paper_id: 'p', title: 'Paper', date: '2026-01-01' };
const numberRows = [
  { uid: 'blank', paper_id: 'p', exam: 'JEE Main', year: '2026', number: '' },
  { uid: 'decimal', paper_id: 'p', exam: 'JEE Main', year: '2026', number: '2.5' },
  { uid: 'one', paper_id: 'p', exam: 'JEE Main', year: '2026', number: '1' },
  { uid: 'bad', paper_id: 'p', exam: 'JEE Main', year: '2026', number: 'abc' }
];
assert.deepEqual(numberRows.sort((a, b) => catalog.compareQuestionsNewest(a, b, new Map([['p', numberPaper]]))).map(row => row.uid),
  ['one', 'decimal', 'bad', 'blank'], 'blank/invalid numbers must sort last with UID tie-breaking');
assert.equal(catalog.paperShift({ title: 'NEET 2022 Phase 2' }).label, 'Phase 2');
assert.equal(catalog.paperKind({ title: 'JEE Main 2026 Online' }), 'online');
assert.equal(catalog.paperKind({ title: 'IIT JEE Offline' }), 'offline');

const defaultSelection = catalog.normalizeSelection({ mode: 'chapter', exam: 'JEE Main', subject: 'Physics', chapter: 'Units & Measurements' });
assert.equal(defaultSelection.limit, 10, 'default page size must be 10');
assert.equal(defaultSelection.chapter, 'units-and-measurements');
assert.equal(catalog.normalizeSelection({ mode: 'chapter', exam: 'JEE Main', subject: 'Physics', chapter: 'units', limit: 1 }).limit, 1);
assert.equal(catalog.normalizeSelection({ mode: 'chapter', exam: 'JEE Main', subject: 'Physics', chapter: 'units', limit: 8 }).limit, 8);
assert.equal(catalog.normalizeSelection({ mode: 'chapter', exam: 'JEE Main', subject: 'Physics', chapter: 'units', limit: 99 }).limit, 10);
assert.equal(catalog.normalizeSelection({ mode: 'paper', exam: 'JEE Main', paperId: 'p1', questionType: 'mcqm' }).questionType, 'mcqm');
assert.equal(catalog.normalizeSelection({ mode: 'chapter', exam: 'JEE Main', subject: 'Physics' }), null);
assert.equal(catalog.normalizeSelection({ mode: 'paper', exam: 'JEE Main' }), null);
assert.equal(catalog.normalizeSelection({ mode: 'chapter', exam: 'JEE Main', subject: 'Physics', chapter: 'units', questionType: 'bad type!' }), null);

const exceptional = {
  id: 'q95', type: 'mcq', marks: [4, -1.33], chapter: 'structure-of-atom',
  question: { text: ['Question'] }, solution: { answer: { text: ['Answer'] } },
  detail_page: 'preserve-me', additional_chapters: ['also-preserve'], source: 'source-metadata'
};
const slim = catalog.slimPayload(exceptional);
assert.equal(Object.hasOwn(slim, 'marks'), false);
assert.equal(Object.hasOwn(slim, 'chapter'), false);
assert.equal(Object.hasOwn(slim, 'type'), false);
assert.equal(slim.detail_page, 'preserve-me');
assert.deepEqual(slim.additional_chapters, ['also-preserve']);
assert.equal(slim.source, 'source-metadata');
assert.deepEqual(slim.solution, exceptional.solution);
assert.deepEqual(exceptional.marks, [4, -1.33], 'slim conversion mutated source data');
assert.deepEqual(importerHelpers.slimPayload(exceptional), slim, 'importer slimPayload drift');
assert.deepEqual(serverMarking.resolveMarks('NEET', 'neet-2020-phase-1', 'Chemistry', 's28BcYqNxliI1TaJMc1kiue8qv9', [2, -2], false), [2, -2], 'legacy source marks must win');
assert.deepEqual(serverMarking.resolveMarks('NEET', 'neet-2020-phase-1', 'Chemistry', 's28BcYqNxliI1TaJMc1kiue8qv9', null, true), [4, -1.33]);
assert.deepEqual(serverMarking.scoreForGrade({ gradeable: true, correct: false }, [4, -1.33]), { marks: [4, -1.33], score: -1.33 });

// Exhaustively resolve the exact frontend lookup algorithm against every source
// question. This protects mixed papers and exceptional negative marking.
const marking = JSON.parse(fs.readFileSync(path.join(ROOT, 'frontend', 'marking-schemes.json'), 'utf8'));
const slug = value => String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'untitled';
const expectedMarks = q => Array.isArray(q.marks) && q.marks.length === 2 && q.marks.every(Number.isFinite) ? q.marks.map(Number) : [1, 0];
let checked = 0, exceptions = 0, neetException = false;
function checkQuestion(exam, paper, subject, q) {
  const paperRule = marking.papers[slug(exam) + '/' + paper.id] || {};
  const exception = paperRule.exceptions && paperRule.exceptions[subject + '/' + q.id];
  const key = exception || paperRule.default || marking.exams[exam];
  const actual = marking.schemes[key];
  const expected = expectedMarks(q);
  assert.deepEqual(actual, expected, 'frontend marking mismatch: ' + exam + '/' + paper.id + '/' + subject + '/' + q.id);
  assert.deepEqual(serverMarking.resolveMarks(exam, paper.id, subject, q.id, null, true), expected,
    'server marking mismatch: ' + exam + '/' + paper.id + '/' + subject + '/' + q.id);
  if (exception) exceptions++;
  if (exam === 'NEET' && paper.id === 'neet-2020-phase-1' && q.id === 's28BcYqNxliI1TaJMc1kiue8qv9') {
    assert.deepEqual(actual, [4, -1.33]);
    neetException = true;
  }
  checked++;
}
const dataDir = path.join(ROOT, 'frontend', 'data');
const resolve = relative => {
  const direct = path.join(ROOT, relative);
  return fs.existsSync(direct) ? direct : path.join(ROOT, 'frontend', relative);
};
const manifest = JSON.parse(fs.readFileSync(resolve('data/banks/index.json'), 'utf8'));
for (const [exam, years] of Object.entries(manifest.years || {})) {
  for (const [year, meta] of Object.entries(years)) {
    const bank = JSON.parse(fs.readFileSync(resolve(meta.file), 'utf8'));
    for (const paper of ((bank.questions || {})[exam] || {})[year] || []) {
      for (const [subject, questions] of Object.entries(paper.subjects || {})) for (const q of questions || []) checkQuestion(exam, paper, subject, q);
    }
  }
}
for (const name of fs.readdirSync(dataDir).sort()) {
  if (!name.startsWith('general-') || !name.endsWith('.json')) continue;
  const bank = JSON.parse(fs.readFileSync(path.join(dataDir, name), 'utf8'));
  for (const [exam, years] of Object.entries(bank.questions || {})) {
    for (const papers of Object.values(years)) for (const paper of papers || []) {
      for (const [subject, questions] of Object.entries(paper.subjects || {})) for (const q of questions || []) checkQuestion(exam, paper, subject, q);
    }
  }
}
assert.equal(checked, 31432);
assert.equal(exceptions, 3007);
assert.equal(neetException, true);
console.log('Catalog/importer parity passed; frontend + server marking matched all ' + checked.toLocaleString() + ' questions and ' + exceptions.toLocaleString() + ' exceptions.');
