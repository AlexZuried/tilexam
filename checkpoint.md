# Tilexam Telegram Studio checkpoint

## Current state

- Branch: `arena/83e909bc-tilexam`; this revision is prepared for PR review against `main`.
- PRs #5 and #6 are merged; no migration or deployment has been made for this revision.
- The Exams home → exam catalog → single-question practice revision, regression tests, and evidence-separated Turso audit are implemented on this branch. User review is required before release.
- `QUESTION_STORAGE` remains `'legacy'`; no normalized import, storage cutover, corpus deletion, or production release occurred.

## Earlier completed releases

- PR #5 merged at `f47f14747265880d95252c3e1ba66ae609f33ba3`; main CI run `50605908010` passed.
- Hotfix PR #6 merged at `eb0b4da7495ee69c41e90d42f446465451db933b`; CI run `50610351239` passed.
- The explicitly authorized disposable-dev schema release is complete: exact additive apply `50657588225`, clean local verification `50657641966`, Telegram deployment `50657698598`, and independent deployed verification `50657817472` all succeeded.
- Historical diagnostics: initial main dry-run `50610186108` failed before migration calls; fixed dry-runs `50610278794` and `50610778128` succeeded; verify `50655902934` failed because changes were still pending. These do not reverse the later dev release.

## Studio revision

Reference: `https://questions.examside.com/` for the chapter-wise, paper-wise, and question-page navigation model. Tilexam branding, content, endpoints, grading, and legacy fallback remain Tilexam's; no ExamSIDE assets or unsupported analytics were copied.

Modified release files:

- `frontend/tg.html` — separate exam/catalog/practice screens, branded skippable/replayable introduction, SVG navigation, and legacy fallback.
- `frontend/src/tg-studio.ts` — screen routing, inline subject/unit chapters, year-grouped papers, search/filters, deep links, history restoration, exact-position sessions, lazy attempts, cached Previous/Next, finite-set stopping, and retry with stale-response protection.
- `frontend/src/tg-store.ts` — exact within-set `index` encoding in the existing session `position` value; legacy rows still restore at a page boundary.
- `frontend/css/telegram.css` — responsive layouts, compact filters, reduced motion, explicit contrast, settled transitions, and no mobile navigation overlay during practice.
- `backend/telegram/tgcloud/lib/sessions.js` — saves/restores `(page - 1) * limit + index` without a schema change and preserves account isolation.
- `scripts/ci/test-telegram-studio.mjs` — screen/deep-link/cache/lazy-attempt/exact-resume/race/isolation coverage plus finite-set stopping and failed-boundary retry/recovery.
- `scripts/ci/test-telegram-catalog-endpoints.mjs` — legacy page-start and exact `page: 3, index: 4` restoration assertions.
- `docs/turso-usage-audit.md` — checked-in schema, local manifest samples, live-access limitation, query hotspots, and prioritized usage recommendations.

Ignored review artifacts and the fixture driver are under `artifacts/ui-review/telegram-redesign/`; they are not release inputs or deployed files. The review site is explicitly labeled `LOCAL UI REVIEW · FIXTURE DATA · NOT DEPLOYED`.

## Latest verification

All of the following ran against the current working tree:

- `ESBUILD_MODULE=/tmp/tilexam-test-deps/node_modules/esbuild/lib/main.js npm run test:telegram-frontend` — **passed**. Includes the latest Studio suite, ten-row cached navigation, lazy visible-question attempts, exact resume, account isolation, stale responses, finite stopping, and failed-page retry.
- `npm run test:telegram` — **passed**. Marking table: 31,432 questions, 25 schemes, 120 paper overrides, 3,007 exceptions; frontend/server marking matched. Catalog/importer parity, identity/grading, users, exact-position catalog/session endpoints, and message tests passed. This command supplies the required Node VM-modules flag.
- `npm run test:turso` — **passed**. Offline importer/audit/schema checks: 19 sanitized SELECT/EXPLAIN rehearsal statements, redaction/no writes, deterministic 48-paper/2,880-question fixture, no network. Local SQLite timings are directional only, not Turso production benchmarks.
- `ESBUILD_MODULE=/tmp/tilexam-test-deps/node_modules/esbuild/lib/main.js npm run build:telegram` — **passed**: 80 files, 1,913,259 bytes; question data and backend secrets excluded.
- Fixture generation and Chromium audit — **passed with zero recorded axe violations**, no JavaScript errors, and no horizontal overflow at 320, 390, or 1440px. Light/dark, intro, reduced motion, catalog search, paper groups, Back/Forward, chapter deep links, grading, and cached navigation were exercised. One `getQuestionSet` request remained across Next to question 3 and Previous to question 2. Grading showed `Correct answer`, `Score +4`, and `+10 XP`.
- `git diff --check` — **passed**.
- Standalone TypeScript 5.6.3 `/tmp/tilexam-tsc-5.6.3/node_modules/.bin/tsc --noEmit -p tsconfig.json` — **not clean**: 51 existing errors; none in the modified Studio/store files. Output: `/tmp/tilexam-tsc-pages.log`. This must not be reported as a passing project typecheck.
- Actual `MX.slugify` route audit previously found 332 paper routes and zero collisions. The browser and offline tests are fixtures, not live Telegram/Turso verification.

A direct invocation of `node scripts/ci/test-telegram-catalog-endpoints.mjs` without `--experimental-vm-modules` fails because `vm.SourceTextModule` is unavailable. Its correct standalone invocation is `node --experimental-vm-modules scripts/ci/test-telegram-catalog-endpoints.mjs`, which passed; the full repository test command also passed.

## Turso audit status

The full report is `docs/turso-usage-audit.md`.

- **Checked-in code:** legacy and opt-in normalized table definitions, endpoint read paths, and Telegram Serverless SQLite separation were inspected. `getCatalog` still performs four statements in one pipeline; a pipeline round trip is not a row-read/billing metric. Legacy chapter selection reads broad metadata before slicing, and legacy paper-type filtering can fetch full payloads before in-memory pagination.
- **Local evidence only:** manifest total 31,342 questions/332 papers (JEE Main 18,006/202; Advanced 3,900/79; NEET 9,436/51). These are not live database counts. The separate 31,432-entry marking artifact must not be confused with the manifest total.
- **Live measurements:** none obtained. Manual read-only workflow run `50665489348` remained reported as queued with no job/log; cancellation inconsistently said completed while status remained queued. The watcher was stopped and no duplicate dispatched. No live table counts, query plans, row reads, usage totals, or billing savings are claimed.
- The revised UI retains ten-question sets and their cache instead of issuing `limit=1` on every Next. It does not yet implement lightweight/per-exam catalog loading or prove billed savings.

## Standing release constraints

1. For any future production or data-preserving release, obtain a genuine recoverable backup and separate staging rehearsal, then follow exact-SHA dry-run/review → exact additive apply → clean local verification → deployment → post-push verification/smoke tests. Run and verify the schema step before other workflows.
2. Reject warnings, manual/undocumented, destructive, unrelated, missing, extra, or stale migration changes. Never use blind `tgcloud migrate --yes`; do not run the older destructive `001_text_account_ids_to_integer.sql` rebuild automatically.
3. `.tgcloud/remote` source/static snapshots are not database backups, and `tgcloud push` does not apply migrations.
4. Normalized import, `QUESTION_STORAGE` cutover, and corpus deletion each require separate explicit approval and evidence.
5. The completed disposable-dev authorization does not approve this frontend redesign or any production release. Review the local UI first; commit/push/deploy only after that separate decision.
