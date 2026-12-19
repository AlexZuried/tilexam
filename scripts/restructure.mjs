#!/usr/bin/env node
/* Tilexam - one-shot repo restructure (run ONCE from the repo root).
   ----------------------------------------------------------------------------
   The new layout (committed via the GitHub API) is:

     frontend/          everything Cloudflare Pages serves (pages_build_output_dir)
       index.html tg.html + the other pages   (tilexam branding, dist/ script refs)
       src/*.ts         TypeScript sources -> dist/*.js (esbuild at deploy)
       css/ vendor/     styles + self-hosted fonts/KaTeX   (moved by THIS script)
       data/            banks shards + exams.json + general-*.json (moved HERE)
       _headers robots.txt sitemap.xml favicon.svg site.webmanifest
     backend/telegram/  tgcloud bot backend (tgcloud.jsonc + tgcloud/)
     data/              source question banks (NOT served; regeneration inputs)
     docs/ scripts/     documentation + tooling

   The GitHub API cannot move big immutable blobs or run arbitrary text
   transforms, so THIS script performs every physical step with git mv/git rm
   plus small mechanical rewrites, all in ONE atomic commit - the live site
   goes straight from the old flat layout to the new one with no broken deploy
   in between:

     1. Pages: root *.html -> frontend/<name>.html with:
          src="js/..."                  -> src="dist/..."
          href="/maxelit/..."           -> href="/..."   (GitHub Pages project
                                           paths -> Pages site root, BEFORE the
                                           brand rename so 404.html keeps working)
          alexzuried.github.io/maxelit/ -> tilexam.pages.dev/
          Maxelit/maxelit               -> Tilexam/tilexam
        (index.html + tg.html already live in frontend/ - their root copies
         are just removed. Count-like strings found in pages are LOGGED for
         manual review, not auto-removed.)
     2. TypeScript: js/*.js -> frontend/src/<name>.ts (brandified; the runtime
        behavior is untouched - esbuild compiles them 1:1). js/tg-app.js and
        js/utils.js are skipped: their typed TS versions are already pushed.
        js/ is removed afterwards.
     3. Moves (history-preserving git mv): css -> frontend/css, vendor ->
        frontend/vendor, data/banks -> frontend/data/banks, the small data
        JSONs -> frontend/data/, NEET_questions.json -> data/, favicon.svg.
     4. Removals: replaced root files (js/, tgcloud/, tgcloud.jsonc, _headers,
        robots.txt, sitemap.xml, site.webmanifest) and the two doc stubs.
     4b. Docs the API rewrite did not cover (docs/UX-AUDIT.md) are brandified
        when they still mention maxelit.
     5. wrangler.toml: pages_build_output_dir "." -> "frontend" (LAST step: the
        deploy that picks this up also has the new tree).

   BEFORE running: set the Pages Build command to
         npx -y esbuild frontend/src/*.ts --outdir=frontend/dist
   (Deploy command stays `npx wrangler pages deploy` - docs/DEPLOYMENT.md).

   Idempotent: paths that are already moved/converted are skipped.

   Usage:  npm install          (once, for esbuild locally)
           node scripts/restructure.mjs
*/
'use strict';

import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

