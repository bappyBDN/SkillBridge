"""Database knowledge graph (Postgres/SQLite GraphRAG): build, expansion, fusion, fallback.

Runs against main's configured database: SQLite in the default job, PostgreSQL in the
CI Postgres job (DATABASE_URL set). Postgres-only SQL is also covered by pure
SQL-generation tests so it is checked even when no server is available.
"""
import re

import pytest

from test_ent_helpers import main  # noqa: F401  (temp DB before graphrag touches main)

import graphrag as G
from content import TAXONOMY


def q(qid, category, subcategory, prompt, difficulty="Easy", qtype="MCQ", answer="A", rubric=""):
    return {
        "id": qid, "category_id": category, "subcategory": subcategory, "question_type": qtype,
        "difficulty_level": difficulty, "question_text": prompt, "options": ["A", "B", "C", "D"],
        "correct_answer": answer, "explanation": "", "reference_answer": "", "grading_rubric": rubric,
        "marks": 1, "time_allocation": 60, "status": "active", "version": 1,
    }


def small_bank():
    return [
        q("kg-py-1", "CAT-10", "Python", "What does a Python list comprehension return?"),
        q("kg-py-2", "CAT-10", "Python", "Use pandas to group a dataframe by city.", "Medium"),
        q("kg-docker-1", "CAT-10", "Docker", "What does a Dockerfile EXPOSE instruction do?"),
        q("kg-linux-1", "CAT-10", "Linux & Bash", "Which bash command lists hidden files?"),
        q("kg-os-1", "CAT-10", "Operating Systems", "Explain process scheduling and context switching."),
        q("kg-db-1", "CAT-01", "Database", "Which SQL join keeps unmatched rows from the left table?"),
        q("kg-ml-1", "CAT-10", "AI & Machine Learning", "What is overfitting in machine learning?", "Hard"),
    ]


@pytest.fixture(autouse=True)
def _graph_enabled(monkeypatch):
    monkeypatch.delenv("GRAPHRAG_DB_GRAPH", raising=False)
    monkeypatch.delenv("MEILISEARCH_URL", raising=False)
    monkeypatch.delenv("NEO4J_URI", raising=False)
    G.use_database(None)
    yield
    G.use_database(None)


# ------------------------------------------------------------------ pure graph model

def test_graph_nodes_cover_the_whole_taxonomy_and_fundamental_topics():
    nodes = {n["skill_id"]: n for n in G.skill_graph_nodes()}
    assert set(TAXONOMY) <= set(nodes)
    assert set(G.TOPIC_NODE_IDS.values()) <= set(nodes)
    assert all(nodes[sid]["category"] != "other" for sid in TAXONOMY), "every skill needs a category"
    assert nodes["python"]["name"] == "Python" and "pandas" in nodes["python"]["aliases"]


def test_graph_edges_are_weighted_known_and_deterministic():
    edges = G.skill_graph_edges()
    known = {n["skill_id"] for n in G.skill_graph_nodes()}
    assert edges == G.skill_graph_edges() == sorted(edges)
    assert all(s in known and d in known and s != d and 0 < w <= 1 for s, d, _, w in edges)
    as_set = {(s, d, r) for s, d, r, _ in edges}
    for s, d, r, _ in edges:
        if r in ("related", "same_family"):
            assert (d, s, r) in as_set, "symmetric relations are stored both ways"
    assert ("kubernetes", "docker", "prerequisite") in as_set
    assert ("docker", "kubernetes", "unlocks") in as_set
    assert ("sql", G.TOPIC_NODE_IDS["Database"], "assessed_in") in as_set


def test_question_records_link_skills_topics_and_never_index_answer_keys():
    bank = small_bank() + [q("kg-secret", "CAT-10", "Python", "Python closures?", answer="ZZSECRETANSWERZZ")]
    docs, edges = G.question_graph_records(bank)
    edge_map = {(qid, sid): (w, src) for qid, sid, w, src in edges}
    assert edge_map[("kg-py-1", "python")] == (1.0, "subcategory")
    assert edge_map[("kg-db-1", G.TOPIC_NODE_IDS["Database"])] == (1.0, "topic")
    assert edge_map[("kg-db-1", "sql")] == (0.6, "mention")
    assert all("zzsecretanswerzz" not in (d[3] + d[4]).lower() for d in docs)
    assert edges == sorted(edges)


