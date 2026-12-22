# Behavior Tree execution on a ROS host

robo-boy runs its own JSON trees, **BehaviorTree.CPP 4** trees and **py_trees 2.6** trees in one panel, with
the same menu, toolbar, palette and canvas. An icon tells the types apart: a gamepad for robo-boy, C++ for
BehaviorTree.CPP and the Python mark for py_trees. The same icon marks saved trees, trees on the robot and
files in a folder.

## Switch between tree types

The icons in the toolbar choose the type. Each type keeps its own open tree, so choosing another one never
discards your edits, and choosing the first one again brings them back with their undo history. Where you have no open
tree of a type yet, its icon shows the tree of that type that the robot runs by itself. **Back to editor** in the menu
leaves it for the editor. If the robot runs none, the panel opens your most recently saved tree of that type, or a blank
one. Open drafts last until the panel closes; use **Save** to keep a tree. A type cannot be changed while a tree runs
from the panel.

XML selects its type when its syntax identifies it: `BTCPP_format="4"` is BehaviorTree.CPP; `memory` or `policy`
attributes and distinctive built-ins are py_trees. XML that both can read, for example a lone custom `Wait`, shows
**Choose type** until you pick an icon. robo-boy never translates a tree from one type to another.

## Run a tree

1. Connect to the ROS host and [request control](../robot-control.md).
2. Open a tree with **Open file**, **Open folder**, **Examples** or **Saved trees**, or start one with **New**.
   [Examples](../../examples/behavior_trees/README.md) has the same trees for both native types.
3. If a document contains several trees, choose the **Tree to run** in the menu. One tree needs no choice.
4. Press **Run**. robo-boy loads the current XML on the host and starts it. **Check tree** in the menu validates on
   the host without running.
5. **Stop** halts the tree and requests cancellation of its ROS goals. **Reset** clears the results and rebuilds the
   blackboard; **Run** does this by itself after a finished run.

The canvas shows idle, running, success and failure live for both native types. The graph stays collapsed, and
subtree nodes show the state of their own instance. Double-click a subtree node to open that instance and its running
leaves; **Parent** goes back one level. Loading, reset and rerun keep the current view. Zooming or panning turns
**Follow** off. A second device with an empty panel opens the running tree and follows the next runs too, until someone
edits or opens a tree there. Click a node for its ports, native status and execution details. Nodes keep their last observed result
when native controls reset them to idle within a tick. The chip beside **Run** shows the state; hover it for the reason.

## Edit a native tree

Drag nodes from the palette, or tap one to append it under the root. Connect the bottom handle of a parent to the top
handle of a child, click a node to edit its ports, and use **Earlier** and **Later** to change child order. Braced
values such as `{target}` read from the native blackboard. Undo and redo work from the toolbar or with
Ctrl/Cmd+Z. Editing is locked while the tree runs: an edit takes effect at the next **Run**. Layout-only
edits leave the executable XML unchanged. AI generation and pause are unavailable for native trees.

**Add subtrees from a file** in the menu, or **+** beside an XML file in an open folder, adds all of that file's
definitions, nested dependencies and port metadata to the palette. The file must be of the same type and self-contained,
with includes inlined. If a name already exists, nothing is changed and robo-boy asks for a prefix. The prefix renames
the added definitions and their references; Python subtree namespaces may change.

**Save** keeps unconnected nodes and positions in browser storage. **Export** downloads executable native XML, so every
definition needs one connected root and valid control and decorator arity. **XML source** opens the source in the
canvas; editing it there replaces the visual draft, so save first to keep unconnected nodes. The host owns the
ports and arity of custom nodes; **Check tree** verifies them.

**Open folder** lists the JSON and XML trees of a folder or checked-out repository. GitHub browsing is not part of
the panel.

## Choose what this robot runs

**Tree types on this robot** in the menu has one switch for each native type, with its version or the reason it cannot
run. Turning a type off stops the tree robo-boy runs with it, requests cancellation of its ROS goals, closes its worker,
and hides its icon and its robot trees. While a type is off, **Trees on robot** says that its running trees are hidden.
The open document stays. The switches belong to the connected host and last
until its executor restarts. The refresh button looks for the types again. A missing type is never replaced by the other.

