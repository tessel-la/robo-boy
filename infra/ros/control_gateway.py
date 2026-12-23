#!/usr/bin/env python3
"""One robot-wide control lease in front of a private rosbridge.

All authority transitions and upstream writes run on the Tornado event loop.
No await is allowed between authorization, recording work and forwarding it.
"""
import argparse
import asyncio
import base64
import json
import logging
import math
import os
from pathlib import Path
import re
import time
import uuid

import tornado.ioloop
import tornado.web
import tornado.websocket
from external_control_protocol import EXTERNAL_PREFIX, EXTERNAL_STATE
from backend_info import backend_info

STATUS_TOPIC = '/roboboy/control/status'
BT_COMMAND = '/robo_boy/behavior_tree/command'
BT_STATUS = '/robo_boy/behavior_tree/status'
# The native BehaviorTree.CPP and py_trees runtimes; observers may read their state and watched trees.
NATIVE_BT_COMMAND = '/robo_boy/bt/command'
NATIVE_BT_EVENTS = '/robo_boy/bt/events'
LEASE_SECONDS = 10
IDLE_SECONDS = 120
REQUEST_SECONDS = 60
# What a session is told about a slow service, as rosbridge itself would tell it.
SERVICE_REPLY_SECONDS = 5
# How long rosbridge keeps listening for the real reply, so a slow service still ends its reservation.
SERVICE_WAIT_SECONDS = 3600
# Ordinary cancellation gets this long before a person may clear what is left.
CLEAR_SECONDS = 10
GOAL_CHECK_SECONDS = 2
GOAL_UNKNOWN = 2  # action_msgs/srv/CancelGoal ERROR_UNKNOWN_GOAL_ID
UNCERTAIN = 'ROS could not confirm whether a command finished.'
logger = logging.getLogger('control_gateway')
READ_SERVICES = frozenset('/rosapi/' + name for name in (
    'topics', 'topics_for_type', 'topic_type', 'services', 'service_type',
    'service_request_details', 'service_response_details', 'message_details',
    'action_servers', 'action_type', 'action_goal_details', 'nodes',
    'node_details', 'publishers', 'subscribers', 'get_param', 'has_param',
    'get_param_names', 'get_time', 'topics_and_raw_types',
))
# Never widened by deployment patterns: parameter writes and action internals keep their own policy.
NEVER_OBSERVER_SERVICES = frozenset(('/rosapi/set_param', '/rosapi/delete_param'))
PARAMETER_READ_SERVICES = {
    'list_parameters': 'rcl_interfaces/srv/ListParameters',
    'get_parameters': 'rcl_interfaces/srv/GetParameters',
    'describe_parameters': 'rcl_interfaces/srv/DescribeParameters',
    'get_parameter_types': 'rcl_interfaces/srv/GetParameterTypes',
}


def parameter_read(message):
    service = message.get('service', '')
    return (isinstance(service, str) and canonical_name(service)
            and service.count('/') >= 2 and '/_action/' not in service
            and service.rsplit('/', 1)[-1] in PARAMETER_READ_SERVICES
            and PARAMETER_READ_SERVICES.get(service.rsplit('/', 1)[-1]) == message.get('type'))


def canonical_name(value):
    # rosbridge expands relative/private names; accepting only absolute canonical
    # names prevents aliases from bypassing reserved topic/service policy.
    return (isinstance(value, str) and value.startswith('/') and len(value) <= 512
            and '//' not in value and not any(c in value for c in '#~ ')
            and all(part and part.replace('_', '').isalnum() for part in value[1:].split('/')))


def service_patterns(value):
    # Deployment-chosen services that cannot change robot state, with the panel manifest's
    # pattern syntax: '*' matches one name segment and '**' any number of them.
    patterns = []
    for pattern in (item.strip() for item in value.split(',')):
        if not pattern:
            continue
        parts = pattern[1:].split('/') if pattern.startswith('/') else []
        if not parts or not all(part in ('*', '**') or (part and part.replace('_', '').isalnum()) for part in parts):
            raise ValueError(f'Observer services must be absolute ROS names or */** patterns: {pattern!r}')
        patterns.append(re.compile('^/' + '/'.join('.*' if part == '**' else '[^/]+' if part == '*' else re.escape(part) for part in parts) + '$'))
    return tuple(patterns)


def topic_command(message):
    try:
        value = json.loads(message.get('msg', {}).get('data', ''))
        return value if isinstance(value, dict) else {}
    except (ValueError, TypeError, AttributeError):
        return {}


def action_topic(action, suffix):
    return '/' + action.partition('#')[0].strip('/') + '/_action/' + suffix


def is_barrier(request_id):
    return request_id.startswith('control-barrier-')


