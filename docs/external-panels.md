# External Panels

robo-boy can host independently developed, deployment-bundled panels as workspace tiles. External panel source
stays in its own repository; a deployer reviews and stages an immutable ESM release below robo-boy's same-origin
`panels/` directory. Panel API v2 executes that release in an opaque-origin iframe and brokers every host service
over a private message channel.

## Architecture And Boundaries

| Boundary           | Responsibility                                                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| robo-boy core      | Catalog, integrity checks, workspace layout, sandbox lifecycle, permission brokers, management API/UI, and per-panel error UI   |
| Panel SDK          | Type-only manifest, activation context, storage, runtime, connection, viewport, theme, and lifecycle interfaces in `panel-sdk/` |
| External panel     | Its own source, dependencies, release process, `roboboy.panel.json`, and browser-ready ESM bundle                               |
| Panel Inventory    | Remote catalog metadata and immutable release locations; it does not host source or act as the installed registry               |
| Desired state      | Schema-v2 source and selection configuration shared by local and remote installation                                            |
| Installed registry | Deployment-local `panels/installed.json` locking exact bundles, integrity, selection, and source provenance                     |

The core implementation is under `src/panels/`:

- `builtInPanels.ts` supplies metadata for the five existing workspace panels.
- `registry.ts` validates installed manifests, registry limits, duplicate IDs, SemVer ranges, capabilities,
  SHA-256 metadata, and same-origin immutable release paths before any external code executes.
- `useInstalledPanels.ts` discovers manifests without importing their bundles.
- `loader.ts` fetches the staged bundle as bytes and checks its declared SHA-256 digest only when an external tile
  mounts. Hashing uses Web Crypto when available and a bundled
  SHA-256 implementation on HTTP/local-address or embedded-webview contexts where `crypto.subtle` is absent.
- `ExternalPanelHost.tsx` creates an iframe without `allow-same-origin`, transfers verified source through a private
  `MessagePort`, and owns activation, cleanup, retry, and tile-local failures.
- `capabilityBroker.ts` enforces ROS topic/service patterns, filters discovery, validates network origins and
  redirects, strips ambient browser credentials, and exposes only explicitly requested host endpoints.
- `PanelManagerDialog.tsx` and `scripts/panel-manager.mjs` provide authenticated preview/apply management in Compose.

`MainControlView` merges built-in and external entries into one catalog. Existing workspace records keep the
legacy built-in IDs (`camera`, `3d`, `behaviorTree`, `tfTree`, and `pad`), so no built-in migration or duplicate
panel architecture is required. A persisted external tile keeps its stable reverse-domain panel ID and displays
an actionable unavailable state if that panel is later removed.

## Distribution Decision

The first implementation uses independently released, framework-neutral JavaScript ESM bundles. Installation
copies a bundle into the same-origin static `panels/` directory used by the web, Docker, PWA, and Tauri builds.

This choice fits the current static Vite/Tauri architecture:

- Panel code is lazy and remains outside robo-boy's main application chunks.
- A panel does not need React. If it chooses React, Vue, Three.js, or another runtime, those dependencies belong
  to that panel bundle and may duplicate libraries already used by robo-boy.
- The sandbox receives verified source bytes as a blob module, so installed web, PWA, and Tauri assets remain
  same-origin and offline-capable without executing in the parent page.
- Dependencies are owned and bundled by the panel author. The installed entry point must be a self-contained ESM
  bundle; relative dynamic chunks are not part of the current installer contract.
- The installer atomically replaces the registry only after every selected bundle verifies. The versioned on-disk
  layout supports deterministic re-application; publisher signing and garbage collection remain future work.

Package tarballs remain a reasonable development-contract transport—the panel SDK is an npm-compatible tarball
attached to a versioned robo-boy GitHub release—but runtime panels are immutable manifest and ESM bundle assets.
robo-boy does not scan `node_modules` or require panel packages to be application dependencies. Direct live
imports from arbitrary HTTPS origins were not selected:
they conflict with Tauri's CSP and offline packaging, require CORS, and increase supply-chain exposure. Module
federation would add a runtime not otherwise needed by this Vite application. The iframe bridge deliberately
implements ROS, network, storage, sizing, connection, logging, and fullscreen operations rather than sharing host
objects.

## Installed Registry And Discovery

The default registry URL is resolved from `panels/installed.json` relative to `document.baseURI`, which works for
normal web paths and Tauri's custom protocol. A deployment can set `VITE_PANEL_REGISTRY_URL` to a different
same-origin path at build time.

