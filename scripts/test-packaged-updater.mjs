/**
 * Asks a packaged copy of the app whether it offers updates. test-electron-updater.mjs has to assume
 * how Electron names an app and where a package puts it; this one asks the real package.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';

const executable = process.argv[2];
assert.ok(executable, 'Usage: node scripts/test-packaged-updater.mjs <packaged executable>');
const mac = process.platform === 'darwin';
const profile = await mkdtemp(path.join(os.tmpdir(), 'robo-boy-updater-'));
let app;
try {
  app = await _electron.launch({
    executablePath: path.resolve(executable),
    args: [`--user-data-dir=${profile}`, ...(mac ? [] : ['--no-sandbox'])],
    timeout: 60_000,
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => window.roboBoyDesktop);
  assert.deepEqual(
    await page.evaluate(() => window.roboBoyDesktop.updater.target()),
    { shell: 'electron', os: mac ? 'macos' : 'linux', arch: process.arch, package: mac ? 'dmg' : 'deb' },
    'The packaged app does not recognise itself as one that can update.'
  );
  // What a person sees: the version and update line in the connections menu.
  await page.getByRole('button', { name: /^Switch connections/ }).click();
  await page.getByRole('button', { name: /^robo-boy \d/ }).waitFor({ timeout: 30_000 });
  console.log('PASS the packaged app offers updates and shows them in its menu.');
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
