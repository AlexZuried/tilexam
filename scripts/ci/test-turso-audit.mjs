#!/usr/bin/env node
/* Loopback-only proof that the remote audit emits read statements and redacts. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'turso', 'audit_remote.mjs');
const TOKEN = 'audit_fake_secret_do_not_print';
const statements = [];
const text = value => ({ type: 'text', value: String(value) });
const integer = value => ({ type: 'integer', value: String(value) });
const tables = ['questions','papers','catalog_questions','catalog_papers','catalog_chapters','users'];

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', chunk => { body += chunk; });
  req.on('end', () => {
    try {
      assert.equal(req.headers.authorization, 'Bearer ' + TOKEN);
      const payload = JSON.parse(body);
      const results = payload.requests.map(request => {
        if (request.type === 'close') return { type: 'ok', response: { type: 'close' } };
        const sql = request.stmt.sql;
        statements.push(sql);
        assert.match(sql, /^(?:SELECT\b|EXPLAIN\s+QUERY\s+PLAN\s+SELECT\b)/i);
        assert.doesNotMatch(sql, /\b(?:INSERT|UPDATE|DELETE|DROP|ALTER|PRAGMA|REPLACE)\b/i);
        let rows = [];
        if (sql.startsWith('SELECT type, name, sql FROM sqlite_master')) {
          rows = tables.map((name, index) => [text('table'),text(name),text('CREATE TABLE ' + name + ' (id TEXT)')]).concat([[text('index'),text('idx_questions'),text('CREATE INDEX idx_questions ON questions(id)')]]);
        } else if (/^SELECT COUNT\(\*\) FROM /.test(sql)) {
          rows = [[integer(sql.includes('users') ? 7 : 10)]];
        } else if (sql.startsWith('SELECT name, SUM(pgsize) FROM dbstat')) {
          return { type: 'error', error: 'dbstat unavailable' };
        } else if (sql.startsWith('SELECT LENGTH(')) {
          rows = Array.from({ length: 11 }, () => [integer(100)]);
        } else if (/^SELECT COUNT\(\*, COALESCE\(SUM/.test(sql)) {
          rows = [[integer(10),integer(1000),integer(500)]];
        } else if (sql.startsWith('EXPLAIN QUERY PLAN')) {
          rows = [[integer(1),integer(0),integer(0),text('SCAN questions')]];
        }
        return { type: 'ok', response: { type: 'execute', result: { cols: [], rows, affected_row_count: 0 } } };
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ results }));
    } catch (error) {
      res.writeHead(400); res.end(JSON.stringify({ error: error.message }));
    }
  });
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
const child = spawn(process.execPath, [SCRIPT], {
  cwd: ROOT,
  env: { ...process.env,
    TURSO_DATABASE_URL: `http://127.0.0.1:${address.port}`,
    TURSO_AUTH_TOKEN: TOKEN,
    AUDIT_EXAM: 'JEE Main', AUDIT_SUBJECT: 'Physics', AUDIT_SAMPLE_LIMIT: '2'
  },
  stdio: ['ignore','pipe','pipe']
});
let stdout = '', stderr = '';
child.stdout.on('data', chunk => { stdout += chunk; });
child.stderr.on('data', chunk => { stderr += chunk; });
const code = await new Promise(resolve => child.on('close', resolve));
await new Promise(resolve => server.close(resolve));
assert.equal(code, 0, 'audit failed\n' + stdout + '\n' + stderr);
assert.equal(stderr, '');
assert.ok(statements.length >= 10);
assert.ok(statements.some(sql => sql.startsWith('EXPLAIN QUERY PLAN SELECT')));
assert.ok(stdout.includes('Logical SQL text bytes'));
assert.ok(stdout.includes('page_payload=1,000 bytes'));
assert.ok(stdout.includes('http_round_trips=1'));
assert.ok(stdout.includes('Physical dbstat pages: unavailable'));
assert.ok(stdout.includes('users: 7'));
assert.equal(stdout.includes(TOKEN), false, 'audit leaked token');
assert.equal(stdout.includes('127.0.0.1'), false, 'audit leaked database URL');
assert.equal(stdout.includes('SELECT *'), false);
console.log('Read-only remote audit rehearsal passed: ' + statements.length + ' SELECT/EXPLAIN statements, redaction, page metrics, and no writes.');
