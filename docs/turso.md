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
| Papers and questions | Turso `papers` / `questions`; opt-in additive `catalog_*` tables | Telegram Serverless `getQuestions`, `getCatalog`, `getQuestionSet`, `getAttempts`, `recordAttempt`, and `recordAttempts` |
| Telegram identity/profile | Serverless SQLite `telegram_profiles` | Verified `ctx.initData.user` → `sdk/db` |
| Attempts and answer history | Serverless SQLite `telegram_attempts` | `recordAttempt` / `recordAttempts` / `getAttempts` |
| Resumable chapter/paper positions | Browser cache first, then Serverless SQLite `telegram_sessions` | `saveSession` / `getSessions`; account ownership checked |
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

### Opt-in normalized catalog — not enabled

`QUESTION_STORAGE` remains `'legacy'`. The additive `catalog_papers`,
`catalog_chapters`, and `catalog_questions` schema is available through
`node scripts/turso/upload.mjs --normalized`, which dual-writes legacy and
normalized rows and refuses `--wipe`. Filtered imports recalculate chapter
aggregates from the full catalog rather than replacing them with subset totals.
`catalog_questions.number_sort` stores the same numeric-prefix/blank-last
ordering key as the legacy comparator; any older preview table needs a reviewed
additive column/index migration before using this importer. No live normalized import, cleanup,
cutover, or migration has been performed; offline tests use only dry runs,
loopback mocks, and temporary SQLite fixtures.

A future cutover requires separate explicit approval, a reviewed backup, and
staging verification of all of the following:

1. Run the normalized dual-write without delete/wipe cleanup and compare legacy
   versus normalized UIDs, ordering, filters, slim payloads, and marking rules.
2. Confirm the separately approved additive Serverless migration for
   `telegram_sessions` and nullable `telegram_attempts.marks` / `score` has passed
   local and deployed verification. Legacy SQL projections and writes omit those
   attempt columns; normalized code reads/writes snapshots for idempotent replay.
   Studio's server-side session routes also require the `telegram_sessions` table
   even while question storage remains legacy. This verification does not itself
   approve normalized import or cutover.
3. Regenerate/check `frontend/marking-schemes.json` and the server module with
   `node scripts/turso/build_marking_schemes.mjs --check`. Exam defaults, paper
   defaults, and subject/question exceptions must match; XP rules do not change.
4. Only then change `QUESTION_STORAGE` to `'normalized'` in the reviewed server-only
   deployment configuration. Legacy rows and every user table remain retained.

Catalog reads and normalized question pages use one Turso pipeline request. A
legacy chapter page explicitly needs two (metadata plus payload). Batch metrics
count only the question-key fetch, not Serverless profile/attempt/replay work;
they are not total request or billing measurements.

For a manual read-only remote measurement, use the `turso-audit.yml` Actions
workflow with the existing `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` secret
names. It issues only generated SELECT/EXPLAIN statements, suppresses credentials
and question/user content, and separates logical SQL bytes, optional physical
`dbstat` pages, and engine metrics without estimating Turso billing.

## 2. Configure the Telegram backend

Fill `backend/telegram/tgcloud/lib/turso-config.js` locally with:

- `TURSO_DATABASE_URL`
- `TURSO_AUTH_TOKEN` (server-side write token)
- `ADMIN_ID` (numeric Telegram ID for the initial top admin)
- `ACCOUNT_ID_SECRET` (random, at least 32 UTF-8 bytes; used only for numeric
  account-ID candidates)

The file is committed empty.  Follow the repository's local `skip-worktree`
convention and never commit real values. See `docs/telegram.md` §3 for the ordered
migration/verification/deployment workflow and separate read-only CLI checks.

The backend's `lib/turso.js` uses the SDK `fetch` and Turso's `/v2/pipeline`
protocol.  It is not a browser client and has no npm dependency.

## 3. Serverless SQLite is not Turso

Run the Serverless schema migration only after reviewing `schema.js`, obtaining a
recoverable database backup and staging evidence, and choosing a maintenance
window. Use the manual `telegram-migrate.yml` sequence in `docs/telegram.md` §3:
dry-run, exact additive apply, clean local verification, then manual deployment
and clean `GET /migrate` verification. Do not push first or use `--yes`/`--safe`
in automation. Local read-only checks are:

```bash
cd backend/telegram
npx tgcloud migrate --local --dry-run  # before apply and again after; clean after
npx tgcloud migrate --dry-run          # deployed schema status after code push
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
npm run test:telegram-frontend
npm run test:turso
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
validation, normalized full-database aggregates (including filtered/moved rows),
read-only audit redaction, and token non-disclosure. The auditor uses only temporary local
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
