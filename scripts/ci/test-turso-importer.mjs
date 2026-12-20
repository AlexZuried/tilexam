#!/usr/bin/env node
/* Offline importer regression tests. The only HTTP server is a loopback mock;
   no Turso credentials, production data, or external network are used. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const IMPORTER = path.join(ROOT, 'scripts', 'turso', 'upload.mjs');
const FAKE_TOKEN = 'offline_importer_test_token';
const calls = [];
let paperRows = 0;
let questionRows = 0;
let catalogPaperRows = 0;
let catalogQuestionRows = 0;
let catalogChapterRows = 0;

function encodeCell(value) {
  return { type: 'integer', value: String(value) };
}

const server = http.createServer((req, res) => {
  let text = '';
  req.setEncoding('utf8');
  req.on('data', chunk => { text += chunk; });
  req.on('end', () => {
    try {
      assert.equal(req.method, 'POST');
      assert.equal(req.url, '/v2/pipeline');
      assert.equal(req.headers.authorization, 'Bearer ' + FAKE_TOKEN);
      const body = JSON.parse(text);
      calls.push(body);
      const results = [];
      for (const request of body.requests) {
        if (request.type === 'close') {
          results.push({ type: 'ok', response: { type: 'close' } });
          continue;
        }
        assert.equal(request.type, 'execute');
        const sql = request.stmt.sql;
        if (sql.startsWith('INSERT INTO papers ')) paperRows++;
        if (sql.startsWith('INSERT INTO questions ')) questionRows++;
        if (sql.startsWith('INSERT INTO catalog_papers ')) catalogPaperRows++;
        if (sql.startsWith('INSERT INTO catalog_questions ')) catalogQuestionRows++;
        if (sql.startsWith('INSERT INTO catalog_chapters ')) catalogChapterRows++;
        const verifying = sql.startsWith('SELECT (SELECT COUNT(*) FROM papers)');
        const catalogVerifying = sql.startsWith('SELECT (SELECT COUNT(*) FROM catalog_papers)');
        results.push({
          type: 'ok',
          response: {
            type: 'execute',
            result: {
              cols: verifying ? [{ name: 'papers' }, { name: 'questions' }] : catalogVerifying ? [{ name: 'papers' }, { name: 'questions' }, { name: 'chapters' }] : [],
              rows: verifying ? [[encodeCell(paperRows), encodeCell(questionRows)]] : catalogVerifying ? [[encodeCell(catalogPaperRows), encodeCell(catalogQuestionRows), encodeCell(catalogChapterRows)]] : [],
              affected_row_count: sql.startsWith('INSERT INTO ') ? 1 : 0
            }
          }
        });
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ results }));
    } catch (error) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: error.message }));
    }
  });
});

function run(script, args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], {
      cwd: ROOT,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('Importer test timed out: ' + args.join(' ')));
    }, 60000);
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

function ok(result, label) {
  assert.equal(result.code, 0, label + '\nstdout:\n' + result.stdout + '\nstderr:\n' + result.stderr);
  assert.equal(result.stderr, '', label + ' wrote to stderr');
  assert.equal(result.stdout.includes(FAKE_TOKEN), false, label + ' leaked the fake token');
}

function statements(body) {
  return body.requests.filter(request => request.type === 'execute').map(request => request.stmt);
}

function verifyNormalizedAggregates(catalogStatements) {
  return new Promise((resolve, reject) => {
    const checker = path.join(ROOT, 'scripts', 'ci', 'check_normalized_aggregates.py');
    const child = spawn('python3', [checker], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0) reject(new Error('Normalized SQLite aggregate fixture failed\n' + stdout + '\n' + stderr));
      else resolve(stdout.trim());
    });
    child.stdin.end(JSON.stringify({ statements: catalogStatements }));
  });
}

await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});
const address = server.address();
const databaseURL = `http://127.0.0.1:${address.port}`;
const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'tilexam-importer-test-'));

try {
  // Dry runs are credential-free and must never hit the mock, including the
  // combined --dry-run --schema-only form.
  const dry = await run(IMPORTER, ['--dry-run', '--exam', 'SSC CGL'], {
    TURSO_DATABASE_URL: '', TURSO_AUTH_TOKEN: ''
  });
  ok(dry, 'dry run');
  assert.equal(calls.length, 0);
  const counts = dry.stdout.match(/collected: (\d+) papers, ([\d,]+) questions, ([\d,]+) statements/);
  assert.ok(counts, 'dry-run counts are reported');
  const expected = {
    papers: Number(counts[1]),
    questions: Number(counts[2].replaceAll(',', '')),
    statements: Number(counts[3].replaceAll(',', ''))
  };
  assert.ok(expected.papers > 0 && expected.questions > 0);

  const drySchema = await run(IMPORTER, ['--dry-run', '--schema-only'], {
    TURSO_DATABASE_URL: databaseURL, TURSO_AUTH_TOKEN: FAKE_TOKEN
  });
  ok(drySchema, 'dry schema-only');
  assert.match(drySchema.stdout, /no HTTP calls made \(schema only\)/);
  assert.equal(calls.length, 0);

  // A small real-corpus upload verifies wire format, true upserts, batch limits,
  // verification, and that the fake credential never appears in output.
  const uploaded = await run(IMPORTER, ['--exam', 'SSC CGL', '--batch', '7'], {
    TURSO_DATABASE_URL: databaseURL, TURSO_AUTH_TOKEN: FAKE_TOKEN
  });
  ok(uploaded, 'mocked upload');
  assert.match(uploaded.stdout, /streaming/);
  const inserted = calls.flatMap(statements).filter(stmt =>
    stmt.sql.startsWith('INSERT INTO papers ') || stmt.sql.startsWith('INSERT INTO questions '));
  const insertedPapers = inserted.filter(stmt => stmt.sql.startsWith('INSERT INTO papers '));
  const insertedQuestions = inserted.filter(stmt => stmt.sql.startsWith('INSERT INTO questions '));
  assert.equal(insertedPapers.length, expected.papers);
  assert.equal(insertedQuestions.length, expected.questions);
  assert.equal(inserted.length, expected.statements);
  assert.ok(calls.length > 1);
  for (const call of calls) {
    const execute = call.requests.filter(request => request.type === 'execute');
    assert.ok(execute.length <= 7, 'request exceeded the configured batch size');
    assert.equal(call.requests.at(-1).type, 'close');
  }
  assert.ok(insertedPapers.every(stmt => stmt.sql.includes('ON CONFLICT(exam, paper_id) DO UPDATE SET')));
  assert.ok(insertedQuestions.every(stmt => stmt.sql.includes('ON CONFLICT(uid) DO UPDATE SET')));
  assert.ok(inserted.every(stmt => !stmt.sql.includes('INSERT OR REPLACE')));
  assert.equal(calls.flatMap(statements).filter(stmt => stmt.sql.startsWith('SELECT (SELECT COUNT(*) FROM papers)')).length, 1);

  // Opt-in normalized mode dual-writes legacy rows, adds scoped catalog rows,
  // and relocates only marks/chapter/type out of the slim JSON payload.
  const beforeNormalized = calls.length;
  const normalized = await run(IMPORTER, ['--exam', 'SSC CGL', '--normalized', '--batch', '7'], {
    TURSO_DATABASE_URL: databaseURL, TURSO_AUTH_TOKEN: FAKE_TOKEN
  });
  ok(normalized, 'normalized dual-write upload');
  assert.match(normalized.stdout, /no deletes/);
  assert.match(normalized.stdout, /legacy rows retained/);
  const normalizedCalls = calls.slice(beforeNormalized);
  const normalizedStatements = normalizedCalls.flatMap(statements);
  const catalogPapers = normalizedStatements.filter(stmt => stmt.sql.startsWith('INSERT INTO catalog_papers '));
  const catalogQuestions = normalizedStatements.filter(stmt => stmt.sql.startsWith('INSERT INTO catalog_questions '));
  const catalogChapters = normalizedStatements.filter(stmt => stmt.sql.startsWith('INSERT INTO catalog_chapters '));
  assert.equal(catalogPapers.length, expected.papers);
  assert.equal(catalogQuestions.length, expected.questions);
  assert.ok(catalogChapters.length > 0);
  assert.equal(normalizedStatements.filter(stmt => stmt.sql.startsWith('INSERT INTO papers ')).length, expected.papers);
  assert.equal(normalizedStatements.filter(stmt => stmt.sql.startsWith('INSERT INTO questions ')).length, expected.questions);
  assert.ok(normalizedStatements.filter(stmt => stmt.sql.startsWith('INSERT INTO catalog_')).every(stmt => stmt.sql.includes('ON CONFLICT') && !stmt.sql.includes('INSERT OR REPLACE')));
  assert.equal(normalizedStatements.some(stmt => stmt.sql.startsWith('DELETE ') || stmt.sql.startsWith('DROP ')), false);
  for (const stmt of catalogQuestions) {
    const rawNumber = stmt.args[5].value;
    const parsedNumber = Number.parseFloat(String(rawNumber == null ? '' : rawNumber).trim());
    assert.equal(Number(stmt.args[6].value), Number.isFinite(parsedNumber) ? parsedNumber : Number.MAX_SAFE_INTEGER,
      'normalized number_sort differs from legacy questionNumber');
    const payload = JSON.parse(stmt.args[10].value);
    assert.equal(Object.hasOwn(payload, 'marks'), false, 'slim payload retained marks');
    assert.equal(Object.hasOwn(payload, 'chapter'), false, 'slim payload retained chapter');
    assert.equal(Object.hasOwn(payload, 'type'), false, 'slim payload retained type');
    assert.ok(payload.question, 'slim payload lost question content');
    assert.ok(payload.solution, 'slim payload lost solution/grading content');
  }
  for (const call of normalizedCalls) {
    assert.ok(call.requests.filter(request => request.type === 'execute').length <= 7);
  }
  const chapterWrites = normalizedStatements.filter(stmt => stmt.sql.startsWith('INSERT INTO catalog_chapters '));
  assert.ok(chapterWrites.every(stmt => !stmt.sql.includes('question_count=excluded.question_count')));
  assert.ok(chapterWrites.every(stmt => stmt.sql.includes('SELECT COUNT(*) FROM catalog_questions')));
  assert.equal(normalizedStatements.filter(stmt => stmt.sql.startsWith('UPDATE catalog_chapters ')).length, 1,
    'full-database chapter refresh must run exactly once');
  console.log(await verifyNormalizedAggregates(normalizedStatements));
  const refusedWipe = await run(IMPORTER, ['--normalized', '--wipe', '--dry-run'], {
    TURSO_DATABASE_URL: '', TURSO_AUTH_TOKEN: ''
  });
  assert.notEqual(refusedWipe.code, 0, 'normalized wipe must require a separate reviewed workflow');
  assert.equal(calls.length, beforeNormalized + normalizedCalls.length, 'refused wipe made HTTP calls');

  // Schema-only does not need a corpus at all.
  const isolatedRoot = path.join(tempRoot, 'schema-only');
  const isolatedScript = path.join(isolatedRoot, 'scripts', 'turso', 'upload.mjs');
  mkdirSync(path.dirname(isolatedScript), { recursive: true });
  copyFileSync(IMPORTER, isolatedScript);
  const beforeSchemaOnly = calls.length;
  const schemaOnly = await run(isolatedScript, ['--schema-only', '--batch', '7'], {
    TURSO_DATABASE_URL: databaseURL, TURSO_AUTH_TOKEN: FAKE_TOKEN
  });
  ok(schemaOnly, 'isolated schema-only');
  assert.ok(calls.length > beforeSchemaOnly);
  assert.ok(calls.slice(beforeSchemaOnly).flatMap(statements).every(stmt =>
    stmt.sql.startsWith('CREATE TABLE') || stmt.sql.startsWith('CREATE INDEX')));

  // Validation still precedes schema creation and the explicit destructive
  // --wipe flag. A broken input shard therefore sends no requests whatsoever.
  const brokenRoot = path.join(tempRoot, 'broken-corpus');
  const brokenScript = path.join(brokenRoot, 'scripts', 'turso', 'upload.mjs');
  mkdirSync(path.dirname(brokenScript), { recursive: true });
  mkdirSync(path.join(brokenRoot, 'frontend', 'data', 'banks'), { recursive: true });
  copyFileSync(IMPORTER, brokenScript);
  writeFileSync(path.join(brokenRoot, 'frontend', 'data', 'banks', 'index.json'), JSON.stringify({
    years: { 'JEE Main': { '2025': { file: 'data/banks/missing.json' } } }
  }));
  const beforeBroken = calls.length;
  const broken = await run(brokenScript, ['--wipe'], {
    TURSO_DATABASE_URL: databaseURL, TURSO_AUTH_TOKEN: FAKE_TOKEN
  });
  assert.notEqual(broken.code, 0, 'broken corpus must fail');
  assert.equal(calls.length, beforeBroken, 'broken corpus triggered schema/wipe HTTP requests');
  assert.equal(broken.stdout.includes(FAKE_TOKEN), false);
  assert.equal(broken.stderr.includes(FAKE_TOKEN), false);

  console.log('Turso importer offline tests PASSED');
  console.log(`  dry-run corpus: ${expected.papers} papers, ${expected.questions} questions`);
  console.log(`  mocked upload: ${calls.length} total loopback requests across all cases; batch <= 7`);
  console.log('  true upserts, dry-run safety, schema-only independence, and pre-wipe validation verified');
} finally {
  rmSync(tempRoot, { recursive: true, force: true });
  await new Promise(resolve => server.close(resolve));
}
