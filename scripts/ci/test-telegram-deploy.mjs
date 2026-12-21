#!/usr/bin/env node
/* Offline rehearsal for the Telegram Actions deployment.
 * Uses the real CLI against a loopback mock, fake credentials, and a temporary
 * project copy. It never contacts Telegram, Turso, or a production database.
 * The release rehearsal applies only a fake additive plan to the loopback mock,
 * verifies local/deployed schema gates, and proves push itself never migrates.
 *
 * Run after installing @tgcloud/cli@0.3.0:
 *   node scripts/ci/test-telegram-deploy.mjs --cli /path/to/tgcloud.js
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { deriveMiniAppUrl, renderRuntimeConfig } from './prepare-telegram-deploy.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PREPARE = path.join(ROOT, 'scripts', 'ci', 'prepare-telegram-deploy.mjs');

function cliArgument(argv) {
  let result = process.env.TGCLOUD_CLI_BIN || path.join(ROOT, 'node_modules', '@tgcloud', 'cli', 'bin', 'tgcloud.js');
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--cli' && i + 1 < argv.length) result = argv[++i];
    else throw new Error(`Unknown or incomplete argument: ${argv[i]}`);
  }
  return path.resolve(result);
}

const CLI = cliArgument(process.argv.slice(2));
if (!fs.existsSync(CLI)) {
  throw new Error(`CLI not found at ${CLI}; install @tgcloud/cli@0.3.0 or pass --cli <path>`);
}
const cliPackage = JSON.parse(fs.readFileSync(path.resolve(path.dirname(CLI), '..', 'package.json'), 'utf8'));
assert.equal(cliPackage.version, '0.3.0', 'This rehearsal is pinned to @tgcloud/cli@0.3.0');
const CLI_DIR = path.resolve(path.dirname(CLI), '..');
const MIGRATE = path.join(ROOT, 'scripts', 'ci', 'migrate-telegram-schema.mjs');
const MIGRATION_TABLE = Object.freeze({ kind: 'create_table', table: 'telegram_sessions', status: 'good' });
const MIGRATION_TABLE_ID = 'create_table:telegram_sessions';
const MIGRATION_UNDOCUMENTED_TABLE = Object.freeze({ kind: 'undocumented_table', table: 'telegram_sessions', status: 'undocumented' });

const FAKE = Object.freeze({
  TGCLOUD_TOKEN: 'app123:offline_test_token',
  TURSO_DATABASE_URL: 'https://turso.offline.invalid',
  TURSO_AUTH_TOKEN: 'offline_turso_token',
  ADMIN_ID: '123456',
  ACCOUNT_ID_SECRET: 'offline_account_secret_with_32_bytes'
});
const EXPECTED_MINI_APP_URL = 'https://app123.tgcloud.ai/';
assert.equal(deriveMiniAppUrl(FAKE.TGCLOUD_TOKEN), EXPECTED_MINI_APP_URL);
assert.throws(() => deriveMiniAppUrl('invalid-token'), /invalid format/);

function runProcess(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd || ROOT,
      env: options.env || process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    const timer = setTimeout(() => child.kill('SIGKILL'), 20000);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr });
    });
  });
}

function assertSuccess(result, label) {
  assert.equal(result.code, 0, `${label} exited ${result.code ?? result.signal}; rerun locally for CLI diagnostics`);
}

function assertRedacted(result, label) {
  const output = result.stdout + result.stderr;
  for (const [name, value] of Object.entries(FAKE)) {
    assert.equal(output.includes(value), false, `${label} exposed fake ${name}`);
  }
}

async function runPrepare(args, env) {
  const cleanEnv = { ...process.env, NODE_OPTIONS: '' };
  for (const name of Object.keys(FAKE)) delete cleanEnv[name];
  Object.assign(cleanEnv, env);
  const result = await runProcess(process.execPath, [PREPARE, ...args], { env: cleanEnv });
  assertRedacted(result, 'prepare');
  return result;
}

const capabilities = {
  project_schema_version: 1,
  root_files: [{ name: 'schema.js', singleton: true }],
  directories: [
    { name: 'lib', nested: true, synced: true, runnable: false },
    { name: 'handlers', nested: false, synced: true, runnable: true },
    { name: 'endpoints', nested: false, synced: true, runnable: true },
    { name: 'tasks', nested: false, synced: true, runnable: true }
  ]
};

async function startMock() {
  const state = {
    revision: 41,
    modules: {
      schema: 'export const remoteSchema = true;\n',
      'lib/turso-config': '// remote configuration\n',
      'handlers/remote_only': 'export default function remoteOnly() {}\n',
      'tasks/remote_task': 'export default function remoteTask() {}\n'
    },
    static: {
      hash: 'remote-static-hash',
      url: 'https://app123.tgcloud.ai/',
      manifest: {},
      config: {}
    },
    schedules: {
      'remote-job': { task: 'remote_task', cron: '0 6 * * *', input: {}, enabled: true }
    },
    requests: [],
    deployBodies: [],
    staticPrepares: [],
    staticUploads: [],
    preparedStatic: null,
    mismatch: false,
    localChanges: [],
    deployedChanges: [],
    migrationApplies: []
  };

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const bytes = Buffer.concat(chunks);
    const url = new URL(req.url, 'http://loopback.invalid');
    const binary = (req.headers['content-type'] || '').includes('application/octet-stream');
    let body = null;
    if (!binary) {
      const raw = bytes.toString('utf8');
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, description: 'invalid JSON' }));
        return;
      }
    }

    state.requests.push({ method: req.method, path: url.pathname, body });
    const reply = (status, payload) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    };
    const ok = result => reply(200, { ok: true, result });
    const fail = (status, description, parameters = {}) => reply(status, {
      ok: false,
      error_code: status,
      description,
      parameters
    });

    if (req.method === 'GET' && url.pathname === '/capabilities') {
      ok(capabilities);
      return;
    }
    if (req.headers.authorization !== `Bearer ${FAKE.TGCLOUD_TOKEN}`) {
      fail(401, 'invalid offline token');
      return;
    }

    if (req.method === 'POST' && url.pathname === '/app123/manage/static/prepare') {
      const hash = 'offline-static-bundle-v1';
      const missing = [...new Set(Object.values(body?.manifest || {}).map(entry => entry.hash))];
      state.staticPrepares.push(body);
      state.preparedStatic = { hash, manifest: body?.manifest || {}, config: body?.config || {} };
      ok({ hash, missing, expires_at: '2099-01-01T00:00:00Z' });
      return;
    }
    const blobMatch = /^\/app123\/manage\/static\/blob\/([a-f0-9]{64})$/.exec(url.pathname);
    if (req.method === 'PUT' && blobMatch) {
      if (!state.preparedStatic || url.searchParams.get('bundle') !== state.preparedStatic.hash) {
        fail(409, 'offline static bundle was not prepared');
        return;
      }
      state.staticUploads.push({ hash: blobMatch[1], bytes: bytes.length, text: bytes.toString('utf8') });
      ok({ hash: blobMatch[1], size: bytes.length });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/app123/manage/get') {
      ok({
        revision: state.revision,
        canonical_modules: state.modules,
        static: state.static,
        schedules: state.schedules
      });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/app123/manage/webhook') {
      ok({
        in_sync: true,
        url: 'https://loopback.invalid/webhook',
        allowed_updates: [],
        pending_update_count: 0,
        expected: { url: 'https://loopback.invalid/webhook', allowed_updates: [] }
      });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/app123/manage/tasks') {
      ok({ in_sync: true, queue: { pending: 0, running: 0 }, schedules: {} });
      return;
    }
    if (url.pathname === '/app123/manage/migrate') {
      if (req.method === 'GET') {
        ok({ db_changes: state.deployedChanges });
        return;
      }
      if (req.method === 'POST' && body?.dry_run) {
        ok({ db_changes: state.localChanges });
        return;
      }
      if (req.method === 'POST' && Array.isArray(body?.apply)) {
        state.migrationApplies.push(body);
        state.localChanges = [];
        // Applying a local schema does not update the deployed schema snapshot.
        state.deployedChanges = [MIGRATION_UNDOCUMENTED_TABLE];
        ok({ applied: body.apply });
        return;
      }
    }
    if (req.method === 'POST' && url.pathname === '/app123/manage/deploy') {
      state.deployBodies.push(body);
      if (state.mismatch) {
        fail(409, 'offline revision mismatch', {
          current_revision: state.revision + 1,
          expected_revision: body?.expected_revision
        });
        return;
      }

      const changed = body?.changed_sources || {};
      const manifest = Array.isArray(body?.manifest) ? body.manifest : Object.keys(state.modules);
      const next = {};
      for (const name of manifest) {
        if (Object.hasOwn(changed, name)) next[name] = changed[name];
        else if (Object.hasOwn(state.modules, name)) next[name] = state.modules[name];
        else next[name] = '';
      }
      state.modules = next;
      if (body?.static?.hash) {
        if (!state.preparedStatic || body.static.hash !== state.preparedStatic.hash) {
          fail(409, 'offline deploy referenced an unprepared static bundle');
          return;
        }
        state.static = {
          hash: body.static.hash,
          url: EXPECTED_MINI_APP_URL,
          manifest: state.preparedStatic.manifest,
          config: state.preparedStatic.config
        };
      }
      state.deployedChanges = [];
      state.revision++;
      ok({
        revision: state.revision,
        canonical_modules: state.modules,
        static: state.static,
        schedules: state.schedules
      });
      return;
    }

    fail(404, `unexpected offline route ${req.method} ${url.pathname}`);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  return { state, server, baseUrl: `http://127.0.0.1:${address.port}` };
}

// Rendering is code generation: quotes, slashes, replacement tokens, and line
// separators must round-trip as data rather than becoming JavaScript source.
const specialValues = {
  TURSO_DATABASE_URL: 'https://turso.offline.invalid',
  TURSO_AUTH_TOKEN: 'fake"\\\n\u2028\u2029$&',
  ADMIN_ID: '123456',
  ACCOUNT_ID_SECRET: 'fake-account-"-\\-\n-\u2028-\u2029-$&-with-32-bytes',
  MINI_APP_URL: EXPECTED_MINI_APP_URL
};
const template = fs.readFileSync(path.join(ROOT, 'backend', 'telegram', 'tgcloud', 'lib', 'turso-config.js'), 'utf8');
const specialSource = renderRuntimeConfig(template, specialValues);
const specialModule = await import(`data:text/javascript;base64,${Buffer.from(specialSource).toString('base64')}`);
for (const [name, value] of Object.entries(specialValues)) {
  assert.equal(specialModule[name], value, `${name} did not round-trip through generated source`);
}

const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tilexam-telegram-deploy-'));
let mock;
try {
  const missingEnv = { ...FAKE };
  delete missingEnv.TURSO_AUTH_TOKEN;
  const missing = await runPrepare(['--check'], missingEnv);
  assert.notEqual(missing.code, 0);
  assert.ok(missing.stderr.includes('TURSO_AUTH_TOKEN'));

  const projectDir = path.join(temporaryRoot, 'project');
  fs.cpSync(path.join(ROOT, 'backend', 'telegram'), projectDir, { recursive: true });
  // Use a tiny controlled static fixture, not a developer's ignored local build.
  const staticDir = path.join(projectDir, 'dist');
  fs.rmSync(staticDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(staticDir, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(staticDir, 'index.html'), 'offline static v1\n');
  fs.writeFileSync(path.join(staticDir, 'tg.html'), 'offline static v1\n');
  fs.writeFileSync(path.join(staticDir, 'dist', 'tg-diagnostics.js'), '// offline diagnostics v1\n');
  const prepared = await runPrepare(['--project-dir', projectDir], FAKE);
  assertSuccess(prepared, 'prepare');
  const configPath = path.join(projectDir, 'tgcloud', 'lib', 'turso-config.js');
  const configuredSource = fs.readFileSync(configPath, 'utf8');
  for (const name of ['TURSO_DATABASE_URL', 'TURSO_AUTH_TOKEN', 'ADMIN_ID', 'ACCOUNT_ID_SECRET']) {
    assert.ok(configuredSource.includes(FAKE[name]), `prepared config omitted ${name}`);
  }
  assert.ok(configuredSource.includes(EXPECTED_MINI_APP_URL), 'prepared config omitted the derived same-origin Mini App URL');
  assert.equal(configuredSource.includes('maxelit.pages.dev'), false, 'split hosting remained in runtime configuration');
  assert.equal(configuredSource.includes(FAKE.TGCLOUD_TOKEN), false, 'CLI token must not be rendered into runtime source');
  assert.equal(fs.statSync(configPath).mode & 0o777, 0o600);

  const repeated = await runPrepare(['--project-dir', projectDir], FAKE);
  assert.notEqual(repeated.code, 0, 'preparation must refuse to overwrite an already rendered config');

  mock = await startMock();
  const env = {
    ...process.env,
    ...FAKE,
    CI: '1',
    NODE_OPTIONS: '',
    NO_COLOR: '1',
    FORCE_COLOR: '0',
    TG_CLOUD_API_URL: mock.baseUrl,
    TGCLOUD_BETA: '',
    TGCLOUD_DEBUG: '',
    TGCLOUD_NO_PAGER: '1',
    TGCLOUD_ASSUME_TTY: ''
  };
  const runCli = async args => {
    const result = await runProcess(process.execPath, [CLI, ...args], { cwd: projectDir, env });
    assertRedacted(result, `tgcloud ${args.join(' ')}`);
    return result;
  };
  const runMigration = async args => {
    const result = await runProcess(process.execPath, [
      MIGRATE, '--cli-dir', CLI_DIR, '--project-dir', projectDir, ...args
    ], {
      cwd: ROOT,
      env: {
        ...env,
        TGCLOUD_ALLOW_LOOPBACK: '1',
        MIGRATION_BACKUP_REFERENCE: 'offline-reviewed-backup',
        MIGRATION_STAGING_REFERENCE: 'offline-reviewed-staging'
      }
    });
    assertRedacted(result, `migration ${args.join(' ')}`);
    assert.equal((result.stdout + result.stderr).includes('offline-reviewed-backup'), false);
    assert.equal((result.stdout + result.stderr).includes('offline-reviewed-staging'), false);
    return result;
  };
  const migrationCount = () => mock.state.requests.filter(request => request.path.includes('/migrate')).length;
  const assertMigrationSuccess = (result, label) => {
    assert.equal(result.code, 0, `${label}: ${result.stdout}${result.stderr}`);
  };

  const messagePath = path.join(projectDir, 'tgcloud', 'handlers', 'message.js');
  const beforeFetch = [fs.readFileSync(configPath, 'utf8'), fs.readFileSync(messagePath, 'utf8')];

  // Release order is migration -> local verification -> other deployment work.
  mock.state.localChanges = [MIGRATION_TABLE];
  mock.state.deployedChanges = [MIGRATION_TABLE];
  const pending = await runMigration(['--verify']);
  assert.notEqual(pending.code, 0, 'deployment verification accepted an unmigrated schema');
  assert.equal(mock.state.deployBodies.length, 0);
  const dryRun = await runMigration(['--dry-run']);
  assertMigrationSuccess(dryRun, 'migration dry-run');
  assert.equal(mock.state.migrationApplies.length, 0, 'dry-run applied a change');
  const migrated = await runMigration(['--apply', '--allow', MIGRATION_TABLE_ID]);
  assertMigrationSuccess(migrated, 'exact additive migration');
  assert.equal(mock.state.migrationApplies.length, 1);
  assert.deepEqual(mock.state.migrationApplies[0].apply, [MIGRATION_TABLE_ID]);
  const localVerified = await runMigration(['--verify']);
  assertMigrationSuccess(localVerified, 'pre-deploy local schema verification');

  const fetched = await runCli(['fetch']);
  assertSuccess(fetched, 'fetch');
  assert.deepEqual([fs.readFileSync(configPath, 'utf8'), fs.readFileSync(messagePath, 'utf8')], beforeFetch, 'fetch changed working files');

  const status = await runCli(['status']);
  assertSuccess(status, 'status');
  const beforePushMigrationCalls = migrationCount();
  const pushed = await runCli(['push', 'tgcloud']);
  assertSuccess(pushed, 'targeted push');
  assert.equal(migrationCount(), beforePushMigrationCalls, 'push itself attempted a migration');
  const deployedVerified = await runMigration(['--verify-deployed']);
  assertMigrationSuccess(deployedVerified, 'post-push deployed schema verification');

  assert.equal(mock.state.deployBodies.length, 1);
  const deploy = mock.state.deployBodies[0];
  assert.equal(deploy.expected_revision, 41, 'push did not use the fetched revision');
  assert.equal(Object.hasOwn(deploy, 'static'), false, 'targeted push included static hosting');
  assert.equal(Object.hasOwn(deploy, 'schedules'), false, 'targeted push included schedules');
  assert.ok(deploy.manifest.includes('handlers/remote_only'), 'remote-only handler was pruned from the manifest');
  assert.ok(deploy.manifest.includes('tasks/remote_task'), 'remote-only task was pruned from the manifest');
  assert.equal(Object.hasOwn(deploy.changed_sources, 'handlers/remote_only'), false);
  assert.equal(Object.hasOwn(deploy.changed_sources, 'tasks/remote_task'), false);
  assert.equal(mock.state.modules['handlers/remote_only'], 'export default function remoteOnly() {}\n');
  assert.equal(mock.state.modules['tasks/remote_task'], 'export default function remoteTask() {}\n');
  const sentMessageContent = deploy.changed_sources['lib/message-content'];
  assert.equal(typeof sentMessageContent, 'string', 'deploy omitted the shared bot-message module');
  assert.ok(sentMessageContent.includes('export function buildAppKeyboard'));
  assert.ok(sentMessageContent.includes("style: destination.style"));
  assert.ok(deploy.changed_sources['handlers/message'].includes("../lib/message-content.js"));
  const sentConfig = deploy.changed_sources['lib/turso-config'];
  assert.equal(typeof sentConfig, 'string');
  for (const name of ['TURSO_DATABASE_URL', 'TURSO_AUTH_TOKEN', 'ADMIN_ID', 'ACCOUNT_ID_SECRET']) {
    assert.ok(sentConfig.includes(FAKE[name]), `deploy omitted runtime ${name}`);
  }
  assert.ok(sentConfig.includes(EXPECTED_MINI_APP_URL), 'deploy omitted the same-origin Mini App URL');
  assert.equal(JSON.stringify(deploy).includes(FAKE.TGCLOUD_TOKEN), false, 'CLI token appeared in the deploy body');
  assert.equal(mock.state.migrationApplies.length, 1, 'push applied an additional migration');

  // The production workflow targets code + dist together. Exercise the real
  // static prepare/blob endpoints and verify that remote-only modules survive.
  fs.appendFileSync(messagePath, '\n// offline combined code + static rehearsal\n');
  fs.writeFileSync(path.join(staticDir, 'index.html'), 'offline static v2\n');
  fs.writeFileSync(path.join(staticDir, 'tg.html'), 'offline static v2\n');
  fs.writeFileSync(path.join(staticDir, 'dist', 'tg-app.js'), '// offline app v2\n');
  const refetchedForStatic = await runCli(['fetch']);
  assertSuccess(refetchedForStatic, 'fetch before combined push');
  const beforeCombinedMigrationCalls = migrationCount();
  const combined = await runCli(['push', 'tgcloud', 'dist']);
  assertSuccess(combined, 'combined code + static push');
  assert.equal(migrationCount(), beforeCombinedMigrationCalls, 'combined push attempted a migration');
  assert.equal(mock.state.deployBodies.length, 2);
  const combinedDeploy = mock.state.deployBodies[1];
  assert.equal(combinedDeploy.expected_revision, 42, 'combined push did not use the fetched revision');
  assert.equal(combinedDeploy.static.hash, 'offline-static-bundle-v1');
  assert.equal(Object.hasOwn(combinedDeploy, 'schedules'), false, 'combined targeted push changed schedules');
  assert.ok(combinedDeploy.manifest.includes('handlers/remote_only'), 'combined push pruned a remote-only handler');
  assert.ok(combinedDeploy.manifest.includes('tasks/remote_task'), 'combined push pruned a remote-only task');
  assert.ok(combinedDeploy.changed_sources['handlers/message'].includes('combined code + static rehearsal'));
  assert.ok(mock.state.modules['lib/message-content'].includes('export function buildAppKeyboard'), 'combined push dropped the unchanged shared message module');
  assert.equal(mock.state.staticPrepares.length, 1, 'static bundle was not prepared exactly once');
  assert.ok(mock.state.staticUploads.length >= 3, 'static blobs were not uploaded');
  assert.ok(mock.state.staticUploads.some(upload => upload.text.includes('offline static v2')));
  assert.ok(mock.state.static.manifest['index.html']);
  assert.ok(mock.state.static.manifest['tg.html']);
  assert.ok(mock.state.static.manifest['dist/tg-app.js']);
  assert.equal(mock.state.static.url, EXPECTED_MINI_APP_URL);
  assert.equal(mock.state.modules['handlers/remote_only'], 'export default function remoteOnly() {}\n');
  assert.equal(mock.state.modules['tasks/remote_task'], 'export default function remoteTask() {}\n');
  assert.equal(JSON.stringify(combinedDeploy).includes(FAKE.TGCLOUD_TOKEN), false);
  assert.equal(mock.state.migrationApplies.length, 1, 'combined push applied an additional migration');

  // A revision conflict must fail closed rather than retrying unconditionally.
  const beforeConflict = mock.state.deployBodies.length;
  const refetched = await runCli(['fetch']);
  assertSuccess(refetched, 'fetch before revision conflict');
  fs.appendFileSync(path.join(projectDir, 'tgcloud', 'lib', 'answers.js'), '\n// offline revision-conflict rehearsal\n');
  mock.state.mismatch = true;
  const beforeConflictMigrationCalls = migrationCount();
  const conflict = await runCli(['push', 'tgcloud']);
  assert.notEqual(conflict.code, 0, 'revision conflict unexpectedly deployed');
  assert.equal(mock.state.deployBodies.length, beforeConflict + 1, 'revision conflict was retried');
  assert.equal(migrationCount(), beforeConflictMigrationCalls, 'conflicting push attempted a migration');

  console.log('Telegram deploy offline rehearsal passed: migration preceded deployment, local/deployed verification passed, secrets stayed redacted, code + static upload preserved remote state, conflicts failed closed, and push itself never migrated.');
} finally {
  if (mock) {
    await new Promise(resolve => {
      mock.server.close(resolve);
      mock.server.closeAllConnections();
    });
  }
  fs.rmSync(temporaryRoot, { recursive: true, force: true });
}
