# Tilexam — Practice Smarter for Competitive Exams

A modern, fully responsive **educational platform for competitive exam
preparation and MCQ practice**: pure HTML + CSS on the web, **TypeScript**
frontend sources compiled with esbuild, a **Telegram serverless** bot backend
and a **Turso** database. Cloudflare Pages hosts the regular static website;
Telegram hosts the Mini App and its `/api` endpoints on the same origin.

Tilexam covers **SSC CGL, IBPS PO, RRB NTPC, UPSC CSE Prelims, CUET (UG), JEE
Main, JEE Advanced and NEET** — tens of thousands of real previous-year
questions (JEE Main 2002–2026, JEE Advanced 1978–2026, NEET/AIPMT 1988–2026)
plus curated practice sets for the general exams — with real negative marking,
timed mock tests and honest performance analytics.

> Tilexam is an independent, original platform. It is inspired by the
> *functionality* of modern exam-prep sites but uses its own design system,
> branding and content.

## Repository layout

```
frontend/               static site — the Cloudflare Pages output dir
  index.html ...        pages (tilexam branding, dist/ script refs)
  src/*.ts              TypeScript sources -> dist/*.js (esbuild, npm run build)
  css/                  design system + components
  vendor/               self-hosted fonts + KaTeX (zero third-party requests)
  data/                 exams.json, general-*.json, mock_tests.json + banks/ (generated shards)
backend/telegram/       Telegram serverless bot + same-origin Mini App
  tgcloud.jsonc         project config; static source is dist/
  dist/                 generated, git-ignored Mini App bundle (npm run build:telegram)
  tgcloud/              endpoints/ handlers/ lib/ schema.js (see docs/telegram.md)
  migrations/           manual review-only SQL; never applied by local tests
data/                   source question banks (NOT served; regeneration inputs)
docs/                   DEPLOYMENT / telegram / turso / UX-AUDIT guides
scripts/                split_bank.py, restructure.mjs, turso/upload.mjs, ci/, corpus-test/
wrangler.toml           Cloudflare Pages config (name tilexam, output dir frontend)
package.json            build/check scripts + @tgcloud/cli, esbuild, typescript
```

## Quick start (local)

```bash
npm install
npm run build     # esbuild frontend/src/*.ts -> frontend/dist/*.js
npm run build:telegram  # minimal same-origin bundle -> backend/telegram/dist/
npm run check     # tsc --noEmit over frontend/src
npm run test:telegram          # offline identity/grading/profile/endpoint/bot fixtures
npm run test:telegram-frontend # offline bundle + HTTP 405 diagnostics/retry fixtures

cd frontend
python3 -m http.server 8080
# open http://localhost:8080 (dist/ must exist first)
```

## Telegram Mini App (practice + saved profile/progress)

Open the bot's `/practice` command or menu button →
`https://app<app_id>.tgcloud.ai/` (use the exact URL printed by `tgcloud push`).
The static page and `POST /api/<name>` endpoints share this origin; hosting the
page on Cloudflare Pages instead causes HTTP 405 before backend code runs. The
Telegram platform verifies the Mini App's `initData` **before any backend code
runs**, so the feed is exclusively for Telegram users — opening the page in a
plain browser shows a lock screen and performs zero endpoint calls.

- **8 questions per page**, fixed server-side; exam tabs for JEE Main,
  JEE Advanced and NEET.
- **Automatic Telegram profiles**: the first verified visit creates a Serverless
  SQLite profile with a non-sequential numeric account ID and refreshes the
  Telegram display name/username on later visits.  Private Telegram IDs never
  become browser profile fields.
- **Persistent progress**: attempts, correct-answer XP, increasing level
  thresholds and streaks are saved in Serverless SQLite and restored after
  reopening. Incorrect and self-assessed attempts earn 0 XP. Questions still
  come from Turso through Telegram Serverless.
- **Question counts are admin-only**: the backend returns totals / per-exam
  counts only when the caller's Telegram id equals `ADMIN_ID`; everyone else
  gets plain Prev/Next pagination with no counts.
- **Actionable admin diagnostics**: endpoint failures show the endpoint, HTTP
  status, host, category, time, and remediation hint. Reports exclude initData,
  answers, tokens, and Telegram user IDs. HTTP 405 specifically identifies a
  hosting/API-routing error; rerunning migration does not fix it.
