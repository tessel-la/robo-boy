import TimeSeriesPanel from '../features/timeSeries/TimeSeriesPanel';
import { flushSync } from 'react-dom';
import DataExplorerPanel, { type ExplorerOpenRequest } from '../features/dataExplorer/DataExplorerPanel';
import { cameraValuesFor, explorerValuesFor, recordValuesFor, timeSeriesValuesFor, visualizationStateFor } from '../features/dataExplorer/openTarget';
import RecordReplayPanel from '../features/recordReplay/RecordReplayPanel';
import { ReplaySession } from '../features/recordReplay/ReplaySession';
import RecordedCameraView from '../features/recordReplay/RecordedCameraView';
import React, { useState, useEffect, useRef, useMemo, useCallback, useSyncExternalStore, lazy, Suspense } from 'react';
import { FiActivity, FiDisc, FiSearch, FiSettings, FiX } from 'react-icons/fi';
import { RobotControl } from '../features/robotControl/RobotControl';
import ConnectionTabs, { type ConnectionTabsProps } from './ConnectionTabs';
import { describeConnectionTarget, type ConnectionParams, type ConnectionStatus } from '../runtime/connections';
import {
  getConnectionStorageKey,
  readConnectionStorage,
  removeConnectionStorage,
  writeConnectionStorage,
} from '../runtime/connectionStorage';
import { useRos } from '../hooks/useRos'; // Import the hook
import {
  getVisualizationStateForKey,
  saveVisualizationStateForKey,
  DEFAULT_VISUALIZATION_STATE,
  type VisualizationPanelState,
} from '../utils/visualizationState';
import { useResizablePanels } from '../hooks/useResizablePanels'; // Import the resizable panels hook
import './MainControlView.css';
// Import placeholder components (we'll create these next)
import CameraView from './CameraView'; // Import the new CameraView
import FirstPanelFlight, { type FlightRect } from './FirstPanelFlight';
import WorkspaceOpening, { WORKSPACE_OPENING_EXIT_MS, type WorkspaceOpeningStage } from './WorkspaceOpening';
import VisualizationPanel from './VisualizationPanel'; // Import the new VisualizationPanel
import CustomGamepadWrapper from './gamepads/custom/CustomGamepadWrapper'; // Import the custom gamepad wrapper
import { generateUniqueId } from '../utils/helpers'; // Assuming a helper exists
import ControlPanelTabs from './ControlPanelTabs'; // Import the new tabs component
import AddPanelMenu from './AddPanelMenu'; // Import the AddPanelMenu component
import { GamepadType } from './gamepads/GamepadInterface';
import GamepadEditor from '../features/customGamepad/components/GamepadEditor';
import { CustomGamepadLayout } from '../features/customGamepad/types';
import {
  cloneGamepadTemplate,
  deleteCustomGamepad,
  downloadGamepadLayout,
  getGamepadLayout,
  importGamepadFile,
  importGamepadLayouts,
  loadGamepadLibrary,
  GAMEPAD_STORAGE_EVENT,
} from '../features/customGamepad/gamepadStorage';
import { useCameraTopics } from '../hooks/useCameraTopics';
import { applySavedGamepadToPanels, GamepadSaveMode } from '../features/customGamepad/gamepadPanelState';
import type {
  BehaviorTreeExecutionControls,
  BehaviorTreeExecutionSnapshot,
} from '../features/behaviorTree/components/BehaviorTreePanel';
import { PersistentBehaviorTreeExecutor } from '../features/behaviorTree/engine/persistentExecutor';
import TfTreePanel from '../features/tfTree/components/TfTreePanel';
import { saveRecentConnection } from '../runtime/recentConnections';
import { useRuntimeConfig } from '../runtime/runtimeConfig';
import anime from 'animejs';
import ExternalPanelHost from '../panels/ExternalPanelHost';
import PanelManagerDialog from '../panels/PanelManagerDialog';
import { BUILT_IN_PANELS, createPanelCatalog, isBuiltInPanelId, LEGACY_TIME_SERIES_ID } from '../panels/builtInPanels';
import {
  isJsonObject,
  isStoredPanelState,
  type PanelHostRuntime,
  type PanelCatalogEntry,
  type RoboBoyRosTopic,
  type StoredPanelState,
} from '../panels/types';
import { validatePanelState } from '../panels/storage';
import { APP_VERSION } from '../features/appUpdate/releases';
import { CAMERA_STREAM_PRESETS, CAMERA_STREAM_QUALITIES, isCameraStreamQuality } from '../utils/cameraStreamQuality';
import { isValidPanelId } from '../panels/registry';
import { useInstalledPanels } from '../panels/useInstalledPanels';
import TreePanelMenu from '../features/treePanel/components/TreePanelMenu';
import {
  createWorkspaceLayoutFromRows,
  getWorkspaceLayoutGeometry,
  getWorkspaceLayoutTileIds,
  normalizeWorkspaceLayout,
  placeWorkspaceLayoutTile,
  removeWorkspaceLayoutTile,
  updateWorkspaceSplitRatio,
  type WorkspaceDropEdge,
  type WorkspaceDropPlacement,
  type WorkspaceLayoutState,
  type WorkspaceSplitAxis,
} from './workspaceLayout';
import GlobalAssistant, { type GlobalAssistantHandle } from '../features/assistant/components/GlobalAssistant';
import { buildWorkspaceSnapshot } from '../features/assistant/context/workspaceSnapshot';
import type { BehaviorTreeAssistantBridge, PanelSettingsBridge } from '../features/assistant/types';
import { resolvePanelType, type WorkspaceEditOperation, type WorkspaceEditResult } from '../features/assistant/tools/workspaceTool';

// The tree editor and its native runtimes are a chunk of their own, which keeps this one under the offline
// cache's 2 MiB file limit. The workspace preloads it, so a panel the assistant adds registers with the
// assistant before the assistant presents a tree to it.
const loadBehaviorTreePanel = () => import('../features/behaviorTree/components/BehaviorTreePanel');
const BehaviorTreePanel = lazy(loadBehaviorTreePanel);
const behaviorTreeLoading = <div className="placeholder">Loading...</div>;

// --- Top Bar Icons ---
const IconMCVCamera = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />
    <circle cx="12" cy="13" r="3.5" />
    <circle cx="18.5" cy="10.5" r="1" fill="currentColor" stroke="none" />
  </svg>
);
const IconMCV3d = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M12 2L2 7l10 5 10-5-10-5z" />
    <path d="M2 7v10l10 5V12" />
    <path d="M22 7v10l-10 5" />
  </svg>
);
const IconMCVBT = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <rect x="9" y="2" width="6" height="4.5" rx="1.2" />
    <line x1="12" y1="6.5" x2="12" y2="10" />
    <line x1="4" y1="10" x2="20" y2="10" />
    <line x1="4" y1="10" x2="4" y2="14" />
    <line x1="20" y1="10" x2="20" y2="14" />
    <rect x="1" y="14" width="6" height="4.5" rx="1.2" />
    <rect x="17" y="14" width="6" height="4.5" rx="1.2" />
  </svg>
);
const IconMCVTF = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <circle cx="6" cy="18" r="1.6" fill="currentColor" stroke="none" />
    <path d="M6 18h14M16.5 14.5 20 18l-3.5 3.5" />
    <path d="M6 18V4M2.5 7.5 6 4l3.5 3.5" />
    <path d="m7.2 16.8 7.6-7.6M10.8 9.2h4v4" opacity=".72" />
  </svg>
);
const IconMCVLink = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <circle cx="12" cy="12" r="3" />
    <path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M16.9 16.9l1.4 1.4M5.6 18.4l1.4-1.4M16.9 7.1l1.4-1.4" />
  </svg>
);
const IconMCVUnlink = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <circle cx="12" cy="12" r="3" strokeDasharray="4 2" />
    <path d="M12 3v2M12 19v2M3 12h2M19 12h2" />
  </svg>
);
const IconMCVDisconnect = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M18 6 6 18M6 6l12 12" />
  </svg>
);
const IconMCVStop = () => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor">
    <rect x="7" y="7" width="10" height="10" rx="2" />
  </svg>
);
const IconMCVAdd = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
  >
    <path d="M12 5v14M5 12h14" />
  </svg>
);
const IconMCVEdit = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4z" />
  </svg>
);
const IconMCVTrash = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" />
  </svg>
);
const IconMCVGrip = () => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor">
    <circle cx="9" cy="9" r="1.4" />
    <circle cx="15" cy="9" r="1.4" />
    <circle cx="9" cy="15" r="1.4" />
    <circle cx="15" cy="15" r="1.4" />
  </svg>
);
const IconMCVSplit = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <rect x="4" y="4" width="16" height="8" rx="1.5" />
    <rect x="4" y="14" width="16" height="6" rx="1.5" />
  </svg>
);
const IconMCVSwap = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M8 4v15m0 0-3-3m3 3 3-3" />
    <path d="M16 20V5m0 0-3 3m3-3 3 3" />
  </svg>
);
const IconMCVReplacePanel = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <rect x="4" y="4" width="16" height="16" rx="2.5" />
    <path d="M8 9h7.5l-2-2" />
    <path d="m15.5 9-2 2" />
    <path d="M16 15H8.5l2 2" />
    <path d="m8.5 15 2-2" />
  </svg>
);
const IconMCVSaveLayout = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M5 4h11l3 3v13H5z" />
    <path d="M8 4v6h8V4" />
    <path d="M8 16h8" />
  </svg>
);
const IconMCVDownload = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M12 3v12" />
    <path d="m7 10 5 5 5-5" />
    <path d="M5 21h14" />
  </svg>
);
const IconMCVUpload = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M12 21V9" />
    <path d="m7 14 5-5 5 5" />
    <path d="M5 3h14" />
  </svg>
);
// --- End Top Bar Icons ---

// Use Icon components
const icons = {
  camera: <IconMCVCamera />,
  view3d: <IconMCV3d />,
  bt: <IconMCVBT />,
  tf: <IconMCVTF />,
  connected: <IconMCVLink />,
  disconnected: <IconMCVUnlink />,
  disconnect: <IconMCVDisconnect />,
  stop: <IconMCVStop />,
  add: <IconMCVAdd />,
  edit: <IconMCVEdit />,
  trash: <IconMCVTrash />,
  grip: <IconMCVGrip />,
  split: <IconMCVSplit />,
  swap: <IconMCVSwap />,
  replacePanel: <IconMCVReplacePanel />,
  saveLayout: <IconMCVSaveLayout />,
  download: <IconMCVDownload />,
  upload: <IconMCVUpload />,
};

const getPanelCatalogIcon = (panel: PanelCatalogEntry) => {
  if (panel.source === 'external') return icons.add;
  if (panel.id === 'camera') return icons.camera;
  if (panel.id === '3d') return icons.view3d;
  if (panel.id === 'behaviorTree') return icons.bt;
  if (panel.id === 'tfTree') return icons.tf;
  if (panel.id === 'timeSeries') return <FiActivity />;
  if (panel.id === 'recordReplay') return <FiDisc />;
  if (panel.id === 'dataExplorer') return <FiSearch />;
  return icons.grip;
};

const getPanelStyleId = (panelId: string) => (isBuiltInPanelId(panelId) ? panelId : 'external');

// Define Panel Types
export type PanelType = GamepadType; // Now using the enum
export interface ActivePanel {
  id: string;
  type: PanelType;
  name: string; // Display name for the tab
  layoutId?: string; // For custom gamepads
}

interface MainControlViewProps {
  connectionParams: ConnectionParams;
  onDisconnect: () => void;
  isActive?: boolean;
  storageScope?: string;
  onConnectionStatusChange?: (status: ConnectionStatus) => void;
  connectionNavigation?: ConnectionTabsProps;
  /** App-wide settings the assistant may read and change; owned by the app shell. */
  appControls?: AssistantAppControls;
}

/** The theme is chosen at app level, above every connection's workspace. */
export interface AssistantAppControls {
  themeId: string;
  themes: Array<{ id: string; name: string }>;
  selectTheme: (themeId: string) => void;
}

type ViewMode = 'camera' | '3d' | 'tfTree' | 'behaviorTree';
type WorkspacePanelType = string;
type GamepadEditorSession = {
  mode: GamepadSaveMode;
  initialLayout: CustomGamepadLayout | null;
};

type WorkspacePadMenuState = {
  panelId: string;
};

interface WorkspacePanel {
  id: string;
  type: WorkspacePanelType;
  title: string;
  cameraTopic?: string;
  layoutId?: string;
  panelState?: StoredPanelState;
  approvedRosTopics?: RoboBoyRosTopic[];
  /** Set when the Data Explorer configures this tile, so a tile that already shows the same panel
   * type remounts and reads its new configuration instead of keeping the old one. */
  openedAt?: number;
}

type WorkspaceTile =
  | { kind: 'view'; id: 'base-view' }
  | { kind: 'pads'; id: 'base-pads' }
  | { kind: 'panel'; id: string; panel: WorkspacePanel };

const WORKSPACE_PANELS_KEY = 'robo-boy-desktop-workspace-panels-v1';
const WORKSPACE_LAYOUT_KEY = 'robo-boy-desktop-workspace-layout-v1';
const WORKSPACE_TILE_ORDER_KEY = 'robo-boy-desktop-workspace-tile-order-v1';
const WORKSPACE_CUSTOM_TEMPLATES_KEY = 'robo-boy-desktop-workspace-custom-templates-v1';
const WORKSPACE_SAVED_LAYOUTS_KEY = 'robo-boy-desktop-workspace-saved-layouts-v1';
const WORKSPACE_ACTIVE_LAYOUT_KEY = 'robo-boy-desktop-workspace-active-layout-v1';
const WORKSPACE_OPEN_KEY = 'robo-boy-desktop-workspace-open-v1';
const MOBILE_WORKSPACE_PANELS_KEY = 'robo-boy-mobile-workspace-panels-v1';
const MOBILE_SPLIT_VIEW_KEY = 'robo-boy-mobile-split-view-v1';
const DESKTOP_WORKSPACE_QUERY = '(min-width: 1024px)';
const STACKED_WORKSPACE_QUERY = '(max-width: 767px)';
const WORKSPACE_DRAG_FORMAT = 'application/x-robo-boy-workspace-panel';
const MIN_WORKSPACE_TILE_RATIO = 0.24;
const WORKSPACE_PERSIST_DELAY_MS = 100;
const RETIRED_BUILT_IN_PAD_IDS = new Set([
  'panda-cartesian-jog',
  'default-panda-cartesian-jog',
  'physical-gamepad',
  'default-physical-gamepad',
]);

type WorkspaceDraft = {
  type: WorkspacePanelType;
};

type WorkspaceSnapTarget = {
  templateId: string;
  zoneIndex: number;
};

type WorkspaceInteraction =
  | {
      mode: 'tree';
      path: string;
      axis: WorkspaceSplitAxis;
      startClientX: number;
      startClientY: number;
      containerSize: number;
      startRatio: number;
    }
  | {
      mode: 'stacked';
      index: number;
      startClientX: number;
      startClientY: number;
      containerSize: number;
      startRatios: number[];
    };

const clamp = (value: number, min: number, max: number) => {
  return Math.max(min, Math.min(max, value));
};

const getWorkspaceTitle = (type: WorkspacePanelType) => {
  return BUILT_IN_PANELS.find(panel => panel.id === type)?.name || 'External panel';
};

const createWorkspacePanel = (
  draft: WorkspaceDraft,
  options: {
    cameraTopic?: string;
    layoutId?: string;
    title?: string;
  }
): WorkspacePanel => {
  return {
    id: generateUniqueId('workspace-panel'),
    title: options.title || getWorkspaceTitle(draft.type),
    type: draft.type,
    cameraTopic: draft.type === 'camera' ? options.cameraTopic : undefined,
    layoutId: draft.type === 'pad' ? options.layoutId : undefined,
  };
};

const normalizeApprovedRosTopics = (value: unknown): RoboBoyRosTopic[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const topics = new Map<string, string>();
  value.slice(0, 32).forEach(candidate => {
    if (!candidate || typeof candidate !== 'object') return;
    const { name, messageType } = candidate as Partial<RoboBoyRosTopic>;
    if (
      typeof name !== 'string' ||
      !name.startsWith('/') ||
      name.length > 512 ||
      /\s/.test(name) ||
      typeof messageType !== 'string' ||
      !messageType ||
      messageType.length > 512 ||
      /\s/.test(messageType)
    ) {
      return;
    }
    topics.set(name, messageType);
  });
  return topics.size ? [...topics.entries()].map(([name, messageType]) => ({ name, messageType })) : undefined;
};

const withoutApprovedRosTopics = ({
  approvedRosTopics: _approvedRosTopics,
  ...panel
}: WorkspacePanel): WorkspacePanel => panel;

const normalizeWorkspacePanel = (panel: unknown, allowApprovedRosTopics = true): WorkspacePanel | null => {
  if (!panel || typeof panel !== 'object') return null;
  const candidate = panel as Partial<WorkspacePanel>;
  if (typeof candidate.id !== 'string' || !isValidPanelId(candidate.type) || typeof candidate.title !== 'string') {
    return null;
  }

  const storedPanelState =
    isStoredPanelState(candidate.panelState, candidate.type) && validatePanelState(candidate.panelState.values)
      ? candidate.panelState
      : isJsonObject(candidate.panelState) && validatePanelState(candidate.panelState)
        ? { schemaVersion: 1 as const, panelId: candidate.type, values: candidate.panelState }
        : undefined;

  return {
    id: candidate.id,
    type: (candidate.type === LEGACY_TIME_SERIES_ID ? 'timeSeries' : candidate.type) as WorkspacePanelType,
    title: candidate.type === 'pad' ? getWorkspaceTitle('pad') : candidate.title,
    cameraTopic: candidate.cameraTopic,
    layoutId: candidate.layoutId,
    panelState:
      storedPanelState && candidate.type === LEGACY_TIME_SERIES_ID
        ? { ...storedPanelState, panelId: 'timeSeries' }
        : storedPanelState,
    approvedRosTopics: allowApprovedRosTopics ? normalizeApprovedRosTopics(candidate.approvedRosTopics) : undefined,
  };
};

const createDefaultMobileWorkspacePanels = (): WorkspacePanel[] => [
  {
    id: 'mobile-window-primary',
    type: 'camera',
    title: getWorkspaceTitle('camera'),
  },
  {
    id: 'mobile-window-secondary',
    type: 'pad',
    title: getWorkspaceTitle('pad'),
  },
];

const loadMobileWorkspacePanels = (storageScope?: string): WorkspacePanel[] => {
  const defaults = createDefaultMobileWorkspacePanels();

  try {
    const stored = readConnectionStorage(MOBILE_WORKSPACE_PANELS_KEY, storageScope);
    if (!stored) return defaults;

    const parsed = JSON.parse(stored);
    if (!Array.isArray(parsed)) return defaults;

    return defaults.map((fallback, index) => {
      const panel = normalizeWorkspacePanel(parsed[index]);
      return panel ? { ...panel, id: fallback.id, title: getWorkspaceTitle(panel.type) } : fallback;
    });
  } catch (error) {
    console.error('Failed to load mobile workspace panels:', error);
    return defaults;
  }
};

const loadMobileSplitViewPreference = (storageScope?: string): boolean => {
  try {
    return readConnectionStorage(MOBILE_SPLIT_VIEW_KEY, storageScope) === 'true';
  } catch (error) {
    console.error('Failed to load mobile split view preference:', error);
    return false;
  }
};

const isWorkspacePanel = (panel: unknown): panel is WorkspacePanel => {
  return normalizeWorkspacePanel(panel) !== null;
};

const loadWorkspacePanels = (storageScope?: string): WorkspacePanel[] | null => {
  try {
    const stored = readConnectionStorage(WORKSPACE_PANELS_KEY, storageScope);
    if (!stored) return null;
    const parsed = JSON.parse(stored);
    return Array.isArray(parsed) ? parsed.map(panel => normalizeWorkspacePanel(panel)).filter(isWorkspacePanel) : null;
  } catch (error) {
    console.error('Failed to load desktop workspace panels:', error);
    return null;
  }
};

const loadUnifiedWorkspacePanels = (storageScope?: string): WorkspacePanel[] | null => {
  const desktopPanels = loadWorkspacePanels(storageScope);
  // A saved empty array is an intentional workspace, so it must not trigger legacy migration.
  if (desktopPanels !== null) return desktopPanels;

  try {
    const stored = readConnectionStorage(MOBILE_WORKSPACE_PANELS_KEY, storageScope);
    if (!stored) return null;
    const parsed = JSON.parse(stored);
    if (!Array.isArray(parsed)) return null;
    return parsed
      .map(panel => normalizeWorkspacePanel(panel))
      .filter(isWorkspacePanel)
      .map(panel => ({ ...panel, id: generateUniqueId('workspace-panel') }));
  } catch (error) {
    console.error('Failed to migrate mobile workspace panels:', error);
    return null;
  }
};

type SavedWorkspaceLayout = {
  id: string;
  title: string;
  panels: WorkspacePanel[];
  tileOrder: string[];
  layout: WorkspaceLayoutState;
  createdAt: string;
  updatedAt: string;
};

/** A 3D panel keeps its scene settings in visualization storage keyed by panel id, not on the
 * panel record; a portable bundle carries them next to the panel so a layout imported elsewhere
 * brings its frames, fixed frame and frame display along. */
type ExportedWorkspacePanel = WorkspacePanel & { visualization?: VisualizationPanelState };
type ExportedWorkspaceLayout<T extends { panels: WorkspacePanel[] }> = Omit<T, 'panels'> & { panels: ExportedWorkspacePanel[] };

type WorkspaceBundleV2 = {
  version: 2;
  exportedAt: string;
  currentWorkspace: ExportedWorkspaceLayout<Omit<SavedWorkspaceLayout, 'id' | 'title' | 'createdAt' | 'updatedAt'>>;
  layouts: ExportedWorkspaceLayout<SavedWorkspaceLayout>[];
  gamepads: CustomGamepadLayout[];
};

const visualizationStorageKey = (panelId: string, storageScope?: string) =>
  getConnectionStorageKey(`roboboy_3d_visualization_state_${panelId}`, storageScope);

type WorkspaceSnapTemplate = {
  id: string;
  title: string;
  rowSizes: number[];
  rowRatios?: number[];
  columnRatiosByRow?: Record<number, number[]>;
  isCustom?: boolean;
};

const normalizeRatios = (ratios: unknown, length: number): number[] => {
  if (length <= 0) return [];
  if (!Array.isArray(ratios) || ratios.length !== length) {
    return Array.from({ length }, () => 1);
  }

  const numericRatios = ratios.map(value =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 1
  );
  const minRatio = MIN_WORKSPACE_TILE_RATIO;
  const clampedRatios = numericRatios.map(value => Math.max(minRatio, value));
  const total = clampedRatios.reduce((sum, value) => sum + value, 0);
  return total > 0 ? clampedRatios.map(value => value / total) : Array.from({ length }, () => 1);
};

const loadWorkspaceLayout = (storageScope?: string): WorkspaceLayoutState => {
  try {
    const stored = readConnectionStorage(WORKSPACE_LAYOUT_KEY, storageScope);
    return normalizeWorkspaceLayout(stored ? JSON.parse(stored) : null, loadWorkspaceTileOrder(storageScope));
  } catch (error) {
    console.error('Failed to load desktop workspace layout:', error);
    return normalizeWorkspaceLayout(null, loadWorkspaceTileOrder(storageScope));
  }
};

