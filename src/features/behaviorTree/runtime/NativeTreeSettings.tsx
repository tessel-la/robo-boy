import React from 'react';
import { FiCheckCircle, FiCode, FiDownload, FiRotateCcw } from 'react-icons/fi';
import ContainedSelect from '../components/ContainedSelect';
import type { NativeTreeController } from './useNativeTreeController';
import type { RuntimeState } from './types';
import { treeFormats } from './xml';
import './NativeTreeSettings.css';

export function NativeTreeStatus({ controller, state }: { controller: NativeTreeController; state: RuntimeState }) {
  const format = treeFormats.find(
    format => format.id === (controller.observed?.runtime || controller.document?.runtime)
  );
  const descriptor = state.runtimes.find(runtime => runtime.id === format?.id);
  let label = 'Ready';
  let explanation = 'Run sends this tree to the robot and starts it.';
  if (controller.observed) {
    const record = controller.observed;
    label =
      descriptor?.enabled === false
        ? 'Monitoring off'
        : !state.connected || !record.connected
          ? 'Telemetry lost'
          : record.state === 'running'
            ? 'Watching · Running'
            : record.result === 'success'
              ? 'Watching · Succeeded'
              : record.result === 'failure'
                ? 'Watching · Failed'
                : 'Watching · Idle';
    explanation = `View only, from ${record.source}. The robot runs this tree itself.`;
  } else if (!state.connected) {
    label = 'Disconnected';
    explanation = 'Connect to a robot to run this tree.';
  } else if (!format) {
    label = 'Choose type';
    explanation = 'Both native types can read this XML. Choose one in the toolbar.';
  } else if (descriptor?.enabled === false) {
    label = 'Turned off';
    explanation = `Turn ${format.label} on in the tree menu to run this tree.`;
  } else if (!descriptor?.available) {
    label = 'Unavailable';
    explanation = descriptor?.reason || `${format.label} is not installed on the robot.`;
  } else if (state.session?.state === 'running' && !controller.session) {
    label = 'Robot busy';
    explanation = 'Another tree is running on the robot. Open it from the tree menu to watch or stop it.';
  } else if (controller.preview.error) {
    label = 'Incomplete';
    explanation = controller.preview.error;
  } else if (controller.busy) {
    label = 'Working…';
    explanation = 'Waiting for the robot.';
  } else if (controller.session) {
    const session = controller.session;
    label =
      session.state === 'completed'
        ? session.result === 'success'
          ? 'Succeeded'
          : 'Failed'
        : { loaded: 'Ready', running: 'Running', stopped: 'Stopped', cancelled: 'Cancelled', error: 'Error' }[
            session.state
          ];
    if (session.state !== 'loaded') explanation = session.error || `${format?.label}: ${label}.`;
  }
  return (
    <span
      className="bt-runtime-chip"
      role="status"
      title={`${explanation}${descriptor?.version ? ` ${format?.label} ${descriptor.version}.` : ''}`}
      data-testid="bt-runtime-state"
      data-state={(controller.observed || controller.session)?.state}
      data-result={(controller.observed || controller.session)?.result || undefined}
    >
      {label}
    </span>
  );
}

/** Everything to do with the open native tree that is not needed while running it. */
export default function NativeTreeSettings({
  controller,
  onClose,
}: {
  controller: NativeTreeController;
  onClose: () => void;
}) {
  const { observed, preview } = controller;
  const openSource = () => {
    controller.setSourceOpen(true);
    onClose();
  };
  const source = controller.sourceXml && (
    <button type="button" className="bt-menu-row" onClick={openSource}>
      <FiCode aria-hidden="true" />
      <span className="bt-menu-row-label">XML source</span>
    </button>
  );
  if (observed) return source || null;
  return (
    <>
      {/* With one definition there is nothing to choose. */}
      {preview.trees.length > 1 && (
        <div className="bt-main-tree-field" role="group" aria-label="Execution tree">
          <span className="bt-menu-label">Tree to run</span>
          <ContainedSelect
            ariaLabel="Main XML tree"
            value={controller.document?.mainTreeId || preview.mainTreeId || ''}
            options={[
              { value: '', label: 'Choose a tree', disabled: true },
              ...preview.trees.map(tree => ({
                value: tree.getAttribute('ID')!,
                label: tree.getAttribute('ID')!,
              })),
            ]}
            disabled={controller.locked}
            onChange={mainTreeId => controller.changeDocument({ mainTreeId })}
          />
        </div>
      )}
      {controller.ready && !preview.error && (
        <button
          type="button"
          className="bt-menu-row"
          title="Check on the robot without running"
          disabled={controller.locked}
          onClick={controller.validate}
        >
          <FiCheckCircle aria-hidden="true" />
          <span className="bt-menu-row-label">Check tree</span>
        </button>
      )}
      {controller.ready && controller.session && (
        <button
          type="button"
          className="bt-menu-row"
          title="Clear the results of the last run"
          disabled={controller.locked}
          onClick={controller.reset}
        >
          <FiRotateCcw aria-hidden="true" />
          <span className="bt-menu-row-label">Reset</span>
        </button>
      )}
      {source}
      {controller.differentHostTree && (
        <button
          type="button"
          className="bt-menu-row"
          disabled={controller.busy}
          onClick={() => {
            controller.showHost();
            onClose();
          }}
        >
          <FiDownload aria-hidden="true" />
          <span className="bt-menu-row-label">Open the tree on the robot</span>
          <small>Replaces this one</small>
        </button>
      )}
      {controller.actionError ? (
        <p className="bt-menu-hint bt-native-error">{controller.actionError}</p>
      ) : (
        controller.notice && (
          <p className="bt-menu-hint" role="status">
            {controller.notice}
          </p>
        )
      )}
    </>
  );
}