class Authority:
    def __init__(self, marker=None, clock=time.monotonic, external_lock=False, locking_enabled=True, idle_seconds=IDLE_SECONDS, observer_services=''):
        if not math.isfinite(idle_seconds * 1000) or idle_seconds < 0:
            raise ValueError('Control idle timeout must be finite and nonnegative; 0 disables idle expiry.')
        self.observer_services = service_patterns(observer_services)
        self.backend = backend_info()
        self.locking_enabled = locking_enabled
        self.idle_seconds = idle_seconds
        self.clock = clock
        self.marker = Path(marker) if marker else None
        self.fault = ''  # Set exactly while `lost` holds something
        self.lost = {}  # id -> work whose own connection to ROS is gone
        self.recorded = None  # What the recovery journal holds
        self.clients = {}
        self.owner = None
        self.owner_label = None
        self.token = None
        self.expires = 0
        self.activity = 0
        self.draining = False
        self.transfer_target = None
        self.stop_persistent = False
        self.managing = False
        self.reason = ''
        self.pending = {}  # (connection id, request id) -> original command
        self.held = {}  # Same keys -> id, admission time, session label and reply deadline
        self.held_since = 0  # When the current drain began
        self.clearance = str(uuid.uuid4())  # Changes on every clear, so an old confirmation never applies
        self.control_requests = {}  # request id -> requester and decision deadline
        self.runner_incarnation = None
        self.runner_sessions = set()
        self.runner_ready = False
        self.runner_busy = False
        self.runner_session = None
        self.runner_seen = 0
        self.runner_waiting = None
        self.runner_since = 0
        self.runner_started = 0
        self.runner_name = ''
        self.runner_waiting_on = []
        self.runner_send = None
        self.native_ready = False
        self.native_seen = 0
        self.native_host = None
        self.native_sequence = -1
        self.native_session = None
        self.native_busy = False
        self.native_pending = {}
        self.native_used = set()
        self.native_since = self.native_started = 0
        self.external_lock = external_lock
        self.external_controller = None
        self.external_sequence = -1
        self.external_seen = None
        self.external_allowed = False
        self.external_reason = ''
        self.retired_external_controllers = set()
        if self.marker and self.marker.exists():
            self.recorded = self.read_journal()
            # An unnamed check was a topic barrier, which ended with its connection.
            items = [dict(item, since=self.clock() - max(0, time.time() - item['started'])) for item in self.recorded
                     if item['kind'] != 'check' or item['name']]
            if items:
                self.lose(items, 'The ROS stack restarted before robot work was confirmed finished.')
            else:
                self.clean_if_safe()

    @property
    def work_busy(self):
        return self.runner_busy or self.native_busy

    @property
    def work_waiting(self):
        return self.runner_waiting or bool(self.native_pending)

    @property
    def ready(self):
        return self.runner_ready and (self.native_host is None or self.native_ready)

    def external_status(self):
        ready = self.external_seen is not None and self.clock() - self.external_seen < LEASE_SECONDS
        return dict(enabled=self.external_lock, ready=ready,
                    allowControl=ready and self.external_allowed,
                    reason=('Waiting for the robot-side control policy.' if not ready else
                            self.external_reason or 'Control is disabled by the robot-side policy.')
                    if self.external_lock and not (ready and self.external_allowed) else '')

    def external_state(self, state):
        if (not self.external_lock or not isinstance(state, dict) or state.get('version') != 1
                or not isinstance(state.get('controllerId'), str) or not 1 <= len(state['controllerId']) <= 128
                or type(state.get('sequence')) is not int or state['sequence'] < 0
                or type(state.get('allowControl')) is not bool
                or not isinstance(state.get('reason', ''), str) or len(state.get('reason', '')) > 256):
            return
        self.tick_expiry()
        if state['controllerId'] in self.retired_external_controllers:
            return
        changed = self.external_controller is not None and self.external_controller != state['controllerId']
        if not changed and state['sequence'] <= self.external_sequence:
            return  # Replayed state never renews the policy heartbeat.
        if changed or (not state['allowControl'] and (self.external_allowed or self.external_controller is None)):
            if changed:
                self.retired_external_controllers.add(self.external_controller)
            self.fence_external('Robot-side control policy restarted.' if changed else
                                state.get('reason') or 'Control disabled by the robot-side policy.')
        self.external_controller = state['controllerId']
        self.external_sequence = state['sequence']
        self.external_seen = self.clock()
        self.external_allowed = state['allowControl']
        self.external_reason = state.get('reason', '')
        if not self.locking_enabled and self.external_allowed and not self.draining and not self.fault:
            self.reason = ''
        self.broadcast()

    def external_lost(self):
        self.external_seen = None
        self.fence_external('Robot-side policy connection lost. Request control after it reconnects.')
        self.broadcast()

    def fence_external(self, reason):
        self.external_allowed = False
        if self.transfer_target:
            target = self.clients.get(self.transfer_target)
            if target and target['request']:
                target['request'] = {**target['request'], 'state': 'cancelled', 'message': reason}
            self.transfer_target = None
        self.clear_requests(reason)
        if self.owner and not self.draining:
            self.release(reason, stop_persistent=True)
        elif self.work_busy or self.work_waiting or (not self.locking_enabled and
                (self.pending or any(client['wrote_topics'] for client in self.clients.values()))):
            self.release(reason, stop_persistent=True)

    def require_external_control(self):
        if self.external_lock and not self.external_status()['allowControl']:
            raise ValueError(self.external_status()['reason'])

    def lose(self, items, reason):
        """Fence work that can no longer report its own end.

        An accepted action goal is checked with its action server; anything else needs a person.
        """
        for item in items:
            self.lost[str(uuid.uuid4())] = dict(item, at=self.clock(), asked=None, watching=False)
        self.fault = reason
        logger.warning('Control blocked: %s Unfinished: %s', reason, self.describe_work())
        self.record_quietly()

    def found(self, lost_id):
        """Drop lost work that is proven, or was confirmed by a person, to be over."""
        item = self.lost.pop(lost_id)
        if item['watching'] and self.runner_send:
            self.runner_send(dict(op='unsubscribe', id='control-goal-' + lost_id, topic=action_topic(item['name'], 'status')))
        if not self.lost:
            self.fault = ''

    def check_lost_goals(self):
        """Ask action servers to cancel goals whose connection is gone, until one proves the goal ended."""
        for lost_id, item in self.lost.items():
            if item['goal'] and self.runner_send and (item['asked'] is None or self.clock() - item['asked'] >= GOAL_CHECK_SECONDS):
                item['asked'] = self.clock()
                self.runner_send(dict(op='call_service', id='control-goal-' + lost_id, service=action_topic(item['name'], 'cancel_goal'),
                                      type='action_msgs/srv/CancelGoal', timeout=GOAL_CHECK_SECONDS,
                                      args=dict(goal_info=dict(goal_id=dict(uuid=list(bytes.fromhex(item['goal'])))))))

    def goal_answer(self, message):
        """Apply an action server's answer about a lost goal, received on the private connection."""
        ended = []
        if message.get('op') == 'service_response' and str(message.get('id')).startswith('control-goal-'):
            lost_id = message['id'].removeprefix('control-goal-')
            item, values = self.lost.get(lost_id), message.get('values')
            if not item or message.get('result') is not True or not isinstance(values, dict):
                return
            if values.get('return_code') == GOAL_UNKNOWN:
                ended = [lost_id]  # It accepted this goal before, so it has since finished or restarted.
            elif not item['watching']:
                # Every other answer, "already terminated" included, is also given while a goal is
                # still cancelling. Only the status topic tells those apart.
                item['watching'] = True
                self.runner_send(dict(op='subscribe', id=message['id'], topic=action_topic(item['name'], 'status'),
                                      type='action_msgs/msg/GoalStatusArray'))
        elif message.get('op') == 'publish':
            for status in message['msg'].get('status_list', []):
                if status['status'] in (4, 5, 6):
                    goal = status['goal_info']['goal_id']['uuid']
                    goal = (base64.b64decode(goal) if isinstance(goal, str) else bytes(goal)).hex()
                    ended += [lost_id for lost_id, item in self.lost.items() if item['goal'] == goal
                              and message.get('topic') == action_topic(item['name'], 'status')]
        for lost_id in ended:
            logger.info('Action server for %s confirmed that its goal ended', self.lost[lost_id]['name'])
            self.found(lost_id)
        if ended:
            self.clean_if_safe()
            self.broadcast()

    def track(self, client_id, request_id, message, reply_seconds=None):
        key = (client_id, request_id)
        self.pending[key] = message
        self.held[key] = dict(id=str(uuid.uuid4()), since=self.clock(), started=time.time(), session=self.clients[client_id]['label'],
                              reply_by=None if reply_seconds is None else self.clock() + reply_seconds, answered=False, goal=None)
        try:
            self.dirty()
        except Exception:
            self.untrack(key)  # Not recorded, so never forwarded.
            raise

    def tracked(self, key):
        """A pending request as the journal and the recovery list describe it."""
        message, held = self.pending[key], self.held[key]
        barrier = is_barrier(key[1])
        return dict(kind='check' if barrier else 'service' if message['op'] == 'call_service' else 'action',
                    name='' if barrier else message.get('service') or message.get('action'),
                    session=held['session'], started=held['started'], goal=held['goal'])

    def tree(self):
        return dict(kind='tree', name=self.runner_name, session='', started=self.runner_started, goal=None)

    def native_tree(self):
        return dict(kind='tree', name='Native tree', session='', started=self.native_started, goal=None)

    def untrack(self, key):
        del self.pending[key]
        del self.held[key]

    def tree_clearable(self):
        # A persistent tree survives disconnects by design: only one that was asked to stop,
        # or a start the runner never acknowledged, counts as stuck.
        return bool(self.runner_waiting or (self.runner_busy and self.stop_persistent))

    def work(self):
        """Everything that reserves the robot, for people deciding what to check."""
        now = self.clock()
        items = []
        for key, held in self.held.items():
            item = self.tracked(key)
            items.append(dict(id=held['id'], kind=item['kind'], name=item['name'], session=item['session'],
                              seconds=int(now - held['since']), late=held['answered'], clearable=True))
        for lost_id, item in self.lost.items():
            # The action server gets a moment to answer before a person has to.
            items.append(dict(id=lost_id, kind=item['kind'], name=item['name'], session=item['session'],
                              seconds=int(now - item['since']), late=False, checking=bool(item['goal']), waitingOn=item.get('waitingOn', []),
                              clearable=not item['goal'] or now - item['at'] >= CLEAR_SECONDS))
        if self.runner_busy or self.runner_waiting:
            items.append(dict(id=str(self.runner_waiting or self.runner_session), kind='tree', name=self.runner_name, session='',
                              seconds=int(now - self.runner_since), late=bool(self.runner_waiting),
                              waitingOn=self.runner_waiting_on, clearable=self.tree_clearable()))
        if self.native_busy or self.native_pending:
            names = sorted({command['command'] for command in self.native_pending.values()})
            items.append(dict(id=json.dumps([self.native_session, sorted(self.native_pending)]), kind='tree', name='Native tree', session='',
                              seconds=int(now - self.native_since), late=bool(self.native_pending), waitingOn=names,
                              clearable=bool(self.native_pending or self.stop_persistent)))
        return items

    def describe_work(self):
        return ', '.join(' '.join(filter(None, (item['kind'], item['name'], f"({item['seconds']} s)"))) for item in self.work())

    def clear_id(self, items):
        """Names exactly the work a person may clear now; None while nothing is stuck."""
        if not self.fault and not (self.draining and self.clock() - self.held_since >= CLEAR_SECONDS):
            return None
        ids = sorted(item['id'] for item in items if item['clearable'])
        if not ids:
            return None
        return str(uuid.uuid5(uuid.UUID(self.clearance), json.dumps([self.fault, ids])))

    def clear_work(self, client_id, clear_id):
        current = self.clear_id(self.work())
        if not current or clear_id != current:
            raise ValueError('The unfinished work changed. Review the list and confirm again.')
        label = self.clients[client_id]['label']
        logger.warning('Unfinished work cleared by %s: %s', label, self.describe_work())
        self.clearance = str(uuid.uuid4())
        self.transfer_target = None
        for item in self.work():
            if item['clearable'] and item['id'] in self.lost:
                self.found(item['id'])
        for key in list(self.pending):
            self.untrack(key)
        if self.tree_clearable():
            if self.runner_send:
                self.runner_send(dict(op='publish', topic=BT_COMMAND, msg=dict(data=json.dumps(dict(
                    protocolVersion=1, command='abandon', sessionId=self.runner_waiting or self.runner_session)))))
            self.runner_waiting = None
        self.native_pending.clear()
        if self.native_busy and self.stop_persistent and self.runner_send:
            self.runner_send(dict(op='publish', topic=NATIVE_BT_COMMAND, msg=dict(data=json.dumps(dict(
                protocolVersion=2, requestId=str(uuid.uuid4()), command='abandon')))))
        self.reason = f'Unfinished work cleared by {label}.'
        self.clean_if_safe()

    def read_journal(self):
        try:
            items = json.loads(self.marker.read_text())['work']
            if items and all(item['kind'] in ('service', 'action', 'tree', 'check', 'unknown') and isinstance(item['name'], str)
                             and isinstance(item['session'], str) and type(item['started']) in (int, float) and math.isfinite(item['started'])
                             and (item['goal'] is None or len(bytes.fromhex(item['goal'])) == 16) for item in items):
                return items
        except (OSError, ValueError, TypeError, KeyError):
            pass
        # Written by an older gateway, or damaged: something ran, but nothing says what.
        return [dict(kind='unknown', name='', session='', started=time.time(), goal=None)]

    def dirty(self):
        """Durably record all unfinished work, before a new command is forwarded."""
        items = [self.tracked(key) for key in self.pending]
        items += [{key: item[key] for key in ('kind', 'name', 'session', 'started', 'goal')} for item in self.lost.values()]
        if self.runner_busy or self.runner_waiting:
            items.append(self.tree())
        if self.native_busy or self.native_pending:
            items.append(self.native_tree())
        if not self.marker or items == self.recorded:
            return
        self.marker.parent.mkdir(parents=True, exist_ok=True)
        # Replace the file whole, so a crash leaves the old list or the new one.
        partial = self.marker.with_name(self.marker.name + '.new')
        with partial.open('w') as file:
            json.dump(dict(version=1, work=items), file)
            file.flush()
            os.fsync(file.fileno())
        partial.replace(self.marker)
        descriptor = os.open(self.marker.parent, os.O_RDONLY)
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)
        self.recorded = items

    def record_quietly(self):
        # For changes that forward nothing: the previous record still fences a restart.
        try:
            self.dirty()
        except Exception as error:
            logger.error('Could not update the recovery journal: %s', error)

    def clean_if_safe(self):
        if self.pending or self.work_busy or self.work_waiting or self.fault:
            self.record_quietly()
        else:
            if self.marker:
                self.marker.unlink(missing_ok=True)
                self.recorded = None
            if self.draining:
                logger.info('Robot work finished; control is available')
                self.owner = self.token = None
                self.draining = False
                target = self.transfer_target
                self.transfer_target = None
                if not self.locking_enabled and (not self.external_lock or self.external_status()['allowControl']):
                    self.reason = ''
                if (target and self.clients.get(target, {}).get('connected')
                        and (not self.external_lock or self.external_status()['allowControl'])):
                    self.grant(target)
        self.retire_clients()

    def grant(self, client_id):
        self.clear_requests('Control changed; request control again if needed.')
        self.owner, self.token = client_id, str(uuid.uuid4())
        self.owner_label = self.clients[client_id]['label']
        logger.info('Control granted to %s', self.owner_label)
        self.clients[client_id]['error'] = ''
        self.expires = self.clock() + LEASE_SECONDS
        self.activity = self.clock()
        request = self.clients[client_id]['request']
        self.clients[client_id]['request'] = {**request, 'state': 'granted', 'message': 'Control granted.'} if request and request['state'] == 'accepted' else None

    def finish_request(self, request_id, state, message):
        request = self.control_requests.pop(request_id)
        client = self.clients.get(request['client'])
        if client:
            client['request'] = dict(id=request_id, state=state, message=message)

    def clear_requests(self, message):
        for request_id in list(self.control_requests):
            self.finish_request(request_id, 'cancelled', message)

    def retire_clients(self):
        for client_id, client in list(self.clients.items()):
            if not client['connected'] and not any(key[0] == client_id for key in self.pending):
                client['close']()
                del self.clients[client_id]

    def add(self, send, forward, close):
        client_id = str(uuid.uuid4())
        self.clients[client_id] = dict(label='Session ' + client_id[:8], send=send,
                                       forward=forward, close=close, connected=True, error='', used=set(), wrote_topics=False, request=None)
        self.broadcast()
        return client_id

    def snapshot(self, client_id, error=''):
        busy = len(self.pending) + int(self.work_busy or bool(self.work_waiting))
        work = self.work()
        return dict(version=1, backend=self.backend, selfId=client_id, owner=self.owner,
                    enabled=self.locking_enabled, idleMs=self.idle_seconds * 1000,
                    ownerLabel=self.clients.get(self.owner, {}).get('label', self.owner_label) if self.owner else None,
                    token=self.token if self.owner == client_id and not self.draining and not self.fault else None,
                    state='blocked' if self.fault else 'draining' if self.draining or (self.locking_enabled and busy and not self.owner) else 'owned' if self.owner else 'available',
                    ready=self.ready, pending=busy, adoptable=self.adoptable(), managing=self.managing, leaseMs=LEASE_SECONDS * 1000,
                    reason=self.fault or self.reason or ('Persistent robot work reserves control.' if self.locking_enabled and busy and not self.owner else ''), error=error,
                    requests=[dict(id=key, clientId=value['client'], label=self.clients[value['client']]['label'])
                              for key, value in self.control_requests.items()] if client_id == self.owner and self.token and not self.fault else [],
                    request=self.clients[client_id]['request'],
                    external=self.external_status(),
                    work=[{key: value for key, value in item.items() if key != 'id'} for item in work[:20]],
                    clearId=self.clear_id(work),
                    clients=[dict(id=key, label=value['label']) for key, value in self.clients.items() if value['connected']])

    def status(self, client_id, error=''):
        client = self.clients.get(client_id)
        if client and client['connected']:
            client['send'](dict(op='publish', topic=STATUS_TOPIC,
                                msg=dict(data=json.dumps(self.snapshot(client_id, error or client['error'])))))

    def broadcast(self):
        for client_id in list(self.clients):
            self.status(client_id)

    def forward(self, client_id, message, mutating=False):
        try:
            self.clients[client_id]['forward'](message)
        except Exception:
            # A failed read affects its connection, not another session's lease.
            # Admitted writes and previously pending work can have an uncertain
            # outcome, so retain the recovery fence when retiring that connection.
            if mutating and message['op'] == 'publish':
                self.lose([dict(kind='check', name=message['topic'], session=self.clients[client_id]['label'],
                                started=time.time(), since=self.clock(), goal=None)],
                          'A command could not be handed to ROS, so its outcome is unknown.')
            self.upstream_lost(client_id)

    def tick(self):
        self.tick_expiry()
        self.report_late_services()
        self.check_lost_goals()
        # Retry cancellation: a goal may not have been registered by rosbridge yet.
        if self.draining:
            self.cancel_work()
        self.broadcast()

    def report_late_services(self):
        # Tell the session its call timed out while still waiting for the reply that ends the reservation.
        for key, held in self.held.items():
            if held['answered'] or held['reply_by'] is None or self.clock() < held['reply_by']:
                continue
            held['answered'] = True
            message, client = self.pending[key], self.clients[key[0]]
            logger.warning('Service %s has not replied to %s; still waiting', message['service'], held['session'])
            if client['connected']:
                client['send'](dict(op='service_response', id=key[1], service=message['service'], result=False,
                                    values='Timeout exceeded while waiting for service response'))

    def release(self, reason, target=None, stop_persistent=False):
        self.clear_requests(reason)
        self.stop_persistent = stop_persistent
        self.managing = False
        self.transfer_target = target
        was_draining = self.draining
        if not was_draining:
            self.held_since = self.clock()
            logger.info('%s Unfinished: %s', reason, self.describe_work() or 'none')
        self.draining = True
        self.token = None
        self.reason = reason
        writers = [self.owner] if self.locking_enabled and self.owner else list(self.clients) if not self.locking_enabled else []
        # Ownership ends now. Pending work retains its own reservation and transport;
        # a disconnected session must not continue to appear as the controller.
        self.owner = self.owner_label = None
        for writer in writers:
            if was_draining or not self.clients[writer]['wrote_topics']:
                continue
            # A response on the same upstream socket is a FIFO barrier: earlier
            # topic publishes must leave rosbridge before another owner writes.
            request = dict(op='call_service', service='/rosapi/get_time', id='control-barrier-' + str(uuid.uuid4()), args={})
            self.track(writer, request['id'], request)
            self.clients[writer]['wrote_topics'] = False
            self.forward(writer, request)
        self.cancel_work()
        self.clean_if_safe()

    def cancel_work(self):
        for (client_id, _), message in list(self.pending.items()):
            if message['op'] == 'send_action_goal':
                self.forward(client_id, dict(op='cancel_action_goal', id=message['id'], action=message['action']), mutating=True)
        if self.stop_persistent and (self.runner_busy or self.runner_waiting) and self.runner_send:
            self.runner_send(dict(op='publish', topic=BT_COMMAND, msg=dict(data=json.dumps(dict(
                protocolVersion=1, command='stop', sessionId=self.runner_waiting or self.runner_session)))))
        if self.stop_persistent and self.native_busy and self.native_session and self.runner_send:
            self.runner_send(dict(op='publish', topic=NATIVE_BT_COMMAND, msg=dict(data=json.dumps(dict(
                protocolVersion=2, requestId=str(uuid.uuid4()), command='stop', sessionId=self.native_session)))))

    def adoptable(self):
        return bool(self.locking_enabled and not self.fault and self.ready and not self.pending and not self.work_waiting
                    and self.work_busy and (self.draining or not self.owner))

    def disconnect(self, client_id):
        client = self.clients.get(client_id)
        if not client:
            return
        client['connected'] = False
        for request_id, request in list(self.control_requests.items()):
            if request['client'] == client_id:
                self.finish_request(request_id, 'cancelled', 'Requesting session disconnected.')
        if self.owner == client_id and not self.draining:
            self.release('Controlling session disconnected; waiting for robot work to finish.')
        self.retire_clients()
        self.broadcast()

    def control(self, client_id, message):
        action = message.get('action')
        if not self.locking_enabled and action not in ('identify', 'status', 'clear_work'):
            raise ValueError('Session control locking is disabled for this deployment.')
        if action != 'heartbeat':
            self.clients[client_id]['error'] = ''
        if action in ('acquire', 'adopt', 'request', 'transfer', 'approve'):
            self.require_external_control()
        now = self.clock()
        if action == 'identify':
            label = message.get('label')
            if not isinstance(label, str) or not 1 <= len(label.strip()) <= 64:
                raise ValueError('Choose a session name of 1–64 characters.')
            self.clients[client_id]['label'] = label.strip()
            if self.owner == client_id:
                self.owner_label = label.strip()
        elif action == 'request':
            if self.fault or not self.ready:
                raise ValueError(self.fault or 'Waiting for behavior-tree runner status.')
            if self.draining or not self.token or not self.owner or self.owner == client_id:
                raise ValueError('Control is not held by another active session.')
            previous = self.clients[client_id]['request']
            if not previous or previous['id'] not in self.control_requests:
                request_id = str(uuid.uuid4())
                self.control_requests[request_id] = dict(client=client_id, expires=now + REQUEST_SECONDS)
                self.clients[client_id]['request'] = dict(id=request_id, state='pending', message='Waiting for the controller to grant or deny your request.')
        elif action == 'cancel_request':
            previous = self.clients[client_id]['request']
            if not previous or previous['id'] not in self.control_requests or message.get('requestId') != previous['id']:
                raise ValueError('This request is no longer pending.')
            self.finish_request(previous['id'], 'cancelled', 'Control request cancelled.')
        elif action == 'acquire':
            if self.fault or not self.ready:
                raise ValueError(self.fault or 'Waiting for behavior-tree runner status.')
            if self.draining or (self.owner and self.owner != client_id):
                raise ValueError('Control is held by another session or robot work is still finishing.')
            if not self.owner and (self.pending or self.work_busy or self.work_waiting):
                raise ValueError('Robot work is still running.')
            if not self.owner:
                self.grant(client_id)
                self.reason = ''
            self.expires = now + LEASE_SECONDS
        elif action == 'clear_work':
            self.clear_work(client_id, message.get('clearId'))
        elif action == 'adopt':
            if not self.adoptable():
                raise ValueError('The persistent run cannot be adopted until other work finishes.')
            self.grant(client_id)
            self.draining = False
            self.managing = True
            self.stop_persistent = False
            self.reason = 'Managing the persistent tree; new commands blocked until it finishes.'
        elif action in ('heartbeat', 'release', 'transfer', 'approve', 'deny'):
            if self.owner != client_id or not self.token or message.get('token') != self.token:
                raise ValueError('This control lease is no longer valid. Request control again.')
            if action == 'heartbeat':
                self.expires = now + LEASE_SECONDS
            elif action == 'release':
                self.release('Control released by its owner.', stop_persistent=True)
            else:
                request_id = message.get('requestId')
                if action in ('approve', 'deny'):
                    request = self.control_requests.get(request_id) if isinstance(request_id, str) else None
                    if not request:
                        raise ValueError('This control request is no longer pending.')
                    if action == 'deny':
                        self.finish_request(request_id, 'denied', f"{self.clients[client_id]['label']} denied your control request.")
                        self.broadcast()
                        return
                    target = request['client']
                else:
                    target = message.get('target')
                if self.fault or not self.ready:
                    raise ValueError(self.fault or 'Waiting for behavior-tree runner status.')
                if not isinstance(target, str) or target == client_id or not self.clients.get(target, {}).get('connected'):
                    raise ValueError('Select another connected session.')
                if self.pending or self.work_busy or self.work_waiting:
                    raise ValueError('Finish or stop running work before transferring control.')
                if action == 'approve':
                    self.finish_request(request_id, 'accepted', 'Request accepted; waiting for safe handover.')
                self.release('Control transferred by its owner.', target)
        elif action != 'status':
            raise ValueError('Unsupported control request.')
        self.broadcast()

    def reject(self, client_id, message, reason):
        self.clients[client_id]['error'] = reason
        self.status(client_id, reason)
        common = dict(id=message.get('id'))
        if message.get('op') == 'call_service':
            self.clients[client_id]['send'](dict(op='service_response', service=message.get('service'), result=False, values=reason, **common))
        elif message.get('op') == 'send_action_goal':
            response = dict(op='action_result', action=message.get('action'), result=False, status=0, values=reason, **common)
            # Refusing a new goal proves it never started. A reused ID or failure after
            # admission must not make an already pending goal look safe to forget.
            if isinstance(message.get('id'), str) and (client_id, message['id']) not in self.pending:
                response['roboboyWorkOutcome'] = 'not_started'
            self.clients[client_id]['send'](response)
        else:
            self.clients[client_id]['send'](dict(op='status', level='error', msg=reason, **common))

    def read_service(self, service):
        return service in READ_SERVICES or (
            service not in NEVER_OBSERVER_SERVICES and '/_action/' not in service
            and service.rsplit('/', 1)[-1] not in ('set_parameters', 'set_parameters_atomically')
            and any(pattern.match(service) for pattern in self.observer_services))

    def receive(self, client_id, message):
        if client_id not in self.clients or not self.clients[client_id]['connected']:
            return
        self.tick_expiry()
        mutating = False
        try:
            if not isinstance(message, dict):
                raise ValueError('Only JSON objects are accepted.')
            if message.get('op') == 'roboboy_frame':
                message = message.get('message')
                if not isinstance(message, dict):
                    raise ValueError('Invalid gateway frame.')
            op = message.get('op')
            if message.get('id') is not None and (not isinstance(message['id'], str) or len(message['id']) > 256):
                raise ValueError('Request IDs must be strings of at most 256 characters.')
            if op == 'roboboy_control':
                mutating = message.get('action') in ('release', 'transfer', 'approve', 'adopt', 'clear_work')
                self.control(client_id, message)
                return
            if op in ('subscribe', 'unsubscribe') and message.get('topic') == STATUS_TOPIC:
                self.status(client_id)
                return
            if op in ('subscribe', 'unsubscribe', 'advertise', 'unadvertise', 'publish'):
                if not canonical_name(message.get('topic')):
                    raise ValueError('Topics must use absolute canonical ROS names.')
                if message['topic'] in (STATUS_TOPIC, BT_STATUS, NATIVE_BT_EVENTS) and op not in ('subscribe', 'unsubscribe'):
                    raise ValueError('This status topic is read-only.')
                if message['topic'].startswith(EXTERNAL_PREFIX) and op not in ('subscribe', 'unsubscribe'):
                    raise ValueError('Robot-side control policy can only be changed through native ROS.')
            if op in ('call_service', 'cancel_action_goal', 'send_action_goal'):
                if not canonical_name(message.get('service') if op == 'call_service' else message.get('action')):
                    raise ValueError('Services/actions must use absolute canonical ROS names.')
                if message.get('service', message.get('action', '')).startswith(EXTERNAL_PREFIX) and not (op == 'call_service' and parameter_read(message)):
                    raise ValueError('Robot-side control policy can only be changed through native ROS.')
                if message.get('service') in ('/rosapi/set_param', '/rosapi/delete_param'):
                    args = message.get('args')
                    name = args.get('name', '') if isinstance(args, dict) else ''
                    if isinstance(name, str) and name.lstrip('/').startswith(EXTERNAL_PREFIX.lstrip('/')):
                        raise ValueError('Robot-side control policy can only be changed through native ROS.')
            read = op in ('subscribe', 'unsubscribe', 'advertise', 'unadvertise', 'set_level')
            read = read or (op == 'call_service' and (self.read_service(message['service']) or parameter_read(message)))
            read = read or (op == 'publish' and message.get('topic') == '/roboboy/inspection/request')
            command = topic_command(message) if op == 'publish' else {}
            read = read or (op == 'publish' and message.get('topic') == BT_COMMAND and command.get('protocolVersion') == 1 and command.get('command') == 'status')
            read = read or (op == 'publish' and message.get('topic') == NATIVE_BT_COMMAND and command.get('protocolVersion') == 2 and command.get('command') in ('discover', 'status'))
            read = read or (op == 'publish' and message.get('topic') == '/roboboy/recorder/command' and command.get('version') == 1 and command.get('action') in ('status', 'folders'))
            if op not in ('subscribe', 'unsubscribe', 'advertise', 'unadvertise', 'set_level', 'call_service', 'publish', 'send_action_goal', 'cancel_action_goal'):
                raise ValueError('Unsupported operation; server/service/action advertisement is disabled.')
            if message.get('latch'):
                raise ValueError('Latched command publishers are disabled to prevent replay after handover.')
            if not read:
                if self.fault or not self.ready:
                    raise ValueError(self.fault or 'Waiting for behavior-tree runner status.')
                self.require_external_control()
                if self.draining:
                    raise ValueError('Robot work is still finishing.')
                if self.locking_enabled and (self.owner != client_id or not self.token or message.get('controlToken') != self.token):
                    raise ValueError('Read-only session: request control before sending robot commands.')
                if self.managing and not (op == 'publish' and (
                        (message.get('topic') == BT_COMMAND and command.get('command') in ('stop', 'pause', 'resume')) or
                        (message.get('topic') == NATIVE_BT_COMMAND and command.get('command') in ('stop', 'cancel')))):
                    raise ValueError('Managing a persistent tree: stop or finish it before sending other commands.')
                mutating = True
                if op == 'cancel_action_goal':
                    previous = self.pending.get((client_id, message.get('id')))
                    if not previous or previous.get('action') != message['action']:
                        raise ValueError('Only this session’s tracked action goals can be cancelled.')
                if op == 'call_service' and '/_action/' in message['service']:
                    raise ValueError('Use send_action_goal for actions so their full lifetime can be tracked.')
                if op == 'send_action_goal' and not (isinstance(message.get('action_type'), str) and message['action_type']):
                    # rosbridge drops such a goal without any reply, so it must never be reserved.
                    raise ValueError('Action goals require an action_type.')
                if op in ('call_service', 'send_action_goal'):
                    request_id = message.get('id')
                    if not isinstance(request_id, str) or not 1 <= len(request_id) <= 256 or request_id in self.clients[client_id]['used']:
                        raise ValueError('Mutating requests require a unique request id.')
                    if len(self.pending) >= 128 or len(self.clients[client_id]['used']) >= 100000:
                        raise ValueError('Too many requests; finish running work or reconnect.')
                    self.clients[client_id]['used'].add(request_id)
                    # Never allow compression/fragmentation to hide a terminal response.
                    message = {**message, 'compression': 'none'}
                    message.pop('fragment_size', None)
                    reply_seconds = None
                    if op == 'call_service':
                        reply_seconds = message.get('timeout')
                        if type(reply_seconds) not in (int, float) or not math.isfinite(reply_seconds):
                            reply_seconds = SERVICE_REPLY_SECONDS
                        elif reply_seconds <= 0:
                            reply_seconds = None  # The session asked to wait for as long as it takes.
                        message['timeout'] = SERVICE_WAIT_SECONDS
                    self.track(client_id, request_id, message, reply_seconds)
                if op == 'publish' and message.get('topic') == NATIVE_BT_COMMAND:
                    request_id = command.get('requestId')
                    if (command.get('protocolVersion') != 2 or command.get('command') not in
                            ('validate', 'load', 'start', 'stop', 'cancel', 'reset', 'set_enabled')):
                        raise ValueError('Invalid native behavior-tree command.')
                    if not self.native_ready:
                        raise ValueError('Waiting for native behavior-tree runner status.')
                    if (not isinstance(request_id, str) or not 1 <= len(request_id) <= 128 or
                            request_id in self.native_used or len(self.native_used) >= 100000 or len(self.native_pending) >= 128):
                        raise ValueError('Native commands require a new request id and available capacity.')
                    if not self.native_busy and not self.native_pending:
                        self.native_since, self.native_started = self.clock(), time.time()
                    self.native_used.add(request_id)
                    self.native_pending[request_id] = command
                    try:
                        self.dirty()
                    except Exception:
                        del self.native_pending[request_id]  # Not recorded, so never forwarded.
                        raise
                if op == 'publish' and message.get('topic') == BT_COMMAND:
                    if command.get('protocolVersion') != 1 or command.get('command') not in ('start', 'stop', 'pause', 'resume'):
                        raise ValueError('Invalid behavior-tree command.')
                    if command['command'] == 'start':
                        session = command.get('sessionId')
                        if not isinstance(session, str) or not 1 <= len(session) <= 128 or session in self.runner_sessions or session == self.runner_session or not isinstance(command.get('tree'), dict) or not isinstance(command['tree'].get('nodes'), list):
                            raise ValueError('A valid tree and session id are required.')
                        if self.work_busy or self.work_waiting:
                            raise ValueError('A persistent behavior tree is already running.')
                        self.runner_sessions.add(session)
                        self.runner_waiting = session
                        self.runner_since, self.runner_started = self.clock(), time.time()
                        self.runner_name = str(command['tree'].get('name') or '')[:128]
                        self.runner_waiting_on = []
                        try:
                            self.dirty()
                        except Exception:
                            self.runner_waiting = None  # Not recorded, so never forwarded.
                            raise
                if op == 'publish':
                    self.clients[client_id]['wrote_topics'] = True
                self.clients[client_id]['error'] = ''
                self.activity = self.clock()
            forwarded = {key: value for key, value in message.items() if key != 'controlToken'}
            self.forward(client_id, forwarded, mutating=not read)
        except (ValueError, TypeError) as error:
            self.reject(client_id, message if isinstance(message, dict) else {}, str(error))
        except Exception:
            if mutating:
                self.lose([dict(kind='unknown', name='', session=self.clients[client_id]['label'], started=time.time(), since=self.clock(), goal=None)],
                          'The recovery record could not be written, so the command was not sent.')
                self.release(self.fault)
                self.broadcast()
            else:
                self.reject(client_id, message if isinstance(message, dict) else {}, 'Session failed; reconnect to the ROS gateway.')
                self.upstream_lost(client_id)

    def tick_expiry(self):
        now = self.clock()
        if self.external_lock and self.external_seen is not None and now - self.external_seen >= LEASE_SECONDS:
            self.external_seen = None
            self.fence_external('Robot-side policy heartbeat expired. Request control after it reconnects.')
        for request_id, request in list(self.control_requests.items()):
            if now >= request['expires']:
                self.finish_request(request_id, 'expired', 'Control request expired after 1 minute. You can request again.')
        if self.runner_ready and now - self.runner_seen >= LEASE_SECONDS:
            self.runner_ready = False
            self.reason = 'Waiting for behavior-tree runner status.'
        if self.native_ready and now - self.native_seen >= LEASE_SECONDS:
            self.native_ready = False
            self.reason = 'Waiting for native behavior-tree runner status.'
        if self.owner and not self.draining:
            if now >= self.expires:
                self.release('Control heartbeat expired.')
            elif self.idle_seconds > 0 and now - self.activity >= self.idle_seconds and not self.pending and not self.work_busy and not self.work_waiting:
                self.release('Control released after inactivity.')

    def upstream(self, client_id, message):
        """Apply a rosbridge message; returns False when the session must not see it."""
        key = (client_id, message.get('id'))
        pending = self.pending.get(key)
        if message.get('op') == 'action_accepted':
            # Private to the patched rosbridge: the goal's ROS id lets a later process ask about it.
            goal = message.get('goalId')
            if pending and pending['op'] == 'send_action_goal' and isinstance(goal, str) and re.fullmatch('[0-9a-f]{32}', goal):
                self.held[key]['goal'] = goal
                self.record_quietly()
            return False
        if pending:
            service = pending['op'] == 'call_service' and message.get('op') == 'service_response'
            action = pending['op'] == 'send_action_goal' and message.get('op') == 'action_result'
            terminal = service and message.get('result') is True
            # Any answer to our own barrier proves the queued topic writes left rosbridge;
            # whether rosapi was up or quick enough to serve it is irrelevant.
            terminal = terminal or (service and is_barrier(key[1]))
            terminal = terminal or (action and message.get('status') in (4, 5, 6))
            # Only the private, patched rosbridge can attest that work never started.
            # Generic failures may occur after submission and must stay fenced.
            not_started = message.get('result') is False and message.get('roboboyWorkOutcome') == 'not_started'
            terminal = terminal or (service and not_started and message.get('service') == pending['service'])
            terminal = terminal or (action and not_started and message.get('action') == pending['action']
                                    and type(message.get('status')) is int and message['status'] == 0)
            terminal = terminal or (action and message.get('result') is False and message.get('action') == pending['action']
                                    and message.get('roboboyWorkOutcome') == 'goal_unknown')
            answered = service and self.held[key]['answered']
            if terminal:
                self.untrack(key)
                if not self.pending and self.reason == UNCERTAIN:
                    self.reason = ''
                self.clean_if_safe()
                self.broadcast()
            elif service or action:
                logger.warning('Uncertain outcome for %s: %s', pending.get('service') or pending.get('action'), str(message.get('values'))[:200])
                self.held[key]['answered'] = True
                self.reason = UNCERTAIN
                self.broadcast()
            return not answered
        return True

    def runner_status(self, status):
        if not isinstance(status, dict) or status.get('protocolVersion') != 1 or status.get('state') not in ('idle', 'running', 'paused') or type(status.get('activeWork')) is not int or status['activeWork'] < 0 or not isinstance(status.get('runnerId'), str):
            return
        incarnation = status['runnerId']
        if self.runner_incarnation and self.runner_incarnation != incarnation and (self.runner_busy or self.runner_waiting):
            tree, waiting_on = dict(self.tree(), since=self.runner_since), self.runner_waiting_on
            self.runner_waiting = None
            self.runner_busy = False
            self.lose([dict(tree, waitingOn=waiting_on)], 'The behavior-tree runner restarted while a tree was running.')
        self.runner_incarnation = incarnation
        if self.reason == 'Waiting for behavior-tree runner status.':
            self.reason = ''
        self.runner_ready = True
        self.runner_seen = self.clock()
        self.runner_session = status.get('sessionId')
        was_busy = self.runner_busy
        self.runner_busy = status['state'] != 'idle' or status['activeWork'] > 0
        if self.runner_busy:
            if not was_busy and not self.runner_waiting:
                self.runner_since, self.runner_started = self.clock(), time.time()
            self.runner_name = str(status.get('treeName') or '')[:128]
            waiting_on = status.get('waitingOn')
            self.runner_waiting_on = [str(name)[:512] for name in waiting_on[:8]] if isinstance(waiting_on, list) else []
        elif not self.work_busy and not self.work_waiting and self.managing:
            self.managing = False
            self.reason = ''
        if self.runner_waiting == self.runner_session:
            self.runner_waiting = None
        self.clean_if_safe()
        self.broadcast()

    def native_status(self, event):
        if (not isinstance(event, dict) or event.get('protocolVersion') != 2 or
                event.get('type') not in ('snapshot', 'response', 'log') or
                not isinstance(event.get('hostId'), str) or not event['hostId'] or
                type(event.get('sequence')) is not int or event['sequence'] < 0 or
                type(event.get('activeWork')) is not int or event['activeWork'] < 0):
            return
        was_busy = self.native_busy
        session = event.get('session')
        if session is not None and (not isinstance(session, dict) or not isinstance(session.get('id'), str) or
                session.get('state') not in ('loaded', 'running', 'completed', 'stopped', 'cancelled', 'error')):
            return
        if self.native_host == event['hostId'] and event['sequence'] <= self.native_sequence:
            return
        if self.native_host and self.native_host != event['hostId'] and (self.native_busy or self.native_pending):
            tree = dict(self.native_tree(), since=self.native_since)
            self.native_pending.clear()
            self.native_busy = False
            self.lose([tree], 'The native behavior-tree runner restarted while a tree was running.')
        self.native_host, self.native_sequence = event['hostId'], event['sequence']
        self.native_ready, self.native_seen = True, self.clock()
        if event.get('type') == 'response':
            self.native_pending.pop(event.get('requestId'), None)
        # Only managed snapshots establish readiness or retire reservations;
        # external observations omit the managed session and are ignored above.
        self.native_session = session['id'] if session else None
        self.native_busy = bool(session and session['state'] == 'running') or event['activeWork'] > 0
        if self.native_busy and not was_busy and not self.native_pending:
            self.native_since, self.native_started = self.clock(), time.time()
        if self.reason == 'Waiting for native behavior-tree runner status.':
            self.reason = ''
        if not self.work_busy and not self.work_waiting and self.managing:
            self.managing = False
            self.reason = ''
        if self.draining and self.native_busy and not was_busy:
            self.cancel_work()
        self.clean_if_safe()
        self.broadcast()

    def upstream_lost(self, client_id):
        keys = [key for key in self.pending if key[0] == client_id]
        # rosbridge discards a closed connection's queue, so a barrier for topic writes has served its purpose.
        items = [dict(self.tracked(key), since=self.held[key]['since']) for key in keys if not is_barrier(key[1])]
        for key in keys:
            self.untrack(key)
        if items:
            self.lose(items, 'The connection to ROS was lost while work was running.')
        elif keys:
            self.clean_if_safe()
        self.disconnect(client_id)


