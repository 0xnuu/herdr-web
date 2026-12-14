"""Application-layer errors that are safe to translate at HTTP boundaries."""

from __future__ import annotations


class ApplicationError(RuntimeError):
    code = "application_error"

    def __init__(self, message: str, *, code: str | None = None) -> None:
        super().__init__(message)
        self.code = code or self.code


class ResourceNotFoundError(ApplicationError):
    code = "resource_not_found"


class CapabilityUnavailableError(ApplicationError):
    code = "capability_unavailable"


class InvalidRuntimeTargetError(ApplicationError):
    code = "invalid_runtime_target"
