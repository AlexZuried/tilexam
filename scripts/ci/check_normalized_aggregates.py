#!/usr/bin/env python3
"""Execute captured importer catalog writes against an isolated SQLite fixture.

stdin: {"statements": [{"sql": str, "args": [Turso wire cells...]}, ...]}
No files, network, credentials, or production data are used.
"""
import json
import sqlite3
import sys

payload = json.load(sys.stdin)
statements = payload["statements"]

def value(cell):
    if cell is None or cell.get("type") == "null":
        return None
    if cell.get("type") == "integer":
        return int(cell["value"])
    if cell.get("type") == "float":
        return float(cell["value"])
    return cell.get("value")

def args(statement):
    return [value(cell) for cell in statement.get("args", [])]

catalog_questions = [s for s in statements if s["sql"].startswith("INSERT INTO catalog_questions ")]
assert catalog_questions, "fixture requires captured catalog question writes"
first = args(catalog_questions[0])
uid, exam, subject, chapter = first[0], first[1], first[4], first[7]
captured_target_count = sum(
    1 for statement in catalog_questions
    if (lambda a: a[1] == exam and a[4] == subject and a[7] == chapter)(args(statement))
)

db = sqlite3.connect(":memory:")
db.executescript("""
CREATE TABLE catalog_papers (
  exam TEXT NOT NULL, year TEXT NOT NULL, paper_id TEXT NOT NULL,
  title TEXT, date TEXT, date_ts INTEGER, shift TEXT,
  shift_rank INTEGER NOT NULL DEFAULT 0, paper_type TEXT NOT NULL DEFAULT 'other',
  languages TEXT, listed INTEGER, subject_counts TEXT, pdf_url TEXT, url TEXT,
  question_count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (exam, paper_id)
);
CREATE TABLE catalog_questions (
  uid TEXT PRIMARY KEY, exam TEXT NOT NULL, year TEXT NOT NULL,
  paper_id TEXT NOT NULL, subject TEXT NOT NULL, number TEXT,
  number_sort REAL NOT NULL, chapter_key TEXT NOT NULL,
  type TEXT, difficulty TEXT, payload TEXT NOT NULL
);
CREATE TABLE catalog_chapters (
  exam TEXT NOT NULL, subject TEXT NOT NULL, chapter_key TEXT NOT NULL,
  chapter_name TEXT NOT NULL, unit TEXT NOT NULL DEFAULT 'General',
  question_count INTEGER NOT NULL DEFAULT 0, latest_year TEXT, latest_date_ts INTEGER,
  PRIMARY KEY (exam, subject, chapter_key)
);
""")

# One unrelated old question already belongs to the target chapter. The first
# uploaded UID starts in previous-chapter and is moved by the captured upsert.
db.execute("INSERT INTO catalog_papers (exam,year,paper_id,title,date_ts,question_count) VALUES (?,?,?,?,?,?)",
           (exam, "1999", "seed-paper", "Seed", 1, 2))
question_columns = "(uid,exam,year,paper_id,subject,number,number_sort,chapter_key,type,difficulty,payload)"
db.execute("INSERT INTO catalog_questions " + question_columns + " VALUES (?,?,?,?,?,?,?,?,?,?,?)",
           ("seed-q", exam, "1999", "seed-paper", subject, "1", 1, chapter, "mcq", "Moderate", "{}"))
db.execute("INSERT INTO catalog_questions " + question_columns + " VALUES (?,?,?,?,?,?,?,?,?,?,?)",
           (uid, exam, "1999", "seed-paper", subject, "1", 1, "previous-chapter", "mcq", "Moderate", "{}"))
for key, count in ((chapter, 99), ("previous-chapter", 1), ("stale-chapter", 5)):
    db.execute("INSERT INTO catalog_chapters VALUES (?,?,?,?,?,?,?,?)",
               (exam, subject, key, key, "General", count, "1999", 1))

prefixes = (
    "INSERT INTO catalog_papers ", "INSERT INTO catalog_questions ",
    "INSERT INTO catalog_chapters ", "UPDATE catalog_chapters "
)
executed = 0
for statement in statements:
    if statement["sql"].startswith(prefixes):
        db.execute(statement["sql"], args(statement))
        executed += 1
assert executed >= 4
assert any(s["sql"].startswith("UPDATE catalog_chapters ") for s in statements), "full aggregate refresh missing"

row = db.execute("SELECT question_count,latest_year,latest_date_ts FROM catalog_chapters WHERE exam=? AND subject=? AND chapter_key=?",
                 (exam, subject, chapter)).fetchone()
expected_count = captured_target_count + 1  # captured rows + pre-existing seed-q
expected_latest = db.execute("SELECT MAX(year) FROM catalog_questions WHERE exam=? AND subject=? AND chapter_key=?",
                             (exam, subject, chapter)).fetchone()[0]
expected_date = db.execute("""SELECT MAX(p.date_ts) FROM catalog_questions q
  JOIN catalog_papers p ON p.exam=q.exam AND p.paper_id=q.paper_id
  WHERE q.exam=? AND q.subject=? AND q.chapter_key=?""", (exam, subject, chapter)).fetchone()[0]
assert row == (expected_count, expected_latest, expected_date), (row, expected_count, expected_latest, expected_date)
assert row[0] != captured_target_count, "filtered subset overwrote the full total"

for key in ("previous-chapter", "stale-chapter"):
    stale = db.execute("SELECT question_count,latest_year,latest_date_ts FROM catalog_chapters WHERE exam=? AND subject=? AND chapter_key=?",
                       (exam, subject, key)).fetchone()
    assert stale == (0, None, None), (key, stale)
assert db.execute("SELECT COUNT(*) FROM catalog_questions WHERE uid='seed-q'").fetchone()[0] == 1
assert db.execute("SELECT chapter_key FROM catalog_questions WHERE uid=?", (uid,)).fetchone()[0] == chapter
print("SQLite normalized aggregate fixture passed: full counts, moved question, stale rows, and no deletes.")
