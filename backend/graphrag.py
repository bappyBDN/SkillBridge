"""GraphRAG assessment retrieval.

Question content is authored/approved in the existing question_bank. This module only
retrieves and assembles approved questions; it never invents answers or grades candidates.

Retrieval layers (all optional, all fused with Reciprocal Rank Fusion):

* Database knowledge graph (default). Skill nodes, weighted skill->skill edges and
  question->skill edges live in the application database (``kg_*`` tables). On
  PostgreSQL retrieval is a weighted recursive-CTE graph expansion plus full-text
  search (tsvector / websearch_to_tsquery); on SQLite the same graph walk runs with a
  token LIKE keyword fallback. Labels: ``postgres-graph`` / ``postgres-fts`` and
  ``sqlite-graph`` / ``sqlite-keyword``.
* Meilisearch and Neo4j, when configured, are extra rankings fused with the above.

Retrieval only *orders* questions inside the deterministic topic/skill pools; quotas,
pool membership and grading never depend on it. With no graph available the selector
falls back to the deterministic relational order ("relational-fallback").
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import sys
import threading
import time
from collections import defaultdict
from functools import lru_cache
from typing import Any, Iterable

from pydantic import BaseModel, Field, ValidationError

from content import TAXONOMY

log = logging.getLogger("skillbridge.graphrag")

# Largest-remainder rounding for 25 questions: 10/8/7 is the closest integer split.
DIFFICULTY_TARGETS = {"Easy": 10, "Medium": 8, "Hard": 7}
FUNDAMENTAL_TARGETS = {
    "DSA": 5, "OOP": 4, "Networking": 4,
    "Coding": 5, "Database": 5, "Critical Thinking": 2,
}
FUNDAMENTAL_TOTAL = 25
# Per-topic quotas sum exactly to 25 and roll up to 10 Easy / 8 Medium / 7 Hard.
FUNDAMENTAL_DIFFICULTY_MATRIX = {
    "DSA": {"Easy": 2, "Medium": 2, "Hard": 1},
    "OOP": {"Easy": 2, "Medium": 1, "Hard": 1},
    "Networking": {"Easy": 2, "Medium": 1, "Hard": 1},
    "Coding": {"Easy": 2, "Medium": 2, "Hard": 1},
    "Database": {"Easy": 2, "Medium": 1, "Hard": 2},
    "Critical Thinking": {"Easy": 0, "Medium": 1, "Hard": 1},
}
PER_SKILL_TARGETS = {"Easy": 1, "Medium": 2, "Hard": 2}
QUESTION_PAGE_SIZE = 5

# The profile, GraphRAG retrieval, skill journey, admin coverage and company
# views all share content.TAXONOMY. GraphRAG therefore never introduces a second
# skill namespace: a skill id confirmed in the profile is always retrievable here.
SKILL_LABELS = {skill_id: spec["name"] for skill_id, spec in TAXONOMY.items()}
SKILL_ALIASES = {
    skill_id: list(dict.fromkeys(
        [alias.strip().lower() for alias in spec.get("aliases", []) if alias.strip()]
        + [skill_id.replace("_", " ")]
    ))
    for skill_id, spec in TAXONOMY.items()
}
# Extra retrieval phrases that are useful for question-bank matching but too
# generic to auto-claim a skill from free-text CV/profile content.
SKILL_INDEX_EXTRAS = {
    "python": ["python programming", "pandas dataframe"],
    "sql": ["sql query", "relational database"],
    "javascript": ["frontend", "front-end", "web development"],
    "ai_ml": ["model training", "neural network"],
    "visualization": ["chart", "charts", "reporting"],
}
# Extra phrases are used only for indexing/retrieval metadata; they never claim a
# profile skill by themselves. Profile/CV extraction uses SKILL_ALIASES above.
SKILL_INDEX_ALIASES = {
    skill_id: list(dict.fromkeys(SKILL_ALIASES[skill_id] + SKILL_INDEX_EXTRAS.get(skill_id, [])))
    for skill_id in SKILL_ALIASES
}

# Fundamental topics are deliberately assessed in their own section. When the
# same ids are profile skills we do not duplicate them in the CV pool.
FUNDAMENTAL_SKILL_IDS = {"dsa", "oop", "networking"}

FUNDAMENTAL_CATEGORY_MAP = {
    "DSA": {"category_ids": {"CAT-02"}, "terms": ("dsa", "data structure", "algorithm", "complexity", "array", "tree", "graph", "sorting")},
    "OOP": {"category_ids": {"CAT-05", "CAT-08", "CAT-03"}, "terms": ("oop", "object oriented", "class", "inheritance", "polymorphism", "encapsulation", "abstraction")},
    "Networking": {"category_ids": {"CAT-08"}, "terms": ("network", "tcp", "udp", "dns", "http", "osi", "subnet", "routing")},
    "Coding": {"category_ids": {"CAT-03"}, "terms": ("coding", "programming", "problem solving", "function", "debug", "code", "implementation")},
    "Database": {"category_ids": {"CAT-01", "CAT-08"}, "terms": ("database", "sql", "dbms", "query", "join", "index", "transaction", "normalization")},
    "Critical Thinking": {"category_ids": {"CAT-06", "CAT-07"}, "terms": ("critical thinking", "scenario", "reasoning", "trade-off", "decision", "troubleshoot", "case study")},
}

class CVSkill(BaseModel):
    skill_id: str
    label: str
    evidence: str = Field(default="", max_length=500)
    confidence: float = Field(ge=0, le=1, default=0.8)
    source: str = "cv"

class QuestionRecord(BaseModel):
    id: str
    category_id: str
    subcategory: str = ""
    question_type: str
    difficulty_level: str
    question_text: str
    options: list[str] = Field(default_factory=list)
    correct_answer: str = ""
    explanation: str = ""
    reference_answer: str = ""
    grading_rubric: str = ""
    marks: float = 1.0
    time_allocation: int = 60
    status: str = "active"
    version: int = 1

class RetrievalTrace(BaseModel):
    question_id: str
    section: str
    topic: str
    difficulty: str
    keyword_rank: int | None = None
    graph_rank: int | None = None
    fused_score: float | None = None
    selected_rank: int
    reasons: list[str] = Field(default_factory=list)

@lru_cache(maxsize=1)
def _spacy_nlp():
    """spaCy tokenizer. Only token text is used, so the default is ``blank:en``.

    No trained pipeline is needed (or installed in the images): skill matching is
    explicit alias rules over tokens. Set SPACY_MODEL to a pipeline package name
    (for example en_core_web_sm) only if one is installed.
    """
    import spacy
    model = os.getenv("SPACY_MODEL", "").strip() or "blank:en"
    try:
        return spacy.load(model, disable=["ner", "parser", "lemmatizer"])
    except (OSError, ValueError, ImportError):
        return spacy.blank("en")

def _spacy_terms(text: str) -> set[str]:
    """Use a cached spaCy tokenizer; regex aliases remain the deterministic fallback."""
    try:
        doc = _spacy_nlp()(text[:30000])
        return {part for token in doc for part in _norm(token.text).split() if part}
    except Exception as exc:
        log.info("spaCy unavailable; using alias matcher (%s)", type(exc).__name__)
        return {part for token in re.findall(r"[a-zA-Z][a-zA-Z0-9+#.-]*", text.lower()) for part in _norm(token).split() if part}

def _service_timeout(name: str, default: float = 3.0) -> float:
    """Short, configurable network timeout for optional search/graph services.

    A slow or unreachable Meilisearch/Neo4j must never stall a request thread;
    every caller already falls back to the local deterministic path.
    """
    try:
        value = float(os.getenv(name, str(default)))
    except (TypeError, ValueError):
        value = default
    return max(0.5, min(value, 30.0))


@lru_cache(maxsize=1)
def _meilisearch_client():
    import meilisearch
    url = os.getenv("MEILISEARCH_URL", "").rstrip("/")
    return meilisearch.Client(url, os.getenv("MEILISEARCH_API_KEY", "") or None,
                              timeout=_service_timeout("MEILISEARCH_TIMEOUT_SECONDS"))

@lru_cache(maxsize=1)
def _meilisearch_index():
    return _meilisearch_client().index(os.getenv("MEILISEARCH_QUESTION_INDEX", "skillbridge_questions"))

@lru_cache(maxsize=1)
def _neo4j_driver():
    from neo4j import GraphDatabase
    timeout = _service_timeout("NEO4J_TIMEOUT_SECONDS")
    return GraphDatabase.driver(os.getenv("NEO4J_URI", ""),
        auth=(os.getenv("NEO4J_USERNAME", "neo4j"), os.getenv("NEO4J_PASSWORD", "")),
        connection_timeout=timeout, connection_acquisition_timeout=timeout,
        max_transaction_retry_time=timeout)

def _alias_token_ok(alias: str, tokens: set[str]) -> bool:
    """Symbol aliases (C++, C#, .NET, Node.js) are matched by regex only."""
    if any(ch in alias for ch in "+#."):
        return True
    return set(_norm(alias).split()).issubset(tokens)


def extract_cv_skills(redacted_cv: str) -> list[CVSkill]:
    """Extract explicit technology mentions only; no inference from job title or seniority."""
    text = (redacted_cv or "")[:30000]
    tokens = _spacy_terms(text)
    lower = text.lower()
    found: list[CVSkill] = []
    for skill_id, aliases in SKILL_ALIASES.items():
        hits = {}
        for alias in aliases:
            if not _alias_token_ok(alias, tokens):
                continue
            hit = re.search(r"(?<![a-z0-9])" + re.escape(alias) + r"(?![a-z0-9])", lower)
            if hit:
                hits[alias] = hit
        if not hits:
            continue
        matches = list(hits)
        alias = max(matches, key=len)
        # Evidence is the bounded mention itself; a plain substring search could
        # land inside another word ("ai" in "maintained") and quote the wrong text.
        pos = hits[alias].start()
        evidence = " ".join(text[max(0, pos-90):min(len(text), pos+len(alias)+110)].split())
        # Word-boundary mentions are strong evidence. Symbol aliases (C++, C#, .NET)
        # cannot satisfy \b at their edges, so their bounded regex hit counts too.
        confidence = 0.95 if any(re.search(r"\b" + re.escape(a) + r"\b", lower)
                                 or any(ch in a for ch in "+#.") for a in matches) else 0.75
        found.append(CVSkill(
            skill_id=skill_id,
            label=SKILL_LABELS.get(skill_id, skill_id.replace("_", " ").title()),
            evidence=evidence,
            confidence=confidence,
        ))
    return found


def _skill_text(value: str) -> str:
    """Lower-case and collapse whitespace but keep technology symbols (+ # .)."""
    return re.sub(r"\s+", " ", (value or "").lower()).strip()


def canonical_skill_ids(value: str) -> list[str]:
    """Resolve a free-text profile skill name to canonical taxonomy ids.

    Profile skills are typed by candidates (for example "React", "Power BI",
    "Django" or "Data Structures & Algorithms"). Every downstream surface must
    agree on what those names mean, so this matcher is the single resolver.
    """
    text = _skill_text(value)
    if not text:
        return []
    exact: list[str] = []
    partial: list[str] = []
    for skill_id, aliases in SKILL_ALIASES.items():
        candidates = {
            _skill_text(skill_id.replace("_", " ")),
            _skill_text(SKILL_LABELS.get(skill_id, "")),
            *(_skill_text(alias) for alias in aliases),
        }
        candidates.discard("")
        if text in candidates:
            exact.append(skill_id)
            continue
        for alias in candidates:
            if any(ch in alias for ch in "+#."):
                if alias in text:
                    partial.append(skill_id)
                    break
            elif re.search(r"(?<![a-z0-9])" + re.escape(alias) + r"(?![a-z0-9])", text):
                partial.append(skill_id)
                break
    return list(dict.fromkeys(exact + partial))


def canonical_skill_id(value: str) -> str | None:
    ids = canonical_skill_ids(value)
    return ids[0] if ids else None

def _record(row: Any) -> dict:
    data = dict(row)
    for key in ("options",):
        if isinstance(data.get(key), str):
            try: data[key] = json.loads(data[key] or "[]")
            except Exception: data[key] = []
    return data

def _norm(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (value or "").lower()).strip()

def _difficulty(q: dict) -> str:
    value = str(q.get("difficulty_level", "")).strip().lower()
    return {"easy": "Easy", "medium": "Medium", "moderate": "Medium", "hard": "Hard"}.get(value, value.title())

def _topic_match(q: dict, topic: str) -> bool:
    spec = FUNDAMENTAL_CATEGORY_MAP[topic]
    if q.get("category_id") not in spec["category_ids"]:
        return False
    fields = [str(q.get("subcategory", "")), str(q.get("question_text", ""))]
    if topic != "Coding":
        fields.append(str(q.get("question_type", "")))
    haystack = _norm(" ".join(fields))
    return any(_norm(term) in haystack for term in spec["terms"])

def _skill_match(q: dict, skill: CVSkill) -> bool:
    """Match a CV skill to its dedicated skill questions by subcategory only.

    Fundamental topics (DSA/OOP/Networking/Coding/Database/Critical Thinking) live in
    their own categories and are matched by `_topic_match`; matching CV skills against
    question text would pull fundamental questions (e.g. Database SQL) into the CV pool
    and starve retakes. The skill seed uses subcategory = skill name, so subcategory
    matching cleanly separates the two sections.
    """
    sub_raw = str(q.get("subcategory", "")).lower()
    sub = _norm(sub_raw)
    if not sub:
        return False
    aliases = [skill.skill_id.replace("_", " ")] + list(SKILL_ALIASES.get(skill.skill_id, []))
    def sub_contains(alias: str) -> bool:
        a_raw = alias.lower()
        # _norm strips + # . so symbol skills (C++, C#, .NET, Node.js) are matched
        # against the raw subcategory to avoid C++/C# collapsing to the same "c".
        if any(ch in a_raw for ch in "+#."):
            return a_raw in sub_raw
        a = _norm(alias)
        return bool(a) and (a == sub or bool(re.search(r"(?<![a-z0-9])" + re.escape(a) + r"(?![a-z0-9])", sub)))
    return any(sub_contains(a) for a in aliases)


def _skill_pool(bank: list[dict], skill: CVSkill) -> list[dict]:
    """Return the question pool for a CV skill.

    Questions in the dedicated ``CAT-10 CV Technology Skills`` category are the
    canonical skill bank. If that bank has no questions for the skill we fall back
    to other categories that explicitly name the skill in their subcategory (for
    example a Python question filed under Coding). Preferring CAT-10 prevents the
    CV section from draining fundamental topic pools on retakes.
    """
    matched = [q for q in bank if _skill_match(q, skill)]
    dedicated = [q for q in matched if str(q.get("category_id", "")).upper() == "CAT-10"]
    return dedicated or matched


def skill_coverage(rows: Iterable[Any]) -> dict[str, dict]:
    """Report which taxonomy skills can be assessed from the active question bank.

    This is the same calculation used by the candidate blueprint, the admin
    coverage report and the candidate skill journey, so all three surfaces show
    the same "ready / pending" answer.
    """
    bank = _active_bank(rows)

    coverage: dict[str, dict] = {}
    for skill_id, label in SKILL_LABELS.items():
        skill = CVSkill(skill_id=skill_id, label=label)
        pool = _skill_pool(bank, skill)
        counts = {difficulty: sum(1 for q in pool if _difficulty(q) == difficulty)
                  for difficulty in PER_SKILL_TARGETS}
        missing = {difficulty: max(0, target - counts[difficulty])
                   for difficulty, target in PER_SKILL_TARGETS.items()}
        formats = sorted({_format_kind(q) for q in pool})
        covered = pool and not any(missing.values())
        coverage[skill_id] = {
            "skill_id": skill_id,
            "label": label,
            "covered": bool(covered),
            "active_questions": len(pool),
            "counts": counts,
            "missing": missing,
            "formats": formats,
            "is_fundamental_topic": skill_id in FUNDAMENTAL_SKILL_IDS,
        }
    return coverage

def _external_retrieval(query: str, category_id: str | None = None) -> tuple[list[str], list[str]]:
    """Return IDs ordered by Meilisearch and Neo4j. Missing services are a normal fallback."""
    keyword_ids: list[str] = []
    graph_ids: list[str] = []
    meili_url, meili_key = os.getenv("MEILISEARCH_URL", "").rstrip("/"), os.getenv("MEILISEARCH_API_KEY", "")
    if meili_url:
        try:
            index = _meilisearch_index()
            params = {"limit": 80}
            if category_id:
                params["filter"] = f'category_id = "{category_id}"'
            result = index.search(query, params)
            keyword_ids = [str(x["id"]) for x in result.get("hits", []) if x.get("id")]
        except Exception as exc:
            log.warning("Meilisearch retrieval fallback: %s", type(exc).__name__)
    neo_uri, neo_user, neo_password = (os.getenv("NEO4J_URI", ""), os.getenv("NEO4J_USERNAME", "neo4j"), os.getenv("NEO4J_PASSWORD", ""))
    if neo_uri:
        try:
            driver = _neo4j_driver()
            records = driver.execute_query(
                "MATCH (s:Skill)-[:HAS_QUESTION]-(q:Question) "
                "WHERE toLower(s.name) CONTAINS toLower($query) "
                "   OR toLower(coalesce(s.label,'')) CONTAINS toLower($query) "
                "RETURN q.id AS id, 0 AS hops "
                "UNION "
                "MATCH p=(s:Skill)-[:RELATED_TO*0..2]-(t:Topic)-[:HAS_QUESTION]-(q:Question) "
                "WHERE toLower(s.name) CONTAINS toLower($query) "
                "   OR toLower(coalesce(s.label,'')) CONTAINS toLower($query) "
                "   OR toLower(t.name) CONTAINS toLower($query) "
                "RETURN q.id AS id, length(p) AS hops ORDER BY hops ASC LIMIT 80",
                query=query, database_=os.getenv("NEO4J_DATABASE", "neo4j")
            ).records
            graph_ids = [str(r["id"]) for r in records if r.get("id")]
        except Exception as exc:
            log.warning("Neo4j retrieval fallback: %s", type(exc).__name__)
    return keyword_ids, graph_ids

def index_question_bank(rows: Iterable[Any]) -> dict:
    """Rebuild the database knowledge graph and upsert into Meilisearch/Neo4j when configured."""
    rows = list(rows)
    db_graph = ensure_question_graph(rows, force=True)
    docs, graph_count = [], 0
    for row in rows:
        q = _record(row)
        if q.get("status") != "active":
            continue
        text = " ".join([str(q.get("question_text", "")), str(q.get("subcategory", "")), str(q.get("grading_rubric", ""))])
        topics = [name for name in FUNDAMENTAL_TARGETS if _topic_match(q, name)]
        skills = [sid for sid, aliases in SKILL_INDEX_ALIASES.items()
                  if any(re.search(r"(?<![a-z0-9])" + re.escape(alias.lower()) + r"(?![a-z0-9])", text.lower())
                         for alias in aliases)]
        docs.append({"id": str(q["id"]), "category_id": q.get("category_id", ""),
            "subcategory": q.get("subcategory", ""), "question_text": q.get("question_text", ""),
            "difficulty_level": _difficulty(q), "question_type": q.get("question_type", ""),
            "search_text": text, "topics": topics, "skills": skills, "status": "active",
            "version": int(q.get("version") or 1)})
    meili_result = "not_configured"
    meili_url, meili_key = os.getenv("MEILISEARCH_URL", "").rstrip("/"), os.getenv("MEILISEARCH_API_KEY", "")
    if meili_url:
        try:
            client = _meilisearch_client()
            index = _meilisearch_index()
            tasks = [
                index.update_filterable_attributes(["category_id", "difficulty_level", "topics", "skills", "status"]),
                index.add_documents(docs, primary_key="id"),
            ]
            for task in tasks:
                if getattr(task, "task_uid", None) is not None:
                    client.wait_for_task(task.task_uid, timeout_in_ms=120000, interval_in_ms=250)
            meili_result = "indexed"
        except Exception as exc:
            meili_result = "error:" + type(exc).__name__
            log.warning("Meilisearch indexing failed: %s", type(exc).__name__)
    neo_result = "not_configured"
    neo_uri = os.getenv("NEO4J_URI", "")
    if neo_uri:
        try:
            relation_map = {
                "python": ["Coding", "DSA"], "javascript": ["Coding", "DSA"],
                "java": ["Coding", "OOP"], "ai_ml": ["Coding", "DSA"],
                "sql": ["Database"], "networking": ["Networking"],
                "dsa": ["DSA"], "oop": ["OOP"], "git": ["Coding"], "docker": ["Coding"],
            }
            relations = [{"skill": skill, "topic": topic} for doc in docs
                         for skill in doc["skills"] for topic in relation_map.get(skill, [])]
            driver = _neo4j_driver()
            with driver.session(database=os.getenv("NEO4J_DATABASE", "neo4j")) as session:
                session.run(
                    "UNWIND $docs AS doc MERGE (q:Question {id:doc.id}) "
                    "SET q.text=doc.question_text, q.category_id=doc.category_id, "
                    "q.difficulty=doc.difficulty_level, q.status='active', q.version=doc.version",
                    docs=docs)
                session.run(
                    "UNWIND $docs AS doc MATCH (q:Question {id:doc.id}) "
                    "UNWIND doc.topics AS topic MERGE (t:Topic {name:topic}) MERGE (t)-[:HAS_QUESTION]->(q)",
                    docs=docs)
                session.run(
                    "UNWIND $docs AS doc MATCH (q:Question {id:doc.id}) "
                    "UNWIND doc.skills AS skill MERGE (s:Skill {name:skill}) MERGE (s)-[:HAS_QUESTION]->(q)",
                    docs=docs)
                session.run(
                    "UNWIND $skills AS item MATCH (s:Skill {name:item.id}) SET s.label=item.label",
                    skills=[{"id": sid, "label": SKILL_LABELS.get(sid, sid.replace("_", " "))}
                            for sid in SKILL_LABELS])
                if relations:
                    session.run(
                        "UNWIND $relations AS rel MERGE (s:Skill {name:rel.skill}) "
                        "MERGE (t:Topic {name:rel.topic}) MERGE (s)-[:RELATED_TO]->(t)",
                        relations=relations)
            neo_result = "indexed"
            graph_count = len(docs)
        except Exception as exc:
            neo_result = "error:" + type(exc).__name__
            log.warning("Neo4j indexing failed: %s", type(exc).__name__)
    result = {"active_questions": len(docs), "meilisearch": meili_result, "neo4j": neo_result,
              "graph_questions": graph_count, "graph_store": db_graph.get("graph_store", "not_available")}
    for key in ("graph_nodes", "graph_skill_edges", "graph_question_edges", "graph_documents"):
        if key in db_graph:
            result[key] = db_graph[key]
    return result

RRF_K = 60


def _rrf_order(*rankings: Iterable[str]) -> dict[str, float]:
    """Reciprocal Rank Fusion over any number of ranked id lists (k=60)."""
    scores: dict[str, float] = defaultdict(float)
    for ranking in rankings:
        for rank, qid in enumerate(ranking or [], 1):
            scores[qid] += 1 / (RRF_K + rank)
    return scores


# ------------------------------------------------------------------ database knowledge graph
#
# Tables (created lazily, idempotent):
#   kg_skill_nodes(skill_id PK, name, aliases JSON, category, kind)   kind: skill | topic
#   kg_skill_edges(src, dst, relation, weight)                         related | same_family |
#                                                                      prerequisite | unlocks |
#                                                                      assessed_in | covers
#   kg_question_skill(question_id, skill_id, weight, source)           subcategory | mention | topic
#   kg_question_docs(question_id PK, category_id, difficulty, search_text, search_tokens
#                    [, search_tsv tsvector GENERATED on PostgreSQL])
#   kg_meta(key PK, value)                                             bank fingerprint
#
# The graph is derived data: it is rebuilt from the approved question bank whenever
# the bank fingerprint changes, so it can be dropped at any time without data loss.

GRAPH_VERSION = "kg-v1"
GRAPH_MAX_DEPTH = 2
GRAPH_RESULT_LIMIT = 200
KEYWORD_MAX_TERMS = 24
_GRAPH_INSERT_CHUNK = 100

SKILL_CATEGORIES = {
    "sql": "data", "python": "programming_language", "statistics": "data",
    "visualization": "data", "excel": "data", "git": "tooling",
    "communication": "professional", "ai_ml": "ai", "javascript": "web",
    "java": "programming_language", "docker": "devops", "kubernetes": "devops",
    "aws": "cloud", "azure": "cloud", "gcp": "cloud", "mongodb": "database",
    "neo4j": "database", "meilisearch": "search", "linux": "systems",
    "networking": "fundamental", "dsa": "fundamental", "oop": "fundamental",
    "cpp": "programming_language", "csharp": "programming_language", "redis": "database",
    "html_css": "web", "os": "systems", "cicd": "devops", "iac": "devops",
    "observability": "devops",
}

# One graph node per fundamental section so fundamentals take part in graph expansion.
TOPIC_NODE_IDS = {topic: "topic:" + _norm(topic).replace(" ", "_") for topic in FUNDAMENTAL_TARGETS}

# Symmetric relations are stored in both directions.
_RELATED = [
    ("python", "ai_ml", 0.8), ("python", "statistics", 0.6), ("statistics", "ai_ml", 0.7),
    ("python", "visualization", 0.5), ("sql", "visualization", 0.6), ("excel", "visualization", 0.7),
    ("excel", "statistics", 0.5), ("sql", "python", 0.5), ("sql", "excel", 0.4),
    ("docker", "cicd", 0.6), ("kubernetes", "cicd", 0.5), ("kubernetes", "observability", 0.6),
    ("linux", "observability", 0.5), ("linux", "os", 0.7), ("networking", "linux", 0.5),
    ("os", "cpp", 0.5), ("iac", "aws", 0.6), ("iac", "azure", 0.6), ("iac", "gcp", 0.6),
    ("iac", "cicd", 0.5), ("docker", "aws", 0.4), ("kubernetes", "gcp", 0.4),
    ("javascript", "html_css", 0.8), ("sql", "mongodb", 0.4), ("sql", "redis", 0.3),
    ("ai_ml", "neo4j", 0.3), ("neo4j", "meilisearch", 0.4), ("ai_ml", "meilisearch", 0.3),
    ("java", "oop", 0.7), ("csharp", "oop", 0.7), ("cpp", "oop", 0.6), ("python", "oop", 0.5),
    ("dsa", "python", 0.5), ("dsa", "java", 0.5), ("dsa", "cpp", 0.6),
    ("communication", "visualization", 0.4), ("git", "linux", 0.3),
]
_SAME_FAMILY = [
    (("aws", "azure", "gcp"), 0.5),
    (("mongodb", "redis", "neo4j"), 0.4),
    (("python", "java", "cpp", "csharp", "javascript"), 0.3),
    (("docker", "kubernetes"), 0.6),
]
# (skill, prerequisite, weight): skill -> prerequisite is "prerequisite",
# prerequisite -> skill is the weaker "unlocks" edge.
_PREREQUISITES = [
    ("kubernetes", "docker", 0.8), ("docker", "linux", 0.6), ("cicd", "git", 0.7),
    ("ai_ml", "statistics", 0.7), ("ai_ml", "python", 0.8), ("javascript", "html_css", 0.6),
    ("visualization", "statistics", 0.4), ("iac", "linux", 0.4), ("observability", "linux", 0.4),
]
# (skill, fundamental topic, weight): skill -> topic "assessed_in", topic -> skill "covers".
_TOPIC_LINKS = [
    ("dsa", "DSA", 1.0), ("oop", "OOP", 1.0), ("networking", "Networking", 1.0),
    ("python", "Coding", 0.6), ("java", "Coding", 0.6), ("javascript", "Coding", 0.6),
    ("cpp", "Coding", 0.6), ("csharp", "Coding", 0.6),
    ("python", "DSA", 0.4), ("java", "DSA", 0.4), ("cpp", "DSA", 0.4),
    ("java", "OOP", 0.4), ("cpp", "OOP", 0.4), ("csharp", "OOP", 0.4), ("python", "OOP", 0.3),
    ("sql", "Database", 0.9), ("mongodb", "Database", 0.6), ("redis", "Database", 0.5),
    ("neo4j", "Database", 0.5), ("excel", "Database", 0.3),
    ("aws", "Networking", 0.4), ("azure", "Networking", 0.4), ("gcp", "Networking", 0.4),
    ("kubernetes", "Networking", 0.4), ("linux", "Networking", 0.4),
    ("communication", "Critical Thinking", 0.5), ("observability", "Critical Thinking", 0.4),
    ("statistics", "Critical Thinking", 0.3),
]


def skill_graph_nodes() -> list[dict]:
    """Every canonical taxonomy skill plus one node per fundamental topic."""
    nodes = [{"skill_id": sid, "name": SKILL_LABELS[sid], "aliases": SKILL_INDEX_ALIASES.get(sid, []),
              "category": SKILL_CATEGORIES.get(sid, "other"), "kind": "skill"}
             for sid in sorted(SKILL_LABELS)]
    nodes += [{"skill_id": node_id, "name": topic,
               "aliases": [_norm(t) for t in FUNDAMENTAL_CATEGORY_MAP[topic]["terms"]],
               "category": "fundamental", "kind": "topic"}
              for topic, node_id in TOPIC_NODE_IDS.items()]
    return nodes


def skill_graph_edges() -> list[tuple[str, str, str, float]]:
    """Weighted, directed (src, dst, relation, weight) edges; deterministic order."""
    edges: dict[tuple[str, str, str], float] = {}

    def add(src: str, dst: str, relation: str, weight: float) -> None:
        if src == dst:
            return
        key = (src, dst, relation)
        edges[key] = max(edges.get(key, 0.0), float(weight))

    for a, b, w in _RELATED:
        add(a, b, "related", w); add(b, a, "related", w)
    for family, w in _SAME_FAMILY:
        for a in family:
            for b in family:
                add(a, b, "same_family", w)
    for skill, prereq, w in _PREREQUISITES:
        add(skill, prereq, "prerequisite", w); add(prereq, skill, "unlocks", round(w * 0.5, 3))
    for skill, topic, w in _TOPIC_LINKS:
        add(skill, TOPIC_NODE_IDS[topic], "assessed_in", w); add(TOPIC_NODE_IDS[topic], skill, "covers", w)
    known = set(SKILL_LABELS) | set(TOPIC_NODE_IDS.values())
    return sorted((s, d, r, w) for (s, d, r), w in edges.items() if s in known and d in known)


def _alias_pattern(aliases: Iterable[str]) -> re.Pattern | None:
    parts = sorted({a.lower() for a in aliases if a and a.strip()}, key=len, reverse=True)
    if not parts:
        return None
    return re.compile(r"(?<![a-z0-9])(?:" + "|".join(re.escape(a) for a in parts) + r")(?![a-z0-9])")


_INDEX_PATTERNS = {sid: _alias_pattern(aliases) for sid, aliases in SKILL_INDEX_ALIASES.items()}
_SKILL_OBJECTS = {sid: CVSkill(skill_id=sid, label=label) for sid, label in SKILL_LABELS.items()}


def _kw_tokens(value: str) -> str:
    """Space-padded token string for portable LIKE '% term %' matching."""
    tokens = re.findall(r"[a-z0-9+#]+", (value or "").lower())
    return " " + " ".join(tokens) + " " if tokens else " "


def _kw_term(value: str) -> str:
    return _kw_tokens(value).strip()


def question_graph_records(bank: Iterable[dict]) -> tuple[list[tuple], list[tuple]]:
    """Derive (docs, question->skill edges) from validated active question records.

    Edge weights: dedicated subcategory/topic membership 1.0, an explicit alias
    mention in the prompt/subcategory/rubric 0.6. Answer keys are never indexed.
    """
    docs: list[tuple] = []
    edges: dict[tuple[str, str], tuple[float, str]] = {}

    def add(qid: str, node: str, weight: float, source: str) -> None:
        current = edges.get((qid, node))
        if current is None or weight > current[0]:
            edges[(qid, node)] = (weight, source)

    for q in bank:
        qid = str(q["id"])
        search_text = " ".join(str(q.get(k) or "") for k in ("question_text", "subcategory", "grading_rubric"))
        docs.append((qid, str(q.get("category_id") or ""), _difficulty(q), search_text[:8000],
                     _kw_tokens(search_text)[:8000]))
        for topic, node_id in TOPIC_NODE_IDS.items():
            if _topic_match(q, topic):
                add(qid, node_id, 1.0, "topic")
        for sid, skill in _SKILL_OBJECTS.items():
            if _skill_match(q, skill):
                add(qid, sid, 1.0, "subcategory")
        lower = search_text.lower()
        for sid, pattern in _INDEX_PATTERNS.items():
            if pattern is not None and pattern.search(lower):
                add(qid, sid, 0.6, "mention")
    edge_rows = sorted((qid, node, weight, source) for (qid, node), (weight, source) in edges.items())
    return docs, edge_rows


def bank_fingerprint(bank: Iterable[dict]) -> str:
    """Stable hash of the graph-relevant content of the active bank + graph version."""
    h = hashlib.sha256(GRAPH_VERSION.encode())
    h.update(json.dumps([[s, d, r, w] for s, d, r, w in skill_graph_edges()]).encode())
    h.update(json.dumps(sorted(SKILL_INDEX_ALIASES.items())).encode())
    for q in sorted(bank, key=lambda item: str(item["id"])):
        h.update(json.dumps([str(q["id"]), q.get("version"), q.get("category_id"), q.get("subcategory"),
                             q.get("question_type"), q.get("difficulty_level"), q.get("question_text"),
                             q.get("grading_rubric")], default=str).encode())
    return h.hexdigest()


def _active_bank(rows: Iterable[Any]) -> list[dict]:
    bank = []
    for row in rows:
        try:
            q = QuestionRecord.model_validate(_record(row))
        except (ValidationError, TypeError, ValueError):
            continue
        if q.status == "active" and q.question_text.strip():
            bank.append(q.model_dump())
    return bank


# -- dialect-aware SQL (pure functions, unit-tested for both engines) --------------

def graph_schema_sql(dialect: str) -> list[str]:
    real = "DOUBLE PRECISION"
    statements = [
        "CREATE TABLE IF NOT EXISTS kg_skill_nodes(skill_id TEXT PRIMARY KEY, name TEXT NOT NULL, "
        "aliases TEXT NOT NULL DEFAULT '[]', category TEXT NOT NULL DEFAULT 'other', kind TEXT NOT NULL DEFAULT 'skill')",
        f"CREATE TABLE IF NOT EXISTS kg_skill_edges(src TEXT NOT NULL, dst TEXT NOT NULL, relation TEXT NOT NULL, "
        f"weight {real} NOT NULL, PRIMARY KEY(src, dst, relation))",
        f"CREATE TABLE IF NOT EXISTS kg_question_skill(question_id TEXT NOT NULL, skill_id TEXT NOT NULL, "
        f"weight {real} NOT NULL, source TEXT NOT NULL, PRIMARY KEY(question_id, skill_id))",
        "CREATE TABLE IF NOT EXISTS kg_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    ]
    if dialect == "postgres":
        statements.append(
            "CREATE TABLE IF NOT EXISTS kg_question_docs(question_id TEXT PRIMARY KEY, category_id TEXT NOT NULL DEFAULT '', "
            "difficulty TEXT NOT NULL DEFAULT '', search_text TEXT NOT NULL DEFAULT '', search_tokens TEXT NOT NULL DEFAULT '', "
            "search_tsv tsvector GENERATED ALWAYS AS (to_tsvector('english', coalesce(search_text, ''))) STORED)")
        statements.append("CREATE INDEX IF NOT EXISTS idx_kg_question_docs_tsv ON kg_question_docs USING GIN(search_tsv)")
    else:
        statements.append(
            "CREATE TABLE IF NOT EXISTS kg_question_docs(question_id TEXT PRIMARY KEY, category_id TEXT NOT NULL DEFAULT '', "
            "difficulty TEXT NOT NULL DEFAULT '', search_text TEXT NOT NULL DEFAULT '', search_tokens TEXT NOT NULL DEFAULT '')")
    statements += [
        "CREATE INDEX IF NOT EXISTS idx_kg_skill_edges_src ON kg_skill_edges(src)",
        "CREATE INDEX IF NOT EXISTS idx_kg_question_skill_skill ON kg_question_skill(skill_id, question_id)",
    ]
    return statements


def graph_expansion_sql(seed_count: int) -> str:
    """Weighted recursive-CTE expansion (depth <= GRAPH_MAX_DEPTH) from seed skills to questions.

    Params: (skill_id, weight) * seed_count, max_depth, limit. Valid on SQLite and PostgreSQL.
    Each reached node keeps its strongest path weight; a question's score is the sum of
    reached-node weight x question-edge weight, ties broken by hops then question id.
    """
    if seed_count < 1:
        raise ValueError("graph expansion needs at least one seed")
    values = ", ".join(["(?, ?)"] * seed_count)
    return (
        "WITH RECURSIVE seeds(skill_id, weight) AS (VALUES " + values + "), "
        "walk(skill_id, depth, weight) AS ("
        " SELECT skill_id, 0, CAST(weight AS DOUBLE PRECISION) FROM seeds"
        " UNION ALL"
        " SELECT e.dst, w.depth + 1, CAST(w.weight * e.weight AS DOUBLE PRECISION)"
        " FROM walk w JOIN kg_skill_edges e ON e.src = w.skill_id"
        " WHERE w.depth < ?"
        "), "
        "reach(skill_id, weight, depth) AS ("
        " SELECT skill_id, MAX(weight), MIN(depth) FROM walk GROUP BY skill_id"
        ") "
        "SELECT qs.question_id AS question_id, SUM(r.weight * qs.weight) AS score, MIN(r.depth) AS hops "
        "FROM reach r JOIN kg_question_skill qs ON qs.skill_id = r.skill_id "
        "GROUP BY qs.question_id "
        "ORDER BY score DESC, hops ASC, question_id ASC "
        "LIMIT ?"
    )


def keyword_sql(dialect: str, term_count: int) -> str:
    """Keyword relevance. PostgreSQL: FTS (websearch_to_tsquery + ts_rank_cd); SQLite: token LIKE.

    Params: postgres -> (websearch query, limit); sqlite -> (pattern, weight) * term_count, limit.
    """
    if dialect == "postgres":
        return (
            "SELECT d.question_id AS question_id, ts_rank_cd(d.search_tsv, query) AS score "
            "FROM kg_question_docs d, websearch_to_tsquery('english', ?) AS query "
            "WHERE d.search_tsv @@ query "
            "ORDER BY score DESC, question_id ASC LIMIT ?"
        )
    if term_count < 1:
        raise ValueError("keyword search needs at least one term")
    score = " + ".join(["(CASE WHEN search_tokens LIKE ? THEN ? ELSE 0 END)"] * term_count)
    return (
        "SELECT question_id, score FROM (SELECT question_id, (" + score + ") AS score FROM kg_question_docs) s "
        "WHERE score > 0 ORDER BY score DESC, question_id ASC LIMIT ?"
    )


def websearch_query(terms: Iterable[str]) -> str:
    """OR-query for websearch_to_tsquery; multi-word terms become quoted phrases."""
    parts = []
    for term in terms:
        clean = _kw_term(term)
        if clean:
            parts.append(f'"{clean}"' if " " in clean else clean)
    return " or ".join(dict.fromkeys(parts))


def _weighted_terms(primary: Iterable[str], secondary: Iterable[str] = ()) -> list[tuple[str, float]]:
    terms: dict[str, float] = {}
    for weight, group in ((2.0, primary), (1.0, secondary)):
        for term in group:
            clean = _kw_term(term)
            if len(clean) >= 2 and clean not in terms:
                terms[clean] = weight
    return list(terms.items())[:KEYWORD_MAX_TERMS]


# -- database access through main's helpers --------------------------------------

_GRAPH_LOCK = threading.Lock()
_SCHEMA_READY: set[tuple] = set()
_FINGERPRINT_CACHE: dict[tuple, str] = {}
_DB_OVERRIDE: Any = None


def use_database(module: Any) -> None:
    """Point the graph at an object exposing main's helpers (allr/run/transaction/DATABASE_URL).

    Production never calls this: the running ``main`` module is discovered lazily.
    """
    global _DB_OVERRIDE
    _DB_OVERRIDE = module


def _db_module() -> Any:
    if os.getenv("GRAPHRAG_DB_GRAPH", "1").strip().lower() in {"0", "false", "off", "no"}:
        return None
    module = _DB_OVERRIDE or sys.modules.get("main")
    if module is None or not all(hasattr(module, name) for name in ("allr", "run", "transaction")):
        return None
    return module


def _dialect(module: Any) -> str:
    return "postgres" if str(getattr(module, "DATABASE_URL", "") or "").strip() else "sqlite"


def _db_key(module: Any) -> tuple:
    return (id(module), str(getattr(module, "DATABASE_URL", "") or ""), str(getattr(module, "DB_PATH", "") or ""))


def graph_dialect() -> str | None:
    module = _db_module()
    return _dialect(module) if module is not None else None


def _ensure_schema(module: Any) -> None:
    key = _db_key(module)
    if key in _SCHEMA_READY:
        return
    for statement in graph_schema_sql(_dialect(module)):
        module.run(statement)
    _SCHEMA_READY.add(key)


def _chunks(items: list, size: int = _GRAPH_INSERT_CHUNK):
    for start in range(0, len(items), size):
        yield items[start:start + size]


def _insert_many(conn: Any, head: str, tail: str, rows: list[tuple]) -> None:
    if not rows:
        return
    width = len(rows[0])
    placeholder = "(" + ", ".join(["?"] * width) + ")"
    for chunk in _chunks(rows):
        sql = head + " VALUES " + ", ".join([placeholder] * len(chunk)) + " " + tail
        conn.execute(sql, tuple(value for row in chunk for value in row))


def _write_graph(module: Any, bank: list[dict], fingerprint: str) -> dict:
    docs, question_edges = question_graph_records(bank)
    nodes = [(n["skill_id"], n["name"], json.dumps(n["aliases"]), n["category"], n["kind"]) for n in skill_graph_nodes()]
    edges = skill_graph_edges()
    with module.transaction() as conn:
        # Derived data: replace wholesale so removed/archived questions drop out.
        for table in ("kg_question_skill", "kg_question_docs", "kg_skill_edges", "kg_skill_nodes"):
            conn.execute(f"DELETE FROM {table}")
        _insert_many(conn, "INSERT INTO kg_skill_nodes(skill_id,name,aliases,category,kind)",
                     "ON CONFLICT(skill_id) DO UPDATE SET name=excluded.name, aliases=excluded.aliases, "
                     "category=excluded.category, kind=excluded.kind", nodes)
        _insert_many(conn, "INSERT INTO kg_skill_edges(src,dst,relation,weight)",
                     "ON CONFLICT(src,dst,relation) DO UPDATE SET weight=excluded.weight", edges)
        _insert_many(conn, "INSERT INTO kg_question_docs(question_id,category_id,difficulty,search_text,search_tokens)",
                     "ON CONFLICT(question_id) DO UPDATE SET category_id=excluded.category_id, "
                     "difficulty=excluded.difficulty, search_text=excluded.search_text, "
                     "search_tokens=excluded.search_tokens", docs)
        _insert_many(conn, "INSERT INTO kg_question_skill(question_id,skill_id,weight,source)",
                     "ON CONFLICT(question_id,skill_id) DO UPDATE SET weight=excluded.weight, source=excluded.source",
                     question_edges)
        _insert_many(conn, "INSERT INTO kg_meta(key,value)", "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                     [("fingerprint", fingerprint), ("built_at", str(round(time.time(), 3))),
                      ("version", GRAPH_VERSION)])
    return {"graph_nodes": len(nodes), "graph_skill_edges": len(edges),
            "graph_question_edges": len(question_edges), "graph_documents": len(docs)}


def ensure_question_graph(rows: Iterable[Any], *, force: bool = False) -> dict:
    """Make sure the database knowledge graph reflects ``rows`` (the active bank).

    Rebuilds only when the bank fingerprint changed (or ``force``). Never raises:
    any database problem is reported and retrieval falls back to the relational order.
    """
    return _ensure_graph(_active_bank(rows), force=force)


def _ensure_graph(bank: list[dict], *, force: bool = False) -> dict:
    module = _db_module()
    if module is None:
        return {"graph_store": "not_available", "rebuilt": False}
    store = f"{_dialect(module)}-graph"
    try:
        fingerprint = bank_fingerprint(bank)
        key = _db_key(module)
        if not force and _FINGERPRINT_CACHE.get(key) == fingerprint:
            return {"graph_store": store, "rebuilt": False, "fingerprint": fingerprint}
        with _GRAPH_LOCK:
            _ensure_schema(module)
            if not force:
                stored = module.allr("SELECT value FROM kg_meta WHERE key=?", ("fingerprint",))
                if stored and stored[0]["value"] == fingerprint:
                    _FINGERPRINT_CACHE[key] = fingerprint
                    return {"graph_store": store, "rebuilt": False, "fingerprint": fingerprint}
            counts = _write_graph(module, bank, fingerprint)
            _FINGERPRINT_CACHE[key] = fingerprint
        return {"graph_store": store, "rebuilt": True, "fingerprint": fingerprint, **counts}
    except Exception as exc:  # the graph is an accelerator, never a hard dependency
        log.warning("Database knowledge graph unavailable: %s", type(exc).__name__)
        _FINGERPRINT_CACHE.pop(_db_key(module), None)
        return {"graph_store": "error:" + type(exc).__name__, "rebuilt": False}


def graph_rank(seeds: dict[str, float], *, limit: int = GRAPH_RESULT_LIMIT) -> list[str]:
    """Question ids ranked by weighted graph expansion from ``seeds`` (skill/topic node -> weight)."""
    module = _db_module()
    clean = [(str(k), float(v)) for k, v in sorted(seeds.items()) if k and v and float(v) > 0]
    if module is None or not clean:
        return []
    params: list[Any] = [value for pair in clean for value in pair]
    params += [GRAPH_MAX_DEPTH, int(limit)]
    try:
        rows = module.allr(graph_expansion_sql(len(clean)), tuple(params))
    except Exception as exc:
        log.warning("Graph expansion fallback: %s", type(exc).__name__)
        return []
    return [str(row["question_id"]) for row in rows]


def keyword_rank(primary: Iterable[str], secondary: Iterable[str] = (), *, limit: int = GRAPH_RESULT_LIMIT) -> list[str]:
    """Question ids ranked by keyword relevance (FTS on PostgreSQL, token LIKE on SQLite)."""
    module = _db_module()
    terms = _weighted_terms(primary, secondary)
    if module is None or not terms:
        return []
    dialect = _dialect(module)
    try:
        if dialect == "postgres":
            query = websearch_query(term for term, _ in terms)
            if not query:
                return []
            rows = module.allr(keyword_sql(dialect, len(terms)), (query, int(limit)))
        else:
            params: list[Any] = []
            for term, weight in terms:
                params += [f"% {term} %", weight]
            params.append(int(limit))
            rows = module.allr(keyword_sql(dialect, len(terms)), tuple(params))
    except Exception as exc:
        log.warning("Keyword retrieval fallback: %s", type(exc).__name__)
        return []
    return [str(row["question_id"]) for row in rows]


def graph_rank_for_skills(skill_ids: Iterable[str], *, limit: int = GRAPH_RESULT_LIMIT) -> list[str]:
    """Convenience for other selectors: rank the bank for a set of canonical skill ids."""
    return graph_rank({sid: 1.0 for sid in skill_ids if sid in SKILL_LABELS or sid in TOPIC_NODE_IDS.values()},
                      limit=limit)

def _format_kind(q: dict) -> str:
    qtype = str(q.get("question_type", "")).lower()
    prompt = str(q.get("question_text", "")).lower()
    if "sql" in qtype:
        return "sql"
    if any(x in qtype for x in ("coding", "code", "programming")):
        return "coding"
    if "scenario" in qtype or "case study" in qtype or prompt.startswith(("scenario:", "you are ", "imagine ")):
        return "scenario"
    if any(x in qtype for x in ("explanation", "short answer", "descriptive", "essay")):
        return "explanation"
    return "mcq"

def _format_priority(fmt: str) -> int:
    """Rank formats so rarer deterministic kinds (coding/sql) win format-coverage ties."""
    if fmt in ("coding", "sql"):
        return 0
    if fmt in ("scenario", "explanation"):
        return 1
    return 2


class _SectionRetrieval:
    """Rankings for one assessment section, fused with RRF."""

    def __init__(self, rankings: dict[str, list[str]]):
        self.rankings = {name: ids for name, ids in rankings.items() if ids}
        self.scores = _rrf_order(*self.rankings.values())
        self._positions = {name: {qid: pos for pos, qid in enumerate(ids, 1)} for name, ids in self.rankings.items()}

    def _best(self, names: tuple[str, ...], qid: str) -> int | None:
        ranks = [self._positions[n][qid] for n in names if n in self._positions and qid in self._positions[n]]
        return min(ranks) if ranks else None

    def keyword_rank(self, qid: str) -> int | None:
        return self._best(("meilisearch", "db_keyword"), qid)

    def graph_rank(self, qid: str) -> int | None:
        return self._best(("neo4j", "db_graph"), qid)


def _section_retrieval(enabled: bool, db_graph: bool, *, query: str, seeds: dict[str, float],
                       primary_terms: Iterable[str], secondary_terms: Iterable[str]) -> _SectionRetrieval:
    if not enabled:
        return _SectionRetrieval({})
    meili_ids, neo_ids = _external_retrieval(query)
    rankings = {"meilisearch": meili_ids, "neo4j": neo_ids}
    if db_graph:
        rankings["db_keyword"] = keyword_rank(primary_terms, secondary_terms)
        rankings["db_graph"] = graph_rank(seeds)
    return _SectionRetrieval(rankings)


def _retrieval_providers(db_store: str | None) -> dict[str, str]:
    keyword, graph = [], []
    if os.getenv("MEILISEARCH_URL"):
        keyword.append("meilisearch")
    if os.getenv("NEO4J_URI"):
        graph.append("neo4j")
    if db_store in ("postgres-graph", "sqlite-graph"):
        dialect = db_store.split("-", 1)[0]
        keyword.append("postgres-fts" if dialect == "postgres" else "sqlite-keyword")
        graph.append(db_store)
    return {"keyword": "+".join(keyword) or "relational-fallback",
            "graph": "+".join(graph) or "relational-fallback"}


def _allocate(pool: list[dict], count: int, difficulty: str, used: set[str], external: dict[str, float],
              preferred_formats: set[str] | None = None) -> list[dict]:
    candidates = [q for q in pool if q["id"] not in used and _difficulty(q) == difficulty]
    preferred_formats = preferred_formats or set()
    candidates.sort(key=lambda q: (0 if _format_kind(q) in preferred_formats else 1,
                                   _format_priority(_format_kind(q)),
                                   -(external.get(q["id"], 0)), q["id"]))
    selected = candidates[:count]
    used.update(q["id"] for q in selected)
    return selected

def build_assessment(rows: Iterable[Any], cv_skills: list[CVSkill], *, retrieval: bool = True,
                     exclude_ids: Iterable[str] | None = None) -> dict:
    """Build the fixed fundamental section plus five questions per CV skill.

    The selector fails closed with detailed pool shortages; it never silently changes
    quotas or invents questions. All question IDs remain traceable to the source bank.

    ``exclude_ids`` is the retake filter: question IDs a candidate has already seen in a
    previous attempt are removed from every pool, so a retake serves fresh questions.
    """
    started = time.perf_counter()
    bank = _active_bank(rows)
    # The database knowledge graph is refreshed only when the bank changed; any
    # failure leaves retrieval on the deterministic relational order.
    db_store = _ensure_graph(bank).get("graph_store") if retrieval else None
    db_graph = db_store in ("postgres-graph", "sqlite-graph")
    cv_seed_ids = [s.skill_id for s in cv_skills if s.skill_id in SKILL_LABELS]
    cv_terms = [SKILL_LABELS[sid] for sid in cv_seed_ids]
    # Seed the used-set with previously-seen questions (retake filter) so they can
    # never be re-selected, while still acting as the within-assessment dedup set.
    excluded: set[str] = {str(x) for x in (exclude_ids or []) if x}
    used: set[str] = set(excluded)
    selected: list[dict] = []
    trace: list[RetrievalTrace] = []
    shortages: list[dict] = []
    fundamental_formats: set[str] = set()

    # One dual-retrieval pass per fundamental topic.
    for topic, target in FUNDAMENTAL_TARGETS.items():
        spec = FUNDAMENTAL_CATEGORY_MAP[topic]
        pool = [q for q in bank if _topic_match(q, topic)]
        # Personalised graph walk: the topic node plus the candidate's CV skills.
        section = _section_retrieval(
            retrieval, db_graph, query=topic,
            seeds={TOPIC_NODE_IDS[topic]: 1.0, **{sid: 0.5 for sid in cv_seed_ids}},
            primary_terms=[topic, *spec["terms"]], secondary_terms=cv_terms)
        external = section.scores
        for difficulty, count in FUNDAMENTAL_DIFFICULTY_MATRIX[topic].items():
            preferred = {"scenario", "explanation", "sql", "coding"} - fundamental_formats
            chosen = _allocate(pool, count, difficulty, used, external, preferred)
            for q in chosen:
                fundamental_formats.add(_format_kind(q))
                selected.append({**q, "assessment_section": "fundamental", "assessment_topic": topic,
                                 "assessment_topic_key": _norm(topic).replace(" ", "_"), "skill_id": None})
                trace.append(RetrievalTrace(question_id=q["id"], section="fundamental", topic=topic, difficulty=difficulty,
                    keyword_rank=section.keyword_rank(q["id"]), graph_rank=section.graph_rank(q["id"]),
                    fused_score=round(external.get(q["id"], 0.0), 6) or None,
                    selected_rank=len(selected), reasons=["approved_question_bank", "topic_match", "difficulty_quota"]))
            if len(chosen) < count:
                shortages.append({"section": "fundamental", "topic": topic, "difficulty": difficulty,
                                  "required": count, "available_selected": len(chosen)})
    # SQL is a CV-skill format (not a core fundamental), so it is preferred but not
    # hard-required; requiring it would exhaust the limited SQL pool across retakes.
    required_fundamental_formats = {"scenario", "explanation", "coding"}
    for missing_format in sorted(required_fundamental_formats - fundamental_formats):
        shortages.append({"section": "fundamental", "topic": "Question format mix", "difficulty": "Any",
                          "required": 1, "available_selected": 0, "format": missing_format})
    # CV skills are explicit mentions and should be confirmed by the candidate in the UI.
    # Skills without enough approved questions are reported instead of silently
    # dropped, so the candidate journey, admin coverage and company view agree on
    # exactly which skills can be verified today.
    cv_format_coverage = {}
    covered_skill_ids: list[str] = []
    uncovered_skills: list[dict] = []
    for skill in cv_skills:
        if skill.skill_id in FUNDAMENTAL_SKILL_IDS:
            uncovered_skills.append({
                "skill_id": skill.skill_id, "label": skill.label,
                "reason": "assessed_in_fundamental_section",
                "active_questions": 0, "missing": {}, "fatal": False,
            })
            continue
        pool = _skill_pool(bank, skill)
        remaining = [q for q in pool if q["id"] not in used]
        counts = {difficulty: sum(1 for q in remaining if _difficulty(q) == difficulty)
                  for difficulty in PER_SKILL_TARGETS}
        missing = {difficulty: max(0, target - counts[difficulty])
                   for difficulty, target in PER_SKILL_TARGETS.items()}
        if any(missing.values()):
            uncovered_skills.append({
                "skill_id": skill.skill_id, "label": skill.label,
                "reason": "question_bank_coverage",
                "active_questions": len(pool), "missing": missing, "fatal": False,
            })
            shortages.append({"section": "cv", "topic": skill.label, "difficulty": "Any",
                              "required": sum(PER_SKILL_TARGETS.values()),
                              "available_selected": len(remaining),
                              "reason": "question_bank_coverage", "missing": missing, "fatal": False})
            continue
        covered_skill_ids.append(skill.skill_id)
        cv_formats: set[str] = set()
        section = _section_retrieval(
            retrieval, db_graph, query=skill.label,
            seeds={skill.skill_id: 1.0, **{sid: 0.4 for sid in cv_seed_ids if sid != skill.skill_id}},
            primary_terms=[skill.label, *SKILL_INDEX_ALIASES.get(skill.skill_id, [])],
            secondary_terms=[t for t in cv_terms if t != skill.label])
        external = section.scores
        for difficulty, count in PER_SKILL_TARGETS.items():
            preferred = ({"coding", "sql"} if not ({"coding", "sql"} & cv_formats) else set()) | ({"scenario", "explanation"} if not ({"scenario", "explanation"} & cv_formats) else set())
            chosen = _allocate(pool, count, difficulty, used, external, preferred)
            for q in chosen:
                cv_formats.add(_format_kind(q))
                selected.append({**q, "assessment_section": "cv", "assessment_topic": skill.label,
                                 "assessment_topic_key": skill.skill_id, "skill_id": skill.skill_id})
                trace.append(RetrievalTrace(question_id=q["id"], section="cv", topic=skill.label, difficulty=difficulty,
                    keyword_rank=section.keyword_rank(q["id"]), graph_rank=section.graph_rank(q["id"]),
                    fused_score=round(external.get(q["id"], 0.0), 6) or None,
                    selected_rank=len(selected), reasons=["approved_question_bank", "explicit_cv_skill_match", "difficulty_quota"]))
            if len(chosen) < count:
                shortages.append({"section": "cv", "topic": skill.label, "difficulty": difficulty,
                                  "required": count, "available_selected": len(chosen)})
        cv_format_coverage[skill.skill_id] = sorted(cv_formats)
        # Format mix is a quality preference, not a correctness requirement. With a
        # 10-question-per-skill bank the retake (the second 5) cannot always include
        # every format, so it is reported rather than treated as a blocking shortage.
        if not ({"coding", "sql"} & cv_formats):
            shortages.append({"section": "cv", "topic": skill.label, "difficulty": "Any", "required": 1,
                              "available_selected": 0, "format": "coding_or_sql", "fatal": False})
        if not ({"scenario", "explanation"} & cv_formats):
            shortages.append({"section": "cv", "topic": skill.label, "difficulty": "Any", "required": 1,
                              "available_selected": 0, "format": "scenario_or_explanation", "fatal": False})
    elapsed_ms = round((time.perf_counter() - started) * 1000, 2)
    fundamental = [q for q in selected if q["assessment_section"] == "fundamental"]
    cv_questions = [q for q in selected if q["assessment_section"] == "cv"]
    total_seconds = sum(int(q.get("time_allocation") or 60) for q in selected)
    fatal_shortages = [s for s in shortages if s.get("fatal", True)]
    return {
        "status": "ready" if not fatal_shortages else "question_bank_incomplete",
        "fundamental": fundamental, "cv_based": cv_questions,
        "questions": selected, "total_questions": len(selected),
        "fundamental_count": len(fundamental), "cv_count": len(cv_questions),
        "estimated_duration_seconds": total_seconds,
        "estimated_duration_minutes": round(total_seconds / 60, 1),
        "difficulty_targets": DIFFICULTY_TARGETS,
        "fundamental_difficulty_matrix": FUNDAMENTAL_DIFFICULTY_MATRIX,
        "fundamental_targets": FUNDAMENTAL_TARGETS,
        "per_skill_targets": PER_SKILL_TARGETS,
        "skills": [s.model_dump() for s in cv_skills],
        "covered_skill_ids": covered_skill_ids,
        "uncovered_skills": uncovered_skills,
        "excluded_ids": sorted(excluded),
        "fundamental_formats": sorted(fundamental_formats), "cv_format_coverage": cv_format_coverage,
        "shortages": shortages, "retrieval_trace": [t.model_dump() for t in trace],
        "retrieval_ms": elapsed_ms,
        "retrieval_providers": _retrieval_providers(db_store) if retrieval else
            {"keyword": "disabled", "graph": "disabled"},
    }

def question_page(questions: list[dict], page: int, answers: dict | None = None) -> dict:
    """Public page of questions (allow-listed fields only; answer keys never included)."""
    questions = list(questions or [])
    total = len(questions)
    pages = [questions[i:i+QUESTION_PAGE_SIZE] for i in range(0, total, QUESTION_PAGE_SIZE)] or [[]]
    try:
        page = int(page)
    except (TypeError, ValueError):
        page = 0
    page = max(0, min(page, len(pages)-1))
    rows = []
    for offset, q in enumerate(pages[page]):
        item = {k: q.get(k) for k in ("id", "assessment_section", "assessment_topic", "skill_id",
            "question_type", "difficulty_level", "question_text", "options", "marks", "time_allocation")}
        item["question_number"] = page * QUESTION_PAGE_SIZE + offset + 1
        rows.append(item)
    return {"page": page, "page_size": QUESTION_PAGE_SIZE, "page_count": len(pages),
            "total_questions": total, "questions": rows,
            "answers": {q["id"]: (answers or {}).get(q["id"]) for q in pages[page]},
            "has_previous": page > 0, "has_next": page < len(pages)-1}
