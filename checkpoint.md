# Tilexam Telegram Studio and schema-migration checkpoint

## State at the implementation checkpoint

- Branch: `arena/83e909bc-tilexam`.
- Pull request: [#5 — Add Telegram Studio and opt-in normalized catalog](https://github.com/AlexZuried/tilexam/pull/5).
- Implementation commit pushed: `8740acbda6efda7ee2e1ec0e8e65d9a936e2127a` (`Add gated Telegram schema migration workflow`).
- Earlier feature commits: `7cda2e3` (`Add Telegram Studio and opt-in normalized catalog`) and `200b8bcbd70eaff2abcdd6632562f54e0c3c9987` (`Keep legacy attempt reads migration-safe`).
- At `8740acb`, PR #5 was open, unmerged, `MERGEABLE`/`CLEAN`, with all five checks passing. This `checkpoint.md` is a separate documentation commit, so the final PR head can be newer than the implementation hash recorded here.
- `QUESTION_STORAGE` remains `'legacy'`.
- No merge, Telegram production deployment, live database migration, Turso import/mutation, normalized-storage cutover, or corpus deletion has occurred. No live backup or staging review is claimed.

## Changes made

### Telegram Studio and storage safety (earlier commits in PR #5)

- Added public catalog/question-set endpoints, owned resumable sessions, bounded batch grading, idempotent attempt replay, and deterministic ordering.
- Added the Telegram Studio UI, private account-partitioned caches, stale-response/race protection, settings, and generated marking-scheme data without flattening mixed exam rules.
- Added opt-in legacy+normalized dual-write/import tooling, read-only audits, and offline parity/schema tests. Normalized storage remains disabled.
- Added the additive `telegram_sessions` table and nullable `telegram_attempts.marks`/`score` schema. Explicit legacy projections omit unmigrated marking columns; normalized replay includes them only after migration.

### Migration and release ordering (`8740acb`)

- Added manual-only `.github/workflows/telegram-migrate.yml` with full exact-SHA validation and the protected `telegram-schema-migration` environment. It has no push or pull-request trigger and receives only the CLI token, not Turso/runtime secrets.
- Added `scripts/ci/migrate-telegram-schema.mjs` using pinned `@tgcloud/cli@0.3.0` structured endpoints:
  - `dry-run` prints the plan, applies nothing, and exits nonzero for warnings, manual/undocumented/destructive changes, or targets outside the reviewed Studio set.
  - `apply` requires backup/staging references and an exact ID allowlist. The reviewed set is limited to `telegram_sessions`, its account/updated index when reported separately, and attempt `marks`/`score`; any unrelated additive target also fails.
  - Apply repeats the preview, sends only the reviewed IDs, requires a clean local postflight, and reads `GET /migrate` for visibility. A pre-push transitional deployed-schema diff is not misreported as clean deployed verification.
  - `verify` requires the database to match local `schema.js`; `verify-deployed` additionally requires clean `GET /migrate` after the schema code snapshot is pushed.
- Changed `telegram-deploy.yml` from automatic `main`-push deployment to manual dispatch of `main` only. Merging no longer migrates or deploys Telegram by itself.
- Migration and deployment share `telegram-serverless-production` concurrency. Deployment repeats local verification before reading runtime secrets/pushing and requires local+deployed verification after push before HTTP smoke tests.
- Extended real-CLI loopback rehearsals to prove migration → local verification → fetch/push → deployed verification, exact-allowlist/evidence gates, redaction, failure handling, and that `tgcloud push` itself never calls `/migrate`.
- Added the migration suite to CI/package scripts and updated `README.md`, `docs/telegram.md`, `docs/turso.md`, and `docs/DEPLOYMENT.md` with the ordered operator runbook.

## Verification completed

- PR #5 checks at pushed implementation `8740acb`: `telegram-tests` passed in 21s, `turso-offline` in 13s, `bank-integrity` in 12s, `corpus-render` in 32s, and Cloudflare Pages passed.
- `npm run test:telegram` — passed: 31,432 questions, 25 schemes, 120 paper overrides, 3,007 exceptions; identity/grading, exhaustive marking parity, legacy/normalized endpoints, ownership, sessions, and message handling.
- `npm run test:turso` — passed: importer loopback/upsert/dry-run/pre-wipe checks, 19 read-only audit statements, aggregates, and schema/query-plan fixtures.
- Frontend/Studio compiled suites — passed: 80 files totaling 1,868,772 bytes; boot/retry, redaction, marking, cache/account isolation, batch scoring, session identity, and stale-response protection.
- Migration loopback suite — passed after final hardening: dry-run rejection, exact/reviewed allowlists, evidence gates, unrelated/warning/destructive rejection, additive apply, local postflight, distinct deployed verification, token/evidence redaction, and log-injection handling.
- Real-CLI deployment rehearsal — passed after final hardening: ordered fake migration, pre/post verification, code+static upload, remote-module/schedule preservation, revision-conflict failure, and no migration request from push itself.
- Bank/corpus gate — passed: fingerprint `2:113:31342`, 31,342 shard questions, 167,654 text fields, zero KaTeX-error spans, zero `textbackslash`, two known bare-`\frac` leaks with zero new, and 25 MX fallbacks against a >25 failure gate.
- Mini App build — passed: 80 files, 1,868,772 bytes; question data and backend secrets excluded.
- JSON and all eight workflow YAML files parsed; both release workflows were checked manual-only with matching concurrency. JavaScript syntax and `git diff --check` passed.
- The earlier TypeScript 5.6.3 comparison remains 51 baseline errors, 51 current errors, zero new; the full project typecheck is not clean. No TypeScript source changed in the migration commit.

## Release blockers and exact next sequence

1. Configure required reviewers on the `telegram-schema-migration` environment and confirm the `CLI_ACCESS_TOKEN` secret name. Do not paste credentials into chat or source.
2. Obtain explicit merge/release approval. PR #5 remains unmerged. Although Telegram deployment is now manual-only, ordinary CI and any externally configured hosting automation can still run on merge.
3. After the workflow is available on the reviewed ref, dispatch `dry-run` with the full exact commit SHA. Review actual IDs and the schema diff. Obtain a recoverable database backup and staging evidence; a `.tgcloud/remote` source snapshot is not a database backup.
4. Dispatch `apply` on the same SHA with the exact dry-run IDs and run-specific backup/staging references. Then dispatch `verify` and require a clean local result before any deployment/upload/import workflow.
5. Only after clean verification, manually dispatch `telegram-deploy.yml` on `main`. Require its post-push `verify-deployed` and smoke test to pass. Other release workflows remain separate intentional actions.
6. Do not run `backend/telegram/migrations/001_text_account_ids_to_integer.sql` automatically; it is an older destructive/rebuilding manual runbook, not this additive rollout.
7. Keep normalized storage disabled. A normalized import/cutover requires separate explicit approval, reviewed backup/staging evidence, and verification; this migration workflow does not authorize it.
