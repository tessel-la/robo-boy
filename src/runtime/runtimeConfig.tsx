import { isDesktopRuntime } from './platform';
import React, { createContext, useContext, useMemo } from 'react';
import { parseEmbedPorts } from './embedTarget';
import type { ConnectionParams } from './connections';
import { normalizeConnectionHost } from './connectionHost';
import {
  enterpriseRobot,
  enterpriseRobotsOnly,
  hasEnterpriseRobots,
  usesEnterpriseRobot,
} from '../features/enterprise/session';
import { enterpriseOrigin } from '../features/enterprise/config';

export interface RuntimeEndpoints {
  rosbridgeUrl: string;
  videoStreamBaseUrl: string;
  meshResourcesBaseUrl: string;
  /** The ROS host's recordings, served read-only by its recorder (a listing and the MCAP files). */
  recordingsBaseUrl: string;
  ollamaBaseUrl: string;
  /**
   * The WebRTC stream gateway, named directly rather than worked out from the video server.
   *
   * It is a deployment of its own: it may run beside Robo-Boy, inside a simulator, or not at all,
   * and a ROS stack with nothing else running is a perfectly good reason to want it. Everything
   * that reaches it reads these, so where it lives is decided once, here.
   */
  webrtcWhepBaseUrl: string;
  webrtcDiscoveryUrl: string;
  /**
   * The same stream over HLS, for webviews that cannot speak WebRTC at all. Empty where the
   * gateway is not addressable directly, which is every browser behind the proxy -- and no loss,
   * since a browser has WebRTC and never needs the fallback.
   */
  webrtcHlsBaseUrl: string;
  /**
   * The robot's own Robo-Boy proxy, which publishes its loopback ports at `/<port>/` for panels
   * that frame them. Empty in a browser: the page is served by that proxy, so the same-origin path
   * already reaches it. See `embedTarget.ts` for how the desktop shell uses it.
   */
  embedBaseUrl: string;
  /**
   * Desktop only: ports whose `/<port>/` frames go straight to `http://<robot>:<port>/` instead of
   * through the robot's proxy, for robots that run no proxy. Every other port is then refused.
   */
  embedDirectPorts?: number[];
  mode: 'web' | 'desktop';
  host: string;
}

export interface RuntimePortConfig {
  rosbridgePort: string;
  videoStreamPort: string;
  meshResourcesPort: string;
  recordingsPort: string;
  ollamaPort: string;
  webrtcPort: string;
  webrtcDiscoveryPort: string;
  webrtcHlsPort: string;
  embedProxyPort: string;
  embedDirectPorts?: number[];
  webBackendMode: 'auto' | 'proxy' | 'direct';
}

export type RuntimeServicePorts = Pick<RuntimePortConfig, 'rosbridgePort' | 'videoStreamPort' | 'meshResourcesPort'>;

type BrowserLocation = Pick<Location, 'protocol' | 'hostname'> & Partial<Pick<Location, 'host'>>;

export const normalizeRuntimePort = (value: string | number | undefined, fallback: string): string => {
  if (!value) return fallback;

  const cleanedValue = String(value).trim().replace(/[,\s]/g, '');
  if (!/^\d+$/.test(cleanedValue)) return fallback;

  const port = Number.parseInt(cleanedValue, 10);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? String(port) : fallback;
};

const readWebBackendMode = (value: string | undefined): RuntimePortConfig['webBackendMode'] => {
  return value === 'proxy' || value === 'direct' ? value : 'auto';
};

export const getRuntimePortConfig = (): RuntimePortConfig => ({
  rosbridgePort: normalizeRuntimePort(import.meta.env.VITE_ROSBRIDGE_PORT, '9090'),
  videoStreamPort: normalizeRuntimePort(import.meta.env.VITE_VIDEO_STREAM_PORT, '8080'),
  meshResourcesPort: normalizeRuntimePort(import.meta.env.VITE_MESH_RESOURCES_PORT, '8000'),
  recordingsPort: normalizeRuntimePort(import.meta.env.VITE_RECORDINGS_PORT, '9091'),
  ollamaPort: normalizeRuntimePort(import.meta.env.VITE_OLLAMA_PORT, '11434'),
  // MediaMTX serves WHEP and its read-only path list on separate ports, so a gateway that is not
  // the stock one can be reached without either of them being written into a caller.
  webrtcPort: normalizeRuntimePort(import.meta.env.VITE_WEBRTC_PORT, '8889'),
  webrtcDiscoveryPort: normalizeRuntimePort(import.meta.env.VITE_WEBRTC_DISCOVERY_PORT, '9997'),
  webrtcHlsPort: normalizeRuntimePort(import.meta.env.VITE_WEBRTC_HLS_PORT, '8888'),
  // The robot's Robo-Boy deployment, whose HTTPS listener carries the embed route.
  embedProxyPort: normalizeRuntimePort(import.meta.env.VITE_EMBED_PROXY_PORT, '443'),
  // Robots without that deployment: these ports are framed from the robot directly.
  embedDirectPorts: parseEmbedPorts(import.meta.env.VITE_EMBED_DIRECT_PORTS),
  webBackendMode: readWebBackendMode(import.meta.env.VITE_WEB_BACKEND_MODE),
});

