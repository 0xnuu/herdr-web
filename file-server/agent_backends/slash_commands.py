"""Slash / skill command catalogs for supported agent CLIs.

Mirrors the classic Mini `/term/{backend}/commands` behavior used by the
web composer autocomplete popup (``/`` and Codex ``$`` skills).
"""

from __future__ import annotations

import json
import os
from pathlib import Path

CLAUDE_BUILTIN_COMMANDS = [
    ("/help", "显示帮助信息", "builtin"),
    ("/clear", "清屏并清除当前会话上下文", "builtin"),
    ("/compact", "压缩上下文释放空间", "builtin"),
    ("/cost", "查看用量与费用", "builtin"),
    ("/init", "在当前目录初始化 CLAUDE.md", "builtin"),
    ("/login", "登录 Claude 账号", "builtin"),
    ("/logout", "登出当前账号", "builtin"),
    ("/model", "切换/查询当前模型", "builtin"),
    ("/status", "查看 session 状态", "builtin"),
    ("/memory", "查看/编辑全局或项目 memory", "builtin"),
    ("/quit", "退出 Claude Code", "builtin"),
    ("/resume", "打开 session 选择器", "builtin"),
    ("/permissions", "管理权限", "builtin"),
    ("/agents", "管理子 agent", "builtin"),
    ("/hooks", "查看/管理 hooks", "builtin"),
    ("/mcp", "查看 MCP 服务状态", "builtin"),
    ("/plugins", "查看/管理已安装插件", "builtin"),
    ("/config", "打开配置面板", "builtin"),
    ("/think", "强制 thinking 模式", "builtin"),
    ("/release-notes", "查看 release notes", "builtin"),
]

CODEX_BUILTIN_COMMANDS = [
    ("/help", "显示帮助", "builtin"),
    ("/clear", "清屏并清除当前上下文", "builtin"),
    ("/compact", "压缩上下文释放空间", "builtin"),
    ("/diff", "查看当前 diff", "builtin"),
    ("/init", "在当前目录初始化 AGENTS.md", "builtin"),
    ("/login", "登录账号", "builtin"),
    ("/logout", "登出", "builtin"),
    ("/model", "切换/查询模型", "builtin"),
    ("/new", "开新会话", "builtin"),
    ("/resume", "打开 session picker", "builtin"),
    ("/fork", "fork 历史 session", "builtin"),
    ("/mcp", "查看 MCP 服务", "builtin"),
    ("/plugins", "管理插件", "builtin"),
    ("/skills", "查看 skill 列表", "builtin"),
    ("/permissions", "权限管理", "builtin"),
    ("/status", "查看 session 状态", "builtin"),
    ("/feedback", "提交反馈", "builtin"),
    ("/quit", "退出 codex", "builtin"),
    ("/exit", "退出 codex", "builtin"),
]

# Match Grok TUI popup (English labels as in CLI).
GROK_BUILTIN_COMMANDS = [
    ("/quit", "Quit the application", "builtin"),
    ("/help", "Browse commands and keyboard shortcuts", "builtin"),
    ("/docs", "Open How-to Guides or online Build docs", "builtin"),
    ("/home", "Return to the welcome screen", "builtin"),
    ("/new", "Start a new session", "builtin"),
    ("/clear", "Alias for /new", "builtin"),
    ("/fork", "Branch the current session into a peer agent", "builtin"),
    ("/exit", "Alias for /quit", "builtin"),
    ("/resume", "Browse and resume sessions", "builtin"),
    ("/sessions", "Manage active sessions", "builtin"),
    ("/rename", "Rename session title", "builtin"),
    ("/title", "Alias for /rename", "builtin"),
    ("/compact", "Compact conversation context", "builtin"),
    ("/rewind", "Undo file changes", "builtin"),
    ("/status", "Show session status", "builtin"),
    ("/model", "Switch model", "builtin"),
    ("/mcp", "Manage MCP servers", "builtin"),
    ("/plugins", "Manage plugins", "builtin"),
    ("/skills", "List skills", "builtin"),
    ("/permissions", "Permission settings", "builtin"),
    ("/feedback", "Send feedback", "builtin"),
]

