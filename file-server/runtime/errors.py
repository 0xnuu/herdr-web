"""Errors shared by terminal runtime implementations."""

from __future__ import annotations

from core.errors import ApplicationError


class TerminalRuntimeError(ApplicationError):
    """Base class for terminal runtime failures."""

    code = "runtime_error"

    def __init__(self, message: str = "", *, code: str | None = None) -> None:
        super().__init__(message or self.code)
        self.code = str(code or self.code)


class RuntimeUnavailableError(TerminalRuntimeError):
    """The selected runtime cannot currently accept commands."""

    code = "runtime_unavailable"


class HerdrProtocolError(RuntimeUnavailableError):
    """The server response does not match the pinned Herdr protocol."""

    code = "herdr_protocol_error"


class HerdrRequestTimeoutError(RuntimeUnavailableError):
    """A Herdr request exceeded the bounded client timeout."""

    code = "herdr_request_timeout"
