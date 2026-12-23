import React, { useEffect, useState } from 'react';
import { FiArrowLeft, FiArrowRight, FiCornerDownRight, FiMinus, FiPlus, FiScissors, FiTrash2, FiX } from 'react-icons/fi';
import ValueInspector from '../components/execution/ValueInspector';
import type { SourceNode } from './projection';
import type { RuntimeLog, RuntimeNode } from './types';
import type { NativeTreeController } from './useNativeTreeController';
import '../components/execution/ExecutionDetails.css';
import './NativeInspector.css';

type Tone = 'neutral' | 'running' | 'success' | 'error';

/** A node goes back to idle once its parent finishes, so what it last returned says more than "idle". */
function nodeState({ status, nativeStatus, lastResult }: RuntimeNode): { tone: Tone; label: string } {
  if (status === 'running') return { tone: 'running', label: 'Running' };
  if (status === 'success') return { tone: 'success', label: 'Succeeded' };
  if (status === 'failure') return { tone: 'error', label: 'Failed' };
  if (nativeStatus === 'unavailable') return { tone: 'neutral', label: 'State unknown' };
  if (nativeStatus === 'SKIPPED') return { tone: 'neutral', label: 'Skipped' };
  if (lastResult) return { tone: lastResult === 'success' ? 'success' : 'error', label: `Last run ${lastResult === 'success' ? 'succeeded' : 'failed'}` };
  return { tone: 'neutral', label: 'Idle' };
}

function Card({
  label,
  title,
  tone = 'neutral',
  state,
  detail,
  onClose,
  footer,
  children,
}: {
  label: string;
  title: string;
  tone?: Tone;
  state?: string;
  detail?: string;
  onClose: () => void;
  footer?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <aside className={`bt-exec-card bt-native-inspector tone-${tone}`} aria-label={label}>
      <header className="bt-exec-card-header">
        <div className="bt-exec-card-heading">
          {state && (
            <span className="bt-exec-card-kicker">
              <i aria-hidden="true" />
              {state}
            </span>
          )}
          <h4 title={title}>{title}</h4>
          {detail && <span className="bt-exec-card-target">{detail}</span>}
        </div>
        <button type="button" className="ui-close" aria-label="Close inspector" onClick={onClose}>
          <FiX aria-hidden="true" />
        </button>
      </header>
      {children && <div className="bt-exec-card-body">{children}</div>}
      {footer && <footer className="bt-native-inspector-actions">{footer}</footer>}
    </aside>
  );
}

function PortEditor({ node, controller }: { node: SourceNode; controller: NativeTreeController }) {
  const [attributes, setAttributes] = useState(node.attributes);
  const [port, setPort] = useState('');
  const [value, setValue] = useState('');
  useEffect(() => setAttributes(node.attributes), [node.attributes]);
  const commit = (next: Record<string, string>) => {
    setAttributes(next);
    controller.setAttributes(node.editId!, next);
  };
  return (
    <form
      className="bt-native-ports"
      aria-label="Ports"
      onSubmit={event => {
        event.preventDefault();
        if (!port.trim()) return;
        commit({ ...attributes, [port.trim()]: value });
        setPort('');
        setValue('');
      }}
    >
      {Object.entries(attributes).map(([name, entry]) => (
        <React.Fragment key={name}>
          <span title={name}>{name}</span>
          <input
            aria-label={`Node attribute ${name}`}
            value={entry}
            onChange={event => setAttributes({ ...attributes, [name]: event.target.value })}
            onBlur={() => commit(attributes)}
            onKeyDown={event => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              event.currentTarget.blur();
            }}
          />
          <button
            type="button"
            className="ui-close"
            aria-label={`Remove attribute ${name}`}
            title="Remove"
            onClick={() => {
              const next = { ...attributes };
              delete next[name];
              commit(next);
            }}
          >
            <FiMinus aria-hidden="true" />
          </button>
        </React.Fragment>
      ))}
      <input
        aria-label="New attribute or port"
        placeholder="New port"
        value={port}
        onChange={event => setPort(event.target.value)}
      />
      <input
        aria-label="New port value"
        placeholder="Value or {key}"
        title="{key} reads a value from the blackboard"
        value={value}
        onChange={event => setValue(event.target.value)}
      />
      <button type="submit" className="ui-close" aria-label="Add port" title="Add port" disabled={!port.trim()}>
        <FiPlus aria-hidden="true" />
      </button>
    </form>
  );
}

