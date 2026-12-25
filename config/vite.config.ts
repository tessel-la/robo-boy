import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import { loadBranding, enabled, secureOrigin } from '../infra/enterprise/config.mjs';
import type { Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { ROBOT_LIST_FILE, parseRobotList } from '../src/runtime/robotList';
import { thirdPartyNoticesPlugins } from '../scripts/third-party-notices.mjs';
import { VitePWA } from 'vite-plugin-pwa';

const packagedHtmlCompatibilityPlugin = (): Plugin => ({
  name: 'packaged-html-compatibility',
  apply: 'build',
  transformIndexHtml(html) {
    // Neither packaged shell needs CORS on its own assets -- Tauri serves them over a custom
    // protocol, Electron straight from disk -- and both refuse a crossorigin module fetched that
    // way. Keep the Vite entry an ES module: production chunks contain imports/exports, and
    // converting it to a classic deferred script prevents React booting.
    return html.replace(/\s+crossorigin(?=(\s|>|$))/g, '');
  },
});

const roslibGlobalThisPlugin = (): Plugin => ({
  name: 'roslib-global-this',
  apply: 'build',
  enforce: 'pre',
  transform(code, id) {
    if (!/[\\/]node_modules[\\/]roslib[\\/]src[\\/]RosLib\.js$/.test(id)) {
      return null;
    }

    return code.replace('var ROSLIB = this.ROSLIB ||', 'var ROSLIB = globalThis.ROSLIB ||');
  },
});

/**
 * Publishes the deployment's robots beside the app. The dev server reads the file on every request, so
 * an edit shows on the next page load; a build checks it and writes it as a separate, replaceable file.
 */
const robotListPlugin = (file: string | undefined): Plugin => {
  const read = () => {
    const list: unknown = file ? JSON.parse(readFileSync(file, 'utf8')) : [];
    parseRobotList(list);
    return JSON.stringify(list);
  };
  return {
    name: 'robot-list',
    configureServer(server) {
      server.middlewares.use(`/${ROBOT_LIST_FILE}`, (_request, response) => {
        response.setHeader('Content-Type', 'application/json');
        response.setHeader('Cache-Control', 'no-store');
        try {
          response.end(read());
        } catch (error) {
          server.config.logger.error(`[robot-list] ${file}: ${error instanceof Error ? error.message : error}`);
          response.statusCode = 500;
          response.end('{}');
        }
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: ROBOT_LIST_FILE, source: read() });
    },
  };
};

const parsePort = (value: string | undefined, fallback: number): number => {
  if (!value) return fallback;

  const port = Number.parseInt(value, 10);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : fallback;
};

/** Typed as a map so both branches of the alias choice agree on one shape. */
const tauriStubAliases: Record<string, string> = {
  '@tauri-apps/plugin-http': fileURLToPath(new URL('../src/panels/nativeHttpFetch.web.ts', import.meta.url)),
  '@tauri-apps/api/window': fileURLToPath(new URL('../src/runtime/nativeWindow.web.ts', import.meta.url)),
  '@tauri-apps/api/core': fileURLToPath(new URL('../src/runtime/nativeTauri.web.ts', import.meta.url)),
  '@tauri-apps/api/event': fileURLToPath(new URL('../src/runtime/nativeTauri.web.ts', import.meta.url)),
};

// Set by the Tauri CLI when it serves the frontend to a phone or tablet.
const devHost = process.env.TAURI_DEV_HOST;
const devPort = parsePort(process.env.FRONTEND_PORT ?? process.env.VITE_PORT, 5173);

// Vite rejects requests carrying a Host header it does not recognise, so a browser on the
// network cannot trick it into serving source to another origin. Localhost and bare IPs are
// allowed on their own; a deployment reached through Caddy under a real hostname has to name
// that hostname here. A leading dot covers every subdomain of a fleet domain.
const allowedHosts = (process.env.ROBOBOY_ALLOWED_HOSTS ?? '')
  .split(',')
  .map(host => host.trim())
  .filter(Boolean);

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), ''), ...process.env };
  const notices = thirdPartyNoticesPlugins();
  const enterprise = enabled(env.VITE_ENTERPRISE_LOGIN);
  if (enterprise && (mode === 'tauri' || mode === 'electron') && !env.VITE_ENTERPRISE_SERVER_URL)
    throw new Error('Native enterprise builds require VITE_ENTERPRISE_SERVER_URL.');
  if (env.VITE_ENTERPRISE_SERVER_URL) secureOrigin(env.VITE_ENTERPRISE_SERVER_URL);
  return {
    define: { __ROBOBOY_BRANDING__: JSON.stringify(loadBranding(env.ROBOBOY_BRANDING_FILE)) },
    // A packaged shell loads the built page from disk, so every asset has to be named relative to
    // it. Only the web app is served from a site root.
    base: mode === 'tauri' || mode === 'electron' ? './' : '/',
    // External panel releases are deployment inputs, not Robo-Boy source files.
    // Explicit panel builds point this at the generated .panel-stage/public tree.
    publicDir: process.env.ROBOBOY_PUBLIC_DIR || 'public',
    resolve: {
      // Only the Tauri build reaches its native packages. Every other build -- the web app and the
      // Electron shell, which brings its own bridge -- resolves stubs instead, so neither running
      // nor type-checking them requires a desktop-only package to be installed.
      alias: mode === 'tauri' ? {} : tauriStubAliases,
      // MainControlView is lazy-loaded after the connection screen. Keep hooks
      // and the renderer on one React instance across linked panel SDKs and
      // dependency-optimizer generations.
      dedupe: ['react', 'react-dom'],
    },
    worker: { plugins: () => [notices.worker] },
    optimizeDeps: {
      // semver is first reached through the lazy external-panel registry. Make
      // it part of the initial dev optimization pass so login cannot trigger a
      // dependency re-bundle while React is mounting MainControlView.
      // The replay worker's dependencies are only reached when a recording is opened; the
      // resulting re-bundle would reload the page and abort that first load.
      include: [
        'react',
        'react-dom',
        'react-dom/client',
        'semver',
        '@mcap/core',
        '@mcap/browser',
        '@foxglove/rosmsg',
        '@foxglove/rosmsg-serialization',
        '@foxglove/rosmsg2-serialization',
        'fzstd',
      ],
    },
    server: {
      // `tauri ios dev` runs the app on a device that reaches this server over the network, and
      // names the address it will use. Everywhere else, listen on all interfaces within the container.
      host: devHost || '0.0.0.0',
      port: devPort,
      // A device is told one port up front, so silently moving to the next free one would leave it
      // loading nothing.
      strictPort: Boolean(devHost),
      // The Tauri dev host is a name the CLI picked for this run, so it is always trusted here.
      allowedHosts: [...(devHost ? [devHost] : []), ...allowedHosts],
      hmr: devHost ? { protocol: 'ws', host: devHost, port: devPort + 1 } : undefined,
      proxy: {
        '/api/panels': {
          target: process.env.PANEL_MANAGER_PROXY_TARGET ?? 'http://127.0.0.1:4100',
          changeOrigin: true,
        },
        '/ollama': {
          target: process.env.OLLAMA_PROXY_TARGET ?? 'http://127.0.0.1:11434',
          changeOrigin: true,
          rewrite: path => path.replace(/^\/ollama/, ''),
        },
        '/webrtc/_discovery/paths': {
          target: process.env.WEBRTC_DISCOVERY_PROXY_TARGET ?? 'http://127.0.0.1:9997',
          changeOrigin: true,
          rewrite: () => '/v3/paths/list',
        },
        '/webrtc': {
          target: process.env.WEBRTC_PROXY_TARGET ?? 'http://127.0.0.1:8889',
          changeOrigin: true,
          rewrite: path => path.replace(/^\/webrtc/, ''),
        },
      },
    },
    plugins: [
      react(),
      notices.app,
      robotListPlugin(env.ROBOBOY_ROBOT_LIST_FILE),
      roslibGlobalThisPlugin(),
      ...(mode === 'tauri' || mode === 'electron' ? [packagedHtmlCompatibilityPlugin()] : []),
      ...(mode === 'tauri' || mode === 'electron' || enterprise
        ? []
        : [
            VitePWA({
              registerType: 'autoUpdate', // Automatically update service worker
              devOptions: {
                enabled: process.env.VITE_PWA_DEV !== 'false', // Enable PWA in development for testing
              },
              // Use our external manifest file instead of inline configuration
              manifest: false, // Disable inline manifest
              injectRegister: 'auto',
              includeAssets: ['favicon.ico'], // Include any additional assets
              workbox: {
                // Registry and manifest JSON must be available before any lazy
                // panel bundle can be discovered while the PWA is offline.
                globPatterns: ['**/*.{js,css,html,ico,png,svg,json,webmanifest,txt,woff2}'],
                // A precached copy would keep showing the robots of the last build.
                globIgnores: ['**/node_modules/**/*', `**/${ROBOT_LIST_FILE}`],
                // A recording opened or downloaded from the ROS host is a navigation too; it must
                // reach the recorder instead of being answered with the app shell.
                navigateFallbackDenylist: [/^\/recordings\//],
              },
              // The manifest is now defined in the manifest.webmanifest file
            }),
          ]),
    ],
    build: {
      outDir: process.env.ROBOBOY_DIST_DIR || 'dist',
      chunkSizeWarningLimit: 1600,
      rollupOptions: {
        output: {
          // Keep connection/control code together and the workspace below Workbox's
          // per-file precache limit. This stays statically loaded with the workspace.
          onlyExplicitManualChunks: true,
          manualChunks(id) {
            if (id.includes('/src/features/robotControl/')) return 'robot-control';
          },
        },
      },
    },
  };
});
