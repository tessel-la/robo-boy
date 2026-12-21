"""Policy and real multi-WebSocket tests; no ROS installation required."""
import base64
import asyncio
import json
import contextlib
import io
import os
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path

import tornado.httpserver
import tornado.httpclient
import tornado.netutil
import tornado.testing
import tornado.web
import tornado.websocket

from control_gateway import Authority, application, monitor_runner, parse_args, BT_COMMAND, BT_STATUS, NATIVE_BT_COMMAND, STATUS_TOPIC, EXTERNAL_STATE, EXTERNAL_PREFIX


class ConfigurationTests(unittest.TestCase):
    def test_defaults_environment_and_cli_overrides(self):
        with patch.dict(os.environ, {}, clear=True):
            args = parse_args([])
            self.assertEqual((args.control_locking, args.idle_seconds), ('true', 120))
        with patch.dict(os.environ, dict(ROBOBOY_CONTROL_LOCKING_ENABLED='false', ROBOBOY_CONTROL_IDLE_SECONDS='0')):
            args = parse_args([])
            self.assertEqual((args.control_locking, args.idle_seconds), ('false', 0))
            args = parse_args(['--control-locking', 'true', '--idle-seconds', '60'])
            self.assertEqual((args.control_locking, args.idle_seconds), ('true', 60))

    def test_observer_services_from_environment_and_cli(self):
        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(parse_args([]).observer_services, '')
        with patch.dict(os.environ, dict(ROBOBOY_CONTROL_OBSERVER_SERVICES='/camera/status, /calibration/*')):
            self.assertEqual(parse_args([]).observer_services, '/camera/status, /calibration/*')
            self.assertEqual(parse_args(['--observer-services', '/**/status']).observer_services, '/**/status')

    def test_invalid_configuration_fails_startup(self):
        for variable, values in (
            ('ROBOBOY_CONTROL_LOCKING_ENABLED', ('yes', '0', '')),
            ('ROBOBOY_CONTROL_IDLE_SECONDS', ('-1', 'NaN', 'inf', '1e308', 'forever', '')),
            ('ROBOBOY_CONTROL_OBSERVER_SERVICES', ('camera/status', '/camera/stat*', '/camera//status', '/camera/~status', '/', '/a b')),
        ):
            for value in values:
                with self.subTest(variable=variable, value=value), patch.dict(os.environ, {variable: value}, clear=True):
                    with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as error:
                        parse_args([])
                    self.assertEqual(error.exception.code, 2)


