# Deploying Tilexam

Two surfaces: **Cloudflare Pages** for the web frontend (this repo, static +
esbuild-compiled TypeScript) and **Telegram serverless** for the bot/Mini App
backend (`backend/telegram/` — see `docs/telegram.md`). This doc covers the
web side and the repo housekeeping that unblocks it.

## 1. Cloudflare Pages (frontend/ only)

`wrangler.toml` at the repo root pre-configures the project:

- name `tilexam` (the Pages project),
- `pages_build_output_dir = "frontend"` after the one-shot restructure (see §7);
  before running it, the value stays `"."` so the legacy flat layout keeps
  deploying while the move is in progress.
- `frontend/_headers` sets cache lifetimes: bank shards 1 day +
  stale-while-revalidate, dist/css 4 h, vendored libs 7 d. GitHub Pages ignores
  `_headers`, so it is safe to keep in the same branch that serves both.

Deploy options:

- **Dashboard:** Workers & Pages → tilexam → Settings → Build & deployments.
  The **Build command must be** (set it once, before running the restructure):

  ```bash
  npx -y esbuild frontend/src/*.ts --outdir=frontend/dist
  ```

  (An equivalent `npm run build` exists in `package.json`; the `npx` one-liner
  needs no install step in CI.) The **Deploy command** stays:

  ```bash
  npx wrangler pages deploy
  ```

  No args needed — `name` and `pages_build_output_dir` come from
  `wrangler.toml`. If the dashboard exposes a separate "Build output directory"
  field, set it to `frontend` (wrangler.toml governs wrangler deploys).
  If the deploy step fails with `Authentication error [code: 10000]` on
  `/accounts/.../pages/projects/<name>`, the build's `CLOUDFLARE_API_TOKEN`
  lacks scope: create a custom token with **Account → Cloudflare Pages → Edit**
  scoped to this account and set it as a secret environment variable on the
  project (Production). The `Super Administrator - All Privileges` line
  wrangler prints describes your account membership, not the token's
  permissions.
- **CLI:** `npx wrangler pages deploy . --project-name tilexam`

### Hard limits — read before the first deploy

| Limit | Value | Impact |
| --- | --- | --- |
| Max file size | 25 MiB | `jee_questions.json` (~64 MiB) **will fail the upload** — it lives on the orphan `data-source` branch (§2). The runtime bank `frontend/data/banks/*.json` shards are far under the cap |
| Max files | 20,000 | Fine today |

## 2. Housekeeping: source dumps off the served path

`main` ships only what the browser needs. The two big source files are the
original corpus inputs; the runtime reads the generated shards instead.

- **`jee_questions.json` (~64 MiB)** — canonical copy lives on the orphan
  `data-source` branch. `generate-banks.yml` fetches it from there when it is
  absent from the checkout.
- **`NEET_questions.json` (~20 MiB)** — moved to `data/NEET_questions.json` by
  the restructure (§7). It stays on `main` (under the 25 MiB cap), is **not
  served** by Pages (only `frontend/` deploys), and is the regeneration input
  for the NEET shards (`data/README.md` documents the corpus).

## 3. Status checks to require (branch protection)

Once set, protect `main` and require these checks (all exist in `ci.yml`):

- `corpus-render` — renders the whole bank through the math renderer, fails on
  KaTeX parse errors and renderer fallbacks
- `bank-integrity` — validates the bank manifest against the shard files so a
  stale manifest cannot deploy
- `telegram-tests` — runs identity/grading/persistence fixtures and the real-CLI
  loopback deployment rehearsal; no production credentials are used

## 4. Turso (questions) + Serverless SQLite (Telegram progress)

Read-side source with static-shard fallback (`docs/turso.md`). Bulk import is
zero-dependency:

```bash
export TURSO_DATABASE_URL=$(turso db show tilexam --http-url)
export TURSO_AUTH_TOKEN=<token>
node scripts/turso/upload.mjs --schema-only   # tables + indexes
node scripts/turso/upload.mjs                 # full corpus upsert (idempotent)
```