```json
{
  "schemaVersion": 1,
  "panels": [
    {
      "schemaVersion": 1,
      "id": "com.example.telemetry",
      "name": "Robot Telemetry",
      "description": "Displays robot-specific telemetry.",
      "version": "1.2.0",
      "entryPoint": "./telemetry/1.2.0/index.js",
      "integrity": "sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      "assets": [
        {
          "path": "./worker.js",
          "integrity": "sha256-BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=",
          "offline": true
        }
      ],
      "compatibility": {
        "panelApi": "^2.0.0",
        "roboboy": ">=0.3.0-0 <1.0.0"
      },
      "capabilities": ["ros", "storage"],
      "permissions": {
        "ros": {
          "discover": true,
          "subscribe": ["/telemetry/**"]
        }
      },
      "author": { "name": "Example Robotics", "url": "https://example.com" },
      "repository": "https://github.com/example/roboboy-telemetry",
      "tags": ["telemetry", "robot-specific"]
    }
  ]
}
```

Panel IDs are stable and should use a lowercase reverse-domain form. IDs may not collide with another installed
panel or a built-in ID. Versions and compatibility fields use npm SemVer range syntax. robo-boy evaluates ranges
with prerelease support because robo-boy itself currently publishes alpha versions.

Each installed entry point and declared asset must resolve to the registry's protocol and host and contain the
manifest's exact version as a decoded path segment. A cross-origin, mutable `latest/`, `data:`, `blob:`, or
`javascript:` location is rejected before import. Entry points require a SHA-256 SRI value; declared assets also
carry hashes for deployment validation and future installer use. Optional `icon` and `preview` metadata are not
rendered by this host, and `offline` is advisory metadata for future installers.

The registry accepts at most 100 entries and 256 KiB. The production PWA precache includes JSON manifests,
webmanifests, JavaScript bundles, styles, and common static assets copied into the build, so deployment-bundled
panels remain available after the service worker has cached that release. Updating a panel means staging a new
versioned directory, updating its hash and registry entry, and rebuilding/repackaging robo-boy.

Discovery fetches and validates only JSON. Bundle fetch and sandbox startup begin when a workspace tile mounts.
Every tile gets an isolated realm, capability channel, and storage namespace.
The optional `installation` object generated by the installer records the configuration schema, explicit selection,
configured source names/types, and exact version/integrity/source for each resolved panel. robo-boy exposes that
provenance in the workspace catalog; older schema-v1 registries without it remain valid.

## Public Panel API

The canonical type definitions are the type-only `@tessel-la/roboboy-panel-sdk` package in `panel-sdk/index.d.ts`.
The API version is `2.0.0`.

```ts
interface RoboBoyPanelDefinition {
  apiVersion: string;
  id: string;
  activate(context: RoboBoyPanelContext): RoboBoyPanelInstance | Promise<RoboBoyPanelInstance>;
}

interface RoboBoyPanelContext {
  readonly panelId: string;
  readonly instanceId: string;
  readonly capabilities: readonly RoboBoyPanelCapability[];
  readonly ros: RoboBoyPanelRos | null;
  readonly storage: RoboBoyPanelStorage | null;
  readonly network: RoboBoyPanelNetwork | null;
  readonly runtime: RoboBoyPanelRuntime;
  readonly connection: RoboBoyPanelConnection;
  readonly viewport: RoboBoyPanelViewport;
  readonly theme: RoboBoyPanelTheme;
  readonly logger: RoboBoyPanelLogger;
}

interface RoboBoyPanelInstance {
  mount(container: HTMLElement): void | Promise<void>;
  setActive?(isActive: boolean): void | Promise<void>;
  unmount(): void | Promise<void>;
}
```

The boundary intentionally excludes React components, application stores, layout mutation, notifications, host
version, raw ROSLIB objects, and the complete runtime endpoint map. `runtime` exposes only the web/desktop target;
an approved `network.hostEndpoints` entry appears under `context.network.endpoints`. `connection` publishes status
and a monotonically increasing generation when the shared ROS
instance changes. `viewport` publishes tile size, intersection, document visibility, and effective active state;
panels should pause expensive work while inactive. `theme` provides the current light/dark color scheme and a
reviewed set of robo-boy CSS tokens. The sandbox also installs those tokens on its document root and supplies base
styles for native controls. The host owns the tile and the panel owns only DOM below the supplied mount element.
`unmount` is mandatory and must remove listeners, timers, observers, ROS clients, rendering resources, and created
DOM.

### Lifecycle