class AuthorityTests(unittest.TestCase):
    def setUp(self):
        self.now = 0
        self.reset()

    def reset(self, **options):
        self.authority = Authority(clock=lambda: self.now, **options)
        self.sent, self.forwarded, self.closed = {}, {}, []
        self.a, self.b = self.add(), self.add()
        self.runner()

    def add(self):
        sent, forwarded = [], []
        client = self.authority.add(sent.append, forwarded.append, lambda: self.closed.append(client))
        self.sent[client], self.forwarded[client] = sent, forwarded
        return client

    def runner(self, state='idle', session=None, work=0):
        self.authority.runner_status(dict(protocolVersion=1, state=state, sessionId=session, activeWork=work, runnerId='runner'))

    def control(self, client, action, **extra):
        self.authority.receive(client, dict(op='roboboy_control', action=action, token=self.authority.token, **extra))

    def command(self, client, op='publish', **extra):
        self.authority.receive(client, dict(op=op, controlToken=self.authority.token, **extra))

    def goal(self, client, request='goal'):
        self.command(client, op='send_action_goal', id=request, action='/move', action_type='example/action/Move', args={})

    def test_atomic_acquisition_and_read_only_sessions(self):
        self.control(self.a, 'acquire')
        first = self.authority.token
        self.control(self.b, 'acquire')
        self.assertEqual((self.authority.owner, self.authority.token), (self.a, first))
        self.command(self.b, topic='/cmd_vel', msg={})
        self.command(self.b, 'call_service', id='read', service='/rosapi/topics')
        self.command(self.b, 'call_service', id='write', service='/rosapi/set_param')
        self.assertEqual([m['id'] for m in self.forwarded[self.b]], ['read'])
        self.assertFalse(next(m for m in self.sent[self.b] if m.get('id') == 'write')['result'])
        self.command(self.a, topic='/cmd_vel', msg={})
        self.assertEqual(self.forwarded[self.a][-1]['topic'], '/cmd_vel')

    def test_observers_can_read_recordings_without_mutating_the_recorder(self):
        for action in ('status', 'folders', 'start', 'stop'):
            self.command(self.b, topic='/roboboy/recorder/command', msg=dict(data=json.dumps(dict(version=1, id=action, action=action))))
        self.assertEqual([json.loads(message['msg']['data'])['action'] for message in self.forwarded[self.b]], ['status', 'folders'])

    def native_status(self, state=None, work=0, request=None, host='native', **extra):
        sequence = getattr(self, 'native_sequence', 0) + 1
        self.native_sequence = sequence
        event = dict(protocolVersion=2, hostId=host, sequence=sequence, activeWork=work,
                     type=extra.pop('type', 'response' if request else 'snapshot'), **extra)
        if state is not None:
            event['session'] = dict(id='native-session', state=state)
        if request:
            event.update(requestId=request, ok=True)
        self.authority.native_status(event)
        return event

    def native_command(self, command, request='native-request', **extra):
        self.command(self.a, topic=NATIVE_BT_COMMAND, msg=dict(data=json.dumps(dict(
            protocolVersion=2, requestId=request, command=command, sessionId='native-session', **extra))))

    def finish_barriers(self):
        for (client, id), message in list(self.authority.pending.items()):
            if id.startswith('control-barrier-'):
                self.authority.upstream(client, dict(op='service_response', id=id, result=True))

    def test_native_commands_require_discovery_and_reserve_before_acknowledgement(self):
        self.control(self.a, 'acquire')
        self.native_command('start')
        self.assertFalse(self.forwarded[self.a])
        self.native_status('loaded')
        self.native_command('start')
        self.assertTrue(self.authority.native_pending)
        self.control(self.a, 'transfer', target=self.b)
        self.assertEqual(self.authority.owner, self.a)
        self.authority.disconnect(self.a)
        self.finish_barriers()
        self.runner()
        self.control(self.b, 'acquire')
        self.assertIsNone(self.authority.owner)
        self.assertTrue(self.authority.draining)
        self.native_status('running', request='native-request')
        self.assertTrue(self.authority.native_busy)
        self.native_status('completed')
        self.control(self.b, 'acquire')
        self.assertEqual(self.authority.owner, self.b)

    def test_native_release_stops_tree_and_waits_for_terminal_ros_goals(self):
        stopped = []
        self.authority.runner_send = stopped.append
        self.native_status('loaded')
        self.control(self.a, 'acquire')
        self.native_command('start')
        self.native_status('running', request='native-request')
        self.control(self.a, 'release')
        self.finish_barriers()
        self.assertTrue(any(message.get('topic') == NATIVE_BT_COMMAND and
            json.loads(message['msg']['data'])['command'] == 'stop' for message in stopped))
        self.native_status('stopped', work=1)
        self.runner()
        self.control(self.b, 'acquire')
        self.assertIsNone(self.authority.owner)
        self.assertTrue(self.authority.work_busy)
        self.native_status('stopped', work=0)
        self.control(self.b, 'acquire')
        self.assertEqual(self.authority.owner, self.b)

    def test_native_start_acknowledged_after_release_is_stopped(self):
        stopped = []
        self.authority.runner_send = stopped.append
        self.native_status('loaded')
        self.control(self.a, 'acquire')
        self.native_command('start')
        self.control(self.a, 'release')
        self.finish_barriers()
        self.assertFalse(stopped)
        self.native_status('running', request='native-request')
        self.assertEqual(json.loads(stopped[-1]['msg']['data'])['command'], 'stop')
        self.native_status('stopped', work=1)
        count = len(stopped)
        self.native_status('stopped', work=1)
        self.assertEqual(len(stopped), count)  # No response/stop feedback loop.
        self.assertTrue(self.authority.draining)
        self.native_status('stopped')
        self.assertFalse(self.authority.draining)

    def test_disconnected_native_run_can_be_adopted_only_to_stop_it(self):
        stopped = []
        self.authority.runner_send = stopped.append
        self.native_status('loaded')
        self.control(self.a, 'acquire')
        self.native_command('start')
        self.native_status('running', request='native-request')
        self.authority.disconnect(self.a)
        self.finish_barriers()
        self.assertFalse(stopped)  # Host ownership survives browser closure.
        self.control(self.b, 'acquire')
        self.assertIsNone(self.authority.owner)
        self.assertTrue(self.authority.adoptable())
        self.control(self.b, 'adopt')
        self.command(self.b, topic='/cmd_vel', msg={})
        self.assertFalse(self.forwarded[self.b])
        self.command(self.b, topic=NATIVE_BT_COMMAND, msg=dict(data=json.dumps(dict(
            protocolVersion=2, requestId='stop', command='stop', sessionId='native-session'))))
        self.assertEqual(self.forwarded[self.b][-1]['topic'], NATIVE_BT_COMMAND)
        self.native_status('stopped', work=1, request='stop')
        self.assertTrue(self.authority.managing)
        self.native_status('stopped')
        self.assertFalse(self.authority.managing)

    def test_native_runner_loss_restart_and_replay_cannot_release_work(self):
        self.native_status('running', work=1)
        old = self.native_status('stopped', work=1)
        self.native_status('running')
        self.authority.native_status({**old, 'activeWork': 0})
        self.assertTrue(self.authority.native_busy)
        self.now += 11
        self.authority.tick_expiry()
        self.runner()
        self.assertFalse(self.authority.adoptable())
        self.control(self.b, 'acquire')
        self.assertIsNone(self.authority.owner)
        self.native_status(host='new-native')
        self.assertIn('runner restarted', self.authority.fault)
        self.control(self.b, 'acquire')
        self.assertIsNone(self.authority.owner)

    def test_native_observation_and_malformed_status_cannot_clear_a_run(self):
        self.native_status('running')
        self.native_status(type='observation')
        self.assertTrue(self.authority.native_busy)
        for work in (-1, True, None, '0'):
            self.authority.native_status(dict(protocolVersion=2, hostId='native', sequence=100, activeWork=work))
        self.assertTrue(self.authority.native_busy)

    def test_native_status_cannot_be_forged_by_public_clients(self):
        self.control(self.a, 'acquire')
        for client in (self.a, self.b):
            for operation in ('advertise', 'unadvertise', 'publish'):
                self.command(client, op=operation, topic='/robo_boy/bt/events', msg=dict(data='{}'))
            self.assertFalse(self.forwarded[client])

    def test_native_replayed_mutation_is_rejected(self):
        self.native_status('loaded')
        self.control(self.a, 'acquire')
        self.native_command('start')
        self.native_status('completed', request='native-request')
        count = len(self.forwarded[self.a])
        self.native_command('start')
        self.assertEqual(len(self.forwarded[self.a]), count)

    def test_robot_side_switch_stops_native_runs_and_reserves_cancelling_goals(self):
        self.reset(external_lock=True)
        self.authority.external_state(dict(version=1, controllerId='robot', sequence=1, allowControl=True))
        stopped = []
        self.authority.runner_send = stopped.append
        self.native_status('running', work=1)
        self.authority.external_state(dict(version=1, controllerId='robot', sequence=2, allowControl=False))
        self.assertEqual(json.loads(stopped[-1]['msg']['data'])['command'], 'stop')
        self.native_status('stopped', work=1)
        self.assertTrue(self.authority.draining)
        self.native_status('stopped')
        self.assertFalse(self.authority.draining)

    def test_observers_can_read_native_tree_runtimes_without_commanding_them(self):
        for command in ('discover', 'status', 'validate', 'load', 'start', 'set_enabled'):
            self.command(self.b, topic=NATIVE_BT_COMMAND, msg=dict(data=json.dumps(dict(protocolVersion=2, requestId=command, command=command))))
        self.assertEqual([json.loads(message['msg']['data'])['command'] for message in self.forwarded[self.b]], ['discover', 'status'])

    def test_native_parameter_reads_are_observer_safe_even_without_a_ready_runner(self):
        self.authority.runner_ready = False
        for suffix, service_type in (('list_parameters', 'ListParameters'), ('get_parameters', 'GetParameters'),
                                     ('describe_parameters', 'DescribeParameters'), ('get_parameter_types', 'GetParameterTypes')):
            self.command(self.b, 'call_service', id=suffix, service='/controller/' + suffix,
                         type='rcl_interfaces/srv/' + service_type, args={})
        self.assertEqual(len(self.forwarded[self.b]), 4)
        self.assertFalse(self.authority.pending)

    def test_parameter_read_names_do_not_open_other_services_or_action_internals(self):
        for index, (service, service_type) in enumerate((
            ('/controller/get_parameters', 'std_srvs/srv/Trigger'),
            ('/controller/get_parameters', None),
            ('/controller/start', None),
            ('/get_parameters', 'rcl_interfaces/srv/GetParameters'),
            ('/move/_action/get_parameters', 'rcl_interfaces/srv/GetParameters'),
            ('/controller/set_parameters', 'rcl_interfaces/srv/GetParameters'),
        )):
            self.command(self.b, 'call_service', id=str(index), service=service, type=service_type, args={})
        self.assertFalse(self.forwarded[self.b])

    def test_native_parameter_writes_require_ownership_and_remain_tracked(self):
        self.reset(observer_services='/**')
        for suffix, service_type in (('set_parameters', 'SetParameters'), ('set_parameters_atomically', 'SetParametersAtomically')):
            self.command(self.b, 'call_service', id='observer-' + suffix, service='/controller/' + suffix,
                         type='rcl_interfaces/srv/' + service_type, args={})
        self.assertFalse(self.forwarded[self.b])
        self.control(self.a, 'acquire')
        self.command(self.a, 'call_service', id='update', service='/controller/set_parameters_atomically',
                     type='rcl_interfaces/srv/SetParametersAtomically', args={})
        self.assertIn((self.a, 'update'), self.authority.pending)
        self.assertEqual(self.forwarded[self.a][-1]['id'], 'update')

    def test_external_policy_parameters_can_be_read_but_never_changed_from_the_app(self):
        self.control(self.a, 'acquire')
        for client in (self.a, self.b):
            self.command(client, 'call_service', id='read', service=EXTERNAL_PREFIX + 'controller/get_parameters',
                         type='rcl_interfaces/srv/GetParameters', args={})
            self.command(client, 'call_service', id='write', service=EXTERNAL_PREFIX + 'controller/set_parameters_atomically',
                         type='rcl_interfaces/srv/SetParametersAtomically', args={})
            self.assertEqual([m['id'] for m in self.forwarded[client]], ['read'])

    def test_release_transfer_and_stale_tokens(self):
        self.control(self.a, 'acquire')
        stale = self.authority.token
        self.control(self.a, 'transfer', target=self.b)
        self.assertEqual(self.authority.owner, self.b)
        self.assertNotEqual(stale, self.authority.token)

        self.authority.receive(self.a, dict(op='publish', topic='/cmd_vel', msg={}, controlToken=stale))
        self.authority.receive(self.b, dict(op='publish', topic='/cmd_vel', msg={}, controlToken=stale))
        self.assertFalse(self.forwarded[self.a] or self.forwarded[self.b])
        self.control(self.b, 'release')
        self.control(self.a, 'acquire')
        self.assertNotEqual(stale, self.authority.token)

    def test_requests_are_deduplicated_private_and_can_be_denied_or_cancelled(self):
        self.control(self.a, 'acquire')
        token, expires, activity = self.authority.token, self.authority.expires, self.authority.activity
        self.control(self.b, 'request')
        request = self.authority.snapshot(self.b)['request']
        self.control(self.b, 'request')
        self.assertEqual(self.authority.snapshot(self.b)['request'], request)
        self.assertEqual(len(self.authority.snapshot(self.a)['requests']), 1)
        self.assertEqual(self.authority.snapshot(self.b)['requests'], [])
        self.assertEqual((self.authority.token, self.authority.expires, self.authority.activity), (token, expires, activity))
        self.control(self.b, 'approve', requestId=request['id'])
        self.assertEqual(self.authority.owner, self.a)
        self.control(self.a, 'deny', requestId=request['id'])
        self.assertEqual(self.authority.snapshot(self.b)['request']['state'], 'denied')
        self.control(self.b, 'request')
        new_request = self.authority.snapshot(self.b)['request']['id']
        self.control(self.a, 'approve', requestId=request['id'])
        self.assertIn(new_request, self.authority.control_requests)
        self.control(self.b, 'cancel_request', requestId=request['id'])
        self.assertIn(new_request, self.authority.control_requests)
        self.control(self.b, 'cancel_request', requestId=new_request)
        self.assertEqual(self.authority.snapshot(self.b)['request']['state'], 'cancelled')
        self.assertFalse(self.authority.control_requests)

    def test_approval_transfers_once_and_cancels_competing_requests(self):
        self.control(self.a, 'acquire')
        old = self.authority.token
        c = self.add()
        for client in (self.b, c):
            self.control(client, 'request')
        first, second = [self.authority.snapshot(client)['request']['id'] for client in (self.b, c)]
        self.control(self.a, 'approve', requestId=first)
        self.assertEqual(self.authority.owner, self.b)
        self.assertNotEqual(self.authority.token, old)
        self.assertEqual(self.authority.snapshot(self.b)['request']['state'], 'granted')
        self.assertEqual(self.authority.snapshot(c)['request']['state'], 'cancelled')
        self.authority.receive(self.a, dict(op='roboboy_control', action='approve', requestId=second, token=old))
        self.control(self.b, 'approve', requestId=second)
        self.assertEqual(self.authority.owner, self.b)

    def test_approval_waits_for_actions_and_persistent_work_but_denial_does_not(self):
        self.control(self.a, 'acquire')
        self.goal(self.a)
        self.control(self.b, 'request')
        request_id = self.authority.snapshot(self.b)['request']['id']
        self.control(self.a, 'approve', requestId=request_id)
        self.assertEqual(self.authority.owner, self.a)
        self.assertIn(request_id, self.authority.control_requests)
        self.authority.upstream(self.a, dict(op='action_result', id='goal', status=4))
        self.runner('running', 'tree', 1)
        self.control(self.a, 'approve', requestId=request_id)
        self.assertEqual(self.authority.owner, self.a)
        self.control(self.a, 'deny', requestId=request_id)
        self.assertEqual(self.authority.snapshot(self.b)['request']['state'], 'denied')
        self.control(self.b, 'request')
        request_id = self.authority.snapshot(self.b)['request']['id']
        self.runner()
        self.authority.runner_ready = False
        self.control(self.a, 'approve', requestId=request_id)
        self.assertEqual(self.authority.owner, self.a)
        self.runner()
        self.control(self.a, 'approve', requestId=request_id)
        self.assertEqual(self.authority.owner, self.b)

    def test_request_expiry_is_checked_before_approval_between_ticks(self):
        self.control(self.a, 'acquire')
        self.control(self.b, 'request')
        request_id = self.authority.snapshot(self.b)['request']['id']
        self.now = 60
        self.authority.expires = 70
        self.runner()
        self.control(self.a, 'approve', requestId=request_id)
        self.assertEqual(self.authority.owner, self.a)
        self.assertEqual(self.authority.snapshot(self.b)['request']['state'], 'expired')
        self.assertFalse(self.authority.control_requests)

    def test_request_disconnect_and_owner_expiry_cancel_decisions(self):
        self.control(self.a, 'acquire')
        self.control(self.b, 'request')
        self.authority.disconnect(self.b)
        self.assertFalse(self.authority.snapshot(self.a)['requests'])
        c = self.add()
        self.control(c, 'request')
        request_id = self.authority.snapshot(c)['request']['id']
        self.now = 10
        self.runner()
        self.authority.tick()
        self.assertIsNone(self.authority.owner)
        self.assertEqual(self.authority.snapshot(c)['request']['state'], 'cancelled')
        self.assertIn('heartbeat expired', self.authority.snapshot(c)['request']['message'])
        self.control(self.a, 'acquire')
        self.control(self.a, 'approve', requestId=request_id)
        self.assertEqual(self.authority.owner, self.a)
        self.control(c, 'request')
        self.authority.disconnect(self.a)
        self.assertEqual(self.authority.snapshot(c)['request']['state'], 'cancelled')

    def test_approved_handover_barrier_survives_old_owner_disconnect(self):
        self.control(self.a, 'acquire')
        self.command(self.a, topic='/cmd_vel', msg={})
        self.control(self.b, 'request')
        request_id = self.authority.snapshot(self.b)['request']['id']
        self.control(self.a, 'approve', requestId=request_id)
        self.assertEqual(self.authority.snapshot(self.b)['request']['state'], 'accepted')
        self.assertIsNone(self.authority.snapshot(self.b)['token'])
        self.authority.disconnect(self.a)
        barrier = self.forwarded[self.a][-1]['id']
        self.authority.upstream(self.a, dict(op='service_response', id=barrier, result=True))
        self.assertEqual(self.authority.owner, self.b)
        self.assertEqual(self.authority.snapshot(self.b)['request']['state'], 'granted')

    def test_disconnect_without_work_recovers_immediately(self):
        self.control(self.a, 'acquire')
        self.authority.disconnect(self.a)
        self.assertIsNone(self.authority.owner)
        self.assertIn(self.a, self.closed)
        self.control(self.b, 'acquire')
        self.assertEqual(self.authority.owner, self.b)

    def test_observer_read_write_failures_do_not_fault_or_revoke_another_owner(self):
        self.control(self.a, 'acquire')
        self.goal(self.a)
        token = self.authority.token
        def fail(_message):
            raise RuntimeError('Transient upstream failure')
        for message in (
            dict(op='subscribe', topic='/image'),
            dict(op='call_service', service='/rosapi/topics', id='read'),
            dict(op='publish', topic=BT_COMMAND, msg=dict(data=json.dumps(dict(protocolVersion=1, command='status')))),
        ):
            with self.subTest(op=message['op']):
                observer = self.add()
                self.authority.clients[observer]['forward'] = fail
                self.authority.receive(observer, message)
                self.assertFalse(self.authority.fault)
                self.assertEqual((self.authority.owner, self.authority.token), (self.a, token))
                self.assertIn((self.a, 'goal'), self.authority.pending)
                self.assertIn(observer, self.closed)
        self.command(self.a, topic='/cmd_vel', msg={})
        self.assertEqual(self.forwarded[self.a][-1]['topic'], '/cmd_vel')

    def test_failed_read_on_idle_owner_releases_without_latching_fault(self):
        self.control(self.a, 'acquire')
        def fail(_message):
            raise RuntimeError('Transient upstream failure')
        self.authority.clients[self.a]['forward'] = fail
        self.command(self.a, 'subscribe', topic='/image')
        self.assertFalse(self.authority.fault)
        self.assertIsNone(self.authority.owner)
        self.control(self.b, 'acquire')
        self.assertEqual(self.authority.owner, self.b)

    def test_unexpected_observer_control_error_is_connection_scoped(self):
        self.control(self.a, 'acquire')
        token = self.authority.token
        def fail(_client, _message):
            raise RuntimeError('Unexpected status handling error')
        self.authority.control = fail
        self.control(self.b, 'status')
        self.assertFalse(self.authority.fault)
        self.assertEqual((self.authority.owner, self.authority.token), (self.a, token))
        self.assertIn(self.b, self.closed)

    def test_failed_read_on_owner_with_work_still_fences_uncertain_work(self):
        self.control(self.a, 'acquire')
        self.goal(self.a)
        def fail(_message):
            raise RuntimeError('Lost transport with work')
        self.authority.clients[self.a]['forward'] = fail
        self.command(self.a, 'subscribe', topic='/image')
        self.assertTrue(self.authority.fault)
        self.assertIsNone(self.authority.token)
        self.assertEqual([item['name'] for item in self.authority.work()], ['/move'])
        self.control(self.b, 'acquire')
        self.assertNotEqual(self.authority.owner, self.b)

    def test_failed_commands_and_cancellation_keep_durable_recovery_fence(self):
        def fail(_message):
            raise TypeError('Upstream encoding or write failure')
        for command in (
            dict(op='publish', topic='/cmd_vel', msg={}),
            dict(op='call_service', service='/reset', id='reset'),
            dict(op='send_action_goal', action='/move', action_type='example/action/Move', id='goal'),
        ):
            with self.subTest(op=command['op']), tempfile.TemporaryDirectory() as directory:
                self.setUp()
                marker = Path(directory) / 'unconfirmed'
                self.authority.marker = marker
                self.control(self.a, 'acquire')
                self.authority.clients[self.a]['forward'] = fail
                self.command(self.a, **command)
                self.assertTrue(self.authority.fault)
                self.assertIsNone(self.authority.token)
                self.assertTrue(marker.exists())
                self.authority.tick()  # Repeated failed cancellations must not escape.
                self.control(self.b, 'acquire')
                self.assertNotEqual(self.authority.owner, self.b)
                self.assertTrue(Authority(marker).fault)

    def test_journal_failure_before_command_keeps_recovery_fence(self):
        self.control(self.a, 'acquire')
        def fail():
            raise OSError('Journal unavailable')
        self.authority.dirty = fail
        self.goal(self.a)
        self.assertTrue(self.authority.fault)
        self.assertIsNone(self.authority.token)
        self.assertFalse(self.forwarded[self.a])
        self.control(self.b, 'acquire')
        self.assertNotEqual(self.authority.owner, self.b)

    def test_lease_expiry_checked_before_each_command_and_no_auto_reacquisition(self):
        self.control(self.a, 'acquire')
        old = self.authority.token
        self.now = 10
        self.runner()
        self.authority.receive(self.a, dict(op='publish', topic='/cmd_vel', msg={}, controlToken=old))
        self.assertIsNone(self.authority.owner)
        self.assertFalse(self.forwarded[self.a])
        self.control(self.b, 'acquire')
        self.assertEqual(self.authority.owner, self.b)

    def test_heartbeat_does_not_prevent_idle_expiry(self):
        self.control(self.a, 'acquire')
        for self.now in range(1, 121):
            self.runner()
            self.control(self.a, 'heartbeat')
            if self.now % 20 == 0:
                self.control(self.b, 'request')
            self.authority.tick()
        self.assertIsNone(self.authority.owner)

    def test_configured_idle_expiry_checks_command_activity_between_ticks(self):
        self.reset(idle_seconds=60)
        self.control(self.a, 'acquire')
        self.now = 59
        self.authority.expires = 70
        self.runner()
        self.command(self.a, topic='/cmd_vel', msg={})
        self.now = 118
        self.authority.expires = 130
        self.runner()
        self.authority.tick()
        self.assertEqual(self.authority.owner, self.a)
        self.now = 119
        self.runner()
        self.command(self.a, topic='/cmd_vel', msg={})
        self.assertIsNone(self.authority.token)
        self.assertEqual(self.authority.reason, 'Control released after inactivity.')
        self.assertEqual(len([m for m in self.forwarded[self.a] if m['op'] == 'publish']), 1)
        self.assertEqual(self.authority.snapshot(self.b)['idleMs'], 60000)

    def test_indefinite_idle_still_recovers_on_heartbeat_loss_and_disconnect(self):
        self.reset(idle_seconds=0)
        self.control(self.a, 'acquire')
        for self.now in range(1, 601):
            self.runner()
            self.control(self.a, 'heartbeat')
        self.assertEqual(self.authority.owner, self.a)
        self.now += 10
        self.runner()
        self.authority.tick()
        self.assertIsNone(self.authority.owner)
        self.control(self.b, 'acquire')
        self.authority.disconnect(self.b)
        self.assertIsNone(self.authority.owner)

    def test_shared_control_allows_commands_from_both_clients_without_leases(self):
        self.reset(locking_enabled=False)
        for client in (self.a, self.b):
            self.command(client, topic='/cmd_vel', msg={})
            self.command(client, 'call_service', id='service', service='/reset')
            self.goal(client)
            self.assertEqual([m['op'] for m in self.forwarded[client]], ['publish', 'call_service', 'send_action_goal'])
            self.assertNotIn('controlToken', self.forwarded[client][0])
        self.assertEqual(len(self.authority.pending), 4)
        self.authority.disconnect(self.a)
        self.command(self.b, topic='/cmd_vel', msg={})
        self.assertEqual(self.authority.snapshot(self.b)['state'], 'available')
        self.assertFalse(self.authority.snapshot(self.b)['enabled'])
        self.assertIsNone(self.authority.owner)
        self.assertIsNone(self.authority.token)
        self.assertFalse(self.authority.draining)
        self.control(self.b, 'acquire')
        self.assertIn('disabled', self.authority.clients[self.b]['error'])
        self.authority.upstream(self.a, dict(op='action_result', id='goal', status=4))
        self.authority.upstream(self.a, dict(op='service_response', id='service', result=True))
        self.assertNotIn(self.a, self.authority.clients)

    def test_shared_control_keeps_validation_and_recovery_fences(self):
        self.reset(locking_enabled=False)
        self.command(self.a, topic=STATUS_TOPIC, msg={})
        self.command(self.a, topic='/cmd_vel', msg={}, latch=True)
        self.command(self.a, topic='relative', msg={})
        self.assertFalse(self.forwarded[self.a])
        self.goal(self.a)
        self.command(self.b, 'cancel_action_goal', id='goal', action='/move')
        self.assertFalse(self.forwarded[self.b])
        self.authority.upstream_lost(self.a)
        self.command(self.b, topic='/cmd_vel', msg={})
        self.assertEqual(self.authority.snapshot(self.b)['state'], 'blocked')
        self.assertFalse(self.forwarded[self.b])

    def test_shared_control_cannot_bypass_a_restart_journal(self):
        with tempfile.TemporaryDirectory() as directory:
            marker = Path(directory) / 'unconfirmed'
            marker.write_text('Unconfirmed work')
            self.reset(marker=marker, locking_enabled=False)
            self.command(self.a, topic='/cmd_vel', msg={})
            self.assertFalse(self.forwarded[self.a])
            self.assertEqual(self.authority.snapshot(self.a)['state'], 'blocked')

    def test_long_action_survives_idle_and_cancellation_requires_terminal_result(self):
        self.control(self.a, 'acquire')
        self.goal(self.a)
        self.control(self.a, 'transfer', target=self.b)
        self.assertEqual(self.authority.owner, self.a)
        for self.now in range(1, 181):
            self.runner()
            self.control(self.a, 'heartbeat')
            self.authority.tick()
        self.assertFalse(self.authority.draining)
        self.authority.disconnect(self.a)
        self.assertTrue(self.authority.draining)
        self.assertEqual(self.forwarded[self.a][-1]['op'], 'cancel_action_goal')
        self.control(self.b, 'acquire')
        self.assertIsNone(self.authority.owner)
        self.authority.upstream(self.a, dict(op='action_feedback', id='goal'))
        self.authority.upstream(self.a, dict(op='action_result', id='goal', status=2))
        self.assertTrue(self.authority.draining)
        self.authority.upstream(self.a, dict(op='action_result', id='goal', status=5, result=True))
        self.control(self.b, 'acquire')
        self.assertEqual(self.authority.owner, self.b)

    def test_pending_service_retained_and_ids_never_reused(self):
        self.control(self.a, 'acquire')
        self.command(self.a, 'call_service', id='service', service='/reset')
        self.control(self.a, 'release')
        self.control(self.b, 'acquire')
        self.assertTrue(self.authority.draining)
        self.authority.upstream(self.a, dict(op='service_response', id='service', result=False))
        self.assertTrue(self.authority.draining)
        self.authority.upstream(self.a, dict(op='service_response', id='service', result=True))
        self.control(self.a, 'acquire')
        self.command(self.a, 'call_service', id='service', service='/reset')
        self.assertEqual(len(self.forwarded[self.a]), 1)

    def test_action_admission_refusal_confirms_goal_never_started(self):
        self.goal(self.a)
        response = self.sent[self.a][-1]
        self.assertEqual(response, dict(op='action_result', id='goal', action='/move',
                                        result=False, status=0, values=self.authority.clients[self.a]['error'],
                                        roboboyWorkOutcome='not_started'))
        self.assertFalse(self.forwarded[self.a])
        self.assertFalse(self.authority.pending)

    def test_rejected_duplicate_goal_does_not_attest_pending_work_never_started(self):
        self.control(self.a, 'acquire')
        self.goal(self.a)
        self.goal(self.a)
        response = self.sent[self.a][-1]
        self.assertEqual(response['op'], 'action_result')
        self.assertEqual(response['status'], 0)
        self.assertFalse(response['result'])
        self.assertNotIn('roboboyWorkOutcome', response)
        self.assertEqual(len(self.forwarded[self.a]), 1)
        self.assertIn((self.a, 'goal'), self.authority.pending)

    def test_not_started_action_recovers_before_or_after_owner_loss_and_cleans_journal(self):
        for loss in ('release', 'disconnect', 'expiry'):
            for outcome_first in (False, True):
                with self.subTest(loss=loss, outcome_first=outcome_first), tempfile.TemporaryDirectory() as directory:
                    self.now = 0
                    marker = Path(directory) / 'unconfirmed'
                    self.reset(marker=marker)
                    self.control(self.a, 'acquire')
                    old_token = self.authority.token
                    self.goal(self.a)
                    self.assertTrue(marker.exists())
                    outcome = dict(op='action_result', id='goal', action='/move', result=False,
                                   status=0, roboboyWorkOutcome='not_started')
                    if outcome_first:
                        self.authority.upstream(self.a, outcome)
                    if loss == 'disconnect':
                        self.authority.disconnect(self.a)
                    elif loss == 'release':
                        self.control(self.a, 'release')
                    else:
                        self.now = 11
                        self.runner()
                        self.authority.tick()
                    if not outcome_first:
                        self.assertTrue(self.authority.draining)
                        self.authority.upstream(self.a, outcome)
                    self.assertEqual(self.authority.snapshot(self.b)['state'], 'available')
                    self.assertFalse(marker.exists())
                    self.assertFalse(self.authority.pending)
                    self.control(self.b, 'acquire')
                    self.assertEqual(self.authority.owner, self.b)
                    self.assertNotEqual(self.authority.token, old_token)

    def test_unknown_action_outcomes_and_invalid_attestations_keep_reservation(self):
        self.control(self.a, 'acquire')
        self.goal(self.a)
        self.authority.disconnect(self.a)
        for extra in ({}, {'roboboyWorkOutcome': 'unknown'},
                      {'roboboyWorkOutcome': 'not_started', 'action': '/other'},
                      {'roboboyWorkOutcome': 'not_started', 'result': True},
                      {'roboboyWorkOutcome': 'not_started', 'status': False}):
            self.authority.upstream(self.a, dict(dict(op='action_result', id='goal', action='/move',
                                                     result=False, status=0), **extra))
            self.assertTrue(self.authority.draining)
            self.assertEqual(len(self.authority.pending), 1)
        self.now = 86400
        self.runner()
        self.authority.tick()
        self.assertTrue(self.authority.draining)

    def test_not_started_attestation_must_match_and_cannot_arrive_from_a_client(self):
        self.control(self.a, 'acquire')
        self.command(self.a, 'call_service', id='service', service='/reset')
        self.goal(self.a)
        outcome = dict(op='service_response', id='service', service='/reset', result=False, roboboyWorkOutcome='not_started')
        for extra in (dict(service='/other'), dict(result=None), dict(roboboyWorkOutcome='unknown'), dict(id='goal')):
            self.authority.upstream(self.a, {**outcome, **extra})
        self.authority.receive(self.a, outcome)
        self.authority.receive(self.a, dict(op='action_result', id='goal', action='/move', status=0,
                                            result=False, roboboyWorkOutcome='not_started'))
        self.assertEqual(len(self.authority.pending), 2)
        self.authority.upstream(self.a, outcome)
        self.assertEqual(list(self.authority.pending), [(self.a, 'goal')])

    def test_goal_without_a_type_is_refused_because_rosbridge_would_never_answer(self):
        self.control(self.a, 'acquire')
        self.command(self.a, 'send_action_goal', id='goal', action='/move', args={})
        self.assertEqual(self.sent[self.a][-1]['roboboyWorkOutcome'], 'not_started')
        self.assertFalse(self.forwarded[self.a])
        self.assertFalse(self.authority.pending)

    def test_slow_service_times_out_for_the_session_but_releases_on_the_real_reply(self):
        self.control(self.a, 'acquire')
        self.command(self.a, 'call_service', id='slow', service='/calibrate')
        self.command(self.a, 'call_service', id='patient', service='/map', timeout=0)
        self.assertEqual([m['timeout'] for m in self.forwarded[self.a]], [3600, 3600])
        self.now = 4.9
        self.authority.tick()
        self.assertFalse([m for m in self.sent[self.a] if m['op'] == 'service_response'])
        for self.now in (5, 6):
            self.authority.tick()
        self.assertEqual([(m['id'], m['result']) for m in self.sent[self.a] if m['op'] == 'service_response'], [('slow', False)])
        self.assertEqual([w['late'] for w in self.authority.snapshot(self.a)['work']], [True, False])
        self.assertTrue(self.authority.upstream(self.a, dict(op='service_response', id='patient', result=True)))
        self.control(self.a, 'release')
        self.assertTrue(self.authority.draining)
        # The session already got its answer, so the late one only ends the reservation.
        self.assertFalse(self.authority.upstream(self.a, dict(op='service_response', id='slow', result=True)))
        self.assertEqual(self.authority.snapshot(self.b)['state'], 'available')

    def test_any_barrier_answer_completes_a_topic_handover(self):
        self.control(self.a, 'acquire')
        self.command(self.a, topic='/cmd_vel', msg={})
        self.control(self.a, 'release')
        barrier = next(iter(self.authority.pending))[1]
        self.assertEqual(self.authority.snapshot(self.b)['work'][0]['kind'], 'check')
        self.authority.upstream(self.a, dict(op='service_response', id=barrier, result=False, values='Timeout exceeded'))
        self.assertEqual(self.authority.snapshot(self.b)['state'], 'available')

    def clear(self, client, clear_id=None):
        self.control(client, 'clear_work', clearId=clear_id or self.authority.snapshot(client)['clearId'])

    def test_stuck_work_is_listed_and_cleared_only_as_confirmed(self):
        with tempfile.TemporaryDirectory() as directory:
            marker = Path(directory) / 'unconfirmed'
            self.reset(marker=marker)
            self.control(self.a, 'identify', label='Alice')
            self.control(self.a, 'acquire')
            self.goal(self.a)
            self.now = 60
            self.runner()
            self.authority.expires = 70
            # Working normally: listed for everyone, never clearable, not even by its owner.
            for client in (self.a, self.b):
                self.assertIsNone(self.authority.snapshot(client)['clearId'])
                self.clear(client, 'guess')
            self.assertEqual(self.authority.snapshot(self.b)['work'],
                             [dict(kind='action', name='/move', session='Alice', seconds=60, late=False, clearable=True)])
            self.authority.disconnect(self.a)
            self.now = 69.9
            self.assertIsNone(self.authority.snapshot(self.b)['clearId'])  # Cancellation gets its time first.
            self.now = 70
            self.runner()
            self.clear(self.b, 'stale')
            self.assertIn('changed', self.authority.clients[self.b]['error'])
            self.assertTrue(self.authority.pending)
            confirmed = self.authority.snapshot(self.b)['clearId']
            self.clear(self.b)
            self.assertEqual(self.authority.snapshot(self.b)['state'], 'available')
            self.assertFalse(marker.exists())
            self.assertIsNone(self.authority.owner)  # Clearing never grants control by itself.
            self.assertIn(self.a, self.closed)
            self.control(self.b, 'acquire')
            self.goal(self.b)
            self.clear(self.b, confirmed)
            self.assertTrue(self.authority.pending)

    def accepted_goal(self, client):
        self.goal(client)
        self.assertFalse(self.authority.upstream(client, dict(op='action_accepted', id='goal', action='/move', goalId='ab' * 16)))

    def answer(self, code, lost_id=None):
        lost_id = lost_id or next(iter(self.authority.lost))
        self.authority.goal_answer(dict(op='service_response', id='control-goal-' + lost_id, result=True, values=dict(return_code=code)))

    def goal_status(self, status, uuid=base64.b64encode(b'\xab' * 16).decode(), topic='/move/_action/status'):
        self.authority.goal_answer(dict(op='publish', topic=topic, msg=dict(status_list=[
            dict(status=status, goal_info=dict(goal_id=dict(uuid=uuid)))])))

    def test_accepted_goal_is_rechecked_by_id_after_a_restart_or_lost_connection(self):
        for cause in ('restart', 'lost'):
            for proof in ('unknown', 'status'):
                with self.subTest(cause=cause, proof=proof), tempfile.TemporaryDirectory() as directory:
                    marker, asked = Path(directory) / 'unconfirmed', []
                    self.now = 0
                    self.reset(marker=marker)
                    self.control(self.a, 'acquire')
                    self.accepted_goal(self.a)
                    if cause == 'restart':
                        self.reset(marker=marker)
                    else:
                        self.authority.upstream_lost(self.a)
                    self.authority.runner_send = asked.append
                    self.assertEqual(self.authority.snapshot(self.b)['state'], 'blocked')
                    self.assertEqual([(w['name'], w['checking'], w['clearable']) for w in self.authority.snapshot(self.b)['work']], [('/move', True, False)])
                    self.assertIsNone(self.authority.snapshot(self.b)['clearId'])
                    self.authority.tick()
                    self.authority.tick()  # At most one question every two seconds.
                    self.assertEqual([m['service'] for m in asked], ['/move/_action/cancel_goal'])
                    self.assertEqual(asked[0]['args']['goal_info']['goal_id']['uuid'], [0xab] * 16)
                    # "Already terminated" is also what a server says about a goal that is still cancelling.
                    for code in (0, 1, 3, 3):
                        self.answer(code)
                    self.assertEqual([m['op'] for m in asked[1:]], ['subscribe'])
                    self.goal_status(3)
                    self.goal_status(5, uuid=[1] * 16)
                    self.goal_status(5, topic='/other/_action/status')
                    self.assertTrue(self.authority.fault)
                    self.answer(2) if proof == 'unknown' else self.goal_status(5)
                    self.assertEqual(asked[-1]['op'], 'unsubscribe')
                    self.assertEqual(self.authority.snapshot(self.b)['state'], 'available')
                    self.assertFalse(marker.exists())

    def test_checking_ignores_malformed_and_stale_answers(self):
        self.control(self.a, 'acquire')
        self.accepted_goal(self.a)
        self.authority.upstream_lost(self.a)
        self.authority.runner_send = lambda _message: None
        lost_id = next(iter(self.authority.lost))
        self.authority.goal_answer(dict(op='service_response', id='control-goal-' + lost_id, result=False, values='Service does not exist'))
        self.answer(2, 'other')
        self.assertTrue(self.authority.fault)
        self.now = 10  # A server that never comes back needs a person.
        self.runner()
        self.clear(self.b)
        self.assertFalse(self.authority.fault)
        self.answer(2, lost_id)

    def test_restart_lists_each_item_and_only_checked_goals_leave_by_themselves(self):
        with tempfile.TemporaryDirectory() as directory:
            marker = Path(directory) / 'unconfirmed'
            self.reset(marker=marker)
            self.control(self.a, 'identify', label='Alice')
            self.control(self.a, 'acquire')
            self.accepted_goal(self.a)
            self.goal(self.a, 'unanswered')  # Submitted, but no server confirmed it: nothing to ask about.
            self.command(self.a, 'call_service', id='service', service='/reset')
            self.runner('running', 'tree', 1)
            self.reset(marker=marker)
            work = self.authority.snapshot(self.b)['work']
            self.assertEqual([(w['kind'], w['name'], w['session'], w['checking']) for w in work],
                             [('action', '/move', 'Alice', True), ('action', '/move', 'Alice', False),
                              ('service', '/reset', 'Alice', False), ('tree', '', '', False)])
            self.clear(self.b)
            self.assertEqual([w['checking'] for w in self.authority.snapshot(self.b)['work']], [True])
            self.assertEqual(self.authority.snapshot(self.b)['state'], 'blocked')
            # A second restart still knows what is left.
            self.reset(marker=marker)
            self.assertEqual([w['checking'] for w in self.authority.snapshot(self.b)['work']], [True])
            self.answer(2)
            self.assertFalse(marker.exists())

    def test_lost_connection_ends_a_topic_barrier_but_not_other_work(self):
        for work in (False, True):
            for cause in ('lost', 'write fails', 'restart'):
                with self.subTest(work=work, cause=cause), tempfile.TemporaryDirectory() as directory:
                    marker = Path(directory) / 'unconfirmed'
                    self.reset(marker=marker)
                    self.control(self.a, 'acquire')
                    self.command(self.a, topic='/cmd_vel', msg={})
                    if work:
                        self.command(self.a, 'call_service', id='service', service='/reset')
                    if cause == 'write fails':
                        def fail(_message):
                            raise RuntimeError('ROS bridge unavailable')
                        self.authority.clients[self.a]['forward'] = fail
                    self.control(self.a, 'release')
                    if cause == 'lost':
                        self.authority.upstream_lost(self.a)
                    elif cause == 'restart':
                        self.assertTrue(marker.exists())
                        self.reset(marker=marker)
                    self.assertEqual([w['name'] for w in self.authority.snapshot(self.b)['work']], ['/reset'] if work else [])
                    self.assertEqual(bool(self.authority.fault), work)
                    self.assertEqual(marker.exists(), work)
                    self.control(self.b, 'acquire')
                    self.assertEqual(self.authority.owner == self.b, not work)

    def test_unreadable_journal_blocks_until_a_person_clears_it(self):
        for content in ('Unconfirmed robot work\n', '', '{"version":1,"work":[]}', '{"work":[{"kind":"action"}]}', '[1]',
                        '{"work":[{"kind":"action","name":"/move","session":"","started":1,"goal":"xyz"}]}'):
            with self.subTest(content=content), tempfile.TemporaryDirectory() as directory:
                marker = Path(directory) / 'unconfirmed'
                marker.write_text(content)
                self.reset(marker=marker)
                self.assertEqual([w['kind'] for w in self.authority.snapshot(self.b)['work']], ['unknown'])
                self.clear(self.b)
                self.assertFalse(marker.exists())

    def test_live_goal_ends_when_its_server_restarted(self):
        self.control(self.a, 'acquire')
        self.accepted_goal(self.a)
        outcome = dict(op='action_result', id='goal', action='/move', status=0, result=False, roboboyWorkOutcome='goal_unknown')
        self.authority.receive(self.a, outcome)  # A session cannot claim it.
        self.authority.upstream(self.a, {**outcome, 'action': '/other'})
        self.assertTrue(self.authority.pending)
        self.authority.upstream(self.a, outcome)
        self.assertFalse(self.authority.pending)

    def test_every_fault_can_be_cleared_without_restarting_the_stack(self):
        def restart(directory):
            marker = Path(directory) / 'unconfirmed'
            marker.write_text('Unconfirmed robot work')
            self.reset(marker=marker)
        def lost_ros(_directory):
            self.goal(self.a)
            self.authority.upstream_lost(self.a)
        def failed_write(_directory):
            def fail(_message):
                raise RuntimeError('Write failed')
            self.authority.clients[self.a]['forward'] = fail
            self.command(self.a, topic='/cmd_vel', msg={})
        def runner_restart(_directory):
            self.runner('running', 'tree', 1)
            self.authority.runner_status(dict(protocolVersion=1, state='idle', sessionId=None, activeWork=0, runnerId='new'))
        for locking in (True, False):
            for cause in (restart, lost_ros, failed_write, runner_restart):
                with self.subTest(cause=cause.__name__, locking=locking), tempfile.TemporaryDirectory() as directory:
                    self.now = 0
                    self.reset(marker=Path(directory) / 'unconfirmed', locking_enabled=locking)
                    self.control(self.a, 'acquire')
                    cause(directory)
                    self.assertEqual(self.authority.snapshot(self.b)['state'], 'blocked')
                    self.assertTrue(self.authority.snapshot(self.b)['work'])
                    self.clear(self.b)
                    self.assertFalse(self.authority.fault)
                    self.assertFalse(self.authority.marker.exists())
                    self.assertNotEqual(self.authority.snapshot(self.b)['state'], 'blocked')

    def test_clearing_never_drops_a_persistent_tree_that_was_not_stopped(self):
        commands = []
        self.authority.runner_send = lambda message: commands.append(json.loads(message['msg']['data'])['command'])
        self.control(self.a, 'acquire')
        self.command(self.a, 'call_service', id='stuck', service='/reset')
        self.runner('running', 'tree', 1)
        self.authority.disconnect(self.a)
        self.now = 10
        self.runner('running', 'tree', 1)
        self.assertEqual([(w['kind'], w['clearable']) for w in self.authority.snapshot(self.b)['work']], [('service', True), ('tree', False)])
        self.clear(self.b)
        self.assertEqual(commands, [])
        self.assertTrue(self.authority.adoptable())
        self.assertIsNone(self.authority.snapshot(self.b)['clearId'])
        # Once someone takes it over and stops it, a tree that cannot confirm is clearable too.
        self.control(self.b, 'adopt')
        self.control(self.b, 'release')
        self.now = 20
        self.runner('idle', 'tree', 1)
        self.clear(self.b)
        self.assertEqual(commands[-1], 'abandon')
        self.assertTrue(self.authority.draining)  # Until the runner itself reports nothing left.
        self.runner('idle', 'tree', 0)
        self.assertEqual(self.authority.snapshot(self.b)['state'], 'available')

    def test_unacknowledged_tree_start_can_be_cleared(self):
        self.control(self.a, 'acquire')
        self.command(self.a, topic=BT_COMMAND, msg=dict(data=json.dumps(dict(protocolVersion=1, command='start', sessionId='tree', tree=dict(name='Dock', nodes=[])))))
        self.authority.disconnect(self.a)
        self.authority.upstream(self.a, dict(op='service_response', id=next(iter(self.authority.pending))[1], result=True))
        self.now = 10
        self.runner()
        self.assertEqual(self.authority.snapshot(self.b)['work'][0]['name'], 'Dock')
        self.clear(self.b)
        self.assertEqual(self.authority.snapshot(self.b)['state'], 'available')

    def test_native_tree_is_clearable_only_after_it_was_stopped(self):
        commands = []
        self.authority.runner_send = lambda message: commands.append(json.loads(message['msg']['data'])['command'])
        self.native_status('loaded')
        self.control(self.a, 'acquire')
        self.native_status('running', work=1)
        self.authority.disconnect(self.a)
        self.now = 9
        self.runner()
        self.native_status('running', work=1)
        self.now = 10
        self.assertFalse(self.authority.snapshot(self.b)['work'][0]['clearable'])
        self.assertIsNone(self.authority.snapshot(self.b)['clearId'])
        self.control(self.b, 'adopt')
        self.control(self.b, 'release')
        self.now = 18
        self.runner()
        self.native_status('stopped', work=1)
        self.now = 20
        self.clear(self.b)
        self.assertEqual(commands[-1], 'abandon')
        self.assertTrue(self.authority.draining)
        self.native_status('stopped', work=0)
        self.assertEqual(self.authority.snapshot(self.b)['state'], 'available')

    def test_unanswered_native_command_can_be_cleared(self):
        self.native_status('loaded')
        self.control(self.a, 'acquire')
        self.native_command('start')
        self.assertTrue(self.authority.native_pending)
        self.control(self.a, 'release')
        for message in list(self.authority.pending):
            self.authority.upstream(message[0], dict(op='service_response', id=message[1], result=True))
        self.now = 10
        self.runner()
        self.native_status('loaded')
        self.clear(self.b)
        self.assertEqual(self.authority.snapshot(self.b)['state'], 'available')

    def test_interrupted_native_tree_is_listed_after_a_restart(self):
        for cause in ('runner', 'stack'):
            with self.subTest(cause=cause), tempfile.TemporaryDirectory() as directory:
                marker = Path(directory) / 'unconfirmed'
                self.reset(marker=marker)
                self.native_status('loaded')
                self.control(self.a, 'acquire')
                self.native_status('running', work=1)
                self.assertTrue(marker.exists())
                if cause == 'runner':
                    self.native_status(host='new-native')
                else:
                    self.reset(marker=marker)
                self.assertEqual([w['name'] for w in self.authority.snapshot(self.b)['work']], ['Native tree'])
                self.clear(self.b)
                self.assertFalse(marker.exists())

    def test_sessions_cannot_tell_the_runner_to_abandon_work(self):
        self.control(self.a, 'acquire')
        self.command(self.a, topic=BT_COMMAND, msg=dict(data=json.dumps(dict(protocolVersion=1, command='abandon'))))
        self.assertFalse(self.forwarded[self.a])

    def test_action_expiry_retries_cancel_and_keeps_upstream_open(self):
        self.control(self.a, 'acquire')
        self.goal(self.a)
        self.now = 11
        self.runner()
        self.authority.tick()
        self.assertTrue(self.authority.draining)
        count = len(self.forwarded[self.a])
        self.authority.tick()
        self.assertGreater(len(self.forwarded[self.a]), count)
        self.authority.disconnect(self.a)
        self.assertNotIn(self.a, self.closed)

    def test_persistent_work_acknowledgement_idle_does_not_mean_stopped(self):
        self.control(self.a, 'acquire')
        self.command(self.a, topic=BT_COMMAND, msg=dict(data=json.dumps(dict(protocolVersion=1, command='start', sessionId='tree', tree=dict(nodes=[])))))
        self.control(self.a, 'release')
        self.runner()  # stale idle status must not acknowledge the start
        self.assertTrue(self.authority.draining)
        self.runner('running', 'tree', 1)
        self.runner('idle', 'tree', 1)  # timed-out node still executing in ROS
        self.control(self.b, 'acquire')
        self.assertTrue(self.authority.draining)
        self.runner('idle', 'tree', 0)
        for key, message in list(self.authority.pending.items()):
            if message['id'].startswith('control-barrier-'):
                self.authority.upstream(key[0], dict(op='service_response', id=key[1], result=True))
        self.control(self.b, 'acquire')
        self.assertEqual(self.authority.owner, self.b)

    def test_topic_handover_waits_for_same_socket_fifo_barrier(self):
        self.control(self.a, 'acquire')
        self.command(self.a, topic='/cmd_vel', msg={})
        self.control(self.a, 'release')
        barrier = self.forwarded[self.a][-1]
        self.assertEqual(barrier['service'], '/rosapi/get_time')
        self.control(self.b, 'acquire')
        self.assertTrue(self.authority.draining)
        self.authority.upstream(self.a, dict(op='service_response', id=barrier['id'], result=True))
        self.control(self.b, 'acquire')
        self.assertEqual(self.authority.owner, self.b)

    def test_runner_restart_with_work_does_not_clear_fence(self):
        self.runner('running', 'tree', 1)
        self.authority.runner_status(dict(protocolVersion=1, state='idle', activeWork=0, runnerId='new-runner'))
        self.control(self.a, 'acquire')
        self.assertIsNone(self.authority.owner)
        self.assertIn('restarted', self.authority.fault)

    def test_persistent_run_survives_disconnect_and_atomic_adoption_only_manages_tree(self):
        self.control(self.a, 'acquire')
        self.runner('running', 'tree', 1)
        sent = []
        self.authority.runner_send = sent.append
        self.authority.disconnect(self.a)
        self.assertIsNone(self.authority.owner)
        self.assertIsNone(self.authority.snapshot(self.b)['ownerLabel'])
        self.assertTrue(self.authority.adoptable())
        self.assertEqual(sent, [])  # Persist beyond the browser, as promised.
        self.control(self.b, 'adopt')
        self.assertTrue(self.authority.managing)
        rival = self.add()
        self.control(rival, 'adopt')
        self.assertEqual(self.authority.owner, self.b)
        self.command(self.b, topic='/cmd_vel', msg={})
        self.assertFalse(self.forwarded[self.b])
        self.command(self.b, topic=BT_COMMAND, msg=dict(data=json.dumps(dict(protocolVersion=1, command='stop', sessionId='tree'))))
        self.assertEqual(len(self.forwarded[self.b]), 1)
        self.runner('idle', 'tree', 0)
        self.command(self.b, topic='/cmd_vel', msg={})
        self.assertEqual(len(self.forwarded[self.b]), 2)
        self.assertFalse(self.authority.managing)

    def test_heartbeat_loss_releases_owner_without_stopping_paused_persistent_tree(self):
        self.control(self.a, 'acquire')
        self.runner('paused', 'tree', 1)
        sent = []
        self.authority.runner_send = sent.append
        self.now = 11
        self.runner('paused', 'tree', 1)
        self.authority.tick()
        snapshot = self.authority.snapshot(self.b)
        self.assertIsNone(snapshot['owner'])
        self.assertIsNone(snapshot['ownerLabel'])
        self.assertTrue(snapshot['adoptable'])
        self.assertEqual(sent, [])
        self.control(self.b, 'adopt')
        self.assertEqual(self.authority.owner, self.b)

    def test_explicit_release_stops_persistent_work_and_reused_tree_id_is_rejected(self):
        self.control(self.a, 'acquire')
        self.runner('running', 'tree', 1)
        sent = []
        self.authority.runner_send = sent.append
        self.control(self.a, 'release')
        self.assertEqual(json.loads(sent[-1]['msg']['data'])['command'], 'stop')
        self.runner('idle', 'tree', 0)
        self.control(self.a, 'acquire')
        self.command(self.a, topic=BT_COMMAND, msg=dict(data=json.dumps(dict(protocolVersion=1, command='start', sessionId='tree', tree=dict(nodes=[])))))
        self.assertFalse(self.forwarded[self.a])

    def test_observer_services_are_reads_for_every_session(self):
        self.reset(observer_services='/camera/status,/calibration/*,/**/preview')
        self.control(self.a, 'acquire')
        for request, service in enumerate(('/camera/status', '/calibration/catalog', '/cell/camera/preview',
                                           '/calibration/run/start', '/camera/capture')):
            self.command(self.b, 'call_service', id=str(request), service=service)
        self.assertEqual([m['service'] for m in self.forwarded[self.b]], ['/camera/status', '/calibration/catalog', '/cell/camera/preview'])
        self.assertTrue(all('controlToken' not in m for m in self.forwarded[self.b]))
        self.command(self.a, 'call_service', id='owner', service='/camera/status')
        self.assertFalse(self.authority.pending)  # Observer-safe calls never reserve handover.
        self.authority.runner_ready = False
        self.command(self.b, 'call_service', id='unready', service='/camera/status')
        self.assertEqual(self.forwarded[self.b][-1]['id'], 'unready')

    def test_observer_patterns_cannot_open_parameter_writes_or_action_internals(self):
        self.reset(observer_services='/**')
        for request, service in enumerate(('/rosapi/set_param', '/rosapi/delete_param', '/move/_action/send_goal', '/camera/status')):
            self.command(self.b, 'call_service', id=str(request), service=service)
        self.assertEqual([m['service'] for m in self.forwarded[self.b]], ['/camera/status'])

    def test_unknown_runner_and_legacy_runner_fail_closed_but_reads_work(self):
        self.authority.runner_ready = False
        self.authority.runner_status(dict(protocolVersion=1, state='idle'))
        self.control(self.a, 'acquire')
        self.assertIsNone(self.authority.owner)
        self.command(self.a, 'subscribe', topic='/image')
        self.command(self.a, topic=BT_COMMAND, msg=dict(data=json.dumps(dict(protocolVersion=1, command='status'))))
        self.assertEqual(len(self.forwarded[self.a]), 2)

    def test_reserved_topics_protocol_bypasses_latching_and_aliases_rejected(self):
        self.control(self.a, 'acquire')
        for topic in (STATUS_TOPIC, BT_STATUS, 'cmd_vel', '//cmd_vel', '/cmd_vel#alias'):
            self.command(self.a, topic=topic, msg={})
        self.command(self.a, 'advertise', topic='/cmd_vel', latch=True)
        self.command(self.a, 'call_service', id='bypass', service='/move/_action/send_goal')
        self.command(self.a, 'advertise_service', service='/server')
        self.assertFalse(self.forwarded[self.a])
        self.authority.receive(self.a, dict(op='roboboy_frame', message=dict(op='publish', topic='/cmd_vel', msg={}, controlToken=self.authority.token)))
        self.assertEqual(len(self.forwarded[self.a]), 1)

    def test_mutating_responses_not_compressed_and_no_observer_cancel(self):
        self.control(self.a, 'acquire')
        self.command(self.a, 'send_action_goal', id='goal', action='/move', action_type='example/action/Move', compression='png', fragment_size=100)
        self.assertEqual(self.forwarded[self.a][0]['compression'], 'none')
        self.assertNotIn('fragment_size', self.forwarded[self.a][0])
        self.command(self.b, 'cancel_action_goal', id='goal', action='/move')
        self.assertFalse(self.forwarded[self.b])

    def test_journal_fences_restart_until_operator_recovery(self):
        with tempfile.TemporaryDirectory() as directory:
            marker = Path(directory) / 'unconfirmed'
            self.authority.marker = marker
            self.control(self.a, 'acquire')
            self.goal(self.a)
            self.assertTrue(marker.exists())
            self.assertTrue(Authority(marker).fault)
            self.authority.upstream(self.a, dict(op='action_result', id='goal', status=4))
            self.assertFalse(marker.exists())
            self.assertFalse(Authority(marker).fault)
            self.goal(self.a, 'second')
            self.authority.upstream_lost(self.a)
            self.assertTrue(self.authority.fault)
            self.assertTrue(marker.exists())
            self.assertEqual(list(Path(directory).iterdir()), [marker])



