/** Company packages must never install stock releases over their compiled login configuration. */
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { signFeed } from './update-feed.mjs';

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

/** Builds the updater as a package for `os` would run it, and returns its IPC handlers. */
async function load({ name, packaged, enterprise, os, arch, execPath, feed = { url: '', key: '' } }) {
  const handlers = new Map();
  globalThis.updaterTestHandlers = handlers;
  // Fixture values are runtime data, never interpolated into the module's JavaScript source.
  globalThis.updaterTestApp = { name, packaged, temp: tmpdir(), version: '1.0.0' };
  const result = await build({
    entryPoints: ['electron/updater.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    define: {
      __ROBOBOY_ENTERPRISE_LOGIN__: JSON.stringify(enterprise),
      __ROBOBOY_UPDATE_FEED__: JSON.stringify(feed.url),
      __ROBOBOY_UPDATE_KEY__: JSON.stringify(feed.key),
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
            getPath: () => globalThis.updaterTestApp.temp,
            getVersion: () => globalThis.updaterTestApp.version,
          };
          export const ipcMain = {handle: (name, handler) => globalThis.updaterTestHandlers.set(name, handler)};
          export const shell = {};
          export const session = {fromPartition: () => ({fetch: (...request) => globalThis.fetch(...request)})};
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
  return handlers;
}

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
  const handlers = await load({ name, packaged, enterprise, os, arch, execPath });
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
// A company package built with its own feed updates from it, whatever it is called, and only from it.
const folder = await mkdtemp(path.join(tmpdir(), 'company-feed-'));
try {
  const { privateKey } = generateKeyPairSync('ed25519');
  const feed = {
    url: 'https://updates.example.internal/robo-boy/latest.json',
    key: Buffer.from(privateKey.export({ format: 'jwk' }).x, 'base64url').toString('base64'),
  };
  const installers = [
    { target: 'electron/linux/deb/x64', file: path.join(folder, 'sunrise-2.0.0-amd64.deb') },
    { target: 'electron/macos/dmg/arm64', file: path.join(folder, 'sunrise-2.0.0-arm64.dmg') },
  ];
  for (const { file } of installers) await writeFile(file, 'installer');
  await signFeed({ key: privateKey, version: '2.0.0', out: folder, installers });
  const served = new Map([
    ...installers.map(({ file }) => [`https://updates.example.internal/robo-boy/${path.basename(file)}`, Buffer.from('installer')]),
    [feed.url, await readFile(path.join(folder, 'latest.json'))],
    [`${feed.url}.sig`, await readFile(path.join(folder, 'latest.json.sig'))],
  ]);
  const { fetch } = globalThis;
  const requested = [];
  globalThis.fetch = async url => {
    requested.push(String(url));
    const response = served.has(String(url)) ? new Response(served.get(String(url))) : new Response(null, { status: 404 });
    return Object.defineProperty(response, 'url', { value: String(url) });
  };
  try {
    for (const [os, execPath, arch, installer] of [
      ['linux', '/opt/Sunrise Robo-Boy/robo-boy-sunrise', 'x64', 'sunrise-2.0.0-amd64.deb'],
      ['darwin', '/Applications/Sunrise Robo-Boy.app/Contents/MacOS/Sunrise Robo-Boy', 'arm64', 'sunrise-2.0.0-arm64.dmg'],
    ]) {
      const handlers = await load({ name: 'Sunrise Robo-Boy', packaged: true, enterprise: true, os, arch, execPath, feed });
      const target = await handlers.get('roboboy:update-target')();
      assert.equal(target?.source, 'feed');
      const latest = await handlers.get('roboboy:update-latest')();
      assert.equal(latest.version, '2.0.0');
      assert.deepEqual(latest.assets.map(asset => asset.name), [installer]);
      assert.ok(latest.assets[0].url.startsWith('https://updates.example.internal/robo-boy/'));
      // Never GitHub, and never an installer the signed feed does not name.
      await handlers.get('roboboy:update-download')({ sender: { send() {} } }, '2.0.0', installer);
      await assert.rejects(handlers.get('roboboy:update-download')({ sender: {} }, '2.0.1', installer), /no longer offers/);
      await assert.rejects(handlers.get('roboboy:update-download')({ sender: {} }, 'robo-boy-v2.0.0', 'Robo-Boy-macos-arm64-electron.dmg'), /no longer offers/);
    }
    assert.ok(requested.every(url => url.startsWith('https://updates.example.internal/')), requested.join(', '));

    // An installer that differs from the one the feed signed is not kept.
    served.set('https://updates.example.internal/robo-boy/sunrise-2.0.0-amd64.deb', Buffer.from('installed'));
    const swapped = await load({ name: 'Sunrise Robo-Boy', packaged: true, enterprise: true, os: 'linux', arch: 'x64', execPath: '/opt/Sunrise Robo-Boy/robo-boy-sunrise', feed });
    await assert.rejects(swapped.get('roboboy:update-download')({ sender: { send() {} } }, '2.0.0', 'sunrise-2.0.0-amd64.deb'), /checksum differs/);

    // A genuinely signed but older release cannot take an install back.
    globalThis.updaterTestApp.version = '2.0.0';
    await assert.rejects(swapped.get('roboboy:update-download')({ sender: { send() {} } }, '2.0.0', 'sunrise-2.0.0-amd64.deb'), /not newer/);

    // A feed that the compiled key did not sign is refused.
    served.set(`${feed.url}.sig`, Buffer.from(`${'A'.repeat(86)}==\n`));
    const handlers = await load({ name: 'Sunrise Robo-Boy', packaged: true, enterprise: true, os: 'linux', arch: 'x64', execPath: '/opt/Sunrise Robo-Boy/robo-boy-sunrise', feed });
    await assert.rejects(handlers.get('roboboy:update-latest')(), /not signed to accept/);
  } finally {
    globalThis.fetch = fetch;
  }
} finally {
  await rm(folder, { recursive: true, force: true });
}

delete globalThis.updaterTestHandlers;
delete globalThis.updaterTestApp;
console.log(
  'PASS company and enterprise apps refuse stock updates and take only their own signed feed; official packages offer the installers a release publishes.'
);
