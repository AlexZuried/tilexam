#!/usr/bin/env node
/* Offline rehearsal for the Telegram Actions deployment.
 * Uses the real CLI against a loopback mock, fake credentials, and a temporary
 * project copy. It never contacts Telegram, Turso, or a production database.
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
import { renderRuntimeConfig } from './prepare-telegram-deploy.mjs';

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

const FAKE = Object.freeze({
  TGCLOUD_TOKEN: 'app123:offline_test_token',
  TURSO_DATABASE_URL: 'https://turso.offline.invalid',
  TURSO_AUTH_TOKEN: 'offline_turso_token',
  ADMIN_ID: '123456',
  ACCOUNT_ID_SECRET: 'offline_account_secret_with_32_bytes'
});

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
    mismatch: false
  };

  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    let body = null;
    try {
      body = raw ? JSON.parse(raw) : null;
    } catch {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, description: 'invalid JSON' }));
      return;
    }

    const url = new URL(req.url, 'http://loopback.invalid');
    state.requests.push({ method: req.method, path: url.pathname });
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
  ACCOUNT_ID_SECRET: 'fake-account-"-\\-\n-\u2028-\u2029-$&-with-32-bytes'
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
  const prepared = await runPrepare(['--project-dir', projectDir], FAKE);
  assertSuccess(prepared, 'prepare');
  const configPath = path.join(projectDir, 'tgcloud', 'lib', 'turso-config.js');
  const configuredSource = fs.readFileSync(configPath, 'utf8');
  for (const name of ['TURSO_DATABASE_URL', 'TURSO_AUTH_TOKEN', 'ADMIN_ID', 'ACCOUNT_ID_SECRET']) {
    assert.ok(configuredSource.includes(FAKE[name]), `prepared config omitted ${name}`);
  }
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

  const messagePath = path.join(projectDir, 'tgcloud', 'handlers', 'message.js');
  const beforeFetch = [fs.readFileSync(configPath, 'utf8'), fs.readFileSync(messagePath, 'utf8')];
  const fetched = await runCli(['fetch']);
  assertSuccess(fetched, 'fetch');
  assert.deepEqual([fs.readFileSync(configPath, 'utf8'), fs.readFileSync(messagePath, 'utf8')], beforeFetch, 'fetch changed working files');

  const status = await runCli(['status']);
  assertSuccess(status, 'status');
  const pushed = await runCli(['push', 'tgcloud']);
  assertSuccess(pushed, 'targeted push');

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
  const sentConfig = deploy.changed_sources['lib/turso-config'];
  assert.equal(typeof sentConfig, 'string');
  for (const name of ['TURSO_DATABASE_URL', 'TURSO_AUTH_TOKEN', 'ADMIN_ID', 'ACCOUNT_ID_SECRET']) {
    assert.ok(sentConfig.includes(FAKE[name]), `deploy omitted runtime ${name}`);
  }
  assert.equal(JSON.stringify(deploy).includes(FAKE.TGCLOUD_TOKEN), false, 'CLI token appeared in the deploy body');
  assert.equal(mock.state.requests.some(request => request.path.includes('/migrate')), false, 'push attempted a migration');

  // A revision conflict must fail closed rather than retrying unconditionally.
  const refetched = await runCli(['fetch']);
  assertSuccess(refetched, 'second fetch');
  fs.appendFileSync(path.join(projectDir, 'tgcloud', 'lib', 'answers.js'), '\n// offline revision-conflict rehearsal\n');
  mock.state.mismatch = true;
  const conflict = await runCli(['push', 'tgcloud']);
  assert.notEqual(conflict.code, 0, 'revision conflict unexpectedly deployed');
  assert.equal(mock.state.deployBodies.length, 2, 'revision conflict was retried');
  assert.equal(mock.state.requests.some(request => request.path.includes('/migrate')), false);

  console.log('Telegram deploy offline rehearsal passed: secrets redacted, remote-only modules/static/schedules preserved, revision conflicts fail closed, no migration called.');
} finally {
  if (mock) {
    await new Promise(resolve => {
      mock.server.close(resolve);
      mock.server.closeAllConnections();
    });
  }
  fs.rmSync(temporaryRoot, { recursive: true, force: true });
}
