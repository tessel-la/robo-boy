/**
 * Starts a packaged copy of the app over data saved under its old name, and asks whether it offers
 * updates. The other tests have to assume how Electron names an app, where a package puts it and when
 * it creates the data directory; this one asks the real package. Its home is a temporary directory.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';

const executable = process.argv[2];
assert.ok(executable, 'Usage: node scripts/test-packaged-updater.mjs <packaged executable>');
const mac = process.platform === 'darwin';
const home = await mkdtemp(path.join(os.tmpdir(), 'robo-boy-packaged-'));
const appData = path.join(home, ...(mac ? ['Library', 'Application Support'] : ['.config']));
const legacy = path.join(appData, 'robot-web-controller');
await mkdir(legacy, { recursive: true });
await writeFile(path.join(legacy, 'saved-before-rename'), '');
let app;
try {
  app = await _electron.launch({
    executablePath: path.resolve(executable),
    args: mac ? [] : ['--no-sandbox'],
    env: { ...process.env, HOME: home, CFFIXED_USER_HOME: home, XDG_CONFIG_HOME: appData },
    timeout: 60_000,
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => window.roboBoyDesktop);
  assert.deepEqual(
    await page.evaluate(() => window.roboBoyDesktop.updater.target()),
    { shell: 'electron', os: mac ? 'macos' : 'linux', arch: process.arch, package: mac ? 'dmg' : 'deb' },
    'The packaged app does not recognise itself as one that can update.'
  );
  assert.ok(
    existsSync(path.join(appData, 'robo-boy', 'saved-before-rename')) && !existsSync(legacy),
    'Data saved under the old app name was not moved to the new one.'
  );
  // What a person sees: the version and update line in the connections menu.
  await page.getByRole('button', { name: /^Switch connections/ }).click();
  await page.getByRole('button', { name: /^robo-boy \d/ }).waitFor({ timeout: 30_000 });
  console.log('PASS the packaged app keeps data from its old name and offers updates in its menu.');
} finally {
  await app?.close();
  await rm(home, { recursive: true, force: true });
}