A lost ROS connection leaves the remote tree unchanged. The panel reports that it can no longer see the tree and does
not claim that it stopped. After you reconnect, **Open the tree on the robot** opens a tree that differs from the one
you are editing. An acknowledged stop means that the native halt completed and ROS goal cancellation was requested. The
ROS action server owns the physical stop and may acknowledge it later.

With session locking on (the default, see [Shared robot control](../robot-control.md)), **Check tree**, **Run**,
**Stop**, **Reset** and the type switches are robot commands: request control first. Without control you can still look
for types, read the host status and watch trees that the robot runs independently.

## Limits compared with Groot2

[Groot2](https://www.behaviortree.dev/groot/) also separates monitoring from editing: its monitor reads the tree XML once
and then polls node states, and a running tree's structure cannot be changed. robo-boy does the same for
BehaviorTree.CPP, and for independent applications it reads the same `BT::Groot2Publisher` interface. It does not
yet show live blackboard values of native trees, set breakpoints or replay Groot2 logs.

## Installation and ROS interfaces

The standard `infra/docker/Dockerfile.ros` installs both runtimes and
py_trees_ros. It pins py_trees 2.6 in a ROS-compatible venv. The entrypoint starts
`native_behavior_tree_runner.py` next to rosbridge. Use one endpoint per ROS
graph; `ROBOBOY_NATIVE_BT_RUNTIME=0` disables it when Genesis supplies the endpoint.
The executor host must source the robot's interface overlays.

When updating an existing Docker deployment, rebuild and recreate `ros-stack`
using the same Compose files and interface overlays as the running deployment.
Restarting the frontend or restarting an old ROS image does not install the new
executors. If discovery receives no acknowledgement, check that
`native_behavior_tree_runner.py` is running on the connected ROS host.

For an existing ROS installation, install BehaviorTree.CPP v4, nlohmann_json,
py_trees 2.6, py_trees_ros and rclpy. Build `infra/ros/bt_cpp` with CMake and put
`robo-boy-btcpp` in `/usr/local/bin` (or set `ROBOBOY_BTCPP_WORKER`). Run
`infra/ros/native_behavior_tree_runner.py` from the sourced ROS environment.
The worker's Python interpreter must include the newer XML/ports parser.
Discovery probes the executors themselves and reports missing libraries/parser.

Protocol v2 uses standard `std_msgs/msg/String` JSON over
`/robo_boy/bt/command` and `/robo_boy/bt/events`. Both backends expose
`discover`, `set_enabled`, `validate`, `load`, `start`, `stop`, `cancel`, `reset`, `status`.
Request IDs, session IDs, monotonic sequences and host boot IDs keep state
synchronized. The host serializes mutations and rejects replacement during a
run, stale sessions and unsafe XML. See [the design](design.md) for the schema.

Native runs reserve the gateway's robot control until both the tree and its
ROS action goals finish. **Release control** and the robot-side control switch
request a native halt and wait for terminal action results before another
session can take control. Closing the browser preserves the run; another session
can manage that run to stop it, but cannot send unrelated robot commands while
it finishes. Lost action acknowledgements or an executor restart with unfinished
work retain the recovery block.

Upgrade the control gateway and native executor together. Native protocol-v2
events include `activeWork`, the count of ROS goals without a confirmed terminal
result. The gateway rejects native mutations until it receives compatible host
status and reserves each accepted command before forwarding it. Custom native
hosts must publish this field on every event. Older executors remain observable,
but cannot accept new mutations through the updated gateway.

## XML semantics and nodes

Native factories/parsers are authoritative for registered nodes, ports and
behavior. Both support self-contained documents with multiple subtrees.
Remote uploads reject includes/imports, DTDs and entities; inline library files
explicitly. Uploads are bounded at 512 KiB, 2048 expanded nodes and depth 64.

For py_trees' built-in composites, memory must be `true` or `false`; Parallel
supports `success_on_all` and `success_on_one`. Unknown control attributes and
policies are rejected because the experimental upstream parser otherwise ignores
some options or substitutes a policy. `success_on_selected` is unsupported until
the native XML parser can identify selected children. Registered host classes own
their constructor arguments and ports.

Included nodes are `Wait(seconds)`, `RosAction`, `JsonGet` and `JsonSet` plus native framework nodes.
py_trees' Success/Failure/Running/Dummy leaves are PortsMixin wrappers around
the native behavior classes, required by its upstream XML parser. Runtime
Discovery returns actual node registration IDs. `RosAction` accepts:

| Port | Meaning |
| --- | --- |
| `action_name` | Absolute ROS action server name |
| `action_type` | ROS action interface, e.g. `genesis_manipulator_interfaces/action/MoveEndEffector` |
| `goal` | JSON object string from a blackboard port reference |
| `goal_b64` | Base64 UTF-8 JSON object; use for literal XML goals |
| `timeout` | Deadline in seconds, greater than zero and at most 3600 |
| `result` | Optional JSON result output port |

Both native parsers interpret braced port values as blackboard references.
Literal JSON therefore uses the explicit `goal_b64` port in both XML formats. This preserves the parser's remapping semantics and does not
rewrite user source. `goal_b64` takes precedence when
provided. Encode with `base64.b64encode(json.dumps(goal).encode()).decode()`.

`JsonGet` reads a top-level `field` from an input JSON object (`json`) and writes
its JSON-serialized value to `value`. Missing fields return FAILURE; invalid JSON
or a non-object input raises a native execution error. `JsonSet` starts with an
empty object when `json` is omitted, parses the JSON-serialized `value`, assigns
`field`, and writes the object to `result`. It raises an error for malformed data.
Strings therefore retain JSON quotes when extracted; the paired setter parses
them back into strings. These are registered native leaves in each worker.
Snapshots preserve configured runtime port wiring (including py_trees absolute
blackboard namespaces); the source inspector retains exact original attributes.

Trusted host operators can register additional node implementations:
`ROBOBOY_BTCPP_PLUGINS` is a colon-separated list of shared-library paths;
`ROBOBOY_PY_TREES_MODULES` is a colon-separated list of Python module names.
The graph-based AI proposal editor remains available for robo-boy JSON trees;
native XML offers visual port editing and source editing while preserving framework semantics.

These execute trusted host code and cannot be selected by uploaded XML.
py_trees_ros setup passes a ROS node and spins callbacks for registered ROS
behaviors. Its native action behavior can be combined with PortsMixin in such
a module. BT.CPP ROS2 plugins can likewise register native middleware behaviors.
Both workers isolate session blackboards and propagate native exceptions.

## Genesis and tests

Equivalent native examples live in `examples/behavior_trees` and in Genesis's
examples directory. Genesis's `docker-compose.bt.yml` overlay supplies an
optional ROS executor sidecar, using its existing ROS action servers and shared
interface overlay. Its guide documents how to avoid duplicate endpoints.

```sh
./scripts/test-native-bt-genesis.sh
```

This builds both real libraries, generates Genesis action interfaces, launches
Genesis's deterministic mock API, its real ROS action bridge, rosbridge and the
native host runner in an isolated container. It exercises both backends through
actual ROS command/event topics: discovery, native validation/loading,
RUNNING/success/failure, live action feedback/results, cancellation, reset/rerun,
and reconnect. Native worker tests also exercise backend-specific control flow,
subtrees/scripting, invalid XML, missing nodes, crashes and stale commands.

For browser integration against this image:

```sh
docker run --rm -p 9091:9090 --name robo-boy-genesis-bt-browser \
  robo-boy-genesis-bt:test sleep infinity
ROBOBOY_BT_E2E_URL=ws://localhost:9091 npm run e2e -- e2e/native-bt-genesis.spec.ts --project=chromium --workers=1
```

When the frontend is served from `127.0.0.1`, `localhost` selects the direct-host
route; same-host connections normally use the deployment proxy.

The regular frontend suite tests format preservation and remote state
synchronization without a ROS installation. Real Genesis physics can use the
same XML and optional Compose overlay; mock validation does not prove collision
planning or GPU rendering behavior.

The simulation tests use Genesis's mock backend; actual GPU physics, collision
planning and rendering have not been validated. CI runs the native/ROS suite
and Chromium workflows in its native BT job.