1. Core validates registry metadata and compatibility.
2. A user adds or restores a workspace tile.
3. Core verifies bundle bytes and transfers them into an opaque-origin iframe.
4. The sandbox imports the blob module and validates its exact ID/API definition.
5. `activate(context)` creates one instance inside that workspace tile's iframe.
6. `mount(element)` renders that instance; `setActive` reports visibility changes when applicable.
7. `unmount()` runs when the tile, panel version, a required ROS instance, or host disappears.

Fetch, import, activation, mount, active-state, cleanup, and sandbox runtime errors are reported through the channel.
The affected tile shows a retry action; built-ins and other external tiles remain mounted. Removing the iframe
terminates the panel realm even if its cleanup fails.

## Capabilities And Access

| Capability      | Host behavior in v2                                                                                      |
| --------------- | -------------------------------------------------------------------------------------------------------- |
| `ros`           | Supplies brokered discovery, subscriptions, publishes, services, actions and explicit control requests   |
| `storage`       | Supplies a versioned, instance-owned JSON store persisted with workspace state                           |
| `network`       | Supplies credential-free brokered fetch and approved host endpoints; iframe CSP blocks direct HTTP calls |
| `web-bluetooth` | Declares use of Web Bluetooth                                                                            |
| `web-usb`       | Declares use of WebUSB                                                                                   |
| `web-serial`    | Declares use of Web Serial                                                                               |
| `camera`        | Declares use of camera/media capture                                                                     |
| `microphone`    | Declares use of microphone/media capture                                                                 |
| `webxr`         | Delegates XR spatial tracking and fullscreen for an immersive WebXR session                              |

