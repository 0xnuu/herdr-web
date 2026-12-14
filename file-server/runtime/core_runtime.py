"""Local Core terminals and the shared Desktop layout (doc CAS, generation 1)."""

from __future__ import annotations

import asyncio
import copy
import json
import re
import shlex
from contextlib import suppress
from pathlib import Path
from uuid import uuid4

from core.errors import CapabilityUnavailableError, ResourceNotFoundError
from .errors import TerminalRuntimeError
from .models import RuntimeEvent, RuntimeHealth, RuntimePane, RuntimeSnapshot, RuntimeWorkspace


def terminal_nodes(node):
    if not isinstance(node, dict):
        return
    terminal = (node.get("content") or {}).get("terminal")
    if terminal:
        yield terminal
    for child in node.get("children", []):
        yield from terminal_nodes(child)
    for child in node.get("floating", []):
        yield from terminal_nodes(child)


def remove_terminal_node(node, terminal):
    if not isinstance(node, dict):
        return node
    if (node.get("content") or {}).get("terminal") == terminal:
        return None
    for key in ("children", "floating"):
        if key in node:
            node[key] = [next_node for child in node[key]
                         if (next_node := remove_terminal_node(child, terminal)) is not None]
    if "children" in node and not node["children"] and not node.get("floating"):
        return None
    return node


