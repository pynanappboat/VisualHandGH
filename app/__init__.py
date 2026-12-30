"""VisualHandGH Flask Application Factory."""

from __future__ import annotations

import os
from typing import Any

from dotenv import load_dotenv
from flask import Flask, jsonify, request
from werkzeug.middleware.proxy_fix import ProxyFix


def create_app(test_config: dict[str, Any] | None = None) -> Flask:
    """Create and configure the VisualHandGH Flask application."""
    load_dotenv()

    app = Flask(
        __name__,
        template_folder="templates",
        static_folder="static",
    )

    app.config.from_mapping(
        SECRET_KEY=os.getenv("FLASK_SECRET_KEY", "visualhandgh-dev-secret-change-me"),
        SIGN_SPEAK_SECRET_KEY=os.getenv("SIGN_SPEAK_SECRET_KEY", "").strip(),
        SIGN_SPEAK_BASE_URL=os.getenv("SIGN_SPEAK_BASE_URL", "https://api.sign-speak.com/v1").rstrip("/"),
        SIGN_SPEAK_OPTIONS_CACHE_TTL=int(os.getenv("SIGN_SPEAK_OPTIONS_CACHE_TTL", "300")),
        SIGN_SPEAK_FILE_POLL_DELAYS=(0.5, 1.0, 1.5, 2.0, 2.0, 2.0, 2.0, 2.0),
        KHAYA_API_KEY=os.getenv("KHAYA_API_KEY", "").strip(),
        KHAYA_BASE_URL=os.getenv("KHAYA_BASE_URL", "").strip() or "https://api.khaya.ai",
        GEMINI_API_KEY=os.getenv("GEMINI_API_KEY", "").strip(),
        OPENAI_API_KEY=os.getenv("OPENAI_API_KEY", "").strip(),
        ANTHROPIC_API_KEY=os.getenv("ANTHROPIC_API_KEY", "").strip(),
        GEMINI_MODEL=os.getenv("GEMINI_MODEL", "gemini-3.6-flash").strip() or "gemini-3.6-flash",
        OPENAI_MODEL=os.getenv("OPENAI_MODEL", "gpt-4o-mini").strip() or "gpt-4o-mini",
        ANTHROPIC_MODEL=os.getenv("ANTHROPIC_MODEL", "claude-sonnet-4-20250514").strip()
        or "claude-sonnet-4-20250514",
        MAX_CONTENT_LENGTH=100 * 1024 * 1024,  # 100 MB upload guard
        # Conversations on two devices (services/rooms.py)
        ROOM_IDLE_SECONDS=2 * 60 * 60,
        ROOM_STREAM_SECONDS=25,
        ROOM_PING_SECONDS=5,
        ROOM_MAX_STREAMS=4,  # half of the 8 threads in the Procfile
    )

    if test_config:
        app.config.update(test_config)

    # Render / Railway HTTPS reverse-proxy awareness
    app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1, x_prefix=1)  # type: ignore[method-assign]

    from app.routes.api import api_bp
    from app.routes.khaya import khaya_bp
    from app.routes.rooms import rooms_bp
    from app.routes.views import views_bp
    from app.services.rooms import RoomStore

    app.extensions["rooms"] = RoomStore(
        idle_seconds=app.config["ROOM_IDLE_SECONDS"], max_streams=app.config["ROOM_MAX_STREAMS"]
    )
    app.register_blueprint(views_bp)
    app.register_blueprint(api_bp, url_prefix="/api")
    app.register_blueprint(khaya_bp, url_prefix="/api/khaya")
    app.register_blueprint(rooms_bp)

    @app.errorhandler(413)
    def handle_payload_too_large(_err: Any):
        if request.path.startswith("/api/"):
            return (
                jsonify(
                    {
                        "error": {
                            "type": "invalid_request_error",
                            "code": "payload_too_large",
                            "message": "Uploaded file exceeds the 100 MB proxy limit. Please upload a shorter clip.",
                        }
                    }
                ),
                413,
            )
        return "File too large (maximum 100 MB).", 413

    @app.errorhandler(404)
    def handle_not_found(_err: Any):
        if request.path.startswith("/api/"):
            return (
                jsonify(
                    {
                        "error": {
                            "type": "not_found_error",
                            "code": "not_found",
                            "message": "The requested API endpoint does not exist.",
                        }
                    }
                ),
                404,
            )
        return "Page not found.", 404

    return app