GROK_SKILLS_ROOTS = [
    Path(os.path.expanduser("~/.grok/skills")),
    Path(os.path.expanduser("~/.grok/bundled/skills")),
]

# Match cursor-agent TUI popup (English labels as in CLI).
CURSOR_BUILTIN_COMMANDS = [
    ("/model", "Select model (Tab to toggle Max mode)", "builtin"),
    ("/new-chat", "Start a new conversation", "builtin"),
    ("/resume", "Resume a previous conversation", "builtin"),
    ("/rewind", "Rewind file changes to a checkpoint", "builtin"),
    ("/plan", "Create a plan or toggle plan mode", "builtin"),
    ("/ask", "Toggle ask mode", "builtin"),
    ("/debug", "Toggle debug mode", "builtin"),
    ("/run-everything", "Toggle Run Everything", "builtin"),
    ("/auto-review", "Toggle Auto-review", "builtin"),
    ("/add-dir", "Add a directory to the workspace", "builtin"),
    ("/save-workspace", "Persist the current workspace", "builtin"),
    ("/load-workspace", "Load a saved workspace", "builtin"),
    ("/compress", "Compress conversation context", "builtin"),
    ("/copy-request-id", "Copy the last request id", "builtin"),
    ("/mcp", "Manage MCP servers", "builtin"),
    ("/rules", "Manage rules", "builtin"),
    ("/vim", "Toggle vim mode", "builtin"),
    ("/feedback", "Send feedback", "builtin"),
    ("/help", "Browse commands and shortcuts", "builtin"),
    ("/about", "Version and account information", "builtin"),
    ("/logout", "Sign out", "builtin"),
    ("/quit", "Quit cursor-agent", "builtin"),
]

CURSOR_SKILLS_ROOTS = [
    Path(os.path.expanduser("~/.cursor/skills")),
    Path(os.path.expanduser("~/.cursor/skills-cursor")),
]

# Kimi Code 0.39.x TUI registry. Aliases are intentionally omitted so the
# autocomplete stays compact while every primary command remains discoverable.
KIMI_BUILTIN_COMMANDS = [
    ("/yolo", "Toggle YOLO permission mode", "builtin"),
    ("/auto", "Toggle automatic permission mode", "builtin"),
    ("/permission", "Configure permission mode", "builtin"),
    ("/settings", "Open settings", "builtin"),
    ("/plan", "Enter or exit plan mode", "builtin"),
    ("/swarm", "Enter or exit swarm mode", "builtin"),
    ("/tower", "Enter or exit tower mode", "builtin"),
    ("/model", "Select the active model", "builtin"),
    ("/effort", "Set thinking effort", "builtin"),
    ("/provider", "Configure model providers", "builtin"),
    ("/btw", "Ask a side question", "builtin"),
    ("/help", "Browse commands and shortcuts", "builtin"),
    ("/new", "Start a new session", "builtin"),
    ("/sessions", "Browse and resume sessions", "builtin"),
    ("/tasks", "View running tasks", "builtin"),
    ("/mcp", "Manage MCP servers", "builtin"),
    ("/plugins", "Manage plugins", "builtin"),
    ("/add-dir", "Add a workspace directory", "builtin"),
    ("/experiments", "Configure experimental features", "builtin"),
    ("/reload", "Reload configuration", "builtin"),
    ("/reload-tui", "Reload the terminal UI", "builtin"),
    ("/compact", "Compact conversation context", "builtin"),
    ("/goal", "Create or update a goal", "builtin"),
    ("/init", "Initialize project instructions", "builtin"),
    ("/fork", "Fork the current session", "builtin"),
    ("/title", "Rename the current session", "builtin"),
    ("/usage", "Show token usage", "builtin"),
    ("/status", "Show session status", "builtin"),
    ("/feedback", "Send feedback", "builtin"),
    ("/undo", "Undo the previous turn", "builtin"),
    ("/editor", "Open the external editor", "builtin"),
    ("/theme", "Select a terminal theme", "builtin"),
    ("/logout", "Sign out", "builtin"),
    ("/login", "Sign in", "builtin"),
    ("/export-md", "Export the session as Markdown", "builtin"),
    ("/copy", "Copy the latest response", "builtin"),
    ("/web", "Manage the web interface", "builtin"),
    ("/remote-control", "Manage Kimi remote control", "builtin"),
    ("/exit", "Exit Kimi Code", "builtin"),
    ("/version", "Show version information", "builtin"),
]


