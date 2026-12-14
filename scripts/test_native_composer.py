"""Composer proofs from actual Herdr ANSI screens; never append to a draft."""
import sys
import unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "file-server"))
from services.native_composer import native_composer_state

FIXTURES = Path(__file__).parent / "fixtures/native-composer"

class ComposerTests(unittest.TestCase):
    def test_grok_build_placeholder_is_empty_without_consuming_identical_typed_words(self):
        text = (FIXTURES / 'grok-build-placeholder.ansi').read_text()
        self.assertEqual(native_composer_state('grok', text), {'state':'empty', 'text':''})
        typed = text.replace('38;2;86;89;96', '38;2;152;152;152')
        self.assertEqual(native_composer_state('grok', typed), {'state':'draft', 'text':'Type a message...'})

    def test_actual_empty_and_retained_drafts(self):
        for backend in ("kimi", "grok", "opencode"):
            with self.subTest(backend=backend):
                self.assertEqual(native_composer_state(backend, (FIXTURES / (backend + "-empty.ansi")).read_text())["state"], "empty")
                self.assertEqual(native_composer_state(backend, (FIXTURES / (backend + "-draft.ansi")).read_text()), {"state": "draft", "text": "QA retained draft"})

    def test_missing_truncated_and_plain_placeholder_fail_closed(self):
        import re
        for backend in ("kimi", "grok", "opencode"):
            self.assertEqual(native_composer_state(backend, "")['state'], "unknown")
            text = (FIXTURES / (backend + "-empty.ansi")).read_text()
            if backend == 'opencode':
                text = re.sub(r"\x1b\[[0-9;:]*m", "", text)
            else:
                text = text.split('╰')[0]
            self.assertEqual(native_composer_state(backend, text)['state'], "unknown")

    def test_opencode_post_turn_empty_block_has_no_placeholder(self):
        text = (FIXTURES / 'opencode-draft.ansi').read_text().replace('QA retained draft', ' ' * len('QA retained draft'))
        self.assertEqual(native_composer_state('opencode', text)['state'], 'empty')

    def test_overlay_cannot_reuse_an_old_empty_composer(self):
        for backend in ('kimi', 'grok', 'opencode'):
            text = (FIXTURES / (backend + '-empty.ansi')).read_text()
            self.assertEqual(native_composer_state(backend, text + '\nChoose an option\n1. Approve\n2. Deny')['state'], 'unknown')

    def test_opencode_placeholder_words_typed_in_normal_colour_are_draft(self):
        text = (FIXTURES / 'opencode-draft.ansi').read_text().replace('QA retained draft', 'Ask anything… "Fix broken tests"')
        self.assertEqual(native_composer_state('opencode', text)['state'], 'draft')

    def test_grok_live_suggestion_is_empty_but_identical_typed_text_is_a_draft(self):
        text = (FIXTURES / 'grok-suggestion.ansi').read_text()
        self.assertEqual(native_composer_state('grok', text), {'state':'empty','text':''})
        typed = text.replace('\x1b[3m', '')
        self.assertEqual(native_composer_state('grok', typed), {'state':'draft','text':'4 先写评估报告'})
        mixed = text.replace('\x1b[3m', '实际输入\x1b[3m')
        self.assertEqual(native_composer_state('grok', mixed), {'state':'draft','text':'实际输入'})
        self.assertEqual(native_composer_state('grok', text + '\nChoose an option\n1. Allow\n2. Deny')['state'], 'unknown')

    def test_opencode_sidebar_is_not_native_input(self):
        text = (FIXTURES / 'opencode-sidebar-empty.ansi').read_text()
        self.assertEqual(native_composer_state('opencode', text), {'state':'empty','text':''})

    def test_opencode_sidebar_text_below_border_is_not_draft(self):
        text = (FIXTURES / 'opencode-sidebar-footer.ansi').read_text()
        self.assertEqual(native_composer_state('opencode', text), {'state': 'empty', 'text': ''})

    def test_codex_particle_background_is_not_input(self):
        from services.pane_submission import codex_empty_composer_ansi, codex_composer_draft_matches_ansi
        text = (FIXTURES / 'codex-particles-empty.ansi').read_text()
        self.assertEqual(native_composer_state('codex', text), {'state': 'empty', 'text': ''})
        self.assertTrue(codex_empty_composer_ansi(text))
        typed = text.replace('\x1b[2m', '').replace('Ask Codex to do anything', 'QA real draft')
        self.assertEqual(native_composer_state('codex', typed), {'state': 'draft', 'text': 'QA real draft'})
        self.assertFalse(codex_empty_composer_ansi(typed))
        self.assertTrue(codex_composer_draft_matches_ansi(typed, 'QA real draft'))
        braille = typed.replace('QA real draft', 'QA ⠁ real draft')
        self.assertEqual(native_composer_state('codex', braille)['text'], 'QA ⠁ real draft')
        self.assertEqual(native_composer_state('codex', text + '\nChoose an option')['state'], 'unknown')
        self.assertEqual(native_composer_state('codex', '\n'.join(text.splitlines()[1:]))['state'], 'unknown')

    def test_codex_painted_input_preserves_leading_spaces_and_accepts_blank(self):
        text = (FIXTURES / 'codex-painted-draft.ansi').read_text()
        self.assertEqual(native_composer_state('codex', text), {'state':'draft','text':' qa'})
        self.assertEqual(native_composer_state('codex', text.replace('qa', '  '))['state'], 'empty')
        self.assertEqual(native_composer_state('codex', '› ordinary quoted text')['state'], 'unknown')
        self.assertEqual(native_composer_state('codex', text + '\nChoose an option')['state'], 'unknown')

if __name__ == '__main__': unittest.main()