The Telegram backend (see `docs/telegram.md`) reads questions from Turso and
stores Telegram profiles/attempts/XP/levels in Serverless SQLite. Keep all
Turso tokens and the account-ID secret server-side only; the Mini App receives
no database credentials. Apply the additive Serverless schema only through the
explicit reviewed, exact-allowlist migration workflow after backup/staging
review.

### Telegram Actions automation

`.github/workflows/ci.yml` runs for pull-request activity and again when a PR is
merged. Post-merge jobs check out `pull_request.merge_commit_sha`, so they test
the actual `main` result. Closed-unmerged PRs and direct pushes do not run CI;
manual dispatch remains available. This CI has read-only contents permission,
receives no production secrets, and never migrates or deploys Telegram.

`.github/workflows/telegram-migrate.yml` and `telegram-deploy.yml` are both
manual-dispatch only; merging or pushing does not deploy or migrate. Run the
migration dry-run/apply/local-verify sequence first, then dispatch deployment on
`main`. Deployment uses `CLI_ACCESS_TOKEN`, `TURSO_DATABASE_URL`,
`TURSO_AUTH_TOKEN`, `ADMIN_ID`, and `ACCOUNT_ID_SECRET`, maps the first to
`TGCLOUD_TOKEN`, renders runtime configuration only in runner temp, and runs
targeted `tgcloud push tgcloud dist` without `--force`. Remote-only
modules/static/schedules are retained and deployment never applies a migration.
Read-only local schema verification gates the push, and local plus `GET /migrate`
verification follows it. The migration job receives only the CLI token and
requires exact-SHA/environment approval. See `docs/telegram.md` §3 for the full
operator sequence, evidence requirements, and offline rehearsals.

## 5. Fonts + KaTeX (already self-hosted)

Webfonts are self-hosted under `frontend/vendor/fonts/` (three latin-subset
variable woff2 files, ~78 KB total) — zero requests to fonts.googleapis.com.
The `.github/workflows/vendor-fonts.yml` workflow re-vendors them whenever the
font scripts change. KaTeX ships from `frontend/vendor/katex/`.

## 6. Post-restructure workflow updates (user-maintained)

Workflows under `.github/workflows/` are maintained by hand (automation never
commits to them). After running the restructure (§7), update:

- **`generate-banks.yml`** — `paths:` filter becomes `data/jee_questions.json`;
  the fetch step should write the dump to `data/jee_questions.json`; the commit
  step becomes `git add frontend/data/banks`.
- **`vendor-fonts.yml`** — the commit step becomes
  `git add frontend/vendor/fonts frontend/*.html`.
- **`ci.yml`** — insert a build step before the corpus-render job runs
  `test.js` (it loads the built `frontend/dist/*.js`):

  ```yaml
  - name: Build frontend
    run: npx -y esbuild frontend/src/*.ts --outdir=frontend/dist
  ```

## 7. Restructure runbook (one-time)

After pulling the commits that add `frontend/`, `backend/`, `scripts/` and
`data/`:

1. Set the dashboard Build command (§1).
2. Run `node scripts/restructure.mjs` — it rewrites the remaining root pages
   into `frontend/` (dist/ refs, tilexam branding, counts stripped from
   marketing text — any count-like strings it cannot safely remove are logged
   for manual review), converts `js/*.js` → `frontend/src/*.ts`, moves `css/`,
   `vendor/`, the data JSONs and `data/banks/` into `frontend/`, moves
   `NEET_questions.json` to `data/`, deletes the replaced root files, flips
   `wrangler.toml` to `pages_build_output_dir = "frontend"`, and commits +
   pushes everything in one atomic commit (the live site never serves a
   half-moved tree).
3. Update the three workflows (§6).
4. Pushes to `main` after that deploy the new layout automatically.