- Setup: fill `backend/telegram/tgcloud/lib/turso-config.js` locally
  (`TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `ADMIN_ID`, a random
  `ACCOUNT_ID_SECRET`, and the public Telegram `MINI_APP_URL`), and keep secrets
  out of git with `git update-index --skip-worktree`. First run the manual
  `telegram-migrate.yml` dry-run/exact-apply/local-verify sequence with reviewed
  backup/staging evidence; only then run `npm run tg:push` or manually dispatch
  `telegram-deploy.yml` on `main`. CI runs for pull requests and again after a
  PR is merged, using the actual merge commit; direct pushes do not trigger it.
  Post-merge CI has no production secrets and does not migrate or deploy.
  Deployment derives the public app URL from `CLI_ACCESS_TOKEN`, rechecks the
  local schema before push and `GET /migrate` afterward, and smoke-tests API
  routing without user credentials. Set the exact printed URL in **BotFather**
  as well as `MINI_APP_URL`; this menu update is required for the existing bot
  menu. Bot commands: `/start`, `/plan` (guided Study Compass), `/practice`, `/help`,
  `/id`, and `/stats` (counts, admin only).
  Full walkthrough and 405 runbook: `docs/telegram.md`; future member-number/RBAC
  design: `ideas.md`.

## The question pipeline

```
data/NEET_questions.json   (+ jee_questions.json on the data-source branch)
        │  python3 scripts/split_bank.py
        ▼
frontend/data/banks/       per-exam-year shards + index.json manifest
        │  node scripts/turso/upload.mjs
        ▼
Turso                      serving source for the Mini App + web read fallback
```

Only the years a student actually opens are fetched by the site, so the first
page load stays small no matter how large the source banks are.
`scripts/ci/check-bank.mjs` validates the manifest against the shards on every
push, so a stale manifest can never deploy.

## TypeScript note

Sources live in `frontend/src/*.ts`; `frontend/dist/` is **generated output**
(git-ignored, produced by the Pages build command) — never edit it by hand.
The modules are classic scripts sharing the `window.MX` namespace (no ES
module imports), loaded in dependency order via `<script defer>`.

## Admin access (owner bootstrap)

There is no public demo account. The admin account is created by a hidden,
owner-only bootstrap: open `login.html#bootstrap` once on your own device,
which seeds the built-in admin account (`admin@tilexam.com`, credentials
defined in `frontend/src/auth.ts` — **change them before using this in
production**). Everyone else registers normally as a student. The bot-side
admin is separate: set `ADMIN_ID` in the backend config (see above).

> Authentication, bookmarks and analytics are intentionally front-end only
> (localStorage) to keep the web plane deployable anywhere as a static site.
> Telegram users get server-side progress in Telegram Serverless SQLite via the
> Mini App; Turso remains the question bank.

## Question data format (schema v2)

Questions are grouped by **exam → year → paper → subject** with shared
metadata at the parent level:

```json
{
  "schema": { "version": 2 },
  "questions": {
    "SSC CGL": {
      "2024": [
        {
          "id": "ssc-cgl-2024-tier1-practice",
          "title": "SSC CGL 2024 Tier-1 Practice Set",
          "subjects": {
            "General Awareness": [
              {
                "id": "ssc-ga-art51a",
                "type": "mcq",
                "difficulty": "Easy",
                "chapter": "indian-polity",
                "marks": [2, -0.5],
                "question": {
                  "text": ["Article 51A of the Constitution of India deals with:"],
                  "options": [
                    { "label": "A", "text": ["Fundamental Rights"], "correct": false },
                    { "label": "B", "text": ["Fundamental Duties"], "correct": true }
                  ]
                },
                "solution": {
                  "text": ["Article 51A lists the Fundamental Duties..."],
                  "answer": { "correct_options": ["B"] }
                }
              }
            ]
          }
        }
      ]
    }
  }
}
```

Key rules:

- Text fields are **arrays of lines**; join with a newline.
- `marks` is `[positive, negative]`.
- `difficulty` is optional (`Easy` / `Moderate` / `Hard`, defaults to `Moderate`).
- Supported types: `mcq`, `mcqm`, `integer`, `subjective`, `fill-blanks`, `t/f`.
- Absent fields are empty/null — the normalizer tolerates missing solutions
  and answers; ambiguous ones stay self-assessed (nothing is guessed).

**To add a new eager bank:** drop a schema-v2 JSON file into `frontend/data/`
and add its path to `EAGER_BANKS` in `frontend/src/data.ts`. Large banks should
go the `frontend/data/banks/` route instead so students never download more
than they open.

## Design system

All styling lives in `frontend/css/style.css` on CSS custom properties —
change the brand in seconds. Dark mode is a token override on
`[data-theme="dark"]`, toggled from the header and persisted per browser.
Typography is fully self-hosted (`frontend/vendor/fonts`) — the site makes
zero third-party font or CDN requests.

## Roadmap

- Telegram Mini App backend — **implemented in this working tree** (`backend/telegram/`)
- automatic profiles, mobile progress, persistent attempts — **implemented; not deployed by local tests**
- top-admin member-number approval and officer/sergeant/vice-commander RBAC — see `ideas.md`
- attempts / bookmarks / results for the separate regular web backend — later phase
- Hindi and other language variants
- Web backend with the same endpoint contract (progress linked `tg_id ↔ email`)
- Import/export of bookmark lists and custom banks (JSON download/upload)

## License

[MIT](LICENSE) — free to use, modify and deploy. The curated banks in
`frontend/data/general-*.json` consist of original demo items;
`data/NEET_questions.json` contains public previous-year exam questions in the
schema-v2 format described above.
