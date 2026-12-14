"""Request-local proof reuse for read-only HTTP observations, never writes."""
from contextlib import contextmanager
from contextvars import ContextVar
from time import monotonic

_CURRENT = ContextVar("herdr_read_observation", default=None)


@contextmanager
def read_observation():
    token = _CURRENT.set((monotonic(), {}))
    try:
        yield
    finally:
        _CURRENT.reset(token)


def observation_cache(runtime):
    scope = _CURRENT.get()
    if scope is None or monotonic() - scope[0] > 5:
        return None
    try:
        stat = runtime.client.socket_path.stat()
    except OSError:
        return None
    # Restart/replacement of a named-session socket invalidates its proof and
    # dispatch hints. Each HTTP request owns its own short-lived dictionary.
    key = (id(runtime), stat.st_dev, stat.st_ino, stat.st_ctime_ns)
    return scope[1].setdefault(key, {})
