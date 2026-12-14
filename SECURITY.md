# Security Policy

## Security Model

Remote Code provides authenticated remote access to local AI coding agents, a terminal bridge, and a file manager scoped to `FILE_ROOT`. Because it exposes powerful workstation capabilities, please keep the following invariants in mind:

- **Authentication is mandatory**: All workspace, runtime, terminal WebSocket, and file APIs require a valid Portal session cookie. Environment bypass flags are intentionally inert.
- **Same-origin enforcement**: Authenticated write endpoints and WebSocket terminal upgrades enforce exact Origin validation and revalidate session state while connected.
- **File root confinement**: File browsing, reading, uploading, and deletion are confined strictly within `FILE_ROOT` with symlink/traversal checks.
- **No secrets in repository**: Passwords, session secrets, API keys, and reverse-proxy credentials must be supplied via local environment variables (`.env`) and never committed.

## Reporting a Vulnerability

If you discover a security vulnerability, please **do not** open a public GitHub issue.

Instead, report it privately via **GitHub Security Advisories** ("Report a vulnerability" under the Security tab of this repository). Please include:

1. A clear description of the issue and affected endpoint or component.
2. Minimal reproduction steps or proof-of-concept.
3. Expected impact and any suggested remediation.

We aim to acknowledge reports within 72 hours and coordinate a fix before public disclosure.
