"""Frontend view routes for VisualHandGH."""

from __future__ import annotations

from flask import Blueprint, render_template

views_bp = Blueprint("views", __name__)

VALID_VIEWS = {
    "dashboard",
    "live-session",
    "asl-to-text",
    "text-to-avatar",
    "text-to-speech",
    "speech-to-text",
}


def _render_app(initial_view: str = "dashboard"):
    view = initial_view if initial_view in VALID_VIEWS else "dashboard"
    return render_template("index.html", initial_view=view)


@views_bp.get("/")
def index():
    return _render_app("dashboard")


@views_bp.get("/live")
def live_session():
    return _render_app("live-session")


@views_bp.get("/asl-to-text")
def asl_to_text():
    return _render_app("asl-to-text")


@views_bp.get("/text-to-avatar")
def text_to_avatar():
    return _render_app("text-to-avatar")


@views_bp.get("/text-to-speech")
def text_to_speech_view():
    return _render_app("text-to-speech")


@views_bp.get("/speech-to-text")
def speech_to_text_view():
    return _render_app("speech-to-text")
