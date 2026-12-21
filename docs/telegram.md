# Telegram Mini App + Serverless backend

Tilexam separates the regular website from the Telegram Mini App:

- **Cloudflare Pages** continues to serve the regular static website. It is not
  the canonical Mini App host and has no Telegram `/api` routes.
- **Telegram Serverless static hosting** serves the Mini App bundle from
  `backend/telegram/dist/` at `https://app<app_id>.tgcloud.ai/`.
- **Telegram Serverless** verifies Mini App calls and runs the endpoints in
  `backend/telegram/tgcloud/endpoints/` as `POST /api/<name>` **on that same
  origin**. This same-host requirement is what prevents the former HTTP 405s.
- **Turso** remains the question bank. Questions are read through the Telegram
  backend; the browser never receives Turso credentials.
- **Telegram Serverless built-in SQLite** (`sdk/db`) is the canonical store for
  Telegram profiles, attempts, XP/levels, and streaks.

The regular website, its optional Turso path, and its browser-local demo
authentication are separate from this verified Telegram identity flow.

## Architecture

```text
Telegram user
  │ open bot menu / /practice
  ▼
index.html on https://app<app_id>.tgcloud.ai/
  │ Telegram.WebApp.Serverless.call
  │ POST /api/<name> on the SAME origin (signed initData attached by Telegram)
  ▼
Telegram Serverless endpoint
  ├─ ctx.initData.user (platform-verified identity)
  ├─ sdk/db SQLite ── telegram_profiles / telegram_attempts
  └─ SDK fetch ────── Turso papers / questions (question content only)
```

`ctx.initData.user` is the identity source.  Do not substitute `chat.id`, a
browser-supplied user ID, `initDataUnsafe`, or a public account ID for it.
Telegram rejects invalid init data before endpoint code runs; the explicit
`requireTelegramUser()` guard remains as defense in depth.

## 1. BotFather and CLI setup

1. Open **@BotFather → your bot → Serverless → turn on**.
2. Copy the CLI access token and run, from `backend/telegram/`:

   ```bash
   npx tgcloud login
   ```

3. Read only the public `app<id>` portion of the `app<id>:<secret>` CLI token;
   never share the token secret. The canonical Mini App URL is
   `https://app<id>.tgcloud.ai/`. For a local deploy, set that URL as
   `MINI_APP_URL` in `tgcloud/lib/turso-config.js` (section 3). CI derives it
   automatically and never renders the token secret.
4. Fill the local runtime configuration, then run this from the repository root:

   ```bash
   npm install
   npm run tg:push
   ```

   This builds `backend/telegram/dist/` and runs the targeted
   `tgcloud push tgcloud dist`. The CLI prints the exact static URL. The bundle
   contains only the Mini App HTML, compiled browser scripts, CSS, fonts, and
   KaTeX—no question shards, backend modules, or runtime secrets.
5. **Required BotFather update:** set the bot's Mini App/menu-button URL to the
   exact printed Telegram URL (normally the origin root). The inline buttons built
   by `tgcloud/lib/message-content.js` use the same `MINI_APP_URL`. Until this
   one-time menu update is made, an old menu can still open the wrong Pages host;
   `/practice` uses the new handler after deployment. The new diagnostic UI appears
   on the Telegram host immediately, and on the legacy Pages alias only after that
   regular site is rebuilt.

### Bot replies, Study Compass, button colors, and recovery wording

`tgcloud/lib/message-content.js` is the single source for the `/start`, `/practice`,
`/help`, and other-text replies and their shared inline keyboard. Three compact rows
contain a **Plan my session** callback plus five real Mini App destinations: home,
JEE Main chapters, JEE Main papers, saved progress, and profile. Their routes are
respectively the origin root, `#chapters/jee-main`, `#papers/jee-main`, `#saved`,
and `#profile`.

`/plan` opens the stateless **Study Compass** in `lib/study-planner.js`:

1. Choose JEE Main, JEE Advanced, or NEET.
2. Choose focused chapter practice or a complete paper.
3. Open the matching existing Mini App catalog with a green success button.

