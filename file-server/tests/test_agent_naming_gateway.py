import json
import os
import stat
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import agent_naming


class AgentNamingGatewayTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.state = Path(self.temp.name) / "routing-state.json"
        self.state.write_text(
            json.dumps(
                {
                    "schema": 1,
                    "device": "mac-mini",
                    "revision": 1,
                    "routes": {
                        "mini-file-server": {
                            "fast": "opencode-go/deepseek-v4.1-flash",
                            "smart": "opencode-go/deepseek-v4-pro",
                            "long": "opencode-go/deepseek-v4-pro",
                        }
                    },
                }
            )
        )
        os.chmod(self.state, 0o600)
        self.patches = [
            mock.patch.object(agent_naming, "AI_ROUTING_STATE_PATH", self.state),
            mock.patch.object(agent_naming, "AI_TIER", "fast"),
            mock.patch.object(agent_naming, "AI_GATEWAY_URL", "http://127.0.0.1:8080/v1"),
            mock.patch.object(agent_naming, "AI_GATEWAY_KEY", "example-gateway-key"),
        ]
        for patch in self.patches:
            patch.start()

    def tearDown(self):
        for patch in reversed(self.patches):
            patch.stop()
        self.temp.cleanup()

    def test_reads_fixed_service_tier(self):
        self.assertEqual(
            agent_naming._read_private_model(),
            "opencode-go/deepseek-v4.1-flash",
        )

    def test_rejects_disabled_tier(self):
        data = json.loads(self.state.read_text())
        data["routes"]["mini-file-server"]["fast"] = None
        self.state.write_text(json.dumps(data))
        os.chmod(self.state, 0o600)
        with self.assertRaisesRegex(RuntimeError, "disabled"):
            agent_naming._read_private_model()

    def test_uses_gateway_chat_completions_once(self):
        response = mock.MagicMock()
        response.__enter__.return_value = response
        response.read.return_value = json.dumps(
            {"choices": [{"message": {"content": "Mini AI命名接入"}}]}
        ).encode()
        with mock.patch.object(agent_naming.urllib.request, "urlopen", return_value=response) as call:
            self.assertEqual(agent_naming._gateway_title("prompt"), "Mini AI命名接入")
        self.assertEqual(call.call_count, 1)
        request = call.call_args.args[0]
        body = json.loads(request.data)
        self.assertEqual(request.full_url, "http://127.0.0.1:8080/v1/chat/completions")
        self.assertEqual(body["model"], "opencode-go/deepseek-v4.1-flash")
        self.assertEqual(request.headers["Authorization"], "Bearer example-gateway-key")
        self.assertEqual(request.headers["X-ai-client"], "mini-file-server")

    def test_explicit_fallback_after_gateway_failure(self):
        evidence = "最近执行总结：\n- 修复 nginx 配置"
        with mock.patch.object(agent_naming, "_gateway_title", side_effect=RuntimeError("AI tier is disabled")):
            self.assertEqual(agent_naming.generate_title(evidence, "codex"), "修复 nginx 配置")


if __name__ == "__main__":
    unittest.main()
