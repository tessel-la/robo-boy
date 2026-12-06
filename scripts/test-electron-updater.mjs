/** Company packages must never install stock releases over their compiled login configuration. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';

// The official identity comes from the files that package it, so renaming the app cannot silently
// turn its updater off. Electron takes the app's name from package.json, productName first.
const manifest = JSON.parse(await readFile('package.json', 'utf8'));
const builder = await readFile('config/electron-builder.yml', 'utf8');
const setting = pattern => {
  const value = pattern.exec(builder)?.[1];
  assert.ok(value, `config/electron-builder.yml has no ${pattern}`);
  return value;
};
const stock = manifest.productName ?? manifest.name;
const product = setting(/^productName: (.+)$/m);
const mac = `/Applications/${product}.app/Contents/MacOS/${product}`;
const linux = `/opt/${product}/${setting(/^ {2}executableName: (.+)$/m)}`;

// The installer names the release workflow publishes; the page and the shell must both ask for these.
const release = await readFile('.github/workflows/release-please.yml', 'utf8');
const published = [
  ['darwin', 'arm64', 'Robo-Boy-macos-arm64-electron.dmg', 'stable/Robo-Boy-macos-arm64-electron.dmg'],
  ['linux', 'x64', 'Robo-Boy-linux-amd64-electron.deb', 'stable/Robo-Boy-linux-${platform_arch}-electron.deb'],
  ['linux', 'arm64', 'Robo-Boy-linux-arm64-electron.deb', 'stable/Robo-Boy-linux-${platform_arch}-electron.deb'],
];
const page = await build({
  entryPoints: ['src/features/appUpdate/releases.ts'],
  bundle: true,
  format: 'esm',
  write: false,
});
const { installerFor } = await import(
  'data:text/javascript;base64,' + Buffer.from(page.outputFiles[0].text).toString('base64')
);

for (const [name, execPath, enterprise, packaged, enabled, arch = 'arm64'] of [
  [stock, mac, false, true, true],
  [stock, linux, false, true, true],
  [stock, linux, false, true, true, 'x64'],
  [stock, mac, true, true, false],
  [stock, mac, false, false, false],
  // Company packages rename the app, the executable or both.
  ['robo-boy-sunrise', '/Applications/Sunrise Robo-Boy.app/Contents/MacOS/Sunrise Robo-Boy', false, true, false],
  ['Sunrise Robo-Boy', mac, false, true, false],
  [stock, '/Applications/Sunrise Robo-Boy.app/Contents/MacOS/Sunrise Robo-Boy', false, true, false],
  [stock, '/opt/Sunrise Robo-Boy/robo-boy-sunrise', false, true, false],
  ['</script><script>globalThis.updaterTestInjected = true</script>', mac, false, true, false],
  ['"; globalThis.updaterTestInjected = true; //', mac, false, true, false],
  ['Company\u2028Name\u2029', mac, false, true, false],
]) {
  const os = execPath.startsWith('/opt/') ? 'linux' : 'darwin';
  const handlers = new Map();
  globalThis.updaterTestHandlers = handlers;
  // Fixture values are runtime data, never interpolated into the module's JavaScript source.
  globalThis.updaterTestApp = { name, packaged };
  const result = await build({
    entryPoints: ['electron/updater.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    define: {
      __ROBOBOY_ENTERPRISE_LOGIN__: JSON.stringify(enterprise),
      'process.platform': JSON.stringify(os),
      'process.arch': JSON.stringify(arch),
      'process.execPath': JSON.stringify(execPath),
    },
    plugins: [
      {
        name: 'electron-test',
        setup(builder) {
          // Stands in for dpkg-query: the Linux copy came from its package.
          builder.onResolve({ filter: /^node:child_process$/ }, () => ({ path: 'child_process', namespace: 'test' }));
          builder.onLoad({ filter: /^child_process$/, namespace: 'test' }, () => ({
            contents: `
          export const execFile = (command, args, options, done) => done(null);
          export const spawn = () => {};
        `,
          }));
          builder.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'test' }));
          builder.onLoad({ filter: /^electron$/, namespace: 'test' }, () => ({
            contents: `
          export const app = {
            get isPackaged() { return globalThis.updaterTestApp.packaged; },
            getName: () => globalThis.updaterTestApp.name,
          };
          export const ipcMain = {handle: (name, handler) => globalThis.updaterTestHandlers.set(name, handler)};
          export const shell = {};
        `,
          }));
        },
      },
    ],
  });
  const module = await import(
    'data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64')
  );
  module.registerUpdater();
  const target = await handlers.get('roboboy:update-target')();
  assert.deepEqual(
    target,
    enabled
      ? { shell: 'electron', os: os === 'linux' ? 'linux' : 'macos', arch, package: os === 'linux' ? 'deb' : 'dmg' }
      : null
  );
  if (enabled) {
    const [, , installer, step] = published.find(([system, cpu]) => system === os && cpu === arch);
    assert.ok(release.includes(step), `release-please.yml no longer publishes ${step}`);
    assert.equal(installerFor({ assets: [{ name: installer, sha256: '0'.repeat(64) }] }, target)?.name, installer);
    // GitHub is unreachable here, so getting as far as asking it means the shell accepts the name.
    const { fetch } = globalThis;
    globalThis.fetch = async () => new Response(null, { status: 404 });
    try {
      await assert.rejects(
        handlers.get('roboboy:update-download')({ sender: {} }, 'robo-boy-v1.0.0', installer),
        /did not describe release/
      );
    } finally {
      globalThis.fetch = fetch;
    }
  }
  if (!enabled) {
    await assert.rejects(
      handlers.get('roboboy:update-download')({ sender: {} }, 'robo-boy-v1.0.0', 'Robo-Boy-macos-arm64-electron.dmg'),
      /application administrator/
    );
  }
  assert.equal(globalThis.updaterTestInjected, undefined);
}
delete globalThis.updaterTestHandlers;
delete globalThis.updaterTestApp;
console.log(
  'PASS company and enterprise apps refuse stock updates; official packages offer the installers a release publishes.'
);
