"""AI interview calls fail over Groq -> DeepSeek (no real network calls)."""
import os
import sys
import tempfile

_TMP = tempfile.mkdtemp(prefix="sb_ai_failover_")
os.environ.setdefault("DB_PATH", os.path.join(_TMP, "test.db"))
os.environ.setdefault("PBKDF2_ITERATIONS", "1000")
os.environ["SEED_DEMO"] = "false"
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import pytest

import main  # noqa: F401  (initialises the app before the interview module)
import agent_llm
import ai_interview


class FakeResponse:
    def __init__(self, content):
        self._content = content

    def raise_for_status(self):
        return None

    def json(self):
        return {"choices": [{"message": {"content": self._content}}]}


@pytest.fixture
def providers(monkeypatch):
    monkeypatch.setenv("AI_PROVIDER", "groq")
    monkeypatch.setenv("AI_PROVIDER_FALLBACKS", "")  # DeepSeek is NOT listed here
    monkeypatch.setenv("GROQ_API_KEYS", "groq-key-1,groq-key-2,groq-key-3")
    monkeypatch.setenv("DEEPSEEK_API_KEY", "deepseek-key")
    calls = []

    def fake_post(provider, model, url, headers=None, payload=None, timeout=None, **kwargs):
        calls.append({"provider": provider, "key": headers["Authorization"], "timeout": timeout})
        if provider == "groq":
            raise RuntimeError("groq rate limited")
        return FakeResponse('{"ok": true}'), {}

    monkeypatch.setattr(agent_llm, "metered_post", fake_post)
    return calls


def test_interview_fails_over_from_groq_to_deepseek(providers):
    result = ai_interview._interview_llm("system", {"q": 1}, timeout=60)
    assert result["provider"] == "deepseek" and result["data"] == {"ok": True}
    # Two Groq keys are tried before DeepSeek, which is added because its key exists.
    assert [c["provider"] for c in providers] == ["groq", "groq", "deepseek"]
    assert providers[0]["key"] != providers[1]["key"]
    # DeepSeek gets a long enough attempt to write a full plan.
    assert providers[-1]["timeout"] > 20


def test_other_agent_features_keep_their_configured_chain(providers):
    with pytest.raises(agent_llm.AgentLLMUnavailable):
        agent_llm.complete_json("system", {"q": 1})
    assert [c["provider"] for c in providers] == ["groq"]


def test_planner_records_which_provider_wrote_the_questions(providers, monkeypatch):
    sections = {
        "job": [{"topic": "J", "question": f"Job question number {i}?"} for i in range(3)],
        "cv": [{"topic": "C", "question": f"CV question number {i}?"} for i in range(3)],
        "fundamental": [{"topic": "F", "question": f"Fundamental question number {i}?"} for i in range(3)],
        "critical": [{"topic": "X", "question": f"Critical question number {i}?"} for i in range(2)],
    }
    import json

    def fake_post(provider, model, url, headers=None, payload=None, timeout=None, **kwargs):
        if provider == "groq":
            raise RuntimeError("groq down")
        return FakeResponse(json.dumps(sections)), {}

    monkeypatch.setattr(agent_llm, "metered_post", fake_post)
    data = ai_interview._llm_json(ai_interview.PLAN_SYSTEM, {"x": 1}, timeout=60)
    assert data["_provider"] == "deepseek"
    assert len(ai_interview._valid_sections(data)["job"]) == 3
