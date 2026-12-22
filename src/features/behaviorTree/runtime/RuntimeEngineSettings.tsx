import React, { useState } from 'react';
import { FiRefreshCw } from 'react-icons/fi';
import type { useRemoteTreeRuntime } from './useRemoteTreeRuntime';
import type { RuntimeState } from './types';
import { TreeTypeIcon } from './treeTypes';
import { treeFormats } from './xml';

/** Only what the switch itself cannot say: the version, or why the type cannot run. */
function detail(state: RuntimeState, connected: boolean, id: string) {
  if (!state.connected) return connected ? 'No answer from the robot' : 'Not connected';
  const descriptor = state.runtimes.find(item => item.id === id);
  if (descriptor?.available) return descriptor.version || '';
  if (state.observations.some(item => item.runtime === id)) return 'View only';
  return descriptor?.reason || 'Not installed on the robot';
}

export default function RuntimeEngineSettings({ runtime }: { runtime: ReturnType<typeof useRemoteTreeRuntime> }) {
  const { client, state } = runtime;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const perform = async (action: () => Promise<unknown> | undefined) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="bt-menu-section">
      <div className="bt-menu-section-top">
        <span className="bt-menu-label">Tree types on this robot</span>
        <button
          type="button"
          className="ui-close bt-menu-refresh"
          aria-label="Look for tree types again"
          title="Look again"
          disabled={busy || !client}
          onClick={() => void perform(() => client?.discover())}
        >
          <FiRefreshCw aria-hidden="true" />
        </button>
      </div>
      {treeFormats.map(format => {
        const descriptor = state.runtimes.find(item => item.id === format.id);
        const enabled = !!descriptor && descriptor.enabled !== false;
        const usable = descriptor?.available || state.observations.some(item => item.runtime === format.id);
        const note = detail(state, !!client, format.id);
        return (
          <label className="bt-menu-row bt-type-row" key={format.id} title={descriptor?.reason}>
            <TreeTypeIcon type={format.id} />
            <span className="bt-menu-row-label">{format.label}</span>
            <small>{note}</small>
            <input
              type="checkbox"
              role="switch"
              aria-label={`Use ${format.label}`}
              checked={enabled}
              disabled={busy || !state.connected || !usable}
              onChange={event => {
                const { checked } = event.target;
                void perform(() => client?.setEnabled(format.id, checked));
              }}
            />
            <span className="bt-persistent-toggle-track" aria-hidden="true">
              <span />
            </span>
          </label>
        );
      })}
      <p className="bt-menu-hint">Turning a type off stops the tree robo-boy is running with it and hides its trees on the robot.</p>
      {(error || state.error) && (
        <p role="alert" className="bt-native-error">
          {error || state.error}
        </p>
      )}
    </div>
  );
}