def read_command_file_meta(path: Path) -> dict:
    """Extract description + name from .md: YAML frontmatter first, else first prose line."""
    try:
        content = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return {}
    desc = ""
    name = ""
    if content.startswith("---"):
        end = content.find("\n---", 3)
        if end > 0:
            fm_lines = content[3:end].splitlines()
            idx = 0
            while idx < len(fm_lines):
                raw_line = fm_lines[idx]
                line = raw_line.strip()
                low = line.lower()
                if not desc and low.startswith("description:"):
                    val = line.split(":", 1)[1].strip()
                    if val in {">", ">-", ">+", "|", "|-", "|+"}:
                        block_parts: list[str] = []
                        j = idx + 1
                        while j < len(fm_lines):
                            nxt = fm_lines[j]
                            if nxt.strip() and not nxt[:1].isspace():
                                break
                            if nxt.strip():
                                block_parts.append(nxt.strip())
                            j += 1
                        desc = " ".join(block_parts).strip()
                        idx = j
                        continue
                    desc = val.strip("\"'").strip()
                if not name and low.startswith("name:"):
                    name = line.split(":", 1)[1].strip().strip("\"'").strip()
                idx += 1
    if not desc:
        for line in content.splitlines():
            s = line.strip()
            if not s or s.startswith(("#", "---", "<!")):
                continue
            desc = s
            break
    return {"description": desc[:140], "name": name}


def scan_skill_dir(
    skills_root: Path,
    name_prefix: str,
    source_label: str,
    out: list[dict],
    seen: set[str],
    *,
    sigil: str = "/",
) -> None:
    """Scan ``<skills_root>/<skill>/SKILL.md`` into autocomplete list."""
    if not skills_root.is_dir():
        return
    try:
        entries = sorted(skills_root.iterdir())
    except OSError:
        return
    for entry in entries:
        if not entry.is_dir():
            continue
        skill_md = entry / "SKILL.md"
        if not skill_md.is_file():
            continue
        meta = read_command_file_meta(skill_md)
        skill_name = (meta.get("name") or entry.name).strip()
        full = sigil + name_prefix + skill_name
        if full in seen:
            continue
        out.append({
            "name": full,
            "description": meta.get("description", "") or skill_name,
            "source": source_label,
        })
        seen.add(full)


def list_claude_commands() -> list[dict]:
    out: list[dict] = []
    seen: set[str] = set()
    for name, desc, src in CLAUDE_BUILTIN_COMMANDS:
        out.append({"name": name, "description": desc, "source": src})
        seen.add(name)

    user_cmd_dir = Path(os.path.expanduser("~/.claude/commands"))
    if user_cmd_dir.is_dir():
        try:
            for f in sorted(user_cmd_dir.glob("*.md")):
                name = "/" + f.stem
                if name in seen:
                    continue
                meta = read_command_file_meta(f)
                out.append({
                    "name": name,
                    "description": meta.get("description", ""),
                    "source": "user",
                })
                seen.add(name)
        except OSError:
            pass

    scan_skill_dir(
        Path(os.path.expanduser("~/.claude/skills")),
        name_prefix="",
        source_label="skill",
        out=out,
        seen=seen,
        sigil="/",
    )

    plist = Path(os.path.expanduser("~/.claude/plugins/installed_plugins.json"))
    if plist.exists():
        try:
            data = json.loads(plist.read_text(encoding="utf-8"))
            for full_name, instances in (data.get("plugins") or {}).items():
                if not instances:
                    continue
                inst = instances[0]
                install_path = Path(inst.get("installPath") or "")
                if not install_path.is_dir():
                    continue
                plugin_id = full_name.split("@", 1)[0]
                cmd_dir = install_path / "commands"
                if cmd_dir.is_dir():
                    try:
                        for f in sorted(cmd_dir.glob("*.md")):
                            name = "/" + plugin_id + ":" + f.stem
                            if name in seen:
                                continue
                            meta = read_command_file_meta(f)
                            out.append({
                                "name": name,
                                "description": meta.get("description", ""),
                                "source": "plugin:" + plugin_id,
                            })
                            seen.add(name)
                    except OSError:
                        pass
                scan_skill_dir(
                    install_path / "skills",
                    name_prefix=plugin_id + ":",
                    source_label="plugin-skill:" + plugin_id,
                    out=out,
                    seen=seen,
                    sigil="/",
                )
        except Exception:  # noqa: BLE001
            pass
    return out


