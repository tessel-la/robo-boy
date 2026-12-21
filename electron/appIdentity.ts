import { app } from 'electron';
import { existsSync, readlinkSync, renameSync } from 'node:fs';
import path from 'node:path';

/** What Electron reports for the official package: package.json's name. Company packages set their own. */
export const APP_NAME = 'robo-boy';
/** The official package's name before it was called after the product. */
const LEGACY_NAME = 'robot-web-controller';
/**
 * Saved sign-ins encrypted with a key the OS keeps under the app's name, so unreadable after the
 * rename. Left in place, each would fail every read and block signing in again.
 */
const UNREADABLE = ['assistant/chatgpt/accounts.bin', 'assistant/api-keys/api-keys.bin'];

/** Whether a copy of the app is running on this data directory (its lock names the process). */
const inUse = (directory: string) => {
  try {
    const pid = Number(readlinkSync(path.join(directory, 'SingletonLock')).split('-').pop());
    return pid > 0 && process.kill(pid, 0);
  } catch {
    return false;
  }
};

/**
 * Moves the data saved under the old name, once, so layouts and connections survive the rename.
 * Must run before anything asks Electron for the userData path or takes the single-instance lock:
 * either one creates the new directory.
 */
export function adoptLegacyData(): void {
  const appData = app.getPath('appData');
  const current = path.join(appData, APP_NAME);
  const legacy = path.join(appData, LEGACY_NAME);
  // A company package, a development shell or a --user-data-dir run keeps its own directory.
  if (app.getName() !== APP_NAME || app.commandLine.hasSwitch('user-data-dir')) return;
  if (existsSync(current) || !existsSync(legacy)) return;
  try {
    // The old version is still open: share its directory, so the lock hands over to it.
    if (inUse(legacy)) throw new Error('in use');
    renameSync(legacy, current);
  } catch {
    app.setPath('userData', legacy);
    return;
  }
  for (const file of UNREADABLE) {
    const record = path.join(current, file);
    try {
      if (existsSync(record)) renameSync(record, `${record}.before-rename`);
    } catch {
      // The sign-in then reports that it cannot be unlocked; the rest of the data is already across.
    }
  }
}