class ExternalAuthorityTests(unittest.TestCase):
    add = AuthorityTests.add
    runner = AuthorityTests.runner
    control = AuthorityTests.control
    command = AuthorityTests.command
    goal = AuthorityTests.goal

    def setUp(self):
        self.now = 0
        self.reset()

    def reset(self, **options):
        self.authority = Authority(clock=lambda: self.now, external_lock=True, **options)
        self.sent, self.forwarded, self.closed = {}, {}, []
        self.a, self.b = self.add(), self.add()
        self.runner()
        self.sequence = 0
        self.policy(False)

    def policy(self, allowed=True, controller='robot'):
        self.sequence += 1
        self.authority.external_state(dict(version=1, controllerId=controller, sequence=self.sequence, allowControl=allowed))

    def acquire(self, client):
        self.policy()
        self.control(client, 'acquire')
        self.assertEqual(self.authority.owner, client)

    def request(self, client):
        self.control(client, 'request')
        return self.authority.snapshot(client)['request']['id']

    def test_feature_disabled_by_default_ignores_policy_messages(self):
        authority = Authority()
        authority.external_state(dict(version=1, controllerId='robot', sequence=1, allowControl=False))
        self.assertFalse(authority.external_lock)
        self.assertIsNone(authority.external_controller)

    def test_shared_control_respects_switch_and_drains_all_clients_before_reopening(self):
        self.reset(locking_enabled=False)
        self.command(self.a, topic='/cmd_vel', msg={})
        self.assertFalse(self.forwarded[self.a])
        self.policy()
        for client in (self.a, self.b):
            self.command(client, topic='/cmd_vel', msg={})
            self.goal(client)
        self.policy(False)
        self.assertTrue(self.authority.draining)
        barriers = {}
        for client in (self.a, self.b):
            self.assertEqual(self.forwarded[client][-1]['op'], 'cancel_action_goal')
            barriers[client] = next(m['id'] for m in self.forwarded[client] if m.get('service') == '/rosapi/get_time')
        self.policy()
        self.command(self.b, topic='/cmd_vel', msg={})
        self.assertEqual(self.forwarded[self.b][-1]['op'], 'cancel_action_goal')
        for client in (self.a, self.b):
            self.authority.upstream(client, dict(op='service_response', id=barriers[client], result=True))
            self.authority.upstream(client, dict(op='action_result', id='goal', status=5))
        self.assertFalse(self.authority.draining)
        self.command(self.b, topic='/cmd_vel', msg={})
        self.assertEqual(self.forwarded[self.b][-1]['op'], 'publish')
        self.command(self.b, topic=EXTERNAL_STATE, msg={})
        self.assertEqual(self.forwarded[self.b][-1]['topic'], '/cmd_vel')

    def test_closed_switch_blocks_requests_but_preserves_read_only_operations(self):
        for action in ('acquire', 'adopt', 'request', 'transfer', 'approve'):
            self.control(self.a, action)
            self.assertIn('disabled', self.authority.clients[self.a]['error'])
        self.assertIsNone(self.authority.owner)
        self.assertFalse(self.authority.control_requests)
        self.command(self.a, 'subscribe', topic='/image')
        self.command(self.a, 'call_service', id='discovery', service='/rosapi/topics')
        self.assertEqual(len(self.forwarded[self.a]), 2)
        self.reset(observer_services='/camera/status')
        self.command(self.a, 'call_service', id='observer', service='/camera/status')
        self.command(self.a, 'call_service', id='command', service='/camera/capture')
        self.assertEqual([m['id'] for m in self.forwarded[self.a]], ['observer'])
        self.policy()
        self.assertIsNone(self.authority.owner)  # No retry or automatic acquisition.
        self.control(self.a, 'acquire')
        self.assertEqual(self.authority.owner, self.a)

    def test_near_simultaneous_requests_have_one_winner_without_robot_decisions(self):
        self.policy()
        self.control(self.a, 'acquire')
        token = self.authority.token
        self.control(self.b, 'acquire')
        self.assertEqual((self.authority.owner, self.authority.token), (self.a, token))
        self.assertFalse(self.authority.control_requests)

    def test_owner_consent_transfers_control_without_robot_approval(self):
        self.acquire(self.a)
        request = self.request(self.b)
        self.assertEqual(self.authority.owner, self.a)
        self.control(self.a, 'approve', requestId=request)
        self.assertEqual(self.authority.owner, self.b)

    def test_direct_transfer_and_release_work_with_switch_enabled(self):
        self.acquire(self.a)
        self.control(self.a, 'transfer', target=self.b)
        self.assertEqual(self.authority.owner, self.b)
        self.control(self.b, 'release')
        self.control(self.a, 'acquire')
        self.assertEqual(self.authority.owner, self.a)

    def test_disable_during_topic_barrier_cancels_handover(self):
        self.acquire(self.a)
        self.command(self.a, topic='/cmd_vel', msg={})
        request = self.request(self.b)
        self.control(self.a, 'approve', requestId=request)
        barrier = next(iter(self.authority.pending))
        self.policy(False)
        self.authority.upstream(self.a, dict(op='service_response', id=barrier[1], result=True))
        self.assertIsNone(self.authority.owner)
        self.assertIsNone(self.authority.token)
        self.assertEqual(self.authority.snapshot(self.b)['request']['state'], 'cancelled')
        self.policy()
        self.assertIsNone(self.authority.owner)

    def test_disable_cancels_action_but_holds_reservation_until_terminal_result(self):
        self.acquire(self.a)
        self.goal(self.a)
        token = self.authority.token
        self.policy(False)
        self.assertIsNone(self.authority.token)
        self.assertTrue(self.authority.draining)
        self.assertEqual(self.forwarded[self.a][-1]['op'], 'cancel_action_goal')
        self.authority.receive(self.a, dict(op='publish', topic='/cmd_vel', msg={}, controlToken=token))
        self.assertNotEqual(self.forwarded[self.a][-1]['op'], 'publish')
        self.policy()
        self.control(self.b, 'acquire')
        self.assertIsNone(self.authority.owner)
        self.authority.upstream(self.a, dict(op='action_result', id='goal', status=2))
        self.assertTrue(self.authority.pending)
        self.authority.upstream(self.a, dict(op='action_result', id='goal', status=5))
        self.assertIsNone(self.authority.owner)
        self.control(self.b, 'acquire')
        self.assertEqual(self.authority.owner, self.b)

    def test_disable_keeps_running_service_reserved_until_completion(self):
        self.acquire(self.a)
        self.command(self.a, 'call_service', id='service', service='/reset')
        self.policy(False)
        self.policy()
        self.control(self.b, 'acquire')
        self.assertTrue(self.authority.pending)
        self.authority.upstream(self.a, dict(op='service_response', id='service', result=True))
        self.control(self.b, 'acquire')
        self.assertEqual(self.authority.owner, self.b)

    def test_owner_grant_never_interrupts_running_work(self):
        self.acquire(self.a)
        request = self.request(self.b)
        self.goal(self.a)
        self.control(self.a, 'approve', requestId=request)
        self.assertEqual(self.authority.owner, self.a)
        self.authority.upstream(self.a, dict(op='action_result', id='goal', status=4))
        self.assertEqual(self.authority.owner, self.a)
        self.control(self.a, 'approve', requestId=request)
        self.assertEqual(self.authority.owner, self.b)

    def test_disable_cancels_pending_consent_and_reenable_never_restores_owner(self):
        self.acquire(self.a)
        token = self.authority.token
        request = self.request(self.b)
        self.policy(False)
        self.assertEqual(self.authority.snapshot(self.b)['request']['state'], 'cancelled')
        self.policy()
        self.assertIsNone(self.authority.owner)
        self.authority.receive(self.a, dict(op='roboboy_control', action='approve', requestId=request, token=token))
        self.assertIsNone(self.authority.owner)

    def test_policy_heartbeat_expires_even_when_owner_heartbeats(self):
        self.acquire(self.a)
        self.now = 9
        self.control(self.a, 'heartbeat')
        self.now = 10
        self.runner()
        self.authority.tick()
        self.assertIsNone(self.authority.owner)
        self.assertFalse(self.authority.external_status()['ready'])
        self.policy()
        self.assertIsNone(self.authority.owner)

    def test_restart_and_replayed_states_cannot_restore_control(self):
        self.acquire(self.a)
        self.policy(controller='replacement')
        self.assertIsNone(self.authority.owner)
        self.policy(controller='robot')
        self.assertEqual(self.authority.external_controller, 'replacement')
        self.now = 9
        self.authority.external_state(dict(version=1, controllerId='replacement', sequence=3, allowControl=True))
        self.now = 10
        self.runner()
        self.authority.tick()
        self.assertFalse(self.authority.external_status()['ready'])

    def test_deny_cancel_disconnect_and_expired_owner_requests(self):
        self.acquire(self.a)
        request = self.request(self.b)
        self.control(self.a, 'deny', requestId=request)
        self.assertEqual(self.authority.snapshot(self.b)['request']['state'], 'denied')
        request = self.request(self.b)
        self.control(self.b, 'cancel_request', requestId=request)
        self.assertEqual(self.authority.snapshot(self.b)['request']['state'], 'cancelled')
        request = self.request(self.b)
        for now in range(1, 61):
            self.now = now
            self.runner()
            self.policy()
            self.control(self.a, 'heartbeat')
        self.assertEqual(self.authority.snapshot(self.b)['request']['state'], 'expired')
        self.authority.disconnect(self.a)
        self.assertIsNone(self.authority.owner)
        self.control(self.b, 'acquire')
        self.assertEqual(self.authority.owner, self.b)

    def test_persistent_adoption_uses_switch_and_disable_stops_tree(self):
        self.acquire(self.a)
        self.runner('running', 'tree', 1)
        self.authority.disconnect(self.a)
        self.control(self.b, 'adopt')
        self.assertTrue(self.authority.managing)
        sent = []
        self.authority.runner_send = sent.append
        self.policy(False)
        self.assertTrue(self.authority.runner_busy)
        self.assertEqual(json.loads(sent[-1]['msg']['data'])['command'], 'stop')
        self.runner()
        self.assertIsNone(self.authority.owner)

    def test_policy_namespace_is_read_only_even_for_owner(self):
        self.acquire(self.a)
        for topic in (EXTERNAL_STATE, EXTERNAL_PREFIX + 'command', EXTERNAL_PREFIX + 'decision'):
            self.command(self.a, topic=topic, msg=dict(data='{}'))
            self.command(self.a, 'advertise', topic=topic, type='std_msgs/String')
        self.command(self.a, 'call_service', service=EXTERNAL_PREFIX + 'controller/set_parameters', id='forged')
        self.command(self.a, 'call_service', service='/rosapi/set_param', id='forged-param', args=dict(name=EXTERNAL_PREFIX + 'controller:allow_control', value='true'))
        self.assertFalse(self.forwarded[self.a])
        self.command(self.b, 'subscribe', topic=EXTERNAL_STATE)
        self.assertEqual(self.forwarded[self.b][-1]['op'], 'subscribe')

    def test_malformed_state_does_not_open_gate(self):
        for state in ({}, dict(version=1, controllerId='robot', sequence=3, allowControl='true')):
            self.authority.external_state(state)
        self.control(self.a, 'acquire')
        self.assertIsNone(self.authority.owner)

