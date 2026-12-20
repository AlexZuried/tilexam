#!/usr/bin/env node
/* Loopback-only tests for the structured Telegram migration runner. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
let cliDir = process.env.TGCLOUD_CLI_DIR || path.join(ROOT, 'node_modules', '@tgcloud', 'cli');
const args = process.argv.slice(2);
for (let index = 0; index < args.length; index++) {
  if (args[index] === '--cli-dir' && index + 1 < args.length) cliDir = args[++index];
  else throw new Error(`Unknown or incomplete argument: ${args[index]}`);
}
cliDir = path.resolve(cliDir);
assert.equal(JSON.parse(fs.readFileSync(path.join(cliDir, 'package.json'), 'utf8')).version, '0.3.0');
const RUNNER = path.join(ROOT, 'scripts', 'ci', 'migrate-telegram-schema.mjs');
const TOKEN = 'app123:offline_migration_token';
const SCHEMA_MARKER = 'SCHEMA_SOURCE_MUST_NOT_LEAK';
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'tilexam-migration-test-'));
const projectDir = path.join(temporary, 'project');
fs.mkdirSync(path.join(projectDir, 'tgcloud'), { recursive: true });
fs.writeFileSync(path.join(projectDir, 'tgcloud', 'schema.js'), `export const marker = '${SCHEMA_MARKER}';\n`);

const table = { kind: 'create_table', table: 'telegram_sessions', status: 'good' };
const marks = { kind: 'create_column', table: 'telegram_attempts', column: 'marks', status: 'good' };
const score = { kind: 'create_column', table: 'telegram_attempts', column: 'score', status: 'good' };
const index = { kind: 'create_index', table: 'telegram_sessions', index: 'idx_telegram_sessions_account_updated', status: 'good' };
const undocumentedTable = { kind: 'undocumented_table', table: 'telegram_sessions', status: 'undocumented' };
const ids = {
  table: 'create_table:telegram_sessions',
  marks: 'create_column:telegram_attempts.marks',
  score: 'create_column:telegram_attempts.score',
  index: 'create_index:telegram_sessions.idx_telegram_sessions_account_updated'
};
const state = { changes: [], deployedChanges: [], requests: [], applyBodies: [], remainAfterApply: null, failApply: false };

const server = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8');
  const body = raw ? JSON.parse(raw) : {};
  const reply = (status, payload) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
  };
  if (req.headers.authorization !== `Bearer ${TOKEN}`) {
    reply(401, { ok: false, description: 'invalid offline token' });
    return;
  }
  if (req.url !== '/app123/manage/migrate') {
    reply(404, { ok: false, description: 'unexpected offline route' });
    return;
  }
  state.requests.push({ method: req.method, ...body });
  if (req.method === 'GET') {
    reply(200, { ok: true, result: { db_changes: state.deployedChanges } });
    return;
  }
  if (req.method !== 'POST') {
    reply(405, { ok: false, description: 'unexpected offline method' });
    return;
  }
  if (body.dry_run) {
    reply(200, { ok: true, result: { db_changes: state.changes } });
    return;
  }
  state.applyBodies.push(body);
  if (state.failApply) {
    reply(500, { ok: false, description: `offline apply failure for ${TOKEN}\nFORGED_LOG_LINE` });
    return;
  }
  state.changes = state.remainAfterApply || [];
  reply(200, { ok: true, result: { applied: body.apply || [] } });
});
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});
const baseUrl = `http://127.0.0.1:${server.address().port}`;

function run(extraArgs = [], extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [RUNNER, '--cli-dir', cliDir, '--project-dir', projectDir, ...extraArgs], {
      cwd: ROOT,
      env: {
        ...process.env,
        NODE_OPTIONS: '',
        NO_COLOR: '1',
        FORCE_COLOR: '0',
        TG_CLOUD_API_URL: baseUrl,
        TGCLOUD_ALLOW_LOOPBACK: '1',
        TGCLOUD_TOKEN: TOKEN,
        TGCLOUD_BETA: '',
        TGCLOUD_DEBUG: '',
        MIGRATION_BACKUP_REFERENCE: '',
        MIGRATION_STAGING_REFERENCE: '',
        ...extraEnv
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    const timer = setTimeout(() => child.kill('SIGKILL'), 20000);
    child.on('close', code => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, output: stdout + stderr });
    });
  });
}

function reset(changes, deployedChanges = []) {
  state.changes = changes.slice();
  state.deployedChanges = deployedChanges.slice();
  state.requests = [];
  state.applyBodies = [];
  state.remainAfterApply = null;
  state.failApply = false;
}
function evidence() {
  return {
    MIGRATION_BACKUP_REFERENCE: 'reviewed-backup-run-123',
    MIGRATION_STAGING_REFERENCE: 'reviewed-staging-run-456'
  };
}
function assertSafe(result) {
  assert.equal(result.output.includes(TOKEN), false, 'migration output leaked the CLI token');
  assert.equal(result.output.includes(SCHEMA_MARKER), false, 'migration output leaked schema source');
  assert.equal(result.output.includes('reviewed-backup-run-123'), false, 'migration output leaked backup evidence');
  assert.equal(result.output.includes('reviewed-staging-run-456'), false, 'migration output leaked staging evidence');
}

try {
  reset([table, marks]);
  const dry = await run(['--dry-run']);
  assert.equal(dry.code, 0, dry.output);
  assert.equal(state.requests.length, 1);
  assert.equal(state.requests[0].dry_run, true);
  assert.equal(state.applyBodies.length, 0);
  assert.ok(dry.output.includes(ids.table) && dry.output.includes(ids.marks));
  assertSafe(dry);

  const pendingVerify = await run(['--verify']);
  assert.notEqual(pendingVerify.code, 0, 'verify accepted a pending local schema');
  assert.equal(state.applyBodies.length, 0);
  assertSafe(pendingVerify);

  reset([table, marks]);
  const missingGate = await run(['--apply', '--allow', ids.table]);
  assert.notEqual(missingGate.code, 0, 'apply omitted backup/staging evidence');
  assert.equal(state.requests.length, 0, 'missing evidence did not fail before network access');
  assertSafe(missingGate);

  const incomplete = await run(['--apply', '--allow', ids.table], evidence());
  assert.notEqual(incomplete.code, 0, 'apply accepted an incomplete allowlist');
  assert.equal(state.applyBodies.length, 0);
  assert.equal(state.requests.length, 1, 'allowlist mismatch applied changes');
  assertSafe(incomplete);

  reset([{ ...marks, status: 'warning' }]);
  const warningDryRun = await run(['--dry-run']);
  assert.notEqual(warningDryRun.code, 0, 'dry-run preflight accepted a warning change');
  assert.equal(state.applyBodies.length, 0);
  assertSafe(warningDryRun);
  const warning = await run(['--apply', '--allow', ids.marks], evidence());
  assert.notEqual(warning.code, 0, 'apply accepted a warning change');
  assert.equal(state.applyBodies.length, 0);
  assertSafe(warning);

  reset([{ kind: 'drop_column', table: 'telegram_attempts', column: 'marks', status: 'good' }]);
  const destructive = await run(['--apply', '--allow', 'drop_column:telegram_attempts.marks'], evidence());
  assert.notEqual(destructive.code, 0, 'apply accepted a destructive change');
  assert.equal(state.applyBodies.length, 0);
  assertSafe(destructive);

  const unrelated = { kind: 'create_column', table: 'telegram_attempts', column: 'unexpected', status: 'good' };
  reset([unrelated]);
  const unexpectedDryRun = await run(['--dry-run']);
  assert.notEqual(unexpectedDryRun.code, 0, 'dry-run preflight accepted an unrelated additive target');
  assert.equal(state.applyBodies.length, 0);
  assertSafe(unexpectedDryRun);
  const unexpected = await run(['--apply', '--allow', 'create_column:telegram_attempts.unexpected'], evidence());
  assert.notEqual(unexpected.code, 0, 'apply accepted an unrelated additive target');
  assert.equal(state.applyBodies.length, 0);
  assert.ok(unexpected.output.includes('outside the reviewed Studio additive plan'));
  assertSafe(unexpected);

  reset([table, marks, score, index], [undocumentedTable]);
  const allowed = [ids.table, ids.marks, ids.score, ids.index];
  const applied = await run(['--apply', '--allow-ids', allowed.join('\n')], evidence());
  assert.equal(applied.code, 0, applied.output);
  assert.equal(state.applyBodies.length, 1);
  assert.deepEqual(state.applyBodies[0].apply, allowed);
  assert.ok(state.applyBodies[0].schema.includes(SCHEMA_MARKER));
  assert.equal(state.requests.length, 4, 'apply did not perform preview + apply + postflight + GET status');
  assert.equal(state.requests[0].dry_run, true);
  assert.equal(state.requests[2].dry_run, true);
  assert.equal(state.requests[3].method, 'GET');
  assert.ok(applied.output.includes('local schema verification passed'));
  assert.ok(applied.output.includes('Deployed verification remains pending'));
  assertSafe(applied);

  reset([], [undocumentedTable]);
  const pendingDeployed = await run(['--verify-deployed']);
  assert.notEqual(pendingDeployed.code, 0, 'verify-deployed accepted pending GET /migrate changes');
  assert.equal(state.requests.length, 2);
  assert.equal(state.requests[1].method, 'GET');
  assert.equal(state.applyBodies.length, 0);
  assertSafe(pendingDeployed);

  reset([table, marks]);
  state.remainAfterApply = [marks];
  const failedPostflight = await run(['--apply', '--allow', ids.table, '--allow', ids.marks], evidence());
  assert.notEqual(failedPostflight.code, 0, 'postflight accepted a pending local schema');
  assert.equal(state.applyBodies.length, 1);
  assert.equal(state.requests.length, 3, 'failed local postflight did not stop before GET status');
  assert.ok(failedPostflight.output.includes('deployment remains blocked'));
  assertSafe(failedPostflight);

  reset([]);
  const clean = await run(['--verify']);
  assert.equal(clean.code, 0, clean.output);
  assert.equal(state.requests.length, 1);
  assert.equal(state.applyBodies.length, 0);
  assert.ok(clean.output.includes('Local schema verification passed'));
  assertSafe(clean);

  reset([], []);
  const cleanDeployed = await run(['--verify-deployed']);
  assert.equal(cleanDeployed.code, 0, cleanDeployed.output);
  assert.equal(state.requests.length, 2);
  assert.equal(state.requests[1].method, 'GET');
  assert.ok(cleanDeployed.output.includes('GET /migrate is clean'));
  assertSafe(cleanDeployed);

  reset([]);
  const staleCleanApply = await run(['--apply', '--allow', ids.table], evidence());
  assert.notEqual(staleCleanApply.code, 0, 'apply accepted a stale allowlist against a clean schema');
  assert.equal(state.applyBodies.length, 0);
  assertSafe(staleCleanApply);

  reset([table]);
  state.failApply = true;
  const failedApply = await run(['--apply', '--allow', ids.table], evidence());
  assert.notEqual(failedApply.code, 0);
  assert.equal(failedApply.output.includes('\nFORGED_LOG_LINE'), false, 'server error injected a forged log line');
  assertSafe(failedApply);

  const beforeOrigin = state.requests.length;
  const badOrigin = await run(['--dry-run'], { TG_CLOUD_API_URL: 'http://example.com', TGCLOUD_ALLOW_LOOPBACK: '' });
  assert.notEqual(badOrigin.code, 0, 'runner trusted an unapproved API origin');
  assert.equal(state.requests.length, beforeOrigin);
  assertSafe(badOrigin);

  console.log('Telegram migration loopback tests passed: dry-run, exact allowlists, evidence gates, additive-only apply, local/deployed verification, postflight, redaction, and fail-closed handling.');
} finally {
  await new Promise(resolve => server.close(resolve));
  fs.rmSync(temporary, { recursive: true, force: true });
}
