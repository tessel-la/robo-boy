import { contextBridge, ipcRenderer } from 'electron';
import type { AssistantSubscriptionBridge } from '../src/runtime/assistantSubscription';

/**
 * The only channel between the renderer and the desktop shell.
 *
 * The renderer runs with context isolation and no Node integration, so a panel -- which is third
 * party code the operator installed -- cannot reach the file system or spawn anything even if it
 * escapes the app's own guards. What it can reach is named here, and nothing else crosses.
 */

/** A fetched panel asset, in the only shape the context bridge can carry. */
interface PanelFetchReply {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: ArrayBuffer;
}

/** Matches `UpdateTarget` in src/features/appUpdate/releases.ts. */
interface UpdateTarget {
  shell: 'electron';
  os: 'linux' | 'macos';
  arch: 'x64' | 'arm64';
  package: 'deb' | 'dmg';
  source?: 'feed';
}

/** Matches `ResizeDirection` in src/runtime/desktopWindow.ts, which names the edges as Tauri does. */
type ResizeDirection = 'North' | 'South' | 'East' | 'West' | 'NorthEast' | 'NorthWest' | 'SouthEast' | 'SouthWest';

/**
 * Whether the system draws the window buttons. On a Mac the shell keeps the native close, minimise
 * and zoom buttons (see `windowFrame` in main.ts), so the title bar leaves room for them instead of
 * drawing its own.
 */
const nativeWindowControls = process.platform === 'darwin';

