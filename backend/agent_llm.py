"""Redacted JSON LLM helper for the additive agent features.

Reuses the provider configuration in ``ai_providers.py`` without changing it.
Every payload is PII-redacted before it leaves the process. Complex tasks try
DeepSeek first; simpler tasks keep the configured order. A small spend ledger
(``ai_routing``) prevents a small budget from being overrun. Nothing here grades,
writes or publishes anything.
"""
import json
import time
from urllib.parse import quote

import httpx

import ai_routing
import engine as E
from ai_providers import (
    PROVIDERS,
    AIBudgetExceeded,
    _provider_order,
    get_provider_keys,
    get_provider_model,
    metered_post,
    parse_json_response,
)


class AgentLLMUnavailable(RuntimeError):
    """No configured provider produced a usable response."""


def _redact(payload):
    text = payload if isinstance(payload, str) else json.dumps(payload, ensure_ascii=False)
    clean, _ = E.redact(text, assume_first_line_name=False)
    return clean


def _tokens(text: str) -> int:
    return max(1, len(text or "") // 4)


def complete_json(
    system: str,
    payload,
    *,
    max_tokens: int = 1500,
    timeout_seconds: int = 25,
    complexity: str = "simple",
    attempt_timeout: float = 20,
    keys_per_provider: int = 1,
    extra_fallbacks: tuple = (),
) -> dict:
    """Call the provider chain and return parsed JSON.

    Returns ``{"provider", "model", "data", "usage"}``. Raises
    ``AgentLLMUnavailable`` when no provider is configured, every attempt fails,
    or the spend budget is exhausted.

    ``attempt_timeout`` caps one HTTP attempt, ``keys_per_provider`` lets a
    provider with several keys (e.g. a rate-limited Groq key) try the next one,
    and ``extra_fallbacks`` appends providers that have a key configured even
    when AI_PROVIDER_FALLBACKS does not list them.
    """
    safe_user = _redact(payload)
    tokens_in = _tokens(system) + _tokens(safe_user)
    deadline = time.monotonic() + max(1, timeout_seconds)
    try:
        order = ai_routing.order_for(complexity)
    except Exception:
        try:
            order = _provider_order()
        except Exception as exc:
            raise AgentLLMUnavailable("AI provider configuration is invalid.") from exc
    for provider in extra_fallbacks:
        if provider in PROVIDERS and provider not in order and get_provider_keys(provider):
            order = list(order) + [provider]

    budget_skipped = False
    for provider in order:
        for api_key in get_provider_keys(provider)[:max(1, int(keys_per_provider))]:
            remaining = deadline - time.monotonic()
            if remaining < 1:
                break
            model = get_provider_model(provider)
            try:
                if provider == "gemini":
                    url = (
                        "https://generativelanguage.googleapis.com/v1beta/models/"
                        + quote(model, safe="")
                        + ":generateContent"
                    )
                    headers = {"x-goog-api-key": api_key}
                    body = {
                        "systemInstruction": {"parts": [{"text": system}]},
                        "contents": [{"role": "user", "parts": [{"text": safe_user}]}],
                        "generationConfig": {
                            "responseMimeType": "application/json",
                            "temperature": 0,
                            "maxOutputTokens": max_tokens,
                        },
                    }
                else:
                    url = PROVIDERS[provider]["base_url"].rstrip("/") + "/chat/completions"
                    headers = {"Authorization": "Bearer " + api_key}
                    body = {
                        "model": model,
                        "temperature": 0,
                        "max_tokens": max_tokens,
                        "response_format": {"type": "json_object"},
                        "messages": [
                            {"role": "system", "content": system},
                            {"role": "user", "content": safe_user},
                        ],
                    }
                # Reserve -> call -> settle (usage recorded before parsing).
                response, usage = metered_post(
                    provider, model, url, headers=headers, payload=body,
                    timeout=min(float(attempt_timeout), remaining), purpose="agent_" + str(complexity)[:20],
                    max_tokens_out=max_tokens,
                )
                response.raise_for_status()
                raw = response.json()
                text = (
                    raw["candidates"][0]["content"]["parts"][0]["text"]
                    if provider == "gemini"
                    else raw["choices"][0]["message"]["content"]
                )
                data = parse_json_response(text)
                return {
                    "provider": provider,
                    "model": model,
                    "data": data,
                    "usage": usage,
                }
            except AIBudgetExceeded:
                budget_skipped = True
                continue
            except Exception:
                # Never log or return provider error bodies or the payload.
                continue
    if budget_skipped:
        raise AgentLLMUnavailable("AI budget exhausted for this window.")
    raise AgentLLMUnavailable("No configured AI provider produced a response.")