def list_codex_commands() -> list[dict]:
    """Builtin ``/`` commands + user/vendor skills as ``$name``."""
    out: list[dict] = []
    seen: set[str] = set()
    for name, desc, src in CODEX_BUILTIN_COMMANDS:
        out.append({"name": name, "description": desc, "source": src})
        seen.add(name)

    for root, label in (
        (Path(os.path.expanduser("~/.codex/skills")), "skill"),
        (Path(os.path.expanduser("~/.codex/vendor_imports/skills")), "vendor-skill"),
    ):
        if not root.is_dir():
            continue
        try:
            for entry in sorted(root.iterdir()):
                if not entry.is_dir():
                    continue
                skill_md = entry / "SKILL.md"
                if not skill_md.is_file():
                    continue
                meta = read_command_file_meta(skill_md)
                skill_name = (meta.get("name") or entry.name).strip()
                full = "$" + skill_name
                if full in seen:
                    continue
                out.append({
                    "name": full,
                    "description": meta.get("description", "") or skill_name,
                    "source": label,
                })
                seen.add(full)
        except OSError:
            pass
    return out


def list_grok_commands() -> list[dict]:
    """Builtin ``/`` commands + skills as ``$name`` (Grok TUI uses / for settings, $ for skills)."""
    out: list[dict] = []
    seen: set[str] = set()
    for name, desc, src in GROK_BUILTIN_COMMANDS:
        out.append({"name": name, "description": desc, "source": src})
        seen.add(name)

    for root in GROK_SKILLS_ROOTS:
        if not root.is_dir():
            continue
        try:
            for skill_dir in sorted(root.iterdir()):
                if not skill_dir.is_dir():
                    continue
                skill_md = skill_dir / "SKILL.md"
                if not skill_md.is_file():
                    continue
                meta = read_command_file_meta(skill_md)
                skill_name = (meta.get("name") or skill_dir.name).strip()
                full = "$" + skill_name
                if full in seen:
                    continue
                out.append({
                    "name": full,
                    "description": meta.get("description", "") or skill_name,
                    "source": "skill",
                })
                seen.add(full)
        except OSError:
            pass
    return out


def list_cursor_commands() -> list[dict]:
    """Builtin ``/`` commands + installed Cursor skills (``/`` popup only)."""
    out: list[dict] = []
    seen: set[str] = set()
    for name, desc, src in CURSOR_BUILTIN_COMMANDS:
        out.append({"name": name, "description": desc, "source": src})
        seen.add(name)

    for root in CURSOR_SKILLS_ROOTS:
        scan_skill_dir(
            root,
            name_prefix="",
            source_label="skill",
            out=out,
            seen=seen,
            sigil="/",
        )
    return out


def list_kimi_commands() -> list[dict]:
    """Kimi builtins plus user-brand and generic Agent Skills."""
    out = [
        {"name": name, "description": desc, "source": source}
        for name, desc, source in KIMI_BUILTIN_COMMANDS
    ]
    seen = {item["name"] for item in out}
    brand_home = Path(os.environ.get("KIMI_CODE_HOME") or os.path.expanduser("~/.kimi-code"))
    for root, label in (
        (brand_home / "skills", "skill"),
        (Path(os.path.expanduser("~/.agents/skills")), "agent-skill"),
    ):
        scan_skill_dir(root, "", label, out, seen, sigil="/")
    return out


__all__ = [
    "list_claude_commands",
    "list_codex_commands",
    "list_cursor_commands",
    "list_grok_commands",
    "list_kimi_commands",
]
