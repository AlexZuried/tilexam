#!/usr/bin/env python3
"""Offline Turso/libSQL schema and query-plan audit (standard library only).

Examples:
  python3 scripts/turso/audit_schema.py --fixture --check
  python3 scripts/turso/audit_schema.py --corpus
  python3 scripts/turso/audit_schema.py --database /secure/read-only-copy.db

--fixture creates a deterministic in-memory database. --corpus loads the public
question JSON into memory instead. Both apply the review migration only to that
temporary database, compare query results/plans, and never make network calls.
--database opens an existing SQLite file read-only and only introspects it; the
migration is NOT applied. Review remote Turso separately with read-only EXPLAIN
queries in staging.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import sqlite3
import statistics
import sys
import time

ROOT = Path(__file__).resolve().parents[2]
MIGRATION = ROOT / "scripts" / "turso" / "migrations" / "002_question_feed_order.sql"
INDEX_NAME = "idx_questions_exam_paper_order"

BASE_SCHEMA = """
CREATE TABLE papers (
  exam TEXT NOT NULL,
  year TEXT NOT NULL,
  paper_id TEXT NOT NULL,
  title TEXT,
  date TEXT,
  languages TEXT,
  listed INTEGER,
  subject_counts TEXT,
  pdf_url TEXT,
  url TEXT,
  PRIMARY KEY (exam, paper_id)
);
CREATE TABLE questions (
  uid TEXT PRIMARY KEY,
  exam TEXT NOT NULL,
  year TEXT NOT NULL,
  paper_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  number TEXT,
  chapter TEXT,
  type TEXT,
  difficulty TEXT,
  data TEXT NOT NULL
);
CREATE INDEX idx_questions_exam_year ON questions (exam, year);
CREATE INDEX idx_questions_exam_subject ON questions (exam, subject);
CREATE INDEX idx_questions_exam_chapter ON questions (exam, chapter);
"""

# These mirror frontend/src/turso.ts and backend/telegram/tgcloud/endpoints/
# getQuestions.js. Keep the ORDER BY expressions identical to the indexed one.
QUERIES = {
    "web_year_bank": {
        "source": "frontend/src/turso.ts::YEAR_BANK_SQL",
        "args": ("JEE Main", "2025"),
        "sql": """
          SELECT p.paper_id, p.title, p.date, p.languages, p.listed,
                 p.subject_counts, p.pdf_url, p.url, q.subject, q.data
          FROM papers p JOIN questions q
            ON q.exam = p.exam AND q.paper_id = p.paper_id
          WHERE p.exam = ? AND p.year = ?
          ORDER BY p.paper_id, CAST(q.number AS INTEGER), q.uid
        """,
    },
    "telegram_subject_feed": {
        "source": "backend/telegram/tgcloud/endpoints/getQuestions.js",
        "args": ("JEE Main", "Physics"),
        "sql": """
          SELECT q.uid, q.exam, q.year, q.paper_id, p.title, q.subject,
                 q.number, q.chapter, q.type, q.difficulty, q.data
          FROM questions q LEFT JOIN papers p
            ON p.exam = q.exam AND p.paper_id = q.paper_id
          WHERE q.exam = ? AND q.subject = ?
          ORDER BY q.paper_id, CAST(q.number AS INTEGER), q.uid
          LIMIT 9 OFFSET 0
        """,
    },
    "question_by_uid": {
        "source": "backend/telegram/tgcloud/lib/question-store.js::rawQuestionsByUids",
        "args": ("jee-main/jee-main-2025-paper-0/q-1",),
        "sql": "SELECT uid, data, type, exam, paper_id, subject FROM questions WHERE uid IN (?)",
    },
}


def slugify(value: str) -> str:
    out = "".join(c.lower() if c.isascii() and c.isalnum() else "-" for c in value)
    while "--" in out:
        out = out.replace("--", "-")
    return out.strip("-") or "untitled"


def resolve_repo_path(relative: str) -> Path:
    direct = ROOT / relative
    if direct.exists():
        return direct
    under_frontend = ROOT / "frontend" / relative
    return under_frontend if under_frontend.exists() else direct


def insert_paper(conn: sqlite3.Connection, exam: str, year: str, paper: dict) -> int:
    paper_id = str(paper["id"])
    conn.execute(
        "INSERT INTO papers VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (
            exam, str(year), paper_id, paper.get("title") or paper_id,
            paper.get("date") or "", json.dumps(paper.get("languages") or []),
            paper.get("listed_questions"), json.dumps(paper.get("subject_counts") or {}),
            paper.get("pdf_url") or "", paper.get("url") or "",
        ),
    )
    count = 0
    rows = []
    for subject, questions in (paper.get("subjects") or {}).items():
        for question in questions or []:
            uid = f"{slugify(exam)}/{paper_id}/{question['id']}"
            rows.append((
                uid, exam, str(year), paper_id, subject,
                "" if question.get("number") is None else str(question.get("number")),
                question.get("chapter") or "general", question.get("type") or "mcq",
                question.get("difficulty") or "Moderate",
                json.dumps(question, ensure_ascii=False, separators=(",", ":")),
            ))
            count += 1
    conn.executemany("INSERT INTO questions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", rows)
    return count


def load_corpus(conn: sqlite3.Connection) -> tuple[int, int]:
    manifest = json.loads(resolve_repo_path("data/banks/index.json").read_text())
    papers = questions = 0
    for exam, years in (manifest.get("years") or {}).items():
        for year, year_meta in years.items():
            shard = json.loads(resolve_repo_path(year_meta["file"]).read_text())
            for paper in ((shard.get("questions") or {}).get(exam) or {}).get(str(year), []):
                questions += insert_paper(conn, exam, str(year), paper)
                papers += 1
    data_dir = ROOT / "frontend" / "data"
    if not data_dir.exists():
        data_dir = ROOT / "data"
    for file in sorted(data_dir.glob("general-*.json")):
        bank = json.loads(file.read_text())
        for exam, years in (bank.get("questions") or {}).items():
            for year, year_papers in years.items():
                for paper in year_papers:
                    questions += insert_paper(conn, exam, str(year), paper)
                    papers += 1
    return papers, questions


def load_fixture(conn: sqlite3.Connection) -> tuple[int, int]:
    papers = questions = 0
    for exam in ("JEE Main", "NEET"):
        for year in ("2024", "2025", "2026"):
            for paper_number in range(8):
                paper_id = f"{slugify(exam)}-{year}-paper-{paper_number}"
                subjects = {}
                for number in range(1, 61):
                    subject = ("Physics", "Chemistry", "Mathematics")[number % 3]
                    subjects.setdefault(subject, []).append({
                        "id": f"q-{number}", "number": number,
                        "chapter": f"chapter-{number % 10}", "type": "mcq",
                        "difficulty": "Moderate", "question": {"text": [f"Fixture {number}"], "options": []},
                    })
                questions += insert_paper(conn, exam, year, {
                    "id": paper_id, "title": paper_id, "subjects": subjects,
                })
                papers += 1
    return papers, questions


def plan(conn: sqlite3.Connection, sql: str, args: tuple) -> list[str]:
    return [row[-1] for row in conn.execute("EXPLAIN QUERY PLAN " + sql, args)]


def timed_rows(conn: sqlite3.Connection, sql: str, args: tuple, repeat: int) -> tuple[list, float]:
    samples = []
    rows = None
    for _ in range(repeat):
        started = time.perf_counter()
        rows = conn.execute(sql, args).fetchall()
        samples.append((time.perf_counter() - started) * 1000)
    return rows or [], statistics.median(samples)


def introspect(conn: sqlite3.Connection) -> None:
    print("\nSchema objects (latest definitions):")
    objects = conn.execute(
        "SELECT type, name, tbl_name, sql FROM sqlite_master "
        "WHERE type IN ('table', 'index') AND name NOT LIKE 'sqlite_%' "
        "ORDER BY type, name"
    ).fetchall()
    for kind, name, table, sql in objects:
        print(f"  {kind} {name} on {table}: {sql}")
    for (table,) in conn.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    ).fetchall():
        escaped = table.replace('"', '""')
        columns = conn.execute(f'PRAGMA table_info("{escaped}")').fetchall()
        print(f"  columns {table}: " + ", ".join(
            f"{row[1]} {row[2]}{' PK' if row[5] else ''}{' NOT NULL' if row[3] else ''}" for row in columns
        ))


def print_plan(label: str, details: list[str]) -> None:
    print(f"    {label}:")
    for line in details:
        print(f"      - {line}")


def compare_queries(conn: sqlite3.Connection, repeat: int, check: bool) -> bool:
    migration = MIGRATION.read_text()
    okay = True
    print("\nQuery comparison (local SQLite; directional, not a Turso production benchmark):")

    # Capture every "before" measurement before applying the index once. This
    # prevents one query's migration from contaminating the next query's baseline.
    before = {}
    for name, query in QUERIES.items():
        sql, args = query["sql"], query["args"]
        rows, milliseconds = timed_rows(conn, sql, args, repeat)
        before[name] = (plan(conn, sql, args), rows, milliseconds)

    conn.executescript(migration)
    conn.execute("ANALYZE")

    for name, query in QUERIES.items():
        sql, args = query["sql"], query["args"]
        before_plan, before_rows, before_ms = before[name]
        after_plan = plan(conn, sql, args)
        after_rows, after_ms = timed_rows(conn, sql, args, repeat)
        same = before_rows == after_rows
        okay = okay and same
        print(f"\n  {name} — {query['source']}")
        print(f"    rows: {len(after_rows):,}; identical before/after: {same}")
        print(f"    median: {before_ms:.3f} ms -> {after_ms:.3f} ms ({repeat} runs)")
        print_plan("before", before_plan)
        print_plan("after", after_plan)
        if name in ("web_year_bank", "telegram_subject_feed"):
            uses_index = any(INDEX_NAME in line for line in after_plan)
            no_sort = not any("TEMP B-TREE" in line for line in after_plan)
            okay = okay and uses_index and no_sort
            if check and (not uses_index or not no_sort):
                print(f"    CHECK FAILED: expected {INDEX_NAME} and no temporary sort", file=sys.stderr)
        if check and not same:
            print("    CHECK FAILED: index changed query results", file=sys.stderr)
    # A second application verifies that the reviewed migration is idempotent.
    conn.executescript(migration)
    return okay

def open_readonly(filename: str) -> sqlite3.Connection:
    path = Path(filename).expanduser().resolve()
    if not path.is_file():
        raise ValueError(f"Database file does not exist: {path}")
    return sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--fixture", action="store_true", help="use a deterministic in-memory fixture")
    source.add_argument("--corpus", action="store_true", help="load the repository question corpus in memory")
    source.add_argument("--database", help="introspect an existing SQLite file read-only")
    parser.add_argument("--repeat", type=int, default=3, help="timing repetitions per query (1-10)")
    parser.add_argument("--check", action="store_true", help="fail on result changes or an unused/unsorted feed plan")
    args = parser.parse_args()
    if not 1 <= args.repeat <= 10:
        parser.error("--repeat must be between 1 and 10")

    if args.database:
        conn = open_readonly(args.database)
        print(f"Read-only introspection: {Path(args.database).expanduser().resolve()}")
        introspect(conn)
        print("\nCurrent query plans (no migration applied):")
        for name, query in QUERIES.items():
            print(f"\n  {name} — {query['source']}")
            print_plan("current", plan(conn, query["sql"], query["args"]))
        print(f"\nReview migration NOT applied: {MIGRATION.relative_to(ROOT)}")
        conn.close()
        return 0

    conn = sqlite3.connect(":memory:")
    conn.executescript(BASE_SCHEMA)
    if args.corpus:
        papers, questions = load_corpus(conn)
        source_name = "repository corpus"
    else:
        papers, questions = load_fixture(conn)
        source_name = "deterministic fixture"
    conn.execute("ANALYZE")
    first_uid = conn.execute("SELECT uid FROM questions ORDER BY uid LIMIT 1").fetchone()
    if first_uid:
        QUERIES["question_by_uid"]["args"] = (first_uid[0],)
    print(f"Offline {source_name}: {papers:,} papers, {questions:,} questions; no network access")
    introspect(conn)
    okay = compare_queries(conn, args.repeat, args.check)
    conn.close()
    if args.check:
        print("\nSchema audit checks " + ("PASSED" if okay else "FAILED"))
        return 0 if okay else 1
    print("\nReview complete. No files or remote databases were changed.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError, sqlite3.Error, json.JSONDecodeError) as error:
        print(f"Schema audit failed: {error}", file=sys.stderr)
        raise SystemExit(1)
