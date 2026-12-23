#!/usr/bin/env python3
"""A pretend arm with one blue cube, for the native behavior tree tests.

Its real ROS action servers take time, report progress, accept cancellation and fail when a tree calls them
in the wrong order or loses the object's name between steps. Nothing is simulated beyond that.
"""
import time

import rclpy
from rclpy.action import ActionServer, CancelResponse
from rclpy.callback_groups import ReentrantCallbackGroup
from rclpy.executors import ExternalShutdownException, MultiThreadedExecutor

from robo_boy_test_interfaces.action import ArmTask

CUBE = 'blue_cube'


class FakeArm:
    def __init__(self, node):
        self.near = None
        self.held = None
        group = ReentrantCallbackGroup()
        self.servers = [
            ActionServer(node, ArmTask, f'/arm_1/{name}', lambda handle, finish=finish: self.run(handle, finish),
                         callback_group=group, cancel_callback=lambda _: CancelResponse.ACCEPT)
            for name, finish in (
                ('detect_object', self.detect),
                ('approach_object', self.approach),
                ('grasp_object', self.grasp),
                ('move_end_effector', self.move),
                ('release_object', self.release),
            )
        ]

    @staticmethod
    def run(handle, finish):
        duration = handle.request.duration or .2
        started = time.monotonic()
        while (elapsed := time.monotonic() - started) < duration:
            if handle.is_cancel_requested:
                handle.canceled()
                return ArmTask.Result(message='Cancelled')
            handle.publish_feedback(ArmTask.Feedback(progress=elapsed / duration, state='moving'))
            time.sleep(.05)
        try:
            object_id = finish(handle.request)
        except ValueError as error:
            handle.abort()
            return ArmTask.Result(message=str(error))
        handle.succeed()
        return ArmTask.Result(success=True, message='Done', object_id=object_id or '')

    @staticmethod
    def detect(goal):
        if goal.object_id != CUBE:
            raise ValueError(f'No object named {goal.object_id!r}')
        return CUBE

    def approach(self, goal):
        self.near = self.detect(goal)
        return self.near

    def grasp(self, goal):
        if not goal.skip_approach:
            self.approach(goal)
        if self.near is None or self.near != goal.object_id:
            raise ValueError(f'The arm is not near {goal.object_id!r}')
        self.held = self.near
        return self.held

    def move(self, goal):
        if goal.frame not in ('', 'world'):
            raise ValueError(f'Unknown frame {goal.frame!r}')
        if not any((goal.x, goal.y, goal.z)):
            raise ValueError('The goal does not move the arm')
        self.near = None
        return self.held

    def release(self, _goal):
        if self.held is None:
            raise ValueError('The arm holds nothing')
        released, self.held = self.held, None
        return released


def main():
    rclpy.init()
    node = rclpy.create_node('fake_arm')
    arm = FakeArm(node)  # Keeps the servers alive.
    executor = MultiThreadedExecutor(num_threads=4)
    executor.add_node(node)
    try:
        executor.spin()
    except (KeyboardInterrupt, ExternalShutdownException):
        pass
    finally:
        for server in arm.servers:
            server.destroy()
        node.destroy_node()
        rclpy.try_shutdown()


if __name__ == '__main__':
    main()
