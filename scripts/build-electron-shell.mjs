#!/usr/bin/env node
/**
 * Compiles the Electron shell's own sources.
 *
 * The main process and the preload script are the only parts of Robo-Boy that run outside a
 * browser, so they are built apart from the renderer: esbuild is already present as a Vite
 * dependency, and the shell is two files with no bundling to speak of.
 *
 * The preload script is emitted as CommonJS with a `.cjs` extension. Electron loads preload
 * scripts as CommonJS whatever the package type says, and the app declares `"type": "module"`.
 */
import { build } from 'esbuild';
import { loadEnv } from 'vite';
import { enabled } from '../infra/enterprise/config.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import { createThirdPartyNotices } from './third-party-notices.mjs';
import { updateFeedSettings } from './update-feed.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(projectRoot, 'dist-electron', 'shell');
const environment = { ...loadEnv('electron', projectRoot, ''), ...process.env };
// A company's own update feed and the key its manifests are signed with; empty for the stock app.
const feed = updateFeedSettings(environment);

// Electron ships its own Node; bundling either would produce a second copy that cannot talk to
// the running process.
const external = ['electron'];

await mkdir(outDir, { recursive: true });

const main = await build({
  entryPoints: [path.join(projectRoot, 'electron', 'main.ts')],
  outfile: path.join(outDir, 'main.js'),
  bundle: true,
  metafile: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  // Native inference dependencies contain CommonJS modules. In an ESM bundle their
  // built-in imports need Node's actual loader, not esbuild's unsupported-require shim.
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  external,
  define: {
    __ROBOBOY_ENTERPRISE_LOGIN__: JSON.stringify(enabled(environment.VITE_ENTERPRISE_LOGIN)),
    // The system browser may only open this build's own gateway, matching the renderer's origin.
    __ROBOBOY_ENTERPRISE_ORIGIN__: JSON.stringify(
      environment.VITE_ENTERPRISE_SERVER_URL ? new URL(environment.VITE_ENTERPRISE_SERVER_URL).origin : ''
    ),
    __ROBOBOY_UPDATE_FEED__: JSON.stringify(feed.url),
    __ROBOBOY_UPDATE_KEY__: JSON.stringify(feed.key),
  },
  sourcemap: true,
});

await build({
  entryPoints: [path.join(projectRoot, 'electron', 'preload.ts')],
  outfile: path.join(outDir, 'preload.cjs'),
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  external,
  sourcemap: true,
});

console.log(`[electron-shell] wrote ${path.relative(projectRoot, outDir)}/{main.js,preload.cjs}`);

await writeFile(path.join(outDir, 'licenses.txt'), await createThirdPartyNotices(Object.keys(main.metafile.inputs)));
