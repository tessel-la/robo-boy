# robo-boy Documentation

The root [README](../README.md) contains only the shortest path to running robo-boy. The guides here cover operation and development in more detail.

## Guides

- [Agent guide](agent-guide.md): task-specific reading routes, source-of-truth rules, architecture boundaries,
  extension-path decisions, SDK stability, and verification expectations for coding agents.
- [Shared robot control](robot-control.md): ownership, leases, handover, persistent runs, and recovery.
- [Enterprise login and branding](enterprise.md): optional OIDC login, native sign-in, deployment boundaries and company branding.
- [User guide](user-guide.md): connect to ROS, use cameras and 3D views, build control pads, edit behavior trees, and manage themes.
- [Development guide](development.md): run the frontend locally, test changes, inspect services, work with the Docker stack, and follow the release process.
- [Application](application.md): run and package the Tauri frontend against a separately installed ROS stack.
- [iOS application](ios.md): build the Tauri iOS shell on a hosted Mac or your own, sideload the unsigned app, and connect it to a ROS stack on the network.
- [Android application](android.md): build, run, and install the Tauri app on a phone, with the Wear OS boundary documented.
- [Robot workspace overlays](robot-overlays.md): expose custom ROS 2 messages, services, and actions from simulation workspaces.
- [Behavior Tree runtimes](behavior-trees/runtime.md): native BehaviorTree.CPP and py_trees XML discovery, execution, feedback, cancellation, and Genesis validation.
- [Custom gamepads](custom-gamepads.md): understand layouts, supported components, persistence, and extension points.
- [AI assistant](ai-assistant.md): the global assistant's capabilities, trust model, provider support, and privacy/credential handling.
- [AI subscription investigation](ai-subscription-investigation.md): feasibility, integration scope, and estimated effort for ChatGPT and Claude subscription access.
- [Assistant security review](ai-assistant-security-review.md): credential storage, sign-in recovery, verified boundaries and remaining platform limits.
- [License, privacy, and deployment audit](license-privacy-audit.md): October 2026 findings on commercial use, third-party notices, data flows, and release constraints.
- [Application architecture](architecture.md): system boundaries, runtime data flow, code ownership, persistence, and development rules.
- [Performance evaluation](performance.md): run the frontend profile and verify rendering, TF,
  URDF, and panel lifecycle invariants.
- [Adding a custom panel](custom-panels.md): get a panel you wrote into the web app and into a desktop build,
  the four kinds of panel, enable/disable, and what an update changes.
- [Native Time Series](native-time-series.md): live telemetry, zoom, filters, derived signals, and migration.
- [Record & Replay](record-replay.md): replay local MCAP files into Time Series, TF and 3D, and record ROS topics on the host.
- [Data Explorer](data-explorer.md): inspect topics, services, actions and nodes, their traffic and health, and deploy the ROS inspection companion.
- [External panels](external-panels.md): panel SDK, installed-registry discovery, lazy loading, capabilities, standalone authoring, and inventory registration.

## Source Map

| Area                             | Location                                      |
| -------------------------------- | --------------------------------------------- |
| Agent instructions and routes    | `docs/agent-guide.md`                         |
| Application shell and shared UI  | `src/App.tsx`, `src/components/`              |
| ROS and visualization hooks      | `src/hooks/`                                  |
| Feature modules                  | `src/features/`                               |
| ROS 3D implementation            | `src/utils/ros3d/`                            |
| Shared utilities and persistence | `src/utils/`                                  |
| Unit tests                       | Co-located `*.test.ts` and `*.test.tsx` files |
| End-to-end tests                 | `e2e/`                                        |
| Build and test configuration     | `config/`                                     |
| Runtime infrastructure           | `docker-compose.yml`, `infra/`                |
| Native shells and runtime URLs   | `src-tauri/`, `src/runtime/`                  |
| Panel catalog, SDK, and loader   | `src/panels/`, `panel-sdk/`, `public/panels/` |
