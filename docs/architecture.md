# Application Architecture

This document describes the current runtime and the boundaries future development should preserve.

## System Overview

Enterprise deployments can add an optional OIDC authentication gateway in front of the existing
routes. It protects access while the robot control gateway continues to own command arbitration.
The default deployment has no login requirement. Public branding and the frontend login boundary
live in `src/features/enterprise/`; the optional server lives in `infra/enterprise/`. See
[Enterprise login and branding](enterprise.md) for the trust boundary and session lifecycle.

```text
Browser or Tauri webview
  React application
  ROSLIB WebSocket client
  Three.js visualization
        |
        | Web: Caddy routes or selected backend host
        | Desktop: selected backend host ports
        |
        v
ROS stack
  robot control gateway -> private rosbridge + rosapi
  web_video_server
  TF relay, inspector, recorder, behavior-tree runner
        |
        | ROS 2 DDS on the host network
        v
Robot or simulation nodes
```

robo-boy has no database. A robot-host WebSocket gateway arbitrates shared control before forwarding to private rosbridge. The web deployment uses Caddy to provide one origin for the frontend and ROS-facing services. The desktop deployment packages only the frontend in Tauri and connects to an independently installed ROS stack. The `ros-stack` container uses host networking for DDS discovery, while the web frontend and Caddy share the `app-net` bridge network.

## Frontend Composition

`src/main.tsx` mounts `App`. `App` owns the connection-session collection, connection-screen
transition, and global theme state. With no session it renders `EntrySection`; otherwise it keeps a
`MainControlView` owner mounted for each open target.

`MainControlView` is the runtime coordinator. It:

- Owns the shared ROS connection through `useRos`.
- Switches between camera, 3D, and behavior-tree views.
- Discovers camera topics.
- Manages open custom-gamepad panels and editor sessions.
- Keeps behavior-tree execution controls reachable for stop and disconnect operations.
- Owns the resizable split between the primary view and control area.

`App` may mount several independent connection sessions and exposes them through responsive
connection navigation inside the existing workspace top bar. One active-connection trigger opens an
on-demand status list on desktop and mobile, with workspace-layout management available from that
same list. Each session retains its own
`useRos`, runtime endpoint provider, and `MainControlView` state. Only the selected session mounts
resource-heavy panel subtrees. See
[Multi-connection architecture](multi-connections.md) for lifecycle, cleanup, and persistence
boundaries.

Keep orchestration here, but place feature-specific behavior inside feature modules and hooks. New large features should not add substantial protocol or rendering logic directly to `MainControlView`.

## ROS Boundary

`useRos` is the owner of the active `ROSLIB.Ros` instance. `src/runtime/runtimeConfig.tsx` owns deployment-specific endpoints. Web builds use same-origin proxy routes for Quick Connect, and can use the selected host or IP for direct backend connections. Tauri builds connect directly to rosbridge, video, and mesh services on the selected ROS host. Keep this distinction out of feature components by consuming the runtime configuration boundary.

The public WebSocket endpoint is `infra/ros/control_gateway.py`; raw rosbridge binds only to loopback.
`useRos` installs a connection-scoped `ControlSession`, and the shared top-bar `RobotControl` exposes
acquisition, release, transfer, and persistent-run management. The gateway owns the robot-wide lease
and outstanding-work reservation. See [Shared robot control](robot-control.md) for the protocol,
timeouts, fail-closed recovery, and panel contract.

The control status includes the backend image's robo-boy version, active ROS distribution, and
installed rosbridge version. The app shows these in **Robot control → Backend compatibility** and
warns when app and stack releases differ or the backend version is unavailable. See
[Backend compatibility](backend-compatibility.md) for the comparison and deployment rules.

The connection object is passed to feature components. Code that creates a `ROSLIB.Topic`, `Service`, or action request must:

- Require an active connection.
- Keep the client instance scoped to the component, hook, or execution object that owns it.
- Unsubscribe, unadvertise, cancel, or detach listeners on cleanup.
- Ignore events from stale connections after reconnects.
- Put message conversion and schema normalization in testable helpers.

rosapi provides topic, service, action, and message-schema discovery. Robot-specific interface packages are supplied through workspace overlays described in [Robot workspace overlays](robot-overlays.md).

rosbridge is a single Python process that serializes every outgoing message and has a bounded per-client write queue. When a client falls behind, it drops outgoing messages of any kind, service responses included. Two ROS-stack helpers keep high-rate or high-count traffic off that path:

- `infra/ros/tf_relay.py` coalesces `/tf` into `/roboboy/tf`, sending the newest transform per frame at a fixed rate. `src/utils/tfStream.ts` uses it when the robot has it.
- `infra/ros/inspection_runner.py` publishes the whole graph as one snapshot. Behavior-tree discovery reads that snapshot instead of making one rosapi call per service.

`infra/ros/rosbridge_launch.xml` enables the events executor and permessage-deflate. See [Performance: rosbridge load](performance.md#rosbridge-load).

## Feature Modules

### Custom Gamepads

`src/features/customGamepad/` owns layout types, editing, persistence, message conversion, and runtime components. `src/components/gamepads/custom/` is only the adapter used by the main panel system. See [Custom gamepads](custom-gamepads.md).

### Behavior Trees

`src/features/behaviorTree/` is split into:

- `components/`: React Flow editor, toolbar, palette, node renderers, and parameter editors.
- `services/rosDiscovery.ts`: ROS resource discovery, from one inspector graph snapshot when the ROS stack has one, else through rosapi with a timeout on every call; schema discovery through rosapi.
- `engine/executor.ts`: sequence, selector, parallel, action, service, and topic execution.
- `engine/persistentExecutor.ts`: the versioned command/status transport for ROS-owned executions.
- `runtime/`: common native XML workspace, format adapters, ROS transport and synchronization.
- `storage/treeStorage.ts`: versioned browser persistence and JSON/XML import/export.
- Root helpers and types: node creation, ordering, layout, search, and templates.

The editor owns graph state; an executor consumes a complete tree snapshot and emits execution events. Local runs use the browser executor. Opt-in persistent runs are sent to `infra/ros/behavior_tree_runner.py`, which owns ROS clients independently of the browser and exposes reconnectable status over standard `std_msgs/String` topics. Keep graph editing independent from either execution transport so both remain testable.

Native XML documents additionally preserve source, runtime and main tree ID. The
`runtime/RemoteTreeRuntime.ts` interface delegates discovery, native validation,
loading and lifecycle to `infra/ros/native_behavior_tree_runner.py`. Its serialized
session manager supervises separate BehaviorTree.CPP and py_trees/py_trees_ros
workers. The native libraries own control flow; the frontend graph is a projection
of their topology and statuses. Protocol v2 correlates requests and scopes snapshots
to sessions/host boots. Source XML is sent on responses, while tick snapshots carry
node state without retransmitting source. Existing v1 JSON trees remain compatible.
See [the runtime design](behavior-trees/design.md) and [operator guide](behavior-trees/runtime.md).

The Data Explorer keeps one inspection session per ROS connection (`src/features/dataExplorer/InspectionSession.ts`), shared by every Explorer tile and released when the last one closes. Graph discovery, endpoint counts, QoS and traffic measurement run on the ROS host in `infra/ros/inspection_runner.py`, which serves leased, expiring probes over `std_msgs/String` topics and never calls robot services. Without it the session falls back to the serialized rosapi queue and labels browser-side rates as such; see [Data Explorer](data-explorer.md).

Its Parameters view owns tile-local drafts and uses `parameterClient.ts` for bounded native ROS 2 service calls
through the same serialized queue. The control gateway verifies standard read-service types against the private ROS
graph and retains ownership enforcement and pending-work tracking for writes. Parameters never flow through the
read-only inspection companion or the assistant's settings bridge; drafts are not persisted.

### 3D Visualization

The 3D stack has three layers:

- `VisualizationPanel` owns the viewer-level UI, active visualization configuration, topic discovery, fixed frame, and settings.
- `src/components/visualizers/` adapts React props to visualization hooks and settings components.
- `src/hooks/` and `src/utils/ros3d/` own ROS subscriptions, TF coordination, Three.js objects, shaders, primitives, and disposal.

The application-facing `../utils/ros3d` import currently resolves to `src/utils/ros3d.ts`; that
entry point owns the live viewer, orbit-control, and URDF implementations and
re-exports the modular PointCloud2 and LaserScan implementations. The viewer is invalidation-driven: scene/data,
resize, settings, and camera changes coalesce into one requested frame, while an unchanged scene
does not retain a render loop. Keep new visualizers on that boundary so idle panels do no WebGL
work. See [Performance evaluation](performance.md) for measurements and the profiling suite.

`tfStream` owns one timestamped `TfHistory` per ROS connection alongside its latest-transform snapshot. History is bounded to 30 seconds and 256 samples per child frame, with at most 1024 child frames. Static TF is timeless. `CustomTFProvider.watchTransform` resolves stamped observations and retries on incoming TF or fixed-frame changes; its existing latest API remains available for robot models and frame axes. PoseStamped composes the local pose with this transform, and PointCloud2 applies it to the cloud wrapper. Path batches unique frame/time requests through `watchTransforms` with one listener per layer. OccupancyGrid applies the header transform to its wrapper and the map origin to its textured plane. Other spatial layer types retain their existing TF behavior.

Path/OccupancyGrid configuration extends `visualizationTopics` and the panel's persisted layer list. `NavigationViz` owns the client lifetime; `PathClient` and `OccupancyGridClient` own subscriptions and GPU resources. Appearance updates never recreate clients. Paths use Three.js wide lines in world metres, not implementation-dependent WebGL line widths, and deduplicate identical pose transform requests. Maps use a bounded, nearest-sampled RGBA DataTexture with ROS row ordering, origin pose and resolution. Matching full-map dimensions/resolution reuse geometry and textures; changed dimensions/resolution, malformed messages and disposal release previous GPU resources; empty messages clear the layer. ROS connection changes and backward replay seeks remount the clients through the existing source boundary. The layers have no publishing path and no independent playback clock or TF subscription.

`occupancyGridData.ts` owns pure, bounded full-map/patch validation and occupancy/RViz costmap colors. `OccupancyGridClient` keeps numeric cells and patches only the affected RGBA rows; frame requests coalesce through the viewer, while Three.js currently uploads the full texture on the next draw. Updates are explicit per-layer topic pairs with no throttling or server-side patch coalescing. Full snapshots reset patch history; reconnects and invalid chains clear the baseline and wait for a fresh full snapshot. ROS 1 sequence gaps can be detected; ROS 2 has no sequence/revision contract, so periodic fresh full maps are needed to recover unobservable loss. The transport’s existing ROS 2 QoS limitations remain.

Incremental replay registers the map/update pair with `ReplaySession`. `BagReader.seek` reconstructs one bounded numeric grid from the last full map and the subsequent patch range in the existing reader worker; it does not retain an unbounded patch queue or use a second clock. Late consumers trigger reconstruction instead of accepting a cached single patch. Backward seeks carry the pair across source replacement. Reconstructed snapshots are dispatched only to consumers of that exact map/update pair; the raw topic cache and full-map-only views are unchanged. Shared timestamp parsing lives in `rosTime.ts` so the worker does not import the Three.js/TF renderer.

The live stream retains the existing preference for `/roboboy/tf` when available. That relay preserves the latest state of each child but samples intermediate motion; interpolation cannot recover discarded motion. Replay prefers recorded raw `/tf` when available, restores bounded TF samples on seeks (up to 8192 samples per topic), and isolates backward seeks with a replacement replay ROS identity. Sensor-time history uses ROS stamps, independently of the wall clock; seek scanning uses the bag's log-time window. Messages whose acquisition time falls outside that window can remain unavailable. Invalid/missing transforms never silently fall back to latest for a nonzero sensor timestamp. History and pending bindings are released with their owning stream/provider/layer.

`JointStateOverlay` is a DOM overlay in the existing 3D panel's layer registry, independent of viewer/TF readiness. `useJointStates` owns read-only JointState and robot-description subscriptions on the supplied ROS identity, releases them on source/topic changes, and bounds merged partial telemetry to 2,048 named joints at a requested 10 Hz. `jointStates` validates array lengths and finite readings and parses only URDF joint metadata (no mesh loading); invalid descriptions clear their limits. `useOverlayFrame` keeps pointer/keyboard movement and resizing inside the panel using ResizeObserver, while placement and appearance persist in the layer options. The existing replay source/remount boundary owns cursor/seek changes; only live sources run a freshness timer, so paused replay values do not expire. No control publishers or services are involved.

New visualization types should follow the same split: serializable configuration in the panel, a thin React adapter, and lifecycle-heavy ROS/Three.js code in a hook or `ros3d` class. Dispose subscriptions, geometries, materials, animation callbacks, and viewer objects when dependencies change or components unmount.

`src/utils/images/` owns shared image formats, bounded byte decoding, calibration and camera message streams. The former replay `imageFrames` entry point re-exports the decoder for compatibility. `cameraStreams` shares one image topic/decoder per ROS identity and normalized topic/type, with one active decode, one newest pending message and one cached decoded frame. The stream owns ImageBitmap lifetime: synchronous consumers replace/drop a bitmap on the next event and never close it themselves. Last unsubscribe cancels scheduled work, closes cached or late-completing bitmaps, and removes the stream. Calibration streams retain at most 64 samples and discard obsolete optical-frame histories. Replay's existing source identity/remount boundary isolates seeks and live connections; no second playback clock is introduced.

`CameraImageViz` adapts persisted layer settings to `CameraImageClient`. The client matches calibration in the same optical frame (exact stamps by default, explicit tolerance/latest modes), applies ROI/binning, and builds a pinhole image plane/frustum using raw zero-distortion K or rectified P with inverse R. Optical-center placement belongs to TF, so P's stereo Tx/Ty are not applied again. The existing CameraInfo visualizer shares the pinhole-corner math. Unsupported distortion, invalid matrices, frame/dimension mismatches and oversized images fail visibly. Temporarily missing calibration/TF holds the last complete image/calibration/pose snapshot; replacement is atomic, with a stale status after 500 ms. A displayed pose is frozen in its resolved fixed frame until replacement or a fixed-frame change. Out-of-order nonzero image timestamps cannot roll the displayed pose backward. Two pending candidates (oldest unresolved and newest) avoid starvation when TF trails camera arrivals, with a 2-second pending deadline to retire unresolvable candidates. Shared decoded-frame leases keep held bitmaps valid until their last consumer releases them. Geometry/textures are reused for matching calibration/dimensions; opacity/distance/frustum changes do not resubscribe. Frames use image-time TF through the shared provider and release GPU resources with the layer. Live Camera and 3D can share timestamped MJPEG through the image source boundary described in [Camera streams](camera-streams.md). Control publishers are unchanged.

Metric depth extends that same shared frame: `depthFrames` retains immutable Float32 metres for REP 118 16UC1/32FC1; `compressedDepth` decodes bounded, CRC-checked, non-interlaced 16-bit PNG through the native DecompressionStream without browser eight-bit conversion. The fixed metric preview is decoded once per stream. Live/replay Camera canvases share drawing and measurement code. Depth points use CameraImageClient’s existing acquisition/calibration/TF snapshot and disposal; switching to depth explicitly selects ROS, including for imported video settings. Geometry samples at most 100,000 pixels, reuses matching GPU attributes, releases replaced buffers, and updates only on frame/calibration/range changes. There is no additional subscription, clock or render loop. Nonzero raw distortion and RVL remain unsupported.

`CameraImageClient` exposes a tile-local inspection snapshot and subscription. It retains the displayed frame, calibration and resolved pose together; manual freeze does not stop shared acquisition. PNG encoding retains its own frame lease before asynchronous work. Original MJPEG acquisition headers are preserved separately when Latest TF uses a synthetic zero-stamp projection header. Snapshot sidecars omit transport URLs and command payloads. CameraInfo-only inspection subscribes through the existing shared calibration cache.

`cameraInteraction.ts` owns camera picking and viewpoint math; drags/multi-touch do not select. Selection and inspector UI remain in VisualizationPanel/CameraInspector. `WorkspaceOpenRequest` carries serializable navigation intent to the shell, preserving transport/profile on Open in Camera and replay ownership. `cameraCapture.ts` executes only an explicit service/action binding via `executeRosOperation`; it has bounded waits, cancellation, result decoding, and optional exact-stamp topic/result correlation with at most four pending images. It rejects replay sources and never guesses a capture endpoint. The existing gateway remains the command authority; pad/servo publishers and lease policy are unchanged.

### Themes

`src/features/theme/` owns theme creation and CSS generation. Built-in themes are CSS variable sets in `src/index.css`; custom themes generate a scoped style element and are persisted in browser storage. Components should consume theme variables rather than hardcoded palette colors.

`src/index.css` also owns the controls that every panel and dialog shares, so a new one looks like the rest without
its own button styles:

- `.ui-action` is a dialog or form action (Cancel, Save, Delete). Add `is-primary` for the one action that commits,
  `is-danger` for a destructive one. Its height is `--action-height`.
- `.ui-close` is the close button in a dialog, sheet or popover corner. Put a `FiX` icon in it.
- Panel toolbar buttons are `--panel-control-size` high. Both sizes step up on touch screens.
- A panel's menu is `TreePanelMenu` (`src/features/treePanel/components/`) and opens with `TreePanelMenuHeader`.
  Every panel menu has the same size, position, rounded corner resize handles and header, so a panel passes its
  content and labels rather than its own menu styles.
- Text on an accent fill uses `--button-text-color`. On an error or warning fill it uses `--error-text-color` or
  `--warning-text-color`. Never use a fixed white: several themes, the default ones among them, have a light accent.

A feature stylesheet positions these controls; it does not restyle them.

### Panel Hosting And External Panels

`MainControlView` owns the unified workspace and persists panel instances by stable panel-definition ID. The common
catalog in `src/panels/builtInPanels.ts` registers the existing camera, 3D, behavior-tree, TF-tree, and pad panels.
`src/components/workspaceLayout.ts` owns the workspace's recursive split tree, including validation, legacy row-layout
migration, tile insertion/removal, and split resizing. A split may contain tiles or further splits on either axis, so
dragging onto any tile edge can build nested compositions without adding layout-specific cases. Saved named layouts
persist the same tree alongside their panel snapshots.
`src/panels/useInstalledPanels.ts` adds compatible external manifests from the deployment-local
`panels/installed.json` without importing panel code. The tracked default registry is empty; explicit panel builds
generate a separate ignored public tree from a schema-v2 desired state that can combine remote inventories and
explicitly listed local repositories. The generated registry locks exact versions, integrity, selection, and source
provenance.

Built-ins retain their existing React adapters and lifecycle behavior. External panels use the small,
framework-neutral contract in `panel-sdk/`; `ExternalPanelHost` verifies a deployment-bundled release and transfers
it into an opaque-origin iframe when its tile mounts. A private message channel supplies permission-checked
ROS/network operations, per-instance storage, connection/viewport snapshots, logging, and fullscreen. The iframe
cannot access the parent DOM, cookies, robo-boy browser storage, or undeclared runtime endpoints. Compose adds a
separate authenticated manager for previewing and applying desired-state changes. Keep application stores and
feature internals out of the public context. See
[External panels](external-panels.md) for distribution, compatibility, capabilities, authoring, and inventory boundaries.

### Global AI Assistant

`src/features/assistant/` owns the single, global assistant: conversation state, the five-provider chat client
(`providers/`), bounded ROS/TF/rosout context sources (`context/`), the Pad generator and validators
(`tools/`), and its own React UI (`components/`). `MainControlView` mounts one `<GlobalAssistant>`, computes a
small, serializable workspace snapshot for it to read, and receives Pad proposals to open in the existing Pad
editor — no protocol or provider logic lives in `MainControlView` itself, matching this doc's "Adding a Feature"
guidance.

The Electron shell optionally supplies subscription inference through the narrow
`src/runtime/assistantSubscription.ts` contract. `electron/assistant.ts` validates the top-level
caller and requests and owns cancellation; separate native modules own ChatGPT OAuth/encrypted
accounts and the official restricted Claude Code process. Subscription credentials remain native. The
renderer reuses its existing context, response parser, proposal validation and editor flows.
`electron/assistantStorage.ts` owns per-provider API-key storage policy, asynchronous OS encryption,
session-memory fallback, explicit plaintext saving, serialized atomic records and legacy migration.
The settings owner clears migrated browser keys only after a native write succeeds, loads keys into
renderer memory for API transports and presents the native storage status and preference.
Web and Tauri/mobile keep API-key transports; see [AI assistant](ai-assistant.md#api-keys-and-subscription-sign-in).

The assistant proposes; it never acts on the robot. A topic publish, service call, or action goal is rendered as
a review-only card, and reaching the robot means putting it through the Pad or Behavior Tree editors, which own
that path already. Its ROS reads share `src/utils/rosapiQueue.ts` with the rest of the app, because rosbridge
serves rosapi one request at a time.

A mounted `BehaviorTreePanel` registers a `BehaviorTreeAssistantBridge` (get current/selected tree, capture/restore
a checkpoint, apply or clear a preview) so the assistant can drive that panel's existing diff/canvas-overlay/accept
flow instead of owning a second BT-editing implementation; opening the assistant from the panel's toolbar or
Ctrl/Cmd+I pins that bridge rather than starting another conversation. See
[AI assistant](ai-assistant.md) for capabilities, trust boundaries, and privacy/credential handling.

### Plotting

The built-in **Plotting** panel retains the `timeSeries` identity. Its existing tile-owned engine and
subscription controller serve both time-series and XY views. Bounded samples carry transient message/connection
identity for explicit XY pairing; rendering caches pairing by source snapshot/configuration. Interval analysis
uses a frozen sample snapshot independently of continuing acquisition. Serializable schema-5 settings migrate
previous configurations to time-series mode. See [Plotting](native-time-series.md) for user-facing behavior.

## State And Persistence

State is intentionally local to the browser:

| State                        | Owner                     | Persistence                                                      |
| ---------------------------- | ------------------------- | ---------------------------------------------------------------- |
| Robot control lease          | Robot-host control gateway | Memory; durable journal fences unconfirmed work after restart |
| Active ROS connection        | `useRos`                  | Memory only                                                      |
| Persistent BT runtime        | ROS behavior-tree runner  | Memory until completion/restart                                  |
| Current view and open panels | `MainControlView`         | Memory only                                                      |
| Mobile single/split panels   | `MainControlView`         | `localStorage`                                                   |
| Panel split                  | `useResizablePanels`      | `localStorage`                                                   |
| Last company welcome message | `enterprise/loginMessage` | Versioned, company-scoped `localStorage`; memory fallback |
| Themes                       | `App` and theme utilities | `localStorage`                                                   |
| Gamepad definitions          | `gamepadStorage.ts`       | Versioned `localStorage` and JSON                                |
| Behavior trees               | `treeStorage.ts`          | Versioned `localStorage`, JSON graphs or native XML documents     |
| 3D configuration             | `visualizationState.ts`   | Memory plus `localStorage`                                       |
| External panel instance data | `MainControlView`         | Owned/versioned JSON envelope; 64 KiB per tile in `localStorage` |
| Assistant settings           | `assistant/storage`       | `localStorage`; Electron API keys use OS encryption with session fallback or explicit private plaintext saving (see [AI assistant](ai-assistant.md)) |
| Assistant conversation       | `assistant/storage`       | Versioned `localStorage`, capped to 100 messages, role/content only |

Visited mobile editor panel types remain mounted while hidden so transient editing state survives panel switches. Camera and 3D panels are released while hidden to stop video decoding, ROS subscriptions, and WebGL rendering; their serializable configuration remains in the workspace and visualization storage. Browser-owned ROS clients and executions are session-only. An explicitly persistent behavior-tree run is owned by the ROS stack; the app shell discovers it on reconnect and the editor rehydrates its tree and live statuses. No live client object is serialized in browser storage.

Persist domain definitions, not live ROS clients, Three.js objects, React state, or callbacks. Parse stored data defensively and provide defaults for newly introduced fields.

## Dependency Direction

Use this dependency direction for new code:

```text
App shell and shared components
        -> feature public components
        -> feature hooks/services/storage
        -> shared hooks and utilities
        -> ROSLIB, Three.js, browser APIs
```

Feature modules should not import application-shell state. Pass connection objects and callbacks through props or narrow feature APIs. Shared helpers must remain independent of feature UI.

External panels sit outside this internal dependency graph. They depend only on the versioned panel SDK contract
(currently source-controlled under `panel-sdk/`) and receive narrow runtime services from the host context.
robo-boy core may import SDK types; it must never import an external panel's source or package directly.

## Adding A Feature

1. Put a cohesive user capability under `src/features/<feature>/` when it needs its own types, state transitions, persistence, or services.
2. Expose a small top-level component or hook to the application shell.
3. Keep serializable domain state separate from ROS and rendering instances.
4. Centralize browser storage behind a feature storage module with a version and defensive parsing.
5. Centralize ROS discovery and message construction behind service or utility functions.
6. Add cleanup for every subscription, listener, timer, animation, WebGL resource, and in-flight action.
7. Add unit tests beside the changed code and an end-to-end test when the feature crosses major UI boundaries.
8. Update the relevant guide in `docs/` when behavior, setup, or extension points change.

## Operational Constraints

- Caddy path routing is part of the frontend contract. Changes to `/websocket`, `/video_stream`, `/webrtc`, or `/mesh_resources` require coordinated frontend and proxy updates. `/webrtc` proxies media-gateway WHEP signaling through a host-network relay and shared Unix socket; its reserved `/_discovery/paths` child exposes only the active-path listing from the loopback MediaMTX API. Negotiated WebRTC media still reaches the gateway's advertised ICE candidates directly.
- ROS 2 interface discovery depends on `ROS_DISTRO`, `ROS_DOMAIN_ID`, network compatibility, and mounted interface workspaces.
- The ROS container derives from the official `ros:<distro>-ros-core-<ubuntu>` image. Keep `ROS_DISTRO` and `ROS_UBUNTU_CODENAME` paired when overriding them (for example, Jazzy/Noble or Humble/Jammy).
- The production `infra/docker/Dockerfile` builds static assets and serves them with Nginx; the default Compose stack is development-oriented and serves Vite through Caddy.
- Browser storage is origin-specific. Switching between HTTP, HTTPS, hostnames, or ports produces separate local datasets.