def test_bank_fingerprint_tracks_content_changes_only():
    bank = small_bank()
    assert G.bank_fingerprint(bank) == G.bank_fingerprint(list(reversed(bank)))
    edited = [dict(item) for item in bank]
    edited[0]["question_text"] = "Changed prompt"
    assert G.bank_fingerprint(edited) != G.bank_fingerprint(bank)


def test_rrf_fuses_any_number_of_rankings():
    scores = G._rrf_order(["a", "b"], ["b", "c"], [], ["b"])
    assert max(scores, key=scores.get) == "b"
    assert scores["a"] == pytest.approx(1 / 61)
    assert scores["b"] == pytest.approx(1 / 62 + 1 / 61 + 1 / 61)
    # Two-list call (legacy signature) still works.
    assert G._rrf_order(["x"], ["x"])["x"] == pytest.approx(2 / 61)


# ------------------------------------------------------------------ dialect SQL generation

def _placeholders(sql):
    return sql.count("?")


def test_postgres_schema_uses_generated_tsvector_and_gin_index():
    pg = " ".join(G.graph_schema_sql("postgres"))
    lite = " ".join(G.graph_schema_sql("sqlite"))
    assert "tsvector GENERATED ALWAYS AS (to_tsvector('english'" in pg
    assert "USING GIN(search_tsv)" in pg
    assert "tsvector" not in lite and "GIN" not in lite
    for statement in G.graph_schema_sql("postgres") + G.graph_schema_sql("sqlite"):
        assert "IF NOT EXISTS" in statement
        assert "?" not in statement and "%" not in statement


def test_graph_expansion_sql_is_a_bounded_weighted_recursive_cte():
    sql = G.graph_expansion_sql(3)
    assert sql.startswith("WITH RECURSIVE seeds(skill_id, weight) AS (VALUES (?, ?), (?, ?), (?, ?))")
    assert "w.depth < ?" in sql and "JOIN kg_skill_edges" in sql
    assert "CAST(w.weight * e.weight AS DOUBLE PRECISION)" in sql
    assert "ORDER BY score DESC, hops ASC, question_id ASC" in sql
    assert _placeholders(sql) == 3 * 2 + 2
    assert "%" not in sql
    with pytest.raises(ValueError):
        G.graph_expansion_sql(0)


def test_keyword_sql_per_dialect():
    pg = G.keyword_sql("postgres", 5)
    assert "websearch_to_tsquery('english', ?)" in pg and "ts_rank_cd" in pg and "@@" in pg
    assert _placeholders(pg) == 2
    lite = G.keyword_sql("sqlite", 3)
    assert lite.count("search_tokens LIKE ?") == 3 and _placeholders(lite) == 3 * 2 + 1
    assert "%" not in pg + lite
    assert G.websearch_query(["Python", "machine learning", "python", "C++"]) == 'python or "machine learning" or c++'


class _RecordingDB:
    """Stand-in for main's helpers with DATABASE_URL set (exercises the Postgres branch)."""
    DATABASE_URL = "postgresql://example.invalid/db"
    DB_PATH = ""

    def __init__(self):
        self.calls = []

    def allr(self, sql, args=()):
        self.calls.append((sql, args))
        return [{"question_id": "q-1", "score": 1.0, "hops": 0}]

    def run(self, sql, args=()):
        self.calls.append((sql, args))

    def transaction(self):  # pragma: no cover - not reached by these tests
        raise AssertionError("no writes expected")


