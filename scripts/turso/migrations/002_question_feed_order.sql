-- Review-only, additive index for the existing question-feed queries.
-- No tables are dropped or rebuilt and no question/profile data is changed.
-- Validate with scripts/turso/audit_schema.py and a staging Turso EXPLAIN
-- before applying this migration to a production database.

CREATE INDEX IF NOT EXISTS idx_questions_exam_paper_order
ON questions (exam, paper_id, CAST(number AS INTEGER), uid);
