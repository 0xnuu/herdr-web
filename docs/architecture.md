# Architecture & Invariants

## Overview

Remote Code separates concerns across three thin layers:

1. **Reverse Proxy (`terminal-web/nginx.conf`)**
   - Serves immutable content-hashed frontend assets and applies strict CSP / `X-Content-Type-Options` headers.
   - Enforces authentication via `auth_request /portal-auth/check` and rate-limits login endpoints.
   - Proxies REST APIs (`/files-api/*`), Server-Sent Events (`/files-api/term/runtime/events`), and WebSocket streams (`/files-api/term/runtime/terminal/*`).

2. **FastAPI Control Plane (`file-server/`)**
   - `routers/` — HTTP and WebSocket surface (`auth`, `runtime`, `agents`, `queue`, `files`, `terminal_bridge`, `usage`, `system`, `prompt_artifacts`, `logs`, `command`, `assistant`, `proxy`).
   - `runtime/` — Pinned Herdr IPC client (`herdr_client.py`), schema validation (`herdr_schema.py`), multi-session pool (`herdr_session_pool.py`), and event supervisor (`herdr_event_supervisor.py`).
   - `agent_backends/` — Exact-session adapters for Codex, Claude Code, Grok, Kimi Code, OpenCode, Cursor, and AGY.
   - `services/` — Authentication (`auth.py`), persistent FIFO queue scheduler (`herdr_queue.py`), submission & completion verification, and terminal bridge lifecycle management.
   - `storage/` — SQLite queue persistence (`queue_store.py`) and local target/event stores.

3. **Framework-Free Web Client (`terminal-web/`)**
   - Classic responsive Mini shell (`mini.html`, `mini.css`, `mini-*.js`) built into individually minified content-hashed assets via `build.mjs`.
   - Native ESM raw terminal bridge (`src/runtime/terminal-bridge.js`) bundled with `esbuild` and rendered with `xterm.js`.

## Core Safety Invariants

- **Exact Session Identity**: Agent adapters bind to exact native session IDs reported by Herdr/CLI hooks and never guess sessions from directory recency or pane labels.
- **Durable Queue Execution**: Simple queue mode preserves prompt text verbatim, advances only on verified durable completion, and pauses without automatic replay on uncertain delivery.
- **Strict Auth & Origin Boundaries**: Every non-public route requires a valid Portal session cookie; state-changing browser requests enforce same-origin validation; WebSocket terminal sessions revalidate authorization continuously.
- **Herdr Process Boundary**: Remote Code interacts with Herdr strictly over its CLI and Unix domain socket protocol, validated against pinned schemas under `docs/vendor/herdr/`.
