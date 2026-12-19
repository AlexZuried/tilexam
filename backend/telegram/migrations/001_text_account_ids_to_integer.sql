-- MANUAL / REVIEW ONLY — this file is not executed by tgcloud push or migrate.
--
-- Use only when BOTH telegram_profiles and telegram_attempts already exist and
-- their account_id columns were declared TEXT by an earlier preview. Fresh
-- installations should apply schema.js through the reviewed tgcloud migration
-- flow instead. SQLite cannot alter a column's declared type in place, so this
-- script rebuilds both tables and casts the stored identifiers to INTEGER.
-- It also recalculates XP/counters/levels under the approved correct-answer-only
-- rule. Server-graded rows with inferred keys require separate manual review;
-- abort if that preflight query returns rows rather than relabelling history.
--
-- Before running on any environment:
--   1. Stop Mini App writes and make a verified backup/snapshot.
--   2. Run every preflight SELECT separately and inspect the actual CREATE SQL.
--   3. Rehearse on a restored copy. Abort if any validation query returns a row,
--      if the columns/defaults differ from schema.js, or if either table is absent.
--   4. Execute the transaction with a client that rolls back on any error.
--      Do not pipe this file to a production database without explicit approval.
--
-- No foreign keys are declared because Telegram Serverless runs with foreign
-- keys disabled. app_meta and all Turso question tables are untouched.
-- Active-time/rank columns from an older preview are intentionally omitted
-- because that feature was dropped; the backup must be retained if they existed.

PRAGMA foreign_keys = OFF;

-- PREFLIGHT: inspect the existing declarations and storage classes.
SELECT name, sql FROM sqlite_master
WHERE type = 'table' AND name IN ('telegram_profiles', 'telegram_attempts')
ORDER BY name;
SELECT 'profiles' AS table_name, typeof(account_id) AS storage_class, COUNT(*) AS rows
FROM telegram_profiles GROUP BY typeof(account_id);
SELECT 'attempts' AS table_name, typeof(account_id) AS storage_class, COUNT(*) AS rows
FROM telegram_attempts GROUP BY typeof(account_id);

-- PREFLIGHT VALIDATION: every query below must return zero rows. IDs must be
-- canonical positive base-10 integers within JavaScript's safe-integer range.
SELECT 'profile' AS source, account_id AS invalid_value FROM telegram_profiles
WHERE account_id IS NULL
   OR CAST(account_id AS TEXT) = ''
   OR CAST(account_id AS TEXT) GLOB '*[^0-9]*'
   OR length(CAST(account_id AS TEXT)) > 16
   OR CAST(account_id AS INTEGER) <= 0
   OR CAST(account_id AS INTEGER) > 9007199254740991
   OR CAST(CAST(account_id AS INTEGER) AS TEXT) <> CAST(account_id AS TEXT)
UNION ALL
SELECT 'attempt', account_id FROM telegram_attempts
WHERE account_id IS NULL
   OR CAST(account_id AS TEXT) = ''
   OR CAST(account_id AS TEXT) GLOB '*[^0-9]*'
   OR length(CAST(account_id AS TEXT)) > 16
   OR CAST(account_id AS INTEGER) <= 0
   OR CAST(account_id AS INTEGER) > 9007199254740991
   OR CAST(CAST(account_id AS INTEGER) AS TEXT) <> CAST(account_id AS TEXT);

-- PREFLIGHT VALIDATION: normalization must not collapse distinct profile IDs.
SELECT CAST(account_id AS INTEGER) AS normalized_id, COUNT(*) AS rows
FROM telegram_profiles
GROUP BY CAST(account_id AS INTEGER)
HAVING COUNT(*) > 1;

-- PREFLIGHT VALIDATION: every attempt must belong to an existing profile.
SELECT a.id AS orphan_attempt_id, a.account_id
FROM telegram_attempts a
LEFT JOIN telegram_profiles p
  ON CAST(p.account_id AS INTEGER) = CAST(a.account_id AS INTEGER)
WHERE p.account_id IS NULL;