class GatewaySocket(tornado.websocket.WebSocketHandler):
    def initialize(self, authority, upstream_url, allowed_origins):
        self.authority = authority
        self.upstream_url = upstream_url
        self.allowed_origins = allowed_origins
        self.client_id = None
        self.upstream_socket = None
        self.parameter_reads = set()
        self.type_probes = {}

    def check_origin(self, origin):
        # Origin restricts browser pages, not users: native clients can omit or
        # spoof it. Perimeter authentication/network policy is still required.
        return self.allowed_origins is None or origin in self.allowed_origins

    def get_compression_options(self):
        return {}

    async def open(self):
        self.set_nodelay(True)
        self.ws_connection.stream.max_write_buffer_size = 20000000
        try:
            self.upstream_socket = await tornado.websocket.websocket_connect(self.upstream_url, max_message_size=10000000)
        except Exception:
            self.close(1013, 'ROS bridge unavailable')
            return
        if self.ws_connection is None:
            self.upstream_socket.close()
            return
        self.client_id = self.authority.add(self.send, self.forward, self.upstream_socket.close)
        asyncio.create_task(self.read_upstream())

    def send(self, message):
        if self.ws_connection and not self.ws_connection.is_closing():
            try:
                self.write_message(json.dumps(message)).add_done_callback(self.client_write_finished)
            except tornado.iostream.StreamBufferFullError:
                self.close(1013, 'Client is too slow')

    def client_write_finished(self, future):
        if not future.cancelled() and future.exception():
            self.close(1011, 'Client write failed')

    def forward(self, message):
        if message.get('op') == 'call_service' and parameter_read(message):
            # rosbridge ignores the caller's `type` hint. Verify the ROS graph's actual
            # type before treating an arbitrary node's named service as observer-safe.
            if len(self.parameter_reads) >= 32:
                self.authority.reject(self.client_id, message, 'Too many pending parameter reads.')
                return
            task = asyncio.create_task(self.forward_parameter_read(message))
            self.parameter_reads.add(task)
            task.add_done_callback(self.parameter_reads.discard)
            return
        self.write_upstream(message)

    async def forward_parameter_read(self, message):
        probe_id = 'private-parameter-type-' + str(uuid.uuid4())
        future = asyncio.get_running_loop().create_future()
        self.type_probes[probe_id] = future
        try:
            self.write_upstream(dict(op='call_service', id=probe_id, service='/rosapi/service_type',
                                     type='rosapi_msgs/srv/ServiceType', args=dict(service=message['service'])))
            response = await asyncio.wait_for(future, 3)
            values = response.get('values')
            if (response.get('result') is not True or not isinstance(values, dict)
                    or values.get('type') != message['type']):
                raise ValueError('The ROS host did not confirm the standard parameter service type.')
            client = self.authority.clients.get(self.client_id)
            if client and client['connected']:
                self.write_upstream(message)
        except asyncio.CancelledError:
            pass
        except Exception as error:
            if self.authority.clients.get(self.client_id, {}).get('connected'):
                self.authority.reject(self.client_id, message, str(error) or 'Parameter service type check timed out.')
        finally:
            self.type_probes.pop(probe_id, None)

    def write_upstream(self, message):
        if not self.upstream_socket or not self.upstream_socket.protocol:
            raise RuntimeError('ROS bridge unavailable')
        future = self.upstream_socket.write_message(json.dumps(message))
        future.add_done_callback(self.write_finished)

    def write_finished(self, future):
        if not future.cancelled() and future.exception():
            self.authority.upstream_lost(self.client_id)
            self.close(1011, 'ROS bridge write failed')

    async def read_upstream(self):
        try:
            while True:
                raw = await self.upstream_socket.read_message()
                if raw is None:
                    break
                if isinstance(raw, str):
                    message = json.loads(raw)
                    if message.get('op') == 'service_response' and isinstance(message.get('id'), str) and (
                            message['id'] in self.type_probes or
                            (message.get('service') == '/rosapi/service_type' and message['id'].startswith('private-parameter-type-'))):
                        future = self.type_probes.get(message['id'])
                        if future and not future.done():
                            future.set_result(message)
                        continue
                    if not self.authority.upstream(self.client_id, message):
                        continue
                    # An observer may subscribe to authority status only locally.
                    if message.get('op') == 'publish' and message.get('topic') == STATUS_TOPIC:
                        continue
                if self.ws_connection and not self.ws_connection.is_closing():
                    # Keep consuming terminal results even if the observer stalls.
                    try:
                        self.write_message(raw, binary=isinstance(raw, bytes)).add_done_callback(self.client_write_finished)
                    except tornado.iostream.StreamBufferFullError:
                        self.close(1013, 'Client is too slow')
        except Exception:
            pass
        finally:
            self.authority.upstream_lost(self.client_id)
            self.close(1011, 'ROS bridge disconnected')

    def on_message(self, raw):
        try:
            message = json.loads(raw) if isinstance(raw, str) else None
        except ValueError:
            message = None
        self.authority.receive(self.client_id, message)

    def on_close(self):
        for task in self.parameter_reads:
            task.cancel()
        if self.client_id:
            self.authority.disconnect(self.client_id)


