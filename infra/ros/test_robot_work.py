import unittest
from concurrent.futures import Future
from types import SimpleNamespace
from robot_work import RobotWork


class Handle:
    def __init__(self, accepted=True):
        self.accepted = accepted
        self.result = Future()
        self.cancelled = 0
    def get_result_async(self):
        return self.result
    def cancel_goal_async(self):
        self.cancelled += 1
        self.answer = Future()
        return self.answer


class WorkTests(unittest.TestCase):
    def test_service_retained_after_local_timeout_until_actual_response(self):
        work, future, disposed = RobotWork(), Future(), []
        work.service('/reset', future, lambda: disposed.append(True))
        self.assertEqual(work.count, 1)
        # No completion from a UI/node timeout: future is still live.
        self.assertFalse(disposed)
        future.set_result({'success': True})
        self.assertEqual(work.count, 0)
        self.assertEqual(disposed, [True])

    def test_uncertain_service_failure_keeps_fence(self):
        work, future = RobotWork(), Future()
        work.service('/reset', future, lambda: None)
        future.set_exception(RuntimeError('transport lost'))
        self.assertEqual(work.count, 1)

    def test_late_accepted_goal_cancelled_but_retained_until_terminal(self):
        work, future, disposed = RobotWork(), Future(), []
        tracking = work.action('/move', future, lambda: disposed.append(True), lambda: True)
        handle = Handle()
        future.set_result(handle)
        self.assertEqual(handle.cancelled, 1)
        self.assertEqual(work.count, 1)
        self.assertEqual(tracking['result'], handle.result)
        handle.result.set_result(SimpleNamespace(status=5))
        self.assertEqual(work.count, 0)
        self.assertEqual(disposed, [True])

    def test_rejected_goal_is_safe_to_release(self):
        work, future, disposed = RobotWork(), Future(), []
        work.action('/move', future, lambda: disposed.append(True), lambda: False)
        future.set_result(Handle(False))
        self.assertEqual(work.count, 0)
        self.assertEqual(disposed, [True])

    def test_unknown_result_keeps_fence(self):
        work, future = RobotWork(), Future()
        work.action('/move', future, lambda: None, lambda: False)
        handle = Handle()
        future.set_result(handle)
        handle.result.set_result(SimpleNamespace(status=0))
        self.assertEqual(work.count, 1)

    def test_worker_token_not_released_until_worker_exits(self):
        work = RobotWork()
        token = work.begin()
        self.assertEqual(work.count, 1)
        work.finish(token)
        work.finish(token)
        self.assertEqual(work.count, 0)

    def test_abandon_drops_requests_but_never_workers(self):
        work, reply, goal, disposed = RobotWork(), Future(), Future(), []
        worker = work.begin()
        work.service('/reset', reply, lambda: disposed.append('service'))
        work.action('/move', goal, lambda: disposed.append('action'), lambda: True)
        self.assertEqual(work.waiting_on, ['/reset', '/move'])
        work.abandon()
        self.assertEqual((work.count, work.waiting_on, disposed), (1, [], []))
        late = Handle()
        goal.set_result(late)  # Accepted after being abandoned: still cancelled.
        self.assertEqual(late.cancelled, 1)
        reply.set_result({'success': True})
        work.finish(worker)
        self.assertEqual(work.count, 0)

    def test_cancelled_goal_ends_only_when_its_server_no_longer_knows_it(self):
        work, future, disposed, handle = RobotWork(), Future(), [], Handle()
        work.action('/move', future, lambda: disposed.append(True), lambda: False)
        future.set_result(handle)
        work.retry_cancels()  # Nobody asked to cancel yet.
        self.assertEqual(handle.cancelled, 0)
        work.cancel_goals()
        # Accepted, rejected and "already terminated" are all given while the goal still runs.
        for code in (0, 1, 3):
            handle.answer.set_result(SimpleNamespace(return_code=code))
            self.assertEqual(work.count, 1)
            work.retry_cancels()
        handle.answer.set_exception(RuntimeError('transport lost'))
        self.assertEqual(work.count, 1)
        work.retry_cancels()
        handle.answer.set_result(SimpleNamespace(return_code=2))
        self.assertEqual((work.count, disposed), (0, [True]))
        handle.result.set_result(SimpleNamespace(status=4))
        self.assertEqual(disposed, [True])
