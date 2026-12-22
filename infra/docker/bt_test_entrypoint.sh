#!/bin/bash
set -eo pipefail
source /opt/ros/${ROS_DISTRO}/setup.bash
source /opt/robo-boy-test/share/robo_boy_test_interfaces/local_setup.bash
# Source ROS but retain the executor venv's pinned Python package precedence.
export PYTHONPATH="/opt/bt-venv/lib/python3.12/site-packages:${PYTHONPATH}"
setsid python3 /ros_ws/fake_arm.py &
ARM_PID=$!
setsid python3 /ros_ws/native_behavior_tree_runner.py &
BT_PID=$!
# As in the ROS stack, raw rosbridge stays on loopback and the control gateway is the public endpoint.
# The gateway grants control once robo-boy's own tree runner reports its status.
setsid python3 /ros_ws/behavior_tree_runner.py &
RUNNER_PID=$!
setsid ros2 launch /ros_ws/rosbridge_launch.xml port:=9092 address:=127.0.0.1 &
ROSBRIDGE_PID=$!
setsid python3 /ros_ws/control_gateway.py --port 9090 --upstream-port 9092 &
GATEWAY_PID=$!
cleanup() {
    # Background children can inherit ignored SIGINT. TERM invokes the runner's
    # orderly halt, and process groups also include ros2 launch's descendants.
    kill -TERM -- "-$BT_PID" 2>/dev/null || true
    for _ in {1..20}; do
        kill -0 "$BT_PID" 2>/dev/null || break
        sleep 1
    done
    kill -TERM -- "-$ARM_PID" "-$ROSBRIDGE_PID" "-$GATEWAY_PID" "-$RUNNER_PID" 2>/dev/null || true
    for _ in {1..5}; do
        if ! kill -0 "$ARM_PID" "$ROSBRIDGE_PID" "$GATEWAY_PID" "$RUNNER_PID" 2>/dev/null; then break; fi
        sleep 1
    done
    kill -KILL -- "-$BT_PID" "-$ARM_PID" "-$ROSBRIDGE_PID" "-$GATEWAY_PID" "-$RUNNER_PID" 2>/dev/null || true
    wait 2>/dev/null || true
}
trap cleanup EXIT INT TERM
if [ "$#" -gt 0 ]; then
    "$@"
else
    cd /ros_ws
    BT_ROS_E2E=1 REQUIRE_BT_RUNTIMES=1 python3 -m unittest test_native_bt_runtime test_bt_ros_bridge test_bt_ros_e2e test_external_bt -v
fi