async def monitor_runner(authority, url):
    while True:
        socket = None
        try:
            socket = await tornado.websocket.websocket_connect(url, max_message_size=10000000)
            authority.runner_send = lambda message: socket.write_message(json.dumps(message))
            await socket.write_message(json.dumps(dict(op='subscribe', topic=BT_STATUS, type='std_msgs/msg/String')))
            await socket.write_message(json.dumps(dict(op='advertise', topic=BT_COMMAND, type='std_msgs/msg/String')))
            await socket.write_message(json.dumps(dict(op='publish', topic=BT_COMMAND, msg=dict(data=json.dumps(dict(protocolVersion=1, command='status'))))))
            await socket.write_message(json.dumps(dict(op='subscribe', topic=NATIVE_BT_EVENTS, type='std_msgs/msg/String')))
            await socket.write_message(json.dumps(dict(op='advertise', topic=NATIVE_BT_COMMAND, type='std_msgs/msg/String')))
            await socket.write_message(json.dumps(dict(op='publish', topic=NATIVE_BT_COMMAND, msg=dict(data=json.dumps(dict(
                protocolVersion=2, requestId=str(uuid.uuid4()), command='status'))))))
            if authority.external_lock:
                await socket.write_message(json.dumps(dict(op='subscribe', topic=EXTERNAL_STATE, type='std_msgs/msg/String')))
            while True:
                raw = await socket.read_message()
                if raw is None:
                    break
                message = json.loads(raw)
                if message.get('op') == 'publish' and message.get('topic') == BT_STATUS:
                    authority.runner_status(topic_command(message))
                elif message.get('op') == 'publish' and message.get('topic') == NATIVE_BT_EVENTS:
                    authority.native_status(topic_command(message))
                elif message.get('op') == 'service_response' or str(message.get('topic')).endswith('/_action/status'):
                    authority.goal_answer(message)
                elif authority.external_lock and message.get('op') == 'publish':
                    if message.get('topic') == EXTERNAL_STATE:
                        authority.external_state(topic_command(message))
        except Exception:
            pass
        finally:
            authority.runner_ready = False
            authority.native_ready = False
            authority.runner_send = None
            for item in authority.lost.values():
                item['watching'] = False
            if authority.external_lock:
                authority.external_lost()
            authority.broadcast()
            if socket:
                socket.close()
        await asyncio.sleep(1)