-- PREFLIGHT VALIDATION: inferred server grades cannot be relabelled as honest
-- self-assessments automatically. Unknown grading modes also need review.
SELECT id, grading_mode, correct, answer_inferred, xp_awarded
FROM telegram_attempts
WHERE grading_mode NOT IN ('server', 'self')
   OR (grading_mode = 'server' AND COALESCE(answer_inferred, 0) = 1);

BEGIN IMMEDIATE;

CREATE TABLE telegram_profiles__integer_new (
  account_id INTEGER PRIMARY KEY,
  tg_id TEXT NOT NULL UNIQUE,
  chat_id TEXT,
  username TEXT NOT NULL DEFAULT '',
  display_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'student',
  member_number TEXT UNIQUE,
  member_number_status TEXT NOT NULL DEFAULT 'none',
  member_number_requested_at INTEGER,
  member_number_reviewed_at INTEGER,
  member_number_reviewed_by TEXT,
  xp INTEGER NOT NULL DEFAULT 0,
  level INTEGER NOT NULL DEFAULT 1,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  correct_count INTEGER NOT NULL DEFAULT 0,
  current_streak INTEGER NOT NULL DEFAULT 0,
  longest_streak INTEGER NOT NULL DEFAULT 0,
  last_active_day TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  last_seen_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE telegram_attempts__integer_new (
  id TEXT PRIMARY KEY,
  account_id INTEGER NOT NULL,
  question_uid TEXT NOT NULL,
  answer TEXT NOT NULL,
  correct INTEGER NOT NULL,
  grading_mode TEXT NOT NULL DEFAULT 'server',
  correct_labels TEXT,
  answer_inferred INTEGER,
  answer_text TEXT,
  xp_awarded INTEGER NOT NULL DEFAULT 0,
  mode TEXT NOT NULL DEFAULT 'practice',
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

INSERT INTO telegram_profiles__integer_new (
  account_id, tg_id, chat_id, username, display_name, role,
  member_number, member_number_status, member_number_requested_at,
  member_number_reviewed_at, member_number_reviewed_by,
  xp, level, attempt_count, correct_count, current_streak, longest_streak, last_active_day,
  created_at, updated_at, last_seen_at
)
SELECT
  CAST(account_id AS INTEGER), tg_id, chat_id, username, display_name, role,
  member_number, member_number_status, member_number_requested_at,
  member_number_reviewed_at, member_number_reviewed_by,
  xp, level, attempt_count, correct_count, current_streak, longest_streak, last_active_day,
  created_at, updated_at, last_seen_at
FROM telegram_profiles;

INSERT INTO telegram_attempts__integer_new (
  id, account_id, question_uid, answer, correct, grading_mode,
  correct_labels, answer_inferred, answer_text, xp_awarded, mode, created_at
)
SELECT
  id, CAST(account_id AS INTEGER), question_uid, answer, correct, grading_mode,
  correct_labels, answer_inferred, answer_text, xp_awarded, mode, created_at
FROM telegram_attempts;

-- Apply the approved XP rule to copied history. Explicit correct server grades
-- earn 10; incorrect, self-assessed, and any other rows earn 0. Inferred server
-- rows were rejected by preflight rather than silently reclassified here.
UPDATE telegram_attempts__integer_new
SET xp_awarded = CASE
  WHEN grading_mode = 'server' AND correct = 1 AND COALESCE(answer_inferred, 0) = 0 THEN 10
  ELSE 0
END;

-- Rebuild denormalized profile totals from the preserved attempt rows.
UPDATE telegram_profiles__integer_new
SET attempt_count = (
      SELECT COUNT(*) FROM telegram_attempts__integer_new a
      WHERE a.account_id = telegram_profiles__integer_new.account_id
    ),
    correct_count = (
      SELECT COALESCE(SUM(CASE WHEN a.correct = 1 THEN 1 ELSE 0 END), 0)
      FROM telegram_attempts__integer_new a
      WHERE a.account_id = telegram_profiles__integer_new.account_id
    ),
    xp = (
      SELECT COALESCE(SUM(a.xp_awarded), 0)
      FROM telegram_attempts__integer_new a
      WHERE a.account_id = telegram_profiles__integer_new.account_id
    );

-- Recalculate the approved quadratic level, capped like levelForXp() at 10000.
WITH RECURSIVE level_walk(account_id, xp, level) AS (
  SELECT account_id, xp, 1 FROM telegram_profiles__integer_new
  UNION ALL
  SELECT account_id, xp, level + 1 FROM level_walk
  WHERE level < 10000 AND xp >= 50 * level * (level + 1)
)
UPDATE telegram_profiles__integer_new
SET level = COALESCE((
  SELECT MAX(level) FROM level_walk
  WHERE level_walk.account_id = telegram_profiles__integer_new.account_id
), 1);

DROP TABLE telegram_attempts;
DROP TABLE telegram_profiles;
ALTER TABLE telegram_profiles__integer_new RENAME TO telegram_profiles;
ALTER TABLE telegram_attempts__integer_new RENAME TO telegram_attempts;

CREATE INDEX idx_telegram_profiles_tg_id
  ON telegram_profiles (tg_id);
CREATE INDEX idx_telegram_profiles_member_number
  ON telegram_profiles (member_number);
CREATE INDEX idx_telegram_profiles_created_at
  ON telegram_profiles (created_at);
CREATE INDEX idx_telegram_attempts_account_created
  ON telegram_attempts (account_id, created_at);
CREATE INDEX idx_telegram_attempts_question
  ON telegram_attempts (question_uid);

COMMIT;

-- POSTFLIGHT: both storage classes must be integer; the orphan query must
-- return zero rows. Compare counts with the pre-migration backup as well.
SELECT 'profiles' AS table_name, typeof(account_id) AS storage_class, COUNT(*) AS rows
FROM telegram_profiles GROUP BY typeof(account_id);
SELECT 'attempts' AS table_name, typeof(account_id) AS storage_class, COUNT(*) AS rows
FROM telegram_attempts GROUP BY typeof(account_id);
SELECT a.id AS orphan_attempt_id, a.account_id
FROM telegram_attempts a
LEFT JOIN telegram_profiles p ON p.account_id = a.account_id
WHERE p.account_id IS NULL;

-- POSTFLIGHT VALIDATION: each of these queries must also return zero rows.
SELECT id, xp_awarded FROM telegram_attempts
WHERE xp_awarded <> CASE
  WHEN grading_mode = 'server' AND correct = 1 AND COALESCE(answer_inferred, 0) = 0 THEN 10
  ELSE 0
END;
SELECT p.account_id
FROM telegram_profiles p
LEFT JOIN telegram_attempts a ON a.account_id = p.account_id
GROUP BY p.account_id, p.attempt_count, p.correct_count, p.xp
HAVING p.attempt_count <> COUNT(a.id)
    OR p.correct_count <> COALESCE(SUM(CASE WHEN a.correct = 1 THEN 1 ELSE 0 END), 0)
    OR p.xp <> COALESCE(SUM(a.xp_awarded), 0);
WITH RECURSIVE level_walk(account_id, xp, level) AS (
  SELECT account_id, xp, 1 FROM telegram_profiles
  UNION ALL
  SELECT account_id, xp, level + 1 FROM level_walk
  WHERE level < 10000 AND xp >= 50 * level * (level + 1)
)
SELECT p.account_id, p.level AS stored_level, MAX(w.level) AS expected_level
FROM telegram_profiles p
JOIN level_walk w ON w.account_id = p.account_id
GROUP BY p.account_id, p.level
HAVING p.level <> MAX(w.level);

PRAGMA index_list('telegram_profiles');
PRAGMA index_list('telegram_attempts');

-- Finally, review the Serverless schema diff without applying it:
--   cd backend/telegram
--   npx tgcloud migrate --local --dry-run
-- Restore the connection's previous PRAGMA foreign_keys setting if this was
-- run through a persistent administrative connection.
