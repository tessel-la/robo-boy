"""Exercise the patched rosbridge handlers without sending any ROS goals.

Run inside the ROS image after applying rosbridge_action_outcomes.patch.
The ordinary host suite skips these tests when ROS is not installed.
"""
from concurrent.futures import Future
from contextlib import ExitStack
from importlib.util import find_spec
from threading import Event, Thread
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

if find_spec('rosbridge_library'):
    from rosbridge_library.internal import actions
    from rosbridge_library.capabilities.send_action_goal import SendActionGoal
else:
    actions = None


@unittest.skipIf(actions is None, 'Requires the patched ROS image')
class RosbridgeActionOutcomeTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.client = Mock()
        self.client.wait_for_server.return_value = True
        self.stack.enter_context(patch.object(actions, 'ActionClient', return_value=self.client))
        self.load_type = self.stack.enter_context(patch.object(actions, 'get_action_class', return_value=object()))
        self.stack.enter_context(patch.object(actions, 'get_action_goal_instance', return_value=object()))
        self.populate = self.stack.enter_context(patch.object(actions, 'args_to_action_goal_instance'))
        self.stack.enter_context(patch.object(actions, 'expand_topic_name', return_value='/move'))
        self.responses = []
        protocol = SimpleNamespace(log=Mock(), send=self.responses.append)
        capability = SimpleNamespace(protocol=protocol)
        self.handler = actions.ActionClientHandler(
            '/move', 'example/action/Move', {}, Mock(),
            lambda exc: SendActionGoal._failure(capability, 'goal', '/move', exc), None, Mock())

    def assert_not_started(self):
        self.handler.run()
        self.assertEqual(len(self.responses), 1)
        self.assertEqual(self.responses[0]['roboboyWorkOutcome'], 'not_started')
        self.assertIs(self.responses[0]['result'], False)
        self.assertEqual(self.responses[0]['status'], 0)
        self.assertEqual(self.responses[0]['id'], 'goal')
        self.assertEqual(self.responses[0]['action'], '/move')

    def test_missing_type_never_submits_and_reports_not_started(self):
        self.load_type.side_effect = ImportError('No module named nav2_msgs')
        self.assert_not_started()
        self.client.send_goal_async.assert_not_called()
        self.assertIsNotNone(self.handler.send_goal_helper.result)

    def test_invalid_arguments_never_submit_and_report_not_started(self):
        self.populate.side_effect = ValueError('Invalid goal fields')
        self.assert_not_started()
        self.client.send_goal_async.assert_not_called()

    def test_missing_server_never_submits_and_disposes_client(self):
        self.client.wait_for_server.return_value = False
        self.assert_not_started()
        self.client.send_goal_async.assert_not_called()
        self.client.destroy.assert_called_once()

    def test_rejected_goal_reports_not_started(self):
        rejected = Future()
        rejected.set_result(SimpleNamespace(accepted=False))
        self.client.send_goal_async.return_value = rejected
        self.assert_not_started()
        self.client.send_goal_async.assert_called_once()
        self.client.destroy.assert_called_once()

    def test_failure_during_submission_never_claims_not_started(self):
        self.client.send_goal_async.side_effect = RuntimeError('Transport lost during send')
        self.handler.run()
        self.assertEqual(len(self.responses), 1)
        self.assertNotIn('roboboyWorkOutcome', self.responses[0])

    def test_failure_after_acceptance_never_claims_not_started(self):
        accepted, result = Future(), Future()
        result.set_result(RuntimeError('Result transport lost'))
        accepted.set_result(SimpleNamespace(accepted=True, get_result_async=lambda: result))
        self.client.send_goal_async.return_value = accepted
        self.handler.run()
        self.assertEqual(len(self.responses), 1)
        self.assertNotIn('roboboyWorkOutcome', self.responses[0])
        self.client.destroy.assert_called_once()

    def test_cancel_retries_for_a_dead_server_never_pile_up_and_stay_bounded(self):
        helper, release = actions.SendGoal(), Event()
        cancelled = Mock(add_done_callback=Mock(), done=release.is_set)
        helper.goal_handle = Mock(cancel_goal_async=Mock(return_value=cancelled))
        first = Thread(target=helper.cancel_goal)
        first.start()
        while not helper.goal_handle.cancel_goal_async.called:
            time.sleep(.001)
        helper.cancel_goal()  # Returns at once instead of waiting beside the first attempt.
        helper.goal_handle.cancel_goal_async.assert_called_once()
        release.set()
        first.join(5)
        self.assertFalse(first.is_alive())
        release.clear()
        helper.cancel_goal(timeout=.01)  # A lost cancel reply ends too, so a later retry can run.
        self.assertEqual(helper.goal_handle.cancel_goal_async.call_count, 2)
        actions.SendGoal().cancel_goal(timeout=.01)  # So does a goal that was never acknowledged.

    def test_accepted_goal_reports_its_ros_id(self):
        accepted = Future()
        accepted.set_result(SimpleNamespace(accepted=True, goal_id=SimpleNamespace(uuid=[0xab] * 16), get_result_async=Future))
        helper = actions.SendGoal()
        capability = SimpleNamespace(protocol=SimpleNamespace(send=self.responses.append))
        helper.accepted_cb = lambda goal: SendActionGoal._accepted(capability, 'goal', '/move', goal)
        helper.goal_response_cb(accepted)
        self.assertEqual(self.responses, [dict(op='action_accepted', id='goal', action='/move', goalId='ab' * 16)])

    def test_only_an_unknown_goal_ends_a_cancelled_goal(self):
        for code in (0, 1, 2, 3):
            with self.subTest(code=code):
                self.responses.clear()
                accepted, answer = Future(), Future()
                accepted.set_result(SimpleNamespace(accepted=True, get_result_async=Future, cancel_goal_async=lambda: answer))
                answer.set_result(SimpleNamespace(return_code=code))
                self.client.send_goal_async.return_value = accepted
                helper = self.handler.send_goal_helper
                running = Thread(target=self.handler.run, daemon=True)
                running.start()
                helper.cancel_goal()
                running.join(.1 if code != 2 else 5)
                self.assertEqual([r['roboboyWorkOutcome'] for r in self.responses], ['goal_unknown'] if code == 2 else [])
                helper.result = helper.result or RuntimeError('End the test thread')
                running.join(5)
