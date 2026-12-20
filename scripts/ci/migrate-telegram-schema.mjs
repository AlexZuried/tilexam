#!/usr/bin/env node
/* Review, apply, or verify Telegram Serverless schema changes through the
 * pinned CLI's structured migration API. No runtime config or Turso secrets are
 * needed. Apply requires the exact reviewed Studio allowlist plus backup/staging refs.
 *
 *   node scripts/ci/migrate-telegram-schema.mjs --cli-dir <cli> --project-dir <backend/telegram> --dry-run
 *   node scripts/ci/migrate-telegram-schema.mjs --cli-dir <cli> --project-dir <backend/telegram> --apply --allow <change-id> [--allow ...]
 *   node scripts/ci/migrate-telegram-schema.mjs --cli-dir <cli> --project-dir <backend/telegram> --verify
 *   node scripts/ci/migrate-telegram-schema.mjs --cli-dir <cli> --project-dir <backend/telegram> --verify-deployed
 *
 * --verify compares the database with the local schema. --verify-deployed also
 * requires GET /migrate to be clean, so use it after deploying schema.js.
 * Apply always re-reads the local plan and requires a clean local postflight.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ADDITIVE_KINDS = new Set(['create_table', 'create_column', 'create_index']);
// This runner is intentionally specific to the reviewed Studio rollout. The
// server may include the new table's index in create_table or report it separately.
const REVIEWED_ADDITIVE_IDS = new Set([
  'create_table:telegram_sessions',
  'create_index:telegram_sessions.idx_telegram_sessions_account_updated',
  'create_column:telegram_attempts.marks',
  'create_column:telegram_attempts.score'
]);
const CLI_VERSION = '0.3.0';
const MODES = new Set(['dry-run', 'apply', 'verify', 'verify-deployed']);

function parseArgs(argv) {
  const options = { cliDir: '', projectDir: '', mode: '', allow: [] };
  const chooseMode = mode => {
    if (options.mode) throw new Error('Choose only one migration mode');
    options.mode = mode;
  };
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (['--cli-dir', '--project-dir', '--allow', '--allow-ids'].includes(argument)) {
      if (index + 1 >= argv.length) throw new Error(`Missing value after ${argument}`);
      const value = argv[++index];
      if (argument === '--cli-dir') options.cliDir = value;
      else if (argument === '--project-dir') options.projectDir = value;
      else if (argument === '--allow') options.allow.push(value);
      else options.allow.push(...String(value).split(/[\n,]/).map(id => id.trim()).filter(Boolean));
    } else if (argument === '--dry-run') chooseMode('dry-run');
    else if (argument === '--apply') chooseMode('apply');
    else if (argument === '--verify') chooseMode('verify');
    else if (argument === '--verify-deployed') chooseMode('verify-deployed');
    else throw new Error(`Unknown argument: ${argument}`);
  }
  if (!options.mode) options.mode = 'verify';
  if (!MODES.has(options.mode)) throw new Error(`Unknown migration mode: ${options.mode}`);
  if (!options.cliDir || !options.projectDir) throw new Error('Pass --cli-dir and --project-dir');
  if (new Set(options.allow).size !== options.allow.length) throw new Error('Duplicate --allow change id');
  if (options.mode !== 'apply' && options.allow.length) throw new Error('--allow is only valid with --apply');
  return options;
}

function targetOf(change) {
  if (change.column) return `${change.table}.${change.column}`;
  if (change.index) return `${change.table}.${change.index}`;
  return String(change.table || 'unknown');
}

function cleanReference(value, name) {
  const reference = String(value || '').trim();
  if (!reference || reference.length > 500 || /[\u0000-\u001f\u007f]/.test(reference)) {
    throw new Error(`${name} is required and must be a single-line reviewed reference`);
  }
  if (reference !== String(value)) throw new Error(`${name} has leading or trailing whitespace`);
}

function validateApiOrigin(env) {
  const raw = env.TG_CLOUD_API_URL || 'https://cloud.telegram.org';
  const url = new URL(raw);
  const loopback = ['127.0.0.1', 'localhost', '::1'].includes(url.hostname);
  const production = url.protocol === 'https:' && url.hostname === 'cloud.telegram.org' && (url.pathname === '/' || url.pathname === '');
  const allowedLoopback = loopback && url.protocol === 'http:' && env.TGCLOUD_ALLOW_LOOPBACK === '1';
  if ((!production && !allowedLoopback) || url.username || url.password || url.search || url.hash) {
    throw new Error('Refusing to send the CLI token to an unapproved migration API origin');
  }
  if (env.TGCLOUD_BETA === '1' || env.TGCLOUD_DEBUG === '1' || env.TGCLOUD_DEBUG === 'true') {
    throw new Error('Beta/debug migration API modes are forbidden');
  }
}

function validateChanges(result, changeId, label) {
  if (!result || !Array.isArray(result.db_changes)) throw new Error(`${label} omitted db_changes`);
  const seen = new Set();
  return result.db_changes.map(change => {
    if (!change || typeof change !== 'object' || Array.isArray(change)) throw new Error(`${label} returned a malformed change`);
    if (typeof change.status !== 'string' || typeof change.kind !== 'string') throw new Error(`${label} omitted change status/kind`);
    const id = String(changeId(change));
    // SQLite identifiers emitted by schema.js are conservative. Reject control
    // characters, log injection, and malformed IDs before displaying or applying.
    if (id.length > 300 || !/^[a-z][a-z0-9_]*:[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)?$/.test(id)) {
      throw new Error(`${label} returned an invalid change id`);
    }
    if (change.kind.length > 80 || change.status.length > 40 ||
        !/^[a-z][a-z0-9_]*$/.test(change.kind) || !/^[a-z][a-z0-9_]*$/.test(change.status)) {
      throw new Error(`${label} returned invalid change metadata`);
    }
    if (seen.has(id)) throw new Error(`${label} returned duplicate change id ${id}`);
    seen.add(id);
    return { change, id };
  });
}

function printChanges(changes) {
  for (const { change, id } of changes) {
    console.log(`${change.status} ${id} (${change.kind}: ${targetOf(change)})`);
  }
}

function reviewedPlanError(changes) {
  const unsupported = changes.filter(({ change }) => change.status !== 'good' || !ADDITIVE_KINDS.has(change.kind));
  if (unsupported.length) {
    return 'Non-additive/warning/manual changes require separate review: ' + unsupported.map(({ id }) => id).join(', ');
  }
  const unexpected = changes.filter(({ id }) => !REVIEWED_ADDITIVE_IDS.has(id));
  if (unexpected.length) {
    return 'Changes outside the reviewed Studio additive plan: ' + unexpected.map(({ id }) => id).join(', ');
  }
  return '';
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const env = process.env;
  validateApiOrigin(env);
  const token = String(env.TGCLOUD_TOKEN || '');
  if (!/^app\d+:[A-Za-z0-9_-]+$/.test(token)) throw new Error('TGCLOUD_TOKEN has an invalid format');

  const cliRoot = path.resolve(options.cliDir);
  const packageJson = JSON.parse(fs.readFileSync(path.join(cliRoot, 'package.json'), 'utf8'));
  if (packageJson.version !== CLI_VERSION) throw new Error(`Expected @tgcloud/cli ${CLI_VERSION}`);
  const schemaPath = path.join(path.resolve(options.projectDir), 'tgcloud', 'schema.js');
  const schemaStat = fs.lstatSync(schemaPath);
  if (!schemaStat.isFile() || schemaStat.isSymbolicLink()) {
    throw new Error('tgcloud/schema.js must be a regular file, not a symbolic link');
  }
  const schema = fs.readFileSync(schemaPath, 'utf8');

  if (options.mode === 'apply') {
    if (!options.allow.length) throw new Error('Apply requires at least one exact --allow change id');
    cleanReference(env.MIGRATION_BACKUP_REFERENCE, 'MIGRATION_BACKUP_REFERENCE');
    cleanReference(env.MIGRATION_STAGING_REFERENCE, 'MIGRATION_STAGING_REFERENCE');
    for (const id of options.allow) cleanReference(id, 'Invalid --allow change id');
  }

  const [{ applyMigration, getMigrationStatus }, { changeId }] = await Promise.all([
    import(pathToFileURL(path.join(cliRoot, 'src', 'api', 'endpoints.js')).href),
    import(pathToFileURL(path.join(cliRoot, 'src', 'core', 'db-changes.js')).href)
  ]);
  const localStatus = async label => validateChanges(
    await applyMigration(token, { schema, dry_run: true }), changeId, label
  );
  const deployedStatus = async label => validateChanges(
    await getMigrationStatus(token), changeId, label
  );

  const preview = await localStatus('Migration preview');
  console.log(`Migration ${options.mode}: ${preview.length} local-schema change(s)`);
  printChanges(preview);

  if (options.mode === 'dry-run') {
    const planError = reviewedPlanError(preview);
    if (planError) throw new Error('Dry-run preflight failed: ' + planError);
    console.log('Dry run complete; no schema changes were applied. The plan is within the reviewed additive set.');
    return;
  }

  if (options.mode === 'verify' || options.mode === 'verify-deployed') {
    if (preview.length) throw new Error('Local schema verification failed; deployment remains blocked');
    console.log('Local schema verification passed: database matches schema.js.');
    if (options.mode === 'verify-deployed') {
      const deployed = await deployedStatus('Deployed schema verification');
      console.log(`Deployed schema verification: ${deployed.length} change(s)`);
      printChanges(deployed);
      if (deployed.length) throw new Error('GET /migrate is not clean; deployed schema verification failed');
      console.log('Deployed schema verification passed: GET /migrate is clean.');
    }
    return;
  }

  // Apply is deliberately narrower than `tgcloud migrate --yes`: no warning,
  // manual, undocumented, destructive, type-changing, or unlisted change passes.
  const planError = reviewedPlanError(preview);
  if (planError) throw new Error(planError);
  const ids = preview.map(({ id }) => id);
  const allowed = new Set(options.allow);
  const missing = ids.filter(id => !allowed.has(id));
  const stale = options.allow.filter(id => !ids.includes(id));
  if (missing.length || stale.length) {
    throw new Error(`Allowlist must exactly match the reviewed plan; missing=[${missing.join(', ')}], stale=[${stale.join(', ')}]`);
  }

  if (ids.length) {
    await applyMigration(token, { apply: ids, schema });
    const postflight = await localStatus('Migration postflight');
    console.log(`Migration postflight: ${postflight.length} local-schema change(s)`);
    printChanges(postflight);
    if (postflight.length) throw new Error('Local schema is not clean after migration; deployment remains blocked');
    console.log(`Applied ${ids.length} additive change(s); local schema verification passed.`);
  }

  // The CLI documents that applying a local schema does not update the deployed
  // schema snapshot. Read GET /migrate for visibility, but do not misreport its
  // expected pre-push transitional diff as a clean deployed verification.
  const deployed = await deployedStatus('Post-apply deployed schema status');
  console.log(`Post-apply GET /migrate: ${deployed.length} change(s) against the currently deployed schema`);
  printChanges(deployed);
  if (deployed.length) {
    console.log('Deployed verification remains pending until schema.js is pushed; run --verify-deployed afterward.');
  } else {
    console.log('Post-apply GET /migrate is clean.');
  }
}

main().catch(error => {
  const token = String(process.env.TGCLOUD_TOKEN || '');
  const publicPart = token.includes(':') ? token.slice(0, token.indexOf(':')) + ':***' : '***';
  let message = String(error && error.message || error);
  if (token) message = message.split(token).join(publicPart);
  message = message.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  console.error('Telegram migration failed: ' + message);
  process.exitCode = 1;
});
