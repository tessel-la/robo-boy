import { normalizeConnectionHost } from './connectionHost';
import type { RuntimeServicePorts } from './runtimeConfig';

/** Served beside the app, so a deployment can change its robots without rebuilding the page. */
export const ROBOT_LIST_FILE = 'robot-list.json';
export const MAX_LISTED_ROBOTS = 64;

/** A robot the deployment offers on the connection screen. Unset ports use the build's defaults. */
export interface ListedRobot extends Partial<RuntimeServicePorts> {
  name: string;
  host: string;
}

const PORT_KEYS = ['rosbridgePort', 'videoStreamPort', 'meshResourcesPort'] as const;
const KEYS: readonly string[] = ['name', 'host', ...PORT_KEYS];

const parseRobot = (value: unknown, position: number): ListedRobot => {
  const fail = (reason: string): never => {
    throw new Error(`Robot ${position} in the robot list ${reason}.`);
  };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('must be an object');
  const entry = value as Record<string, unknown>;
  const unknownKey = Object.keys(entry).find(key => !KEYS.includes(key));
  if (unknownKey) return fail(`has an unknown setting "${unknownKey}"`);

  const name = typeof entry.name === 'string' ? entry.name.trim() : '';
  if (!name || name.length > 100) return fail('needs a name of at most 100 characters');

  // A port or path inside the address would be dropped when connecting, so it is refused here.
  const host = typeof entry.host === 'string' ? entry.host.trim().replace(/^\[|\]$/g, '') : '';
  if (!host || normalizeConnectionHost(host).toLowerCase() !== host.toLowerCase())
    return fail('needs a host name or IP address without a scheme, port or path');

  const robot: ListedRobot = { name, host };
  for (const key of PORT_KEYS) {
    const port = entry[key];
    if (port === undefined) continue;
    if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535)
      return fail(`needs ${key} to be a number from 1 to 65535`);
    robot[key] = String(port);
  }
  return robot;
};

export const parseRobotList = (value: unknown): ListedRobot[] => {
  if (!Array.isArray(value) || value.length > MAX_LISTED_ROBOTS)
    throw new Error(`The robot list must be an array of at most ${MAX_LISTED_ROBOTS} robots.`);
  return value.map((entry, index) => parseRobot(entry, index + 1));
};

/** Without a published list, or offline, there is nothing to offer; only a broken list is an error. */
export const fetchRobotList = async (signal?: AbortSignal): Promise<ListedRobot[]> => {
  const url = new URL(ROBOT_LIST_FILE, new URL(import.meta.env.BASE_URL, window.location.href));
  const response = await fetch(url, { cache: 'no-store', signal }).catch(() => null);
  if (!response || response.status === 404) return [];
  if (!response.ok) throw new Error(`The robot list answered ${response.status}.`);
  return parseRobotList(await response.json());
};
