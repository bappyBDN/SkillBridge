"""Production errors reported from Cloud Run on 12 December 2026.

* ValueError: profile schema: invalid languages list (CV upload returned 500)
* PoolTimeout / DatabaseBusy (503 database_busy)
"""
import ast
import glob
import os

from test_ent_helpers import client, headers, main, user

import ai_providers
import pdf as PDF

LONG_LANGUAGE_CV = "\n".join([
    "Galib Hasan",
    "Software Engineer",
    "Email: galib@example.com | Phone: +880 1712-345678",
    "SUMMARY",
    "Backend developer building Python and SQL services for logistics companies.",
    "SKILLS",
    "Python, SQL, Docker, FastAPI",
    "EXPERIENCE",
    "Software Engineer, Acme Logistics, 2021 - Present",
    "Built FastAPI services and PostgreSQL reporting.",
    "LANGUAGES",
    "Bangla (Native), English (Fluent), Hindi (Basic), Urdu, Arabic, French, German, Spanish",
    "Italian, Japanese, Korean, Chinese, Russian, Turkish, Persian, Malay, Thai, Nepali",
    "Tamil, Telugu, Punjabi, Gujarati, Marathi, Sinhala, Burmese, Dutch, Swedish, Greek",
    "Reading | Writing | Speaking | Listening | Presentation",
])


def _candidate():
    uid = user()
    assert client.post("/api/consent", headers=headers(uid), json={"lang": "en"}).status_code == 200
    return uid


def test_more_languages_than_the_limit_do_not_fail_the_profile_check():
    data = {**ai_providers.empty_profile(), "evidence": []}
    data["languages"] = [{"name": f"Language {i}", "proficiency": ""} for i in range(40)] + ["Bangla", None, 7]
    data["skills"] = ["Python", {"name": "SQL", "status": "verified", "unexpected": 1}, {"category": "Other"}]
    data["summary"] = "x" * 9000
    data["references"] = None
    profile = ai_providers.normalize_profile(data)["profile"]
    assert len(profile["languages"]) == 20
    assert [skill["name"] for skill in profile["skills"]] == ["Python", "SQL", ""]
    assert all(skill["status"] == "claimed" for skill in profile["skills"])
    assert len(profile["summary"]) == 3000 and profile["references"] == []


def test_offline_parser_keeps_real_languages_and_stops_at_the_limit():
    profile, _evidence = main.extract_profile_fields(LONG_LANGUAGE_CV)
    names = [item["name"] for item in profile["languages"]]
    assert 0 < len(names) <= 20
    assert names[:3] == ["Bangla", "English", "Hindi"]
    assert profile["languages"][0]["proficiency"] == "Native"
    assert len({name.lower() for name in names}) == len(names)


def test_cv_with_a_long_language_section_uploads(monkeypatch):
    def ai_unavailable(*args, **kwargs):
        raise ai_providers.AIExtractionError("offline")
    monkeypatch.setattr(ai_providers, "extract_cv_profile", ai_unavailable)
    uid = _candidate()
    response = client.post("/api/cv/profile-extract", headers=headers(uid),
                           files={"file": ("Galib_Resume.pdf", PDF.text_to_pdf(LONG_LANGUAGE_CV), "application/pdf")})
    assert response.status_code == 200, response.text
    assert len(response.json()["profile"]["languages"]) <= 20


def test_a_failing_offline_parser_does_not_fail_the_upload(monkeypatch):
    def broken(*args, **kwargs):
        raise ValueError("unexpected layout")
    monkeypatch.setattr(main, "extract_profile_fields", broken)
    ai_profile = {**ai_providers.empty_profile(), "headline": "Backend developer",
                  "skills": [{"name": "Python", "category": "Programming", "status": "claimed"}]}
    monkeypatch.setattr(ai_providers, "extract_cv_profile",
                        lambda *a, **k: {"profile": ai_profile, "evidence": [], "provider": "stub", "model": "stub"})
    uid = _candidate()
    response = client.post("/api/cv/profile-extract", headers=headers(uid),
                           files={"file": ("cv.pdf", PDF.text_to_pdf(LONG_LANGUAGE_CV), "application/pdf")})
    assert response.status_code == 200, response.text
    assert [skill["name"] for skill in response.json()["profile"]["skills"]] == ["Python"]

    # With the AI also unavailable the candidate gets a clear message, never a 500.
    monkeypatch.setattr(ai_providers, "extract_cv_profile",
                        lambda *a, **k: (_ for _ in ()).throw(ai_providers.AIExtractionError("offline")))
    other = _candidate()
    failed = client.post("/api/cv/profile-extract", headers=headers(other),
                         files={"file": ("cv.pdf", PDF.text_to_pdf(LONG_LANGUAGE_CV), "application/pdf")})
    assert failed.status_code == 422 and "create your profile manually" in failed.json()["detail"]


def test_database_busy_tells_the_client_when_to_retry():
    busy = main.DatabaseBusy()
    assert busy.status_code == 503 and busy.detail == "database_busy"
    assert busy.headers == {"Retry-After": "2"}


def test_pool_waits_long_enough_for_a_waking_database():
    assert main.PG_POOL_TIMEOUT_SECONDS >= 10 or os.getenv("PG_POOL_TIMEOUT_SECONDS")


def test_no_transaction_opens_a_second_connection():
    """Holding one pooled connection while asking for another can empty the
    pool under load (PoolTimeout). Inside ``with transaction()`` use ``conn``."""
    acquire = {"one", "allr", "run", "db"}
    found = []
    backend = os.path.join(os.path.dirname(__file__), "..")
    for path in glob.glob(os.path.join(backend, "*.py")):
        tree = ast.parse(open(path, encoding="utf-8").read())
        for node in ast.walk(tree):
            if not (isinstance(node, ast.With) and "transaction(" in ast.unparse(node.items[0].context_expr)):
                continue
            for call in ast.walk(node):
                if isinstance(call, ast.Call):
                    func = call.func
                    name = func.attr if isinstance(func, ast.Attribute) else getattr(func, "id", "")
                    if name in acquire:
                        found.append(f"{os.path.basename(path)}:{call.lineno}")
                    if name == "review_state" and not call.keywords:
                        found.append(f"{os.path.basename(path)}:{call.lineno} review_state without rows")
    assert found == []
