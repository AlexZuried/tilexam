# Turso structure and usage audit

## Status and evidence boundaries

**Local/code audit complete; live Turso browse not completed.** No live table
count, sample row, query plan, row-read metric, or billing measurement is
presented as fact below.

- **[Code]** means verified in the checked-in importer, endpoint, or schema
  source. It does not prove that the same object exists in the remote database.
- **[Local]** means read from the repository's generated catalog manifest. It is
  non-personal fixture/source data, not a Turso export.
- **[Live]** would require a successful read-only connection to the actual
  database. No such results were available for this report.

No profiles, attempt contents, answer histories, credentials, or private user
rows were read or included. No import, normalized-storage cutover, corpus
deletion, migration, or production deployment was performed. `QUESTION_STORAGE`
remains `'legacy'` in the checked-in configuration.

### Live-access attempt

There was no usable local Turso/Telegram credential or CLI connection. An
existing manual, read-only GitHub Actions workflow was therefore dispatched at
commit `1c7bb82be286870c02780e6d8e23b4c0d0c8d6f0` with three sanitized metadata
samples requested:

- Workflow: **Turso read-only audit**
- Run: [50665489348](https://github.com/AlexZuried/tilexam/actions/runs/50665489348)
- The workflow accepts internally generated `SELECT` and
  `EXPLAIN QUERY PLAN SELECT` statements only; it does not import the importer
  or migration code and suppresses credentials, question text, solutions, and
  user rows.
- GitHub continued to report the run as **queued**, with no job or audit log.
  Cancellation returned an inconsistent “completed” response while the status
  endpoint still said queued. The local watcher was stopped.

Accordingly, **no live query results were returned and none are claimed**. The
run should be checked in GitHub before any later audit is dispatched; do not
assume that dispatch itself executed SQL.

## 1. Database structure [Code]

### Active legacy question corpus

Defined in `scripts/turso/upload.mjs` and read by the Telegram endpoints while
`QUESTION_STORAGE = 'legacy'`:

| Table | Important columns | Keys/indexes in the checked-in definition |
| --- | --- | --- |
| `papers` | `exam`, `year`, `paper_id`, `title`, `date`, `languages`, `listed`, `subject_counts`, `pdf_url`, `url` | Primary key `(exam, paper_id)` |
| `questions` | `uid`, `exam`, `year`, `paper_id`, `subject`, `number`, `chapter`, `type`, `difficulty`, `data` | `uid` primary key; indexes on `(exam, year)`, `(exam, subject)`, and `(exam, chapter)` |

`questions.data` is raw source-format JSON used for display and server-side
grading. Selecting it returns substantially more data than selecting catalog
metadata. The importer also retains optional legacy web-user tables (`users`,
`attempts`, `bookmarks`, `results`, and `streak_days`) for backward
compatibility. Their contents were not inspected, and the Telegram Mini App no
longer uses them.

### Opt-in normalized catalog — not active

The importer can additively create:

| Table | Purpose | Checked-in keys/indexes |
| --- | --- | --- |
| `catalog_papers` | Paper metadata plus parsed date/shift/type and precomputed `question_count` | Primary key `(exam, paper_id)`; ordering index on `(exam, date_ts DESC, shift_rank DESC, paper_id DESC)` |
| `catalog_chapters` | Chapter name/unit, question count, latest year/date | Primary key and index on `(exam, subject, chapter_key)` |
| `catalog_questions` | Slim `payload`, numeric `number_sort`, and normalized `chapter_key` | `uid` primary key; chapter index `(exam, subject, chapter_key, year, paper_id)` and paper index `(exam, paper_id, subject, number_sort, uid)` |

These definitions do **not** establish that the tables exist remotely or that
their counts are current. No normalized import or cutover was performed.

### Telegram Serverless SQLite is separate

`backend/telegram/tgcloud/schema.js` defines `app_meta`,
`telegram_profiles`, `telegram_sessions`, and `telegram_attempts` in Telegram
Serverless built-in SQLite. These are **not Turso question tables**. Profiles,
XP/levels, streaks, attempts, and saved-session fallback normally do not consume
Turso question-table reads. Legacy attempt restoration can fall back to Turso
only when required key snapshots are missing.

## 2. Safe local catalog samples [Local]

Source: `frontend/data/banks/index.json`, schema version 2, generated
`2026-12-17T15:59:24Z` from `jee_questions.json` and `NEET_questions.json`.
These are manifest values only.

| Exam | Manifest questions | Papers | Year groups | Subject sections |
| --- | ---: | ---: | ---: | ---: |
| JEE Main | 18,006 | 202 | 25 | 3 |
| JEE Advanced | 3,900 | 79 | 49 | 3 |
| NEET | 9,436 | 51 | 39 | 3 |
| **Total** | **31,342** | **332** | Not summed | Not summed |

Sample chapters:

| Exam | Subject | Unit | Chapter | Manifest count |
| --- | --- | --- | --- | ---: |
| JEE Main | Physics | Mechanics | Vector Algebra | 44 |
| JEE Main | Chemistry | Physical Chemistry | Gaseous State | 77 |
| NEET | Biology | Botany | The Living World | 44 |

Sample paper metadata:

| Exam | Paper | Date | Languages | `listed` | `questions` | Subject counts |
| --- | --- | --- | --- | ---: | ---: | --- |
| JEE Main | AIEEE 2002 (`aieee-2002`) | Sat, Apr 27, 2002 9:30 AM | English, Hindi | 184 | 225 | Physics 70; Chemistry 61; Mathematics 53 |
| JEE Main | JEE Main 2026 (Online) 8th April Evening Shift | Wed, Apr 8, 2026 9:30 AM | English, Hindi | 75 | 75 | Physics 25; Chemistry 25; Mathematics 25 |

`listed` and `questions` are distinct manifest fields; the AIEEE row is reported
verbatim rather than “correcting” either value. These samples are useful for UI
fixtures and importer parity checks, not for estimating remote usage.

Approximate local file sizes from `du -h` are 140K for the manifest, 2.8M for
the JEE Main 2026 shard, and 120K for `frontend/marking-schemes.json`. They are
not HTTP response sizes or Turso billing measurements. Separately, the marking
build reports 31,432 marking-table entries; that generated marking artifact must
not be confused with the manifest's 31,342 questions or a live database count.

## 3. Confirmed usage hotspots [Code]

| Area | Verified behavior | Why it matters |
| --- | --- | --- |
| Legacy `getCatalog` | One pipeline contains four statements: paper metadata plus `GROUP BY` counts over questions for paper, chapter, and type totals. | One HTTP pipeline can still read a large number of rows. `readRoundTrips: 1` does not mean one row read. |
| Normalized `getCatalog` | Four statements remain, including a redundant second paper-count query; type counts still aggregate `catalog_questions`. | Precomputed paper/chapter counts help, but avoidable aggregation remains. |
| Legacy chapter `getQuestionSet` | Reads all papers for the exam and question metadata for the subject (with optional year/type predicates), normalizes/filters the chapter and sorts in JavaScript, slices the page, then makes a second pipeline for full payloads by UID. | A cache miss can read thousands of metadata rows before returning up to ten questions. Chapter is not pushed into the metadata SQL predicate. |
| Legacy paper `getQuestionSet` with `type` | Omits SQL `LIMIT/OFFSET`, fetches matching rows including `q.data`, then applies derived paper type and pagination in memory. | Both row reads and payload bandwidth can grow with the whole paper. Adding a limit before the derived filter would be incorrect because valid rows could be skipped. |
| Normalized `getQuestionSet` | Pushes verified chapter/year/type predicates and `LIMIT ? OFFSET ?` into SQL. | This is the better starting point, but actual index selection, sorting, and rows read still require live `EXPLAIN QUERY PLAN` and engine metrics. |
| Attempt restoration | Serverless SQLite is canonical; only legacy attempts missing required snapshots fall back to Turso. | Attempt traffic must not be mislabeled as universal Turso traffic. |
| Grading | Correctness, marks, score, and XP are verified by the backend. | Usage work must not expose answer keys earlier or replace server grading with a client-supplied result. |

## 4. What the revised one-question UI changes

The screen revision keeps ten-question backend sets and their existing cache
underneath. It does **not** call the legacy endpoint with `limit=1` on every Next
tap.

| Behavior | Question-endpoint effect | Verification boundary |
| --- | --- | --- |
| Previous/Next within the loaded set | No new `getQuestionSet` call | Offline DOM tests and local Chromium fixture verified; not a billed-savings measurement |
| Cross into an uncached set | One fetch for the next set of up to ten | Same boundary |
| Return to a cached set | No new question request while the cache entry is valid | Ten-minute set TTL; eight recently used set entries retained |
| Restore saved attempts | Requests only the visible question's UID instead of every UID in the set | Serverless-first behavior and legacy fallback are unchanged |
| Exact-question resume | Stores the within-set offset in the existing session `position` field | Client/server tests passed; no schema migration needed |
| Exam/catalog loading | Still requests the full `getCatalog` with `{}` initially | Six-hour local catalog cache remains; lightweight/per-exam loading is **not yet implemented** |

Thus the revision prevents a naive one-question design from multiplying legacy
queries, but no percentage reduction or billed saving is claimed without live
before/after measurements.

## 5. Prioritized ways to minimize Turso usage

1. **Measure the real statements first.** Capture per-statement engine
   `rows_read` where available, HTTP response bytes, and Turso dashboard usage.
   Run `EXPLAIN QUERY PLAN` on the exact production chapter, paper-type, and
   catalog SELECTs with representative parameters. Local SQLite timings are not
   a production benchmark.
2. **Remove unbounded legacy work without changing results.** Push a verified
   chapter predicate and deterministic ordering/pagination into SQL where the
   stored chapter representation permits it. For paper type, first reproduce
   the derived-type rule in a verified SQL expression or stored column; only
   then paginate in SQL. Compare UIDs, ordering, filters, and marking behavior
   before/after.
3. **Make catalog loading proportional to the screen.** Request a lightweight
   exam list, then use the existing `getCatalog({ exam })` argument only when an
   exam opens. Cache each exam independently with a corpus version. Remove the
   redundant normalized paper-count statement and precompute type counts during
   import rather than aggregating question rows for every catalog view.
4. **Match indexes to verified predicates and ordering.** Evaluate composite
   indexes for chapter/year/type and paper ordering, and consider keyset
   pagination instead of large offsets. Validate query plans and write/storage
   cost before applying any index; an index is not automatically a billing win.
5. **Retain effective caching and narrow projections.** Keep versioned catalog
   and set caching, account-partitioned private caches, slim question payloads,
   and lazy attempt restoration. Invalidate public sets when the corpus version
   changes rather than repeatedly refreshing unchanged data.
6. **Treat normalized storage as a separate release decision.** The additive
   schema already exists, but cutover requires an explicit approval, recoverable
   backup, staging/dual-write verification, legacy-versus-normalized parity, and
   rollback evidence. Do not delete legacy rows as part of an ordinary usage
   optimization.
7. **Keep future audits small and corpus-scoped.** Use one to three sanitized
   metadata samples and restrict counts to `papers`, `questions`, and
   `catalog_*` tables. The current audit workflow counts every discovered table
   once; narrowing that list would reduce audit reads and avoid even aggregate
   private-table counts. Never print user rows, question solutions, tokens, or
   database URLs.

### Evidence required for a future live report

- Corpus-only `sqlite_master` table/index definitions and counts.
- Sanitized metadata samples such as exam/year/paper/subject/chapter/type and
  payload length, with question text and solutions omitted.
- Actual `EXPLAIN QUERY PLAN` output for each optimized endpoint statement.
- Engine row-read metrics and HTTP response bytes, reported separately from
  backend pipeline counts and Turso dashboard/billing metrics.
- Before/after UID and ordering comparisons for every query rewrite.

Until those results exist, the verified local facts and code-level recommendations
above are the limit of this audit.