export const normalizeRuntimeServicePorts = (
  ports: Partial<RuntimeServicePorts> | undefined,
  fallbacks: RuntimeServicePorts
): RuntimeServicePorts => ({
  rosbridgePort: normalizeRuntimePort(ports?.rosbridgePort, fallbacks.rosbridgePort),
  videoStreamPort: normalizeRuntimePort(ports?.videoStreamPort, fallbacks.videoStreamPort),
  meshResourcesPort: normalizeRuntimePort(ports?.meshResourcesPort, fallbacks.meshResourcesPort),
});

const getBrowserLocation = (): BrowserLocation => {
  if (typeof window === 'undefined') {
    return { protocol: 'http:', hostname: 'localhost', host: 'localhost' };
  }
  return window.location;
};

/**
 * Whether the app is running inside a packaged desktop shell rather than a browser tab.
 *
 * Either shell counts. Tauri announces itself on the window object; Electron is known by the
 * bridge its preload script exposes. What follows from it is the same for both: the app reaches
 * the robot's services directly instead of through a reverse proxy, and it owns its window frame.
 */
export { isDesktopRuntime } from './platform';

/** The facts about the device that separate a phone or tablet from a desktop window. */
export interface BrowserPlatform {
  userAgent: string;
  maxTouchPoints: number;
}

const getBrowserPlatform = (): BrowserPlatform =>
  typeof navigator === 'undefined'
    ? { userAgent: '', maxTouchPoints: 0 }
    : { userAgent: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints };

/**
 * Whether the app is drawn on a touch device rather than in a desktop window.
 *
 * iPadOS gives full-screen web views a Mac user agent, so a Mac claim only holds where the screen
 * also cannot be touched.
 */
export const isMobilePlatform = (platform: BrowserPlatform = getBrowserPlatform()): boolean => {
  const { userAgent, maxTouchPoints } = platform;
  return /iPhone|iPad|iPod|Android/i.test(userAgent) || (/Macintosh/i.test(userAgent) && maxTouchPoints > 1);
};

/**
 * Whether the app has to draw the window frame itself.
 *
 * The desktop window is undecorated, so its title bar and resize edges are the app's to draw. A
 * phone has no window controls at all: the system draws its own bars around the app, and there is
 * nothing there to minimise, maximise or close.
 */
export const drawsOwnWindowChrome = (): boolean => isDesktopRuntime() && !isMobilePlatform();

const formatUrlHost = (host: string): string => (host.includes(':') ? `[${host}]` : host);

const isSameHost = (configuredHost: string, location: BrowserLocation): boolean => {
  return (
    normalizeConnectionHost(configuredHost, 'localhost').toLowerCase() ===
    normalizeConnectionHost(location.hostname, 'localhost').toLowerCase()
  );
};

const resolveDirectEndpoints = (
  host: string,
  ports: RuntimePortConfig,
  mode: RuntimeEndpoints['mode'],
  location?: BrowserLocation
): RuntimeEndpoints => {
  const urlHost = formatUrlHost(host);
  const secureWebPage = mode === 'web' && location?.protocol === 'https:';
  const websocketScheme = secureWebPage ? 'wss' : 'ws';
  const httpScheme = secureWebPage ? 'https' : 'http';

  return {
    rosbridgeUrl: `${websocketScheme}://${urlHost}:${ports.rosbridgePort}`,
    videoStreamBaseUrl: `${httpScheme}://${urlHost}:${ports.videoStreamPort}`,
    meshResourcesBaseUrl: `${httpScheme}://${urlHost}:${ports.meshResourcesPort}`,
    recordingsBaseUrl: `${httpScheme}://${urlHost}:${ports.recordingsPort}`,
    ollamaBaseUrl: `${httpScheme}://${urlHost}:${ports.ollamaPort}`,
    webrtcWhepBaseUrl: `${httpScheme}://${urlHost}:${ports.webrtcPort}/`,
    webrtcDiscoveryUrl: `${httpScheme}://${urlHost}:${ports.webrtcDiscoveryPort}/v3/paths/list`,
    webrtcHlsBaseUrl: `${httpScheme}://${urlHost}:${ports.webrtcHlsPort}/`,
    // A browser frames the embed route beside its own page, whichever backend it talks to.
    embedBaseUrl:
      mode === 'desktop' ? `https://${urlHost}${ports.embedProxyPort === '443' ? '' : `:${ports.embedProxyPort}`}` : '',
    embedDirectPorts: mode === 'desktop' ? (ports.embedDirectPorts ?? []) : [],
    mode,
    host,
  };
};

