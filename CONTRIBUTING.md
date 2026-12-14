# Contributing to Remote Code

Thank you for your interest in contributing to Remote Code!

## Project Layout

- `file-server/` — Modular FastAPI backend (`routers/`, `services/`, `runtime/`, `agent_backends/`, `events/`, `storage/`).
- `terminal-web/` — Classic responsive Workspace UI (`mini-*.js`, `mini.html`, `mini.css`), ESM terminal bridge (`src/runtime/terminal-bridge.js`), Nginx reference config, and frontend tests.
- `scripts/` — Backend contract/security tests, smoke checks, and local setup helpers.
- `native/` — Optional macOS pasteboard helper (`TerminalPasteboard.swift`).
- `docs/` — Architecture notes and pinned Herdr protocol schemas.

## Local Development Setup

```bash
./scripts/setup.sh
```

Or manually:

```bash
python3 -m venv file-server/.venv
file-server/.venv/bin/pip install -r file-server/requirements.txt
npm --prefix terminal-web ci --ignore-scripts
```

## Running Verification Checks

Before opening a pull request, please run the full test and build matrix:

```bash
# Python syntax check
file-server/.venv/bin/python -m py_compile $(find file-server -path 'file-server/.venv' -prune -o -type f -name '*.py' -print)

# Backend tests
for test_file in scripts/test_*.py; do
  file-server/.venv/bin/python "$test_file"
done
file-server/.venv/bin/python -m unittest discover -s file-server/tests -p 'test_*.py'

# Frontend tests, XSS audit, and production build
npm --prefix terminal-web test
npm --prefix terminal-web run audit
npm --prefix terminal-web run build
```

## Coding Guidelines

- Keep backend routers thin; place orchestration and invariants in `services/` and `runtime/`.
- Keep the frontend framework-free (plain classic JS for Mini, native ESM for `terminal-v2`) and sanitize all untrusted HTML with DOMPurify.
- Every bug fix should include a focused regression test that fails before the fix and passes after.
- Never commit secrets, personal domains, local IPs, or machine-specific paths.
- Use clear, scoped Conventional Commit subjects (e.g., `fix(queue): ...`, `feat(codex): ...`, `docs: ...`).
