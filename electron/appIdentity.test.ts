// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { name as packageName } from '../package.json';
import { adoptLegacyData, APP_NAME } from './appIdentity';

const state = vi.hoisted(() => ({ name: '', appData: '', userData: '', ownDirectory: false }));
vi.mock('electron', async () => {
  const { mkdirSync } = await import('node:fs');
  const app = {
    getName: () => state.name,
    commandLine: { hasSwitch: () => state.ownDirectory },
    // As Electron does: asking for userData creates it.
    getPath: (key: string) => {
      if (key === 'appData') return state.appData;
      mkdirSync(state.userData, { recursive: true });
      return state.userData;
    },
    setPath: (_key: string, value: string) => {
      state.userData = value;
    },
  };
  return { app };
});

const file = (directory: string, name: string) => path.join(state.appData, directory, name);
const save = async (directory: string, name: string, text = name) => {
  await mkdir(path.dirname(file(directory, name)), { recursive: true });
  await writeFile(file(directory, name), text);
};

beforeEach(async () => {
  state.appData = await mkdtemp(path.join(os.tmpdir(), 'robo-boy-identity-'));
  state.name = APP_NAME;
  state.userData = path.join(state.appData, APP_NAME);
  state.ownDirectory = false;
});
afterEach(() => rm(state.appData, { recursive: true, force: true }));

describe('app identity', () => {
  it('is the name package.json gives the packaged app', () => {
    expect(packageName).toBe(APP_NAME);
  });

  it('moves data saved under the old name and sets aside what can no longer be decrypted', async () => {
    await save('robot-web-controller', 'Local Storage/layout');
    await save('robot-web-controller', 'assistant/chatgpt/accounts.bin', 'sealed');
    adoptLegacyData();
    expect(await readFile(file(APP_NAME, 'Local Storage/layout'), 'utf8')).toBe('Local Storage/layout');
    expect(existsSync(file(APP_NAME, 'assistant/chatgpt/accounts.bin'))).toBe(false);
    expect(await readFile(file(APP_NAME, 'assistant/chatgpt/accounts.bin.before-rename'), 'utf8')).toBe('sealed');
    expect(existsSync(path.join(state.appData, 'robot-web-controller'))).toBe(false);
  });

  it('never replaces data already saved under the new name', async () => {
    await save('robot-web-controller', 'layout', 'old');
    await save(APP_NAME, 'layout', 'new');
    adoptLegacyData();
    expect(await readFile(file(APP_NAME, 'layout'), 'utf8')).toBe('new');
    expect(await readFile(file('robot-web-controller', 'layout'), 'utf8')).toBe('old');
  });

  it('leaves the old data to a copy that is still running on it', async () => {
    await save('robot-web-controller', 'layout');
    await symlink(`host-${process.pid}`, file('robot-web-controller', 'SingletonLock'));
    adoptLegacyData();
    expect(state.userData).toBe(path.join(state.appData, 'robot-web-controller'));
    expect(existsSync(path.join(state.appData, APP_NAME))).toBe(false);
  });

  it.each([
    ['a company package', 'robo-boy-sunrise', false],
    ['a run with its own data directory', APP_NAME, true],
  ])('leaves the old data alone for %s', async (_label, name, ownDirectory) => {
    state.name = name;
    state.ownDirectory = ownDirectory;
    await save('robot-web-controller', 'layout');
    adoptLegacyData();
    expect(existsSync(file('robot-web-controller', 'layout'))).toBe(true);
  });
});
