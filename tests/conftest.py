"""Shared pytest fixtures for VisualHandGH."""

from __future__ import annotations

import pytest

from app import create_app
from app.services.sign_speak import clear_options_cache


@pytest.fixture(autouse=True)
def reset_catalog_cache():
    clear_options_cache()
    yield
    clear_options_cache()


@pytest.fixture()
def app():
    application = create_app(
        {
            "TESTING": True,
            "SIGN_SPEAK_SECRET_KEY": "s8k_sk_test_secret_never_leak",
            "SIGN_SPEAK_FILE_POLL_DELAYS": (0.0, 0.0),
            "KHAYA_API_KEY": "test-khaya-key-secret",
            "KHAYA_BASE_URL": "https://api.khaya.ai",
            "GEMINI_API_KEY": "test-gemini-key-secret",
            "OPENAI_API_KEY": "test-openai-key-secret",
            "ANTHROPIC_API_KEY": "test-anthropic-key-secret",
        }
    )
    return application


@pytest.fixture()
def client(app):
    return app.test_client()


@pytest.fixture()
def unconfigured_client():
    application = create_app(
        {
            "TESTING": True,
            "SIGN_SPEAK_SECRET_KEY": "",
            "SIGN_SPEAK_FILE_POLL_DELAYS": (0.0,),
            "KHAYA_API_KEY": "",
            "GEMINI_API_KEY": "",
            "OPENAI_API_KEY": "",
            "ANTHROPIC_API_KEY": "",
        }
    )
    return application.test_client()
