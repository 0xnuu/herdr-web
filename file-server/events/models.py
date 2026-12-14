"""Event type constants kept separate from Command Center task events."""

RUNTIME_EVENT_TYPES = frozenset({
    "runtime.connected",
    "runtime.disconnected",
    "runtime.degraded",
    "runtime.snapshot_invalidated",
    "workspace.reordered",
    "pane.created",
    "pane.updated",
    "pane.closed",
    "pane.output_changed",
    "agent.detected",
    "agent.status_changed",
    "transcript.changed",
    "layout.updated",
})

__all__ = ["RUNTIME_EVENT_TYPES"]
