#!/bin/bash
set -e

ROS_DISTRO="${ROS_DISTRO:-jazzy}"
RMW_IMPLEMENTATION="${RMW_IMPLEMENTATION:-rmw_fastrtps_cpp}"
ROS_AUTOMATIC_DISCOVERY_RANGE="${ROS_AUTOMATIC_DISCOVERY_RANGE:-SUBNET}"
ROS_STATIC_PEERS="${ROS_STATIC_PEERS:-}"
ROSBRIDGE_PORT="${ROSBRIDGE_PORT:-9090}"
ROSBRIDGE_INTERNAL_PORT="${ROSBRIDGE_INTERNAL_PORT:-9092}"
ROSBRIDGE_USE_EVENTS_EXECUTOR="${ROSBRIDGE_USE_EVENTS_EXECUTOR:-true}"
ROSBRIDGE_USE_COMPRESSION="${ROSBRIDGE_USE_COMPRESSION:-true}"
export ROBOBOY_TF_RELAY_HZ="${ROBOBOY_TF_RELAY_HZ:-60}"
VIDEO_STREAM_PORT="${VIDEO_STREAM_PORT:-8080}"

export RMW_IMPLEMENTATION
export ROS_AUTOMATIC_DISCOVERY_RANGE
export ROS_STATIC_PEERS

if [ "${RMW_IMPLEMENTATION}" = "rmw_fastrtps_cpp" ]; then
    export FASTDDS_BUILTIN_TRANSPORTS="${FASTDDS_BUILTIN_TRANSPORTS:-UDPv4}"
fi

if [ "${RMW_IMPLEMENTATION}" = "rmw_cyclonedds_cpp" ] && [ -z "${CYCLONEDDS_URI:-}" ] && [ -f /etc/cyclonedds/config.xml ]; then
    export CYCLONEDDS_URI="file:///etc/cyclonedds/config.xml"
fi

echo "--- Sourcing ROS ${ROS_DISTRO} ---"
source "/opt/ros/${ROS_DISTRO}/setup.bash"
# Local source installs without this overlay retain ordinary video playback.
if [ -f /opt/roboboy-video/share/web_video_server/local_setup.bash ]; then
    source /opt/roboboy-video/share/web_video_server/local_setup.bash
fi

echo "--- DDS middleware: ${RMW_IMPLEMENTATION} ---"
echo "--- ROS service ports: rosbridge=${ROSBRIDGE_PORT}; web_video_server=${VIDEO_STREAM_PORT} ---"
echo "--- rosbridge: events executor=${ROSBRIDGE_USE_EVENTS_EXECUTOR}; compression=${ROSBRIDGE_USE_COMPRESSION}; TF relay=${ROBOBOY_TF_RELAY_HZ} Hz ---"
echo "--- ROS_DOMAIN_ID: ${ROS_DOMAIN_ID:-0}; ROS_LOCALHOST_ONLY: ${ROS_LOCALHOST_ONLY:-<unset>}; ROS_AUTOMATIC_DISCOVERY_RANGE: ${ROS_AUTOMATIC_DISCOVERY_RANGE} ---"
if [ -n "${ROS_STATIC_PEERS}" ]; then
    echo "--- ROS_STATIC_PEERS: ${ROS_STATIC_PEERS} ---"
fi
if [ "${RMW_IMPLEMENTATION}" = "rmw_cyclonedds_cpp" ]; then
    echo "--- CYCLONEDDS_URI: ${CYCLONEDDS_URI:-<unset>} ---"
fi

# Source optional robot overlay workspaces for custom message types.
# Supported mounts:
#   /overlay_ws                         legacy single install workspace
#   /overlay_ws/<name>                  one or more install workspaces
#
# Some setup.bash files contain paths from the original build container, so we
# also add Python, library, and ament paths directly as a reliable fallback.
activate_overlay_workspace() {
    local overlay_dir="$1"

    if [ ! -f "${overlay_dir}/setup.bash" ]; then
        return
    fi

    echo "--- Activating overlay workspace (${overlay_dir}) ---"
    source "${overlay_dir}/setup.bash" 2>/dev/null || true

    # Directly prepend all Python package dirs so imports work even when a
    # relocated setup.bash cannot source every generated hook cleanly.
    for py_dir in "${overlay_dir}"/*/local/lib/python*/dist-packages "${overlay_dir}"/*/lib/python*/site-packages; do
        if [ -d "$py_dir" ]; then
            export PYTHONPATH="${py_dir}:${PYTHONPATH}"
        fi
    done

    # Add lib dirs to LD_LIBRARY_PATH so C type-support .so files can be loaded.
    for lib_dir in "${overlay_dir}"/*/lib; do
        if [ -d "$lib_dir" ]; then
            export LD_LIBRARY_PATH="${lib_dir}:${LD_LIBRARY_PATH}"
        fi
    done

    # Add overlay package prefixes to AMENT_PREFIX_PATH so C type support can find them.
    for pkg_dir in "${overlay_dir}"/*/; do
        if [ -d "${pkg_dir}share/ament_index" ]; then
            export AMENT_PREFIX_PATH="${pkg_dir%/}:${AMENT_PREFIX_PATH}"
        fi
    done
}

