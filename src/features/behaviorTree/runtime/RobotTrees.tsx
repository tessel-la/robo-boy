import React, { useState } from 'react';
import { FiArrowLeft, FiRefreshCw } from 'react-icons/fi';
import type { useRemoteTreeRuntime } from './useRemoteTreeRuntime';
import type { RuntimeObservation } from './types';
import { TreeTypeIcon } from './treeTypes';
import { treeFormats } from './xml';

/** The native tree types of the connected robot, each with its switch and the trees it runs by itself. */
export default function RobotTrees({
  runtime,
  replay,
  watched,
  disabled,
  onWatch,
}: {
  runtime: ReturnType<typeof useRemoteTreeRuntime>;
  replay: boolean;
  watched: RuntimeObservation | null;
  disabled: boolean;
  /** Null goes back to the editor. */
  onWatch: (tree: RuntimeObservation | null) => void;
}) {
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
  const types = treeFormats.map(format => {
    const descriptor = state.runtimes.find(item => item.id === format.id);
    const trees = state.observations.filter(item => item.runtime === format.id);
    const enabled = !!descriptor && descriptor.enabled !== false;
    return {
      ...format,
      descriptor,
      enabled,
      // The robot does not look for the trees of a type that is off.
      trees: descriptor?.enabled === false ? [] : trees,
      usable: !!descriptor?.available || trees.length > 0,
      running: enabled && state.session?.runtime === format.id && state.session.state === 'running',
    };
  });
  const missing = !state.connected || types.some(type => !type.usable);
  const alert = error || (state.connected ? state.error : null);
  if (replay && !state.observations.length) return null;
  return (
    <div className="bt-menu-section">
      <div className="bt-menu-section-top">
        <span className="bt-menu-label">{replay ? 'Recorded trees' : 'On this robot'}</span>
        {!replay && !state.connected && (
          <small className="bt-menu-note" title={state.error || undefined}>
            {client ? 'No answer' : 'Not connected'}
          </small>
        )}
        {!replay && missing && (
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
        )}
      </div>
      {types.map(({ id, label, descriptor, enabled, trees, usable, running }) => (
        <React.Fragment key={id}>
          {!replay && (
            <label
              className="bt-menu-row bt-type-row"
              title={descriptor?.available ? `${label} ${descriptor.version || ''}`.trim() : descriptor?.reason}
            >
              <TreeTypeIcon type={id} />
              <span className="bt-menu-row-label">{label}</span>
              {!state.connected ? null : !usable ? (
                <small>Not installed</small>
              ) : !enabled ? (
                <small>Trees hidden</small>
              ) : !descriptor?.available ? (
                <small>View only</small>
              ) : (
                running && <small>Off stops its run</small>
              )}
              <input
                type="checkbox"
                role="switch"
                aria-label={`Use ${label}`}
                checked={enabled}
                disabled={busy || !state.connected || !usable}
                onChange={event => {
                  const { checked } = event.target;
                  void perform(() => client?.setEnabled(id, checked));
                }}
              />
              <span className="bt-persistent-toggle-track" aria-hidden="true">
                <span />
              </span>
            </label>
          )}
          {trees.map(tree => (
            <button
              key={tree.id}
              type="button"
              className="bt-menu-row bt-robot-tree"
              aria-pressed={watched?.id === tree.id}
              disabled={disabled}
              title={tree.source}
              onClick={() => onWatch(tree)}
            >
              {replay && <TreeTypeIcon type={id} />}
              <span className="bt-menu-row-label">{tree.name}</span>
              <small>{tree.connected && state.connected ? tree.state : 'disconnected'}</small>
            </button>
          ))}
        </React.Fragment>
      ))}
      {watched && (
        <button type="button" className="bt-menu-row" onClick={() => onWatch(null)}>
          <FiArrowLeft aria-hidden="true" />
          <span className="bt-menu-row-label">Back to editor</span>
        </button>
      )}
      {alert && (
        <p role="alert" className="bt-native-error">
          {alert}
        </p>
      )}
    </div>
  );
}
