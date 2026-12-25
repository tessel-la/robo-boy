# Development Guide

## Prerequisites

- Node.js 20 or newer
- npm
- Docker with Docker Compose for the complete ROS and proxy stack
- mkcert for trusted local HTTPS

## Frontend Only

Install dependencies and start Vite:

```bash
npm ci
npm run dev
```

Open `http://localhost:5173`. The frontend can load without Docker, but ROS, video, and mesh proxy routes require compatible services or test mocks.

Set `FRONTEND_PORT` to use a different local Vite port:

```bash
FRONTEND_PORT=3000 npm run dev
```

## Icons and release notices

Run `npm run icons:generate` to regenerate the manifest-listed web icons, `favicon.ico` and the
desktop icons in `src-tauri/icons/` (PNGs, `icon.ico`, `icon.icns`) from `images/logo.png`.
Linux, Windows and browsers show icons as drawn, so those icons get rounded corners at Apple's
template radius, and the macOS `.icns` follows Apple's inset template. Icons for platforms that
apply their own mask stay square and opaque: iOS touch icons, maskable assets (which keep their
declared pixel sizes and an opaque safe area) and the Android and iOS sets. Android builds copy
the native icons from `src-tauri/icons/android/` into the generated project.

Vite, Electron-shell, and enterprise builds generate `licenses.txt` from the JavaScript packages
in their application and worker build inputs. Missing license material fails the build. `THIRD_PARTY_NOTICES.md` supplies
icon credits and upstream notices that package metadata alone does not capture. Run
`npm run test:notices` after changing this pipeline.

The enterprise image ships the gateway bundle and its notices instead of installing the frontend's
production dependency tree. `npm run build:enterprise` builds that payload locally.

## Complete Development Stack

Generate the certificate as described in the root README and start the stack. Every ROS and DDS setting has a
default, so this configuration needs no environment file; see [Robot workspace overlays](robot-overlays.md) to
select one:

```bash
docker compose up -d --build
```

The stack starts:

- `app`: Vite development server with source mounted for hot reload.
- `ros-stack`: ROS 2, rosapi, rosbridge, and `web_video_server` on the host network.
- `caddy`: HTTP/HTTPS entry point and reverse proxy.
- `ollama-relay`: transport-only adapter from Caddy's Unix socket to the configured external Ollama API.
- `webrtc-relay`: part of the web deployment beside Caddy. A transport to a media gateway robo-boy does not run, needed only by browsers.
- `mesh-relay`: read-only transport from Caddy to the robot's mesh server, including servers bound only to host loopback.
- Ollama is external to the Compose stack and is reached through the same-origin `/ollama` proxy.

Changes under `src/` should hot reload. Rebuild after changing files under `infra/`, Compose files, or ROS dependencies:

```bash
docker compose up -d --build --force-recreate
```

The default ports are defined in the copied `.env` file. The main knobs are:

