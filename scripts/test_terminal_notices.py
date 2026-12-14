#!/usr/bin/env python3
import asyncio
from pathlib import Path
import sys
import unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'file-server'))
from services.terminal_notices import screen_notice, enrich_terminal_notice

EMPTY='\x1b[2m› Ask Codex to do anything\x1b[0m\n  gpt-6-astra · /tmp'
class TerminalNoticeTests(unittest.TestCase):
    def test_grok_login_wait_is_visible_even_when_herdr_says_idle(self):
        screen = "If it doesn't open, click here to copy.\nCopying not working? Click here to show full URL.\nWaiting for approval...\nctrl+q quit"
        result = screen_notice('grok', screen, 'idle', 'p1')
        self.assertIsNotNone(result)
        self.assertTrue(result['requires_attention'])
        self.assertIn('登录', result['text'])
        self.assertNotIn('URL', result['text'])
        self.assertIsNone(screen_notice('grok', screen + '\n╭────────────╮\n│ ❯ typed   │\n╰────────────╯\nEnter:send', 'idle', 'p1'))

    def test_codex_update_menu_is_blocked_even_when_runtime_idle(self):
        text = "Update available · 0.156.1 → 0.157.0\n› 1. Update now (runs installer\n wrapped command)\n  2. Skip\n  3. Skip until next version\nenter continue · esc skip"
        for footer in ['enter continue · esc skip', 'Press enter to continue']:
            menu = text.replace('enter continue · esc skip', footer)
            notice = screen_notice('codex', menu, 'idle', 'p1')
            self.assertEqual(notice['code'], 'terminal_update_required')
            self.assertTrue(notice['requires_attention'])
            self.assertIsNone(screen_notice('codex', menu + '\n' + EMPTY, 'idle', 'p1'))
        self.assertIsNone(screen_notice('codex', text.replace('2. Skip', 'tool output'), 'idle', 'p1'))

    def test_current_warning_is_visible(self):
        result=screen_notice('codex','⚠ Selected model is at capacity.\n\n'+EMPTY,'idle','p1')
        self.assertIn('capacity',result['raw_text'])
        self.assertTrue(result['requires_attention'])

    def test_history_or_quoted_warning_is_not_current(self):
        for prefix in ['⚠ Selected model is at capacity.\n• A newer successful reply\n', '  └ Error: fake tool failure\n']:
            self.assertIsNone(screen_notice('codex',prefix+EMPTY,'idle','p1'))
        self.assertIsNone(screen_notice('codex','⚠ Selected model is at capacity.\n'+EMPTY,'working','p1'))

    def test_unrecognized_native_block_is_explicit(self):
        result=screen_notice('grok','Unrecognized interactive screen','blocked','p1')
        self.assertEqual(result['code'],'terminal_blocked')
        self.assertIn('原始终端',result['text'])
        result=screen_notice('grok','-----BEGIN PRIVATE KEY-----\n'+('synthetic-secret-line\n'*20)+'-----END PRIVATE KEY-----','blocked','p1')
        self.assertNotIn('synthetic',result['raw_text'])

    def test_warning_without_error_is_shown_without_inventing_failure(self):
        result=screen_notice('codex','⚠ Optional integration unavailable\n'+EMPTY,'idle','p1')
        self.assertFalse(result['requires_attention'])

class EnrichmentTests(unittest.IsolatedAsyncioTestCase):
    async def test_notice_prefetch_overlaps_work_and_still_rechecks_identity(self):
        from services.terminal_notices import prefetch_terminal_notice
        started = asyncio.Event()
        release = asyncio.Event()
        calls = []
        class Terminal:
            async def read(self, *args, **kwargs):
                calls.append('read')
                started.set()
                await release.wait()
                return {'text': '⚠ Selected model is at capacity.\n' + EMPTY}
            async def pane(self, *args):
                calls.append('pane')
                return {'id':'p1', 'status':'idle', 'agent_session_value':'new'}
        pane = {'id':'p1', 'backend':'codex', 'status':'idle', 'agent_session_value':'old'}
        terminal = Terminal()
        async with prefetch_terminal_notice(terminal, pane) as capture:
            await asyncio.wait_for(started.wait(), .5)
            self.assertEqual(calls, ['read'])
            release.set()
            result = await enrich_terminal_notice(terminal, pane, {'messages':[], 'state':{}}, capture=capture)
        self.assertEqual(calls, ['read', 'pane'])
        self.assertEqual(result['messages'], [], 'an old screen must not cross session identity')

    async def test_unused_notice_prefetch_is_cancelled(self):
        from services.terminal_notices import prefetch_terminal_notice
        started = asyncio.Event()
        stopped = asyncio.Event()
        class Terminal:
            async def read(self, *args, **kwargs):
                started.set()
                try:
                    await asyncio.Event().wait()
                finally:
                    stopped.set()
        async with prefetch_terminal_notice(Terminal(), {'id':'p1', 'backend':'codex'}) as capture:
            await asyncio.wait_for(started.wait(), .5)
        self.assertTrue(stopped.is_set())
        self.assertTrue(capture.done())

    async def test_read_failure_is_neutral_and_cannot_publish_old_screen(self):
        class Terminal:
            async def read(self,*a,**kw): return {'text':'⚠ old warning'}
            async def pane(self,*a): raise RuntimeError('gone')
        result=await enrich_terminal_notice(Terminal(),{'id':'p1','backend':'codex','status':'blocked'},{'state':{'status':'blocked'},'messages':[]})
        self.assertEqual(result['messages'][0]['code'],'terminal_unconfirmed')
        self.assertNotIn('old warning',result['messages'][0]['raw_text'])

    async def test_durable_working_wins_over_stale_screen(self):
        class Terminal:
            async def read(self,*a,**kw): raise AssertionError('must not read stale screen')
        payload={'state':{'ui_status':'working','busy':True},'messages':[]}
        self.assertIs(await enrich_terminal_notice(Terminal(),{'id':'p1','backend':'codex','status':'unknown'},payload),payload)


    async def test_visible_failure_enriches_transcript_and_clears_on_retry(self):
        pane={'id':'p1','backend':'codex','status':'idle','agent_session_value':'s1'}
        class Terminal:
            async def read(self,*a,**kw): return {'text':'⚠ Rate limit exceeded\n'+EMPTY}
            async def pane(self,*a): return dict(pane)
        terminal=Terminal()
        payload={'state':{'status':'idle','ui_status':'idle','busy':False},'messages':[]}
        result=await enrich_terminal_notice(terminal,pane,payload)
        self.assertEqual(result['state']['ui_status'],'blocked')
        self.assertEqual(len(result['messages']),1)
        pane['status']='working'
        result=await enrich_terminal_notice(terminal,pane,{'state':{'status':'working'},'messages':[]})
        self.assertEqual(result['messages'],[])

    async def test_changed_session_does_not_publish_other_sessions_notice(self):
        class Terminal:
            async def read(self,*a,**kw): return {'text':'⚠ Rate limit exceeded\n'+EMPTY}
            async def pane(self,*a): return {'id':'p1','status':'idle','agent_session_value':'new'}
        result=await enrich_terminal_notice(Terminal(),{'id':'p1','backend':'codex','status':'idle','agent_session_value':'old'},{'state':{},'messages':[]})
        self.assertEqual(result['messages'],[])

if __name__=='__main__':unittest.main()
