"""import_question_bank.py: validation, draft-only import, idempotency, dry run (TEST-04)."""
import json
import os
import sqlite3
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import import_question_bank as IQB  # noqa: E402


def _db(path):
    conn = sqlite3.connect(path)
    conn.execute("CREATE TABLE question_categories(id TEXT PRIMARY KEY, name TEXT, subcategories TEXT)")
    conn.execute("""CREATE TABLE question_bank(id TEXT PRIMARY KEY, category_id TEXT, subcategory TEXT,
        question_type TEXT, difficulty_level TEXT, question_text TEXT, options TEXT, correct_answer TEXT,
        explanation TEXT, reference_answer TEXT, grading_rubric TEXT, marks REAL, time_allocation INTEGER,
        status TEXT, created_by TEXT, created_at REAL, version INTEGER)""")
    conn.execute("INSERT INTO question_categories VALUES ('CAT-01','Database',?)", (json.dumps(["SQL", "Joins"]),))
    conn.execute("INSERT INTO question_categories VALUES ('CAT-02','DSA',?)", (json.dumps(["Arrays"]),))
    conn.commit()
    conn.close()


def mcq(qid, text="Which clause filters rows?", answer="B", **extra):
    return {"id": qid, "category_id": "CAT-01", "subcategory": "SQL", "question_type": "MCQ",
            "difficulty_level": "Easy", "question_text": text, "options": ["GROUP BY", "WHERE", "ORDER BY"],
            "correct_answer": answer, "marks": 1, "time_allocation": 60, **extra}


def written(qid):
    return {"id": qid, "category_id": "CAT-02", "subcategory": "Arrays", "question_type": "Explainable",
            "difficulty_level": "Hard", "question_text": "Explain amortised array growth.", "options": [],
            "reference_answer": "Doubling gives O(1) amortised append.", "grading_rubric": "Doubling + amortised",
            "marks": 5, "time_allocation": 300}


@pytest.fixture
def env(tmp_path, monkeypatch):
    db_path = tmp_path / "import.db"
    _db(db_path)
    monkeypatch.setenv("DATABASE_URL", "")
    monkeypatch.setenv("DB_PATH", str(db_path))
    updates = tmp_path / "category_updates.json"
    updates.write_text(json.dumps({"updates": {"CAT-01": ["SQL", "Window functions"], "CAT-99": ["X"]}}))
    monkeypatch.setattr(IQB, "CATEGORY_UPDATES", updates)
    monkeypatch.setattr(IQB, "_load_env_file", lambda: None)

    def run(questions, *flags):
        source = tmp_path / "batch.json"
        source.write_text(json.dumps({"questions": questions}))
        monkeypatch.setattr(sys, "argv", ["import_question_bank.py", "--file", str(source), *flags])
        return IQB.main()

    def rows():
        conn = sqlite3.connect(db_path)
        conn.row_factory = sqlite3.Row
        try:
            return [dict(r) for r in conn.execute("SELECT * FROM question_bank ORDER BY id")]
        finally:
            conn.close()

    def subcategories(category_id):
        conn = sqlite3.connect(db_path)
        try:
            return json.loads(conn.execute("SELECT subcategories FROM question_categories WHERE id=?",
                                           (category_id,)).fetchone()[0])
        finally:
            conn.close()

    return run, rows, subcategories


def test_validation_reports_every_problem():
    categories = {"CAT-01": {"sql"}}
    assert IQB._validate(mcq("q1"), categories) == []
    bad = mcq("", answer="Z", options=["A", "A"], marks="x", time_allocation=5, status="live",
              question_type="MCQ", subcategory="Unknown")
    errors = " | ".join(IQB._validate(bad, categories))
    for fragment in ("missing id", "not in CAT-01", "marks is not numeric", "outside 15..7200", "invalid status"):
        assert fragment in errors
    assert "unknown category" in " ".join(IQB._validate({**mcq("q2"), "category_id": "CAT-77"}, categories))
    essay = {**written("w1"), "category_id": "CAT-01", "subcategory": "SQL", "options": ["x"], "reference_answer": ""}
    essay_errors = " ".join(IQB._validate(essay, categories))
    assert "non-MCQ must not have options" in essay_errors and "missing reference_answer" in essay_errors


def test_letter_answer_keys_resolve_to_option_text_and_rows_are_drafts():
    row = IQB._normalise(mcq("q1", answer="b"), "Importer")
    assert row[7] == "WHERE"
    assert row[13] == "draft"
    assert json.loads(row[6]) == ["GROUP BY", "WHERE", "ORDER BY"]


def test_import_inserts_drafts_merges_subcategories_and_is_idempotent(env, capsys):
    run, rows, subcategories = env
    assert run([mcq("q1"), written("w1"), mcq("q2", text="Which clause sorts rows?", answer="ORDER BY")]) == 0
    stored = rows()
    assert [r["id"] for r in stored] == ["q1", "q2", "w1"]
    assert {r["status"] for r in stored} == {"draft"}  # never auto-published
    assert stored[0]["correct_answer"] == "WHERE"
    assert subcategories("CAT-01") == ["SQL", "Joins", "Window functions"]
    out = capsys.readouterr().out
    assert "CAT-99: category not found" in out and "inserted: 3" in out
    # Re-running skips existing ids and same-text duplicates.
    assert run([mcq("q1"), mcq("q9")]) == 0
    assert len(rows()) == 3
    assert "skipped (already in database): 2" in capsys.readouterr().out


def test_rejected_rows_abort_and_dry_run_writes_nothing(env, capsys):
    run, rows, _ = env
    assert run([mcq("q1"), {**mcq("bad"), "difficulty_level": "Impossible"}]) == 1
    assert rows() == []
    assert "Aborting" in capsys.readouterr().out
    assert run([mcq("q1")], "--dry-run") == 0
    assert rows() == []
    assert "dry run" in capsys.readouterr().out


def test_missing_file_and_bad_payload_exit(tmp_path, monkeypatch):
    monkeypatch.setattr(IQB, "_load_env_file", lambda: None)
    monkeypatch.setattr(sys, "argv", ["import_question_bank.py", "--file", str(tmp_path / "missing.json")])
    with pytest.raises(SystemExit):
        IQB.main()
    bad = tmp_path / "bad.json"
    bad.write_text(json.dumps({"rows": []}))
    with pytest.raises(SystemExit):
        IQB._read_questions(bad)
    listed = tmp_path / "list.json"
    listed.write_text(json.dumps([mcq("q1")]))
    assert IQB._read_questions(listed)[0]["id"] == "q1"
