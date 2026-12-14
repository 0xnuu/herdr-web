#!/usr/bin/env python3
"""A terminal event is not proof of success when it carries a provider error."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'file-server'))
from agent_backends.codex import CodexBackend
from agent_backends.base import SessionRef
from services import queue_completion as q
from routers.agents import authoritative_transcript_state, read_activity_payload
from runtime.models import RuntimePane


class FailureOutcomeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / 'rollout-test.jsonl'
        self.backend = CodexBackend(sessions_root=Path(self.tmp.name))
        self.session = SessionRef('codex', 'test', self.tmp.name, '/tmp', chat_history=str(self.path))
        self.error = {'message': 'Selected model is at capacity. Please try a different model.', 'codex_error_info': 'server_overloaded'}
        self.rows = [{'type':'session_meta','payload':{'id':'test','cwd':'/tmp'}},
                     self.event('task_started'),self.event('user_message',message='test task'),
                     self.event('task_complete',error=self.error,last_agent_message=None)]
        self.write()

    def event(self, kind, **kw):
        return {'type':'event_msg','payload':{'type':kind,'turn_id':'t1',**kw}}

    def write(self):
        self.path.write_text(''.join(json.dumps(r)+'\n' for r in self.rows))

    def test_transcript_shows_nested_error(self):
        out = self.backend.read_transcript(self.session)
        errors = [m for m in out['messages'] if m.get('severity') == 'error']
        self.assertEqual(len(errors),1)
        self.assertIn('capacity',errors[0]['raw_text'])
        self.assertEqual(out['state']['ui_status'],'blocked')

    def test_activity_does_not_report_failure_as_idle(self):
        self.assertEqual(q.read_session_activity('codex',self.session)['status'],'blocked')

    def test_failed_end_is_not_success_for_queue_or_manual_fence(self):
        out = q._completion_from_records('codex',self.rows,anchor='t1')
        self.assertEqual(out[0],'failed')
        self.assertEqual(q._turn_boundary_from_records('codex',self.rows)[0],'failed')

    def test_router_preserves_terminal_error_but_allows_fresh_retry(self):
        from dataclasses import replace
        pane=RuntimePane(id='herdr:test:p1',runtime='herdr',runtime_session='test',native_pane_id='p1',workspace_id='w1',tab_id='t1',cwd='/tmp',backend='codex',command='codex',status='idle')
        state=self.backend.read_transcript(self.session)['state']
        merged=authoritative_transcript_state(pane,self.backend,state)
        self.assertEqual(merged['ui_status'],'blocked'); self.assertFalse(merged['busy'])
        activity=read_activity_payload(pane,self.backend,self.session)['state']
        self.assertEqual(activity['ui_status'],'blocked'); self.assertFalse(activity['busy'])
        pane=replace(pane,status='working')
        self.assertEqual(authoritative_transcript_state(pane,self.backend,state)['ui_status'],'working')
        retry=read_activity_payload(pane,self.backend,self.session)['state']
        self.assertEqual(retry['ui_status'],'working'); self.assertIsNone(retry['error'])

    def test_error_payload_is_sanitized(self):
        from agent_backends.codex_outcomes import terminal_error
        error=terminal_error({'type':'task_complete','error':{'message':'API key: sk-example1234567890'}})
        self.assertNotIn('sk-example1234567890',error['raw_text'])
        fake='-----BEGIN PRIVATE KEY-----'+('Z'*2500)+'-----END PRIVATE KEY-----'
        self.assertNotIn('BEGIN',terminal_error({'type':'task_complete','error':{'message':fake}})['raw_text'])

    def test_new_turn_clears_current_error_but_keeps_history(self):
        self.rows.append(self.event('task_started')); self.write()
        self.assertEqual(q.read_session_activity('codex',self.session)['status'],'working')
        self.assertEqual(self.backend.read_transcript(self.session)['state']['ui_status'],'working')

    def test_non_capacity_errors_fail_and_null_error_succeeds(self):
        for error in ['unauthorized', {'message':'rate limit exceeded'}, {'message':'context window exceeded'}, {'code':'unknown_future_error'}, 0]:
            with self.subTest(error=error):
                rows=[self.event('task_complete',error=error)]
                self.assertEqual(q._completion_from_records('codex',rows,anchor='t1')[0],'failed')
        self.assertEqual(q._completion_from_records('codex',[self.event('task_complete',error=None)],anchor='t1')[0],'completed')

class OtherFailureTests(unittest.TestCase):
    def test_kimi_distinct_errors_are_not_dropped(self):
        from agent_backends.kimi import kimi_failure_projection
        notices,_=kimi_failure_projection([{'type':'error','message':'first failure'}, {'type':'error','message':'second failure'}])
        self.assertEqual(len(notices),2)
        self.assertEqual(len({n['uuid'] for n in notices.values()}),2)

    def test_kimi_error_without_text_remains_visible_and_blocked(self):
        from agent_backends.kimi import KimiBackend
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp)/'wire.jsonl'
            rows=[{'type':'turn.prompt','promptId':'p1','input':[{'type':'text','text':'test'}]},
                  {'type':'turn.ended','reason':'failed','error':{'message':'fixture provider error'}},
                  {'type':'error','message':'fixture provider error'},
                  {'type':'prompt.completed','reason':'failed'}]
            p.write_text(''.join(json.dumps(r)+'\n' for r in rows))
            session=SessionRef('kimi','test',tmp,tmp,chat_history=str(p))
            d=KimiBackend().read_transcript(session)
            errs=[m for m in d['messages'] if m.get('severity')=='error']
            self.assertEqual(len(errs),1)
            self.assertIn('fixture provider error',errs[0]['text'])
            self.assertEqual(d['state']['ui_status'],'blocked')
            self.assertFalse(d['state']['busy'])
            self.assertEqual(q.read_session_activity('kimi',session)['status'],'blocked')

if __name__ == '__main__': unittest.main()
