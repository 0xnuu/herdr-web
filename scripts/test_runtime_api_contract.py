#!/usr/bin/env python3
"""Runtime-neutral FastAPI contract and OpenAPI compatibility tests."""

from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "file-server"))
sys.path.insert(0, str(ROOT / "scripts"))

from agent_backends.base import SessionRef
from agent_backends.registry import AgentBackendRegistry, build_default_registry
from application import application_error_status, sanitized_validation_errors
from core.errors import ApplicationError, CapabilityUnavailableError, ResourceNotFoundError
from events.bus import EventBus
from fixtures.runtime.fake_runtime import FakeRuntime, fixture_pane
from routers.agents import build_agents_router
from routers.runtime import build_runtime_router
from runtime.errors import RuntimeUnavailableError
from runtime.registry import RuntimeRegistry
from services.pane_submission import (
    choice_screen_token,
    codex_empty_composer_ansi,
    pane_submission_lock,
)
from services.terminal import TerminalService
from storage.target_store import TargetStore


class FakeCodexRewindBackend:
    backend_id = "codex"

    def __init__(self) -> None:
        self.rewind_snapshot_calls = 0
        self.session = SessionRef(
            backend="codex",
            session_id="session-current",
            session_dir="/tmp",
            cwd="/tmp",
        )
        self.transcript = {
            "session_meta": {
                "id": "session-current",
                "forked_from_id": "session-parent",
            },
            "cursor": "transcript-current",
            "user_turn_cursor": "user-current",
            "messages": [],
        }
        self.rewind_points = [
            {
                "receipt": "a" * 64,
                "turn_id": "turn-one",
                "text": "问题 ONE",
                "native_index": 0,
                "native_from_end": 2,
            },
            {
                "receipt": "b" * 64,
                "turn_id": "turn-two",
                "text": "问题 TWO",
                "native_index": 2,
                "native_from_end": 0,
            },
        ]

    def resolve_session(self, _pane):
        return self.session

    def read_transcript(self, _session, _cursor=None, _limit=80, *, before=0):
        del before
        return {
            **self.transcript,
            "session_meta": dict(self.transcript["session_meta"]),
            "messages": list(self.transcript["messages"]),
        }

    def read_rewind_snapshot(self, _session, limit=125):
        self.rewind_snapshot_calls += 1
        points = list(self.rewind_points)[-limit:]
        return {
            "points": points,
            "user_turn_cursor": points[-1]["receipt"] if points else "",
            "session_meta": dict(self.transcript["session_meta"]),
            "has_more_before": len(self.rewind_points) > len(points),
        }


class RuntimeApiContractTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.runtime = FakeRuntime([fixture_pane()])
        registry = RuntimeRegistry(default_runtime="fake")
        registry.register(self.runtime)
        self.terminal = TerminalService(registry)
        self.app = FastAPI()

        @self.app.exception_handler(RequestValidationError)
        async def request_validation_error_handler(_request, exc):
            return JSONResponse(
                status_code=422,
                content={"detail": sanitized_validation_errors(exc)},
            )

        self.app.include_router(build_runtime_router(
            self.terminal, self.runtime.bus, TargetStore(Path(self.tmp.name) / "target.json")
        ))
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://test")

    async def asyncTearDown(self):
        await self.client.aclose()
        self.tmp.cleanup()

    async def test_snapshot_pane_and_control_contract(self):
        snapshot = await self.client.get("/term/runtime/snapshot")
        self.assertEqual(snapshot.status_code, 200)
        self.assertEqual(snapshot.json()["runtimes"][0]["panes"][0]["id"], "fake:contract:p1")

        pane = await self.client.get("/term/runtime/panes/fake:contract:p1")
        self.assertEqual(pane.status_code, 200)
        self.assertEqual(pane.json()["content"]["text"], "fixture")
        self.assertEqual(
            pane.json()["content"]["screen_token"],
            choice_screen_token("fake:contract:p1", "fixture"),
        )

        with patch("routers.runtime.arm_manual_submission_fence") as fence:
            sent = await self.client.post(
                "/term/runtime/send",
                json={"pane_id": "fake:contract:p1", "text": "hello", "submit": True},
            )
            self.assertEqual(sent.status_code, 200)
            fence.assert_called_once()
        self.assertEqual(self.runtime.operations[-1][0], "send_text")

    async def test_native_draft_clear_uses_supported_control_keys_and_exact_text(self):
        from dataclasses import replace
        # Use the actual single-line Grok composer fixture.
        original = await self.runtime.get_pane("fake:contract:p1")
        self.runtime.panes["fake:contract:p1"] = replace(original, backend="grok", status="idle")
        self.runtime.ansi_text = (ROOT / "scripts/fixtures/native-composer/grok-draft.ansi").read_text()
        payload = {"pane_id": "fake:contract:p1", "text": "QA retained draft", "expected_revision": 1,
                   "expected_screen_token": choice_screen_token("fake:contract:p1", self.runtime.text)}
        result = await self.client.post("/term/runtime/composer-clear", json=payload)
        self.assertEqual(result.status_code, 200)
        self.assertIn(("send_keys", "fake:contract:p1", ("C-e", "C-u")), self.runtime.operations)
        before = list(self.runtime.operations)
        payload['text'] = 'different draft'
        with self.assertRaises(CapabilityUnavailableError):
            await self.client.post("/term/runtime/composer-clear", json=payload)
        self.assertEqual(self.runtime.operations, before)

    async def test_focus_contract_selects_a_workspace_or_exact_tab(self):
        workspace = await self.client.post(
            "/term/runtime/focus",
            json={
                "runtime": "fake",
                "runtime_session": "contract",
                "workspace_id": "w1",
            },
        )
        self.assertEqual(workspace.status_code, 200)
        self.assertEqual(self.runtime.operations[-1], ("focus_workspace", "w1"))

        tab = await self.client.post(
            "/term/runtime/focus",
            json={
                "runtime": "fake",
                "runtime_session": "contract",
                "workspace_id": "w1",
                "tab_id": "t1",
            },
        )
        self.assertEqual(tab.status_code, 200)
        self.assertEqual(self.runtime.operations[-1], ("focus_tab", "t1"))

    async def test_prompt_byte_limit_rejects_before_runtime_or_manual_fence(self):
        with patch("routers.runtime.arm_manual_submission_fence") as fence:
            boundary = await self.client.post(
                "/term/runtime/send",
                json={
                    "pane_id": "fake:contract:p1",
                    "text": "a" * (64 * 1024),
                    "submit": True,
                },
            )
            self.assertEqual(boundary.status_code, 200)
            fence.assert_called_once()

        oversized_cases = (
            "a" * (64 * 1024 + 1),
            "中" * ((64 * 1024 // 3) + 1),
        )
        for text in oversized_cases:
            with self.subTest(encoded_bytes=len(text.encode("utf-8"))):
                operations_before = list(self.runtime.operations)
                with patch("routers.runtime.arm_manual_submission_fence") as fence:
                    response = await self.client.post(
                        "/term/runtime/send",
                        json={"pane_id": "fake:contract:p1", "text": text, "submit": True},
                    )
                    self.assertEqual(response.status_code, 413)
                    self.assertEqual(response.json()["detail"]["code"], "prompt_too_large")
                    fence.assert_not_called()
                self.assertEqual(self.runtime.operations, operations_before)

        rewind_payload = {
            "pane_id": "fake:contract:p1",
            "keys": ["Enter"],
            "interaction": True,
            "expected_revision": 1,
            "expected_screen_token": choice_screen_token("fake:contract:p1", "fixture"),
            "submit_prompt": True,
            "prompt_text": "中" * ((64 * 1024 // 3) + 1),
        }
        operations_before = list(self.runtime.operations)
        with patch("routers.runtime.arm_manual_submission_fence") as fence:
            response = await self.client.post("/term/runtime/keys", json=rewind_payload)
            self.assertEqual(response.status_code, 413)
            self.assertEqual(response.json()["detail"]["code"], "prompt_too_large")
            fence.assert_not_called()
        self.assertEqual(self.runtime.operations, operations_before)

        operations_before = list(self.runtime.operations)
        with patch("routers.runtime.arm_manual_submission_fence") as fence:
            response = await self.client.post(
                "/term/runtime/send",
                content=(
                    b'{"pane_id":"fake:contract:p1","text":"\\ud800",'
                    b'"submit":true}'
                ),
                headers={"content-type": "application/json"},
            )
            self.assertEqual(response.status_code, 422)
            self.assertEqual(
                response.json()["detail"][0]["type"],
                "string_unicode",
            )
            self.assertNotIn("input", response.text)
            fence.assert_not_called()
        self.assertEqual(self.runtime.operations, operations_before)

    def test_validation_error_sanitizer_never_echoes_rejected_prompt(self):
        secret_prompt = "private DEBUG log" * 5000
        exc = RequestValidationError([{
            "type": "string_too_long",
            "loc": ("body", "text"),
            "msg": "String should have at most 1048576 characters",
            "input": secret_prompt,
            "ctx": {"max_length": 1048576},
            "url": "https://errors.pydantic.dev/example",
        }])
        errors = sanitized_validation_errors(exc)
        self.assertEqual(errors[0]["type"], "string_too_long")
        self.assertNotIn("input", errors[0])
        self.assertNotIn("url", errors[0])
        self.assertNotIn(secret_prompt, json.dumps(errors))

    async def test_target_store_uses_runtime_prefixed_id(self):
        empty = await self.client.get("/term/runtime/target")
        self.assertEqual(empty.status_code, 200)
        self.assertIsNone(empty.json()["target"])

        selected = await self.client.post("/term/runtime/select", json={"pane_id": "fake:contract:p1", "backend": "codex"})
        self.assertEqual(selected.status_code, 200)
        self.assertEqual(selected.json()["target"]["runtime"], "fake")

        shared = await self.client.get("/term/runtime/target")
        self.assertEqual(shared.status_code, 200)
        self.assertEqual(shared.headers["cache-control"], "no-store")
        self.assertEqual(shared.json()["target"]["pane_id"], "fake:contract:p1")
        self.assertEqual(shared.json()["target"]["backend"], "codex")

    async def test_pane_include_style_returns_ansi_screen_proof(self):
        self.runtime.revision = 7
        self.runtime.ansi_text = "\x1b[2mstyled fixture\x1b[22m"

        pane = await self.client.get(
            "/term/runtime/panes/fake:contract:p1",
            params={"include_style": "true"},
        )

        self.assertEqual(pane.status_code, 200)
        content = pane.json()["content"]
        self.assertEqual(content["styled_text"], self.runtime.ansi_text)
        self.assertEqual(content["style_revision"], 7)
        self.assertEqual(
            content["style_screen_token"],
            choice_screen_token("fake:contract:p1", self.runtime.ansi_text),
        )

    def test_codex_empty_composer_requires_dim_placeholder_style(self):
        placeholder = "Explain this codebase"

        self.assertTrue(
            codex_empty_composer_ansi(
                "status\n» \x1b[2m" + placeholder + "\x1b[22m\nfooter"
            )
        )
        self.assertTrue(
            codex_empty_composer_ansi(
                "status\n› \x1b[2m" + placeholder + "\x1b[22m\nfooter"
            )
        )
        self.assertFalse(
            codex_empty_composer_ansi(
                "status\n» " + placeholder + "\nfooter"
            )
        )
        self.assertFalse(
            codex_empty_composer_ansi(
                "status\n› " + placeholder + "\nfooter"
            )
        )
        self.assertFalse(
            codex_empty_composer_ansi(
                "status › \x1b[2m" + placeholder + "\x1b[22m\nfooter"
            )
        )
        self.assertTrue(
            codex_empty_composer_ansi(
                "status\n» \x1b[2mAsk Codex anything\x1b[22m\nfooter"
            )
        )
        self.assertFalse(
            codex_empty_composer_ansi(
                "status\n» \x1b[2mAsk Codex anything\nfooter"
            )
        )
        self.assertFalse(
            codex_empty_composer_ansi(
                "status\n» \x1b[2mAsk \x1b[22mCodex anything\nfooter"
            )
        )

    def test_codex_empty_composer_does_not_treat_rgb_mode_as_dim(self):
        placeholder = "Explain this codebase"

        self.assertFalse(
            codex_empty_composer_ansi(
                "» \x1b[38;2;120;2;200m" + placeholder + "\x1b[0m"
            )
        )
        self.assertFalse(
            codex_empty_composer_ansi(
                "» \x1b[38:2:120:2:200m" + placeholder + "\x1b[0m"
            )
        )

    def rewind_client(self, backend):
        registry = AgentBackendRegistry()
        registry.register(backend)
        app = FastAPI()

        @app.exception_handler(ApplicationError)
        async def application_error_handler(_request, exc):
            return JSONResponse(
                status_code=application_error_status(exc),
                content={"detail": {"code": exc.code, "message": str(exc)}},
            )

        app.include_router(build_agents_router(self.terminal, registry))
        return httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://test",
        )

    def rewind_payload(self, backend):
        transcript = backend.transcript
        return {
            "selected_rewind_receipt": "a" * 64,
            "expected_session_id": backend.session.session_id,
            "expected_session_meta_id": transcript["session_meta"]["id"],
            "expected_forked_from_session": transcript["session_meta"]["forked_from_id"],
            "expected_user_turn_cursor": "b" * 64,
        }

    async def test_rewind_transcript_exposes_backend_canonical_points(self):
        backend = FakeCodexRewindBackend()
        backend.transcript["messages"] = [
            {"role": "user", "text": "问题 ONE"},
            {"role": "user", "text": "同回合 steer"},
            {"role": "user", "text": "问题 TWO"},
        ]
        client = self.rewind_client(backend)
        try:
            response = await client.get(
                "/term/runtime/panes/fake:contract:p1/transcript",
                params={"limit": 300, "rewind": "true"},
            )
        finally:
            await client.aclose()

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(
            [point["text"] for point in payload["rewind_points"]],
            ["问题 ONE", "问题 TWO"],
        )
        self.assertEqual(payload["user_turn_cursor"], "b" * 64)
        self.assertFalse(payload["rewind_has_more_before"])

    async def test_rewind_endpoint_sends_one_atomic_key_batch_after_all_proofs_match(self):
        backend = FakeCodexRewindBackend()
        self.runtime.ansi_text = (
            "Codex\n» \x1b[2mExplain this codebase\x1b[22m\nfooter"
        )
        client = self.rewind_client(backend)
        try:
            response = await client.post(
                "/term/runtime/panes/fake:contract:p1/rewind",
                json=self.rewind_payload(backend),
            )
        finally:
            await client.aclose()

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            self.runtime.operations,
            [(
                "send_keys",
                "fake:contract:p1",
                (
                    "Right",
                    "Escape",
                    "Escape",
                    "Left",
                    "Left",
                    "Enter",
                ),
            )],
        )

    async def test_rewind_endpoint_rejects_changed_transcript_epoch_without_key_write(self):
        backend = FakeCodexRewindBackend()
        self.runtime.ansi_text = "» \x1b[2mExplain this codebase\x1b[22m"
        payload = self.rewind_payload(backend)
        backend.rewind_points.append({
            "receipt": "c" * 64,
            "turn_id": "turn-three",
            "text": "问题 THREE",
        })
        client = self.rewind_client(backend)
        try:
            response = await client.post(
                "/term/runtime/panes/fake:contract:p1/rewind",
                json=payload,
            )
        finally:
            await client.aclose()

        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.json()["detail"]["code"], "stale_rewind_epoch")
        self.assertEqual(self.runtime.operations, [])

    async def test_rewind_endpoint_rejects_ansi_draft_without_key_write(self):
        backend = FakeCodexRewindBackend()
        self.runtime.ansi_text = "» Explain this codebase"
        client = self.rewind_client(backend)
        try:
            response = await client.post(
                "/term/runtime/panes/fake:contract:p1/rewind",
                json=self.rewind_payload(backend),
            )
        finally:
            await client.aclose()

        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.json()["detail"]["code"], "unsafe_rewind_composer")
        self.assertEqual(self.runtime.operations, [])

    async def test_rewind_endpoint_rejects_unclosed_dim_placeholder_without_key_write(self):
        backend = FakeCodexRewindBackend()
        self.runtime.ansi_text = "» \x1b[2mAsk Codex anything"
        client = self.rewind_client(backend)
        try:
            response = await client.post(
                "/term/runtime/panes/fake:contract:p1/rewind",
                json=self.rewind_payload(backend),
            )
        finally:
            await client.aclose()

        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.json()["detail"]["code"], "unsafe_rewind_composer")
        self.assertEqual(self.runtime.operations, [])

    async def test_rewind_endpoint_rejects_runtime_or_durable_active_without_key_write(self):
        backend = FakeCodexRewindBackend()
        self.runtime.ansi_text = "» \x1b[2mAsk Codex anything\x1b[22m"
        client = self.rewind_client(backend)
        self.runtime.panes["fake:contract:p1"] = fixture_pane("working")
        try:
            runtime_active = await client.post(
                "/term/runtime/panes/fake:contract:p1/rewind",
                json=self.rewind_payload(backend),
            )
            self.runtime.panes["fake:contract:p1"] = fixture_pane("idle")
            with patch(
                "routers.agents.read_session_activity",
                return_value={"status": "blocked"},
            ):
                durable_active = await client.post(
                    "/term/runtime/panes/fake:contract:p1/rewind",
                    json=self.rewind_payload(backend),
                )
        finally:
            await client.aclose()

        self.assertEqual(runtime_active.status_code, 409)
        self.assertEqual(
            runtime_active.json()["detail"]["code"],
            "unsafe_rewind_active",
        )
        self.assertEqual(durable_active.status_code, 409)
        self.assertEqual(
            durable_active.json()["detail"]["code"],
            "unsafe_rewind_active",
        )
        self.assertEqual(backend.rewind_snapshot_calls, 0)
        self.assertEqual(self.runtime.operations, [])

    async def test_rewind_endpoint_recomputes_native_distance_inside_pane_lock(self):
        backend = FakeCodexRewindBackend()
        backend.rewind_points = [
            {
                "receipt": "a" * 64,
                "turn_id": "turn-one",
                "text": "问题 ONE",
                "native_index": 0,
                "native_from_end": 1,
            },
            {
                "receipt": "b" * 64,
                "turn_id": "turn-two",
                "text": "问题 TWO",
                "native_index": 1,
                "native_from_end": 0,
            },
        ]
        self.runtime.ansi_text = "» \x1b[2mAsk Codex anything\x1b[22m"
        client = self.rewind_client(backend)
        lock = pane_submission_lock("fake:contract:p1")
        await lock.acquire()
        request = asyncio.create_task(client.post(
            "/term/runtime/panes/fake:contract:p1/rewind",
            json=self.rewind_payload(backend),
        ))
        try:
            await asyncio.sleep(0)
            self.assertFalse(request.done())
            self.assertEqual(
                backend.rewind_snapshot_calls,
                0,
                "rewind snapshot must be read only after the pane lock is acquired",
            )
            backend.rewind_points = [
                {
                    "receipt": "a" * 64,
                    "turn_id": "turn-one",
                    "text": "问题 ONE",
                    "native_index": 0,
                    "native_from_end": 2,
                },
                {
                    "receipt": "c" * 64,
                    "turn_id": "turn-middle",
                    "text": "问题 MIDDLE",
                    "native_index": 1,
                    "native_from_end": 1,
                },
                {
                    "receipt": "b" * 64,
                    "turn_id": "turn-two",
                    "text": "问题 TWO",
                    "native_index": 2,
                    "native_from_end": 0,
                },
            ]
        finally:
            lock.release()
        try:
            response = await request
        finally:
            await client.aclose()

        self.assertEqual(response.status_code, 200)
        self.assertEqual(backend.rewind_snapshot_calls, 1)
        self.assertEqual(
            self.runtime.operations,
            [(
                "send_keys",
                "fake:contract:p1",
                (
                    "Right",
                    "Escape",
                    "Escape",
                    "Left",
                    "Left",
                    "Enter",
                ),
            )],
        )

    async def test_rewind_endpoint_ignores_unrelated_plain_screen_revision_drift(self):
        backend = FakeCodexRewindBackend()
        self.runtime.ansi_text = "» \x1b[2mExplain this codebase\x1b[22m"
        payload = self.rewind_payload(backend)
        self.runtime.text = "plain screen changed"
        client = self.rewind_client(backend)
        try:
            response = await client.post(
                "/term/runtime/panes/fake:contract:p1/rewind",
                json=payload,
            )
        finally:
            await client.aclose()

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            self.runtime.operations[-1],
            (
                "send_keys",
                "fake:contract:p1",
                (
                    "Right",
                    "Escape",
                    "Escape",
                    "Left",
                    "Left",
                    "Enter",
                ),
            ),
        )

    async def test_cli_choice_keys_skip_prompt_fence_and_reject_stale_screen(self):
        payload = {
            "pane_id": "fake:contract:p1",
            "keys": ["Enter"],
            "interaction": True,
            "expected_revision": 1,
            "expected_screen_token": choice_screen_token("fake:contract:p1", "fixture"),
        }
        with patch("routers.runtime.arm_manual_submission_fence") as fence:
            selected = await self.client.post("/term/runtime/keys", json=payload)
            self.assertEqual(selected.status_code, 200)
            fence.assert_not_called()
        self.assertEqual(
            self.runtime.operations[-1],
            ("send_keys", "fake:contract:p1", ("Enter",)),
        )

        self.runtime.revision = 0
        revision_zero_payload = {**payload, "expected_revision": 0}
        selected = await self.client.post(
            "/term/runtime/keys",
            json=revision_zero_payload,
        )
        self.assertEqual(selected.status_code, 200)

        atomic_rewind = {
            **revision_zero_payload,
            "keys": ["Left"] * 127 + ["Enter"],
        }
        with patch("routers.runtime.arm_manual_submission_fence") as fence:
            selected = await self.client.post(
                "/term/runtime/keys",
                json=atomic_rewind,
            )
            self.assertEqual(selected.status_code, 200)
            fence.assert_not_called()
        self.assertEqual(len(self.runtime.operations[-1][2]), 128)

        too_many_rewind_keys = {
            **revision_zero_payload,
            "keys": ["Left"] * 128 + ["Enter"],
        }
        rejected = await self.client.post(
            "/term/runtime/keys",
            json=too_many_rewind_keys,
        )
        self.assertEqual(rejected.status_code, 422)

        with self.assertRaisesRegex(CapabilityUnavailableError, "缺少 CLI 画面校验"):
            await self.client.post(
                "/term/runtime/keys",
                json={
                    "pane_id": "fake:contract:p1",
                    "keys": ["Left"],
                    "interaction": True,
                    "expected_revision": 0,
                },
            )

        sibling = fixture_pane(native="p2")
        self.runtime.panes[sibling.id] = sibling
        operation_count = len(self.runtime.operations)
        with self.assertRaisesRegex(CapabilityUnavailableError, "CLI 画面已变化"):
            await self.client.post(
                "/term/runtime/keys",
                json={
                    **revision_zero_payload,
                    "pane_id": sibling.id,
                },
            )
        self.assertEqual(
            len(self.runtime.operations),
            operation_count,
            "a pane-scoped screen token must not be reusable for another pane",
        )

        self.runtime.revision = 2
        with self.assertRaisesRegex(CapabilityUnavailableError, "CLI 画面已变化"):
            await self.client.post("/term/runtime/keys", json=payload)

        same_revision_payload = {**payload, "expected_revision": 2}
        self.runtime.text = "changed fixture"
        operation_count = len(self.runtime.operations)
        with self.assertRaisesRegex(CapabilityUnavailableError, "CLI 画面已变化"):
            await self.client.post("/term/runtime/keys", json=same_revision_payload)
        self.assertEqual(
            len(self.runtime.operations),
            operation_count,
            "a stale screen token must fail before terminal.keys even when revision is unchanged",
        )
        self.runtime.text = "fixture"

        invalid = {**payload, "expected_revision": 2, "keys": ["C-d"]}
        with self.assertRaisesRegex(CapabilityUnavailableError, "not allowlisted for CLI choice"):
            await self.client.post("/term/runtime/keys", json=invalid)

        for invalid_revision in (None, "2", 2.0, True):
            with self.subTest(invalid_revision=invalid_revision):
                self.runtime.revision = invalid_revision
                operation_count = len(self.runtime.operations)
                with self.assertRaisesRegex(CapabilityUnavailableError, "CLI 画面已变化"):
                    await self.client.post(
                        "/term/runtime/keys",
                        json={**payload, "expected_revision": 2},
                    )
                self.assertEqual(
                    len(self.runtime.operations),
                    operation_count,
                    "missing or non-integer live revisions must fail before terminal.keys",
                )

        self.runtime.revision = 2
        submit_payload = {
            **payload,
            "expected_revision": 2,
            "submit_prompt": True,
            "prompt_text": "restored prompt",
        }
        self.runtime.ansi_text = "» other native draft"
        before = list(self.runtime.operations)
        with patch("routers.runtime.arm_manual_submission_fence") as fence:
            with self.assertRaisesRegex(CapabilityUnavailableError, "草稿已变化"):
                await self.client.post("/term/runtime/keys", json=submit_payload)
            fence.assert_not_called()
        self.assertEqual(self.runtime.operations, before)
        self.runtime.ansi_text = "» restored prompt"
        with patch("routers.runtime.arm_manual_submission_fence") as fence:
            submitted = await self.client.post("/term/runtime/keys", json=submit_payload)
            self.assertEqual(submitted.status_code, 200)
            fence.assert_called_once()
            self.assertEqual(fence.call_args.args[2], "restored prompt")

        self.runtime.revision = 3
        with patch("routers.runtime.arm_manual_submission_fence") as fence:
            with self.assertRaisesRegex(CapabilityUnavailableError, "CLI 画面已变化"):
                await self.client.post("/term/runtime/keys", json=submit_payload)
            fence.assert_not_called()

        invalid_submit = {
            **submit_payload,
            "expected_revision": 3,
            "prompt_text": "",
        }
        invalid_response = await self.client.post("/term/runtime/keys", json=invalid_submit)
        self.assertEqual(invalid_response.status_code, 422)

        with patch("routers.runtime.arm_manual_submission_fence") as fence:
            normal = await self.client.post(
                "/term/runtime/keys",
                json={"pane_id": "fake:contract:p1", "keys": ["Enter"]},
            )
            self.assertEqual(normal.status_code, 200)
            fence.assert_called_once()

    async def test_health_create_and_close_are_runtime_neutral(self):
        health = await self.client.get("/term/runtime/health")
        self.assertEqual(health.status_code, 200)
        self.assertTrue(health.json()["runtimes"][0]["available"])
        workspace = await self.client.post(
            "/term/runtime/workspaces", json={"runtime": "fake", "cwd": "/tmp", "label": "contract"}
        )
        self.assertEqual(workspace.status_code, 200)
        pane = await self.client.post(
            "/term/runtime/panes",
            json={
                "runtime": "fake", "workspace_id": "contract", "command": "codex",
                "cwd": "/tmp", "label": "same",
            },
        )
        self.assertEqual(pane.status_code, 200)
        self.assertEqual(self.runtime.operations[-1], ("create_pane", "contract", "codex", "/tmp", "same"))
        fresh = await self.client.post(
            "/term/runtime/panes",
            json={"runtime": "fake", "workspace_id": None, "command": "codex", "cwd": "/tmp", "label": "fresh"},
        )
        self.assertEqual(fresh.status_code, 200)
        self.assertEqual(self.runtime.operations[-1], ("create_pane", None, "codex", "/tmp", "fresh"))
        invalid = await self.client.post(
            "/term/runtime/panes",
            json={"runtime": "fake", "workspace_id": "", "command": "codex", "cwd": "/tmp"},
        )
        self.assertEqual(invalid.status_code, 422)

        closed = await self.client.request(
            "DELETE", "/term/runtime/workspaces",
            json={"runtime": "fake", "workspace_id": "contract"},
        )
        self.assertEqual(closed.status_code, 200)

    async def test_worktree_routes_preserve_workspace_and_named_session_scope(self):
        listed = await self.client.get(
            "/term/runtime/worktrees",
            params={
                "runtime": "fake",
                "runtime_session": "contract",
                "workspace_id": "w1",
            },
        )
        self.assertEqual(listed.status_code, 200)
        self.assertEqual(self.runtime.operations[-1], ("list_worktrees", "w1"))

        created = await self.client.post(
            "/term/runtime/worktrees",
            json={
                "runtime": "fake",
                "runtime_session": "contract",
                "workspace_id": "w1",
                "branch": "fix/worktree-web",
                "base": "main",
                "path": "/tmp/worktrees/fixture-web",
                "label": "fixture-web",
            },
        )
        self.assertEqual(created.status_code, 200)
        self.assertEqual(
            self.runtime.operations[-1],
            (
                "create_worktree",
                "w1",
                "fix/worktree-web",
                "main",
                "/tmp/worktrees/fixture-web",
                "fixture-web",
            ),
        )

        opened = await self.client.post(
            "/term/runtime/worktrees/open",
            json={
                "runtime": "fake",
                "runtime_session": "contract",
                "workspace_id": "w1",
                "path": "/tmp/worktrees/fixture-open",
                "label": "fixture-open",
            },
        )
        self.assertEqual(opened.status_code, 200)
        self.assertEqual(
            self.runtime.operations[-1],
            ("open_worktree", "w1", "/tmp/worktrees/fixture-open", "fixture-open"),
        )

        invalid = await self.client.post(
            "/term/runtime/worktrees/open",
            json={
                "runtime": "fake",
                "workspace_id": "",
                "path": "/tmp/worktrees/fixture-open",
                "label": "fixture-open",
            },
        )
        self.assertEqual(invalid.status_code, 422)

    async def test_workspace_move_block_preserves_named_session_scope(self):
        response = await self.client.post(
            "/term/runtime/workspaces/move-block",
            json={
                "runtime": "fake",
                "runtime_session": "contract",
                "workspace_ids": ["w2", "w3"],
                "before_workspace_id": "w1",
            },
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["workspace_ids"], ["w2", "w3"])
        self.assertEqual(
            self.runtime.operations[-1],
            ("move_workspace_block", ("w2", "w3"), "w1"),
        )

        invalid = await self.client.post(
            "/term/runtime/workspaces/move-block",
            json={
                "runtime": "fake",
                "workspace_ids": [],
                "before_workspace_id": None,
            },
        )
        self.assertEqual(invalid.status_code, 422)

        traversal = await self.client.post(
            "/term/runtime/workspaces/move-block",
            json={
                "runtime": "herdr",
                "runtime_session": "../../../../../tmp/herdr-review-target",
                "workspace_ids": ["w1"],
                "before_workspace_id": None,
            },
        )
        self.assertEqual(traversal.status_code, 422)

    async def test_history_catalog_exposes_backend_canonical_new_commands(self):
        app = FastAPI()
        app.include_router(build_agents_router(self.terminal, build_default_registry()))
        client = httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://test",
        )
        try:
            expected = {
                "codex": "codex",
                "claude": "claude",
                "grok": "grok",
                "cursor": "cursor-agent --trust",
                "kimi": "kimi",
            }
            for backend, command in expected.items():
                with self.subTest(backend=backend):
                    response = await client.get(
                        "/term/runtime/history-sessions",
                        params={"backend": backend, "cwd": self.tmp.name},
                    )
                    self.assertEqual(response.status_code, 200)
                    self.assertEqual(response.json()["new_command"], command)
        finally:
            await client.aclose()

    async def test_runtime_rename_routes_stay_inside_selected_runtime(self):
        pane = await self.client.patch(
            "/term/runtime/panes/fake:contract:p1", json={"label": "Runtime Agent"}
        )
        self.assertEqual(pane.status_code, 200)
        self.assertEqual(self.runtime.operations[-1], ("rename_pane", "fake:contract:p1", "Runtime Agent"))
        workspace = await self.client.patch(
            "/term/runtime/workspaces",
            json={"runtime": "fake", "workspace_id": "w1", "label": "Runtime Workspace"},
        )
        self.assertEqual(workspace.status_code, 200)
        self.assertEqual(self.runtime.operations[-1], ("rename_workspace", "w1", "Runtime Workspace"))

    def test_runtime_failures_have_explicit_http_statuses(self):
        self.assertEqual(application_error_status(ResourceNotFoundError("missing")), 404)
        self.assertEqual(application_error_status(CapabilityUnavailableError("unsupported")), 409)
        self.assertEqual(application_error_status(RuntimeUnavailableError("Network Error")), 503)
        not_ready = CapabilityUnavailableError(
            "CLI still starting", code="herdr_agent_not_ready"
        )
        self.assertEqual(application_error_status(not_ready), 409)

    def test_thin_entrypoint_and_openapi_fixture(self):
        self.assertLessEqual(len((ROOT / "file-server/main.py").read_text(encoding="utf-8").splitlines()), 200)
        fixture = json.loads((ROOT / "scripts/fixtures/openapi-phase1.json").read_text(encoding="utf-8"))
        required = {
            "/term/runtime/snapshot", "/term/runtime/events", "/term/runtime/panes/{pane_id}",
            "/term/runtime/target", "/term/runtime/select", "/term/runtime/send", "/term/runtime/keys",
            "/term/runtime/interrupt", "/term/runtime/scroll", "/term/runtime/workspaces",
            "/term/runtime/health", "/term/runtime/panes",
        }
        self.assertTrue(required.issubset(fixture["paths"]))
        self.assertFalse(any(path.startswith(("/term/claude", "/term/codex", "/term/grok", "/term/tmux")) for path in fixture["paths"]))
        pane_schema = self.app.openapi()["components"]["schemas"]["PaneCreateRequest"]
        self.assertIn("label", pane_schema["properties"])
        self.assertNotIn("workspace_id", pane_schema.get("required", []))
        self.assertIn("/term/runtime/worktrees", self.app.openapi()["paths"])
        self.assertIn("/term/runtime/worktrees/open", self.app.openapi()["paths"])
        self.assertIn("/term/runtime/workspaces/move-block", self.app.openapi()["paths"])

    def test_production_runtime_contains_only_herdr_adapter(self):
        runtime_files = {path.name for path in (ROOT / "file-server/runtime").glob("*.py")}
        self.assertFalse(any(name.startswith("tmux_") for name in runtime_files))


if __name__ == "__main__":
    unittest.main(verbosity=2)