const normalizeWorkspaceLayoutState = (layout: unknown, tileOrder: string[]): WorkspaceLayoutState =>
  normalizeWorkspaceLayout(layout, tileOrder);

const normalizeSavedWorkspaceLayout = (layout: unknown, allowApprovedRosTopics = true): SavedWorkspaceLayout | null => {
  if (!layout || typeof layout !== 'object') return null;
  const candidate = layout as Partial<SavedWorkspaceLayout>;
  if (typeof candidate.id !== 'string' || typeof candidate.title !== 'string') return null;

  const panels = Array.isArray(candidate.panels)
    ? candidate.panels.map(panel => normalizeWorkspacePanel(panel, allowApprovedRosTopics)).filter(isWorkspacePanel)
    : [];
  const tileOrder = normalizeWorkspaceTileOrder(
    Array.isArray(candidate.tileOrder)
      ? candidate.tileOrder.filter(item => typeof item === 'string')
      : BASE_WORKSPACE_TILE_IDS,
    panels.map(panel => panel.id)
  );

  return {
    id: candidate.id,
    title: candidate.title.trim() || 'Workspace layout',
    panels,
    tileOrder,
    layout: normalizeWorkspaceLayoutState(candidate.layout, tileOrder),
    createdAt: typeof candidate.createdAt === 'string' ? candidate.createdAt : new Date().toISOString(),
    updatedAt: typeof candidate.updatedAt === 'string' ? candidate.updatedAt : new Date().toISOString(),
  };
};

const loadSavedWorkspaceLayouts = (storageScope?: string): SavedWorkspaceLayout[] => {
  try {
    const stored = readConnectionStorage(WORKSPACE_SAVED_LAYOUTS_KEY, storageScope);
    if (!stored) return [];
    const parsed = JSON.parse(stored);
    return Array.isArray(parsed)
      ? parsed
          .map(layout => normalizeSavedWorkspaceLayout(layout, false))
          .filter((layout): layout is SavedWorkspaceLayout => layout !== null)
      : [];
  } catch (error) {
    console.error('Failed to load saved desktop workspace layouts:', error);
    return [];
  }
};

const loadActiveWorkspaceLayoutId = (storageScope?: string): string | null => {
  try {
    const stored = readConnectionStorage(WORKSPACE_ACTIVE_LAYOUT_KEY, storageScope);
    return stored || null;
  } catch (error) {
    console.error('Failed to load active desktop workspace layout:', error);
    return null;
  }
};

const loadWorkspaceOpenPreference = (storageScope?: string): boolean => {
  try {
    return readConnectionStorage(WORKSPACE_OPEN_KEY, storageScope) === 'true';
  } catch (error) {
    console.error('Failed to load desktop workspace open preference:', error);
    return false;
  }
};

const normalizeWorkspaceSnapTemplate = (template: unknown): WorkspaceSnapTemplate | null => {
  if (!template || typeof template !== 'object') return null;
  const candidate = template as Partial<WorkspaceSnapTemplate>;
  if (
    typeof candidate.id !== 'string' ||
    !candidate.id.startsWith('custom-') ||
    typeof candidate.title !== 'string' ||
    !Array.isArray(candidate.rowSizes) ||
    candidate.rowSizes.length === 0 ||
    !candidate.rowSizes.every(value => Number.isInteger(value) && value > 0)
  ) {
    return null;
  }

  const columnRatiosByRow =
    candidate.columnRatiosByRow && typeof candidate.columnRatiosByRow === 'object'
      ? Object.entries(candidate.columnRatiosByRow).reduce<Record<number, number[]>>((ratios, [key, value]) => {
          if (Array.isArray(value)) {
            const numericRatios = value.filter(item => typeof item === 'number' && Number.isFinite(item) && item > 0);
            if (numericRatios.length > 0) ratios[Number(key)] = numericRatios;
          }
          return ratios;
        }, {})
      : undefined;

  return {
    id: candidate.id,
    title: candidate.title.trim() || 'Custom layout',
    rowSizes: candidate.rowSizes,
    rowRatios: Array.isArray(candidate.rowRatios)
      ? candidate.rowRatios.filter(value => typeof value === 'number' && Number.isFinite(value) && value > 0)
      : undefined,
    columnRatiosByRow,
    isCustom: true,
  };
};

const loadWorkspaceCustomTemplates = (storageScope?: string): WorkspaceSnapTemplate[] => {
  try {
    const stored = readConnectionStorage(WORKSPACE_CUSTOM_TEMPLATES_KEY, storageScope);
    if (!stored) return [];
    const parsed = JSON.parse(stored);
    return Array.isArray(parsed)
      ? parsed
          .map(template => normalizeWorkspaceSnapTemplate(template))
          .filter((template): template is WorkspaceSnapTemplate => template !== null)
      : [];
  } catch (error) {
    console.error('Failed to load workspace custom templates:', error);
    return [];
  }
};

const BASE_WORKSPACE_TILE_IDS: string[] = [];

const loadWorkspaceTileOrder = (storageScope?: string): string[] => {
  try {
    const stored = readConnectionStorage(WORKSPACE_TILE_ORDER_KEY, storageScope);
    if (!stored) return [];
    const parsed = JSON.parse(stored);
    return Array.isArray(parsed)
      ? parsed.filter(item => typeof item === 'string' && item !== 'base-view' && item !== 'base-pads')
      : [];
  } catch (error) {
    console.error('Failed to load desktop workspace tile order:', error);
    return [];
  }
};

const normalizeWorkspaceTileOrder = (order: string[], panelIds: string[]) => {
  const validIds = panelIds;
  const orderedIds = order.filter((id, index) => validIds.includes(id) && order.indexOf(id) === index);
  const missingPanelIds = panelIds.filter(id => !orderedIds.includes(id));
  return [...orderedIds, ...missingPanelIds];
};

const getWorkspaceColumnCount = (panelCount: number) => {
  if (panelCount <= 1) return 1;
  if (panelCount === 2) return 2;
  return Math.ceil(Math.sqrt(panelCount));
};

const buildWorkspaceRows = <T,>(items: T[], rowSizes?: number[]) => {
  if (
    rowSizes &&
    rowSizes.length > 0 &&
    rowSizes.every(size => Number.isInteger(size) && size > 0) &&
    rowSizes.reduce((total, size) => total + size, 0) === items.length
  ) {
    const rows: T[][] = [];
    let cursor = 0;
    rowSizes.forEach(size => {
      rows.push(items.slice(cursor, cursor + size));
      cursor += size;
    });
    return rows;
  }

  const columnCount = getWorkspaceColumnCount(items.length);
  const rows: T[][] = [];
  for (let index = 0; index < items.length; index += columnCount) {
    rows.push(items.slice(index, index + columnCount));
  }
  return rows;
};

const WORKSPACE_SNAP_TEMPLATES: WorkspaceSnapTemplate[] = [
  {
    id: 'split',
    title: 'Split',
    rowSizes: [2],
    columnRatiosByRow: { 0: [1, 1] },
  },
  {
    id: 'focus-left',
    title: 'Focus left',
    rowSizes: [2],
    columnRatiosByRow: { 0: [1.7, 1] },
  },
  {
    id: 'focus-right',
    title: 'Focus right',
    rowSizes: [2],
    columnRatiosByRow: { 0: [1, 1.7] },
  },
  {
    id: 'thirds',
    title: 'Thirds',
    rowSizes: [3],
    columnRatiosByRow: { 0: [1, 1, 1] },
  },
  {
    id: 'quad',
    title: 'Quad',
    rowSizes: [2, 2],
    rowRatios: [1, 1],
    columnRatiosByRow: { 0: [1, 1], 1: [1, 1] },
  },
  {
    id: 'stack-top',
    title: 'Top focus',
    rowSizes: [1, 2],
    rowRatios: [1.35, 1],
    columnRatiosByRow: { 0: [1], 1: [1, 1] },
  },
];

const getWorkspaceSnapTemplates = (tileCount: number, templates: WorkspaceSnapTemplate[]) => {
  return templates.filter(template => template.rowSizes.reduce((total, size) => total + size, 0) <= tileCount);
};

const getWorkspaceLayoutSignature = (panels: WorkspacePanel[], tileOrder: string[], layout: WorkspaceLayoutState) => {
  const normalizedTileOrder = normalizeWorkspaceTileOrder(
    tileOrder,
    panels.map(panel => panel.id)
  );
  const normalizedLayout = normalizeWorkspaceLayoutState(layout, normalizedTileOrder);

  return JSON.stringify({
    panels,
    tileOrder: normalizedTileOrder,
    layout: normalizedLayout,
  });
};

const createWorkspaceLayoutFromTemplate = (
  template: WorkspaceSnapTemplate,
  tileIds: string[]
): WorkspaceLayoutState => {
  const tileCount = tileIds.length;
  const rowSizes = [...template.rowSizes];
  const templateCapacity = rowSizes.reduce((total, size) => total + size, 0);
  if (tileCount > templateCapacity && rowSizes.length > 0) {
    rowSizes[rowSizes.length - 1] += tileCount - templateCapacity;
  }

  const columnRatiosByRow = rowSizes.reduce<Record<number, number[]>>((ratiosByRow, rowSize, index) => {
    const templateRatios = template.columnRatiosByRow?.[index];
    ratiosByRow[index] = templateRatios
      ? [
          ...templateRatios.slice(0, rowSize),
          ...Array.from({ length: Math.max(0, rowSize - templateRatios.length) }, () => 1),
        ]
      : Array.from({ length: rowSize }, () => 1);
    return ratiosByRow;
  }, {});

  const rows = buildWorkspaceRows(tileIds, rowSizes);
  return createWorkspaceLayoutFromRows(rows, template.rowRatios, columnRatiosByRow);
};

// Both placements of the panel catalog sit against a button and must stay inside the screen.
const WORKSPACE_MENU_GAP = 8;
const WORKSPACE_MENU_MARGIN = 12;
const WORKSPACE_MENU_MIN_HEIGHT = 180;
// Padding and border of .workspace-add-menu, which sit outside the height it is capped to.
const WORKSPACE_MENU_CHROME = 22;
// Room below the empty workspace's add button that shows the built-in panels without scrolling.
const WORKSPACE_MENU_COMFORT = 320;