`handlers/callback_query.js` acknowledges every callback with
`answerCallbackQuery` before calling `editMessageText`. Callback data is allowlisted,
limited to Telegram's 64-byte limit, and contains only the current exam/mode choice;
no planning or personal data is written to the database. Back and change-style
buttons move through the same message. Unknown or malformed buttons are acknowledged
without an edit. Group chats receive private-chat instructions, and missing or
split-host Mini App configuration fails closed without echoing the bad URL.

Button color has a deliberate meaning rather than decorative randomness:

- `primary` (blue): the main planner action and exam/study-style choices.
- `success` (green): positive actions, including starting the prepared session.
- `danger` (red): **Clear plan** only, because it discards the current choices.
- No style: neutral Open, Back, and Change study style actions.

These are native `InlineKeyboardButton.style` values introduced in Bot API 9.4;
arbitrary hex colors are not supported. Older clients may show the same text labels
without styling. `icon_custom_emoji_id` is deliberately unused: custom button icons
require valid custom-emoji IDs and Fragment/Telegram Premium eligibility, which must
not be assumed. Browser previews only simulate client rendering; deployed behavior
still needs an end-to-end Telegram check. Official references: [Bot API](https://core.telegram.org/bots/api),
[button styles and callback flow](https://core.telegram.org/api/bots/buttons), and
[Serverless handlers](https://core.telegram.org/bots/serverless).

Sectioned replies say **“If 24 hours have passed, rerun `/start`”** and suggest
`/start` or another command if the bot stops responding. This is **conditional manual
recovery guidance, not a guaranteed backend fix or an automatic reminder**. No
24-hour timer or schedule has been added or enabled, and live recovery behavior has
not been independently verified.

The repository pins `@tgcloud/cli` as a dev dependency. Root npm scripts run
the commands from the correct directory: `npm run tg:login`, `tg:status`,
`tg:diff`, `tg:push` (build + code/static), `tg:push:code` (code only),
`tg:migrate`, and `tg:run`. `npm run build:telegram` builds without deploying.

Official reference: <https://core.telegram.org/bots/serverless>.  The SDK
reference bundled with the CLI documents the typed `sdk/db` schema/query API,
async terminals, upserts, `returning`, raw SQL, and the distinction between
pushing code and migrating SQLite.

## 2. Backend layout

```text
backend/telegram/
├─ tgcloud.jsonc         # "static": { "source": "dist" }
├─ dist/                 # generated, git-ignored same-origin Mini App bundle
├─ migrations/
│  └─ 001_text_account_ids_to_integer.sql  # manual TEXT→INTEGER runbook
└─ tgcloud/
   ├─ endpoints/
   │  ├─ getQuestions.js      # legacy eight-question Turso feed/fallback
   │  ├─ getMeta.js           # safe profile summary + admin counts
   │  ├─ getProfile.js        # first-visit profile creation + progress
   │  ├─ getAttempts.js       # restore latest attempts for visible questions
   │  ├─ recordAttempt.js     # server-side grading + idempotent persistence
   │  ├─ recordAttempts.js    # validated batch grading/idempotent replay
   │  ├─ getCatalog.js        # public exam/subject/chapter/paper metadata
   │  ├─ getQuestionSet.js    # paginated chapter/paper questions
   │  ├─ getSessions.js       # verified user's resumable sets
   │  ├─ saveSession.js       # owned session upsert
   │  └─ getAdminOverview.js  # read-only ADMIN_ID overview
   ├─ handlers/message.js     # /start /plan /practice /help /id /stats
   ├─ handlers/callback_query.js # acknowledged, stateless Study Compass steps
   ├─ lib/
   │  ├─ message-content.js   # shared replies, URL guard, styled app keyboard
   │  ├─ study-planner.js     # allowlisted Study Compass content + keyboards
   │  ├─ identity.js          # pure HMAC-SHA256, numeric IDs, XP/level rules
   │  ├─ answers.js           # shared normalization and server grading
   │  ├─ attempt-validation.js # single/batch input and replay validation
   │  ├─ catalog.js           # shared filters, views, and deterministic order
   │  ├─ question-store.js    # legacy/normalized question reads + marking
   │  ├─ sessions.js          # session normalization and ownership
   │  ├─ users.js             # verified identity + SQLite profile repository
   │  ├─ turso.js             # zero-dependency Turso HTTP pipeline client
   │  └─ turso-config.js      # empty committed template; CI renders a temp copy
   └─ schema.js               # built-in SQLite tables
```

Runtime imports are limited to `sdk` and project modules.  The identity and
grading helpers deliberately use plain JavaScript rather than Node's `crypto`
or npm packages.

## 3. Local configuration and secrets

`backend/telegram/tgcloud/lib/turso-config.js` is committed with empty values.
Fill it **locally** before an intentional deployment:

```js
export const TURSO_DATABASE_URL = 'https://…';
export const TURSO_AUTH_TOKEN   = '…'; // server-side write token
export const ADMIN_ID           = '…'; // numeric Telegram user ID
export const ACCOUNT_ID_SECRET  = '…'; // at least 32 UTF-8 bytes
export const MINI_APP_URL       = 'https://app<id>.tgcloud.ai/';
```

`MINI_APP_URL` is public configuration, not a secret. It must use the Telegram
static origin, not Cloudflare Pages: `Telegram.WebApp.Serverless.call` sends
`POST /api/<name>` to the page's own host. The handler deliberately rejects a
missing, Pages, or otherwise non-`app<id>.tgcloud.ai` URL and sends the admin an
actionable configuration error instead of a broken button.

Generate the universal account-ID key with a cryptographically secure random
generator, for example `openssl rand -hex 32`.  It is used only on the backend
to choose non-sequential numeric ID candidates.  Existing IDs are persisted in
SQLite; the browser receives only the resulting number, never the key or the
Telegram ID.

Keep real values out of Git.  The existing repository convention is:

```bash
git update-index --skip-worktree backend/telegram/tgcloud/lib/turso-config.js
```

When pulling an update to that file, first use `--no-skip-worktree`, review the
change, and restore the local-only setting afterward.  Do not commit real
credentials.  This repository does not assume an unverified runtime secret-store
or Node crypto API; the dedicated server module is the current configuration
boundary.

### GitHub Actions migration and deployment (manual, ordered)

`.github/workflows/telegram-migrate.yml` is **manual-dispatch only**. It requires
the full exact reviewed commit SHA and approval through the protected
`telegram-schema-migration` environment; it has no push or pull-request trigger.
`.github/workflows/telegram-deploy.yml` is also manual-dispatch only, refuses
every ref except `main`, and has no automatic push trigger. Merging a pull
request therefore does **not** deploy Telegram or apply a schema change.

The separate `ci.yml` workflow runs for pull-request activity and again when a
PR is merged, checking out the actual `merge_commit_sha`. Closed-unmerged PRs
and direct pushes do not run it; manual dispatch remains available. Post-merge
CI receives no production secrets and cannot migrate or deploy Telegram.

The required release order is: migration dry-run, exact additive apply, clean
local verification, then manual deployment and its post-push deployed
verification. The two workflows share the `telegram-serverless-production`
concurrency group so they cannot race. Deployment independently repeats the
local schema check before reading runtime secrets or pushing; an unmigrated
schema fails closed even if someone dispatches it out of order.

Configure these Actions secret **names** (never paste their values into chat or
source):

- `CLI_ACCESS_TOKEN`: the BotFather Serverless CLI token, mapped by the workflow
  to `TGCLOUD_TOKEN`, which is the CLI's documented CI variable;
- `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`: the question-bank connection;
- `ADMIN_ID`: the canonical positive numeric Telegram user ID;
- `ACCOUNT_ID_SECRET`: the random server-only HMAC key, at least 32 UTF-8 bytes.

Only the migration job needs `CLI_ACCESS_TOKEN`; it receives no Turso/runtime
secrets and cannot change `QUESTION_STORAGE`. Configure required reviewers on
the `telegram-schema-migration` environment before using it. Apply also requires
run-specific backup and staging references plus the exact change IDs copied from
the reviewed dry-run. A `.tgcloud/remote` source snapshot is **not** a
recoverable database backup.

The deployment job runs the backend and bot-entry regressions, installs exactly
`@tgcloud/cli@0.3.0` and `esbuild@0.25.0` outside the checkout, and rehearses the
migration, frontend, and deployment against offline mocks. The frontend rehearsal reproduces
the three Pages 405s, checks diagnostic redaction, and verifies a successful
retry. The real-CLI rehearsal uses a loopback mock and fake credentials to check
static prepare/blob uploads, secret redaction, remote-module/schedule
preservation, and revision-conflict failure.

It then validates the secret names/formats, copies `backend/telegram/` to a
private runner-temp directory (mode 0700, removed by an always-run cleanup step),
and renders the four secret runtime values plus the derived public
`MINI_APP_URL` only into that temporary `turso-config.js`. The CLI token remains
an environment variable and is never rendered into runtime source. Telegram
modules cannot read `process.env`, so the runtime values necessarily exist in
the deployed server-only module; they are not written to the Git checkout,
static bundle, or browser code. CLI debug logging is disabled, the API origin is
fixed, and the workflow never runs a content-bearing `diff`.

The workflow builds `dist/` inside the isolated project, then runs
`tgcloud fetch`, a path-only `tgcloud status`, and
**`tgcloud push tgcloud dist`**. This targeted push intentionally updates code
and static hosting together while preserving remote-only modules and schedules;
the fetched revision provides concurrency protection. `npm run tg:push:code` is
the separate code-only option and leaves static hosting untouched.

After deployment, `scripts/ci/smoke-telegram-mini-app.mjs` fetches the new static
page and marking table, then sends empty, unauthenticated POSTs to all ten Mini
App routes: profile/metadata, legacy questions and attempt restoration/recording,
catalog/question-set, session load/save, and batch recording. Telegram documents
HTTP 401 at its initData gate, so 401 proves these requests no longer stop at a
static host's 405. The smoke test sends no token, initData, user ID, or answer
and does not print response bodies. Copy the exact URL from the push/smoke log
into BotFather as described in section 1.

Neither workflow uses `--force`, `tgcloud migrate --yes`/`--safe`, or the manual
SQL runbook. Deployment never applies a migration. The migration runner uses the
pinned CLI's structured API, repeats the dry-run immediately before apply, and
requires an exact allowlist of `good` additive changes whose IDs are in the
reviewed Studio plan hard-coded in the runner. Any other target, warning, manual
or undocumented change, destructive/type-changing operation, missing ID, extra
ID, or stale ID stops the run. A clean local postflight is mandatory.

For this Studio revision, the reviewed plan may contain only the additive
`telegram_sessions` table (including its account/updated index as reported by the
server) and nullable `telegram_attempts.marks`/`score` columns. Do not assume how
the server groups a new table's index: copy the actual dry-run IDs. Anything else
requires a new review. Legacy attempt projections omit `marks`/`score`, but
Studio's server-side session routes require `telegram_sessions`.

**Manual operator sequence (GitHub web UI):**

1. Merge the PR and copy its full merge-commit SHA. Open **Actions → Telegram
   Serverless schema migration → Run workflow**. Select `main`, choose `dry-run`,
   paste that SHA into `reviewed_sha`, and select **Run workflow**. Review the
   logged IDs/change metadata and the `schema.js` diff; no apply request is made,
   and anything outside the reviewed additive set exits nonzero. If the plan is
   empty, skip step 2 and continue to verification.
2. Obtain a recoverable database backup and staging-verification evidence
   separately. Run the same workflow again on the same branch and SHA, choose
   `apply`, and fill `change_ids` with the exact dry-run IDs (comma or newline
   separated), plus `backup_reference` and `staging_reference`. Approve the
   protected environment. The runner fails before apply if evidence is absent or
   the live plan differs. It then checks the local schema again and reads
   `GET /migrate` for visibility. Until `schema.js` is pushed, that GET can show
   the expected transitional diff against the old deployed schema; it is not yet
   a clean deployed verification.
3. Run the migration workflow again on the same SHA in `verify` mode. It must
   report that the database matches local `schema.js`. Do not dispatch deployment,
   uploads, imports, or other release workflows until this passes.
4. Confirm `main` still points to the reviewed SHA; if it advanced, repeat steps
   1–3 on the new SHA. Open **Actions → Telegram Serverless deploy → Run
   workflow**, select `main`, and select **Run workflow**. Its pre-push local
   verification must pass, then its targeted code/static push runs. A following
   `verify-deployed` step requires both the local comparison and `GET /migrate`
   to be clean before the HTTP smoke test. The migration workflow also offers
   `verify-deployed` for an independent post-push check.
5. Copy the exact static URL printed by deployment into **BotFather** as the
   bot's Mini App/menu-button URL, as described in section 1. Do not paste any
   CLI token, Turso credential, account secret, or signed initData into the PR,
   workflow inputs, logs, or chat.

Secret rotation or an intentional redeploy without a new commit likewise uses
manual dispatch of `main`, but only after schema verification. No step enables
normalized question storage, imports the corpus, deletes data, or cuts over
storage; those require separate explicit approval.

`ADMIN_ID` gates question counts and the read-only admin overview.  It is not a
browser-local admin login and does not delegate officer/sergeant/vice-commander
roles.  See `ideas.md` for the later approval/RBAC design.

## 4. Automatic numeric accounts and privacy

On the first verified `getProfile` call, `ensureTelegramProfile()` creates a
row.  Later visits refresh only mutable Telegram profile fields such as display
name, exact username (or an empty string when Telegram has no username), and
chat metadata. XP, role, and member-number status are not accepted from the
browser.

The approved public automatic account ID is a **six-digit numeric,
non-sequential** identifier in the range 100000–999999. HMAC-SHA256 chooses
candidates using the server-only universal secret; the repository checks the
stored account row and retries with another keyed candidate on a collision. It
is not an incrementing `1, 2, 3…` sequence. The backend looks up the verified
user's stored row for every operation. A numeric ID is an identifier, **not an
authentication token**.

The separate `memberNumber` field is reserved for a unique, top-admin-approved
number such as `121212121`.  It is not automatically assigned and is returned
only when its stored status is `approved`.  No self-service assignment endpoint
is shipped; the requested workflow is documented in `ideas.md`.

Private columns (`tgId`, `chatId`, and reviewer metadata) are never spread into
endpoint responses.  `publicProfile()` and
`adminProfileView()` use explicit allow-lists.  The admin overview is additionally
guarded by `isAdmin(ctx.initData.user)` on the server.

## 5. SQLite schema and migration

`schema.js` declares:

- `telegram_profiles`: private Telegram identity, safe display fields, numeric
  account ID, reserved member-number fields, XP/level, attempt/correct counters,
  and streak fields.
- `telegram_attempts`: one row per submitted attempt, with a random client
  attempt ID for idempotent retries, the answer JSON, server grading mode,
  correctness, XP award, mode, timestamp, and nullable marking/score snapshots
  for normalized-mode idempotent replay.
- `telegram_sessions`: owned resumable chapter/paper positions and filters;
  browser caches are only a local-first hint, not proof of account ownership.
- `app_meta`: the existing bot-local key/value table.

There are no enforced foreign keys in this SQLite environment.  Endpoints enforce
the account relationship in application code and use indexes/unique constraints
where available.  Raw SQL does not perform the typed boolean/JSON conversion that
table-bound `sdk/db` queries provide; the repository uses table-bound queries for
those values.

Code deployment and schema migration are separate operations. The approved
Actions sequence in section 3 is the preferred rollout path. Local read-only
checks use the same local-versus-deployed distinction:

```bash
npm run tg:migrate -- --local --dry-run  # review; after apply must show no changes
npm run tg:push                          # only after clean verification
npm run tg:migrate -- --dry-run          # after push: deployed GET status
```

Do not use `--yes` or `--safe` in automation: the CLI can skip warning/manual
changes without a failing exit. Use the exact-allowlist Actions runner for apply.
The combined targeted push retains remote-only modules and schedules while
updating the declared static bundle. A full `npx tgcloud push` makes the cloud
mirror the local module set and can delete remote-only modules; noninteractive
deletion confirmation is not a safety approval. Do not use `--force` for routine
deployment because it disables the revision concurrency check. Schedules are not
changed by these targeted commands; no schedules are enabled in this project.
**Do not rerun migration to diagnose HTTP 405**: that status means the request
reached the wrong host before endpoint or database code ran.

The new tables are additive on a fresh installation. Existing Turso `users`
rows are **not** implicitly imported or rewritten. Plan a separate reviewed
migration if old web/Turso progress must be carried over; a first verified visit
otherwise creates a fresh Serverless profile and progress history.

**TEXT-to-INTEGER account IDs require a manual rebuild.** SDK schema migrations
do not alter an existing column's declared type. If an earlier preview already
created `telegram_profiles.account_id` and `telegram_attempts.account_id` as
TEXT, use `backend/telegram/migrations/001_text_account_ids_to_integer.sql` as a
review-only runbook: stop writes, back up, inspect every preflight query, and
rehearse on a restored copy before any explicitly approved production run. The
script rebuilds both tables in one transaction, casts canonical positive numeric
IDs, preserves attempts, recalculates XP/counters/levels under the approved
correct-answer-only rule, recreates indexes, and checks for orphans. Server-graded
history with inferred keys requires separate manual review and aborts the
runbook rather than being relabelled automatically. Because active-time/rank
tracking was dropped, rebuilding an older preview also omits those unused
columns; retain the backup if they exist. The script is not
auto-discovered or executed by `tgcloud push` / `tgcloud migrate`. Fresh databases
should use the additive `schema.js` migration instead. The SQL has been checked
only against a disposable local SQLite fixture; no live migration has run.

## 6. Endpoint contract

All endpoints receive the verified Telegram context automatically.

| Endpoint | Input | Result / purpose |
| --- | --- | --- |
| `getQuestions` | `{ exam, page?, subject? }` | Eight raw questions plus server-computed `grading` capability; `hasMore` for everyone, `total`/`pages` only for `ADMIN_ID`. |
| `getMeta` | `{}` | Safe profile summary; per-exam counts only for `ADMIN_ID`. |
| `getProfile` | `{}` | Creates/refreshes the profile, then returns `profile`, `progress`, and eight recent attempts. |
| `getAttempts` | `{ questionUids: string[] }` | Latest saved attempt for each requested question belonging to the verified user; restores answers after reopening. |
| `recordAttempt` | `{ attemptId, questionUid, mode, answer }` | Reloads the question from Turso, grades on the server, stores the attempt, and returns updated progress. |
| `recordAttempts` | `{ attempts: [...] }` | Validates and grades a bounded batch with the same ownership/idempotency rules; metrics count question fetches only. |
| `getCatalog` | `{ exam? }` | Returns public corpus metadata for Studio selection without question payloads or profile data. |
| `getQuestionSet` | `{ mode, exam, subject/chapter or paperId, page?, limit?, filters? }` | Returns 1–10 questions with deterministic ordering and explicit legacy/normalized read metrics. |
| `getSessions` | `{}` | Returns only the verified user's saved chapter/paper positions. |
| `saveSession` | `{ sessionId, mode, exam, ..., page, limit }` | Validates and upserts a session owned by the verified user; conflicting ownership is rejected. |
| `getAdminOverview` | `{}` | Read-only totals/recent safe profile fields; rejects non-admins. |

`recordAttempt` accepts only validated choice, integer, or explicit self-assessment
payloads.  It ignores any client attempt to supply correctness, XP, role, member
number, or a different user identity.  Machine-graded questions require the
appropriate answer type. Only explicit, valid keys are machine-graded. Inferred,
ambiguous, conflicting, or malformed keys require explicit self-assessment and
are labelled `gradingMode: 'self'`; they are never represented as server-verified
grades.

The attempt ID must match `[A-Za-z0-9_-]{8,80}`. Replaying the same ID for the
same account and question returns the saved snapshot without regrading the
current corpus, even if the question was edited or deleted. Using it for another
account or question is rejected. The browser retains the ID across a failed
request so a retry does not create a duplicate.

## 7. Progress rules

The approved rules are server-side and deterministic:

- Only a **correct machine-graded answer** earns **10 XP**. Incorrect attempts
  and explicitly self-assessed attempts earn 0 XP. Each new attempt ID is
  evaluated once; retrying the same ID never awards XP twice. A new attempt on
  an already-attempted question can earn XP only when it is correct and
  machine-graded.
- Approved level thresholds are cumulative: level 1 starts at 0 XP, level 2 at
  100 XP, level 3 at 300 XP, level 4 at 600 XP, and level 5 at 1000 XP. In
  general, `xpForLevel(L) = 50 × (L − 1) × L`; advancing from level L costs
  `100 × L` XP.
- Streaks use UTC calendar days and are updated when attempts are recorded.
  They do not grant XP or permissions.

**Active-time tracking and cosmetic ranks are dropped for now** at the user's
direction. There is no heartbeat endpoint, browser activity timer, or rank
calculation in this phase. If that feature is revived later, its semantics must
be confirmed separately; administrative roles remain unrelated and are designed
in `ideas.md`.

## 8. Mini App behavior

`frontend/tg.html`, `frontend/src/tg-studio.ts`, `frontend/src/tg-store.ts`,
`frontend/src/tg-app.ts`, and `frontend/src/tg-diagnostics.ts` provide:

- a chapter/paper Studio with deterministic catalog ordering, 1–10 question
  pages, filters, resumable sessions, interactive choice/numeric answers,
  solution reveal, explicit self-assessment, and verified single/batch grading;
- bot deep links for exam home, chapter/paper catalogs, `#saved`, and `#profile`;
  account screens can open before the public catalog arrives, and visiting them
  preserves the current practice set and exact question offset for browser Back;
- the legacy mobile feed as a fallback if Studio cannot initialize, with exam
  tabs, stable pagination, and the same server-verified attempt boundary;
- a **My progress** view with Telegram display name/username, automatic account
  ID, approved member number when present, attempts, correct answers, accuracy,
  correct-answer XP, level, streaks, and recent attempts;
- saved-attempt restoration through `getAttempts`, so closing and reopening the
  Mini App reloads server-side progress rather than relying only on localStorage;
- a persistent connection panel for profile, metadata, catalog/question,
  restoration, session, attempt-recording, and admin-overview failures, with
  retry and copy-report actions; the status pill never claims an unverified save;
- a read-only admin overview only when the verified profile is the configured
  top admin.

The page has no Turso script or credential, no account-ID secret, and no
`data.js`/static-shard loader (that loader fetches eager question banks). It uses
only self-hosted scripts/assets, waits for the self-hosted `math.js` renderer
before question paint, and loads the public `marking-schemes.json` rules for slim
question display. Neither asset fetches question data. Outside Telegram, empty
`initData` shows the lock screen and makes no endpoint calls. There is
deliberately no static-question fallback on this gated page.

## 9. Admin diagnostics and HTTP 405 runbook

All SDK calls pass through one endpoint boundary. A failure produces a visible,
copyable report containing the UTC time, `POST /api/<endpoint>`, HTTP status (or
`unavailable`), page host, category, an allowlisted error code, and a fixed
remediation hint. The browser console receives the same safe report. Raw SDK
messages, request bodies, signed initData, CLI/Turso/account secrets, Telegram
user IDs, and answer values are not copied into the panel, report, or console.
Unknown error text is reduced to a generic code rather than echoed.

For **HTTP 405**:

1. Read the report's host. A `pages.dev` or other static/wrong host means the
   request never reached Telegram Serverless; account secrets and SQLite
   migrations are not the cause.
2. Run `npm run tg:push` (not only `tg:push:code`) so the frontend and endpoints
   deploy together. Confirm `MINI_APP_URL` and the BotFather menu both use the
   exact `https://app<app_id>.tgcloud.ai/` URL printed by the CLI. The handler
   refuses to create buttons for a split host.
3. Reopen through both the updated menu and `/practice`, then use **Retry
   connection**. A 401 on the correct host means Telegram rejected the signed
   entry context; reopen from the bot. A 404 means the named endpoint/route is
   missing. A 5xx means inspect the named backend, SQLite, or Turso logs.
4. Share the safe report with the administrator. Do not attach initData,
   screenshots of signed request data, access tokens, or database credentials.

## 10. Local verification (no deployment)

```bash
npm run test:telegram
npm run test:telegram-frontend  # requires the local esbuild dev dependency
npm run test:telegram-migration # requires the local @tgcloud/cli dev dependency
npm run test:telegram-deploy    # requires the local @tgcloud/cli dev dependency
npm run build:telegram          # generates ignored backend/telegram/dist/
node scripts/ci/check-bank.mjs
node scripts/turso/upload.mjs --dry-run
npx -y esbuild frontend/src/*.ts --outdir=/tmp/tilexam-dist
```

The migration and deployment rehearsals use the real CLI against loopback mocks
and fake credentials in a temporary copy. They check exact-allowlist/evidence
gates, warning/destructive-change rejection, clean local postflight, distinct
local/deployed verification, migration-before-push ordering, secret redaction,
code-only static preservation, combined code+static prepare/blob uploads,
remote-only module/schedule preservation, and revision-conflict failure. They
also prove the CLI push itself makes no migration request after the explicit
fake migration. They do not verify production behavior; the post-deploy smoke
test in section 3 covers the live same-origin route without user credentials.

The Telegram tests cover HMAC vectors, numeric ID distribution, increasing level
thresholds, correct-answer-only XP, fail-closed answer grading, profile
creation/refresh, private field allow-listing, attempt idempotency and snapshot
restoration, admin pagination, database-fault handling, and bot-entry URLs using
in-memory SDK doubles. Message tests load the real shared module and handler
together, check four distinct replies, all five same-origin destinations, native
`primary` / `success` fields with emoji fallbacks, the explicit Telegram Serverless
24-hour recovery wording, and Telegram's 4096-character limit. The frontend test
builds the minimal bundle, reproduces HTTP 405 for profile/metadata/questions,
checks report/console redaction, and
verifies a mocked successful retry. These suites contact no Telegram, Turso, or
production data. Catalog/endpoint suites also cover deterministic ordering,
legacy/normalized read counts, session ownership, slim-payload restoration,
single/batch idempotency, and exhaustive frontend/server marking parity across
31,432 questions. The compiled Studio rehearsal covers chapter/paper startup,
1–10 settings, next-set caching, account-partitioned private caches, saved/profile
deep links, exact-position return from account screens, batch score snapshots, and
stale-response protection. The deployment rehearsal also verifies that the shared
message module is uploaded and that a later targeted push preserves it when
unchanged. A real Telegram client and a reviewed staging migration are still
required before release; local mocks are not a
substitute for that end-to-end check, including real SDK conflict/transaction
behavior.

## Rollout boundaries

| Phase | Status |
| --- | --- |
| Regular Cloudflare Pages website + Telegram-hosted same-origin Mini App/feed + Turso questions | Same-origin hosting implemented in this working tree; production rollout requires `main` deployment and the BotFather menu update |
| Automatic numeric Telegram profiles, mobile profile/progress, persistent attempts, correct-answer XP and levels | Implemented in this working tree; not deployed by the tests |
| Chapter/paper Studio, resumable sessions, additive normalized catalog and marking snapshots | Offline implementation/tests only; `QUESTION_STORAGE='legacy'`; explicit approval, backup, staging, and additive migration required before cutover |
| Active-time tracking and cosmetic ranks | Dropped for now at the user's direction |
| Top-admin member-number requests/approval and audited role delegation | Design only — see `ideas.md` |
| Officer/sergeant/vice-commander RBAC and secure admin-panel enforcement | Later phase — see `ideas.md` |
| Automatic reminders, leaderboards, web-account linking | Later phase; the 24-hour bot copy is manual recovery guidance only, and no schedules are enabled in `tgcloud.jsonc` |
