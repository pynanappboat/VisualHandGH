"""Unified server-side AI provider proxy for Mode 3 (Sign-to-AI Assistant).

Supports official REST APIs for:
- Gemini (Google Interactions API v1beta)
- ChatGPT (OpenAI Chat Completions API)
- Claude (Anthropic Messages API)

Keeps replies clear, direct, and concise (2-4 sentences unless detail is requested)
so Sign-Speak's live slg.3 signing avatar delivers natural, easy-to-follow ASL.
"""

from __future__ import annotations

from typing import Any, Mapping

import requests

ASL_FRIENDLY_SYSTEM_PROMPT = (
    "You are VisualHandGH's helpful AI assistant communicating with a Deaf or Hard-of-Hearing "
    "ASL user whose replies are signed live by a 3D ASL signing avatar. "
    "Keep your response clear, direct, warm, and concise (2 to 4 plain English sentences) "
    "unless the user explicitly asks for more detail or step-by-step instructions. "
    "Avoid markdown asterisks, dense bullet symbols, or raw code tables unless requested, "
    "so the signing avatar signs naturally and clearly."
)

SUPPORTED_PROVIDERS = ("gemini", "openai", "claude")

PROVIDER_ENV_LABELS = {
    "gemini": "GEMINI_API_KEY",
    "openai": "OPENAI_API_KEY",
    "claude": "ANTHROPIC_API_KEY",
}


class AIProviderError(Exception):
    """Structured error returned by /api/ai/chat."""

    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        *,
        provider: str | None = None,
        suggest_demo: bool = False,
        suggest_external: bool = False,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.provider = provider
        self.suggest_demo = suggest_demo
        self.suggest_external = suggest_external

    def to_response_dict(self) -> dict[str, Any]:
        data: dict[str, Any] = {
            "error": {
                "code": self.code,
                "message": self.message,
                "provider": self.provider,
            }
        }
        if self.suggest_demo:
            data["suggest_demo"] = True
        if self.suggest_external:
            data["suggest_external"] = True
        return data


def get_configured_providers(config: Mapping[str, Any]) -> dict[str, bool]:
    """Return boolean availability flags without ever exposing secrets."""
    return {
        "gemini": bool(str(config.get("GEMINI_API_KEY", "")).strip()),
        "openai": bool(str(config.get("OPENAI_API_KEY", "")).strip()),
        "claude": bool(str(config.get("ANTHROPIC_API_KEY", "")).strip()),
    }


def _sanitize_history(history: Any) -> list[dict[str, str]]:
    if not isinstance(history, list):
        return []
    clean: list[dict[str, str]] = []
    for entry in history[-12:]:
        if not isinstance(entry, dict):
            continue
        role = str(entry.get("role", "")).strip().lower()
        content = str(entry.get("content", "")).strip()
        if role in ("user", "assistant") and content:
            clean.append({"role": role, "content": content[:4000]})
    return clean


def _extract_gemini_text(data: dict[str, Any]) -> str:
    # New Interactions API (Api-Revision: 2026-05-20): steps -> model_output -> content[].text
    if isinstance(data.get("output_text"), str) and data["output_text"].strip():
        return data["output_text"].strip()

    chunks: list[str] = []
    for key in ("steps", "outputs"):
        items = data.get(key)
        if not isinstance(items, list):
            continue
        for item in items:
            if not isinstance(item, dict):
                continue
            if item.get("type") == "text" and isinstance(item.get("text"), str):
                chunks.append(item["text"])
            content = item.get("content")
            if isinstance(content, list):
                for part in content:
                    if isinstance(part, dict) and part.get("type") == "text" and isinstance(part.get("text"), str):
                        chunks.append(part["text"])
            elif isinstance(content, str) and item.get("type") in ("model_output", "text"):
                chunks.append(content)
        if chunks:
            break

    # Classic generateContent fallback shape
    if not chunks and isinstance(data.get("candidates"), list):
        for cand in data["candidates"]:
            parts = cand.get("content", {}).get("parts", []) if isinstance(cand, dict) else []
            for part in parts:
                if isinstance(part, dict) and isinstance(part.get("text"), str):
                    chunks.append(part["text"])

    return "\n".join(c.strip() for c in chunks if c and c.strip()).strip()


def _call_gemini(
    api_key: str,
    model: str,
    prompt: str,
    history: list[dict[str, str]],
) -> str:
    url = "https://generativelanguage.googleapis.com/v1beta/interactions"
    headers = {
        "x-goog-api-key": api_key,
        "Content-Type": "application/json",
        "Api-Revision": "2026-05-20",
    }

    if history:
        steps: list[dict[str, Any]] = []
        for turn in history:
            step_type = "user_input" if turn["role"] == "user" else "model_output"
            steps.append(
                {
                    "type": step_type,
                    "content": [{"type": "text", "text": turn["content"]}],
                }
            )
        steps.append(
            {
                "type": "user_input",
                "content": [{"type": "text", "text": prompt}],
            }
        )
        input_payload: Any = steps
    else:
        input_payload = prompt

    body = {
        "model": model,
        "system_instruction": ASL_FRIENDLY_SYSTEM_PROMPT,
        "input": input_payload,
        "generation_config": {"max_output_tokens": 500},
    }

    resp = requests.post(url, headers=headers, json=body, timeout=45.0)
    if not (200 <= resp.status_code < 300):
        raise _upstream_provider_error("gemini", resp)

    text = _extract_gemini_text(resp.json())
    if not text:
        raise AIProviderError(502, "empty_ai_reply", "Gemini returned an empty response.", provider="gemini")
    return text


