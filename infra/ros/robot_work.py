"""Track ROS work until the robot confirms completion, independently of UI timeouts."""
import threading

GOAL_UNKNOWN = 2  # action_msgs/srv/CancelGoal ERROR_UNKNOWN_GOAL_ID


class RobotWork:
    def __init__(self):
        self._lock = threading.RLock()
        self._workers = set()
        self._requests = {}  # Work ROS must confirm, by token -> the service or action name
        self._goals = {}  # Accepted goals, by token -> function that asks the server to cancel
        self._cancelling = set()

    @property
    def count(self):
        with self._lock:
            return len(self._workers) + len(self._requests)

    @property
    def waiting_on(self):
        with self._lock:
            return list(self._requests.values())

    def begin(self, request=None):
        """Count a local worker thread, or the named ROS request when one is given."""
        token = object()
        with self._lock:
            if request is None:
                self._workers.add(token)
            else:
                self._requests[token] = request
        return token

    def finish(self, token):
        with self._lock:
            self._workers.discard(token)
            self._requests.pop(token, None)
            self._goals.pop(token, None)
            self._cancelling.discard(token)

    def abandon(self):
        """Stop counting requests a person confirmed are over.

        Workers stay counted, because they end on their own once stopped and must never
        overlap a new run. Clients stay alive, so a goal accepted late is still cancelled.
        """
        with self._lock:
            self._requests.clear()
            self._goals.clear()
            self._cancelling.clear()

    def cancel_goals(self):
        with self._lock:
            goals = list(self._goals.values())
        for cancel in goals:
            cancel()

    def retry_cancels(self):
        """Ask again about cancelled goals: a restarted server is the only one that can say they are gone."""
        with self._lock:
            goals = [self._goals[token] for token in self._cancelling]
        for cancel in goals:
            cancel()

    def service(self, name, future, dispose):
        token = self.begin(name)

        def done(completed):
            try:
                completed.result()
            except Exception:
                # Transport/client failure does not prove that a service stopped.
                return
            self.finish(token)
            dispose()
        future.add_done_callback(done)

    def action(self, name, future, dispose, should_cancel):
        token = self.begin(name)
        tracking = {'ready': threading.Event()}

        def finished():
            self.finish(token)
            with self._lock:
                ended, tracking['ended'] = tracking.get('ended'), True
            if not ended:
                dispose()

        def terminal(completed):
            try:
                if completed.result().status not in (4, 5, 6):
                    return
            except Exception:
                return
            finished()

        def cancelled(completed):
            # Other codes are also given while the goal is still cancelling, so only its result
            # ends those. A server that accepted this goal and no longer knows it has restarted.
            try:
                unknown = completed.result().return_code == GOAL_UNKNOWN
            except Exception:
                return
            if unknown:
                with self._lock:
                    counted = self._goals.pop(token, None)
                    self._cancelling.discard(token)
                if counted:
                    finished()

        def cancel():
            with self._lock:
                if token not in self._goals:
                    return
                self._cancelling.add(token)
            try:
                tracking['handle'].cancel_goal_async().add_done_callback(cancelled)
            except Exception:
                pass  # Best effort during shutdown or transport loss; retried while it is counted.
        tracking['cancel'] = cancel

        def accepted(completed):
            try:
                handle = completed.result()
                tracking['handle'] = handle
                if not handle.accepted:
                    finished()
                    return
                with self._lock:
                    if token in self._requests:
                        self._goals[token] = cancel
                tracking['result'] = handle.get_result_async()
                tracking['result'].add_done_callback(terminal)
                if should_cancel():
                    if token in self._goals:
                        cancel()
                    else:
                        handle.cancel_goal_async()  # Abandoned before it was accepted.
            except Exception:
                # Keep the fence on any uncertain outcome.
                return
            finally:
                # rclpy schedules done callbacks independently. Signal only after
                # the result future exists, rather than relying on callback order.
                tracking['ready'].set()
        future.add_done_callback(accepted)
        return tracking