class FakeBridge(tornado.websocket.WebSocketHandler):
    def initialize(self, received, sockets):
        self.received = received
        self.sockets = sockets
    def open(self):
        self.sockets.append(self)
    def on_message(self, raw):
        message = json.loads(raw)
        self.received.append((self, message))
        if message['op'] == 'call_service' and message['service'] in ('/rosapi/topics', '/rosapi/get_time'):
            self.write_message(json.dumps(dict(op='service_response', id=message['id'], result=True, values=dict(topics=['/cmd_vel']))))
        if message['op'] == 'call_service' and message['service'] == '/rosapi/service_type':
            target = message.get('args', {}).get('service')
            if target != '/slow/get_parameters':
                actual_type = 'rcl_interfaces/srv/GetParameters' if target == '/controller/get_parameters' else 'std_srvs/srv/Trigger'
                self.write_message(json.dumps(dict(op='service_response', id=message['id'], result=True, values=dict(type=actual_type))))
        if message['op'] == 'call_service' and message['service'] == '/controller/get_parameters':
            self.write_message(json.dumps(dict(op='service_response', id=message['id'], result=True, values=dict(values=[]))))
        if message['op'] == 'subscribe' and message['topic'] == BT_STATUS:
            self.write_message(json.dumps(dict(op='publish', topic=BT_STATUS, msg=dict(data=json.dumps(dict(protocolVersion=1, state='idle', activeWork=0, runnerId='runner'))))))


