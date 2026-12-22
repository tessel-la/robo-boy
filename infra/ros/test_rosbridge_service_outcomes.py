"""Exercise the patched rosbridge service caller without calling any ROS service.

Run inside the ROS image after applying rosbridge_service_outcomes.patch.
The ordinary host suite skips these tests when ROS is not installed.
"""
from concurrent.futures import Future
from contextlib import ExitStack
from importlib.util import find_spec
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

if find_spec('rosbridge_library'):
    from rosbridge_library.capabilities.call_service import CallService
    from rosbridge_library.internal import services
else:
    services = None


@unittest.skipIf(services is None, 'Requires the patched ROS image')
class RosbridgeServiceOutcomeTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.client = Mock()
        self.client.wait_for_service.return_value = True
        self.stack.enter_context(patch.object(services, 'run_on_executor', return_value=self.client))
        self.stack.enter_context(patch.object(services, 'schedule_on_executor'))
        self.load_type = self.stack.enter_context(patch.object(services, 'get_service_class'))
        self.stack.enter_context(patch.object(services, 'get_service_request_instance'))
        self.populate = self.stack.enter_context(patch.object(services, 'args_to_service_request_instance'))
        self.node = Mock()
        self.node.resolve_service_name.side_effect = lambda name: name
        self.node.get_service_names_and_types.return_value = [('/reset', ['std_srvs/srv/Trigger'])]
        self.responses = []
        self.capability = SimpleNamespace(protocol=SimpleNamespace(log=Mock(), send=self.responses.append))

    def call(self, service='/reset', timeout=.01):
        services.ServiceCaller(service, {}, timeout, Mock(),
                               lambda exc: CallService._failure(self.capability, 'call', service, exc), self.node).run()
        self.assertEqual(len(self.responses), 1)
        return self.responses[0]

    def assert_not_started(self, response):
        self.assertEqual(response['roboboyWorkOutcome'], 'not_started')
        self.assertFalse(response['result'])
        self.client.call_async.assert_not_called()

    def test_unknown_service_reports_not_started(self):
        self.assert_not_started(self.call('/typo'))

    def test_missing_type_reports_not_started(self):
        self.load_type.side_effect = ImportError('No module named robot_msgs')
        self.assert_not_started(self.call())

    def test_invalid_arguments_report_not_started(self):
        self.populate.side_effect = ValueError('No such field')
        self.assert_not_started(self.call())

    def test_unavailable_service_reports_not_started(self):
        self.client.wait_for_service.return_value = False
        self.assert_not_started(self.call())

    def test_failures_once_submitted_never_claim_not_started(self):
        failed = Future()
        failed.set_exception(RuntimeError('Transport lost'))
        for name, outcome in (('send', dict(side_effect=RuntimeError('Transport lost during send'))),
                              ('timeout', dict(return_value=Future())), ('reply', dict(return_value=failed))):
            with self.subTest(name):
                self.responses.clear()
                self.client.call_async = Mock(**outcome)
                self.assertNotIn('roboboyWorkOutcome', self.call())
