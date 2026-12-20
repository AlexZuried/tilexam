#!/usr/bin/env node
/* Build the minimal static Mini App hosted beside Telegram Serverless endpoints.
 *
 * The output deliberately excludes the regular website, question shards, source
 * TypeScript, and every backend module/secret. Telegram serves this folder and
 * POST /api/<endpoint> from the same app<app_id>.tgcloud.ai origin.
 *
 * Usage:
 *   node scripts/ci/build-telegram-mini-app.mjs
 *   node scripts/ci/build-telegram-mini-app.mjs --out-dir /tmp/project/dist \
 *     --esbuild-module /tmp/build/node_modules/esbuild/lib/main.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FRONTEND = path.join(ROOT, 'frontend');
const DEFAULT_OUT = path.join(ROOT, 'backend', 'telegram', 'dist');
const ENTRY_POINTS = ['utils', 'math', 'ui', 'tg-diagnostics', 'tg-store', 'tg-studio', 'tg-app'];
const STATIC_FILES = [
  'favicon.svg',
  'marking-schemes.json',
  'css/style.css',
  'css/components.css',
  'css/telegram.css'
];
const STATIC_DIRECTORIES = ['vendor/fonts', 'vendor/katex'];
const REQUIRED_OUTPUT = [
  'index.html',
  'tg.html',
  'favicon.svg',
  'marking-schemes.json',
  'css/style.css',
  'css/components.css',
  'css/telegram.css',
  'vendor/fonts/fonts.css',
  'vendor/katex/katex.min.css',
  'vendor/katex/katex.min.js',
  ...ENTRY_POINTS.map(name => `dist/${name}.js`)
];

function parseArgs(argv) {
  let outDir = DEFAULT_OUT;
  let esbuildModule = process.env.ESBUILD_MODULE || '';
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out-dir' && i + 1 < argv.length) outDir = argv[++i];
    else if (arg === '--esbuild-module' && i + 1 < argv.length) esbuildModule = argv[++i];
    else throw new Error(`Unknown or incomplete argument: ${arg}`);
  }
  return { outDir: path.resolve(outDir), esbuildModule };
}

function walk(directory, relative = '') {
  const files = [];
  for (const entry of fs.readdirSync(path.join(directory, relative), { withFileTypes: true })) {
    const child = relative ? path.posix.join(relative, entry.name) : entry.name;
    if (entry.isDirectory()) files.push(...walk(directory, child));
    else if (entry.isFile()) files.push(child);
  }
  return files;
}

function copyFile(relative, destination) {
  const source = path.join(FRONTEND, relative);
  if (!fs.statSync(source).isFile()) throw new Error(`Mini App asset is not a file: ${relative}`);
  const target = path.join(destination, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
}

function validateBundle(output) {
  const files = walk(output).map(name => name.split(path.sep).join('/')).sort();
  for (const required of REQUIRED_OUTPUT) {
    if (!files.includes(required)) throw new Error(`Mini App build omitted required asset: ${required}`);
  }
  const forbidden = files.filter(name => /^(?:data|src|tgcloud|backend)\//.test(name) ||
    name.endsWith('.map') || /(?:^|\/)turso-config\.js$/.test(name));
  if (forbidden.length) throw new Error(`Mini App build contains forbidden files: ${forbidden.join(', ')}`);

  // Check every local HTML script/stylesheet/link against the actual bundle.
  // External Telegram SDK URLs are intentionally excluded.
  for (const htmlName of ['index.html', 'tg.html']) {
    const html = fs.readFileSync(path.join(output, htmlName), 'utf8');
    for (const match of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
      const reference = match[1];
      if (/^(?:https?:|data:|#|mailto:)/.test(reference)) continue;
      const clean = reference.split(/[?#]/, 1)[0];
      if (!clean) continue;
      const resolved = path.posix.normalize(clean.replace(/^\.\//, ''));
      if (resolved.startsWith('../') || !files.includes(resolved)) {
        throw new Error(`${htmlName} references missing local asset: ${reference}`);
      }
    }
  }

  const bytes = files.reduce((total, name) => total + fs.statSync(path.join(output, name)).size, 0);
  if (bytes > 8 * 1024 * 1024) throw new Error(`Mini App bundle is unexpectedly large (${bytes} bytes); question data must not be included`);
  return { files, bytes };
}

export async function buildTelegramMiniApp(argv = process.argv.slice(2)) {
  const { outDir, esbuildModule } = parseArgs(argv);
  // The recursive replacement is restricted to a folder explicitly named dist;
  // this prevents an accidental --out-dir from deleting a source directory.
  if (path.basename(outDir) !== 'dist' || outDir === ROOT || outDir === FRONTEND) {
    throw new Error('Refusing unsafe output path; use a folder named dist (default: backend/telegram/dist)');
  }
  fs.mkdirSync(path.dirname(outDir), { recursive: true });
  const staging = fs.mkdtempSync(path.join(path.dirname(outDir), '.tg-mini-app-'));
  try {
    const require = createRequire(import.meta.url);
    let modulePath = esbuildModule;
    if (!modulePath) {
      try { modulePath = require.resolve('esbuild'); }
      catch { throw new Error('esbuild was not found. Run npm install or pass --esbuild-module /path/to/esbuild/lib/main.js'); }
    }
    const esbuild = require(path.resolve(modulePath));
    await esbuild.build({
      entryPoints: ENTRY_POINTS.map(name => path.join(FRONTEND, 'src', `${name}.ts`)),
      outdir: path.join(staging, 'dist'),
      bundle: false,
      format: 'iife',
      target: 'es2020',
      sourcemap: false,
      minify: false,
      logLevel: 'warning'
    });

    for (const relative of STATIC_FILES) copyFile(relative, staging);
    for (const relative of STATIC_DIRECTORIES) {
      fs.cpSync(path.join(FRONTEND, relative), path.join(staging, relative), { recursive: true });
    }
    // The printed Telegram static URL is the origin root. Keep /tg.html as an
    // alias for the existing Pages page and for straightforward verification.
    copyFile('tg.html', staging);
    fs.copyFileSync(path.join(staging, 'tg.html'), path.join(staging, 'index.html'));

    const { files, bytes } = validateBundle(staging);
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.renameSync(staging, outDir);
    console.log(`Telegram Mini App built: ${files.length} files, ${bytes} bytes (question data and backend secrets excluded).`);
    return { outDir, files, bytes };
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  try {
    await buildTelegramMiniApp();
  } catch (error) {
    console.error(`Telegram Mini App build failed: ${error.message}`);
    process.exitCode = 1;
  }
}