class SocketFixture(tornado.testing.AsyncHTTPTestCase):
    locking_enabled = True
    def get_app(self):
        self.received, self.bridge_sockets = [], []
        bridge_app = tornado.web.Application([(r'/.*', FakeBridge, dict(received=self.received, sockets=self.bridge_sockets))])
        self.bridge_server = tornado.httpserver.HTTPServer(bridge_app)
        sockets = tornado.netutil.bind_sockets(0, '127.0.0.1')
        self.bridge_server.add_sockets(sockets)
        self.authority = Authority(locking_enabled=self.locking_enabled)
        self.authority.runner_status(dict(protocolVersion=1, state='idle', activeWork=0, runnerId='runner'))
        self.upstream_url = f'ws://127.0.0.1:{sockets[0].getsockname()[1]}'
        self.clients = []
        return application(self.authority, self.upstream_url)

    async def connect(self):
        socket = await tornado.websocket.websocket_connect(self.get_url('/websocket').replace('http:', 'ws:'))
        self.clients.append(socket)
        status = await self.status(socket)
        return socket, status['selfId']

    async def status(self, socket, predicate=lambda value: True):
        while True:
            raw = await socket.read_message()
            if raw is None:
                raise AssertionError('Unexpected disconnect')
            message = json.loads(raw)
            if message.get('topic') == STATUS_TOPIC:
                value = json.loads(message['msg']['data'])
                if predicate(value):
                    return value

    async def until(self, predicate):
        for _ in range(100):
            if predicate():
                return
            await asyncio.sleep(.01)
        raise AssertionError('Condition did not complete')

    def tearDown(self):
        for socket in self.clients:
            socket.close()
        for socket in self.bridge_sockets:
            socket.close()
        self.bridge_server.stop()
        super().tearDown()