export function resolveRuntimeEndpoints(
  params?: ConnectionParams | null,
  desktop = isDesktopRuntime(),
  location = getBrowserLocation(),
  ports = getRuntimePortConfig()
): RuntimeEndpoints {
  if (usesEnterpriseRobot(params?.enterpriseRobotId)) {
    const robot = enterpriseRobot(params?.enterpriseRobotId);
    const origin = enterpriseOrigin() + (robot ? `/robots/${robot.id}` : '');
    return {
      rosbridgeUrl: origin.replace(/^http/, 'ws') + '/websocket',
      videoStreamBaseUrl: origin + '/video_stream',
      meshResourcesBaseUrl: origin + '/mesh_resources',
      recordingsBaseUrl: origin + '/recordings',
      ollamaBaseUrl: origin + '/ollama',
      webrtcWhepBaseUrl: origin + '/webrtc/',
      webrtcDiscoveryUrl: origin + '/webrtc/_discovery/paths',
      webrtcHlsBaseUrl: '',
      embedBaseUrl: origin,
      embedDirectPorts: [],
      mode: desktop ? 'desktop' : 'web',
      host: new URL(enterpriseOrigin()).hostname,
    };
  }
  const configuredHost = params?.ros2Option === 'ip' ? String(params.ros2Value) : '';
  const host = normalizeConnectionHost(configuredHost, 'localhost');
  const selectedPorts = normalizeRuntimeServicePorts(params ?? undefined, ports);
  const connectionPorts = {
    ...ports,
    ...selectedPorts,
  };

  if (!desktop) {
    const shouldUseDirectBackend =
      params?.ros2Option === 'ip' &&
      connectionPorts.webBackendMode !== 'proxy' &&
      (connectionPorts.webBackendMode === 'direct' || !isSameHost(configuredHost, location));

    if (shouldUseDirectBackend) {
      return resolveDirectEndpoints(host, connectionPorts, 'web', location);
    }

    const authority = location.host || location.hostname;
    const websocketScheme = location.protocol === 'https:' ? 'wss' : 'ws';
    return {
      rosbridgeUrl: `${websocketScheme}://${authority}/websocket`,
      videoStreamBaseUrl: '/video_stream',
      meshResourcesBaseUrl: '/mesh_resources',
      recordingsBaseUrl: '/recordings',
      ollamaBaseUrl: '/ollama',
      // Same-origin, because a browser on an HTTPS page cannot reach the gateway's own ports.
      webrtcWhepBaseUrl: '/webrtc/',
      webrtcDiscoveryUrl: '/webrtc/_discovery/paths',
      // No proxy route: the fallback exists for webviews without WebRTC, and every browser that
      // reaches this branch has it. Nothing is published that nothing would use.
      webrtcHlsBaseUrl: '',
      embedBaseUrl: '',
      embedDirectPorts: [],
      mode: 'web',
      host: location.hostname,
    };
  }

  return resolveDirectEndpoints(host, connectionPorts, 'desktop');
}

const RuntimeConfigContext = createContext<RuntimeEndpoints>(resolveRuntimeEndpoints());

export function RuntimeConfigProvider({
  connectionParams,
  children,
}: {
  connectionParams: ConnectionParams | null;
  children: React.ReactNode;
}) {
  const endpoints = useMemo(() => resolveRuntimeEndpoints(connectionParams), [connectionParams]);
  return <RuntimeConfigContext.Provider value={endpoints}>{children}</RuntimeConfigContext.Provider>;
}

export const useRuntimeConfig = (): RuntimeEndpoints => useContext(RuntimeConfigContext);

/**
 * The host to offer before anyone has picked one.
 *
 * A browser has an obvious answer: the page was served from somewhere, and the robot services sit
 * beside it. The packaged app was served from nowhere, and its ROS stack is as likely to be on a
 * robot across the room as on the machine it is running on -- so it has no answer, and says so
 * rather than naming localhost and offering to connect somewhere nobody asked for.
 */
export const getDefaultConnectionHost = (): string => {
  if (hasEnterpriseRobots()) return new URL(enterpriseOrigin()).hostname;
  return isDesktopRuntime() ? '' : getBrowserLocation().hostname;
};

/** Registry robots are all reached through the company origin's one port. */
export const getEnterpriseServicePorts = (): RuntimeServicePorts => {
  const origin = new URL(enterpriseOrigin());
  const port = origin.port || (origin.protocol === 'https:' ? '443' : '80');
  return { rosbridgePort: port, videoStreamPort: port, meshResourcesPort: port };
};

export const getDefaultServicePorts = (): RuntimeServicePorts => {
  if (enterpriseRobotsOnly()) return getEnterpriseServicePorts();
  const ports = getRuntimePortConfig();
  return {
    rosbridgePort: ports.rosbridgePort,
    videoStreamPort: ports.videoStreamPort,
    meshResourcesPort: ports.meshResourcesPort,
  };
};