/** What the ROS action or service behind a node reported in this run: errors, the latest feedback and the result. */
function Execution({ logs }: { logs: RuntimeLog[] }) {
  const last = (field: 'feedback' | 'result') => [...logs].reverse().find(log => log[field] !== undefined)?.[field];
  const feedback = last('feedback');
  const result = last('result');
  const errors = Array.from(new Set(logs.map(log => log.error).filter(Boolean)));
  return (
    <>
      {errors.length > 0 && (
        <section className="bt-exec-section problem" aria-label="What went wrong">
          <h5>What went wrong</h5>
          {errors.map(error => (
            <p className="bt-exec-message" key={error}>{error}</p>
          ))}
        </section>
      )}
      {feedback !== undefined && (
        <section className="bt-exec-section" aria-label="Feedback">
          <h5>Feedback</h5>
          <ValueInspector value={feedback} label="feedback" emptyText="Empty feedback" />
        </section>
      )}
      {result !== undefined && (
        <section className="bt-exec-section" aria-label="Result">
          <h5>Result</h5>
          <ValueInspector value={result} label="result" emptyText="No result fields" />
        </section>
      )}
    </>
  );
}

/** The node that was clicked: its state, its ports and, in a tree you can edit, the actions on it. */
export function NodeInspector({
  node,
  logs,
  controller,
  onClose,
}: {
  node: SourceNode;
  logs: RuntimeLog[];
  controller: NativeTreeController;
  onClose: () => void;
}) {
  const { tone, label } = nodeState(node);
  const editId = controller.editable ? node.editId : undefined;
  // The title already shows the name, and Groot2 adds two fields of its own.
  const ports = Object.entries(node.attributes || node.ports || {}).filter(
    ([name, value]) => name !== '_fullpath' && name !== '_uid' && !(name === 'name' && value === node.label)
  );
  const hasExecution = logs.some(log => log.error || log.feedback !== undefined || log.result !== undefined);
  const actions = (node.subtreeId || editId) && (
    <>
      {node.subtreeId && (
        <button type="button" className="ui-action" onClick={() => controller.openSubtree(node.subtreeView!)}>
          <FiCornerDownRight aria-hidden="true" />
          Open subtree
        </button>
      )}
      {editId && (
        <div className="bt-native-inspector-tools" role="group" aria-label="Edit node">
          <button type="button" className="ui-close" aria-label="Earlier" title="Run earlier" disabled={!node.parentId} onClick={() => controller.reorder(editId, -1)}>
            <FiArrowLeft aria-hidden="true" />
          </button>
          <button type="button" className="ui-close" aria-label="Later" title="Run later" disabled={!node.parentId} onClick={() => controller.reorder(editId, 1)}>
            <FiArrowRight aria-hidden="true" />
          </button>
          <button type="button" className="ui-close" aria-label="Detach node" title="Detach from its parent" disabled={!node.parentId} onClick={() => controller.disconnect(editId)}>
            <FiScissors aria-hidden="true" />
          </button>
          <button
            type="button"
            className="ui-close is-danger"
            aria-label="Delete branch"
            title="Delete with everything below it"
            onClick={() => {
              controller.remove(editId);
              onClose();
            }}
          >
            <FiTrash2 aria-hidden="true" />
          </button>
        </div>
      )}
    </>
  );
  return (
    <Card
      label="Node details"
      title={node.label}
      tone={tone}
      state={label}
      detail={node.type === node.label ? undefined : node.type}
      onClose={onClose}
      footer={actions}
    >
      {(node.feedback || hasExecution || editId || ports.length > 0) && (
        <>
          {node.feedback && <p className="bt-exec-message">{node.feedback}</p>}
          {editId ? (
            <PortEditor key={editId} node={node} controller={controller} />
          ) : (
            ports.length > 0 && (
              <dl className="bt-native-ports is-readonly">
                {ports.map(([name, value]) => (
                  <React.Fragment key={name}>
                    <dt>{name}</dt>
                    <dd>{value || '""'}</dd>
                  </React.Fragment>
                ))}
              </dl>
            )
          )}
          {hasExecution && <Execution logs={logs} />}
        </>
      )}
    </Card>
  );
}

/** The XML of the whole tree, opened from the tree menu. */
export function SourceInspector({ controller, onClose }: { controller: NativeTreeController; onClose: () => void }) {
  return (
    <Card
      label="XML source editor"
      title="XML source"
      detail={controller.observed ? 'View only' : 'Editing here drops unconnected nodes and the layout. Save first to keep them.'}
      onClose={onClose}
    >
      <textarea
        aria-label="Tree XML"
        spellCheck={false}
        value={controller.sourceXml || ''}
        readOnly={controller.locked}
        onChange={event => controller.changeDocument({ xml: event.target.value, mainTreeId: undefined })}
      />
    </Card>
  );
}