def test_postgres_branch_sends_fts_and_graph_queries():
    fake = _RecordingDB()
    G.use_database(fake)
    assert G.graph_dialect() == "postgres"
    assert G.keyword_rank(["Python", "pandas"], ["SQL"]) == ["q-1"]
    sql, args = fake.calls[-1]
    assert "websearch_to_tsquery" in sql and args == ("python or pandas or sql", G.GRAPH_RESULT_LIMIT)
    assert G.graph_rank({"python": 1.0, "sql": 0.5}) == ["q-1"]
    sql, args = fake.calls[-1]
    assert sql.startswith("WITH RECURSIVE") and args == ("python", 1.0, "sql", 0.5, G.GRAPH_MAX_DEPTH, G.GRAPH_RESULT_LIMIT)


def test_broken_database_falls_back_without_raising():
    class Broken(_RecordingDB):
        def allr(self, sql, args=()):
            raise RuntimeError("db down")

        def run(self, sql, args=()):
            raise RuntimeError("db down")

        def transaction(self):
            raise RuntimeError("db down")

    G.use_database(Broken())
    assert G.graph_rank({"python": 1.0}) == []
    assert G.keyword_rank(["python"]) == []
    assert G.ensure_question_graph(small_bank())["graph_store"].startswith("error:")
    result = G.build_assessment(small_bank(), [G.CVSkill(skill_id="python", label="Python")], retrieval=True)
    assert result["retrieval_providers"] == {"keyword": "relational-fallback", "graph": "relational-fallback"}


# ------------------------------------------------------------------ against the real app database

def _store():
    return f"{G.graph_dialect()}-graph"


def test_graph_builds_once_and_rebuilds_when_the_bank_changes():
    bank = small_bank()
    first = G.ensure_question_graph(bank, force=True)
    assert first["graph_store"] == _store() and first["rebuilt"] is True
    assert first["graph_documents"] == len(bank)
    assert first["graph_nodes"] == len(G.skill_graph_nodes())
    assert G.ensure_question_graph(bank)["rebuilt"] is False
    G._FINGERPRINT_CACHE.clear()  # another worker: fingerprint read back from kg_meta
    assert G.ensure_question_graph(bank)["rebuilt"] is False
    changed = bank + [q("kg-new", "CAT-10", "Redis", "What is a Redis sorted set?")]
    assert G.ensure_question_graph(changed)["rebuilt"] is True
    assert main.one("SELECT COUNT(*) AS n FROM kg_question_docs")["n"] == len(changed)
    # Removed questions drop out of the derived graph.
    assert G.ensure_question_graph(bank)["rebuilt"] is True
    assert not main.one("SELECT question_id FROM kg_question_skill WHERE question_id=?", ("kg-new",))


def test_graph_expansion_is_weighted_and_depth_limited():
    G.ensure_question_graph(small_bank(), force=True)
    ranked = G.graph_rank({"python": 1.0})
    assert ranked[:2] == ["kg-py-1", "kg-py-2"], ranked  # direct edges, id tie-break
    assert "kg-ml-1" in ranked  # python -> ai_ml (related, depth 1)
    k8s = G.graph_rank({"kubernetes": 1.0})
    assert k8s and k8s[0] == "kg-docker-1"  # prerequisite edge, depth 1
    assert "kg-linux-1" in k8s  # kubernetes -> docker -> linux, depth 2
    assert "kg-os-1" not in k8s  # linux -> os would be depth 3
    assert G.graph_rank({"kubernetes": 1.0}) == k8s  # deterministic
    assert G.graph_rank({}) == []


def test_keyword_relevance_matches_tokens_not_substrings():
    G.ensure_question_graph(small_bank(), force=True)
    assert G.keyword_rank(["pandas"])[:1] == ["kg-py-2"]
    assert "kg-db-1" in G.keyword_rank(["join"])
    assert G.keyword_rank(["zzznomatch"]) == []