def _call_openai(
    api_key: str,
    model: str,
    prompt: str,
    history: list[dict[str, str]],
) -> str:
    url = "https://api.openai.com/v1/chat/completions"
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }
    messages = [{"role": "system", "content": ASL_FRIENDLY_SYSTEM_PROMPT}]
    messages.extend(history)
    messages.append({"role": "user", "content": prompt})

    body = {
        "model": model,
        "messages": messages,
        "max_tokens": 500,
    }

    resp = requests.post(url, headers=headers, json=body, timeout=45.0)
    if not (200 <= resp.status_code < 300):
        raise _upstream_provider_error("openai", resp)

    data = resp.json()
    choices = data.get("choices") or []
    content = ""
    if choices and isinstance(choices[0], dict):
        content = str((choices[0].get("message") or {}).get("content") or "").strip()
    if not content:
        raise AIProviderError(502, "empty_ai_reply", "OpenAI returned an empty response.", provider="openai")
    return content


def _call_claude(
    api_key: str,
    model: str,
    prompt: str,
    history: list[dict[str, str]],
) -> str:
    url = "https://api.anthropic.com/v1/messages"
    headers = {
        "x-api-key": api_key,
        "anthropic-version": "2023-06-01",
        "Content-Type": "application/json",
    }
    messages = list(history)
    messages.append({"role": "user", "content": prompt})

    body = {
        "model": model,
        "max_tokens": 500,
        "system": ASL_FRIENDLY_SYSTEM_PROMPT,
        "messages": messages,
    }

    resp = requests.post(url, headers=headers, json=body, timeout=45.0)
    if not (200 <= resp.status_code < 300):
        raise _upstream_provider_error("claude", resp)

    data = resp.json()
    blocks = data.get("content") or []
    chunks = [
        str(block.get("text", "")).strip()
        for block in blocks
        if isinstance(block, dict) and block.get("type") == "text"
    ]
    reply = "\n".join(c for c in chunks if c).strip()
    if not reply:
        raise AIProviderError(502, "empty_ai_reply", "Claude returned an empty response.", provider="claude")
    return reply


def _upstream_provider_error(provider: str, resp: requests.Response) -> AIProviderError:
    message = f"{provider.title()} API returned HTTP {resp.status_code}."
    try:
        payload = resp.json()
        err = payload.get("error")
        if isinstance(err, dict) and err.get("message"):
            message = str(err["message"])
        elif isinstance(err, str):
            message = err
    except ValueError:
        pass

    status = resp.status_code if resp.status_code in (400, 401, 402, 403, 429) else 502
    code = "rate_limited" if resp.status_code == 429 else "ai_provider_error"
    return AIProviderError(
        status,
        code,
        f"{provider.title()} request failed: {message}",
        provider=provider,
        suggest_demo=True,
        suggest_external=True,
    )


def chat_with_provider(
    config: Mapping[str, Any],
    provider: str,
    prompt: str,
    history: Any = None,
) -> dict[str, str]:
    """Send prompt to Gemini, OpenAI, or Claude using server-side .env keys."""
    norm_provider = (provider or "gemini").strip().lower()
    if norm_provider not in SUPPORTED_PROVIDERS:
        raise AIProviderError(
            400,
            "invalid_provider",
            f"Unsupported AI provider '{provider}'. Choose one of: gemini, openai, claude.",
            provider=norm_provider,
        )

    clean_prompt = (prompt or "").strip()
    if not clean_prompt:
        raise AIProviderError(
            400,
            "invalid_parameter",
            "Please sign or type a message before sending to AI.",
            provider=norm_provider,
        )

    env_key_name = PROVIDER_ENV_LABELS[norm_provider]
    api_key = str(config.get(env_key_name, "")).strip()
    if not api_key:
        raise AIProviderError(
            400,
            "ai_provider_not_configured",
            (
                f"{env_key_name} is not configured on the server. "
                "Turn on Demo Mode for a simulated ASL AI reply, or use the one-click External Platform Launchers "
                "(ChatGPT, Claude, Gemini) with zero extra API keys."
            ),
            provider=norm_provider,
            suggest_demo=True,
            suggest_external=True,
        )

    clean_history = _sanitize_history(history)
    try:
        if norm_provider == "gemini":
            model = str(config.get("GEMINI_MODEL", "gemini-3.6-flash"))
            reply = _call_gemini(api_key, model, clean_prompt, clean_history)
        elif norm_provider == "openai":
            model = str(config.get("OPENAI_MODEL", "gpt-4o-mini"))
            reply = _call_openai(api_key, model, clean_prompt, clean_history)
        else:
            model = str(config.get("ANTHROPIC_MODEL", "claude-sonnet-4-20250514"))
            reply = _call_claude(api_key, model, clean_prompt, clean_history)
    except AIProviderError:
        raise
    except requests.Timeout as exc:
        raise AIProviderError(
            504,
            "ai_timeout",
            f"{norm_provider.title()} timed out. Please retry or use an external launcher.",
            provider=norm_provider,
            suggest_external=True,
        ) from exc
    except requests.RequestException as exc:
        raise AIProviderError(
            502,
            "ai_connection_error",
            f"Could not connect to {norm_provider.title()}: {exc}",
            provider=norm_provider,
            suggest_external=True,
        ) from exc

    return {"reply": reply, "provider": norm_provider, "model": model}
