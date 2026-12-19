#!/usr/bin/env node
/* Validate CI secrets and render Telegram's server-only runtime configuration.
 *
 * Telegram Serverless modules cannot read process.env. The deployment workflow
 * therefore copies backend/telegram to an isolated runner directory and runs
 * this script against that copy. Real values are never written to the checkout.
 *
 * Usage:
 *   node scripts/ci/prepare-telegram-deploy.mjs --check
 *   node scripts/ci/prepare-telegram-deploy.mjs --project-dir /tmp/telegram-copy
 *
 * Required environment names:
 *   TGCLOUD_TOKEN (mapped from the GitHub secret CLI_ACCESS_TOKEN)
 *   TURSO_DATABASE_URL, TURSO_AUTH_TOKEN, ADMIN_ID, ACCOUNT_ID_SECRET
 * MINI_APP_URL is derived from only the public app ID in TGCLOUD_TOKEN; the
 * token secret is never rendered into runtime source or static output.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = fs.realpathSync(path.resolve(path.dirname(SCRIPT_PATH), '..', '..'));
const CONFIG_RELATIVE = path.join('tgcloud', 'lib', 'turso-config.js');
const REQUIRED_NAMES = [
  'TGCLOUD_TOKEN',
  'TURSO_DATABASE_URL',
  'TURSO_AUTH_TOKEN',
  'ADMIN_ID',
  'ACCOUNT_ID_SECRET'
];
const RUNTIME_NAMES = [
  'TURSO_DATABASE_URL',
  'TURSO_AUTH_TOKEN',
  'ADMIN_ID',
  'ACCOUNT_ID_SECRET',
  'MINI_APP_URL'
];

function displayName(name) {
  return name === 'TGCLOUD_TOKEN' ? 'CLI_ACCESS_TOKEN (mapped to TGCLOUD_TOKEN)' : name;
}

export function deriveMiniAppUrl(token) {
  const match = /^app(\d+):[A-Za-z0-9_-]+$/.exec(String(token || ''));
  if (!match) throw new Error('CLI_ACCESS_TOKEN has an invalid format; expected app<id>:<secret>');
  // Only the public numeric app ID is used. The token secret is never rendered
  // into runtime source, static files, logs, or the browser.
  return `https://app${match[1]}.tgcloud.ai/`;
}

function isWithin(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

export function validateDeploySecrets(env = process.env) {
  const missing = REQUIRED_NAMES.filter(name => {
    const value = env[name];
    return typeof value !== 'string' || value.trim() === '';
  });
  if (missing.length) {
    throw new Error(`Missing required Actions secrets: ${missing.map(displayName).join(', ')}`);
  }

  for (const name of REQUIRED_NAMES) {
    if (env[name] !== env[name].trim()) {
      throw new Error(`${displayName(name)} has leading or trailing whitespace`);
    }
  }

  if (!/^app\d+:[A-Za-z0-9_-]+$/.test(env.TGCLOUD_TOKEN)) {
    throw new Error('CLI_ACCESS_TOKEN has an invalid format; expected app<id>:<secret>');
  }

  let databaseUrl;
  try {
    databaseUrl = new URL(env.TURSO_DATABASE_URL);
  } catch {
    throw new Error('TURSO_DATABASE_URL is not a valid URL');
  }
  if (!['https:', 'libsql:', 'turso:'].includes(databaseUrl.protocol) || !databaseUrl.hostname) {
    throw new Error('TURSO_DATABASE_URL must be an HTTPS, libsql, or turso database URL');
  }
  if (databaseUrl.username || databaseUrl.password) {
    throw new Error('TURSO_DATABASE_URL must not contain embedded credentials');
  }

  if (!/^[1-9]\d{0,19}$/.test(env.ADMIN_ID)) {
    throw new Error('ADMIN_ID must be a canonical positive Telegram user ID of at most 20 digits');
  }
  if (Buffer.byteLength(env.ACCOUNT_ID_SECRET, 'utf8') < 32) {
    throw new Error('ACCOUNT_ID_SECRET must contain at least 32 UTF-8 bytes');
  }

  return Object.fromEntries(REQUIRED_NAMES.map(name => [name, env[name]]));
}

function jsString(value) {
  // JSON string escaping is valid JavaScript; also escape the two historical
  // JavaScript line-separator edge cases explicitly.
  return JSON.stringify(value)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function renderRuntimeConfig(source, values) {
  let rendered = source;
  for (const name of RUNTIME_NAMES) {
    const emptyExport = new RegExp(`export const ${name}\\s*=\\s*'';`, 'g');
    const matches = rendered.match(emptyExport) || [];
    if (matches.length !== 1) {
      throw new Error(`Expected exactly one empty ${name} export in ${CONFIG_RELATIVE}; refusing to overwrite configured source`);
    }
    const target = new RegExp(`(export const ${name}\\s*=\\s*)'';`);
    rendered = rendered.replace(target, (_match, prefix) => `${prefix}${jsString(values[name])};`);
  }
  return rendered;
}

function parseArgs(argv) {
  let projectDir = null;
  let check = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--check') {
      check = true;
    } else if (arg === '--project-dir') {
      if (projectDir !== null || i + 1 >= argv.length) throw new Error('Usage: --project-dir <isolated-directory> [--check]');
      projectDir = argv[++i];
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!check && !projectDir) throw new Error('Pass --check or --project-dir <isolated-directory>');
  return { projectDir, check };
}

export function prepareTelegramDeploy(argv = process.argv.slice(2), env = process.env) {
  const { projectDir, check } = parseArgs(argv);
  const values = validateDeploySecrets(env);
  if (check) {
    console.log('Telegram deploy secret preflight passed; values withheld.');
    return null;
  }

  const absoluteProject = fs.realpathSync(path.resolve(projectDir));
  const configPath = path.resolve(absoluteProject, CONFIG_RELATIVE);
  const realConfigPath = fs.realpathSync(configPath);
  const realRepoRoot = fs.realpathSync(REPO_ROOT);
  if (isWithin(realRepoRoot, realConfigPath)) {
    throw new Error('Refusing to write secrets inside the repository; use an isolated temporary project copy');
  }

  const source = fs.readFileSync(realConfigPath, 'utf8');
  const rendered = renderRuntimeConfig(source, {
    ...values,
    MINI_APP_URL: deriveMiniAppUrl(values.TGCLOUD_TOKEN)
  });
  const temporaryPath = `${realConfigPath}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporaryPath, rendered, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temporaryPath, realConfigPath);
    fs.chmodSync(realConfigPath, 0o600);
  } finally {
    fs.rmSync(temporaryPath, { force: true });
  }

  console.log('Prepared server-only Telegram configuration in the isolated project copy; values withheld.');
  return realConfigPath;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === SCRIPT_PATH;
if (invokedDirectly) {
  try {
    prepareTelegramDeploy();
  } catch (error) {
    console.error(`Telegram deploy preparation failed: ${error.message}`);
    process.exitCode = 1;
  }
}