def test_build_assessment_fuses_graph_and_keyword_rankings_deterministically():
    import seed_graphrag_questions as seed
    rows = []
    for index, item in enumerate(seed.FUNDAMENTALS, 1):
        topic, category, difficulty, qtype, prompt, answer, options, explanation, reference, rubric, seconds = item
        rows.append({**q(f"ws4-f-{index:02d}", category, topic, prompt, difficulty, qtype, answer, rubric),
                     "options": options or []})
    for index, item in enumerate(seed.CV_QUESTIONS, 1):
        skill, difficulty, qtype, prompt, answer, options, explanation, reference, rubric, seconds = item
        rows.append({**q(f"ws4-cv-{index:02d}", "CAT-10", skill, prompt, difficulty, qtype, answer, rubric),
                     "options": options or []})
    skills = [G.CVSkill(skill_id="python", label="Python"), G.CVSkill(skill_id="sql", label="SQL")]
    plain = G.build_assessment(rows, skills, retrieval=False)
    fused = G.build_assessment(rows, skills, retrieval=True)
    again = G.build_assessment(rows, skills, retrieval=True)
    assert fused["status"] == plain["status"] == "ready"
    dialect = G.graph_dialect()
    assert fused["retrieval_providers"] == {
        "keyword": "postgres-fts" if dialect == "postgres" else "sqlite-keyword",
        "graph": _store(),
    }
    # Retrieval only reorders inside the deterministic pools; quotas never change.
    assert fused["total_questions"] == plain["total_questions"] == 35
    for key in ("fundamental_count", "cv_count", "covered_skill_ids"):
        assert fused[key] == plain[key]
    assert [x["id"] for x in fused["questions"]] == [x["id"] for x in again["questions"]]
    traces = fused["retrieval_trace"]
    assert all(t["graph_rank"] for t in traces), "every selected question is reachable in the graph"
    assert any(t["keyword_rank"] for t in traces)
    assert all(t["fused_score"] and t["fused_score"] > 0 for t in traces)
    # The retake filter still holds with retrieval on.
    retake = G.build_assessment(rows, skills, retrieval=True, exclude_ids={x["id"] for x in fused["questions"]})
    assert not ({x["id"] for x in retake["questions"]} & {x["id"] for x in fused["questions"]})


def test_disabled_graph_uses_the_relational_fallback(monkeypatch):
    monkeypatch.setenv("GRAPHRAG_DB_GRAPH", "0")
    assert G.graph_dialect() is None
    result = G.build_assessment(small_bank(), [G.CVSkill(skill_id="python", label="Python")], retrieval=True)
    assert result["retrieval_providers"] == {"keyword": "relational-fallback", "graph": "relational-fallback"}
    assert all(t["graph_rank"] is None for t in result["retrieval_trace"])


def test_index_question_bank_reports_the_database_graph():
    result = G.index_question_bank(small_bank())
    assert result["meilisearch"] == "not_configured" and result["neo4j"] == "not_configured"
    assert result["graph_store"] == _store()
    assert result["graph_documents"] == len(small_bank()) and result["graph_question_edges"] > 0


def test_admin_reindex_endpoint_builds_the_graph():
    from test_ent_helpers import client, headers, user
    admin = user("admin", staff_role="super_admin")
    response = client.post("/api/admin/assessment/graphrag/reindex", headers=headers(admin))
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["graph_store"] == _store()
    assert body["graph_documents"] <= body["active_questions"]
    # No answer key or rubric leaves the server through the reindex report.
    assert not re.search(r"correct_answer|reference_answer", response.text)


# ------------------------------------------------------------------ small fixes

def test_question_page_handles_an_empty_question_list():
    page = G.question_page([], 3)
    assert page["questions"] == [] and page["page"] == 0 and page["has_next"] is False


def test_cv_evidence_quotes_the_bounded_mention():
    # "ai" also occurs inside "maintained" far before the real mention.
    text = "Maintained " + "billing jobs and invoices, " * 12 + "later built an AI triage tool."
    skill = next(s for s in G.extract_cv_skills(text) if s.skill_id == "ai_ml")
    assert "AI triage" in skill.evidence
    cpp = next(s for s in G.extract_cv_skills("Wrote services in C++ daily.") if s.skill_id == "cpp")
    assert cpp.confidence == 0.95