| Variable                        | Default                  | Used by                                                    |
| ------------------------------- | ------------------------ | ---------------------------------------------------------- |
| `FRONTEND_PORT`                 | `5173`                   | Vite dev server and Caddy frontend upstream                |
| `HTTP_PORT`                     | `80`                     | Caddy HTTP listener                                        |
| `HTTPS_PORT`                    | `443`                    | Caddy HTTPS and HTTP/3 listener                            |
| `BACKEND_HOST`                  | `host.docker.internal`   | Caddy upstream host for ROS services                       |
| `ROSBRIDGE_PORT`                | `9090`                   | rosbridge and Caddy `/websocket` upstream                  |
| `ROBOBOY_CONTROL_LOCKING_ENABLED` | `true` | Gateway session ownership; `false` permits shared control |
| `ROBOBOY_CONTROL_IDLE_SECONDS` | `120` | Idle ownership timeout in seconds; `0` disables idle expiry |
| `ROBOBOY_CONTROL_OBSERVER_SERVICES` | empty | Read-only services callable without control (`*`/`**` patterns) |
| `ROSBRIDGE_USE_EVENTS_EXECUTOR` | `true`                   | rosbridge on rclpy's events executor (less CPU)            |
| `ROSBRIDGE_USE_COMPRESSION`     | `true`                   | permessage-deflate for clients that offer it               |
| `ROBOBOY_TF_RELAY_HZ`           | `60`                     | `/tf` coalesced into `/roboboy/tf`; `0` disables it        |
| `VIDEO_STREAM_PORT`             | `8080`                   | `web_video_server` and Caddy `/video_stream` upstream      |
| `WEBRTC_BACKEND_URL`            | `http://127.0.0.1:8889`  | Host-network MediaMTX WHEP endpoint used by the relay      |
| `WEBRTC_DISCOVERY_BACKEND_URL`  | `http://127.0.0.1:9997`  | Loopback MediaMTX API used only for active-path discovery  |
| `MESH_RESOURCES_PORT`           | `8000`                   | Mesh relay's backend port                                 |
| `MESH_RESOURCES_UPSTREAM`       | mesh relay socket        | Caddy `/mesh_resources` upstream; override for a directly reachable server |
| `ROBOBOY_RECORDINGS_PORT`       | unset                    | Optional TCP port for the recorder's file service          |
| `RECORDINGS_UPSTREAM`           | recorder socket          | Caddy `/recordings` upstream                               |
| `OLLAMA_BACKEND_URL`            | `http://127.0.0.1:11434` | Optional external Ollama API used by the same-origin relay |
| `OLLAMA_PORT`                   | `11434`                  | Desktop direct-connect Ollama port                         |
| `OLLAMA_PROXY_TARGET`           | `http://127.0.0.1:11434` | Frontend-only Vite `/ollama` upstream                      |
| `WEBRTC_PROXY_TARGET`           | `http://127.0.0.1:8889`  | Frontend-only Vite `/webrtc` WHEP upstream                 |
| `WEBRTC_DISCOVERY_PROXY_TARGET` | `http://127.0.0.1:9997`  | Frontend-only Vite active-path discovery upstream          |
| `VITE_ROSBRIDGE_PORT`           | `9090`                   | Desktop direct-connect rosbridge URL                       |
| `VITE_VIDEO_STREAM_PORT`        | `8080`                   | Desktop direct-connect video URL                           |
| `VITE_MESH_RESOURCES_PORT`      | `8000`                   | Desktop direct-connect mesh URL                            |
| `VITE_RECORDINGS_PORT`          | `9091`                   | Direct-connect recordings URL (needs the TCP port)         |
| `VITE_OLLAMA_PORT`              | `11434`                  | Desktop direct-connect Ollama URL                          |
| `ROBOBOY_ROBOT_LIST_FILE`       | unset                    | JSON list of robots offered on the connection screen       |
| `VITE_WEB_BACKEND_MODE`         | `auto`                   | `auto`, `proxy`, or `direct` for web IP connections        |

