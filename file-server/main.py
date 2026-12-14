"""Stable uvicorn entry point for the modular Herdr-only application."""

from application import create_app


app = create_app()


__all__ = ["app"]