Undeclared services are `null`. ROS/network capabilities require a matching `permissions` block. Static ROS
discovery returns only topics matching an approved `subscribe` pattern; every subscribe, publish, and service
request is checked again. A panel that needs user-configurable topics can instead declare `selectTopic: true` and
call `context.ros.selectTopic()`. robo-boy obtains the complete graph, displays it in trusted host UI, and returns
only the selected topic and message type to the panel. That selection grants subscription access to that exact pair.
The host persists approved pairs as trusted tile metadata so mobile suspension and page reloads can reconnect without
asking again; replacing or removing the tile removes its grants. The panel cannot read this host metadata, and the
grant does not expose the graph or create a wildcard permission. Portable workspace exports omit these grants, and
workspace imports cannot create them. ROS messages are normalized
to JSON at this boundary, so non-finite ROS floating-point values become `null` without dropping the rest of the
message; non-JSON and oversized payloads are rejected. Network requests accept only
declared exact HTTPS origins, `self`, or the visibly broad `https:` grant. Host endpoint grants are narrower:
each permits only the routes beneath the endpoint the runtime resolved, rather than the complete service origin.
`webrtcWhep`, `webrtcDiscovery` and `webrtcHls` name the WebRTC stream gateway, which is a deployment of its own
and needs nothing else of robo-boy running; where it lives is decided in `src/runtime/runtimeConfig.tsx` and
configurable through `VITE_WEBRTC_PORT`, `VITE_WEBRTC_DISCOVERY_PORT` and `VITE_WEBRTC_HLS_PORT`, so no caller
writes its ports down. `webrtcHls` carries the same stream for a webview that cannot speak WebRTC at all -- see
[WebRTC on the Linux desktop](application.md#webrtc-on-the-linux-desktop) -- and is empty where the gateway is
not directly addressable, which is every browser behind the proxy. `videoStream` reaches the same gateway for
panels published before it had endpoints of its own. Redirect targets are checked, ambient credentials are omitted, privileged headers are blocked, response
headers are filtered, responses are size-capped, and concurrent requests time out. A response is carried as
bytes, so `arrayBuffer()` returns exactly what the server sent and `text()` and `json()` are readings of it; a
panel that plays media or reads any other binary format needs no way out of the sandbox to do it. The sandbox has no parent DOM,
robo-boy storage, cookies, or raw host objects.

The iframe permits form event handling so panel configuration forms can submit to their own JavaScript listeners.
Its CSP keeps `form-action 'none'`, so native form navigation and form-data submission outside the sandbox remain
blocked. It is also granted `autoplay`: the sandbox's opaque origin makes it cross-origin, which withholds
playback by default, and a panel showing a stream would otherwise be refused playback it never asked a person
for.

Broker request and subscription identifiers are scoped to each private `MessagePort` and do not depend on secure-
context-only browser APIs. SDK ROS subscriptions therefore behave the same on `localhost`, plain-HTTP LAN addresses,
and VPN addresses.

### Theme And UI Guidelines

Opaque-origin panels cannot inherit parent-page CSS directly. robo-boy therefore copies only its public design
tokens into the sandbox: primary and semantic colors, page/card/background/text/border colors, button text, and the
UI font family. The current values are available through `context.theme.getSnapshot()` and changes are published by
`context.theme.subscribe()`. The same tokens are also written as CSS custom properties on `:root`, which is the
preferred styling interface:

```css
.panel-card {
  color: var(--text-color);
  background: var(--card-bg);
  border: 1px solid var(--card-border);
  border-radius: 12px;
}

.panel-action {
  color: var(--button-text-color);
  background: var(--primary-color);
}
```

Use theme variables for every palette value and `--font-family-ui` for typography. The default themes name Courier Prime first; the host does not load that font inside the sandbox, so a panel falls back to Courier New unless it bundles the face itself. Native buttons, inputs, selects,
and textareas receive baseline robo-boy styling, but panels remain responsible for their layout, spacing, focus
order, labels, disabled states, overflow behavior, and responsive UI. Avoid copying a built-in theme's resolved
colors into panel source because custom and future themes update the variables at runtime.

Device capabilities are translated to iframe Permissions Policy entries. Camera and microphone still require the
browser's normal user consent. WebXR requires a secure origin and browser/headset support. Browser support for
Bluetooth, USB, and Serial inside a sandbox varies and should be tested on the deployment target.

Storage is owned by `(panel type, workspace instance)`, stored in a schema-versioned envelope, cleared when a
tile changes panel type, and debounced before `localStorage` writes. It accepts only finite, acyclic, plain JSON
values up to 20 levels deep, validates keys, and enforces a 64 KiB serialized quota per instance. Authors can
inspect `storage.schemaVersion`, `quotaBytes`, and `sizeBytes()` and should handle quota errors explicitly.

## Minimal Hello Panel

```ts
import type { RoboBoyPanelDefinition } from '@tessel-la/roboboy-panel-sdk';

const definition: RoboBoyPanelDefinition = {
  apiVersion: '2.0.0',
  id: 'com.example.hello',
  activate(context) {
    return {
      mount(container) {
        const heading = document.createElement('h2');
        heading.textContent = `Hello from ${context.panelId}`;
        container.replaceChildren(heading);
      },
      unmount() {
        // Release listeners, clients, timers, and rendering resources here.
      },
    };
  },
};

export default definition;
```

The complete standalone example is the sibling `robo-boy-hello-panel` repository. It is not included in a normal
robo-boy checkout or build. The desired-state installer reads its manifest, verifies its local release artifact,
and places it in a generated deployment tree without importing it into application source.

## Time Series Is Now Native

Time Series is built into robo-boy and needs no external artifact or installation. Existing
`la.tessel.roboboy.timeseries` workspace tiles migrate to the native `timeSeries` panel with
settings and layout intact. See [Native Time Series](native-time-series.md) for behavior,
interaction, math, architecture and migration details.

The sibling `robo-boy-timeseries-panel` remains a historical SDK reference for brokered ROS,
storage, connection and viewport APIs. It is no longer offered in the official Panel Inventory
or the manager's available catalog. Existing external installations remain removable through
the manager; removing them preserves migrated native tiles and their settings.

## WebRTC / RTSP Camera Reference Panel

The sibling `robo-boy-webrtc-panel` demonstrates a network-oriented panel without coupling video transport to
robo-boy core. It negotiates a WHEP endpoint with the browser's native WebRTC API, displays connection and inbound
video statistics, cleans up the remote WHEP session on disconnect, and keeps its matching RTSP URL available for
native consumers. Browsers do not decode RTSP directly, so a gateway such as the one configured in the sibling
Genesis simulation translates one H.264 stream into RTSP and WebRTC outputs.

The panel fetches ready streams from the restricted `/webrtc/_discovery/paths` resource and derives matching WHEP
and RTSP endpoints from the selected path. It automatically selects the only ready stream and retains a Custom URL
fallback for external gateways; simulator-specific preset buttons are not part of the panel contract.
Its compact footer never hides statistics based on tile height. Resolution, bitrate, FPS, candidate-pair RTT,
receiver jitter, packet loss, and dropped frames can be enabled independently from the advanced settings.
Bearer credentials remain in the settings input for the current panel session and are never written to panel
storage. Its explicitly staged artifact declares only `network` and `storage`.

## Create, Install, And Register A Panel

For the workflow around this reference -- getting a panel into the web app or into a desktop build without
publishing it -- see [Adding a custom panel](custom-panels.md).

Smallest viable standalone repository:

```text
my-roboboy-panel/
  package.json
  tsconfig.json
  roboboy.panel.json
  src/index.ts
  dist/index.js
  README.md
```

Keep the panel repository outside robo-boy. A local source lists repository directories explicitly, so adding a panel
does not cause robo-boy to scan or execute unrelated sibling projects. A typical workspace is:

```text
workspace/
  robo-boy/
  my-roboboy-panel/
```

Install the type-only SDK directly from its versioned GitHub release:

```bash
cd my-roboboy-panel
npm install --save-dev \
  https://github.com/tessel-la/robo-boy/releases/download/panel-sdk-v2.3.0/tessel-la-roboboy-panel-sdk-2.3.0.tgz
```

After building `dist/index.js`, calculate its SRI value and copy the complete `sha256-...` value into the panel
manifest:

```bash
printf 'sha256-'
openssl dgst -sha256 -binary dist/index.js | openssl base64 -A
printf '\n'
```

Create an ignored desired-state configuration from `config/panel-sources.mixed.example.json`, or use this minimal
local-only configuration:

```json
{
  "schemaVersion": 2,
  "sources": [
    {
      "type": "local",
      "name": "development",
      "root": "../..",
      "rootEnv": "ROBOBOY_PANEL_WORKSPACE",
      "repositories": ["my-roboboy-panel"]
    }
  ],
  "selection": {
    "mode": "include",
    "panelIds": ["com.company.robot.my-panel"]
  }
}
```

`root` is resolved relative to the configuration file for host commands. `rootEnv` optionally overrides it in a
container. Stage and run the selected panels without copying source into robo-boy:

```bash
cd ../robo-boy
npm run panels:stage-local -- \
  --config config/panel-sources.json

npm run dev:panels -- \
  --config config/panel-sources.json
```

For Docker development, `infra/compose/panels.yml` runs the same installer against
`config/panel-sources.local.json`. Add an uncommitted deployment-local Compose file for a new panel and point
`ROBOBOY_PANEL_SOURCES_FILE` at your ignored configuration:

```yaml
services:
  panel-manager:
    volumes:
      - /absolute/path/my-roboboy-panel:/panel-workspace/my-roboboy-panel:ro
```

```bash
export ROBOBOY_PANEL_SOURCES_FILE=./config/panel-sources.json

docker compose \
  -f docker-compose.yml \
  -f infra/compose/panels.yml \
  -f /absolute/path/my-panel.compose.yml \
  build app panel-manager

docker compose \
  -f docker-compose.yml \
  -f infra/compose/panels.yml \
  -f /absolute/path/my-panel.compose.yml \
  up -d
```

After changing a local bundle, use the **Manage installations…** action in robo-boy to preview and apply the
same desired state again. For a command-line-only workflow, restart the manager after removing its persisted state
volume or use the staging commands above.

```bash
printf 'ROBOBOY_PANEL_MANAGER_TOKEN=%s\n' "$(openssl rand -hex 24)" > config/panel-secrets.env
docker compose \
  -f docker-compose.yml \
  -f infra/compose/panels.yml \
  -f /absolute/path/my-panel.compose.yml \
  up -d --build panel-manager app caddy
```

Do not commit the deployment-local Compose/configuration files, generated `.panel-stage/` tree, or panel bundle
copies to robo-boy.

1. Depend on the type-only SDK tarball from the pinned `panel-sdk-v<version>` robo-boy GitHub release and use
   `import type`. For coordinated local development only, the sibling examples may temporarily use
   `file:../robo-boy/panel-sdk` before the release asset exists.
2. Export one default definition and build a browser ESM artifact with no unresolved bare imports.
3. Keep manifest ID/version/API values aligned with the module export and package release, and make `unmount`
   deterministic and idempotent.
4. Test activation, mount, active-state changes, cleanup, missing services, and failure paths.
5. Select the local repository in a schema-v2 desired-state configuration and verify it through the real installer.
6. Publish immutable manifest and bundle artifacts from the panel's repository and record a SHA-256 SRI digest.
7. Add catalog metadata to the separate Panel Inventory repository only when publishing; local development does not
   require an inventory entry.
8. Run `npm run dev:panels`, `npm run build:panels`, or `npm run build:tauri:panels` with `-- --config <path>`; each
   command stages the exact desired state before using the generated public tree. Normal `dev`, `build`, and
   `build:tauri` commands keep the tracked empty registry and package no external panels.

The generated `.panel-stage/` directory is ignored by Git. The tracked `public/panels/installed.json` remains an
empty default registry, and external bundle copies must not be committed to robo-boy. A production installer or
deployment pipeline should perform the equivalent staging operation from immutable published release URLs rather
than relying on sibling working copies.

## Requiring A Token To Manage Panels

Panel management is **authenticated by default**. Installing a panel adds code that runs against the robot, so
`/api/panels` requires `ROBOBOY_PANEL_MANAGER_TOKEN`; with no token set, management is unavailable rather than
open. A deployment on a trusted network can drop that by setting
`ROBOBOY_PANEL_MANAGER_ALLOW_UNAUTHENTICATED=1`, which is a deliberate choice: anyone who can then reach the API
can install a panel, and a direct call does not pass the permission review the dialog shows. The desktop app is
unaffected either way, because it installs into its own storage and talks to no service.

Which mode a deployment is in is stated in three places, so it never has to be guessed:

- the manager logs it at startup (`docker compose logs panel-manager`),
- `GET /api/panels/status` reports `authenticationRequired`, unauthenticated,
- the **Manage installations…** dialog says whether installing needs a token.

**To require a token**, put it in the deployment's ignored secrets file and recreate the manager:

```bash
printf 'ROBOBOY_PANEL_MANAGER_TOKEN=%s\n' "$(openssl rand -hex 24)" > config/panel-secrets.env
docker compose -f docker-compose.yml -f infra/compose/panels.remote.yml up -d --force-recreate panel-manager
```

The dialog then asks for it once and remembers it in that browser. `config/panel-secrets.env` is ignored by Git;
keep the value out of commits and Compose files. `ROBOBOY_PANEL_SECRETS_FILE` points at a different file. The
secrets file is the only source for this value: a Compose `environment:` entry would win over `env_file` even when
it resolves to nothing, so exporting the variable in the shell does not reach the manager.

**To stop requiring one**, remove the value and say so explicitly, then recreate the manager:

```bash
printf 'ROBOBOY_PANEL_MANAGER_ALLOW_UNAUTHENTICATED=1\n' > config/panel-secrets.env
docker compose -f docker-compose.yml -f infra/compose/panels.remote.yml up -d --force-recreate panel-manager
```

Removing the file entirely leaves management unavailable, which is the safe reading of "no token configured"
rather than an invitation to install panels unauthenticated.

### Which Catalogs May Be Listed

Browsing a catalog is a request the deployment makes, so the deployment decides where. The manager takes the
**name** of a source rather than a source: it looks that name up in its persisted configuration, then in the
configuration it was shipped with, and reads the catalog URL from there. A caller can choose among the catalogs an
operator configured and nothing else, so no request can point the manager at an address it was never given.

To browse another inventory, add it to the sources configuration as a remote source and use it by name. Installing
from a source is governed separately by that source's own `allowedOrigins`, and every redirect is checked against
it before the next request is made, so an approved host cannot redirect the manager to one that was never approved.

## ROS 2 Actions And Control Requests

SDK package 2.3.0 adds these operations to Panel API 2.0.0, supported by robo-boy 0.20.0-alpha
and newer. Upgrade the frontend and rebuild the ROS stack together. Pin the SDK tarball and set
`compatibility.roboboy` to `>=0.20.0-alpha <1.0.0` or a stricter range for panels using these APIs.
Existing 2.2.0 panels remain compatible.

```json
{
  "compatibility": {
    "panelApi": "^2.0.0",
    "roboboy": ">=0.20.0-alpha <1.0.0"
  },
  "capabilities": ["ros"],
  "permissions": {
    "ros": {
      "actions": ["/robot/move_to_joints"],
      "control": true
    }
  }
}
```

From a user gesture in a visible, focused panel, `await context.ros.control.request()` returns
`{ state: 'owned' | 'pending', message }`. A pending consent request does not grant control.
The host uses its existing connection-wide lease, checks user activation independently, and never
exposes the token. Keep the top-bar workflow for browsers without user-activation support.
Never request on mount or retry a rejected robot command automatically.

```ts
const move = await context.ros.sendActionGoal(
  { action: '/robot/move_to_joints', actionType: 'example_msgs/action/MoveToJoints', goal },
  feedback => renderProgress(feedback)
);
// A Stop click may await context.ros.cancelActionGoal(move.goalId).
const outcome = await move.result; // { status: 4 | 5 | 6, result: JSON object }
```

Only terminal status confirms completion. The promise rejects on transport/protocol failure;
that is uncertainty, not evidence the robot stopped. Cancellation is limited to active goals
created by this tile and retries until terminal status. Unmount requests cancellation, with host
tracking retained until completion or connection loss. Offline goals are rejected and never
replayed on reconnect. JSON payloads are capped at 1 MiB, and the shared ROS connection admits at
most 16 outstanding panel goals. Gateway recovery fences and native stopping tools remain authoritative.

## Remote Inventories And Private Panels

`scripts/install-panels.mjs` is the common installer for local repositories and published releases. It resolves every
configured source, verifies manifests and bundle SHA-256 values, and atomically replaces the deployment's
`installed.json`. A failed install leaves the previous registry active. Versioned bundles are immutable and may
remain cached when a later desired state no longer selects them.

The source configuration is deployment-owned:

The canonical machine-readable contract is `config/panel-sources.schema.json`. Both shipped Compose overlays use
the same configuration and installer; they differ only in their default configuration and repository mounts.

```json
{
  "schemaVersion": 2,
  "sources": [
    {
      "type": "remote",
      "name": "roboboy-official",
      "catalogUrl": "https://panels.roboboy.example/catalog.json",
      "allowedOrigins": ["https://releases.roboboy.example"]
    },
    {
      "type": "remote",
      "name": "company-private",
      "catalogUrl": "https://panels.company.example/roboboy/catalog.json",
      "allowedOrigins": ["https://panels.company.example"],
      "authorizationEnv": "ROBOBOY_PANEL_AUTHORIZATION",
      "authenticatedOrigins": ["https://panels.company.example"]
    }
  ],
  "selection": {
    "mode": "include",
    "panelIds": ["la.tessel.roboboy.hello", "com.company.robot.private-telemetry"]
  }
}
```

Selection is deliberately explicit: `all` installs every discovered panel, `include` requires a non-empty
`panelIds` list, and `none` installs an empty registry without contacting configured sources. Panel IDs must be
unique across selected sources: a local or private source cannot silently replace an official panel. Catalog, entry,
manifest, bundle, and redirect URLs must use HTTPS, except localhost HTTP used by installer tests. Every release
origin must be explicitly allowed. Source configuration schema v1 is not accepted; migrate `inventories` to typed
`sources` and replace `enabledPanels` with the explicit `selection` object.

### Select A Published Panel Subset

The tracked official source configuration explicitly uses `selection.mode: "all"`. To select a subset, create the
ignored deployment-local copy:

```bash
cp config/panel-sources.official.json config/panel-sources.json
```

Add the exact IDs to its top-level object. For example, this installs only Hello and WebRTC:

```json
{
  "schemaVersion": 2,
  "sources": [
    {
      "type": "remote",
      "name": "roboboy-official",
      "catalogUrl": "https://raw.githubusercontent.com/tessel-la/robo-boy-panel-inventory/main/catalog.json",
      "allowedOrigins": [
        "https://github.com",
        "https://objects.githubusercontent.com",
        "https://release-assets.githubusercontent.com"
      ]
    }
  ],
  "selection": {
    "mode": "include",
    "panelIds": ["la.tessel.roboboy.hello", "la.tessel.roboboy.webrtc"]
  }
}
```

Then set this non-secret path in robo-boy's `.env` so manual Compose and Tessella Dashboard launches use it:

```dotenv
ROBOBOY_PANEL_SOURCES_FILE=./config/panel-sources.json
```

The Compose panel manager seeds its persisted configuration from this file on first startup. Set
`ROBOBOY_PANEL_MANAGER_TOKEN` and use **Manage installations…** to edit later desired state. Use
`selection.mode: "none"` to remove all external panels while retaining their cached versioned bytes. Every ID
listed by `include` must exist in one configured source or preview fails without replacing the working registry.

Private credentials are not stored in the source configuration. `authorizationEnv` names an environment variable
whose complete value becomes the `Authorization` header, such as `Bearer <token>`. The header is sent only to
`authenticatedOrigins`, which must also be allowed origins. Redirects are checked again before response bytes are
accepted. To prevent the manager token or unrelated service secrets from being reused, the name must be
`ROBOBOY_PANEL_AUTHORIZATION` or `ROBOBOY_PANEL_SOURCE_<NAME>_AUTHORIZATION`. Local root overrides are likewise
limited to `ROBOBOY_PANEL_WORKSPACE` or `ROBOBOY_PANEL_SOURCE_<NAME>_ROOT`. Keep actual secrets in an ignored,
deployment-specific environment file.

### Mix Published And Local Panels

Remote and local panels use the same source list and selection contract. Start from
`config/panel-sources.mixed.example.json`, list the local repository in its local source, and mount that repository
into the `panel-manager` service. Use `infra/compose/panels.yml` for this development workflow; it already supplies
`ROBOBOY_PANEL_WORKSPACE=/panel-workspace` and mounts the known reference repositories. This produces one registry,
detects duplicate IDs across source types, and records the winning source for every installed panel. Do not combine
the local and remote Compose overlays; choose one overlay and put all desired sources in its configuration.

The remote Docker overlay uses a deployment-owned named volume and does not mount panel repositories. With no
extra configuration it reads `config/panel-sources.official.json` and installs the official catalog:

```bash
printf 'ROBOBOY_PANEL_MANAGER_TOKEN=%s\n' "$(openssl rand -hex 24)" > config/panel-secrets.env
docker compose -f docker-compose.yml -f infra/compose/panels.remote.yml build app panel-manager
docker compose -f docker-compose.yml -f infra/compose/panels.remote.yml up -d
```

To combine official and private inventories, create the ignored deployment-local configuration and secret files,
then point Compose at them:

```bash
cp config/panel-sources.example.json config/panel-sources.json
cp config/panel-secrets.example.env config/panel-secrets.env
# Edit both deployment-local files before continuing.

ROBOBOY_PANEL_SOURCES_FILE=./config/panel-sources.json \
ROBOBOY_PANEL_SECRETS_FILE=./config/panel-secrets.env \
docker compose -f docker-compose.yml -f infra/compose/panels.remote.yml build app panel-manager

ROBOBOY_PANEL_SOURCES_FILE=./config/panel-sources.json \
ROBOBOY_PANEL_SECRETS_FILE=./config/panel-secrets.env \
docker compose -f docker-compose.yml -f infra/compose/panels.remote.yml up -d
```

The first `up` starts the manager, seeds its private state volume, verifies the selected bundles, and only then
allows the app to start. Later changes go through authenticated preview/apply in the UI. The bearer token stays in
dialog memory, the manager stores only environment-variable names for inventory credentials, and a preview expires
after ten minutes. Apply re-resolves every source and rejects the plan if any verified bytes or metadata changed.

The installer validates compatibility metadata structurally. robo-boy applies its canonical SemVer compatibility
checks while reading the generated registry and refuses to expose incompatible releases in the workspace menu.

The current base Compose stack runs Vite, so the overlay mounts the volume at `/app/public/panels`. A deployment
using the production Nginx image sets `ROBOBOY_PANEL_WEB_ROOT=/usr/share/nginx/html/panels`. In both cases the
browser reads the same-origin `/panels/installed.json`; it never receives inventory credentials or imports a
cross-origin module.

An organization can therefore keep using an unmodified official robo-boy application image while privately
owning its panel source, build pipeline, HTTPS inventory, release storage, access policy, and desired-state selection.
It should build against a pinned panel SDK GitHub release, publish a browser-ready immutable ESM bundle, and use a
stable reverse-domain ID under a domain it controls. Neither private panel source nor an npm-registry publication
is required.

The official Hello and WebRTC examples are independently released from their panel repositories;
their source and bundles are not copied into robo-boy. The sibling directories remain convenient coordinated
development checkouts only. A production pipeline must verify inventory metadata and artifact hashes before
staging, then publish the complete robo-boy build atomically.

## Limitations And Expected Evolution

- Compose has authenticated preview/apply installation UI, but there is no scheduled update policy, rollback UI,
  publisher revocation service, or garbage collector yet. CLI staging remains available for builds and Tauri.
- The installer supports one ESM bundle per panel release. Manifests that declare additional assets are
  rejected until the inventory contract defines immutable URLs for each asset.
- Runtime entry points must be installed same-origin; arbitrary remote modules are rejected.
- Optional manifest icons/previews are catalog metadata only in this slice.
- Panel settings do not yet have a separate host UI; panels render their own settings inside their tile.
- ROS is intentionally a JSON message broker. Binary ROS payloads and streaming service responses are not
  in API v2. SDK 2.3.0 adds permission-checked ROS 2 actions; see [action and control operations](#ros-2-actions-and-control-requests).
- SHA-256 hashes detect artifact drift but do not establish publisher identity. Publisher signing, inventory
  review policy, rollback metadata, and revocation should precede installation from unreviewed catalogs.
- A sandboxed panel cannot mutate the parent page, but CPU-heavy synchronous code can still consume main-thread
  resources in its iframe. Per-panel CPU and bandwidth accounting remain future hardening.
- The sandbox is an access-minimization boundary, not a safe way to run arbitrary hostile code. A panel can use data
  explicitly granted to it and still has ordinary in-frame browser behavior. Install only reviewed artifacts; a
  fully untrusted marketplace would require a stronger process boundary and a declarative rendering contract.