Configure ownership on the ROS host, rather than in individual clients. See
[Shared robot control](robot-control.md#configure-control-at-setup) for setup examples and the
independent robot-side switch. Recreate `ros-stack` after changing these settings.

For a frontend/proxy laptop talking to a backend laptop, set `BACKEND_HOST` to the backend laptop's hostname or IP before starting Caddy:

```bash
BACKEND_HOST=192.168.1.20 docker compose up -d --build app mesh-relay caddy
```

The `/mesh_resources` route uses a host-network `mesh-relay` through a shared Unix socket. It
keeps `BACKEND_HOST` and `MESH_RESOURCES_PORT` as the backend selection; an unset host or the
`host.docker.internal` alias reaches local loopback. A remote backend hostname/IP continues to
reach that remote server. The relay starts no mesh server and opens no host TCP port. It carries
GET/HEAD requests, strips browser credentials, and preserves conditional requests and missing-file
errors. Packaged apps continue to fetch the selected mesh server directly.

For an existing web deployment, apply the new socket mount and relay without restarting ROS:

```bash
docker compose up -d --no-deps mesh-relay caddy
```

Recreating Caddy briefly reconnects browser transports. The ROS stack and packaged app stay running.
If Caddy can reach the mesh server directly, `MESH_RESOURCES_UPSTREAM=robot.example:8000` selects
that upstream instead. Run `npm run test:mesh-proxy` with Docker to check the actual Caddy/Unix
socket path against a loopback-only fixture, including custom ports, cache validation and errors.

Ollama remains external to Robo Boy. The application does not start Ollama or control its bind address,
origins, models, or networking. The browser provider uses `/ollama` so discovery and generation remain
same-origin. A transport-only relay connects that route to `OLLAMA_BACKEND_URL`, which can be any Ollama API
reachable from the Docker host. The default supports a same-machine Ollama without exposing it to Docker or
the network.
The Tauri app uses the host selected on the connection screen (including VPN hostnames and IPs) with
`VITE_OLLAMA_PORT`. Set `OLLAMA_HOST=0.0.0.0:11434` on the Ollama machine, or bind it specifically to the
VPN interface, so remote desktop clients can reach it. If a desktop webview receives
a CORS rejection, include `tauri://*,http://tauri.localhost,https://tauri.localhost` in `OLLAMA_ORIGINS`.

In the browser app, Quick Connect uses the Caddy proxy. The Host or IP field accepts any hostname, DNS name, VPN name, IPv4 address, IPv6 address, or URL that resolves from the client machine. Expand **Connection ports** to change rosbridge, video, and mesh ports for direct host connections; these default to the matching `VITE_*_PORT` values. It connects directly to that host in `auto` mode when it differs from the frontend host. Use `VITE_WEB_BACKEND_MODE=proxy` to force all browser connections through Caddy.

### Offer a list of robots

Put the robots people should find on the connection screen in a JSON file shaped like
`config/robot-list.example.json`:

```json
[
  { "name": "Assembly robot", "host": "assembly.local" },
  { "name": "Inspection robot", "host": "192.168.1.42", "rosbridgePort": 19090 }
]
```

`name` and `host` are required. `rosbridgePort`, `videoStreamPort` and `meshResourcesPort` are
optional and default to the matching `VITE_*_PORT` values. A list holds at most 64 robots. An
invalid file stops a build and names the wrong entry; on a running deployment the connection
screen says that the list could not be loaded, and typing an address keeps working.

Without `ROBOBOY_ROBOT_LIST_FILE` the connection screen shows no list. Set it to the file:

| Deployment                  | Where the file is read                                                                                                  | After editing the list                      |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Default Compose stack       | A path inside the checkout, for example `config/robot-list.json` (ignored by Git). Recreate `app` once to set it        | Reload the page                             |
| Enterprise overlay          | A path on the host, mounted into `app`. Start it with `./`                                                               | Restart `app`                               |
| Other static web hosting    | Read at build time and written to `robot-list.json` beside `index.html`                                                 | Replace that `robot-list.json`; no rebuild  |
| Packaged desktop and mobile | Read at build time and packed into the app                                                                              | Build and distribute the app again          |

The list is a public static file, even when company login is on: anyone who can open the page can
read its names and addresses. Put no credentials in it. A listed robot is reached like a typed
address, so an HTTPS page needs robots that serve `wss://` and `https://`, and each robot needs its
own network access policy. To keep addresses private and route traffic through company login, use
the [enterprise robot registry](enterprise.md#select-robots-after-sign-in) instead.

The camera gateway is external. robo-boy starts no media server and does not care which one you run: a
simulator provides one, or you run your own. **The packaged desktop and mobile apps never go through robo-boy
to reach it** — they address the gateway directly — so a client connected to nothing but the ROS stack still
gets WebRTC, provided a gateway is reachable from it.

Only browsers need robo-boy in the path, because an HTTPS page may not fetch the gateway's plaintext port. The
same-origin `/webrtc` route serves them, and its upstream is a deployment choice:

| Upstream                 | Requires                                                                                                                                                                  |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `webrtc-relay` (default) | Nothing of the host: it runs beside Caddy and reaches the gateway on loopback.                                                                                            |
| The gateway directly     | `WEBRTC_UPSTREAM` and `WEBRTC_DISCOVERY_UPSTREAM`, a firewall that lets Caddy's bridge reach the gateway's ports, and a gateway whose API allowlist includes that subnet. |

The relay belongs to the web deployment, not to the robot side. `docker compose up -d ros-stack` starts the ROS
services alone and nothing there depends on it, while a packaged client addresses the gateway directly. Without
a gateway running anywhere, `/webrtc` returns a proxy error and the panel reports no streams; nothing else in
robo-boy is affected.

Exactly one read-only resource is exposed: `GET /webrtc/_discovery/paths`, mapped to the gateway's active-path
listing, with any other method refused. The relay carries signaling and that resource on separate sockets, so
the pass-through route cannot reach the control API by asking for it. ICE media is negotiated separately and
never passes through Caddy, so the gateway's ICE port (UDP `8189` by default) must be reachable directly from
clients. RTSP stays a direct gateway service on `8554` for native clients; browsers use WHEP instead.

Normal development discovers an empty tracked registry at `public/panels/installed.json`. Run
`npm run dev:panels` to verify and stage the local repositories selected by
`config/panel-sources.local.json` into the ignored `.panel-stage/` tree. Pass
`-- --config config/panel-sources.json` to use an ignored custom or mixed desired-state file. Schema-v2 selection is
explicit: `all`, a non-empty `include` list, or `none`. Set `VITE_PANEL_REGISTRY_URL` to use another same-origin
installed-registry path. Panel modules remain unloaded until their workspace tiles mount. See
[External panels](external-panels.md#create-install-and-register-a-panel) for the complete standalone repository,
SDK, integrity, desired-state, host-development, and Docker-development workflow.

For the Docker development stack, opt in with the panel Compose overlay:

```bash
export ROBOBOY_PANEL_MANAGER_TOKEN='use-a-long-random-development-secret'
docker compose -f docker-compose.yml -f infra/compose/panels.yml build app
docker compose -f docker-compose.yml -f infra/compose/panels.yml up -d
```

The overlay mounts the known sibling panel repositories read-only and starts the panel manager. On first startup it
seeds private desired state from `config/panel-sources.local.json`, verifies the selection, and populates the shared
panel volume before the app starts. Both overlays mount that volume read-only into the app. Set
`ROBOBOY_PANEL_MANAGER_TOKEN`, open **Manage installations…** in the workspace add menu, and use preview/apply to
select a subset, install none, add another mounted local repository, or mix local and remote sources.
`ROBOBOY_PANEL_SOURCES_FILE` changes only the initial seed for a new manager-state volume.
`ROBOBOY_PANEL_IDS` is no longer used by this overlay; migrate any existing value into the configuration's explicit
`selection` object.

This is a developer convenience only. For published official or private releases, use
`infra/compose/panels.remote.yml`. The remote overlay defaults to `config/panel-sources.official.json`, mounts no
panel repositories, and has its manager populate a named volume from configured HTTPS inventories. A deployment
can select a private configuration with `ROBOBOY_PANEL_SOURCES_FILE`. See
[External panels](external-panels.md#remote-inventories-and-private-panels) for configuration, subset selection,
and credential handling.

The Tessella Dashboard starts existing images with `docker compose up -d --no-build`. Its robo-boy catalog entry
selects `docker-compose.yml` and `infra/compose/panels.remote.yml` through a per-application `composeFiles` setting,
so stopping and starting robo-boy from the dashboard starts the release manager before the application. Keep
`COMPOSE_FILE=docker-compose.yml` in robo-boy's shared `.env`: simulators consume that file for ROS/DDS settings,
and putting the panel overlay there would incorrectly apply it relative to every simulator project.

The Vite configuration pins React and ReactDOM to the project-root copies and pre-optimizes the external-panel
registry's `semver` dependency. Keep those settings when adding lazy entry points: discovering a new CommonJS
dependency during the connection transition can otherwise invalidate Vite's development dependency graph while
React is mounting the workspace.

The E2E workflow installs external panels from immutable v2 panel commits declared in `.github/workflows/test.yml`
through `config/panel-sources.e2e.json`. Update the pinned commit, its committed manifest and bundle together when
an E2E scenario needs a newer panel. Do not point these tests at the mutable official catalog: published inventory
changes must not make an otherwise unchanged robo-boy commit fail.

If the frontend is opened over HTTPS, direct browser connections use `wss://` and `https://` backend URLs. For a plain ROS backend, use the HTTP frontend URL or set `VITE_WEB_BACKEND_MODE=proxy` with `BACKEND_HOST`.

## Desktop Frontend

For optional employee login and company branding, see [Enterprise login and branding](enterprise.md).
The default development build has login disabled; enterprise build flags are public configuration,
while OIDC client secrets belong only to the optional gateway.

The Tauri application packages only the frontend and expects the ROS stack to run separately. After installing the Tauri platform prerequisites and Rust, start it with:

```bash
docker compose up -d --build ros-stack
npm run desktop:dev
```

See [Application](application.md) for the port contract and installer build command.

## Useful Commands

```bash
npm run build
npm run lint
npm run format:check
npm run test:run
npm run test:coverage
npm run e2e
```

Set `ROBOBOY_DIST_DIR` when build artifacts need to be written outside the default `dist/` directory. The web and
Tauri Vite builds honor it, and the Tauri post-build module check validates the same directory.

`npm run e2e` starts its own Vite server and runs Chromium and Firefox. Install both test
browsers with `npx playwright install --with-deps chromium firefox`. To run the camera-stream
and 3D lifecycle regressions in Firefox only:

```bash
npm run e2e -- --project=firefox e2e/camera-lifecycle.spec.ts e2e/visualization-lifecycle.spec.ts
```

On Linux CI, Firefox runs with a virtual display so the 3D tests have WebGL. Playwright's
`--with-deps` installation includes Xvfb. To reproduce that setup on a machine without a display:

```bash
CI=1 LIBGL_ALWAYS_SOFTWARE=1 xvfb-run --auto-servernum npm run e2e
```

To test an already-running Docker/Caddy stack, use:

```bash
npm run e2e:stack
```

## Logs And Shutdown

```bash
docker compose logs -f app
docker compose logs -f caddy
docker compose logs -f ros-stack
docker compose down
```

Use `docker compose down -v` only when the Caddy data and configuration volumes should also be removed.

## Testing Strategy

- Vitest and Testing Library cover components, hooks, storage, message conversion, behavior-tree logic, and ROS/3D adapters with mocks.
- Playwright covers browser navigation and complete user flows.
- Tests live beside source files unless they exercise the complete application, in which case they belong in `e2e/`.
- Add focused tests with behavior changes. Use end-to-end coverage when a change crosses the application shell, browser APIs, proxy paths, or several feature modules.

## Before Opening A Change

Run the checks relevant to the modified area. For broad changes, use:

```bash
npm run lint
npm run test:run
npm run build
npm run e2e
```

## Dependency security

Audit both committed lockfiles when updating dependencies:

```bash
npm audit
cargo audit --file src-tauri/Cargo.lock
```

Install the Rust auditor with `cargo install cargo-audit --locked` if needed. Dependency review
also runs on pull requests that change either the npm or Rust manifests and lockfiles.
Keep Vitest and its coverage providers on matching releases. The XML parser override requires
`@xmldom/xmldom` 0.9.12 or newer because ROSLIB's dependency otherwise resolves to an older line.
Keep the TypeScript ESLint parser and plugin on matching 8.71 or newer releases; the older
parser's globbing dependencies pull in `braces`, which has an unpatched security advisory.
If npm 9 or 10 fails dependency resolution with `edgesOut`, use npm 11 to update the lockfile;
the resulting lockfile still supports `npm ci` with the project's existing tooling.

As of 2026-10-04, both audits report zero vulnerabilities after the security updates. RustSec
still reports six unmaintained crates (`proc-macro-error` and five `unic-*` crates) and the
[`glib::VariantStrIter` soundness warning](https://rustsec.org/advisories/RUSTSEC-2024-0429.html).
These arrive through Tauri's GTK3/WebKitGTK and URL-pattern dependencies. The `glib` fix requires
0.20 or newer, while this GTK3 stack uses 0.18; adding a second `glib` version would not fix it.
These warnings remain unresolved and are not suppressed. Revisit them when upgrading the upstream
desktop stack; an audit with zero vulnerabilities does not mean these warnings are resolved.

## Releases

Feature pull requests target `dev`. The only development promotion into `main` should be a pull request from `dev`; feature branches should not target `main` directly.

Official releases are created from `main` only. After `dev` is promoted into `main`, the Release Please workflow scans the commits on `main` and creates or updates a release pull request.

Do not create official releases directly from `dev`.

Release Please uses Conventional Commits to choose the next SemVer version:

| Commit message                             | Release type |
| ------------------------------------------ | ------------ |
| `fix: correct login redirect`              | Patch        |
| `feat: add export endpoint`                | Minor        |
| `feat!: change public API response format` | Major        |

Breaking changes can also be marked with a `BREAKING CHANGE:` footer in the commit body. Commits such as `docs:`, `test:`, `chore:`, and `refactor:` can appear in history, but they do not create a release by themselves unless they include a breaking-change marker.

When the Release Please pull request is merged into `main`, the workflow creates the Git tag and GitHub Release, and updates the package version and `CHANGELOG.md` as part of the release pull request.

### Desktop Installers

The `Desktop Build` workflow builds the native installers on their own runners, with the ordinary Tauri
production build rather than any hand-packaging:

| Platform | Runner           | Installer         |
| -------- | ---------------- | ----------------- |
| Linux    | `ubuntu-22.04`   | `.deb` and `.rpm` |
| macOS    | `macos-latest`   | `.dmg`            |
| Windows  | `windows-latest` | `.exe` (NSIS)     |

Linux builds on the oldest supported runner deliberately: the binary links against that runner's glibc and
will not start on anything older. macOS builds for both architectures, because the
runners are Apple Silicon and a default build would produce a disk image Intel Macs cannot run.

The Linux leg matches what is built by hand today, so it is the proven one. The macOS and Windows legs have
never run here: they cannot be exercised from a Linux machine, since cross-compiling them needs the Apple
SDK and the MSVC toolchain respectively. That is what the validation run on promotion to `main` is for --
it exercises all three before any release depends on them. Until it has passed once, treat those two legs
as unproven rather than assumed working.

It runs in two situations, and never on a feature pull request or a push to `dev`:

1. **When `dev` is promoted into `main`**, as validation. Nothing is published; the installers are kept as
   workflow artifacts so a broken desktop build is found before a release depends on it.
2. **When Release Please creates a release.** The installers are then built from the release tag and
   attached to that GitHub Release, which is where users download robo-boy.

Building at release time rather than reusing the validation artifacts is deliberate: the release commit is
what carries the bumped version, so anything built before it would be labelled with the previous one.

Every platform builds the same tag, so all installers share one revision and one version. That version comes
from `package.json`, which Release Please already bumps; `src-tauri/tauri.conf.json` reads it from there
rather than repeating it, so there is nothing to keep in sync by hand.

Publication fails loudly rather than quietly shipping less than expected: the release job checks that a
`.deb`, `.rpm`, `.dmg`, and `.exe` are all present and fails the workflow if any platform did not produce
one. A partial release is visible in the Actions tab rather than silently published.

Release installers contain **no panels**. They run the ordinary build, which uses the tracked public tree,
so no local panel directory is mounted, staged, or copied in; a released app obtains panels from the
official catalog at runtime exactly as a clean installation does. `npm run check:release-panels` enforces
this on every platform and fails the build if any panel asset reached the frontend output, so the
`*:panels` development builds cannot leak a local panel into an official artifact. Building with local
panels stays available for development, as described in [Adding a custom panel](custom-panels.md).

The workflows need no secrets beyond the repository token. `RELEASE_PLEASE_TOKEN` remains optional and is
used where it is already configured; the release job needs `contents: write`, which it declares itself.

Neither macOS nor Windows artifacts are signed. macOS shows an unidentified-developer warning unless the
user opens the app through the context menu, and Windows shows a SmartScreen prompt. Signing is not wired
up: it needs certificates in repository secrets and, on macOS, notarization credentials. The build is
structured so that adding them later means adding the signing environment to the existing platform legs,
not restructuring the pipeline.

Every push to `main`, including a development promotion or merged Release Please pull request, runs the `Sync main to dev` workflow. It merges `main` back into `dev` so release versions and changelog updates remain in both branches. If that workflow reports a merge conflict, reconcile `main` into a branch based on the latest `dev` and merge that fix before the next promotion.

## Native Behavior Tree integration tests

`./scripts/test-native-bt.sh` builds real BehaviorTree.CPP and py_trees
executors and tests them through ROS topics against a fake arm. It needs only Docker.
See [the runtime guide](behavior-trees/runtime.md) for the browser tests.
