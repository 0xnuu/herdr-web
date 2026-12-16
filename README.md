# Herdr Web

**A zero-install, mobile-first web workspace for [Herdr](https://github.com/herdr-dev/herdr) — control CLI AI coding agents (Codex, Claude Code, Grok, Kimi Code, OpenCode, Cursor), persistent background task queues, live terminals, and workstation files from any browser.**

English | [简体中文](./README.zh-CN.md)

[![CI](https://github.com/0xnuu/herdr-web/actions/workflows/ci.yml/badge.svg)](https://github.com/0xnuu/herdr-web/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](./LICENSE)

---

## Screenshots

### Desktop Workspace (Session Rail + Codex CLI + Live HUD + Queue)
![Herdr Web Desktop Workspace](./docs/screenshots/desktop-workspace.png)

### Mobile Browser (Agent Control & Remote Files)
<table>
  <tr>
    <td align="center" width="50%">
      <img src="./docs/screenshots/mobile-agent.png" alt="Mobile Codex Workspace" width="320" /><br />
      <sub><b>Mobile Agent Workspace</b> — Codex live transcript, CTX/Usage footer &amp; composer</sub>
    </td>
    <td align="center" width="50%">
      <img src="./docs/screenshots/mobile-files.png" alt="Mobile Remote File Manager" width="320" /><br />
      <sub><b>Remote File Manager</b> — Root-confined browse, edit, upload &amp; preview</sub>
    </td>
  </tr>
</table>

---

## Why Herdr Web?

Modern AI coding agents run locally in your terminal, which makes monitoring long tasks, approving prompts, queuing follow-up work, or inspecting generated files away from your desk painful — especially on mobile where VPNs often conflict with mesh-VPN clients.

**Herdr Web** wraps your local [Herdr](https://github.com/herdr-dev/herdr) named sessions behind a lightweight, authenticated HTTPS web interface:

- **Zero mobile app required** — Open in Safari, Chrome, or Add-to-Home-Screen PWA; works cleanly alongside mobile VPNs over standard HTTPS (LAN, reverse proxy, or Cloudflare Tunnel).
- **First-class multi-agent support** — Unified workspace cards, live transcripts, HUD status, slash-command completion, and native rewind/choice handling for **Codex CLI**, **Claude Code**, **Grok**, **Kimi Code**, **OpenCode**, and **Cursor**.
- **Server-side persistent task queue** — Queue ordered follow-up prompts in SQLite per agent pane. Tasks execute sequentially after your phone sleeps or the browser closes, advancing only on verified session completion and pausing safely on uncertain delivery.
- **Live raw terminal bridge (`/terminal-v2`)** — Jump directly into any agent pane via an authenticated `xterm.js` WebSocket bridge whenever interactive menus or raw terminal control are needed.
- **Built-in remote file manager** — Browse, edit, preview Markdown/images, and upload files strictly confined within `FILE_ROOT`.
- **Security-first defaults** — Mandatory Portal cookie authentication, exact same-origin enforcement on mutations and WebSockets, live session revalidation on open terminal streams, and DOMPurify-audited rendering.

---

## Architecture

```text
Browser (Desktop / iOS / Android)
  ├── /mini                    Responsive Agent Workspace, Queue & Files UI
  ├── /terminal-v2             Authenticated xterm.js Herdr Terminal Bridge
  ├── /ttyd/                   Optional host shell transport
  └── /files-api/*             FastAPI Backend (127.0.0.1:3002)
                                  ├── Herdr Runtime Client & Event Stream (SSE)
                                  ├── Agent Adapters (Codex, Claude, Grok, Kimi, OpenCode, Cursor)
                                  ├── Persistent SQLite Task Queue Scheduler
                                  └── Root-Confined File Manager API
```

For deeper architectural invariants, see [docs/architecture.md](./docs/architecture.md).

---

## Prerequisites

- **macOS or Linux** host running your CLI coding agents
- **Python 3.11+**
- **Node.js 20+** (for building and testing frontend assets)
- **[Herdr](https://github.com/herdr-dev/herdr)** (protocol 22) installed on the host
- **Nginx** (recommended for serving the built static assets + reverse-proxying `/files-api/` and WebSockets)

---

## Quick Start

### 1. Clone and install dependencies

```bash
git clone https://github.com/0xnuu/herdr-web.git
cd herdr-web
./scripts/setup.sh
```

`scripts/setup.sh` creates `file-server/.venv`, installs Python and Node dependencies, builds `terminal-web/dist/`, and creates a `.env` file from `.env.example` if one does not exist.

### 2. Configure `.env`

Edit `.env` and set at least:

```env
PORTAL_PASSWORD=your-strong-random-password
FILE_ROOT=~/workspace
HERDR_SESSION=remote-code
```

### 3. Start Herdr and the Herdr Web API

Start a dedicated named Herdr session for Herdr Web:

```bash
herdr --session remote-code server
```

In another terminal, start the backend API:

```bash
./scripts/start-dev.sh
```

On Linux, you can instead run both as user-level systemd services
(templates in `scripts/systemd/`, rendered with this checkout's path):

```bash
./scripts/install-systemd-services.sh --enable
loginctl enable-linger "$USER"   # keep the services running after logout
systemctl --user status herdr-server herdr-web-api
```

On macOS, `./scripts/install-herdr-service.sh` installs the equivalent
launchd service for the Herdr server.

### 4. Serve the Web UI with Nginx

Point `terminal-web/nginx.conf` (`$web_root`) to your built `terminal-web/dist/` directory (plus `portal-login.html`, `portal.html`, and `portal-assets/`), start Nginx, and open:

- Localhost / LAN: `http://127.0.0.1:3000/mini`
- Remote HTTPS access: put Nginx behind your own TLS reverse proxy or [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) (`cloudflared tunnel --url http://127.0.0.1:3000`).

---

## Key Capabilities

| Area | Details |
| :--- | :--- |
| **Agent Workspace** | Session directory, workspace cards, multi-tab panes, live working/idle/blocked state, and bounded transcript pagination. |
| **Codex & CLI Integration** | Exact native session identity binding (never guessing by directory recency), native rewind/undo workflows, and `@` / `/` / `$` composer completion. |
| **Background Queue** | Pane-scoped FIFO queue persisted in SQLite (`up to 100 items`, `64 KiB` each), supporting pause, resume, edit, and safe waiting-item reorder. |
| **Raw Terminal** | Dedicated ESM `xterm.js` bridge (`/terminal-v2`) with mobile touch controls and WebSocket session revalidation. |
| **Files Panel** | Browse, view, edit text/Markdown, preview images, and multi-file upload strictly inside `FILE_ROOT`. |

---

## Development & Verification

Herdr Web ships with comprehensive backend, frontend, build, and XSS-audit test suites:

```bash
# Python syntax compilation
file-server/.venv/bin/python -m py_compile $(find file-server -path 'file-server/.venv' -prune -o -type f -name '*.py' -print)

# Backend unit & contract tests
for test_file in scripts/test_*.py; do
  file-server/.venv/bin/python "$test_file"
done
file-server/.venv/bin/python -m unittest discover -s file-server/tests -p 'test_*.py'

# Frontend tests, innerHTML XSS audit, and production build
npm --prefix terminal-web test
npm --prefix terminal-web run audit
npm --prefix terminal-web run build
```

---

## Contributing & Security

- Contributions are welcome! See [CONTRIBUTING.md](./CONTRIBUTING.md) for guidelines.
- Found a security issue? Please follow [SECURITY.md](./SECURITY.md) instead of filing a public issue.

## License

Licensed under the [Apache License 2.0](./LICENSE). See [NOTICE](./NOTICE) for third-party attributions.