class SocketTests(SocketFixture):
    @tornado.testing.gen_test
    async def test_backend_identity_is_available_to_observers_and_cannot_be_spoofed(self):
        self.authority.backend = dict(stackVersion='0.21.0-alpha', rosDistro='jazzy', rosbridgeVersion='2.3.0')
        observer, client_id = await self.connect()
        await observer.write_message(json.dumps(dict(op='subscribe', topic=STATUS_TOPIC)))
        status = await self.status(observer)
        self.assertEqual(status['backend'], self.authority.backend)
        self.assertIsNone(status['owner'])
        self.assertIsNone(status['token'])
        await observer.write_message(json.dumps(dict(op='publish', topic=STATUS_TOPIC,
                                                     msg=dict(data=json.dumps(dict(backend=dict(stackVersion='fake')))))))
        status = await self.status(observer, lambda value: bool(value['error']))
        self.assertEqual(status['backend'], self.authority.backend)
        self.assertFalse(self.received)

    @tornado.testing.gen_test
    async def test_parameter_reads_verify_the_actual_upstream_type_and_hide_probes(self):
        observer, _ = await self.connect()
        for request_id, service, expected in (('read', '/controller/get_parameters', True), ('spoof', '/custom/get_parameters', False)):
            await observer.write_message(json.dumps(dict(op='call_service', id=request_id, service=service,
                                                        type='rcl_interfaces/srv/GetParameters', args=dict(names=[]))))
            while True:
                message = json.loads(await observer.read_message())
                self.assertFalse(str(message.get('id', '')).startswith('private-parameter-type-'))
                if message.get('op') == 'service_response' and message.get('id') == request_id:
                    self.assertEqual(message['result'], expected)
                    break
        self.assertTrue(any(m.get('id') == 'read' for _, m in self.received))
        self.assertFalse(any(m.get('id') == 'spoof' for _, m in self.received))
        self.assertFalse(self.authority.pending)

    @tornado.testing.gen_test(timeout=5)
    async def test_parameter_type_probe_timeout_fails_closed_without_fencing_control(self):
        observer, _ = await self.connect()
        await observer.write_message(json.dumps(dict(op='call_service', id='slow', service='/slow/get_parameters',
                                                    type='rcl_interfaces/srv/GetParameters', args=dict(names=[]))))
        while True:
            message = json.loads(await observer.read_message())
            if message.get('op') == 'service_response' and message.get('id') == 'slow':
                self.assertFalse(message['result'])
                break
        self.assertFalse(any(m.get('id') == 'slow' for _, m in self.received))
        self.assertFalse(self.authority.fault)

    @tornado.testing.gen_test
    async def test_disconnect_cancels_parameter_type_probes(self):
        observer, _ = await self.connect()
        await observer.write_message(json.dumps(dict(op='call_service', id='closing', service='/slow/get_parameters',
                                                    type='rcl_interfaces/srv/GetParameters', args=dict(names=[]))))
        await self.until(lambda: any(m.get('service') == '/rosapi/service_type' for _, m in self.received))
        observer.close()
        await asyncio.sleep(.05)
        self.assertFalse(any(m.get('id') == 'closing' for _, m in self.received))
        self.assertFalse(self.authority.fault)

    @tornado.testing.gen_test
    async def test_origin_allowlist_rejects_unlisted_browser_origins_before_upstream_connect(self):
        allowed = frozenset(('https://roboboy.example', 'http://127.0.0.1:5173', 'tauri://localhost'))
        server = tornado.httpserver.HTTPServer(application(self.authority, self.upstream_url, allowed))
        sockets = tornado.netutil.bind_sockets(0, '127.0.0.1')
        server.add_sockets(sockets)
        url = f'ws://127.0.0.1:{sockets[0].getsockname()[1]}/websocket'
        try:
            for origin in ('https://untrusted.example', 'https://roboboy.example.evil', 'https://sub.roboboy.example', 'http://127.0.0.1', 'null'):
                with self.subTest(origin=origin), self.assertRaises(tornado.httpclient.HTTPClientError) as rejected:
                    await tornado.websocket.websocket_connect(tornado.httpclient.HTTPRequest(url, headers={'Origin': origin}))
                self.assertEqual(rejected.exception.code, 403)
            self.assertFalse(self.authority.clients)
            self.assertFalse(self.bridge_sockets)
            for origin in (*allowed, None):
                headers = {'Origin': origin} if origin is not None else {}
                client = await tornado.websocket.websocket_connect(tornado.httpclient.HTTPRequest(url, headers=headers))
                self.clients.append(client)
                status = await self.status(client)
                self.assertIsNone(status['token'])
        finally:
            server.stop()

    @tornado.testing.gen_test
    async def test_unconfigured_gateway_preserves_cross_origin_access(self):
        request = tornado.httpclient.HTTPRequest(self.get_url('/websocket').replace('http:', 'ws:'), headers={'Origin': 'https://remote-roboboy.example'})
        client = await tornado.websocket.websocket_connect(request)
        self.clients.append(client)
        status = await self.status(client)
        self.assertIsNone(status['owner'])

    @tornado.testing.gen_test
    async def test_simultaneous_requests_observer_reads_single_owner_and_transfer(self):
        a, aid = await self.connect()
        b, bid = await self.connect()
        c, cid = await self.connect()
        await asyncio.gather(*(socket.write_message(json.dumps(dict(op='roboboy_control', action='acquire'))) for socket in (a, b, c)))
        await self.until(lambda: self.authority.owner is not None)
        statuses = await asyncio.gather(*(self.status(socket, lambda value: value['owner'] is not None) for socket in (a, b, c)))
        self.assertEqual(sum(bool(status['token']) for status in statuses), 1)
        owner_index = next(i for i, status in enumerate(statuses) if status['token'])
        owner, owner_status = (a, b, c)[owner_index], statuses[owner_index]
        observer_index = (owner_index + 1) % 3
        observer = (a, b, c)[observer_index]
        await observer.write_message(json.dumps(dict(op='call_service', service='/rosapi/topics', id='read')))
        await observer.write_message(json.dumps(dict(op='publish', topic='/cmd_vel', msg={}, controlToken=owner_status['token'])))
        await owner.write_message(json.dumps(dict(op='roboboy_frame', message=dict(op='publish', topic='/cmd_vel', msg={}, controlToken=owner_status['token']))))
        await self.until(lambda: len([m for _, m in self.received if m['op'] == 'publish']) == 1)
        self.assertEqual(len([m for _, m in self.received if m['op'] == 'call_service']), 1)
        await owner.write_message(json.dumps(dict(op='roboboy_control', action='transfer', target=(aid, bid, cid)[observer_index], token=owner_status['token'])))
        transferred = await self.status(observer, lambda value: bool(value['token']))
        self.assertNotEqual(transferred['token'], owner_status['token'])

    @tornado.testing.gen_test(timeout=15)
    async def test_owner_and_observer_survive_transport_keepalive(self):
        owner, owner_id = await self.connect()
        observer, _ = await self.connect()
        await owner.write_message(json.dumps(dict(op='roboboy_control', action='acquire')))
        lease = await self.status(owner, lambda value: bool(value['token']))
        # Cross the first two transport ping intervals with no ROS traffic.
        # Tornado 6.4 checks the pong deadline before sending the first ping;
        # setting its timeout equal to the interval closes healthy clients.
        for _ in range(2):
            await asyncio.sleep(3.25)
            await owner.write_message(json.dumps(dict(op='roboboy_control', action='heartbeat', token=lease['token'])))
            renewed = await self.status(owner, lambda value: value['owner'] == owner_id)
            self.assertEqual(renewed['token'], lease['token'])
            await observer.write_message(json.dumps(dict(op='roboboy_control', action='status')))
            seen = await self.status(observer, lambda value: value['owner'] == owner_id)
            self.assertIsNone(seen['token'])

    @tornado.testing.gen_test
    async def test_competing_control_requests_notify_owner_and_require_consent(self):
        owner, _ = await self.connect()
        b, _ = await self.connect()
        c, cid = await self.connect()
        await owner.write_message(json.dumps(dict(op='roboboy_control', action='acquire')))
        lease = await self.status(owner, lambda value: bool(value['token']))
        await asyncio.gather(*(socket.write_message(json.dumps(dict(op='roboboy_control', action='request'))) for socket in (b, c)))
        notified = await self.status(owner, lambda value: len(value['requests']) == 2)
        request_b = await self.status(b, lambda value: value['request'] is not None)
        request_c = await self.status(c, lambda value: value['request'] is not None)
        self.assertEqual(request_b['requests'], [])
        self.assertIsNone(request_b['token'])
        self.assertEqual(len(notified['requests']), 2)
        await owner.write_message(json.dumps(dict(op='roboboy_control', action='deny', requestId=request_b['request']['id'], token=lease['token'])))
        denied = await self.status(b, lambda value: value['request'] and value['request']['state'] == 'denied')
        self.assertEqual(denied['owner'], lease['owner'])
        await owner.write_message(json.dumps(dict(op='roboboy_control', action='approve', requestId=request_c['request']['id'], token=lease['token'])))
        granted = await self.status(c, lambda value: bool(value['token']))
        self.assertEqual(granted['owner'], cid)
        self.assertEqual(granted['request']['state'], 'granted')
        self.assertNotEqual(granted['token'], lease['token'])

    @tornado.testing.gen_test
    async def test_disconnected_owner_retains_action_transport_until_terminal_result(self):
        a, aid = await self.connect()
        b, bid = await self.connect()
        await a.write_message(json.dumps(dict(op='roboboy_control', action='acquire')))
        status = await self.status(a, lambda value: bool(value['token']))
        await a.write_message(json.dumps(dict(op='send_action_goal', id='goal', action='/move', action_type='example/action/Move', args={}, controlToken=status['token'])))
        await self.until(lambda: bool(self.authority.pending))
        upstream = next(socket for socket, message in self.received if message['op'] == 'send_action_goal')
        a.close()
        await self.until(lambda: self.authority.draining)
        await b.write_message(json.dumps(dict(op='roboboy_control', action='acquire')))
        blocked = await self.status(b, lambda value: bool(value['error']))
        self.assertEqual(blocked['state'], 'draining')
        self.assertIsNone(blocked['owner'])
        await self.until(lambda: any(message['op'] == 'cancel_action_goal' for _, message in self.received))
        await upstream.write_message(json.dumps(dict(op='action_result', id='goal', status=5, result=True, values={})))
        await self.until(lambda: not self.authority.pending)
        await b.write_message(json.dumps(dict(op='roboboy_control', action='acquire')))
        recovered = await self.status(b, lambda value: bool(value['token']))
        self.assertEqual(recovered['owner'], bid)

    @tornado.testing.gen_test
    async def test_not_started_result_releases_disconnected_owners_reservation(self):
        a, aid = await self.connect()
        b, bid = await self.connect()
        await a.write_message(json.dumps(dict(op='roboboy_control', action='acquire')))
        status = await self.status(a, lambda value: bool(value['token']))
        await a.write_message(json.dumps(dict(op='send_action_goal', id='goal', action='/move',
                                              action_type='example/action/Move', args={}, controlToken=status['token'])))
        await self.until(lambda: bool(self.authority.pending))
        upstream = next(socket for socket, message in self.received if message['op'] == 'send_action_goal')
        a.close()
        await self.until(lambda: self.authority.draining)
        draining = await self.status(b, lambda value: value['state'] == 'draining')
        self.assertIsNone(draining['owner'])
        await upstream.write_message(json.dumps(dict(op='action_result', id='goal', action='/move', status=0,
                                                     result=False, roboboyWorkOutcome='not_started')))
        available = await self.status(b, lambda value: value['state'] == 'available')
        self.assertEqual(available['pending'], 0)
        await self.until(lambda: aid not in self.authority.clients)
        await b.write_message(json.dumps(dict(op='roboboy_control', action='acquire')))
        recovered = await self.status(b, lambda value: bool(value['token']))
        self.assertEqual(recovered['owner'], bid)

    @tornado.testing.gen_test
    async def test_external_policy_uses_private_ros_transport_and_cannot_be_written_by_clients(self):
        self.authority.external_lock = True
        task = asyncio.create_task(monitor_runner(self.authority, self.upstream_url))
        try:
            await self.until(lambda: any(message.get('topic') == EXTERNAL_STATE for _, message in self.received))
            monitor = next(socket for socket, message in self.received if message.get('topic') == EXTERNAL_STATE)
            async def publish(topic, value):
                await monitor.write_message(json.dumps(dict(op='publish', topic=topic, msg=dict(data=json.dumps(value)))))
            await publish(EXTERNAL_STATE, dict(version=1, controllerId='robot', sequence=1, allowControl=True))
            await self.until(lambda: self.authority.external_status()['ready'])
            a, aid = await self.connect()
            b, bid = await self.connect()
            await asyncio.gather(*(socket.write_message(json.dumps(dict(op='roboboy_control', action='acquire'))) for socket in (a, b)))
            await self.until(lambda: self.authority.owner is not None)
            self.assertIn(self.authority.owner, (aid, bid))
            self.assertFalse(self.authority.control_requests)
            if self.authority.owner == bid:
                a = b
            lease = await self.status(a, lambda value: bool(value['token']))
            await a.write_message(json.dumps(dict(op='publish', topic=EXTERNAL_STATE, controlToken=lease['token'], msg=dict(data='{}'))))
            blocked = await self.status(a, lambda value: bool(value['error']))
            self.assertIn('native ROS', blocked['error'])
            await publish(EXTERNAL_STATE, dict(version=1, controllerId='robot', sequence=2, allowControl=False))
            await self.status(a, lambda value: not value['token'])
            self.assertIsNone(self.authority.owner)
            monitor.close()
            await self.until(lambda: not self.authority.external_status()['ready'])
        finally:
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass

    @tornado.testing.gen_test
    async def test_private_runner_monitor_status_and_connection_loss(self):
        self.authority.runner_ready = False
        task = asyncio.create_task(monitor_runner(self.authority, self.upstream_url))
        try:
            await self.until(lambda: self.authority.runner_ready)
            monitor = next(socket for socket, message in self.received if message.get('topic') == BT_STATUS)
            await monitor.write_message(json.dumps(dict(op='publish', topic=BT_STATUS, msg=dict(data=json.dumps(dict(protocolVersion=1, state='paused', sessionId='persistent', activeWork=1, runnerId='runner'))))))
            await self.until(lambda: self.authority.runner_busy)
            monitor.close()
            await self.until(lambda: not self.authority.runner_ready)
            self.assertTrue(self.authority.runner_busy)
        finally:
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass


class SharedSocketTests(SocketFixture):
    locking_enabled = False

    @tornado.testing.gen_test
    async def test_simultaneous_commands_need_no_owner_or_token(self):
        a, aid = await self.connect()
        b, bid = await self.connect()
        await asyncio.gather(*(socket.write_message(json.dumps(dict(op='roboboy_frame', message=dict(
            op='publish', topic='/cmd_vel', msg=dict(client=client))))) for socket, client in ((a, aid), (b, bid))))
        await self.until(lambda: len([m for _, m in self.received if m.get('topic') == '/cmd_vel']) == 2)
        self.assertIsNone(self.authority.owner)
        self.assertIsNone(self.authority.token)
        a.close()
        await self.until(lambda: aid not in self.authority.clients)
        await b.write_message(json.dumps(dict(op='publish', topic='/cmd_vel', msg={})))
        await self.until(lambda: len([m for _, m in self.received if m.get('topic') == '/cmd_vel']) == 3)
        await b.write_message(json.dumps(dict(op='roboboy_control', action='status')))
        status = await self.status(b)
        self.assertFalse(status['enabled'])
        self.assertIsNone(status['token'])


if __name__ == '__main__':
    unittest.main()
