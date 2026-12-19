# Turso — question bank only for the Telegram Mini App

Turso stores the **question corpus** used by the Telegram backend. Telegram
profiles, attempts, XP/levels, and streaks are stored separately in Telegram
Serverless built-in SQLite through `sdk/db` (`backend/telegram/tgcloud/schema.js`).

The regular Cloudflare Pages website remains static. Its browser-local demo
accounts and localStorage progress are not the verified Telegram profile system.
The existing regular-site optional Turso data path and static loading behavior
are deliberately unchanged by this review. A later decision to rely on Turso
must show a clear service error when it is unavailable; silently falling back to
static questions would hide an outage and produce inconsistent state.

## Data ownership

| Data | Canonical store | Access path |
| --- | --- | --- |
| Papers and questions | Turso `papers` / `questions` | Telegram Serverless `getQuestions`, `getAttempts`, and `recordAttempt` |
| Telegram identity/profile | Serverless SQLite `telegram_profiles` | Verified `ctx.initData.user` → `sdk/db` |
| Attempts and answer history | Serverless SQLite `telegram_attempts` | `recordAttempt` / `getAttempts` |
| XP, levels, streaks | Serverless SQLite profile columns | Derived by approved backend rules |
| Regular web demo accounts/progress | Browser localStorage | Existing web-only flow; not Telegram authentication |

Older installations may still contain Turso `users`, `attempts`, `bookmarks`,
`results`, and `streak_days` tables.  The importer retains those legacy tables for
backward compatibility, but the Telegram backend no longer reads or writes them.
Do not drop or migrate them implicitly; any old-data import needs a separately
reviewed plan.

No browser receives a Turso URL, write token, Telegram ID, or account-ID secret.
The Mini App calls only Telegram Serverless endpoints.

## 1. Create and load the question database

```bash
turso auth login
turso db create tilexam
turso db show tilexam --http-url            # https://tilexam-<org>.turso.io
turso db tokens create tilexam              # WRITE token; keep server-side
```

The importer uses the same public corpus files as the static website and sends
no requests in dry-run mode:

```bash
node scripts/turso/upload.mjs --dry-run
export TURSO_DATABASE_URL=https://tilexam-<org>.turso.io
export TURSO_AUTH_TOKEN=<write-token>
node scripts/turso/upload.mjs --schema-only
node scripts/turso/upload.mjs               # idempotent corpus upsert
```

Useful flags are `--exam "JEE Main"`, `--year 2025`, `--batch 150`, and
`--schema-only`.  `--wipe` is destructive and must never be part of an ordinary
deployment.  The importer creates the bank tables/indexes:

```text
papers(exam, year, paper_id, title, date, languages, listed, subject_counts, pdf_url, url)
questions(uid, exam, year, paper_id, subject, number, chapter, type, difficulty, data)
```

`questions.data` contains raw source-format question JSON.  The Telegram backend
reads it for display and for server-side grading; it does not trust a correctness
value supplied by the Mini App.

## 2. Configure the Telegram backend

Fill `backend/telegram/tgcloud/lib/turso-config.js` locally with:

- `TURSO_DATABASE_URL`
- `TURSO_AUTH_TOKEN` (server-side write token)
- `ADMIN_ID` (numeric Telegram ID for the initial top admin)
- `ACCOUNT_ID_SECRET` (random, at least 32 UTF-8 bytes; used only for numeric
  account-ID candidates)

The file is committed empty.  Follow the repository's local `skip-worktree`
convention and never commit real values.  See `docs/telegram.md` §3 for the exact
commands and the separate `npx tgcloud push tgcloud` / `npx tgcloud migrate` steps.

The backend's `lib/turso.js` uses the SDK `fetch` and Turso's `/v2/pipeline`
protocol.  It is not a browser client and has no npm dependency.

## 3. Serverless SQLite is not Turso

Run the Serverless schema migration only after reviewing `schema.js` and choosing
a staging/production maintenance window:

```bash
cd backend/telegram
npx tgcloud push tgcloud  # targeted code only; retains remote-only modules
npx tgcloud migrate       # built-in SQLite schema; separate, intentional operation
```

The new profile/attempt tables are additive on a fresh installation. Turso
corpus uploads do not create or migrate those Serverless tables. Conversely,
running `tgcloud migrate` does not upload questions to Turso. If a preview already
declared either `account_id` column as TEXT, do not expect the additive migration
to change its type: follow the manual, review-only runbook at
`backend/telegram/migrations/001_text_account_ids_to_integer.sql` after backup
and staging rehearsal. No live migration is performed by the local checks.

There are no enforced foreign keys in the Serverless SQLite environment.  The
backend therefore checks account ownership in application code and uses unique
constraints/indexes for identity and idempotency.  Table-bound `sdk/db` queries
are used for boolean/JSON values; raw SQL results do not receive the same typed
conversion.

## 4. Verification without live access

```bash
node scripts/turso/upload.mjs --dry-run
node scripts/ci/check-bank.mjs
npm run test:telegram
```

The dry run reports corpus counts without HTTP calls.  Telegram tests use local
fixtures and an in-memory SDK double.  A real staging Turso read, Telegram Mini
App run, and reviewed Serverless migration remain release checks; none is
performed implicitly by these commands.

## 5. Review-only feed-order index

`scripts/turso/migrations/002_question_feed_order.sql` proposes one additive
index for the existing year-bank and Telegram-feed `ORDER BY` queries. It does
not alter data or any Telegram identity/profile table. The Telegram plan can
choose this index after constraining only `exam`, so validate the actual backend
query with staging `EXPLAIN QUERY PLAN`, row comparisons, and write/storage-cost
measurements before applying it. Do not treat local timings as a live benchmark.

```bash
npm run test:turso
python3 scripts/turso/audit_schema.py --corpus --repeat 5 --check
```

`test:turso` mocks the loopback HTTP pipeline and checks request batching, true
`ON CONFLICT ... DO UPDATE` upserts, dry-run/schema-only isolation, pre-wipe
validation, and token non-disclosure. The auditor uses only temporary local
SQLite databases (a deterministic fixture by default, or the full repository
corpus) and checks schema invariants plus identical results before/after the
proposed index. Neither command contacts Turso or deploys Telegram. No migration
in this review has been applied to a live database.

## 6. Publishing questions

The existing bulk importer remains the corpus path.  The browser-local admin
panel's optional publishing flow is a separate legacy administrative tool; it is
not Telegram RBAC and must not be treated as proof of an officer, sergeant,
vice-commander, or top-admin role.  Future server-authorized publishing and
member-number approval are described in `ideas.md`.