function git(args, { allowFail = false } = {}) {
  try {
    return execSync('git ' + args, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
  } catch (err) {
    if (allowFail) return null;
    console.error('\nFAILED: git ' + args);
    console.error(err.stderr ? err.stderr.toString() : err.message);
    process.exit(1);
  }
}

/* ---------- mechanical transforms (no manual rewrites needed) ---------- */
const URL_OLD = 'https://alexzuried.github.io/maxelit/';
const URL_NEW = 'https://tilexam.pages.dev/';
const COUNT_LIKE = /(\d{1,3}(?:,\d{3})+|\d+)\+?\s*(?:questions|PYQs|Qs)\b/gi;

function brandify(text) {
  return text
    .split(URL_OLD).join(URL_NEW)
    .split('Maxelit').join('Tilexam')
    .split('maxelit').join('tilexam')
    .split('MAXELIT').join('TILEXAM');
}

/* ORDER MATTERS: the GitHub-Pages project-path absolutes ("/maxelit/...") must
   become site-root paths BEFORE the brand rename, otherwise they would point
   at /tilexam/... which does not exist on the Pages site. */
function transformPage(html) {
  return html
    .split('src="js/').join('src="dist/')
    .split('="/maxelit/').join('="/')
    .split(URL_OLD).join(URL_NEW)
    .split('Maxelit').join('Tilexam')
    .split('maxelit').join('tilexam')
    .split('MAXELIT').join('TILEXAM');
}

/* Pages still at the root that need the mechanical rewrite into frontend/. */
const PAGES = [
  '404.html', 'about.html', 'admin.html', 'bookmarks.html', 'daily.html',
  'dashboard.html', 'exam.html', 'exams.html', 'login.html', 'mock-test.html',
  'mock-tests.html', 'practice.html', 'privacy.html', 'pyq.html', 'register.html',
];

/* js files whose typed TS version was already pushed by hand - skip the
   mechanical copy so it cannot overwrite them. */
const SKIP_TS = new Set(['tg-app.js', 'utils.js']);

/* Docs the API rewrite did not cover - brandified when they still mention
   the old name. */
const DOCS_TO_BRANDIFY = ['docs/UX-AUDIT.md'];

/* Old path -> new path via `git mv` (history-preserving). */
const MOVES = [
  ['data/banks', 'frontend/data/banks'],
  ['vendor', 'frontend/vendor'],
  ['css', 'frontend/css'],
  ['data/exams.json', 'frontend/data/exams.json'],
  ['data/general-cuet.json', 'frontend/data/general-cuet.json'],
  ['data/general-ibps-po.json', 'frontend/data/general-ibps-po.json'],
  ['data/general-rrb-ntpc.json', 'frontend/data/general-rrb-ntpc.json'],
  ['data/general-ssc-cgl.json', 'frontend/data/general-ssc-cgl.json'],
  ['data/general-upsc-prelims.json', 'frontend/data/general-upsc-prelims.json'],
  ['data/mock_tests.json', 'frontend/data/mock_tests.json'],
  ['NEET_questions.json', 'data/NEET_questions.json'],
  ['favicon.svg', 'frontend/favicon.svg'],
];

/* Replaced flat-layout paths whose replacement already lives at its new home. */
const DELETIONS = [
  'index.html', 'tg.html',
  'js', 'tgcloud', 'tgcloud.jsonc',
  '_headers', 'robots.txt', 'sitemap.xml', 'site.webmanifest',
  // consolidated doc stubs (content lives in docs/telegram.md + docs/turso.md)
  'docs/TELEGRAM-SERVERLESS.md', 'docs/TURSO.md',
];

function main() {
  console.log('Tilexam restructure');

  if (!existsSync('frontend/index.html')) {
    console.error('frontend/index.html is missing - `git pull` the latest main first (the new\nstructure is pushed separately, this script only performs the physical moves).');
    process.exit(1);
  }

  const pull = git('pull --ff-only', { allowFail: true });
  if (pull !== null) console.log('  pulled latest main');

  let pagesConverted = 0, tsConverted = 0, moved = 0, deleted = 0;
  const countFindings = [];

  /* 1. pages -> frontend/ */
  for (const name of PAGES) {
    if (!existsSync(name)) { console.log('  skip (already moved): ' + name); continue; }
    if (!existsSync(path.join('frontend', name))) {
      const html = readFileSync(name, 'utf8');
      for (const m of html.matchAll(COUNT_LIKE)) countFindings.push('  ' + name + ': "' + m[0] + '"');
      writeFileSync(path.join('frontend', name), transformPage(html));
      git('add "frontend/' + name + '"');
      pagesConverted++;
      console.log('  page:   ' + name + ' -> frontend/' + name + ' (dist/ refs, tilexam branding)');
    }
    git('rm -q -- "' + name + '"');
    deleted++;
  }
  for (const name of ['index.html', 'tg.html']) {
    if (existsSync(name)) { git('rm -q -- "' + name + '"'); deleted++; console.log('  page:   ' + name + ' root copy removed (frontend/' + name + ' already pushed)'); }
  }

  /* 2. js/*.js -> frontend/src/*.ts */
  if (existsSync('js')) {
    for (const f of readdirSync('js').sort()) {
      if (!f.endsWith('.js')) continue;
      if (SKIP_TS.has(f)) continue;
      const tsPath = path.join('frontend', 'src', f.slice(0, -3) + '.ts');
      if (!existsSync(tsPath)) {
        writeFileSync(tsPath, brandify(readFileSync(path.join('js', f), 'utf8')));
        git('add "' + tsPath + '"');
        tsConverted++;
        console.log('  ts:     js/' + f + ' -> ' + tsPath);
      }
    }
    git('rm -r -q -- js');
    deleted++;
    console.log('  removed: js/ (sources now live in frontend/src/*.ts)');
  }

  /* 3. moves */
  for (const [src, dst] of MOVES) {
    if (!existsSync(src)) { console.log('  skip (already moved): ' + src); continue; }
    mkdirSync(path.dirname(dst), { recursive: true });
    git('mv "' + src + '" "' + dst + '"');
    moved++;
    console.log('  moved:  ' + src + ' -> ' + dst);
  }

  /* 4. replaced flat-layout files */
  for (const p of DELETIONS) {
    if (!existsSync(p)) { console.log('  skip (already gone): ' + p); continue; }
    git('rm -r -q -- "' + p + '"');
    deleted++;
    console.log('  removed: ' + p);
  }

  /* 4b. brandify remaining docs */
  for (const doc of DOCS_TO_BRANDIFY) {
    if (!existsSync(doc)) continue;
    const t = readFileSync(doc, 'utf8');
    if (/maxelit/i.test(t)) {
      writeFileSync(doc, brandify(t));
      git('add "' + doc + '"');
      console.log('  docs:   ' + doc + ' -> tilexam branding');
    }
  }

  /* 5. flip the Pages output directory to frontend/ (last: deploys after this
        commit have the new tree + the dashboard build command). */
  const wt = readFileSync('wrangler.toml', 'utf8');
  if (wt.includes('pages_build_output_dir = "."')) {
    writeFileSync('wrangler.toml', wt.replace('pages_build_output_dir = "."', 'pages_build_output_dir = "frontend"'));
    console.log('  wrangler.toml: pages_build_output_dir -> "frontend"');
  }

  git('add -A');
  if (git('diff --cached --quiet', { allowFail: true }) === null) {
    git('commit -m "chore: restructure into frontend/ backend/ data/ (tilexam, TS sources)"');
    git('push origin main');
    console.log('\nDone: ' + pagesConverted + ' page(s) rewritten, ' + tsConverted + ' TS module(s) created, ' + moved + ' move(s), ' + deleted + ' removal(s); committed + pushed.');
  } else {
    console.log('\nNothing to commit - the restructure is already complete.');
  }

  if (countFindings.length) {
    console.log('\nCOUNT STRINGS FOUND (counts policy: admin-only - review and edit by hand):');
    console.log(countFindings.join('\n'));
  }

  console.log('\nNEXT (one-time):');
  console.log('  1. Cloudflare dashboard -> tilexam -> Settings:');
  console.log('       Build command:  npx -y esbuild frontend/src/*.ts --outdir=frontend/dist');
  console.log('       Deploy command: npx wrangler pages deploy   (unchanged)');
  console.log('  2. Update .github/workflows paths (docs/DEPLOYMENT.md, "Post-restructure workflow updates").');
  console.log('  3. Fill backend/telegram/tgcloud/lib/turso-config.js locally (Turso + ADMIN_ID + ACCOUNT_ID_SECRET), then:');
  console.log('       npm run tg:push && npm run tg:migrate');
}

main();