const MainControlView: React.FC<MainControlViewProps> = ({
  connectionParams,
  onDisconnect,
  isActive = true,
  storageScope,
  onConnectionStatusChange,
  connectionNavigation,
  appControls,
}) => {
  const runtimeEndpoints = useRuntimeConfig();
  const panelRuntime = useMemo<PanelHostRuntime>(
    () => ({
      target: runtimeEndpoints.mode,
      endpoints: {
        videoStream: runtimeEndpoints.videoStreamBaseUrl,
        webrtcWhep: runtimeEndpoints.webrtcWhepBaseUrl,
        webrtcDiscovery: runtimeEndpoints.webrtcDiscoveryUrl,
        webrtcHls: runtimeEndpoints.webrtcHlsBaseUrl,
      },
      embedBaseUrl: runtimeEndpoints.embedBaseUrl,
      embedDirectPorts: runtimeEndpoints.embedDirectPorts,
    }),
    [runtimeEndpoints]
  );
  const installedPanelRegistry = useInstalledPanels();
  const panelCatalog = useMemo(
    () => createPanelCatalog(installedPanelRegistry.panels),
    [installedPanelRegistry.panels]
  );
  const panelCatalogById = useMemo(() => new Map(panelCatalog.map(panel => [panel.id, panel])), [panelCatalog]);
  const [viewMode, setViewMode] = useState<ViewMode>('camera');
  const [isWorkspaceOpen, setIsWorkspaceOpen] = useState(() => connectionParams.offline || loadWorkspaceOpenPreference(storageScope));
  const [isMobileSplitView, setIsMobileSplitView] = useState(() => loadMobileSplitViewPreference(storageScope));
  const [activeMobileWindowIndex, setActiveMobileWindowIndex] = useState(0);
  const [isMobileSwapAnimating, setIsMobileSwapAnimating] = useState(false);
  const [workspacePanels, setWorkspacePanels] = useState<WorkspacePanel[]>(() => {
    const saved = loadUnifiedWorkspacePanels(storageScope);
    return saved ?? (connectionParams.offline
      ? [createWorkspacePanel({ type: 'recordReplay' }, {}), createWorkspacePanel({ type: 'timeSeries' }, {})]
      : []);
  });
  const workspacePanelsRef = useRef(workspacePanels);
  workspacePanelsRef.current = workspacePanels;
  const [mobileWorkspacePanels, setMobileWorkspacePanels] = useState<WorkspacePanel[]>(() => {
    const saved = loadMobileWorkspacePanels(storageScope);
    return connectionParams.offline && !saved.some(panel => panel.type === 'recordReplay')
      ? saved.map((panel, index) => index === 0 ? { ...panel, type: 'recordReplay', title: 'Record & Replay' } : panel)
      : saved;
  });
  const [mountedMobilePanelTypes, setMountedMobilePanelTypes] = useState<Record<string, WorkspacePanelType[]>>(() =>
    mobileWorkspacePanels.reduce<Record<string, WorkspacePanelType[]>>((mountedTypes, panel) => {
      mountedTypes[panel.id] = [panel.type];
      return mountedTypes;
    }, {})
  );
  const [mobileSecondaryEverMounted, setMobileSecondaryEverMounted] = useState(isMobileSplitView);
  const [workspaceLayout, setWorkspaceLayout] = useState<WorkspaceLayoutState>(() => loadWorkspaceLayout(storageScope));
  const [workspaceTileOrder, setWorkspaceTileOrder] = useState<string[]>(() => loadWorkspaceTileOrder(storageScope));
  const [customWorkspaceSnapTemplates] = useState<WorkspaceSnapTemplate[]>(() =>
    loadWorkspaceCustomTemplates(storageScope)
  );
  const [savedWorkspaceLayouts, setSavedWorkspaceLayouts] = useState<SavedWorkspaceLayout[]>(() =>
    loadSavedWorkspaceLayouts(storageScope)
  );
  const [activeWorkspaceLayoutId, setActiveWorkspaceLayoutId] = useState<string | null>(() =>
    loadActiveWorkspaceLayoutId(storageScope)
  );
  const [isWorkspaceAddMenuOpen, setIsWorkspaceAddMenuOpen] = useState(false);
  const [workspaceReplacementPanelId, setWorkspaceReplacementPanelId] = useState<string | null>(null);
  const [workspaceReplaceMenuStyle, setWorkspaceReplaceMenuStyle] = useState<React.CSSProperties | null>(null);
  const [workspaceAddMenuMaxHeight, setWorkspaceAddMenuMaxHeight] = useState<number | null>(null);
  // In an empty workspace the catalog hangs off the button in the middle, above it when it would not fit below.
  const [workspaceAddMenuOpensUp, setWorkspaceAddMenuOpensUp] = useState(false);
  // The first panel's button flying into the toolbar's add button, which wakes up when it lands.
  const [firstPanelFlight, setFirstPanelFlight] = useState<{ from: FlightRect; to: FlightRect; landed: boolean } | null>(null);
  const [isWorkspaceAddButtonLanding, setIsWorkspaceAddButtonLanding] = useState(false);
  const [isWorkspaceTemplateMenuOpen, setIsWorkspaceTemplateMenuOpen] = useState(false);
  const [workspaceLayoutName, setWorkspaceLayoutName] = useState('');
  const [isWorkspaceDragActive, setIsWorkspaceDragActive] = useState(false);
  const [workspaceDragKind, setWorkspaceDragKind] = useState<'new' | 'move' | null>(null);
  const [workspaceSnapTarget, setWorkspaceSnapTarget] = useState<WorkspaceSnapTarget | null>(null);
  const [isWorkspaceResizing, setIsWorkspaceResizing] = useState(false);
  const [workspaceDropPlacement, setWorkspaceDropPlacement] = useState<WorkspaceDropPlacement | null>(null);
  const [lastAddedWorkspacePanelId, setLastAddedWorkspacePanelId] = useState<string | null>(null);
  const [executionJumpPanelId, setExecutionJumpPanelId] = useState<string | null>(null);
  const [isLargeScreen, setIsLargeScreen] = useState(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return true;
    return window.matchMedia(DESKTOP_WORKSPACE_QUERY).matches;
  });
  const [isWorkspaceStacked, setIsWorkspaceStacked] = useState(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia(STACKED_WORKSPACE_QUERY).matches;
  });
  const [stackedWorkspaceRatios, setStackedWorkspaceRatios] = useState([1, 1]);
  // Once BT panel mounts, keep it alive (preserves nodes/executor state)
  const [btEverMounted, setBtEverMounted] = useState(false);
  const [tfEverMounted, setTfEverMounted] = useState(false);
  const [btExecution, setBtExecution] = useState<BehaviorTreeExecutionSnapshot>({
    isExecuting: false,
    treeName: '',
  });
  const [isStandardBtExecuting, setIsStandardBtExecuting] = useState(false);
  const [retainStandardMobileLayout, setRetainStandardMobileLayout] = useState(false);
  const btExecutionControls = useRef<BehaviorTreeExecutionControls | null>(null);
  const persistentBtMonitor = useRef<PersistentBehaviorTreeExecutor | null>(null);
  const persistentBtSessionId = useRef<string | undefined>(undefined);
  const { ros, isConnected, connectionStatus, connectionGeneration, connect, disconnect } = useRos(); // Use the hook
  // Until the robot first answers, the workspace opens behind a screen that shows the link being made
  // (or failing, with what to do). Later drops only change the status in the top bar.
  const [isOpening, setIsOpening] = useState(() => !connectionParams.offline && !isConnected);
  // Before the first attempt has even started there is nothing to have failed yet.
  const robotPending = connectionStatus === 'connecting' || (connectionStatus === 'disconnected' && connectionGeneration === 0);
  const openingStage: WorkspaceOpeningStage = isConnected ? 'connected' : robotPending ? 'connecting' : 'failed';
  const connectionLabel = useMemo(() => describeConnectionTarget(connectionParams).label, [connectionParams]);
  useEffect(() => {
    if (!isOpening || !isConnected) return;
    const timer = window.setTimeout(() => setIsOpening(false), WORKSPACE_OPENING_EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [isOpening, isConnected]);
  const [replaySession] = useState(() => new ReplaySession());
  const replaySource = useSyncExternalStore(replaySession.subscribeSource, replaySession.getSource);
  const visualizationRos = replaySource.ros ?? ros;
  const visualizationConnected = Boolean(replaySource.ros) || isConnected;
  const replayClock = useCallback(() => replaySession.messageTime, [replaySession]);
  useEffect(() => () => replaySession.dispose(), [replaySession]);
  useEffect(() => {
    if (!isActive) replaySession.pause();
    const visibility = () => { if (document.hidden) replaySession.pause(); };
    document.addEventListener('visibilitychange', visibility);
    return () => document.removeEventListener('visibilitychange', visibility);
  }, [isActive, replaySession]);
  const assistantRef = useRef<GlobalAssistantHandle>(null);
  useEffect(() => {
    void loadBehaviorTreePanel();
  }, []);
  const handleOpenAssistant = useCallback((context: { panelId: string }) => {
    assistantRef.current?.open({ pinBehaviorTreePanelId: context.panelId });
  }, []);
  const handleRegisterAssistantBridge = useCallback((panelId: string, bridge: BehaviorTreeAssistantBridge | null) => {
    assistantRef.current?.registerBehaviorTreeBridge(panelId, bridge);
  }, []);
  const handleRegisterPadDraftReader = useCallback((reader: (() => CustomGamepadLayout) | null) => {
    assistantRef.current?.registerPadDraftReader(reader);
  }, []);
  const handleRegisterPanelSettingsBridge = useCallback((panelId: string, bridge: PanelSettingsBridge | null) => {
    assistantRef.current?.registerPanelSettingsBridge(panelId, bridge);
  }, []);
  const {
    topics: availableCameraTopics,
    refreshing: refreshingCameraTopics,
    error: cameraTopicsError,
    refresh: refreshCameraTopics,
  } = useCameraTopics(ros, isConnected);
  const [selectedCameraTopic, setSelectedCameraTopic] = useState<string>('');

  // --- New State for Modular Control Panels ---
  const [activePanels, setActivePanels] = useState<ActivePanel[]>([]);
  const [selectedPanelId, setSelectedPanelId] = useState<string | null>(null);
  const [isAddPanelMenuOpen, setIsAddPanelMenuOpen] = useState(false);
  const [isPanelManagerOpen, setIsPanelManagerOpen] = useState(false);
  /** A catalog panel the assistant asked to install: the manager prepares it for the user to review. */
  const [panelManagerInstallId, setPanelManagerInstallId] = useState<string | undefined>();
  const [editorSession, setEditorSession] = useState<GamepadEditorSession | null>(null);
  const [workspacePadEditorTargetId, setWorkspacePadEditorTargetId] = useState<string | null>(null);
  const [workspacePadMenu, setWorkspacePadMenu] = useState<WorkspacePadMenuState | null>(null);
  const [workspacePadTransferNotice, setWorkspacePadTransferNotice] = useState<
    Record<
      string,
      {
        type: 'success' | 'error';
        message: string;
      }
    >
  >({});
  // State to trigger refresh of custom gamepads in AddPanelMenu
  const [customGamepadRefreshKey, setCustomGamepadRefreshKey] = useState(0);
  const gamepadLibrary = useMemo(() => loadGamepadLibrary(), [customGamepadRefreshKey]);
  useEffect(() => {
    // Authoring saves and undo use the same storage boundary as the manual editor.
    // Refresh catalogs only; running controls keep their operator-activated layout snapshot.
    const refresh = () => setCustomGamepadRefreshKey(value => value + 1);
    window.addEventListener(GAMEPAD_STORAGE_EVENT, refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener(GAMEPAD_STORAGE_EVENT, refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);
  // Ref for the Add Panel button (+)
  const addButtonRef = useRef<HTMLButtonElement>(null);
  // --- End New State ---

  const viewPanelRef = useRef<HTMLDivElement>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const workspaceInteractionRef = useRef<WorkspaceInteraction | null>(null);
  const workspaceMovePointerRef = useRef<{
    tileId: string;
    pointerId: number;
    startClientX: number;
    startClientY: number;
    dragging: boolean;
  } | null>(null);
  const workspacePointerPlacementRef = useRef<WorkspaceDropPlacement | null>(null);
  const workspacePointerSnapTargetRef = useRef<WorkspaceSnapTarget | null>(null);
  const suppressWorkspaceHeaderClickRef = useRef(false);
  const workspaceResizeFrameRef = useRef<number | null>(null);
  const pendingWorkspaceResizeRef = useRef<{ clientX: number; clientY: number } | null>(null);
  const templateImportInputRef = useRef<HTMLInputElement>(null);
  const workspacePadImportInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const workspacePadNoticeTimeoutRefs = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const workspaceTemplateControlRef = useRef<HTMLDivElement>(null);
  const workspaceAddControlRef = useRef<HTMLDivElement>(null);
  const workspaceAddButtonRef = useRef<HTMLButtonElement>(null);
  const workspaceEmptyAddControlRef = useRef<HTMLDivElement>(null);
  const workspaceEmptyAddButtonRef = useRef<HTMLButtonElement>(null);
  const workspaceReplaceMenuRef = useRef<HTMLDivElement>(null);
  const [isTransitioning, setIsTransitioning] = useState(false);
  const onConnectionStatusChangeRef = useRef(onConnectionStatusChange);

  useEffect(() => {
    onConnectionStatusChangeRef.current = onConnectionStatusChange;
  }, [onConnectionStatusChange]);

  useEffect(() => {
    onConnectionStatusChangeRef.current?.(connectionParams.offline ? 'connected' : connectionStatus);
  }, [connectionStatus, connectionParams.offline]);

  useEffect(() => {
    if (isActive) return;
    setIsWorkspaceAddMenuOpen(false);
    setIsWorkspaceTemplateMenuOpen(false);
    setWorkspaceReplacementPanelId(null);
    setWorkspaceReplaceMenuStyle(null);
    setWorkspacePadMenu(null);
    workspaceInteractionRef.current = null;
    workspaceMovePointerRef.current = null;
    pendingWorkspaceResizeRef.current = null;
    if (workspaceResizeFrameRef.current !== null) {
      window.cancelAnimationFrame(workspaceResizeFrameRef.current);
      workspaceResizeFrameRef.current = null;
    }
    setIsWorkspaceResizing(false);
    setIsWorkspaceDragActive(false);
  }, [isActive]);

  useEffect(
    () => () => {
      Object.values(workspacePadNoticeTimeoutRefs.current).forEach(clearTimeout);
    },
    []
  );

  // The unified workspace owns every viewport. Its rows stack responsively on
  // narrow screens, so changing viewport size must never swap in another tree.
  const isDesktopWorkspace = true;
  const useStandardMobileExecutionLayout = !isLargeScreen && (isStandardBtExecuting || retainStandardMobileLayout);
  const activeMobilePanel = mobileWorkspacePanels[isMobileSplitView ? activeMobileWindowIndex : 0];
  const normalizedWorkspaceTileOrder = useMemo(
    () =>
      normalizeWorkspaceTileOrder(
        workspaceTileOrder,
        workspacePanels.map(panel => panel.id)
      ),
    [workspacePanels, workspaceTileOrder]
  );
  const workspaceTiles = useMemo<WorkspaceTile[]>(() => {
    const panelById = new Map(workspacePanels.map(panel => [panel.id, panel]));
    return normalizedWorkspaceTileOrder.flatMap<WorkspaceTile>(id => {
      const panel = panelById.get(id);
      return panel ? [{ kind: 'panel' as const, id, panel }] : [];
    });
  }, [normalizedWorkspaceTileOrder, workspacePanels]);
  const isWorkspaceEmpty = workspaceTiles.length === 0;
  const activeStackedWorkspacePanel = useMemo(() => {
    const selected = workspaceReplacementPanelId
      ? workspacePanels.find(panel => panel.id === workspaceReplacementPanelId)
      : null;
    if (selected && workspaceTiles.slice(0, 2).some(tile => tile.id === selected.id)) return selected;
    const firstVisible = workspaceTiles[0];
    return firstVisible?.kind === 'panel' ? firstVisible.panel : null;
  }, [workspacePanels, workspaceReplacementPanelId, workspaceTiles]);
  const workspaceDomOrderById = useMemo(
    () => new Map(workspacePanels.map((panel, index) => [panel.id, index])),
    [workspacePanels]
  );
  const getWorkspaceDomOrderedRow = useCallback(
    (row: WorkspaceTile[]) =>
      [...row].sort(
        (left, right) =>
          (workspaceDomOrderById.get(left.id) ?? Number.MAX_SAFE_INTEGER) -
          (workspaceDomOrderById.get(right.id) ?? Number.MAX_SAFE_INTEGER)
      ),
    [workspaceDomOrderById]
  );
  const workspaceLayoutTree = useMemo(
    () => normalizeWorkspaceLayout(workspaceLayout, normalizedWorkspaceTileOrder),
    [normalizedWorkspaceTileOrder, workspaceLayout]
  );
  const workspaceLayoutGeometry = useMemo(
    () => getWorkspaceLayoutGeometry(workspaceLayoutTree.root),
    [workspaceLayoutTree.root]
  );
  const workspaceTileBoundsById = useMemo(
    () => new Map(workspaceLayoutGeometry.tiles.map(tile => [tile.id, tile.bounds])),
    [workspaceLayoutGeometry.tiles]
  );
  const renderedWorkspaceRows = useMemo(
    () => (workspaceTiles.length > 0 ? [workspaceTiles.slice(0, 2)] : []),
    [workspaceTiles]
  );
  const renderedWorkspaceColumnRatiosByRow = useMemo<Record<number, number[]>>(() => {
    return { 0: normalizeRatios(stackedWorkspaceRatios, renderedWorkspaceRows[0]?.length || 0) };
  }, [renderedWorkspaceRows, stackedWorkspaceRatios]);
  const capturedWorkspaceLayout = workspaceLayoutTree;
  const activeWorkspaceLayout = useMemo(
    () => savedWorkspaceLayouts.find(layout => layout.id === activeWorkspaceLayoutId) || null,
    [activeWorkspaceLayoutId, savedWorkspaceLayouts]
  );
  const currentWorkspaceLayoutSignature = useMemo(
    () => getWorkspaceLayoutSignature(workspacePanels, normalizedWorkspaceTileOrder, capturedWorkspaceLayout),
    [capturedWorkspaceLayout, normalizedWorkspaceTileOrder, workspacePanels]
  );
  const activeWorkspaceLayoutSignature = useMemo(
    () =>
      activeWorkspaceLayout
        ? getWorkspaceLayoutSignature(
            activeWorkspaceLayout.panels,
            activeWorkspaceLayout.tileOrder,
            activeWorkspaceLayout.layout
          )
        : null,
    [activeWorkspaceLayout]
  );
  const isActiveWorkspaceLayoutDirty = Boolean(
    activeWorkspaceLayout && activeWorkspaceLayoutSignature !== currentWorkspaceLayoutSignature
  );
  const workspaceSnapTileCount = workspaceTiles.length + (workspaceDragKind === 'new' ? 1 : 0);
  const allWorkspaceSnapTemplates = useMemo(
    () => [...WORKSPACE_SNAP_TEMPLATES, ...customWorkspaceSnapTemplates],
    [customWorkspaceSnapTemplates]
  );
  const workspaceSnapTemplates = useMemo(
    () => getWorkspaceSnapTemplates(workspaceSnapTileCount, allWorkspaceSnapTemplates),
    [allWorkspaceSnapTemplates, workspaceSnapTileCount]
  );

  // Resizable panels hook
  const { topHeight, bottomHeight, handleMouseDown, handleTouchStart, containerRef, isDragging } = useResizablePanels({
    initialTopHeight: 60,
    minTopHeight: 20,
    minBottomHeight: 20,
    storageKey: getConnectionStorageKey('robo-boy-panel-split', storageScope),
  });

  useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      writeConnectionStorage(WORKSPACE_PANELS_KEY, JSON.stringify(workspacePanels), storageScope);
    }, WORKSPACE_PERSIST_DELAY_MS);
    return () => window.clearTimeout(timeoutId);
  }, [storageScope, workspacePanels]);

  useEffect(() => {
    return () => writeConnectionStorage(WORKSPACE_PANELS_KEY, JSON.stringify(workspacePanelsRef.current), storageScope);
  }, [storageScope]);

  useEffect(() => {
    writeConnectionStorage(
      MOBILE_WORKSPACE_PANELS_KEY,
      JSON.stringify(mobileWorkspacePanels.slice(0, 2)),
      storageScope
    );
  }, [mobileWorkspacePanels, storageScope]);

  useEffect(() => {
    writeConnectionStorage(MOBILE_SPLIT_VIEW_KEY, String(isMobileSplitView), storageScope);
  }, [isMobileSplitView, storageScope]);

  useEffect(() => {
    if (isLargeScreen) {
      setRetainStandardMobileLayout(false);
    } else if (isStandardBtExecuting) {
      setRetainStandardMobileLayout(true);
    }
  }, [isLargeScreen, isStandardBtExecuting]);

  useEffect(() => {
    writeConnectionStorage(WORKSPACE_LAYOUT_KEY, JSON.stringify(workspaceLayout), storageScope);
  }, [storageScope, workspaceLayout]);

  useEffect(() => {
    writeConnectionStorage(WORKSPACE_OPEN_KEY, String(isWorkspaceOpen), storageScope);
  }, [isWorkspaceOpen, storageScope]);

  useEffect(() => {
    writeConnectionStorage(WORKSPACE_CUSTOM_TEMPLATES_KEY, JSON.stringify(customWorkspaceSnapTemplates), storageScope);
  }, [customWorkspaceSnapTemplates, storageScope]);

  useEffect(() => {
    writeConnectionStorage(WORKSPACE_SAVED_LAYOUTS_KEY, JSON.stringify(savedWorkspaceLayouts), storageScope);
  }, [savedWorkspaceLayouts, storageScope]);

  useEffect(() => {
    if (activeWorkspaceLayoutId) {
      writeConnectionStorage(WORKSPACE_ACTIVE_LAYOUT_KEY, activeWorkspaceLayoutId, storageScope);
    } else {
      removeConnectionStorage(WORKSPACE_ACTIVE_LAYOUT_KEY, storageScope);
    }
  }, [activeWorkspaceLayoutId, storageScope]);

  useEffect(() => {
    if (activeWorkspaceLayoutId && !savedWorkspaceLayouts.some(layout => layout.id === activeWorkspaceLayoutId)) {
      setActiveWorkspaceLayoutId(null);
    }
  }, [activeWorkspaceLayoutId, savedWorkspaceLayouts]);

  useEffect(() => {
    const normalizedOrder = normalizeWorkspaceTileOrder(
      workspaceTileOrder,
      workspacePanels.map(panel => panel.id)
    );
    if (normalizedOrder.join('|') !== workspaceTileOrder.join('|')) {
      setWorkspaceTileOrder(normalizedOrder);
      return;
    }
    writeConnectionStorage(WORKSPACE_TILE_ORDER_KEY, JSON.stringify(normalizedOrder), storageScope);
  }, [storageScope, workspacePanels, workspaceTileOrder]);

  useEffect(() => {
    if (!isActive) return;
    if (!window.matchMedia) return;

    const mediaQuery = window.matchMedia(DESKTOP_WORKSPACE_QUERY);
    const handleMediaChange = (event: MediaQueryListEvent) => {
      setIsLargeScreen(event.matches);
    };

    setIsLargeScreen(mediaQuery.matches);
    mediaQuery.addEventListener('change', handleMediaChange);

    return () => {
      mediaQuery.removeEventListener('change', handleMediaChange);
    };
  }, [isActive]);

  useEffect(() => {
    if (!isActive) return;
    if (!window.matchMedia) return;
    const mediaQuery = window.matchMedia(STACKED_WORKSPACE_QUERY);
    const handleMediaChange = (event: MediaQueryListEvent) => setIsWorkspaceStacked(event.matches);
    setIsWorkspaceStacked(mediaQuery.matches);
    mediaQuery.addEventListener('change', handleMediaChange);
    return () => mediaQuery.removeEventListener('change', handleMediaChange);
  }, [isActive]);

  useEffect(() => {
    if (!isActive || !isWorkspaceStacked) return;

    // The mobile layout combines panels that may have belonged to different
    // desktop rows. Start it at the top and notify canvas-based children only
    // after that new geometry has committed.
    if (workspaceRef.current) workspaceRef.current.scrollTop = 0;
    workspaceInteractionRef.current = null;
    setIsWorkspaceResizing(false);

    const id = window.setTimeout(() => window.dispatchEvent(new Event('resize')), 0);
    return () => window.clearTimeout(id);
  }, [isActive, isWorkspaceStacked]);

  useEffect(() => {
    if (!isActive || !isWorkspaceTemplateMenuOpen) return;

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (
        target instanceof Node &&
        workspaceTemplateControlRef.current &&
        !workspaceTemplateControlRef.current.contains(target)
      ) {
        setIsWorkspaceTemplateMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [isActive, isWorkspaceTemplateMenuOpen]);

  useEffect(() => {
    if (!isActive || !isWorkspaceAddMenuOpen) return;

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target;
      const clickedToolbarMenu = target instanceof Node && Boolean(workspaceAddControlRef.current?.contains(target));
      const clickedReplaceMenu = target instanceof Node && Boolean(workspaceReplaceMenuRef.current?.contains(target));
      const clickedEmptyMenu = target instanceof Node && Boolean(workspaceEmptyAddControlRef.current?.contains(target));
      if (target instanceof Node && !clickedToolbarMenu && !clickedReplaceMenu && !clickedEmptyMenu) {
        setIsWorkspaceAddMenuOpen(false);
        setWorkspaceReplaceMenuStyle(null);
        if (workspaceReplacementPanelId) setWorkspaceReplacementPanelId(null);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [isActive, isWorkspaceAddMenuOpen, workspaceReplacementPanelId]);

  // The toolbar catalog hangs below its button inside a pane that hides its overflow, so a menu
  // taller than the room beneath that button is cropped instead of scrolled, and its stylesheet
  // height cannot account for how far down the screen the menu starts. Measuring the room keeps
  // the whole list reachable.
  useEffect(() => {
    if (!isActive || !isWorkspaceAddMenuOpen || workspaceReplacementPanelId) {
      setWorkspaceAddMenuMaxHeight(null);
      return;
    }

    const measureAvailableHeight = () => {
      // In an empty workspace the catalog opens from the button in the middle, inside a workspace that clips it.
      const emptyButton = isWorkspaceEmpty ? workspaceEmptyAddButtonRef.current : null;
      if (emptyButton) {
        const bounds = workspaceRef.current?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
        const button = emptyButton.getBoundingClientRect();
        const spare = WORKSPACE_MENU_GAP + WORKSPACE_MENU_MARGIN + WORKSPACE_MENU_CHROME;
        const below = bounds.bottom - button.bottom - spare;
        const above = button.top - bounds.top - spare;
        const opensUp = below < WORKSPACE_MENU_COMFORT && above > below;
        setWorkspaceAddMenuOpensUp(opensUp);
        setWorkspaceAddMenuMaxHeight(Math.max(WORKSPACE_MENU_MIN_HEIGHT, opensUp ? above : below));
        return;
      }
      const control = workspaceAddControlRef.current;
      if (!control) return;
      const room =
        window.innerHeight -
        control.getBoundingClientRect().bottom -
        WORKSPACE_MENU_GAP -
        WORKSPACE_MENU_MARGIN -
        WORKSPACE_MENU_CHROME;
      setWorkspaceAddMenuMaxHeight(Math.max(WORKSPACE_MENU_MIN_HEIGHT, room));
    };

    measureAvailableHeight();
    window.addEventListener('resize', measureAvailableHeight);
    return () => window.removeEventListener('resize', measureAvailableHeight);
  }, [isActive, isWorkspaceAddMenuOpen, isWorkspaceEmpty, workspaceReplacementPanelId]);

  useEffect(() => {
    if (!isActive || !workspaceReplacementPanelId) return;

    // The menu is placed against a button and stays where it was put, so anything moving behind
    // it leaves it pointing at nothing. Its own list scrolling is not that: the scroll listener
    // runs on capture and therefore also hears the menu scroll itself, which would shut it the
    // moment someone tried to reach the panels further down.
    const closeReplacementMenu = (event?: Event) => {
      const scrolled = event?.target;
      if (scrolled instanceof Node && workspaceReplaceMenuRef.current?.contains(scrolled)) return;

      setIsWorkspaceAddMenuOpen(false);
      setWorkspaceReplacementPanelId(null);
      setWorkspaceReplaceMenuStyle(null);
    };

    window.addEventListener('resize', closeReplacementMenu);
    window.addEventListener('scroll', closeReplacementMenu, true);
    return () => {
      window.removeEventListener('resize', closeReplacementMenu);
      window.removeEventListener('scroll', closeReplacementMenu, true);
    };
  }, [isActive, workspaceReplacementPanelId]);

  // Keep a chosen topic while it is temporarily unavailable; a refresh must not switch cameras.
  useEffect(() => {
    if (!isConnected) setSelectedCameraTopic('');
    else if (availableCameraTopics.length) {
      setSelectedCameraTopic(
        current => current || availableCameraTopics.find(topic => topic.includes('/image_raw')) || availableCameraTopics[0]
      );
    }
  }, [isConnected, availableCameraTopics]);

  // Connect on mount and disconnect on unmount or when connectionParams change
  useEffect(() => {
    if (connectionParams && !connectionParams.offline) {
      connect(connectionParams);
    }

    // Cleanup function for when the component unmounts or params change
    return () => {
      disconnect();
    };
    // Only re-run effect if connect/disconnect functions or connectionParams change
  }, [connect, disconnect, connectionParams]);

  // Monitor ROS-owned sessions at shell level so a returning user sees the
  // running-tree control before opening (and mounting) the editor.
  useEffect(() => {
    if (!isConnected || !ros || typeof (ros as any).callOnConnection !== 'function') return;
    const monitor = new PersistentBehaviorTreeExecutor(ros);
    persistentBtMonitor.current = monitor;
    const unsubscribe = monitor.subscribe(status => {
      const active = status.state === 'running' || status.state === 'paused';
      if (active) {
        persistentBtSessionId.current = status.sessionId;
        setBtExecution({
          isExecuting: true,
          isPaused: status.state === 'paused',
          treeName: status.treeName || status.tree?.name || 'Behavior tree',
          activeNodeId: status.activeNodeId,
          activeNodeLabel: status.activeNodeLabel || (status.state === 'paused' ? 'Paused' : 'Running'),
          status: status.state === 'paused' ? 'paused' : undefined,
          startedAt: status.startedAt,
          isPersistent: true,
        });
      } else if (persistentBtSessionId.current === status.sessionId) {
        persistentBtSessionId.current = undefined;
        setBtExecution(previous =>
          previous.isPersistent
            ? { ...previous, isExecuting: false, isPaused: false, status: status.error ? 'error' : 'completed' }
            : previous
        );
      }
    });

    return () => {
      unsubscribe();
      if (persistentBtMonitor.current === monitor) persistentBtMonitor.current = null;
    };
  }, [isConnected, ros]);

  // Lazy-mount BT panel on first visit; trigger 3D resize on switch
  useEffect(() => {
    if (!isActive) return;
    if (viewMode === 'behaviorTree') setBtEverMounted(true);
    if (viewMode === 'tfTree') setTfEverMounted(true);
    if (viewMode === '3d') {
      // ResizeObserver needs a tick after display change to read correct dimensions
      const id = setTimeout(() => window.dispatchEvent(new Event('resize')), 50);
      return () => clearTimeout(id);
    }
  }, [isActive, viewMode]);

  useEffect(() => {
    if (!isActive || isLargeScreen) return;
    const hasVisible3dPanel =
      mobileWorkspacePanels[0]?.type === '3d' || (isMobileSplitView && mobileWorkspacePanels[1]?.type === '3d');
    if (!hasVisible3dPanel) return;

    const id = setTimeout(() => window.dispatchEvent(new Event('resize')), 50);
    return () => clearTimeout(id);
  }, [isActive, isLargeScreen, isMobileSplitView, mobileWorkspacePanels]);

  const handleInternalDisconnect = () => {
    if (!btExecution.isPersistent) btExecutionControls.current?.stop();
    // App deactivates this workspace before removing its connection owner. Keeping the socket alive
    // for that first render lets every panel cleanup publish neutral values and unadvertise safely.
    onDisconnect();
  };

  // A bridge that went away is the usual reason to want the whole app restarted, when the same
  // parameters are still here and the hook only needs asking again.
  const handleReconnect = () => {
    if (!connectionParams.offline) connect(connectionParams);
  };

  // What a panel that needs the robot says while it has none.
  const waitingForRobot = robotPending ? 'Connecting to ROS...' : 'Not connected to the robot';

  const connectionStatusLabel = connectionParams.offline ? 'Local replay · no robot connection' : {
    connected: 'Status: Connected',
    connecting: 'Status: Connecting',
    disconnected: 'Status: Disconnected. Click to reconnect',
  }[connectionStatus];

  useEffect(() => {
    if (isConnected) saveRecentConnection(connectionParams);
  }, [connectionParams, isConnected]);

  // --- Handlers for Modular Panels ---
  const handleSelectPanel = (id: string) => {
    setSelectedPanelId(id);
    setIsAddPanelMenuOpen(false); // Close menu when selecting existing panel
  };

  const handleAddPanelToggle = () => {
    setIsAddPanelMenuOpen(prev => !prev);
  };

  const handleAddCustomPanel = (layoutId: string) => {
    const gamepadItem = getGamepadLayout(layoutId);
    const existingPanel = activePanels.find(panel => panel.layoutId === layoutId);
    if (existingPanel) {
      setSelectedPanelId(existingPanel.id);
      setIsAddPanelMenuOpen(false);
      return;
    }

    const newPanel: ActivePanel = {
      id: generateUniqueId('panel'),
      type: GamepadType.Custom,
      name: gamepadItem?.name || 'Custom Gamepad',
      layoutId,
    };
    setActivePanels(prev => [...prev, newPanel]);
    setSelectedPanelId(newPanel.id); // Select the newly added panel
    setIsAddPanelMenuOpen(false); // Close the menu
  };

  const handleRemovePanel = (idToRemove: string) => {
    setActivePanels(prev => {
      const newPanels = prev.filter(panel => panel.id !== idToRemove);
      // If the removed panel was selected, select the first remaining panel or null
      if (selectedPanelId === idToRemove) {
        setSelectedPanelId(newPanels.length > 0 ? newPanels[0].id : null);
      }
      return newPanels;
    });
    setIsAddPanelMenuOpen(false); // Close menu if open
  };

  const handleCloseMenu = () => {
    setIsAddPanelMenuOpen(false);
  };

  const handleOpenCustomEditor = (layoutId?: string) => {
    setEditorSession({
      mode: layoutId ? 'edit' : 'create',
      initialLayout: layoutId ? getGamepadLayout(layoutId)?.layout || null : null,
    });
    setIsAddPanelMenuOpen(false);
  };

  const handleOpenTemplate = (layoutId: string) => {
    const template = cloneGamepadTemplate(layoutId);
    if (!template) return;
    setEditorSession({ mode: 'template', initialLayout: template });
    setIsAddPanelMenuOpen(false);
  };

  const handleCloseCustomEditor = () => {
    setEditorSession(null);
    setWorkspacePadEditorTargetId(null);
  };

  const handleSaveCustomGamepad = (layout: CustomGamepadLayout) => {
    const mode = editorSession?.mode || 'create';
    setActivePanels(prev => {
      const result = applySavedGamepadToPanels({
        panels: prev,
        selectedPanelId,
        layout,
        mode,
        createPanel: savedLayout => ({
          id: generateUniqueId('panel'),
          type: GamepadType.Custom,
          name: savedLayout.name,
          layoutId: savedLayout.id,
        }),
      });
      setSelectedPanelId(result.selectedPanelId);
      return result.panels;
    });
    if (workspacePadEditorTargetId) {
      setWorkspacePanels(prev =>
        prev.map(panel => (panel.id === workspacePadEditorTargetId ? { ...panel, layoutId: layout.id } : panel))
      );
      setMobileWorkspacePanels(prev =>
        prev.map(panel => (panel.id === workspacePadEditorTargetId ? { ...panel, layoutId: layout.id } : panel))
      );
    }
    setIsAddPanelMenuOpen(false);
    setWorkspacePadEditorTargetId(null);
    // Trigger refresh of custom gamepad list in AddPanelMenu
    setCustomGamepadRefreshKey(prev => prev + 1);
  };

  /**
   * Where a tagged resource takes the user when they click it in the transcript, or null when it has
   * nowhere to go. Only something already on screen counts: a saved Pad or a ROS topic has no view
   * waiting for it, and a tag that leads nowhere should not look clickable.
   */
  const assistantResourceTarget = useCallback((resourceId: string): { workspaceIndex: number } | { panelId: string } | null => {
    const layoutId = resourceId.match(/^pad:(.+)$/)?.[1];
    const panelId = resourceId.match(/^workspace:panel:(?:mobile:)?(.+)$/)?.[1];

    const workspaceIndex = workspacePanelsRef.current.findIndex(panel =>
      (panelId !== undefined && panel.id === panelId) || (layoutId !== undefined && panel.type === 'pad' && panel.layoutId === layoutId)
    );
    if (workspaceIndex >= 0) return { workspaceIndex };

    const active = activePanels.find(panel =>
      (panelId !== undefined && panel.id === panelId) || (layoutId !== undefined && panel.layoutId === layoutId)
    );
    return active ? { panelId: active.id } : null;
  }, [activePanels]);

  const canOpenAssistantResource = useCallback(
    (resourceId: string) => assistantResourceTarget(resourceId) !== null,
    [assistantResourceTarget]
  );

  const handleOpenAssistantResource = useCallback((resourceId: string): boolean => {
    const target = assistantResourceTarget(resourceId);
    if (!target) return false;
    if ('workspaceIndex' in target) setActiveMobileWindowIndex(Math.min(target.workspaceIndex, 1));
    else setSelectedPanelId(target.panelId);
    return true;
  }, [assistantResourceTarget]);

  const handleReviewAssistantPad = useCallback((layout: CustomGamepadLayout) => {
    const existing = loadGamepadLibrary().some(item => item.id === layout.id || item.layout.id === layout.id);
    const matchingWorkspacePanel = workspacePanelsRef.current.find(panel => panel.type === 'pad' && panel.layoutId === layout.id);
    setWorkspacePadEditorTargetId(matchingWorkspacePanel?.id ?? null);
    setEditorSession({ mode: existing ? 'edit' : 'create', initialLayout: layout });
  }, []);

  const handleCustomGamepadDeleted = (layoutId: string) => {
    setActivePanels(prev => {
      const remainingPanels = prev.filter(panel => panel.layoutId !== layoutId);
      if (!remainingPanels.some(panel => panel.id === selectedPanelId)) {
        setSelectedPanelId(remainingPanels[0]?.id || null);
      }
      return remainingPanels;
    });
    // Trigger refresh of custom gamepad list in AddPanelMenu
    setCustomGamepadRefreshKey(prev => prev + 1);
  };
  // --- End Panel Handlers ---

  const replaceWorkspacePanel = (
    panelId: string,
    type: WorkspacePanelType,
    options?: { cameraTopic?: string; layoutId?: string; title?: string }
  ) => {
    setWorkspacePanels(prev =>
      prev.map(panel =>
        panel.id === panelId
          ? {
              ...panel,
              type,
              title: options?.title || panelCatalogById.get(type)?.name || getWorkspaceTitle(type),
              cameraTopic:
                type === 'camera'
                  ? options?.cameraTopic || panel.cameraTopic || selectedCameraTopic || availableCameraTopics[0]
                  : undefined,
              layoutId: type === 'pad' ? options?.layoutId || panel.layoutId || gamepadLibrary[0]?.id : undefined,
              panelState: panel.type === type ? panel.panelState : undefined,
              approvedRosTopics: panel.type === type ? panel.approvedRosTopics : undefined,
            }
          : panel
      )
    );
  };

  // The first panel sends the empty workspace's button flying into the toolbar's add button, which
  // stays asleep until the button lands in it: from then on, that is where panels come from. The
  // panel itself appears once the flight is over.
  const firstPanelAddRef = useRef<() => void>();
  const addAfterFirstPanelFlight = (add: () => void) => {
    const from = isWorkspaceEmpty ? workspaceEmptyAddButtonRef.current?.getBoundingClientRect() : undefined;
    const to = workspaceAddButtonRef.current?.getBoundingClientRect();
    const reduceMotion = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!from || !to || reduceMotion || firstPanelFlight || typeof document.body.animate !== 'function') {
      add();
      return;
    }
    firstPanelAddRef.current = add;
    setIsWorkspaceAddMenuOpen(false);
    setFirstPanelFlight({ from, to, landed: false });
  };
  const handleFirstPanelLanded = useCallback(() => {
    setFirstPanelFlight(flight => flight && { ...flight, landed: true });
    setIsWorkspaceAddButtonLanding(true);
  }, []);
  const handleFirstPanelFlightDone = useCallback(() => {
    const add = firstPanelAddRef.current;
    firstPanelAddRef.current = undefined;
    setFirstPanelFlight(null);
    add?.();
  }, []);
  const isWorkspaceAddButtonAsleep = firstPanelFlight ? !firstPanelFlight.landed : isWorkspaceEmpty;

  const handleAddWorkspacePanel = (
    type: WorkspacePanelType,
    insertIndex?: number,
    snapTemplate?: WorkspaceSnapTemplate,
    options?: { cameraTopic?: string; layoutId?: string; title?: string; explorer?: ExplorerOpenRequest; originId?: string }
  ) => {
    setIsWorkspaceOpen(true);
    if (options?.explorer && !isDesktopWorkspace) {
      const target = mobileWorkspacePanels.find(panel => panel.id !== options.originId && panel.type === type)
        ?? mobileWorkspacePanels.find(panel => panel.id !== options.originId);
      if (target) {
        const replacement = explorerReplacement(target, options.explorer);
        setMobileWorkspacePanels(previous => previous.map(panel => panel.id === target.id ? replacement : panel));
        setMobileSecondaryEverMounted(true); setIsMobileSplitView(true);
        setActiveMobileWindowIndex(mobileWorkspacePanels.findIndex(panel => panel.id === target.id));
        return target.id;
      }
    }
    if (workspaceReplacementPanelId && !options) {
      replaceWorkspacePanel(workspaceReplacementPanelId, type);
      setWorkspaceReplacementPanelId(null);
      setWorkspaceReplaceMenuStyle(null);
      setIsWorkspaceAddMenuOpen(false);
      setIsWorkspaceTemplateMenuOpen(false);
      return;
    }
    const isWorkspaceFull = isWorkspaceStacked && workspacePanels.length >= 2;
    const requestedCamera = options?.explorer?.cameraOptions && cameraValuesFor(undefined, options.explorer.cameraOptions);
    if (type === 'camera' && requestedCamera) {
      const matching = workspacePanels.find(panel => panel.type === 'camera' && panel.cameraTopic === options?.cameraTopic &&
        ['imageSource', 'streamQuality', 'whepUrl'].every(key => panel.panelState?.values[key] === requestedCamera[key]));
      if (matching) { setLastAddedWorkspacePanelId(matching.id); return matching.id; }
    }
    // The Explorer reuses an open panel of the requested kind, adding to its settings. A camera
    // gets its own new tile while there is room, so the view already on screen is not switched.
    const explorerExisting = options?.explorer && explorerTargetIn(workspacePanels, type, options.originId);
    if (options?.explorer && (isWorkspaceFull || (explorerExisting && type !== 'camera'))) {
      const target = explorerExisting || workspacePanels.find(panel => panel.id !== options.originId);
      if (target) {
        const replacement = explorerReplacement(target, options.explorer);
        setWorkspacePanels(previous => previous.map(panel => panel.id === target.id ? replacement : panel));
      }
      setIsWorkspaceAddMenuOpen(false);
      setIsWorkspaceTemplateMenuOpen(false);
      return;
    }
    if (isWorkspaceFull) {
      setIsWorkspaceAddMenuOpen(false);
      setIsWorkspaceTemplateMenuOpen(false);
      return;
    }
    const selectedPadPanel = selectedPanelId ? activePanels.find(panel => panel.id === selectedPanelId) : null;
    const newPanel = createWorkspacePanel(
      { type },
      {
        cameraTopic: options?.cameraTopic || selectedCameraTopic || availableCameraTopics[0],
        layoutId: options?.layoutId || selectedPadPanel?.layoutId || gamepadLibrary[0]?.id,
        title: options?.title || panelCatalogById.get(type)?.name,
      }
    );
    if (options?.explorer) configureExplorerTarget(newPanel, options.explorer);
    setWorkspacePanels(prev => {
      const nextPanels = [...prev];
      nextPanels.push(newPanel);
      setWorkspaceTileOrder(prevOrder => {
        const nextOrder = normalizeWorkspaceTileOrder(
          prevOrder,
          prev.map(panel => panel.id)
        );
        nextOrder.splice(
          typeof insertIndex === 'number' ? clamp(insertIndex, 0, nextOrder.length) : nextOrder.length,
          0,
          newPanel.id
        );
        if (snapTemplate) {
          setWorkspaceLayout(createWorkspaceLayoutFromTemplate(snapTemplate, nextOrder));
        } else {
          setWorkspaceLayout(createWorkspaceLayoutFromRows(buildWorkspaceRows(nextOrder)));
        }
        return nextOrder;
      });
      setLastAddedWorkspacePanelId(newPanel.id);
      return nextPanels;
    });
    setIsWorkspaceAddMenuOpen(false);
    setIsWorkspaceTemplateMenuOpen(false);
    setWorkspaceReplaceMenuStyle(null);
    return newPanel.id;
  };

  const handleWorkspaceDragStart = (event: React.DragEvent<HTMLButtonElement>, type: WorkspacePanelType) => {
    if (isWorkspaceStacked && workspacePanels.length >= 2) {
      event.preventDefault();
      return;
    }
    const payload: WorkspaceDraft = { type };
    event.dataTransfer.setData(WORKSPACE_DRAG_FORMAT, JSON.stringify(payload));
    event.dataTransfer.effectAllowed = 'copy';
    setIsWorkspaceOpen(true);
    setIsWorkspaceDragActive(true);
    setWorkspaceDragKind('new');
  };

  const handleWorkspaceDragEnd = () => {
    setIsWorkspaceDragActive(false);
    setWorkspaceDragKind(null);
    setWorkspaceSnapTarget(null);
    setWorkspaceDropPlacement(null);
  };

  const applyWorkspaceTileMove = (tileId: string, placement: WorkspaceDropPlacement) => {
    if (placement.mode === 'tile' && placement.targetTileId === tileId) return;
    setWorkspaceLayout(previous => {
      const current = normalizeWorkspaceLayout(previous, normalizedWorkspaceTileOrder);
      const next = placeWorkspaceLayoutTile(current.root, tileId, placement);
      setWorkspaceTileOrder(getWorkspaceLayoutTileIds(next.root));
      return next;
    });
  };

  const handleWorkspaceTilePointerDown = (event: React.PointerEvent<HTMLElement>, tileId: string) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest('button, input, select, textarea, a')) return;
    workspaceMovePointerRef.current = {
      tileId,
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      dragging: false,
    };
  };

  const handleWorkspaceDragOver = (event: React.DragEvent<HTMLDivElement>) => {
    if (event.dataTransfer.types.includes(WORKSPACE_DRAG_FORMAT)) {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      setWorkspaceSnapTarget(null);
      setWorkspaceDropPlacement(getWorkspaceDropPlacement(event.clientX, event.clientY));
    }
  };

  const handleWorkspaceDragLeave = (event: React.DragEvent<HTMLDivElement>) => {
    const nextTarget = event.relatedTarget;
    if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) return;
    setWorkspaceDropPlacement(null);
    setWorkspaceSnapTarget(null);
  };

  const getWorkspaceSnapTemplate = (templateId: string) => {
    return allWorkspaceSnapTemplates.find(template => template.id === templateId) || null;
  };

  const handleWorkspaceSnapDragOver = (event: React.DragEvent<HTMLButtonElement>, target: WorkspaceSnapTarget) => {
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'copy';
    setWorkspaceSnapTarget(target);
    setWorkspaceDropPlacement(null);
  };

  const getWorkspaceDropPlacement = (clientX: number, clientY: number): WorkspaceDropPlacement => {
    if (!workspaceRef.current) return { mode: 'end' };

    const cards = Array.from(workspaceRef.current.querySelectorAll<HTMLElement>('.workspace-card'));
    for (const card of cards) {
      const rect = card.getBoundingClientRect();
      const targetTileId = card.dataset.workspaceCardId;
      if (!targetTileId) continue;

      const isWithinCard =
        clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
      if (!isWithinCard) continue;

      const x = clientX - rect.left;
      const y = clientY - rect.top;
      const horizontalDepth = clamp(rect.width * 0.3, 44, 96);
      const verticalDepth = clamp(rect.height * 0.34, 52, 120);
      const candidates: Array<{ edge: WorkspaceDropEdge; distance: number }> = [];
      if (x <= horizontalDepth) candidates.push({ edge: 'left', distance: x / horizontalDepth });
      if (rect.width - x <= horizontalDepth)
        candidates.push({ edge: 'right', distance: (rect.width - x) / horizontalDepth });
      if (y <= verticalDepth) candidates.push({ edge: 'top', distance: y / verticalDepth });
      if (rect.height - y <= verticalDepth)
        candidates.push({ edge: 'bottom', distance: (rect.height - y) / verticalDepth });

      candidates.sort((left, right) => left.distance - right.distance);
      return {
        mode: 'tile',
        targetTileId,
        edge: candidates[0]?.edge || (x < rect.width / 2 ? 'left' : 'right'),
      };
    }

    return { mode: 'end' };
  };

  const handleWorkspaceDrop = (event: React.DragEvent<HTMLDivElement>) => {
    const payload = event.dataTransfer.getData(WORKSPACE_DRAG_FORMAT);
    if (!payload) return;

    event.preventDefault();
    setIsWorkspaceDragActive(false);
    setWorkspaceDragKind(null);
    const snapTarget = workspaceSnapTarget;
    setWorkspaceSnapTarget(null);
    const dropPlacement = workspaceDropPlacement || getWorkspaceDropPlacement(event.clientX, event.clientY);
    setWorkspaceDropPlacement(null);
    if (isWorkspaceStacked && workspacePanels.length >= 2) {
      setIsWorkspaceAddMenuOpen(false);
      return;
    }
    try {
      const draft = JSON.parse(payload) as WorkspaceDraft;
      if (!['camera', '3d', 'pad', 'tfTree', 'behaviorTree', 'timeSeries', 'recordReplay', 'dataExplorer'].includes(draft.type)) return;

      addAfterFirstPanelFlight(() => {
        const snapTemplate = snapTarget ? getWorkspaceSnapTemplate(snapTarget.templateId) : null;
        const tileIndex = snapTarget ? snapTarget.zoneIndex : undefined;
        const selectedPadPanel = selectedPanelId ? activePanels.find(panel => panel.id === selectedPanelId) : null;
        const newPanel = createWorkspacePanel(
          { type: draft.type },
          {
            cameraTopic: selectedCameraTopic || availableCameraTopics[0],
            layoutId: selectedPadPanel?.layoutId || gamepadLibrary[0]?.id,
          }
        );

        setWorkspacePanels(prev => [...prev, newPanel]);
        setWorkspaceTileOrder(prevOrder => {
          const currentOrder = normalizeWorkspaceTileOrder(
            prevOrder,
            workspacePanels.map(panel => panel.id)
          );
          if (snapTemplate && typeof tileIndex === 'number') {
            const nextOrder = [...currentOrder];
            nextOrder.splice(clamp(tileIndex, 0, nextOrder.length), 0, newPanel.id);
            setWorkspaceLayout(createWorkspaceLayoutFromTemplate(snapTemplate, nextOrder));
            return nextOrder;
          }

          const currentLayout = normalizeWorkspaceLayout(capturedWorkspaceLayout, currentOrder);
          const nextLayout = placeWorkspaceLayoutTile(currentLayout.root, newPanel.id, dropPlacement);
          setWorkspaceLayout(nextLayout);
          return getWorkspaceLayoutTileIds(nextLayout.root);
        });
        setLastAddedWorkspacePanelId(newPanel.id);
        setIsWorkspaceAddMenuOpen(false);
        setIsWorkspaceTemplateMenuOpen(false);
      });
    } catch (error) {
      console.error('Failed to add dropped workspace panel:', error);
    }
  };

  const updateAdjacentRatios = (ratios: number[], index: number, deltaPixels: number, containerSize: number) => {
    if (index < 0 || index >= ratios.length - 1 || containerSize <= 0) return ratios;

    const nextRatios = [...ratios];
    const combinedRatio = nextRatios[index] + nextRatios[index + 1];
    const minRatio = Math.min(MIN_WORKSPACE_TILE_RATIO, combinedRatio / 2);
    const deltaRatio = deltaPixels / containerSize;
    const leftRatio = clamp(nextRatios[index] + deltaRatio, minRatio, combinedRatio - minRatio);
    nextRatios[index] = leftRatio;
    nextRatios[index + 1] = combinedRatio - leftRatio;
    return nextRatios;
  };

  const handleWorkspaceTreeResizeStart = (
    event: React.PointerEvent<HTMLDivElement>,
    path: string,
    axis: WorkspaceSplitAxis,
    ratio: number
  ) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setIsWorkspaceResizing(true);
    const splitElement = event.currentTarget.closest<HTMLElement>('.workspace-split');
    workspaceInteractionRef.current = {
      mode: 'tree',
      path,
      axis,
      startClientX: event.clientX,
      startClientY: event.clientY,
      containerSize: (axis === 'y' ? splitElement?.clientHeight : splitElement?.clientWidth) || 1,
      startRatio: ratio,
    };
  };

  const handleWorkspaceStackedResizeStart = (event: React.PointerEvent<HTMLDivElement>, index: number) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setIsWorkspaceResizing(true);
    const rowElement = event.currentTarget.closest<HTMLElement>('.workspace-tile-row');
    workspaceInteractionRef.current = {
      mode: 'stacked',
      index,
      startClientX: event.clientX,
      startClientY: event.clientY,
      containerSize: rowElement?.clientHeight || 1,
      startRatios: renderedWorkspaceColumnRatiosByRow[0] || [],
    };
  };

  const applyWorkspaceInteraction = useCallback((clientX: number, clientY: number) => {
    const interaction = workspaceInteractionRef.current;
    if (!interaction) return;

    const deltaX = clientX - interaction.startClientX;
    const deltaY = clientY - interaction.startClientY;

    if (interaction.mode === 'tree') {
      const delta = interaction.axis === 'x' ? deltaX : deltaY;
      const nextRatio = interaction.startRatio + delta / interaction.containerSize;
      setWorkspaceLayout(previous => ({
        version: 2,
        root: updateWorkspaceSplitRatio(previous.root, interaction.path, nextRatio),
      }));
      return;
    }

    const nextRatios = updateAdjacentRatios(
      interaction.startRatios,
      interaction.index,
      deltaY,
      interaction.containerSize
    );
    setStackedWorkspaceRatios(nextRatios);
  }, []);

  const flushPendingWorkspaceResize = useCallback(() => {
    if (workspaceResizeFrameRef.current !== null) {
      window.cancelAnimationFrame(workspaceResizeFrameRef.current);
      workspaceResizeFrameRef.current = null;
    }

    const pendingResize = pendingWorkspaceResizeRef.current;
    pendingWorkspaceResizeRef.current = null;
    if (pendingResize) {
      applyWorkspaceInteraction(pendingResize.clientX, pendingResize.clientY);
    }
  }, [applyWorkspaceInteraction]);

  const updateWorkspaceInteraction = useCallback(
    (clientX: number, clientY: number) => {
      pendingWorkspaceResizeRef.current = { clientX, clientY };
      if (workspaceResizeFrameRef.current !== null) return;

      workspaceResizeFrameRef.current = window.requestAnimationFrame(() => {
        workspaceResizeFrameRef.current = null;
        const pendingResize = pendingWorkspaceResizeRef.current;
        pendingWorkspaceResizeRef.current = null;
        if (pendingResize) {
          applyWorkspaceInteraction(pendingResize.clientX, pendingResize.clientY);
        }
      });
    },
    [applyWorkspaceInteraction]
  );

  const handleWorkspacePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    updateWorkspaceInteraction(event.clientX, event.clientY);
  };

  const handleWorkspacePointerEnd = () => {
    flushPendingWorkspaceResize();
    workspaceInteractionRef.current = null;
    setIsWorkspaceResizing(false);
  };

  useEffect(() => {
    if (!isActive) return;
    const finishMove = (cancelled: boolean) => {
      const move = workspaceMovePointerRef.current;
      workspaceMovePointerRef.current = null;
      if (!move?.dragging) return;

      if (!cancelled) {
        const snapTarget = workspacePointerSnapTargetRef.current;
        const snapTemplate = snapTarget ? getWorkspaceSnapTemplate(snapTarget.templateId) : null;
        if (snapTemplate && snapTarget) {
          const currentOrder = [...normalizedWorkspaceTileOrder];
          const fromIndex = currentOrder.indexOf(move.tileId);
          if (fromIndex >= 0) {
            currentOrder.splice(fromIndex, 1);
            const targetIndex = snapTarget.zoneIndex > fromIndex ? snapTarget.zoneIndex - 1 : snapTarget.zoneIndex;
            currentOrder.splice(clamp(targetIndex, 0, currentOrder.length), 0, move.tileId);
            setWorkspaceTileOrder(currentOrder);
            setWorkspaceLayout(createWorkspaceLayoutFromTemplate(snapTemplate, currentOrder));
          }
        } else {
          applyWorkspaceTileMove(move.tileId, workspacePointerPlacementRef.current || { mode: 'end' });
        }
      }

      suppressWorkspaceHeaderClickRef.current = true;
      window.setTimeout(() => {
        suppressWorkspaceHeaderClickRef.current = false;
      }, 0);
      workspacePointerPlacementRef.current = null;
      workspacePointerSnapTargetRef.current = null;
      setIsWorkspaceDragActive(false);
      setWorkspaceDragKind(null);
      setWorkspaceSnapTarget(null);
      setWorkspaceDropPlacement(null);
    };

    const handlePointerMove = (event: PointerEvent) => {
      const move = workspaceMovePointerRef.current;
      if (!move || event.pointerId !== move.pointerId) return;
      if (!move.dragging) {
        const distance = Math.hypot(event.clientX - move.startClientX, event.clientY - move.startClientY);
        if (distance < 5) return;
        move.dragging = true;
        setIsWorkspaceDragActive(true);
        setWorkspaceDragKind('move');
      }

      event.preventDefault();
      const target = document.elementFromPoint?.(event.clientX, event.clientY) as HTMLElement | null;
      const snapZone = target?.closest<HTMLElement>('.workspace-snap-zone');
      const templateId = snapZone?.dataset.workspaceTemplateId;
      const zoneIndex = Number(snapZone?.dataset.workspaceZoneIndex);
      if (templateId && Number.isInteger(zoneIndex)) {
        const snapTarget = { templateId, zoneIndex };
        workspacePointerSnapTargetRef.current = snapTarget;
        workspacePointerPlacementRef.current = null;
        setWorkspaceSnapTarget(snapTarget);
        setWorkspaceDropPlacement(null);
        return;
      }

      const placement = getWorkspaceDropPlacement(event.clientX, event.clientY);
      workspacePointerPlacementRef.current = placement;
      workspacePointerSnapTargetRef.current = null;
      setWorkspaceSnapTarget(null);
      setWorkspaceDropPlacement(placement);
    };

    const handlePointerUp = (event: PointerEvent) => {
      if (workspaceMovePointerRef.current?.pointerId === event.pointerId) finishMove(false);
    };
    const handlePointerCancel = (event: PointerEvent) => {
      if (workspaceMovePointerRef.current?.pointerId === event.pointerId) finishMove(true);
    };

    document.addEventListener('pointermove', handlePointerMove, { passive: false });
    document.addEventListener('pointerup', handlePointerUp);
    document.addEventListener('pointercancel', handlePointerCancel);
    return () => {
      document.removeEventListener('pointermove', handlePointerMove);
      document.removeEventListener('pointerup', handlePointerUp);
      document.removeEventListener('pointercancel', handlePointerCancel);
    };
  });

  useEffect(() => {
    if (!isActive) return;
    const handlePointerMove = (event: PointerEvent) => {
      updateWorkspaceInteraction(event.clientX, event.clientY);
    };
    const handleMouseMove = (event: MouseEvent) => {
      updateWorkspaceInteraction(event.clientX, event.clientY);
    };
    const handlePointerEnd = () => {
      flushPendingWorkspaceResize();
      workspaceInteractionRef.current = null;
      setIsWorkspaceResizing(false);
    };

    document.addEventListener('pointermove', handlePointerMove);
    document.addEventListener('pointerup', handlePointerEnd);
    document.addEventListener('pointercancel', handlePointerEnd);
    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handlePointerEnd);

    return () => {
      document.removeEventListener('pointermove', handlePointerMove);
      document.removeEventListener('pointerup', handlePointerEnd);
      document.removeEventListener('pointercancel', handlePointerEnd);
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handlePointerEnd);
    };
  }, [flushPendingWorkspaceResize, isActive, updateWorkspaceInteraction]);

  useEffect(
    () => () => {
      if (workspaceResizeFrameRef.current !== null) {
        window.cancelAnimationFrame(workspaceResizeFrameRef.current);
        workspaceResizeFrameRef.current = null;
      }
      pendingWorkspaceResizeRef.current = null;
    },
    []
  );

  const handleRemoveWorkspacePanel = (panelId: string) => {
    setWorkspacePanels(prev => prev.filter(panel => panel.id !== panelId));
    setWorkspaceTileOrder(prev => prev.filter(id => id !== panelId));
    setWorkspaceLayout(previous => ({
      version: 2,
      root: removeWorkspaceLayoutTile(previous.root, panelId),
    }));
  };

  const handleRemoveWorkspaceTile = (tile: WorkspaceTile) => {
    if (tile.kind === 'panel') {
      handleRemoveWorkspacePanel(tile.panel.id);
      return;
    }

    setWorkspaceTileOrder(prev => prev.filter(id => id !== tile.id));
    setWorkspaceLayout(previous => ({
      version: 2,
      root: removeWorkspaceLayoutTile(previous.root, tile.id),
    }));
  };

  const handleWorkspaceCameraTopicChange = (panelId: string, cameraTopic: string) => {
    setWorkspacePanels(prev => prev.map(panel => (panel.id === panelId ? { ...panel, cameraTopic } : panel)));
    setMobileWorkspacePanels(prev => prev.map(panel => (panel.id === panelId ? { ...panel, cameraTopic } : panel)));
  };

  const handleWorkspaceCameraSettingsChange = (panelId: string, patch: NonNullable<WorkspacePanel['panelState']>['values']) => {
    const update = (previous: WorkspacePanel[]) =>
      previous.map(candidate =>
        candidate.id === panelId
          ? { ...candidate, panelState: { schemaVersion: 1 as const, panelId: candidate.type, values: { ...(candidate.panelState?.values ?? {}), ...patch } } }
          : candidate
      );
    setWorkspacePanels(update);
    setMobileWorkspacePanels(update);
  };

  const handleWorkspacePadLayoutChange = (panelId: string, layoutId: string) => {
    setWorkspacePanels(prev => prev.map(panel => (panel.id === panelId ? { ...panel, layoutId } : panel)));
    setMobileWorkspacePanels(prev => prev.map(panel => (panel.id === panelId ? { ...panel, layoutId } : panel)));
    setWorkspacePadTransferNotice(prev => {
      if (!prev[panelId]) return prev;
      const { [panelId]: _removed, ...rest } = prev;
      return rest;
    });
  };

  const handleOpenWorkspacePadMenu = (panelId: string) => {
    setWorkspacePadMenu({ panelId });
  };

  const handleExportWorkspacePad = (panel: WorkspacePanel) => {
    if (!panel.layoutId) return;

    const selectedGamepad = gamepadLibrary.find(
      item => !item.isDefault && (item.id === panel.layoutId || item.layout.id === panel.layoutId)
    );
    const exported = selectedGamepad ? downloadGamepadLayout(selectedGamepad.id) : false;
    setWorkspacePadTransferNotice(prev => ({
      ...prev,
      [panel.id]: exported
        ? { type: 'success', message: 'Pad exported' }
        : { type: 'error', message: 'Only custom pads can be exported' },
    }));
  };

  const handleImportWorkspacePad = async (panelId: string, event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    const result = await importGamepadFile(file);
    if (!result.success) {
      setWorkspacePadTransferNotice(prev => ({
        ...prev,
        [panelId]: {
          type: 'error',
          message: result.errors.join(' ') || 'Unable to import pad',
        },
      }));
      return;
    }

    const importedLayoutId = Object.values(result.idMap)[0];
    if (importedLayoutId) {
      setWorkspacePanels(prev =>
        prev.map(panel => (panel.id === panelId ? { ...panel, layoutId: importedLayoutId } : panel))
      );
      setMobileWorkspacePanels(prev =>
        prev.map(panel => (panel.id === panelId ? { ...panel, layoutId: importedLayoutId } : panel))
      );
    }
    setCustomGamepadRefreshKey(prev => prev + 1);
    setWorkspacePadTransferNotice(prev => ({
      ...prev,
      [panelId]: {
        type: result.errors.length > 0 ? 'error' : 'success',
        message:
          result.errors.length > 0
            ? `Imported ${result.imported} pad(s). ${result.errors.join(' ')}`
            : `Imported ${result.imported} pad${result.imported === 1 ? '' : 's'}`,
      },
    }));

    if (result.errors.length === 0) {
      clearTimeout(workspacePadNoticeTimeoutRefs.current[panelId]);
      workspacePadNoticeTimeoutRefs.current[panelId] = setTimeout(() => {
        setWorkspacePadTransferNotice(prev => {
          const { [panelId]: _dismissedNotice, ...remainingNotices } = prev;
          return remainingNotices;
        });
        delete workspacePadNoticeTimeoutRefs.current[panelId];
      }, 2500);
    }
  };

  const handleDeleteWorkspacePad = (panel: WorkspacePanel) => {
    if (!panel.layoutId) return;

    const selectedGamepad = gamepadLibrary.find(
      item => !item.isDefault && (item.id === panel.layoutId || item.layout.id === panel.layoutId)
    );
    if (!selectedGamepad) {
      setWorkspacePadTransferNotice(prev => ({
        ...prev,
        [panel.id]: { type: 'error', message: 'Only custom pads can be deleted' },
      }));
      return;
    }

    const deletedLayoutIds = new Set([selectedGamepad.id, selectedGamepad.layout.id]);
    const fallbackLayoutId =
      gamepadLibrary.find(item => !deletedLayoutIds.has(item.id) && !deletedLayoutIds.has(item.layout.id))?.id || '';
    const deleted = deleteCustomGamepad(selectedGamepad.id);
    if (!deleted) {
      setWorkspacePadTransferNotice(prev => ({
        ...prev,
        [panel.id]: { type: 'error', message: 'Unable to delete this pad' },
      }));
      return;
    }

    setActivePanels(prev => {
      const remainingPanels = prev.filter(
        activePanel => !activePanel.layoutId || !deletedLayoutIds.has(activePanel.layoutId)
      );
      if (!remainingPanels.some(activePanel => activePanel.id === selectedPanelId)) {
        setSelectedPanelId(remainingPanels[0]?.id || null);
      }
      return remainingPanels;
    });
    setWorkspacePanels(prev =>
      prev.map(workspacePanel =>
        workspacePanel.layoutId && deletedLayoutIds.has(workspacePanel.layoutId)
          ? { ...workspacePanel, layoutId: fallbackLayoutId || undefined }
          : workspacePanel
      )
    );
    setMobileWorkspacePanels(prev =>
      prev.map(workspacePanel =>
        workspacePanel.layoutId && deletedLayoutIds.has(workspacePanel.layoutId)
          ? { ...workspacePanel, layoutId: fallbackLayoutId || undefined }
          : workspacePanel
      )
    );
    setCustomGamepadRefreshKey(prev => prev + 1);
    setWorkspacePadTransferNotice(prev => ({
      ...prev,
      [panel.id]: { type: 'success', message: 'Pad deleted' },
    }));
  };

  const handleOpenWorkspacePadEditor = (panelId: string, layoutId?: string) => {
    setWorkspacePadEditorTargetId(panelId);
    if (!layoutId) {
      handleOpenCustomEditor();
      return;
    }

    const gamepad = gamepadLibrary.find(item => item.id === layoutId || item.layout.id === layoutId);
    if (gamepad?.isDefault) {
      handleOpenTemplate(gamepad.id);
      return;
    }

    handleOpenCustomEditor(layoutId);
  };

  const createSavedWorkspaceSnapshot = (title: string, existingLayout?: SavedWorkspaceLayout): SavedWorkspaceLayout => {
    const now = new Date().toISOString();
    const panels = workspacePanels.map(withoutApprovedRosTopics);
    const tileOrder = normalizeWorkspaceTileOrder(
      normalizedWorkspaceTileOrder,
      panels.map(panel => panel.id)
    );

    return {
      id: existingLayout?.id || `workspace-layout-${Date.now()}`,
      title,
      panels,
      tileOrder,
      layout: capturedWorkspaceLayout,
      createdAt: existingLayout?.createdAt || now,
      updatedAt: now,
    };
  };

  const getNextWorkspaceLayoutTitle = () => `Workspace ${savedWorkspaceLayouts.length + 1}`;

  const handleSaveWorkspaceLayout = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (workspaceTiles.length === 0) return;

    const existingLayout = activeWorkspaceLayout || undefined;
    const title = workspaceLayoutName.trim() || existingLayout?.title || getNextWorkspaceLayoutTitle();
    const savedLayout = createSavedWorkspaceSnapshot(title, existingLayout);

    setSavedWorkspaceLayouts(prev => {
      if (!existingLayout) return [...prev, savedLayout];
      return prev.map(layout => (layout.id === existingLayout.id ? savedLayout : layout));
    });
    setActiveWorkspaceLayoutId(savedLayout.id);
    setWorkspaceLayoutName('');
  };

  const handleSaveWorkspaceLayoutAsNew = () => {
    if (workspaceTiles.length === 0) return;

    const title = workspaceLayoutName.trim() || getNextWorkspaceLayoutTitle();
    const savedLayout = createSavedWorkspaceSnapshot(title);
    setSavedWorkspaceLayouts(prev => [...prev, savedLayout]);
    setActiveWorkspaceLayoutId(savedLayout.id);
    setWorkspaceLayoutName('');
  };

  const handleDeleteSavedWorkspaceLayout = (layoutId: string) => {
    setSavedWorkspaceLayouts(prev => prev.filter(layout => layout.id !== layoutId));
    if (activeWorkspaceLayoutId === layoutId) {
      setActiveWorkspaceLayoutId(null);
    }
  };

  const handleLoadSavedWorkspaceLayout = (layout: SavedWorkspaceLayout) => {
    const normalizedTileOrder = normalizeWorkspaceTileOrder(
      layout.tileOrder,
      layout.panels.map(panel => panel.id)
    );
    setWorkspacePanels(layout.panels.map(panel => ({ ...panel })));
    setWorkspaceTileOrder(normalizedTileOrder);
    setWorkspaceLayout(layout.layout);
    setActiveWorkspaceLayoutId(layout.id);
    setWorkspaceLayoutName('');
    setIsWorkspaceOpen(true);
    setIsWorkspaceTemplateMenuOpen(false);
    setIsWorkspaceAddMenuOpen(false);
  };

  /**
   * The assistant's workspace tool. Every operation goes through the same handlers the menus use,
   * so the assistant can do exactly what a user can from the UI and nothing more; each outcome is
   * reported in the user's terms and shown in the chat.
   */
  const handleAssistantWorkspaceEdit = (operations: WorkspaceEditOperation[]): WorkspaceEditResult[] => {
    // A save can precede this operation before React has committed its catalog refresh.
    const availablePads = loadGamepadLibrary();
    const findPad = (id: string) => availablePads.find(item => item.id === id || item.layout.id === id);
    const panelName = (type: string) => panelCatalogById.get(type)?.name || getWorkspaceTitle(type);
    const findPanel = (panelId: string) => {
      const bareId = panelId.replace(/^mobile:/, '');
      return workspacePanels.find(panel => panel.id === bareId);
    };
    const results: WorkspaceEditResult[] = [];
    // Removals are batched so several in one turn do not race on stale panel lists.
    const removedIds = new Set<string>();
    let stackedReplacementPanelId: string | null = null;
    // A save snapshots committed state, so it cannot follow a change made in the same turn.
    let panelsChanged = false;

    for (const [operationIndex, operation] of operations.entries()) {
      switch (operation.op) {
        case 'addPanel': {
          const type = resolvePanelType(operation.panelType, panelCatalog);
          if (!type) {
            results.push({ operation, ok: false, message: `No panel type "${operation.panelType}"; available: ${panelCatalog.map(panel => panel.id).join(', ')}.` });
            break;
          }
          const requestedPad = type === 'pad' && operation.padId ? findPad(operation.padId) : undefined;
          if (type === 'pad' && operation.padId && !requestedPad) {
            results.push({ operation, ok: false, message: `No saved Pad with id "${operation.padId}".` });
            break;
          }
          const padId = requestedPad?.id;
          if (isWorkspaceStacked && (workspaceTiles.length >= 2 || stackedReplacementPanelId)) {
            const target = (stackedReplacementPanelId
              ? workspacePanels.find(panel => panel.id === stackedReplacementPanelId)
              : null) ?? activeStackedWorkspacePanel;
            if (!target) {
              results.push({ operation, ok: false, message: 'No visible mobile panel can be replaced.' });
              break;
            }
            replaceWorkspacePanel(target.id, type, {
              cameraTopic: type === 'camera' ? operation.cameraTopic : undefined,
              layoutId: type === 'pad' ? padId : undefined,
              title: operation.title,
            });
            stackedReplacementPanelId = null;
            panelsChanged = true;
            results.push({ operation, ok: true, panelId: target.id, message: `Showing ${panelName(type)} in the mobile workspace.` });
            break;
          }
          const panelId = handleAddWorkspacePanel(type, undefined, undefined, {
            cameraTopic: type === 'camera' ? operation.cameraTopic : undefined,
            layoutId: type === 'pad' ? padId : undefined,
            title: operation.title,
          });
          panelsChanged = true;
          results.push({ operation, ok: !!panelId, panelId, message: panelId ? `Added a ${panelName(type)} panel.` : 'No room for another panel.' });
          break;
        }
        case 'removePanel': {
          const panel = findPanel(operation.panelId);
          if (!panel || removedIds.has(panel.id)) {
            results.push({ operation, ok: false, message: `No open panel with id "${operation.panelId}".` });
            break;
          }
          if (isWorkspaceStacked && operations.slice(operationIndex + 1).some(candidate => candidate.op === 'addPanel')) {
            // Some models express a phone replacement as remove + add. Do not enqueue two React
            // state updates against different snapshots; carry the requested target into addPanel
            // and replace it atomically instead.
            stackedReplacementPanelId = panel.id;
            panelsChanged = true;
            results.push({ operation, ok: true, message: `Replacing the ${panel.title} panel.` });
            break;
          }
          removedIds.add(panel.id);
          panelsChanged = true;
          handleRemoveWorkspacePanel(panel.id);
          results.push({ operation, ok: true, message: `Removed the ${panel.title} panel.` });
          break;
        }
        case 'setCameraTopic': {
          const panel = findPanel(operation.panelId);
          if (!panel || panel.type !== 'camera') {
            results.push({ operation, ok: false, message: `No camera panel with id "${operation.panelId}".` });
            break;
          }
          if (!availableCameraTopics.includes(operation.cameraTopic)) {
            results.push({ operation, ok: false, message: `"${operation.cameraTopic}" is not an available image topic.` });
            break;
          }
          handleWorkspaceCameraTopicChange(panel.id, operation.cameraTopic);
          results.push({ operation, ok: true, message: `${panel.title} now shows ${operation.cameraTopic}.` });
          break;
        }
        case 'setCameraQuality': {
          const panel = findPanel(operation.panelId);
          if (!panel || panel.type !== 'camera') {
            results.push({ operation, ok: false, message: `No camera panel with id "${operation.panelId}".` });
            break;
          }
          if (!isCameraStreamQuality(operation.quality)) {
            results.push({ operation, ok: false, message: `"${operation.quality}" is not a stream quality; use ${CAMERA_STREAM_QUALITIES.join(', ')}.` });
            break;
          }
          handleWorkspaceCameraSettingsChange(panel.id, { streamQuality: operation.quality });
          results.push({ operation, ok: true, message: `${panel.title} now streams at ${CAMERA_STREAM_PRESETS[operation.quality].label} quality.` });
          break;
        }
        case 'setPanelPad': {
          const panel = findPanel(operation.panelId);
          const pad = findPad(operation.padId);
          if (!panel || panel.type !== 'pad') {
            results.push({ operation, ok: false, message: `No Pad panel with id "${operation.panelId}".` });
            break;
          }
          if (!pad) {
            results.push({ operation, ok: false, message: `No saved Pad with id "${operation.padId}".` });
            break;
          }
          handleWorkspacePadLayoutChange(panel.id, pad.id);
          results.push({ operation, ok: true, message: `${panel.title} now shows the "${pad.name}" Pad.` });
          break;
        }
        case 'applyLayout': {
          const layout = savedWorkspaceLayouts.find(item => item.id === operation.layoutId);
          if (!layout) {
            results.push({ operation, ok: false, message: `No saved layout with id "${operation.layoutId}".` });
            break;
          }
          panelsChanged = true;
          handleLoadSavedWorkspaceLayout(layout);
          results.push({ operation, ok: true, message: `Loaded the "${layout.title}" layout.` });
          break;
        }
        case 'saveLayout': {
          if (workspaceTiles.length === 0) {
            results.push({ operation, ok: false, message: 'There is nothing in the workspace to save.' });
            break;
          }
          if (panelsChanged) {
            results.push({ operation, ok: false, message: 'Ask again to save once the changes above are on screen.' });
            break;
          }
          const savedLayout = createSavedWorkspaceSnapshot(operation.title);
          setSavedWorkspaceLayouts(prev => [...prev, savedLayout]);
          setActiveWorkspaceLayoutId(savedLayout.id);
          results.push({ operation, ok: true, message: `Saved the current workspace as "${operation.title}".` });
          break;
        }
        case 'switchConnection':
        case 'closeConnection': {
          const tab = connectionNavigation?.tabs.find(item => item.id === operation.connectionId || item.label === operation.connectionId);
          if (!connectionNavigation || !tab) {
            results.push({ operation, ok: false, message: `No connection tab "${operation.connectionId}".` });
            break;
          }
          if (operation.op === 'switchConnection') {
            connectionNavigation.onSelect(tab.id);
            results.push({ operation, ok: true, message: `Switched to ${tab.label}. Its own assistant answers there.` });
          } else if (tab.id === connectionNavigation.activeTabId) {
            results.push({ operation, ok: false, message: `${tab.label} is the connection this conversation runs in; close it from its tab.` });
          } else {
            connectionNavigation.onClose(tab.id);
            results.push({ operation, ok: true, message: `Closed the connection to ${tab.label}.` });
          }
          break;
        }
        case 'openNewConnection': {
          if (!connectionNavigation) {
            results.push({ operation, ok: false, message: 'Connections cannot be opened from here.' });
            break;
          }
          connectionNavigation.onAdd();
          results.push({ operation, ok: true, message: 'Opened the form to connect to another robot.' });
          break;
        }
        case 'setTheme': {
          const theme = appControls?.themes.find(item => item.id === operation.themeId || item.name.toLowerCase() === operation.themeId.toLowerCase());
          if (!appControls || !theme) {
            results.push({ operation, ok: false, message: `No theme "${operation.themeId}"${appControls ? `; available: ${appControls.themes.map(item => item.id).join(', ')}` : ''}.` });
            break;
          }
          appControls.selectTheme(theme.id);
          results.push({ operation, ok: true, message: `Switched to the ${theme.name} theme.` });
          break;
        }
        case 'setPanelEnabled': {
          const wanted = operation.panelType.toLowerCase();
          const panel = (installedPanelRegistry.allPanels ?? []).find(item => item.manifest.id.toLowerCase() === wanted || item.manifest.name.toLowerCase() === wanted);
          if (!panel) {
            results.push({ operation, ok: false, message: `No installed panel "${operation.panelType}". Built-in panels are always offered.` });
            break;
          }
          installedPanelRegistry.setPanelEnabled(panel.manifest.id, operation.enabled);
          results.push({ operation, ok: true, message: `${panel.manifest.name} is ${operation.enabled ? 'offered in' : 'hidden from'} the add-panel menu.` });
          break;
        }
        case 'openPanelManager': {
          setPanelManagerInstallId(operation.installPanelId);
          setIsPanelManagerOpen(true);
          setIsWorkspaceAddMenuOpen(false);
          results.push({
            operation,
            ok: true,
            message: operation.installPanelId
              ? `Opened the panel manager to install ${operation.installPanelId}. Review the verified changes there and apply them to install it.`
              : 'Opened the panel manager.',
          });
          break;
        }
      }
    }
    return results;
  };

  const handleExportWorkspaceLayouts = () => {
    if (savedWorkspaceLayouts.length === 0 && workspacePanels.length === 0) return;

    const referencedLayoutIds = new Set(
      [workspacePanels, ...savedWorkspaceLayouts.map(layout => layout.panels)]
        .flat()
        .filter(panel => panel.type === 'pad' && panel.layoutId)
        .map(panel => panel.layoutId as string)
    );
    const gamepads = gamepadLibrary
      .filter(item => !item.isDefault && (referencedLayoutIds.has(item.id) || referencedLayoutIds.has(item.layout.id)))
      .map(item => item.layout);
    const exportPanel = (panel: WorkspacePanel): ExportedWorkspacePanel => {
      const portable = withoutApprovedRosTopics(panel);
      return panel.type === '3d'
        ? { ...portable, visualization: getVisualizationStateForKey(visualizationStorageKey(panel.id, storageScope)) }
        : portable;
    };
    const bundle: WorkspaceBundleV2 = {
      version: 2,
      exportedAt: new Date().toISOString(),
      currentWorkspace: {
        panels: workspacePanels.map(exportPanel),
        tileOrder: normalizedWorkspaceTileOrder,
        layout: capturedWorkspaceLayout,
      },
      layouts: savedWorkspaceLayouts.map(layout => ({
        ...layout,
        panels: layout.panels.map(exportPanel),
      })),
      gamepads,
    };

    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = 'robo-boy-workspace-layouts.json';
    link.click();
    URL.revokeObjectURL(objectUrl);
  };

  const handleImportWorkspaceLayouts = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || ''));
        const gamepadResult = Array.isArray(parsed?.gamepads)
          ? importGamepadLayouts(JSON.stringify({ layouts: parsed.gamepads }))
          : { idMap: {} as Record<string, string> };
        const remapPanels = (panels: WorkspacePanel[]) =>
          panels.map(panel => ({
            ...panel,
            layoutId: panel.layoutId ? gamepadResult.idMap[panel.layoutId] || panel.layoutId : undefined,
          }));
        const candidates = Array.isArray(parsed) ? parsed : parsed?.layouts;
        if (!Array.isArray(candidates)) return;

        // Panel ids survive import, so a 3D panel's exported scene settings go straight into the
        // storage slot the panel reads from on this connection.
        const restoreVisualizationStates = (layout: unknown) => {
          const panels = (layout as { panels?: unknown })?.panels;
          if (!Array.isArray(panels)) return;
          panels.forEach((panel: Partial<ExportedWorkspacePanel>) => {
            if (panel?.type === '3d' && typeof panel.id === 'string' && panel.visualization && typeof panel.visualization === 'object') {
              saveVisualizationStateForKey(visualizationStorageKey(panel.id, storageScope), panel.visualization);
            }
          });
        };
        candidates.forEach(restoreVisualizationStates);
        if (parsed?.version === 2) restoreVisualizationStates(parsed.currentWorkspace);

        const importedLayouts = candidates
          .map(layout => normalizeSavedWorkspaceLayout(layout, false))
          .filter((layout): layout is SavedWorkspaceLayout => layout !== null)
          .map(layout => ({
            ...layout,
            panels: remapPanels(layout.panels),
            id: `workspace-layout-${Date.now()}-${layout.id}`,
            title: layout.title,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          }));

        if (parsed?.version === 2 && parsed.currentWorkspace) {
          const current = normalizeSavedWorkspaceLayout(
            {
              ...parsed.currentWorkspace,
              id: `workspace-layout-${Date.now()}-current`,
              title: 'Imported workspace',
            },
            false
          );
          if (current) importedLayouts.unshift({ ...current, panels: remapPanels(current.panels) });
        }
        if (importedLayouts.length === 0) return;
        setSavedWorkspaceLayouts(prev => [...prev, ...importedLayouts]);
        setCustomGamepadRefreshKey(prev => prev + 1);
      } catch (error) {
        console.error('Failed to import workspace layouts:', error);
      }
    };
    reader.readAsText(file);
  };

  const handleOpenWorkspaceReplacementMenu = (event: React.MouseEvent<HTMLButtonElement>, panelId: string) => {
    event.stopPropagation();

    const buttonRect = event.currentTarget.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const margin = WORKSPACE_MENU_MARGIN;
    const gap = WORKSPACE_MENU_GAP;
    const menuWidth = Math.min(300, viewportWidth - margin * 2);
    const spaceBelow = viewportHeight - buttonRect.bottom - margin - gap;
    const spaceAbove = buttonRect.top - margin - gap;
    const openUpward = spaceBelow < 260 && spaceAbove > spaceBelow;
    const maxHeight = Math.max(
      WORKSPACE_MENU_MIN_HEIGHT,
      Math.min(380, (openUpward ? spaceAbove : spaceBelow) - WORKSPACE_MENU_CHROME)
    );
    const left = clamp(buttonRect.right - menuWidth, margin, viewportWidth - menuWidth - margin);
    const top = openUpward ? buttonRect.top - gap : buttonRect.bottom + gap;

    setWorkspaceReplacementPanelId(panelId);
    setWorkspaceReplaceMenuStyle({
      position: 'fixed',
      top,
      left,
      width: menuWidth,
      maxHeight,
      transform: openUpward ? 'translateY(-100%)' : undefined,
      transformOrigin: openUpward ? 'right bottom' : 'right top',
    });
    setIsWorkspaceAddMenuOpen(true);
    setIsWorkspaceTemplateMenuOpen(false);
  };

  const handleChangeMobileWorkspacePanel = (panelId: string, type: WorkspacePanelType) => {
    setMountedMobilePanelTypes(prev => {
      const mountedTypes = prev[panelId] || [];
      return mountedTypes.includes(type) ? prev : { ...prev, [panelId]: [...mountedTypes, type] };
    });
    setMobileWorkspacePanels(prev =>
      prev.slice(0, 2).map(panel =>
        panel.id === panelId
          ? {
              ...panel,
              type,
              title: panelCatalogById.get(type)?.name || getWorkspaceTitle(type),
              cameraTopic:
                type === 'camera'
                  ? panel.cameraTopic || selectedCameraTopic || availableCameraTopics[0]
                  : panel.cameraTopic,
              layoutId: type === 'pad' ? panel.layoutId || gamepadLibrary[0]?.id : panel.layoutId,
              panelState: panel.type === type ? panel.panelState : undefined,
              approvedRosTopics: panel.type === type ? panel.approvedRosTopics : undefined,
            }
          : panel
      )
    );
  };

  const handleSwapMobileWorkspacePanels = () => {
    if (isMobileSwapAnimating || mobileWorkspacePanels.length !== 2) return;
    setIsMobileSwapAnimating(true);
    setMobileWorkspacePanels(prev => (prev.length === 2 ? [prev[1], prev[0]] : prev));
    setActiveMobileWindowIndex(prev => (prev === 0 ? 1 : 0));
  };

  const handleSwapUnifiedMobilePanels = () => {
    if (!isWorkspaceStacked || isMobileSwapAnimating || workspaceTiles.length < 2) return;
    const firstId = workspaceTiles[0].id;
    const secondId = workspaceTiles[1].id;
    setIsMobileSwapAnimating(true);
    setWorkspaceTileOrder(previous => {
      const next = normalizeWorkspaceTileOrder(
        previous,
        workspacePanels.map(panel => panel.id)
      );
      const firstIndex = next.indexOf(firstId);
      const secondIndex = next.indexOf(secondId);
      if (firstIndex === -1 || secondIndex === -1) return next;
      [next[firstIndex], next[secondIndex]] = [next[secondIndex], next[firstIndex]];
      return next;
    });
  };

  const handleToggleMobileSplitView = () => {
    setIsMobileSplitView(prev => {
      if (prev) setActiveMobileWindowIndex(0);
      else setMobileSecondaryEverMounted(true);
      return !prev;
    });
  };

  const handleMobilePanelTypeChange = (type: WorkspacePanelType) => {
    const panel = mobileWorkspacePanels[isMobileSplitView ? activeMobileWindowIndex : 0];
    if (panel) handleChangeMobileWorkspacePanel(panel.id, type);
  };

  // Memoize the selected panel component to prevent unnecessary re-renders
  const SelectedPanelComponent = useMemo(() => {
    if (!selectedPanelId) return null;
    const panel = activePanels.find(p => p.id === selectedPanelId);
    if (!panel || !ros) return null; // Need ROS connection for panels

    return panel.layoutId ? <CustomGamepadWrapper ros={ros} layoutId={panel.layoutId} key={panel.id} /> : null;
  }, [selectedPanelId, activePanels, ros]);

  // View state management with animation
  const handleViewToggle = (mode: ViewMode) => {
    if (!isLargeScreen && !useStandardMobileExecutionLayout) {
      handleMobilePanelTypeChange(mode === '3d' ? '3d' : mode);
      return;
    }

    if (isTransitioning || viewMode === mode) return;

    const currentView = viewPanelRef.current;
    if (!currentView) {
      setViewMode(mode);
      setIsTransitioning(false);
      return;
    }

    setIsTransitioning(true);

    const newViewMode = mode;

    // Create timeline for the animation
    const timeline = anime.timeline({
      easing: 'easeOutQuad', // Changed from elastic to smooth easing without bounce
      complete: () => {
        setTimeout(() => {
          setIsTransitioning(false);
        }, 200);
      },
    });

    // Create a clone of the current view for the transition
    const currentViewClone = currentView.cloneNode(true) as HTMLElement;
    currentViewClone.style.position = 'absolute';
    currentViewClone.style.top = '0';
    currentViewClone.style.left = '0';
    currentViewClone.style.width = '100%';
    currentViewClone.style.height = '100%';
    currentView.parentElement?.appendChild(currentViewClone);

    // Determine animation direction based on view order
    const viewOrder: ViewMode[] = ['camera', '3d', 'tfTree', 'behaviorTree'];
    const currentIndex = viewOrder.indexOf(viewMode);
    const newIndex = viewOrder.indexOf(newViewMode);
    const direction = newIndex > currentIndex ? 1 : -1;

    // Position the new view off-screen
    currentView.style.transform = `translateX(${direction * 150}%)`;

    // Update view mode immediately to show the new content
    setViewMode(newViewMode);

    // Animate both views simultaneously
    timeline.add({
      targets: [currentViewClone, currentView],
      translateX: (_el: HTMLElement, i: number) => {
        // First element (clone) moves out, second element (new view) moves in
        return i === 0 ? `${-direction * 150}%` : '0%';
      },
      duration: 800,
      easing: 'easeOutQuad',
      complete: () => {
        // Clean up the clone after animation
        currentViewClone.remove();
      },
    });
  };

  const handleReturnToBehaviorTree = () => {
    if (isDesktopWorkspace) {
      const behaviorTreePanel = workspacePanels.find(panel => panel.type === 'behaviorTree');
      if (!behaviorTreePanel) {
        setIsWorkspaceOpen(false);
        setBtEverMounted(true);
        setViewMode('behaviorTree');
        setIsTransitioning(false);
        return;
      }
      setExecutionJumpPanelId(behaviorTreePanel.id);
      window.requestAnimationFrame(() => {
        document
          .querySelector<HTMLElement>(`[data-workspace-card-id="${behaviorTreePanel.id}"]`)
          ?.scrollIntoView?.({ behavior: 'smooth', block: 'center', inline: 'center' });
      });
      return;
    }

    if (!isLargeScreen && !useStandardMobileExecutionLayout) {
      handleMobilePanelTypeChange('behaviorTree');
      return;
    }

    if (viewMode === 'behaviorTree') return;
    setBtEverMounted(true);
    setViewMode('behaviorTree');
    setIsTransitioning(false);
  };

  const handleStopBehaviorTree = () => {
    if (btExecution.isReadOnly) return;
    if (btExecutionControls.current) {
      btExecutionControls.current.stop();
    } else if (persistentBtSessionId.current) {
      persistentBtMonitor.current?.stop(persistentBtSessionId.current);
    }
  };

  const handleStandardBtExecutionChange = (snapshot: BehaviorTreeExecutionSnapshot) => {
    setBtExecution(snapshot);
    setIsStandardBtExecuting(snapshot.isExecuting);
  };

  const renderPadControls = (showPadAddButton: boolean, style?: React.CSSProperties) => (
    <div className="control-panel-container" style={style}>
      <ControlPanelTabs
        panels={activePanels}
        selectedPanelId={selectedPanelId}
        onSelectPanel={handleSelectPanel}
        onAddPanelToggle={handleAddPanelToggle}
        onRemovePanel={handleRemovePanel}
        addButtonRef={showPadAddButton ? addButtonRef : undefined}
        showAddButton={showPadAddButton}
      />
      <div className="control-panel card">
        {isConnected && ros ? (
          (SelectedPanelComponent ?? (
            <div className="pad-empty-state">
              <div className="pad-empty-state-content">
                <span className="pad-empty-state-kicker">Custom controls</span>
                <h2>Start by creating your pad</h2>
                <p>Build one from scratch or begin with a ready-made template.</p>
                <button type="button" onClick={() => handleOpenCustomEditor()}>
                  Create your pad
                </button>
              </div>
            </div>
          ))
        ) : (
          <div>{waitingForRobot}</div>
        )}
      </div>
    </div>
  );

  const renderViewContent = () => (
    <div className="view-panel card" ref={viewPanelRef}>
      {viewMode === 'camera' ? (
        replaySource.ros ? (
          <RecordedCameraView key={`view:${replaySource.generation}`} ros={replaySource.ros} preferredTopic={selectedCameraTopic} />
        ) : isConnected && ros ? (
          <CameraView
            ros={ros}
            cameraTopic={selectedCameraTopic}
            availableTopics={availableCameraTopics}
            onTopicChange={setSelectedCameraTopic}
            onRefreshTopics={refreshCameraTopics}
            refreshingTopics={refreshingCameraTopics}
            topicsError={cameraTopicsError}
          />
        ) : (
          <div className="placeholder">
            {isConnected
              ? availableCameraTopics.length > 0
                ? 'Select a camera topic'
                : 'No camera topics found'
              : waitingForRobot}
          </div>
        )
      ) : viewMode === '3d' ? (
        isConnected && ros ? (
          <VisualizationPanel ros={ros} key="visualization-panel" />
        ) : (
          <div className="placeholder">{waitingForRobot}</div>
        )
      ) : null}
      {tfEverMounted && (
        <div className="view-slot" style={viewMode !== 'tfTree' ? { display: 'none' } : undefined}>
          {isConnected && ros ? (
            <TfTreePanel ros={ros} isActive={viewMode === 'tfTree'} />
          ) : (
            <div className="placeholder">Connect to ROS to view TF</div>
          )}
        </div>
      )}
      {viewMode === 'tfTree' && !tfEverMounted && <div className="placeholder">Loading...</div>}
      {btEverMounted && (
        <div className="view-slot" style={viewMode !== 'behaviorTree' ? { display: 'none' } : undefined}>
          {replaySource.ros || (isConnected && ros) ? (
            <Suspense fallback={behaviorTreeLoading}>
              <BehaviorTreePanel
                key={replaySource.ros ? `view:replay:${replaySource.generation}` : 'view:live'}
                ros={replaySource.ros ?? ros}
                isConnected={Boolean(replaySource.ros) || isConnected}
                replay={Boolean(replaySource.ros)}
                isActive={viewMode === 'behaviorTree'}
                onExecutionChange={handleStandardBtExecutionChange}
                onExecutionControlsChange={controls => {
                  btExecutionControls.current = controls;
                }}
                panelId="primary"
                onOpenAssistant={handleOpenAssistant}
                onRegisterAssistantBridge={handleRegisterAssistantBridge}
              />
            </Suspense>
          ) : (
            <div className="placeholder">Connect to ROS to use Behavior Trees</div>
          )}
        </div>
      )}
      {viewMode === 'behaviorTree' && !btEverMounted && <div className="placeholder">Loading...</div>}
    </div>
  );

  const renderWorkspacePadControls = (panel: WorkspacePanel) => {
    const matchingGamepad = gamepadLibrary.find(
      item => item.id === panel.layoutId || item.layout.id === panel.layoutId
    );
    const selectedGamepad =
      matchingGamepad ||
      (!panel.layoutId || RETIRED_BUILT_IN_PAD_IDS.has(panel.layoutId) ? gamepadLibrary[0] : undefined);
    const selectedLayoutId = selectedGamepad?.id || panel.layoutId || '';
    const canExportSelectedPad = Boolean(selectedGamepad && !selectedGamepad.isDefault);
    const canDeleteSelectedPad = Boolean(selectedGamepad && !selectedGamepad.isDefault);
    const padTransferNotice = workspacePadTransferNotice[panel.id];

    return (
      <div className="workspace-pad-component">
        <TreePanelMenu
          open={workspacePadMenu?.panelId === panel.id}
          onOpen={() => handleOpenWorkspacePadMenu(panel.id)}
          onClose={() => setWorkspacePadMenu(null)}
          showTrigger={false}
          triggerContent={null}
          buttonLabel="Pad settings"
          buttonTitle="Pad settings"
          panelLabel="Pad settings"
          classNames={{ panel: 'workspace-pad-menu-panel' }}
          menuContent={
            <div className="workspace-pad-settings">
              <header className="workspace-pad-settings-header">
                <div>
                  <span className="workspace-pad-settings-kicker">Panel controls</span>
                  <h3>Pad controls</h3>
                </div>
                <button
                  type="button"
                  className="workspace-pad-settings-close"
                  onClick={() => setWorkspacePadMenu(null)}
                  aria-label="Close pad settings"
                >
                  <FiX aria-hidden="true" />
                </button>
              </header>

              <div className="workspace-pad-settings-content">
                <section className="workspace-pad-settings-section">
                  <label className="workspace-pad-settings-label" htmlFor={`workspace-pad-layout-${panel.id}`}>
                    Active layout
                  </label>
                  {gamepadLibrary.length > 0 ? (
                    <div className="workspace-pad-settings-select-wrap">
                      <select
                        id={`workspace-pad-layout-${panel.id}`}
                        aria-label="Pad layout"
                        value={selectedLayoutId}
                        onChange={event => handleWorkspacePadLayoutChange(panel.id, event.target.value)}
                      >
                        {gamepadLibrary.map(item => (
                          <option key={item.id} value={item.id}>
                            {item.name} · {item.isDefault ? 'Template' : 'Custom'}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <p className="workspace-pad-settings-empty">No pad layouts are available.</p>
                  )}
                </section>

                <section className="workspace-pad-settings-section workspace-pad-current-card">
                  <div className="workspace-pad-current-heading">
                    <div>
                      <span className="workspace-pad-settings-label">Selected pad</span>
                      <strong>{selectedGamepad?.name || 'No pad selected'}</strong>
                    </div>
                    {selectedGamepad && (
                      <span className={`workspace-pad-kind-badge ${selectedGamepad.isDefault ? 'template' : 'custom'}`}>
                        {selectedGamepad.isDefault ? 'Template' : 'Custom'}
                      </span>
                    )}
                  </div>

                  <div className="workspace-pad-selected-actions">
                    <button
                      type="button"
                      className="workspace-pad-settings-action primary"
                      onClick={() => {
                        setWorkspacePadMenu(null);
                        handleOpenWorkspacePadEditor(panel.id, selectedLayoutId);
                      }}
                      disabled={!selectedGamepad}
                      aria-label={
                        selectedGamepad
                          ? `${selectedGamepad.isDefault ? 'Customize' : 'Edit'} ${selectedGamepad.name}`
                          : 'Edit selected pad'
                      }
                    >
                      {icons.edit}
                      <span>{selectedGamepad?.isDefault ? 'Customize' : 'Edit'}</span>
                    </button>
                    <button
                      type="button"
                      className="workspace-pad-settings-action"
                      onClick={() => handleExportWorkspacePad(panel)}
                      disabled={!canExportSelectedPad}
                      title={canExportSelectedPad ? 'Export selected pad' : 'Only custom pads can be exported'}
                      aria-label={selectedGamepad ? `Export ${selectedGamepad.name}` : 'Export selected pad'}
                    >
                      {icons.download}
                      <span>Export</span>
                    </button>
                    <button
                      type="button"
                      className="workspace-pad-settings-action danger"
                      onClick={() => handleDeleteWorkspacePad(panel)}
                      disabled={!canDeleteSelectedPad}
                      title={canDeleteSelectedPad ? 'Delete selected pad' : 'Only custom pads can be deleted'}
                      aria-label={selectedGamepad ? `Delete ${selectedGamepad.name}` : 'Delete selected pad'}
                    >
                      {icons.trash}
                      <span>Delete</span>
                    </button>
                  </div>
                </section>

                <section className="workspace-pad-library-actions" aria-label="Pad library actions">
                  <button
                    type="button"
                    className="workspace-pad-library-button"
                    onClick={() => {
                      setWorkspacePadMenu(null);
                      handleOpenWorkspacePadEditor(panel.id);
                    }}
                  >
                    {icons.add}
                    <span>Create pad</span>
                  </button>
                  <button
                    type="button"
                    className="workspace-pad-library-button"
                    onClick={() => workspacePadImportInputRefs.current[panel.id]?.click()}
                    aria-label={`Import pad for ${panel.title}`}
                  >
                    {icons.upload}
                    <span>Import pad</span>
                  </button>
                </section>

                <input
                  ref={element => {
                    workspacePadImportInputRefs.current[panel.id] = element;
                  }}
                  type="file"
                  accept=".json,application/json"
                  hidden
                  onChange={event => handleImportWorkspacePad(panel.id, event)}
                />
                {padTransferNotice && (
                  <div className={`workspace-pad-transfer-notice ${padTransferNotice.type}`} role="status">
                    {padTransferNotice.message}
                  </div>
                )}
              </div>
            </div>
          }
        />
        <div className="workspace-pad-body">
          {isConnected && ros && selectedLayoutId ? (
            <CustomGamepadWrapper ros={ros} layoutId={selectedLayoutId} />
          ) : (
            <div className="pad-empty-state">
              <div className="pad-empty-state-content">
                <span className="pad-empty-state-kicker">Custom controls</span>
                <h2>No pads available</h2>
                <p>Create a pad from this component.</p>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  };

  /**
   * Points a panel at what the Data Explorer asked to show. When `previous` already is that kind of
   * panel, the request is added to its settings (a 3D layer, a plotted field, a recorded topic), so
   * opening a topic never wipes what the user set up there.
   */
  const configureExplorerTarget = (target: WorkspacePanel, request: ExplorerOpenRequest, previous?: WorkspacePanel) => {
    const kept = previous?.type === target.type ? previous : undefined;
    // Remount so the panel reads its new settings; an open TF tree has nothing new to read.
    if (!(kept && request.panel === 'tfTree')) target.openedAt = Date.now();
    if (request.panel === 'camera' && request.cameraOptions) {
      target.panelState = { schemaVersion: 1, panelId: target.type,
        values: cameraValuesFor(kept?.panelState?.values, request.cameraOptions) };
    }
    if (request.panel === 'dataExplorer') target.panelState = { schemaVersion: 1, panelId: target.type,
      values: explorerValuesFor(kept?.panelState?.values, request) };
    if (request.panel === 'timeSeries')
      target.panelState = { schemaVersion: 1, panelId: target.type, values: timeSeriesValuesFor(kept?.panelState?.values, request) };
    if (request.panel === 'recordReplay')
      target.panelState = { schemaVersion: 1, panelId: target.type, values: recordValuesFor(kept?.panelState?.values, request) };
    if (request.panel === '3d') {
      const key = visualizationStorageKey(target.id, storageScope);
      saveVisualizationStateForKey(key, visualizationStateFor(
        kept ? getVisualizationStateForKey(key) : { ...DEFAULT_VISUALIZATION_STATE }, request, generateUniqueId));
    }
  };

  /** The panel an Explorer request goes to: an open panel of that kind other than the Explorer itself. */
  const explorerTargetIn = (panels: WorkspacePanel[], type: WorkspacePanelType, originId?: string) =>
    panels.find(panel => panel.id !== originId && panel.type === type);

  /** Updates an open panel in place, or turns `target` into the requested kind, keeping its tile. */
  const explorerReplacement = (target: WorkspacePanel, request: ExplorerOpenRequest) => {
    const replacement =
      target.type === request.panel
        ? { ...target, cameraTopic: request.panel === 'camera' ? request.topic : target.cameraTopic }
        : { ...createWorkspacePanel({ type: request.panel }, { cameraTopic: request.topic }), id: target.id };
    configureExplorerTarget(replacement, request, target);
    return replacement;
  };

  const renderWorkspacePanelContent = (panel: WorkspacePanel, isPanelActive = isDesktopWorkspace) => {
    const catalogEntry = panelCatalogById.get(panel.type);

    if (panel.type === 'dataExplorer') return <DataExplorerPanel ros={ros} connected={isConnected}
      panelId={panel.id} onRegisterAssistantBridge={handleRegisterPanelSettingsBridge}
      generation={connectionGeneration} isActive={isPanelActive && isActive}
      replaySession={replaySession} replayGeneration={replaySource.generation} state={panel.panelState?.values}
      onStateChange={values => {
        const update = (previous: WorkspacePanel[]) => previous.map(candidate => candidate.id === panel.id && candidate.type === panel.type
          ? { ...candidate, panelState: { schemaVersion: 1 as const, panelId: panel.type, values } } : candidate);
        setWorkspacePanels(update); setMobileWorkspacePanels(update);
      }}
      onOpen={request => handleAddWorkspacePanel(request.panel, undefined, undefined, { cameraTopic: request.topic, explorer: request, originId: panel.id })} />;

    if (panel.type === 'recordReplay') {
      return <RecordReplayPanel key={`${panel.id}:${panel.openedAt ?? 0}`} session={replaySession}
        panelId={panel.id} onRegisterAssistantBridge={handleRegisterPanelSettingsBridge} ros={ros} connected={isConnected}
        isActive={isPanelActive && isActive} state={panel.panelState?.values}
        onStateChange={values => {
          const update = (previous: WorkspacePanel[]) => previous.map(candidate =>
            candidate.id === panel.id && candidate.type === panel.type
              ? { ...candidate, panelState: { schemaVersion: 1 as const, panelId: panel.type, values } }
              : candidate);
          setWorkspacePanels(update); setMobileWorkspacePanels(update);
        }} />;
    }

    if (panel.type === 'timeSeries') {
      return (
        <TimeSeriesPanel
          key={`${panel.id}:${panel.openedAt ?? 0}:${replaySource.generation}`}
          ros={visualizationRos}
          connected={visualizationConnected}
          connectionGeneration={connectionGeneration + replaySource.generation}
          clock={replaySource.ros ? replayClock : undefined}
          panelId={panel.id}
          onRegisterAssistantBridge={handleRegisterPanelSettingsBridge}
          isActive={isPanelActive}
          state={panel.panelState?.values}
          onStateChange={values => {
            const update = (previous: WorkspacePanel[]) =>
              previous.map(candidate =>
                candidate.id === panel.id && candidate.type === panel.type
                  ? { ...candidate, panelState: { schemaVersion: 1 as const, panelId: panel.type, values } }
                  : candidate
              );
            setWorkspacePanels(update);
            setMobileWorkspacePanels(update);
          }}
        />
      );
    }

    if (catalogEntry?.source === 'external') {
      return (
        <ExternalPanelHost
          manifest={catalogEntry.manifest}
          instanceId={panel.id}
          ros={ros}
          connectionStatus={connectionStatus}
          connectionGeneration={connectionGeneration}
          runtime={panelRuntime}
          isActive={isPanelActive}
          state={panel.panelState?.panelId === panel.type ? panel.panelState.values : undefined}
          approvedRosTopics={panel.approvedRosTopics}
          onStateChange={values => {
            const update = (previous: WorkspacePanel[]) =>
              previous.map(candidate =>
                candidate.id === panel.id && candidate.type === panel.type
                  ? {
                      ...candidate,
                      panelState: { schemaVersion: 1 as const, panelId: panel.type, values },
                    }
                  : candidate
              );
            setWorkspacePanels(update);
            setMobileWorkspacePanels(update);
          }}
          onApprovedRosTopicsChange={topics => {
            const update = (previous: WorkspacePanel[]) =>
              previous.map(candidate =>
                candidate.id === panel.id && candidate.type === panel.type
                  ? { ...candidate, approvedRosTopics: topics }
                  : candidate
              );
            setWorkspacePanels(update);
            setMobileWorkspacePanels(update);
          }}
        />
      );
    }

    if (!catalogEntry && installedPanelRegistry.isLoading && !isBuiltInPanelId(panel.type)) {
      return <div className="placeholder">Loading external panel catalog…</div>;
    }

    if (!isBuiltInPanelId(panel.type)) {
      return (
        <div className="placeholder panel-unavailable" role="alert">
          <strong>{panel.title} is not installed</strong>
          <span>Install panel {panel.type} and reload Robo-Boy to restore this workspace tile.</span>
        </div>
      );
    }

    const replayable = ['3d', 'tfTree', 'camera', 'behaviorTree'].includes(panel.type);
    if ((!isConnected || !ros) && !(replayable && replaySource.ros)) {
      return <div className="placeholder">
        {!connectionParams.offline ? waitingForRobot
          : replayable ? 'Open a recording in Record & Replay to see it here.'
            : 'This panel needs a live robot connection.'}
      </div>;
    }

    if (panel.type === 'camera') {
      // web_video_server streams the live robot; during replay the recorded frames are drawn instead.
      if (replaySource.ros) {
        return (
          <RecordedCameraView
            key={`${panel.id}:${replaySource.generation}`}
            ros={replaySource.ros}
            preferredTopic={panel.cameraTopic || selectedCameraTopic || ''}
            selectId={`camera-topic-select-${panel.id}`}
          />
        );
      }
      const cameraTopic = panel.cameraTopic || selectedCameraTopic || availableCameraTopics[0] || '';
      return (
        <CameraView
          ros={ros!}
          cameraTopic={cameraTopic}
          availableTopics={availableCameraTopics}
          onTopicChange={newTopic => handleWorkspaceCameraTopicChange(panel.id, newTopic)}
          onRefreshTopics={refreshCameraTopics}
          refreshingTopics={refreshingCameraTopics}
          topicsError={cameraTopicsError}
          selectId={`camera-topic-select-${panel.id}`}
          streamQuality={
            isCameraStreamQuality(panel.panelState?.values.streamQuality) ? panel.panelState.values.streamQuality : undefined
          }
          onStreamQualityChange={streamQuality => handleWorkspaceCameraSettingsChange(panel.id, { streamQuality })}
          sourceOptions={panel.panelState?.values}
          onSourceOptionsChange={patch => handleWorkspaceCameraSettingsChange(panel.id, { ...patch })}
        />
      );
    }

    if (panel.type === '3d') {
      return (
        <VisualizationPanel
          key={`${panel.id}:${panel.openedAt ?? 0}:${replaySource.generation}`}
          ros={visualizationRos!}
          storageKey={getConnectionStorageKey(`roboboy_3d_visualization_state_${panel.id}`, storageScope)}
          panelId={panel.id}
          onRegisterAssistantBridge={handleRegisterPanelSettingsBridge}
          onOpen={request => handleAddWorkspacePanel(request.panel, undefined, undefined, { cameraTopic: request.topic, explorer: request, originId: panel.id })}
        />
      );
    }

    if (panel.type === 'behaviorTree') {
      // During replay, the recorded trees replace the live ones, like recorded camera frames do.
      return (
        <Suspense fallback={behaviorTreeLoading}>
          <BehaviorTreePanel
            key={replaySource.ros ? `${panel.id}:replay:${replaySource.generation}` : `${panel.id}:live`}
            ros={replaySource.ros ?? ros}
            isConnected={Boolean(replaySource.ros) || isConnected}
            replay={Boolean(replaySource.ros)}
            isActive={isPanelActive}
            onExecutionChange={setBtExecution}
            onExecutionControlsChange={controls => {
              btExecutionControls.current = controls;
            }}
            panelId={panel.id}
            onOpenAssistant={handleOpenAssistant}
            onRegisterAssistantBridge={handleRegisterAssistantBridge}
          />
        </Suspense>
      );
    }

    if (panel.type === 'tfTree') {
      return <TfTreePanel key={`${panel.id}:${panel.openedAt ?? 0}:${replaySource.generation}`} ros={visualizationRos!} isActive={isPanelActive} panelId={panel.id} onRegisterAssistantBridge={handleRegisterPanelSettingsBridge} />;
    }

    if (panel.type === 'pad') {
      return renderWorkspacePadControls(panel);
    }

    return <div className="placeholder">Choose a component</div>;
  };

  const renderMobileWorkspaceWindow = (panel: WorkspacePanel, index: number) => {
    const mountedTypes = mountedMobilePanelTypes[panel.id] || [panel.type];
    const panelTypes = mountedTypes.includes(panel.type) ? mountedTypes : [...mountedTypes, panel.type];
    const isVisible = index === 0 || isMobileSplitView;

    return (
      <section
        key={panel.id}
        className={`workspace-card mobile-workspace-window workspace-card-${getPanelStyleId(panel.type)} ${activeMobileWindowIndex === index ? 'is-active' : ''}${isMobileSwapAnimating ? ` is-swapping is-swapping-${index === 0 ? 'up' : 'down'}` : ''}`}
        aria-label={`${index === 0 ? 'Top' : 'Bottom'} mobile window`}
        aria-hidden={!isVisible}
        style={{
          display: isVisible ? undefined : 'none',
          height: isMobileSplitView ? `calc(${index === 0 ? topHeight : bottomHeight}% - 8px)` : '100%',
        }}
        onAnimationEnd={event => {
          if (event.target === event.currentTarget && index === 0) setIsMobileSwapAnimating(false);
        }}
      >
        {(isMobileSplitView || panel.type === 'pad') && (
          <header className="workspace-card-header mobile-workspace-window-header">
            <button
              type="button"
              className="mobile-workspace-window-selector"
              onClick={() => setActiveMobileWindowIndex(index)}
              aria-pressed={activeMobileWindowIndex === index}
              aria-label={`Select ${index === 0 ? 'top' : 'bottom'} window`}
            >
              <span
                className={`workspace-card-dot workspace-card-dot-${getPanelStyleId(panel.type)}`}
                aria-hidden="true"
              />
              <span>{panel.title}</span>
              {activeMobileWindowIndex === index && <span className="mobile-workspace-active-label">Active</span>}
            </button>
            <div className="workspace-card-actions">
              {panel.type === 'pad' && (
                <button
                  type="button"
                  className={workspacePadMenu?.panelId === panel.id ? 'is-open' : ''}
                  onClick={() => handleOpenWorkspacePadMenu(panel.id)}
                  title="Pad settings"
                  aria-label="Pad settings"
                >
                  <FiSettings aria-hidden="true" />
                </button>
              )}
              {index === 0 && isMobileSplitView && (
                <button
                  type="button"
                  className="mobile-workspace-swap-button"
                  onClick={handleSwapMobileWorkspacePanels}
                  disabled={isMobileSwapAnimating}
                  title="Swap mobile windows"
                  aria-label="Swap mobile windows"
                >
                  {icons.swap}
                </button>
              )}
            </div>
          </header>
        )}
        <div className="workspace-card-content">
          {panelTypes.map(type => {
            const isPanelActive = panel.type === type && isVisible;
            const typedPanel = {
              ...panel,
              type,
              title: panelCatalogById.get(type)?.name || getWorkspaceTitle(type),
            };
            return (
              <div
                key={type}
                className={`mobile-workspace-panel-slot ${isPanelActive ? 'is-active' : 'is-hidden'}`}
                aria-hidden={!isPanelActive}
                style={{ display: isPanelActive ? undefined : 'none' }}
              >
                {isPanelActive || (type !== '3d' && type !== 'camera')
                  ? renderWorkspacePanelContent(typedPanel, isPanelActive)
                  : null}
              </div>
            );
          })}
        </div>
      </section>
    );
  };

  const renderMobileWorkspace = () => (
    <div
      className={`mobile-workspace ${isMobileSplitView ? 'is-split' : 'is-single'}`}
      aria-label="Mobile panels"
      ref={containerRef}
    >
      {renderMobileWorkspaceWindow(mobileWorkspacePanels[0], 0)}
      {isMobileSplitView && (
        <div
          className={`resize-handle ${isDragging ? 'dragging' : ''}`}
          onMouseDown={handleMouseDown}
          onTouchStart={handleTouchStart}
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize mobile windows"
        >
          <div className="resize-handle-bar" />
        </div>
      )}
      {mobileSecondaryEverMounted && renderMobileWorkspaceWindow(mobileWorkspacePanels[1], 1)}
    </div>
  );

  const renderWorkspaceAddMenu = (placement: 'toolbar' | 'replacement' | 'empty' = 'toolbar') => {
    if (!isWorkspaceAddMenuOpen) return null;
    if (isWorkspaceStacked && workspacePanels.length >= 2 && !workspaceReplacementPanelId) return null;
    if (placement === 'toolbar' && (workspaceReplacementPanelId || (isDesktopWorkspace && isWorkspaceEmpty))) return null;
    if (placement === 'replacement' && !workspaceReplacementPanelId) return null;
    if (placement === 'empty' && (workspaceReplacementPanelId || !isWorkspaceEmpty)) return null;
    const isReplacementMenu = placement === 'replacement';
    const isEmptyWorkspaceMenu = placement === 'empty';
    const builtInPanels = panelCatalog.filter(panel => panel.source === 'built-in');
    const externalPanels = panelCatalog.filter(panel => panel.source === 'external');
    const installation = installedPanelRegistry.installation;
    const installationTitle = installation
      ? [
          `Selection: ${installation.selection.mode}`,
          ...installation.resolvedPanels.map(
            panel => `${panel.id}@${panel.version} — ${panel.source.type}:${panel.source.name}`
          ),
        ].join('\n')
      : undefined;
    // Dragging a panel out of the catalogue is a pointer affordance: HTML5 drag and drop never
    // runs from a touch, where leaving the button draggable makes the browser read a swipe as a
    // drag and refuse to scroll the catalogue, so the press lands as a selection instead. Marking
    // the button undraggable for the press that is about to happen returns the swipe to the list,
    // and the tap that follows still adds the panel. Each press sets this for its own pointer, so
    // a mouse on the same device keeps dragging.
    const canDragFromMenu = !isReplacementMenu;
    const handlePanelPointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
      event.currentTarget.draggable = canDragFromMenu && event.pointerType !== 'touch';
    };

    const renderPanelButton = (panel: PanelCatalogEntry, index: number) => (
      <button
        key={panel.id}
        type="button"
        draggable={canDragFromMenu}
        onPointerDown={handlePanelPointerDown}
        onDragStart={event => handleWorkspaceDragStart(event, panel.id)}
        onDragEnd={handleWorkspaceDragEnd}
        onClick={() =>
          isEmptyWorkspaceMenu ? addAfterFirstPanelFlight(() => handleAddWorkspacePanel(panel.id)) : handleAddWorkspacePanel(panel.id)
        }
        title={panel.description}
        data-panel-source={panel.source}
        style={{ '--item-index': index } as React.CSSProperties}
      >
        {getPanelCatalogIcon(panel)}
        <span>{panel.menuLabel}</span>
      </button>
    );

    return (
      <div
        className={`workspace-add-menu ${isReplacementMenu ? 'workspace-add-menu-floating' : ''} ${
          isEmptyWorkspaceMenu ? `workspace-add-menu-anchored ${workspaceAddMenuOpensUp ? 'opens-up' : ''}` : ''
        }`}
        ref={isReplacementMenu ? workspaceReplaceMenuRef : undefined}
        role="menu"
        style={
          isReplacementMenu
            ? workspaceReplaceMenuStyle || undefined
            : workspaceAddMenuMaxHeight === null
              ? undefined
              : { maxHeight: workspaceAddMenuMaxHeight }
        }
      >
        <div className="workspace-add-menu-section">
          <span className="workspace-add-menu-title">
            {workspaceReplacementPanelId ? 'Replace panel' : 'Components'}
          </span>
          {builtInPanels.map(renderPanelButton)}
          {(externalPanels.length > 0 ||
            installedPanelRegistry.isLoading ||
            installation ||
            installedPanelRegistry.issues.length > 0) && (
            <span className="workspace-add-menu-title workspace-add-menu-subtitle" title={installationTitle}>
              External panels
              {installation && !installedPanelRegistry.isLoading ? ` · ${externalPanels.length} installed` : ''}
            </span>
          )}
          {externalPanels.map((panel, index) => renderPanelButton(panel, builtInPanels.length + index))}
          {installedPanelRegistry.isLoading && <span className="workspace-panel-catalog-note">Discovering…</span>}
          {!installedPanelRegistry.isLoading && installation && externalPanels.length === 0 && (
            <span className="workspace-panel-catalog-note">No external panels selected</span>
          )}
          {!installedPanelRegistry.isLoading && installedPanelRegistry.issues.length > 0 && (
            <span
              className="workspace-panel-catalog-note workspace-panel-catalog-warning"
              title={installedPanelRegistry.issues.map(issue => issue.message).join('\n')}
              role="status"
            >
              {installedPanelRegistry.issues.length} external panel
              {installedPanelRegistry.issues.length === 1 ? '' : 's'} unavailable
            </span>
          )}
        </div>
      </div>
    );
  };

  const renderWorkspaceTemplateMenu = () => {
    if (!isWorkspaceTemplateMenuOpen) return null;

    return (
      <div className="workspace-template-menu">
        <form className="workspace-template-form" onSubmit={handleSaveWorkspaceLayout}>
          <label htmlFor="workspace-layout-name">Layout name</label>
          <div className="workspace-template-form-row">
            <input
              id="workspace-layout-name"
              value={workspaceLayoutName}
              onChange={event => setWorkspaceLayoutName(event.target.value)}
              placeholder={activeWorkspaceLayout?.title || getNextWorkspaceLayoutTitle()}
              maxLength={28}
            />
            <button
              type="submit"
              disabled={workspaceTiles.length === 0}
              title={activeWorkspaceLayout ? 'Update current layout' : 'Save current layout'}
              aria-label={activeWorkspaceLayout ? 'Update current layout' : 'Save current layout'}
            >
              {icons.saveLayout}
            </button>
            {activeWorkspaceLayout && (
              <button
                type="button"
                onClick={handleSaveWorkspaceLayoutAsNew}
                disabled={workspaceTiles.length === 0}
                title="Save as new layout"
                aria-label="Save as new layout"
              >
                {icons.add}
              </button>
            )}
          </div>
        </form>
        <div className="workspace-template-transfer-row">
          <button
            type="button"
            onClick={() => templateImportInputRef.current?.click()}
            title="Import layouts"
            aria-label="Import layouts"
          >
            {icons.upload}
            <span>Import</span>
          </button>
          <button
            type="button"
            onClick={handleExportWorkspaceLayouts}
            disabled={savedWorkspaceLayouts.length === 0 && workspacePanels.length === 0}
            title="Export layouts"
            aria-label="Export layouts"
          >
            {icons.download}
            <span>Export</span>
          </button>
          <input
            ref={templateImportInputRef}
            type="file"
            accept="application/json,.json"
            onChange={handleImportWorkspaceLayouts}
          />
        </div>
        {savedWorkspaceLayouts.length > 0 ? (
          <div className="workspace-template-list">
            {savedWorkspaceLayouts.map(layout => (
              <div
                className={`workspace-template-item ${layout.id === activeWorkspaceLayoutId ? 'active' : ''}`}
                key={layout.id}
              >
                <button
                  type="button"
                  className="workspace-template-load-row"
                  onClick={() => handleLoadSavedWorkspaceLayout(layout)}
                  title={`Load ${layout.title}`}
                  aria-label={`Load ${layout.title}`}
                >
                  <span className="workspace-template-title" title={layout.title}>
                    {layout.title}
                  </span>
                  {layout.id === activeWorkspaceLayoutId && (
                    <span className="workspace-template-current">
                      {isActiveWorkspaceLayoutDirty ? 'Edited' : 'Current'}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  className="workspace-template-delete-button"
                  onClick={() => handleDeleteSavedWorkspaceLayout(layout.id)}
                  title={`Delete ${layout.title}`}
                  aria-label={`Delete ${layout.title}`}
                >
                  {icons.trash}
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="workspace-template-empty">No saved layouts yet</div>
        )}
      </div>
    );
  };

  const renderWorkspaceSnapAssistant = () => {
    if (!isWorkspaceDragActive || workspaceSnapTemplates.length === 0) return null;

    return (
      <div className="workspace-snap-assistant" aria-label="Snap layouts">
        {workspaceSnapTemplates.map(template => {
          let zoneIndex = 0;

          return (
            <div className="workspace-snap-template" key={template.id}>
              <span className="workspace-snap-template-title">{template.title}</span>
              <div className="workspace-snap-template-grid">
                {template.rowSizes.map((rowSize, rowIndex) => (
                  <div
                    className="workspace-snap-template-row"
                    key={`${template.id}-row-${rowIndex}`}
                    style={{ flex: template.rowRatios?.[rowIndex] || 1 }}
                  >
                    {Array.from({ length: rowSize }).map(() => {
                      const currentZoneIndex = zoneIndex;
                      zoneIndex += 1;
                      const isActiveSnapZone =
                        workspaceSnapTarget?.templateId === template.id &&
                        workspaceSnapTarget.zoneIndex === currentZoneIndex;

                      return (
                        <button
                          type="button"
                          className={`workspace-snap-zone ${isActiveSnapZone ? 'active' : ''}`}
                          key={`${template.id}-zone-${currentZoneIndex}`}
                          data-workspace-template-id={template.id}
                          data-workspace-zone-index={currentZoneIndex}
                          onDragEnter={event =>
                            handleWorkspaceSnapDragOver(event, {
                              templateId: template.id,
                              zoneIndex: currentZoneIndex,
                            })
                          }
                          onDragOver={event =>
                            handleWorkspaceSnapDragOver(event, {
                              templateId: template.id,
                              zoneIndex: currentZoneIndex,
                            })
                          }
                          title={`Snap to ${template.title}`}
                          aria-label={`Snap to ${template.title} zone ${currentZoneIndex + 1}`}
                        />
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  const renderWorkspaceCard = (tile: WorkspaceTile, tileIndex: number, style?: React.CSSProperties) => {
    const panel = tile.kind === 'panel' ? tile.panel : null;
    const title = panel?.title || (tile.kind === 'view' ? 'View' : 'Pad controls');
    const styleId = panel ? getPanelStyleId(panel.type) : tile.kind === 'view' ? 'view' : 'pad';
    const dropEdge =
      workspaceDropPlacement?.mode === 'tile' && workspaceDropPlacement.targetTileId === tile.id
        ? workspaceDropPlacement.edge
        : null;
    const cardClassName = [
      'workspace-card',
      `workspace-card-${styleId}`,
      panel && lastAddedWorkspacePanelId === panel.id ? 'is-settling' : '',
      panel && executionJumpPanelId === panel.id ? 'is-execution-jump' : '',
      isWorkspaceStacked && isMobileSwapAnimating ? `is-mobile-swapping-${tileIndex === 0 ? 'up' : 'down'}` : '',
      dropEdge ? `is-drop-target is-drop-target-${dropEdge}` : '',
    ]
      .filter(Boolean)
      .join(' ');

    return (
      <section
        key={tile.id}
        className={cardClassName}
        aria-label={panel ? panel.title : `${title} component`}
        data-workspace-card-id={tile.id}
        style={style}
        onAnimationEnd={() => {
          if (panel) {
            setLastAddedWorkspacePanelId(previous => (previous === panel.id ? null : previous));
            setExecutionJumpPanelId(previous => (previous === panel.id ? null : previous));
          }
          if (isWorkspaceStacked && isMobileSwapAnimating && tileIndex === 0) setIsMobileSwapAnimating(false);
        }}
      >
        <header
          className={`workspace-card-header ${panel && workspaceReplacementPanelId === panel.id ? 'is-selected' : ''}`}
          data-workspace-drag-handle="true"
          onPointerDown={event => handleWorkspaceTilePointerDown(event, tile.id)}
          onClick={() => {
            if (suppressWorkspaceHeaderClickRef.current) return;
            if (panel) setWorkspaceReplacementPanelId(panel.id);
          }}
          title={`Drag to move ${title}`}
        >
          <div className="workspace-card-title">
            <span className={`workspace-card-dot workspace-card-dot-${styleId}`} aria-hidden="true" />
            <span>{title}</span>
          </div>
          <div className="workspace-card-actions">
            {panel?.type === 'pad' && (
              <button
                type="button"
                className={workspacePadMenu?.panelId === panel.id ? 'is-open' : ''}
                onClick={event => {
                  event.stopPropagation();
                  handleOpenWorkspacePadMenu(panel.id);
                }}
                title="Pad settings"
                aria-label="Pad settings"
              >
                <FiSettings aria-hidden="true" />
              </button>
            )}
            {panel && (
              <button
                type="button"
                className={`workspace-replace-button ${workspaceReplacementPanelId === panel.id && isWorkspaceAddMenuOpen ? 'is-open' : ''}`}
                onClick={event => handleOpenWorkspaceReplacementMenu(event, panel.id)}
                title="Replace panel"
                aria-label={`Replace ${panel.title}`}
              >
                {icons.replacePanel}
              </button>
            )}
            <button
              type="button"
              onClick={event => {
                event.stopPropagation();
                handleRemoveWorkspaceTile(tile);
              }}
              title={panel ? 'Remove panel' : `Remove ${title.toLowerCase()} tile`}
              aria-label={panel ? `Remove ${panel.title}` : `Remove ${title.toLowerCase()} tile`}
            >
              {icons.trash}
            </button>
          </div>
        </header>
        <div className={`workspace-card-content ${tile.kind === 'view' ? 'workspace-card-content-view' : ''}`}>
          {tile.kind === 'view'
            ? renderViewContent()
            : tile.kind === 'pads'
              ? renderPadControls(true)
              : renderWorkspacePanelContent(tile.panel)}
        </div>
        {dropEdge && <div className={`workspace-card-drop-preview workspace-card-drop-preview-${dropEdge}`} />}
      </section>
    );
  };

  const getWorkspaceBoundsStyle = (
    bounds: { left: number; top: number; width: number; height: number },
    insetForGutters: boolean
  ): React.CSSProperties => {
    const leftInset = insetForGutters && bounds.left > 0 ? 8 : 0;
    const rightInset = insetForGutters && bounds.left + bounds.width < 100 ? 8 : 0;
    const topInset = insetForGutters && bounds.top > 0 ? 8 : 0;
    const bottomInset = insetForGutters && bounds.top + bounds.height < 100 ? 8 : 0;
    const offset = (percentage: number, pixels: number) =>
      pixels === 0 ? `${percentage}%` : `calc(${percentage}% + ${pixels}px)`;
    const size = (percentage: number, pixels: number) =>
      pixels === 0 ? `${percentage}%` : `calc(${percentage}% - ${pixels}px)`;

    return {
      left: offset(bounds.left, leftInset),
      top: offset(bounds.top, topInset),
      width: size(bounds.width, leftInset + rightInset),
      height: size(bounds.height, topInset + bottomInset),
    };
  };

  const renderWorkspaceLayout = () => {
    const row = renderedWorkspaceRows[0] || [];
    const visibleTiles = isWorkspaceStacked ? row : workspaceTiles;

    return (
      <div className={`workspace-tile-row ${isWorkspaceStacked ? '' : 'workspace-layout-surface'}`}>
        {getWorkspaceDomOrderedRow(visibleTiles).map(tile => {
          const tileIndex = visibleTiles.findIndex(candidate => candidate.id === tile.id);
          if (isWorkspaceStacked) {
            return renderWorkspaceCard(tile, tileIndex, {
              flex: renderedWorkspaceColumnRatiosByRow[0]?.[tileIndex] || 1,
              order: tileIndex * 2,
            });
          }

          const bounds = workspaceTileBoundsById.get(tile.id);
          return bounds
            ? renderWorkspaceCard(tile, normalizedWorkspaceTileOrder.indexOf(tile.id), {
                ...getWorkspaceBoundsStyle(bounds, true),
                position: 'absolute',
              })
            : null;
        })}
        {isWorkspaceStacked
          ? row.slice(0, -1).map((tile, tileIndex) => (
              <div
                key={`stacked-handle-${tile.id}`}
                className="workspace-column-resize-handle"
                style={{ order: tileIndex * 2 + 1 }}
                onPointerDown={event => handleWorkspaceStackedResizeStart(event, tileIndex)}
                role="separator"
                aria-orientation="horizontal"
                aria-label="Resize stacked workspace tiles"
              >
                <div className="workspace-resize-handle-bar" />
                {workspaceTiles.length >= 2 && tileIndex === 0 && (
                  <button
                    type="button"
                    className="workspace-mobile-swap-button"
                    onPointerDown={event => event.stopPropagation()}
                    onClick={handleSwapUnifiedMobilePanels}
                    disabled={isMobileSwapAnimating}
                    title="Swap mobile panels"
                    aria-label="Swap mobile panels"
                  >
                    {icons.swap}
                  </button>
                )}
              </div>
            ))
          : workspaceLayoutGeometry.splits.map(split => (
              <div
                className={`workspace-split workspace-split-overlay workspace-split-${split.axis}`}
                key={`split-${split.path || 'root'}`}
                style={getWorkspaceBoundsStyle(split.bounds, false)}
              >
                <div
                  className={`workspace-tree-resize-handle workspace-tree-resize-handle-${split.axis}`}
                  style={
                    split.axis === 'x'
                      ? { left: `calc(${split.ratio * 100}% - 8px)` }
                      : { top: `calc(${split.ratio * 100}% - 8px)` }
                  }
                  onPointerDown={event => handleWorkspaceTreeResizeStart(event, split.path, split.axis, split.ratio)}
                  role="separator"
                  aria-orientation={split.axis === 'x' ? 'vertical' : 'horizontal'}
                  aria-label={split.axis === 'x' ? 'Resize workspace split columns' : 'Resize workspace split rows'}
                >
                  <div className="workspace-resize-handle-bar" />
                </div>
              </div>
            ))}
      </div>
    );
  };

  const renderStandardSplitLayout = (className = 'standard-stack-layout') => (
    <div className={className} ref={containerRef}>
      <div
        className="view-panel-container"
        style={{ height: viewMode === 'tfTree' ? '100%' : `calc(${topHeight}% - 8px)` }}
      >
        {renderViewContent()}
      </div>

      {viewMode !== 'tfTree' && (
        <>
          <div
            className={`resize-handle ${isDragging ? 'dragging' : ''}`}
            onMouseDown={handleMouseDown}
            onTouchStart={handleTouchStart}
          >
            <div className="resize-handle-bar" />
          </div>

          {renderPadControls(true, { height: `calc(${bottomHeight}% - 8px)` })}
        </>
      )}
    </div>
  );

  // Keep this connection owner and its workspace state mounted in the background, but remove every
  // resource-heavy child. Their normal unmount cleanup releases ROS topics, publishers, streams,
  // iframe brokers, timers, animation frames, and browser-local execution.
  if (!isActive) return null;

  return (
    <div className="main-control-view">
      {/* Unified Top Bar */}
      <div
        className={`top-bar ${btExecution.isExecuting ? 'bt-running' : ''} ${isDesktopWorkspace ? 'workspace-active' : ''}`}
      >
        {connectionNavigation && (
          <ConnectionTabs
            {...connectionNavigation}
            onManageWorkspaceLayouts={() => {
              setIsWorkspaceTemplateMenuOpen(true);
              setIsWorkspaceAddMenuOpen(false);
            }}
            onManagePanels={() => {
              setIsPanelManagerOpen(true);
              setIsWorkspaceTemplateMenuOpen(false);
              setIsWorkspaceAddMenuOpen(false);
              setWorkspaceReplacementPanelId(null);
              setWorkspaceReplaceMenuStyle(null);
            }}
            workspaceLayoutLabel={
              activeWorkspaceLayout
                ? `${activeWorkspaceLayout.title}${isActiveWorkspaceLayoutDirty ? ' (edited)' : ''}`
                : 'Unsaved layout'
            }
          />
        )}
        <div className="workspace-template-overlay" ref={workspaceTemplateControlRef}>
          {renderWorkspaceTemplateMenu()}
        </div>
        {!isDesktopWorkspace && (
          <div className="view-toggle">
            <button
              onClick={() => handleViewToggle('camera')}
              className={
                (
                  isLargeScreen || useStandardMobileExecutionLayout
                    ? viewMode === 'camera'
                    : activeMobilePanel?.type === 'camera'
                )
                  ? 'active'
                  : ''
              }
              title="Camera View"
              aria-label="Switch to Camera View"
            >
              {icons.camera}
            </button>
            <button
              onClick={() => handleViewToggle('3d')}
              className={
                (
                  isLargeScreen || useStandardMobileExecutionLayout
                    ? viewMode === '3d'
                    : activeMobilePanel?.type === '3d'
                )
                  ? 'active'
                  : ''
              }
              title="3D View"
              aria-label="Switch to 3D View"
            >
              {icons.view3d}
            </button>
            <button
              onClick={() => handleViewToggle('tfTree')}
              className={
                (
                  isLargeScreen || useStandardMobileExecutionLayout
                    ? viewMode === 'tfTree'
                    : activeMobilePanel?.type === 'tfTree'
                )
                  ? 'active'
                  : ''
              }
              title="TF Tree"
              aria-label="Switch to TF Tree"
            >
              {icons.tf}
            </button>
            {btExecution.isExecuting ? (
              <div
                className={`bt-execution-island ${(isLargeScreen || useStandardMobileExecutionLayout ? viewMode === 'behaviorTree' : activeMobilePanel?.type === 'behaviorTree') ? 'active' : ''}`}
                role="status"
                aria-live="polite"
              >
                <button
                  className="bt-execution-return"
                  onClick={handleReturnToBehaviorTree}
                  title="Open behavior tree"
                  aria-label="Open behavior tree"
                >
                  {icons.bt}
                  <span className="bt-execution-pulse" aria-hidden="true" />
                  <span className="bt-execution-copy">
                    <span className="bt-execution-tree" title={btExecution.treeName || 'Behavior tree'}>
                      {btExecution.treeName || 'Behavior tree'}
                    </span>
                    <span className="bt-execution-node" title={btExecution.activeNodeLabel || 'Running'}>
                      {btExecution.activeNodeLabel || 'Running'}
                    </span>
                  </span>
                </button>
                {!btExecution.isReadOnly && <button
                  className="bt-execution-stop"
                  onClick={handleStopBehaviorTree}
                  title="Stop behavior tree"
                  aria-label="Stop behavior tree"
                >
                  {icons.stop}
                </button>}
              </div>
            ) : (
              <button
                onClick={() => handleViewToggle('behaviorTree')}
                className={
                  (
                    isLargeScreen || useStandardMobileExecutionLayout
                      ? viewMode === 'behaviorTree'
                      : activeMobilePanel?.type === 'behaviorTree'
                  )
                    ? 'active'
                    : ''
                }
                title="Behavior Tree"
                aria-label="Switch to Behavior Tree"
              >
                {icons.bt}
              </button>
            )}
            {!isLargeScreen && !useStandardMobileExecutionLayout && (
              <button
                onClick={() => handleMobilePanelTypeChange('pad')}
                className={activeMobilePanel?.type === 'pad' ? 'active' : ''}
                title="Pad controls"
                aria-label="Switch to Pad controls"
              >
                {icons.grip}
              </button>
            )}
          </div>
        )}
        <div className="layout-controls">
          {isDesktopWorkspace && btExecution.isExecuting && (
            <div className="bt-execution-island workspace-bt-execution-island" role="status" aria-live="polite">
              <button
                className="bt-execution-return"
                onClick={handleReturnToBehaviorTree}
                title="Jump to running behavior tree"
                aria-label="Jump to running behavior tree"
              >
                {icons.bt}
                <span className="bt-execution-pulse" aria-hidden="true" />
                <span className="bt-execution-copy">
                  <span className="bt-execution-tree">{btExecution.treeName || 'Behavior tree'}</span>
                  <span className="bt-execution-node">{btExecution.activeNodeLabel || 'Running'}</span>
                </span>
              </button>
              {!btExecution.isReadOnly && <button
                className="bt-execution-stop"
                onClick={handleStopBehaviorTree}
                title="Stop behavior tree"
                aria-label="Stop behavior tree"
              >
                {icons.stop}
              </button>}
            </div>
          )}
          {!isDesktopWorkspace && (
            <button
              type="button"
              className={'workspace-split-button ' + (isMobileSplitView ? 'active' : '')}
              onClick={handleToggleMobileSplitView}
              title={isMobileSplitView ? 'Use one mobile panel' : 'Split mobile view'}
              aria-label={isMobileSplitView ? 'Use one mobile panel' : 'Split mobile view'}
            >
              {icons.split}
            </button>
          )}
          {isDesktopWorkspace && (
            <div className="workspace-add-control" ref={workspaceAddControlRef}>
              <button
                type="button"
                ref={workspaceAddButtonRef}
                className={`workspace-add-button ${isWorkspaceAddButtonLanding ? 'is-landing' : ''}`}
                onClick={() => {
                  setWorkspaceReplacementPanelId(null);
                  setWorkspaceReplaceMenuStyle(null);
                  setIsWorkspaceAddMenuOpen(prev => !prev);
                  setIsWorkspaceTemplateMenuOpen(false);
                }}
                onAnimationEnd={event => {
                  if (event.animationName === 'workspace-add-land') setIsWorkspaceAddButtonLanding(false);
                }}
                // Until the workspace has a panel, the button in its middle is the one way in.
                title={isWorkspaceAddButtonAsleep ? 'Add the first panel from the middle of the workspace' : 'Add workspace panel'}
                aria-label={isWorkspaceAddButtonAsleep ? 'Add the first panel from the middle of the workspace' : 'Add workspace panel'}
                disabled={(isWorkspaceStacked && workspaceTiles.length >= 2) || isWorkspaceAddButtonAsleep}
              >
                {icons.add}
              </button>
              {renderWorkspaceAddMenu('toolbar')}
            </div>
          )}
        </div>
        <div className="status-controls">
          <RobotControl ros={ros} />
          <button
            type="button"
            className={`connection-status-icon ${connectionStatus}`}
            onClick={handleReconnect}
            // Connected or already trying, there is nothing to ask for: it reads as status again.
            disabled={Boolean(connectionParams.offline) || connectionStatus !== 'disconnected'}
            title={connectionStatusLabel}
            aria-label={connectionStatusLabel}
            aria-live="polite"
          >
            {isConnected ? icons.connected : icons.disconnected}
          </button>
          <button
            onClick={handleInternalDisconnect}
            className="disconnect-button-icon"
            title="Disconnect"
            aria-label="Disconnect"
          >
            {icons.disconnect}
          </button>
        </div>
      </div>

      {/* Main Content Area - ensure it starts below the top bar */}
      <div className={`main-content-area ${isDesktopWorkspace ? 'workspace-mode' : 'stack-mode'}`}>
        {isOpening && (
          <WorkspaceOpening
            stage={openingStage}
            target={connectionLabel}
            url={runtimeEndpoints.rosbridgeUrl}
            attempt={connectionGeneration}
            onRetry={handleReconnect}
            onContinue={() => setIsOpening(false)}
            onCancel={handleInternalDisconnect}
          />
        )}
        {isDesktopWorkspace ? (
          <div
            className={`desktop-workspace ${isWorkspaceDragActive ? 'is-drop-active' : ''} ${isWorkspaceResizing ? 'is-resizing' : ''}`}
            aria-label="Desktop workspace"
            ref={workspaceRef}
            onDragOver={handleWorkspaceDragOver}
            onDragLeave={handleWorkspaceDragLeave}
            onDrop={handleWorkspaceDrop}
            onPointerMove={handleWorkspacePointerMove}
            onPointerUp={handleWorkspacePointerEnd}
            onPointerCancel={handleWorkspacePointerEnd}
          >
            {renderWorkspaceSnapAssistant()}
            <div className="workspace-grid">
              {workspaceLayoutTree.root ? renderWorkspaceLayout() : null}
              {workspaceTiles.length === 0 && (
                <div className="workspace-empty-drop-zone">
                  <div className="workspace-empty-add-control" ref={workspaceEmptyAddControlRef}>
                    <button
                      type="button"
                      ref={workspaceEmptyAddButtonRef}
                      // While its copy is in the air, the button has left.
                      className={`workspace-empty-add-button ${isWorkspaceAddMenuOpen ? 'is-open' : ''} ${firstPanelFlight ? 'is-launched' : ''}`}
                      disabled={Boolean(firstPanelFlight)}
                      onClick={() => {
                        setWorkspaceReplacementPanelId(null);
                        setIsWorkspaceTemplateMenuOpen(false);
                        setIsWorkspaceAddMenuOpen(prev => !prev);
                      }}
                      aria-label="Add workspace panel"
                      aria-haspopup="menu"
                      aria-expanded={isWorkspaceAddMenuOpen}
                    >
                      {icons.add}
                      <span>Add panel</span>
                    </button>
                    {renderWorkspaceAddMenu('empty')}
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : useStandardMobileExecutionLayout ? (
          renderStandardSplitLayout()
        ) : (
          renderMobileWorkspace()
        )}
        {renderWorkspaceAddMenu('replacement')}
      </div>

      {firstPanelFlight && (
        <FirstPanelFlight
          from={firstPanelFlight.from}
          to={firstPanelFlight.to}
          icon={icons.add}
          label="Add panel"
          onArrive={handleFirstPanelLanded}
          onDone={handleFirstPanelFlightDone}
        />
      )}

      {/* Render AddPanelMenu using Portal outside main flow */}
      <AddPanelMenu
        isOpen={isAddPanelMenuOpen}
        onSelectLayout={handleAddCustomPanel}
        onClose={handleCloseMenu}
        onOpenCustomEditor={handleOpenCustomEditor}
        onOpenTemplate={handleOpenTemplate}
        addButtonRef={addButtonRef}
        refreshKey={customGamepadRefreshKey}
        onCustomGamepadDeleted={handleCustomGamepadDeleted}
        onGamepadLibraryChanged={() => setCustomGamepadRefreshKey(prev => prev + 1)}
      />

      {isPanelManagerOpen && (
        <PanelManagerDialog
          installedPanels={installedPanelRegistry.managedPanels}
          availablePanels={installedPanelRegistry.allPanels}
          onPanelEnabledChange={installedPanelRegistry.setPanelEnabled}
          onClose={() => { setIsPanelManagerOpen(false); setPanelManagerInstallId(undefined); }}
          onApplied={installedPanelRegistry.refresh}
          requestedInstallPanelId={panelManagerInstallId}
        />
      )}

      {/* Render GamepadEditor modal */}
      {editorSession && ros && (
        <GamepadEditor
          isOpen
          onClose={handleCloseCustomEditor}
          onSave={handleSaveCustomGamepad}
          initialLayout={editorSession.initialLayout}
          onRegisterDraftReader={handleRegisterPadDraftReader}
          ros={ros}
        />
      )}

      {/* Global AI assistant — a single top-level mount per docs/architecture.md's "Adding a
          Feature" guidance; all conversation/provider/tool logic lives in the feature module, not
          here. The workspace snapshot below is a bounded, serializable read of state this
          component already owns (see docs/ai-assistant.md's capability matrix). */}
      <GlobalAssistant
        ref={assistantRef}
        ros={ros}
        visualizationRos={visualizationRos}
        isConnected={isConnected}
        connectionGeneration={connectionGeneration}
        onReviewPadProposal={handleReviewAssistantPad}
        onOpenResource={handleOpenAssistantResource}
        canOpenResource={canOpenAssistantResource}
        onApplyWorkspaceEdit={operations => {
          // Native tool completion is a read-after-write boundary. Flush the owning React
          // commit so the next model step observes mounted panels, not stale state.
          let results: WorkspaceEditResult[] = [];
          flushSync(() => { results = handleAssistantWorkspaceEdit(operations); });
          return results;
        }}
        workspace={buildWorkspaceSnapshot({
          connectionStatus,
          panels: [
            ...workspacePanels.map(panel => ({
              id: panel.id,
              type: panel.type,
              title: panel.title,
              selected: isWorkspaceStacked ? panel.id === activeStackedWorkspacePanel?.id : true,
              configuration: {
                ...(panel.cameraTopic ? { cameraTopic: panel.cameraTopic } : {}),
                ...(panel.layoutId ? { layoutId: panel.layoutId } : {}),
                ...(panel.panelState ? { panelState: panel.panelState } : {}),
              },
            })),
            ...activePanels.map(panel => ({
              id: panel.id,
              type: panel.type,
              title: panel.name,
              selected: panel.id === selectedPanelId,
              configuration: panel.layoutId ? { layoutId: panel.layoutId } : {},
            })),
          ],
          selectedPadLayoutId:
            (isWorkspaceStacked ? activeStackedWorkspacePanel?.layoutId : workspacePanels.find(panel => panel.type === 'pad')?.layoutId) ??
            activePanels.find(panel => panel.id === selectedPanelId)?.layoutId ??
            null,
          // The active BT bridge (registered by whichever BehaviorTreePanel is mounted) already
          // supplies the live current-tree chip with richer data than an id here would; not
          // duplicating that plumbing at the workspace-snapshot level is a deliberate v1 scope
          // limit, documented in docs/ai-assistant.md.
          openBehaviorTreeId: null,
          viewMode,
          workspaceMode: isWorkspaceStacked
            ? (isMobileSplitView ? 'mobile-split' : 'mobile-single')
            : 'desktop',
          currentLayout: {
            id: activeWorkspaceLayoutId,
            title: activeWorkspaceLayout?.title ?? 'Current workspace',
            panels: workspacePanels.map(panel => ({
              id: panel.id,
              type: panel.type,
              title: panel.title,
              configuration: {
                ...(panel.cameraTopic ? { cameraTopic: panel.cameraTopic } : {}),
                ...(panel.layoutId ? { layoutId: panel.layoutId } : {}),
                ...(panel.panelState ? { panelState: panel.panelState } : {}),
              },
            })),
            layout: capturedWorkspaceLayout,
          },
          savedLayouts: savedWorkspaceLayouts.map(layout => ({
            id: layout.id,
            title: layout.title,
            panels: layout.panels.map(panel => ({
              id: panel.id,
              type: panel.type,
              title: panel.title,
              configuration: {
                ...(panel.cameraTopic ? { cameraTopic: panel.cameraTopic } : {}),
                ...(panel.layoutId ? { layoutId: panel.layoutId } : {}),
                ...(panel.panelState ? { panelState: panel.panelState } : {}),
              },
            })),
            layout: layout.layout,
          })),
          panelCatalog: panelCatalog.map(panel => ({ id: panel.id, name: panel.name })),
          ...(connectionNavigation ? { connections: {
            current: connectionNavigation.activeTabId,
            tabs: connectionNavigation.tabs.filter(tab => !tab.isClosing).map(tab => ({
              id: tab.id, label: tab.label, description: tab.description, status: tab.status, current: tab.id === connectionNavigation.activeTabId,
            })),
          } } : {}),
          app: {
            version: APP_VERSION,
            theme: appControls?.themeId ?? 'unknown',
            themes: appControls?.themes ?? [],
            panels: (installedPanelRegistry.allPanels ?? []).map(panel => ({
              id: panel.manifest.id, name: panel.manifest.name, version: panel.manifest.version, origin: panel.origin, enabled: panel.isEnabled,
            })),
            panelIssues: (installedPanelRegistry.issues ?? []).map(issue => issue.message),
          },
          ...(btExecution.treeName ? { behaviorTreeExecution: {
            running: btExecution.isExecuting,
            ...(btExecution.isPaused ? { paused: true } : {}),
            treeName: btExecution.treeName,
            ...(btExecution.activeNodeLabel ? { activeNode: btExecution.activeNodeLabel } : {}),
            ...(btExecution.status ? { status: btExecution.status } : {}),
            ...(btExecution.isExecuting && btExecution.startedAt ? { runningForSec: Math.round((Date.now() - btExecution.startedAt) / 1000) } : {}),
            ...(btExecution.isPersistent ? { persistent: true } : {}),
          } } : {}),
        })}
      />
    </div>
  );
};

export default MainControlView;
