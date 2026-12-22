# Native XML examples

In the Behavior tree panel, open the tree menu and select **Examples**. Each file opens with its own type:
C++ XML declares `BTCPP_format="4"`, Python XML uses `memory`. Runs and actions execute on the connected ROS host.
Every example exists for both types.

| Pair (`_btcpp.xml` and `_py_trees.xml`) | Demonstrates |
| --- | --- |
| `genesis` | One 1 cm ROS motion, result output and settling wait |
| `genesis_transfer` | Detect blue cube, extract its name, approach, grasp, transfer, release; `Pick` and `Place` subtrees with remapped input/output ports |
| `genesis_recovery` | Failed detection of `missing_cube`, fallback detection of `blue_cube`, then the same reusable pick/place workflow |
| `go2_patrol` | Go2 drives the center aisle to receiving, to the west end and home, and looks both ways at each stop with one reused `Inspect` subtree |
| `go2_recovery` | Go2 gets a goal inside a shelf; after 12 s the `Recover` subtree waits, backs up, turns and retries a free spot, then the robot returns home |

## What each pair needs

- `genesis*`: the Genesis manipulator simulator, namespace `/arm_1`, with its interfaces sourced on the ROS host.
- `go2*`: the Genesis mobile simulator with the Go2 and Nav2 running. Goals are in the `map` frame of its default
  warehouse. A patrol takes about 45 s and a recovery about 40 s.

All ten files ran to success on the real physics of both simulators. The transfer examples carry the blue cube
12 cm sideways on each run, so reset the scene after a few runs, before the cube leaves the reach of the arm.
The examples move whatever robot answers these actions: check the goals before you run them on hardware.

## How the transfer examples pass data

The larger examples use `JsonGet` and `JsonSet` to construct action goals from
live detection results. Blackboard values carry serialized JSON: extracting a
name preserves its quotes, and setting `object_id` decodes it back to a string.
Transfer distance is also passed as serialized data, avoiding C++ implicit
numeric subtree port inference. Subtree inputs (`object`, `offset`) and outputs
(`picked`, `released`) are explicit; intermediate goals remain local to the
subtree. C++ includes `TreeNodesModel` port metadata. py_trees uses explicit
`memory="true"` and its native `Selector`; C++ uses native `Sequence` and
`Fallback`. Files retain their own framework semantics and are not translated.

Press **Run** to load and execute. Open the palette to browse `Main`, `Pick` and
`Place`; browsing does not change the execution entrypoint. Click nodes to inspect
ports and execution details. The menu's **XML source** opens a source inspector
within the same canvas. **Stop** halts active goals; **Reset** reconstructs the
native tree and blackboard. **Run** after completion resets before rerunning.

See [the runtime guide](../../docs/behavior-trees/runtime.md) for installation and isolated tests against the
deterministic mock simulation.