const desktopBridge = {
  shell: 'electron' as const,
  getUsername: () => ipcRenderer.invoke('roboboy:session-username') as Promise<string | undefined>,
  openEnterpriseLogin: (url: string) => ipcRenderer.invoke('roboboy:enterprise-login', url) as Promise<void>,
  robotResourceProtocol: true,
  nativeWindowControls,

  assistant: {
    sendApi: (id, request) => ipcRenderer.invoke('roboboy:assistant-api-send', id, request),
    setBackgroundActive: enabled => ipcRenderer.invoke('roboboy:agent-background', enabled),
    notify: (title, body) => ipcRenderer.invoke('roboboy:agent-notification', title, body),
    onStopMonitors: listener => { const handler = () => listener(); ipcRenderer.on('roboboy:agent-stop-monitors', handler); return () => ipcRenderer.removeListener('roboboy:agent-stop-monitors', handler); },
    getApiKey: provider => ipcRenderer.invoke('roboboy:assistant-api-key', provider),
    setApiKey: (provider, key, policy) => ipcRenderer.invoke('roboboy:assistant-save-api-key', provider, key, policy),
    getApiKeyStorage: provider => ipcRenderer.invoke('roboboy:assistant-api-key-storage', provider),
    getState: provider => ipcRenderer.invoke('roboboy:assistant-state', provider),
    signIn: (provider, accountId) => ipcRenderer.invoke('roboboy:assistant-sign-in', provider, accountId),
    cancelSignIn: provider => ipcRenderer.invoke('roboboy:assistant-cancel-sign-in', provider),
    selectAccount: (provider, accountId) => ipcRenderer.invoke('roboboy:assistant-select-account', provider, accountId),
    signOut: provider => ipcRenderer.invoke('roboboy:assistant-sign-out', provider),
    manageUsage: provider => ipcRenderer.invoke('roboboy:assistant-usage', provider),
    send: (id, request) => ipcRenderer.invoke('roboboy:assistant-send', id, request),
    cancel: id => ipcRenderer.invoke('roboboy:assistant-cancel', id),
    onThinking: (id, handler) => {
      const listener = (_event: unknown, requestId: string, text: unknown) => {
        if (requestId === id && typeof text === 'string') handler(text);
      };
      ipcRenderer.on('roboboy:assistant-thinking', listener);
      return () => ipcRenderer.removeListener('roboboy:assistant-thinking', listener);
    },
    onToken: (id, handler) => {
      const listener = (_event: unknown, requestId: string, text: unknown) => {
        if (requestId === id && typeof text === 'string') handler(text);
      };
      ipcRenderer.on('roboboy:assistant-token', listener);
      return () => ipcRenderer.removeListener('roboboy:assistant-token', listener);
    },
    onToolCall: (id, handler) => {
      // Tool replies and usage are scoped to one originating inference request.
      let active = true;
      const listener = async (_event: unknown, requestId: string, callId: string, name: string, input: unknown) => {
        if (!active || requestId !== id) return;
        let result;
        try { result = await handler(name, input, callId); }
        catch (cause) { result = { ok: false, error: cause instanceof Error ? cause.message : 'Host tool failed.' }; }
        if (active) await ipcRenderer.invoke('roboboy:assistant-tool-result', id, callId, result).catch(() => {});
      };
      ipcRenderer.on('roboboy:assistant-tool', listener);
      return () => { active = false; ipcRenderer.removeListener('roboboy:assistant-tool', listener); };
    },
    onUsage: (id, handler) => {
      const listener = (_event: unknown, requestId: string, usage: { inputTokens?: unknown; outputTokens?: unknown }) => {
        if (requestId === id && usage && typeof usage.inputTokens === 'number' && typeof usage.outputTokens === 'number' && Number.isFinite(usage.inputTokens) && Number.isFinite(usage.outputTokens) && usage.inputTokens >= 0 && usage.outputTokens >= 0) handler({ inputTokens: usage.inputTokens, outputTokens: usage.outputTokens });
      };
      ipcRenderer.on('roboboy:assistant-usage-event', listener);
      return () => ipcRenderer.removeListener('roboboy:assistant-usage-event', listener);
    },
  } satisfies AssistantSubscriptionBridge,

  window: {
    minimize: () => ipcRenderer.invoke('roboboy:window-minimize') as Promise<void>,
    toggleMaximize: () => ipcRenderer.invoke('roboboy:window-toggle-maximize') as Promise<void>,
    close: () => ipcRenderer.invoke('roboboy:window-close') as Promise<void>,
    isMaximized: () => ipcRenderer.invoke('roboboy:window-is-maximized') as Promise<boolean>,

    /**
     * Reports window size changes, returning the function that stops reporting them.
     *
     * Maximising is not always the app's own doing -- a keyboard shortcut or a tiling gesture has
     * to reach the title bar's button too -- so the shell forwards every resize.
     */
    onResized: (handler: () => void): Promise<() => void> => {
      const listener = () => handler();
      ipcRenderer.on('roboboy:window-resized', listener);
      return Promise.resolve(() => ipcRenderer.removeListener('roboboy:window-resized', listener));
    },

    /**
     * Chromium resizes a frameless window from CSS, not from the renderer, so the edges the app
     * draws are declared with `-webkit-app-region` and this call has nothing left to do. It exists
     * so the title bar can drive either shell through one interface.
     */
    startResizeDragging: (_direction: ResizeDirection): Promise<void> => Promise.resolve(),
  },

  /**
   * Fetches a panel release in the main process, where the renderer's CORS rules do not apply.
   *
   * Only the hosts the main process lists are reachable. This changes how the bytes arrive and
   * nothing else: the caller still checks them against the origins the source allows and against
   * the SHA-256 published in the inventory entry and the manifest.
   *
   * The reply is a plain record rather than a Response. Only structured-cloneable values cross the
   * context bridge, and a Response sent through it arrives as an object with none of its own
   * accessors -- reading `status` off one gives undefined rather than failing outright, so the
   * caller rebuilds the Response in its own world instead.
   */
  fetchPanelAsset: (url: string, init?: { method?: string }): Promise<PanelFetchReply> =>
    ipcRenderer.invoke('roboboy:panel-fetch', url, init) as Promise<PanelFetchReply>,

  /**
   * Names the robot proxy behind a connection's embed host, so the shell can forward that host's
   * `/<port>/` frames to it, or straight to the robot for `directPorts`. Only a robot the app
   * itself registers is ever reached.
   */
  registerEmbedTarget: (baseUrl: string, directPorts: number[] = []): void =>
    ipcRenderer.send('roboboy:embed-register', baseUrl, directPorts),

  /**
   * Updates. The page names a release and an installer; the main process looks them up, downloads
   * and checks them itself, and installs only the file it checked.
   */
  updater: {
    target: () => ipcRenderer.invoke('roboboy:update-target') as Promise<UpdateTarget | null>,
    // The page types the release it gets: AppRelease in src/features/appUpdate/releases.ts.
    latest: () => ipcRenderer.invoke('roboboy:update-latest') as Promise<unknown>,
    download: async (
      asset: { tag: string; name: string },
      onProgress: (received: number, total: number) => void
    ): Promise<void> => {
      const listener = (_event: unknown, received: number, total: number) => onProgress(received, total);
      ipcRenderer.on('roboboy:update-progress', listener);
      try {
        await ipcRenderer.invoke('roboboy:update-download', asset.tag, asset.name);
      } finally {
        ipcRenderer.removeListener('roboboy:update-progress', listener);
      }
    },
    cancel: () => ipcRenderer.invoke('roboboy:update-cancel') as Promise<void>,
    install: () => ipcRenderer.invoke('roboboy:update-install') as Promise<void>,
    openInstaller: () => ipcRenderer.invoke('roboboy:update-open-installer') as Promise<void>,
    openReleasePage: (tag: string) => ipcRenderer.invoke('roboboy:update-open-release', tag) as Promise<void>,
  },
};

export type RoboBoyDesktopBridge = typeof desktopBridge;

contextBridge.exposeInMainWorld('roboBoyDesktop', desktopBridge);