def application(authority, upstream_url, allowed_origins=None):
    # Use Tornado's version-appropriate pong timeout. In 6.4 a timeout equal
    # to the interval can close a healthy socket before its first ping.
    # Transport keepalive is independent of the 10-second control lease.
    return tornado.web.Application([(r'/.*', GatewaySocket, dict(authority=authority, upstream_url=upstream_url, allowed_origins=allowed_origins))], websocket_max_message_size=10000000,
                                   websocket_ping_interval=3)


def idle_timeout(value):
    try:
        seconds = float(value)
    except ValueError:
        raise argparse.ArgumentTypeError('Idle timeout must be a number of seconds.') from None
    if not math.isfinite(seconds * 1000) or seconds < 0:
        raise argparse.ArgumentTypeError('Idle timeout must be finite and nonnegative; 0 disables idle expiry.')
    return seconds


def observer_services(value):
    try:
        service_patterns(value)
    except ValueError as error:
        raise argparse.ArgumentTypeError(str(error)) from None
    return value


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=9090)
    parser.add_argument('--address', default=os.environ.get('ROBOBOY_SERVICE_BIND_ADDRESS', '0.0.0.0'))
    parser.add_argument('--upstream-port', type=int, default=9092)
    parser.add_argument('--journal', default='/var/lib/roboboy-control/unconfirmed')
    parser.add_argument('--allowed-origins', default=os.environ.get('ROBOBOY_CONTROL_ALLOWED_ORIGINS', ''),
                        help='Comma-separated exact browser Origin values; empty preserves cross-origin access. Not authentication.')
    parser.add_argument('--external-lock', choices=('true', 'false'),
                        default=os.environ.get('ROBOBOY_EXTERNAL_CONTROL_LOCK', 'false').strip().lower(),
                        help='Require the robot-side ROS allow_control switch (default: false).')
    parser.add_argument('--control-locking', choices=('true', 'false'),
                        default=os.environ.get('ROBOBOY_CONTROL_LOCKING_ENABLED', 'true').strip().lower(),
                        help='Require exclusive session ownership (default: true).')
    parser.add_argument('--idle-seconds', type=idle_timeout,
                        default=os.environ.get('ROBOBOY_CONTROL_IDLE_SECONDS', str(IDLE_SECONDS)),
                        help='Release idle ownership after this many seconds; 0 keeps it until release or connection loss (default: 120).')
    parser.add_argument('--observer-services', type=observer_services,
                        default=os.environ.get('ROBOBOY_CONTROL_OBSERVER_SERVICES', ''),
                        help='Comma-separated services that cannot change robot state, callable without control (* and ** patterns).')
    args = parser.parse_args(argv)
    if args.external_lock not in ('true', 'false'):
        parser.error('ROBOBOY_EXTERNAL_CONTROL_LOCK must be true or false.')
    if args.control_locking not in ('true', 'false'):
        parser.error('ROBOBOY_CONTROL_LOCKING_ENABLED must be true or false.')
    return args


def main():
    args = parse_args()
    logging.basicConfig(level=logging.INFO, format='[control_gateway] %(levelname)s %(message)s')
    authority = Authority(args.journal, external_lock=args.external_lock == 'true',
                          locking_enabled=args.control_locking == 'true', idle_seconds=args.idle_seconds,
                          observer_services=args.observer_services)
    url = f'ws://127.0.0.1:{args.upstream_port}'
    allowed_origins = frozenset(origin.strip() for origin in args.allowed_origins.split(',') if origin.strip()) if args.allowed_origins.strip() else None
    application(authority, url, allowed_origins).listen(args.port, address=args.address)
    tornado.ioloop.PeriodicCallback(authority.tick, 1000).start()
    tornado.ioloop.IOLoop.current().spawn_callback(monitor_runner, authority, url)
    tornado.ioloop.IOLoop.current().start()


if __name__ == '__main__':
    main()