if [ -d /overlay_ws ]; then
    activate_overlay_workspace /overlay_ws

    for overlay_dir in /overlay_ws/*; do
        if [ -d "$overlay_dir" ]; then
            activate_overlay_workspace "$overlay_dir"
        fi
    done
fi

# Optional exact-path workspace setup. This helps when an external workspace was
# built with symlink-install or generated hooks that still reference its original
if [ -n "${ROBOT_WORKSPACE_SETUP:-}" ] && [ -f "${ROBOT_WORKSPACE_SETUP}" ]; then
    echo "--- Sourcing robot workspace setup (${ROBOT_WORKSPACE_SETUP}) ---"
    source "${ROBOT_WORKSPACE_SETUP}" 2>/dev/null || true
fi

echo "--- Launching ROS Components ---"

# Read-only discovery and expiring, on-demand traffic probes.
# Discover point clouds and compress only streams that a viewer subscribes to.
(while true; do
    /opt/roboboy-cloudini/bin/pointcloud-relay
    echo "[pointcloud-relay] exited, restarting in 2s..."
    sleep 2
done) &

(while true; do
    python3 /ros_ws/inspection_runner.py
    echo "[inspection_runner] exited, restarting in 2s..."
    sleep 2
done) &

# Recording survives browser/panel lifetimes. A process restart never restarts a bag.
(while true; do
    python3 /ros_ws/recording_runner.py
    echo "[recording_runner] exited, restarting in 2s..."
    sleep 2
done) &

# Owns behavior-tree sessions that are explicitly configured to outlive the
# browser. It uses only standard ROS interfaces and dynamically loads the
# robot's action/service/message types from the active overlays.
(while true; do
    python3 /ros_ws/behavior_tree_runner.py
    echo "[behavior_tree_runner] exited, restarting in 2s..."
    sleep 2
done) &

# Both native XML runtimes execute on this ROS host through one session protocol.
if [ "${ROBOBOY_NATIVE_BT_RUNTIME:-1}" != "0" ]; then
(while true; do
    python3 /ros_ws/native_behavior_tree_runner.py
    echo "[native_behavior_tree_runner] exited, restarting in 2s..."
    sleep 2
done) &
fi

# Coalesces /tf into /roboboy/tf at ROBOBOY_TF_RELAY_HZ for browsers (0 disables it).
# A kHz /tf forwarded message-for-message saturates rosbridge and, on a remote link,
# fills its write queue, which then drops outgoing messages, service responses included.
# Not started at all when disabled: `wait -n` below would treat its exit as a failure.
if [ "${ROBOBOY_TF_RELAY_HZ}" != "0" ]; then
    (while true; do
        python3 /ros_ws/tf_relay.py
        echo "[tf_relay] exited, restarting in 2s..."
        sleep 2
    done) &
fi

# rosbridge WebSocket server with the single rosapi node; see rosbridge_launch.xml for why
# each option is set and why no other rosapi may run.
ros2 launch /ros_ws/rosbridge_launch.xml \
    port:="${ROSBRIDGE_INTERNAL_PORT}" \
    address:=127.0.0.1 \
    use_events_executor:="${ROSBRIDGE_USE_EVENTS_EXECUTOR}" \
    use_compression:="${ROSBRIDGE_USE_COMPRESSION}" &

# The public WebSocket endpoint owns control; raw rosbridge is loopback-only.
# Do not restart the gateway in-place: wait -n restarts the complete stack and
# its durable journal fences unconfirmed work after a crash.
python3 /ros_ws/control_gateway.py --port "${ROSBRIDGE_PORT}" --upstream-port "${ROSBRIDGE_INTERNAL_PORT}" &

# Optional robot-side policy; its global allow_control parameter starts false.
# It runs on the robot even when no frontend or operator session is connected.
if [ "${ROBOBOY_EXTERNAL_CONTROL_LOCK:-false}" = "true" ]; then
    (while true; do
        python3 /ros_ws/external_control_lock.py
        echo "[external_control_lock] exited, restarting in 2s..."
        sleep 2
    done) &
fi

# Launch web_video_server
ros2 run web_video_server web_video_server --ros-args -p address:="${ROBOBOY_SERVICE_BIND_ADDRESS:-0.0.0.0}" -p port:="${VIDEO_STREAM_PORT}" &

echo "--- Waiting for processes to exit ---"
wait -n
echo "--- Exiting entrypoint ---"
exit $?