class CoreRuntime:
    runtime_id = "core"
    session_name = "core"
    capabilities = frozenset({"read", "send", "keys", "interrupt", "create_workspace",
                              "create_pane", "rename_pane", "rename_workspace",
                              "focus_workspace", "focus_tab", "close_pane", "close_workspace"})

    def __init__(self, client, allowed_root, event_bus):
        self.client = client
        self.allowed_root = Path(allowed_root).expanduser().resolve()
        self.event_bus = event_bus
        self.event_task = None
        self.revision = 0

    @staticmethod
    def native_id(value):
        match = re.fullmatch(r"core:core:(t[0-9a-z]+)", str(value))
        if not match:
            raise ResourceNotFoundError("Invalid local Core terminal")
        return match[1]

    def _path(self, cwd):
        path = Path(cwd).expanduser().resolve()
        if not path.is_dir() or not path.is_relative_to(self.allowed_root):
            raise ValueError("cwd must be an existing directory under FILE_ROOT")
        return str(path)

    async def document(self):
        result = await self.client.call("doc.get", {"name": "herdr-app"})
        value = result.get("value")
        if value is None:
            value = {"spaces": []}
        if (not isinstance(value, dict) or not isinstance(value.get("spaces", []), list)
            or any(not isinstance(s, dict) or not isinstance(s.get("id"), str)
                   or not isinstance(s.get("tabs", []), list)
                   or any(not isinstance(t, dict) or not isinstance(t.get("id"), str) for t in s.get("tabs", []))
                   for s in value.get("spaces", []))):
            raise TerminalRuntimeError("Desktop layout format is unsupported", code="core_layout_invalid")
        return value, result["version"]

    async def change_document(self, change):
        # Rebase only a deterministic layout edit after an explicit CAS conflict.
        # Never replay the terminal.run that preceded it.
        for _ in range(3):
            document, version = await self.document()
            document = copy.deepcopy(document)
            document.setdefault("spaces", [])
            result = change(document)
            try:
                await self.client.call("doc.set", {"name": "herdr-app", "version": version, "value": document})
                return result
            except TerminalRuntimeError as exc:
                if exc.code != "conflict":
                    raise
        raise TerminalRuntimeError("Layout changed on another client; refresh before retrying", code="core_layout_conflict")

    @staticmethod
    def _place(document, terminal):
        for space in document.get("spaces", []):
            for tab in space.get("tabs", []):
                if terminal in terminal_nodes(tab.get("root")):
                    return space, tab
        return {"id": "unassigned", "name": "未分组", "folder": ""}, {"id": terminal, "name": ""}

    def map_pane(self, row, document):
        native = row["address"]
        space, tab = self._place(document, native)
        foreground = row.get("foreground") or {}
        argv = foreground.get("argv") or row.get("argv") or []
        command = shlex.join(argv)
        # Only actual process argv / the program's OSC report identifies an agent.
        app = str((row.get("status") or {}).get("app") or "")
        backend = "terminal"
        for arg in [app, *argv[:3]]:
            name = Path(arg).name.lower()
            name = {"claude-code": "claude", "cursor-agent": "cursor", "antigravity": "agy", "antigravity-cli": "agy"}.get(name, name)
            for candidate in ("codex", "claude", "grok", "kimi", "opencode", "cursor", "agy"):
                if name in {candidate, candidate + "-s"}:
                    backend = candidate
                    break
        status = (row.get("status") or {}).get("state", "unknown")
        if row.get("state") == "finished":
            status = "done"
        if status not in {"idle", "working", "blocked", "done", "unknown"}:
            status = "unknown"
        pid = str(foreground.get("pid") or "")
        return RuntimePane(
            id=f"core:core:{native}", runtime="core", runtime_session="core", native_pane_id=native,
            workspace_id=space["id"], tab_id=tab["id"],
            cwd=foreground.get("cwd") or row.get("cwd") or "", command=command, backend=backend,
            status=status, status_source="core_osc7501" if row.get("status") else "core",
            revision=self.revision, capabilities=tuple(sorted(self.capabilities)),
            label=tab.get("name") or (row.get("labels") or {}).get("label") or row.get("name") or native,
            workspace_label=space.get("name") or space["id"],
            agent_process_id=pid, agent_process_source="core_foreground" if pid else "",
            terminal_title=row.get("title") or "",
            completion_seq=int(row.get("turn") or 0),
        )

    async def health(self):
        try:
            await self.client.connect()
            return RuntimeHealth("core", True, True, "core", details={
                "version": self.client.hello.get("version"), "generation": 1, "session": "core",
            })
        except Exception:
            return RuntimeHealth("core", False, False, "unavailable", message="Network Error: Core unavailable")

    async def snapshot(self):
        listing, layout = await asyncio.gather(self.client.call("terminal.list"), self.document())
        document, version = layout
        self.revision = max(self.revision, version)
        # Each Web host owns only its local terminals, even when hc also knows other machines.
        panes = tuple(self.map_pane(row, document) for row in listing.get("terminals", [])
                      if re.fullmatch(r"t[0-9a-z]+", str(row.get("address", ""))))
        workspaces = []
        for index, space in enumerate(document.get("spaces", [])):
            children = [p for p in panes if p.workspace_id == space["id"]]
            workspaces.append(RuntimeWorkspace(
                id=space["id"], runtime="core", runtime_session="core", label=space.get("name") or space["id"],
                cwd=space.get("folder") or "", pane_count=len(children), tab_count=len(space.get("tabs", [])),
                workspace_order=index + 1,
            ))
        if any(p.workspace_id == "unassigned" for p in panes):
            workspaces.append(RuntimeWorkspace("unassigned", "core", "core", "未分组"))
        return RuntimeSnapshot("core", "core", self.revision, panes, await self.health(), tuple(workspaces))

    async def inventory(self):
        try:
            snap = await self.snapshot()
            workspaces = [w.as_dict() | {"number": w.workspace_order} for w in snap.workspaces]
            return {"name": "core", "runtime": "core", "display_name": "Herdr Core",
                    "running": True, "available": True, "connected": True, "error": None,
                    "version": self.client.hello.get("version"), "protocol": 1,
                    "workspaces": workspaces, "project_workspaces": workspaces,
                    "panes": [p.as_dict() for p in snap.panes],
                    "agents": sum(p.backend != "terminal" for p in snap.panes),
                    "workspace_count": len(workspaces), "project_workspace_count": len(workspaces)}
        except TerminalRuntimeError as exc:
            return {"name": "core", "runtime": "core", "running": False, "available": False,
                    "connected": False, "error": str(exc), "panes": [], "workspaces": []}

    async def get_pane(self, resource):
        row, layout = await asyncio.gather(
            self.client.call("terminal.get", {"terminal": self.native_id(resource)}), self.document(),
        )
        return self.map_pane(row, layout[0])

    async def read_pane(self, resource, source, lines, *, ansi=False):
        result = await self.client.call("terminal.read", {"terminal": self.native_id(resource), "lines": min(lines, 5000)})
        return {**result, "source": "core_terminal", "truncated": not result.get("complete", False)}

    async def send_text(self, resource, text, submit, *, idle_only=False):
        if idle_only:
            # A status turn alone is not a native transcript completion receipt.
            raise CapabilityUnavailableError("Core 自动队列尚未具备原生会话完成回执；请使用手动发送")
        if not submit:
            raise CapabilityUnavailableError("Core 草稿输入请使用实时终端")
        return await self.client.call("terminal.send", {"terminal": self.native_id(resource), "text": text}, timeout=35)

    async def send_keys(self, resource, keys):
        return await self.client.call("terminal.keys", {"terminal": self.native_id(resource), "keys": list(keys)}, timeout=35)

    async def interrupt(self, resource):
        return await self.client.call("terminal.interrupt", {"terminal": self.native_id(resource)}, timeout=35)

    async def scroll(self, *args):
        raise CapabilityUnavailableError("Core 历史在实时终端中滚动查看")

    async def create_workspace(self, cwd, label):
        path = self._path(cwd)
        space = {"id": "web-" + uuid4().hex, "name": label or Path(path).name, "folder": path, "tabs": []}
        def add(document):
            document["spaces"].append(space)
        await self.change_document(add)
        return {"id": space["id"], "workspace_id": space["id"], "runtime": "core", "runtime_session": "core", "label": space["name"], "cwd": path}

    async def create_pane(self, workspace_id, command, cwd, *, label=""):
        path = self._path(cwd)
        argv = shlex.split(command)
        allowed = {"codex", "codex-s", "claude", "claude-s", "grok", "grok-s", "kimi", "kimi-s", "opencode", "opencode-s", "cursor", "agy", "agy-s", "zsh", "bash"}
        if not argv or Path(argv[0]).name not in allowed or len(argv) > 65 or any("\0" in a or len(a) > 4096 for a in argv):
            raise ValueError("unsupported agent command")
        if not workspace_id:
            workspace_id = (await self.create_workspace(path, label or Path(path).name))["workspace_id"]
        document, _ = await self.document()
        space = next((s for s in document["spaces"] if s["id"] == workspace_id), None)
        if space is None:
            raise ResourceNotFoundError("Core workspace was removed")
        tab_id = "web-" + uuid4().hex
        tab_name = label or Path(argv[0]).name
        row = await self.client.call("terminal.run", {
            "argv": argv, "cwd": path, "no_parent": True, "no_notify": True,
            "labels": {"label": tab_name, "remote-code": "1", "herdr.space": workspace_id,
                       "herdr.tab": tab_id, "where": (space.get("name") or workspace_id) + " / " + tab_name},
        }, timeout=45)
        tab = {"id": tab_id, "name": tab_name,
               "root": {"id": "web-" + uuid4().hex, "type": "block", "content": {"terminal": row["address"]}}}
        def add(document):
            space = next((s for s in document["spaces"] if s["id"] == workspace_id), None)
            if space is None:
                raise ResourceNotFoundError("Workspace removed; created terminal remains in 未分组")
            space.setdefault("tabs", []).append(tab)
        await self.change_document(add)
        return await self.get_pane("core:core:" + row["address"])

    async def _sync_labels(self, terminals):
        document, _ = await self.document()
        for native in terminals:
            if not re.fullmatch(r"t[0-9a-z]+", str(native)):
                continue
            space, tab = self._place(document, native)
            if space["id"] == "unassigned":
                continue
            await self.client.call("terminal.label", {"terminal": native, "labels": {
                "herdr.space": space["id"], "herdr.tab": tab["id"],
                "label": tab.get("name") or native,
                "where": (space.get("name") or space["id"]) + " / " + (tab.get("name") or native),
            }})

    async def rename_pane(self, resource, label):
        native = self.native_id(resource)
        def rename(document):
            space, tab = self._place(document, native)
            if space["id"] == "unassigned":
                raise CapabilityUnavailableError("请先在 Desktop 中将终端加入工作区")
            tab["name"] = label
        await self.change_document(rename)
        await self._sync_labels([native])
        return {"pane_id": resource, "label": label}

    async def rename_workspace(self, workspace_id, label):
        def rename(document):
            space = next((s for s in document["spaces"] if s["id"] == workspace_id), None)
            if space is None:
                raise ResourceNotFoundError("Core workspace not found")
            space["name"] = label
        await self.change_document(rename)
        document, _ = await self.document()
        space = next((s for s in document["spaces"] if s["id"] == workspace_id), {})
        await self._sync_labels([native for tab in space.get("tabs", []) for native in terminal_nodes(tab.get("root"))])
        return {"workspace_id": workspace_id, "label": label}

    async def focus_workspace(self, workspace_id):
        document, _ = await self.document()
        if not any(s["id"] == workspace_id for s in document["spaces"]):
            raise ResourceNotFoundError("Core workspace not found")
        return {"workspace_id": workspace_id}

    async def focus_tab(self, tab_id):
        document, _ = await self.document()
        if not any(t["id"] == tab_id for s in document["spaces"] for t in s.get("tabs", [])):
            raise ResourceNotFoundError("Core tab not found")
        # Focus belongs to each client; do not steal the Desktop's selection.
        return {"tab_id": tab_id}

    async def close_pane(self, resource):
        native = self.native_id(resource)
        await self.client.call("terminal.kill", {"terminal": native})
        def remove(document):
            for space in document["spaces"]:
                tabs = []
                for tab in space.get("tabs", []):
                    if native not in terminal_nodes(tab.get("root")):
                        tabs.append(tab)
                        continue
                    root = remove_terminal_node(tab["root"], native)
                    if root is not None:
                        tab["root"] = root
                        tabs.append(tab)
                space["tabs"] = tabs
        await self.change_document(remove)
        await self.client.call("terminal.rm", {"terminal": native})
        return {"pane_id": resource, "closed": True}

    async def close_workspace(self, workspace_id):
        snapshot = await self.snapshot()
        if any(p.workspace_id == workspace_id for p in snapshot.panes):
            raise CapabilityUnavailableError("请先逐个关闭工作区中的运行终端")
        def remove(document):
            document["spaces"] = [s for s in document["spaces"] if s["id"] != workspace_id]
        await self.change_document(remove)
        return {"workspace_id": workspace_id, "closed": True}

    async def move_workspace_block(self, workspace_ids, before_workspace_id):
        def move(document):
            spaces = document["spaces"]
            ids = [s["id"] for s in spaces]
            if not set(workspace_ids).issubset(ids) or (before_workspace_id and before_workspace_id not in ids):
                raise ResourceNotFoundError("Core workspace not found")
            block = [s for s in spaces if s["id"] in workspace_ids]
            rest = [s for s in spaces if s["id"] not in workspace_ids]
            index = next((i for i, s in enumerate(rest) if s["id"] == before_workspace_id), len(rest))
            document["spaces"] = rest[:index] + block + rest[index:]
        await self.change_document(move)
        return {"workspace_ids": workspace_ids}

    async def list_worktrees(self, *args):
        raise CapabilityUnavailableError("Core 工作树请通过文件目录或 Desktop 管理")

    create_worktree = list_worktrees
    open_worktree = list_worktrees

    def start(self):
        self.event_task = asyncio.create_task(self._events(), name="core-events")

    async def _events(self):
        delay = 1
        while True:
            channel = None
            try:
                sub = await self.client.call("events.subscribe")
                channel = sub["channel"]
                await self.event_bus.publish(RuntimeEvent("runtime.connected", "core", "core", "core:core:registry", self.revision))
                pending = b""
                while True:
                    kind, data = await self.client.receive(channel)
                    if kind == 2:
                        break
                    if kind != 0:
                        continue
                    pending += data
                    if len(pending) > 16 * 1024 * 1024:
                        raise TerminalRuntimeError("Core event exceeds limit")
                    while b"\n" in pending:
                        line, pending = pending.split(b"\n", 1)
                        event = json.loads(line)
                        if event.get("method") == "heartbeat":
                            continue
                        params = event.get("params") or {}
                        native = params.get("terminal") or ""
                        if "/" in native or params.get("machine"):
                            continue
                        self.revision = max(self.revision + 1, int(params.get("seq") or 0))
                        # Invalidation on missed/snapshot/doc always triggers a full fresh inventory.
                        await self.event_bus.publish(RuntimeEvent(
                            "pane.updated", "core", "core", f"core:core:{native or 'registry'}",
                            self.revision, {"snapshot_required": True, "core_event": params.get("type")},
                        ))
                    delay = 1
            except asyncio.CancelledError:
                raise
            except Exception:
                await self.event_bus.publish(RuntimeEvent("runtime.disconnected", "core", "core", "core:core:registry", self.revision))
            finally:
                if channel is not None:
                    await self.client.detach(channel)
            await asyncio.sleep(delay)
            delay = min(30, delay * 2)

    async def close(self):
        if self.event_task:
            self.event_task.cancel()
            with suppress(asyncio.CancelledError):
                await self.event_task
        await self.client.close()
