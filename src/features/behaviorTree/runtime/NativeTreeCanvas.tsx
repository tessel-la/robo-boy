import React, { useEffect, useMemo, useRef, useState } from 'react';
import ReactFlow, {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlowProvider,
  useNodesState,
  useReactFlow,
  useStore,
} from 'reactflow';
import type { NodeProps } from 'reactflow';
import { NodeInspector, SourceInspector } from './NativeInspector';
import type { RuntimeNode } from './types';
import type { NativeTreeController } from './useNativeTreeController';
import type { SourceNode } from './projection';
import type { RuntimeState } from './types';
import { arrangeBehaviorTree } from '../layoutUtils';
import { ORDERED_EDGE_STYLE } from '../orderUtils';
import SubtreeParentButton, { useSubtreeReturnAnchor } from '../components/SubtreeParentButton';
import '../components/nodes/NodeStyles.css';
import './NativeTreeCanvas.css';

function NativeNode({ data, selected }: NodeProps<RuntimeNode>) {
  const status = data.status === 'idle' ? data.lastResult || 'idle' : data.status;
  const attributes = (data as SourceNode).attributes || data.ports || {};
  const bindings = Object.entries(attributes).filter(([, value]) => /^\{[^{}]+\}$/.test(value));
  return (
    <div
      className={`bt-node bt-native-node status-${status}${selected ? ' selected' : ''}`}
      data-testid={`native-node-${data.id}`}
      title={(data as SourceNode).subtreeId ? 'Double-click to open this subtree instance' : undefined}
    >
      <Handle type="target" position={Position.Top} className="bt-handle" />
      <div className="bt-node-header">
        <span className="bt-node-type">{data.type}</span>
      </div>
      <div className="bt-node-content">
        <div className="bt-node-label" title={data.label}>
          {data.label}
        </div>
        <div className="bt-node-detail">
          {data.status === 'idle' && data.lastResult ? `Last result: ${data.lastResult}` : data.status}
        </div>
        {bindings.length > 0 && (
          <div className="bt-data-flow">
            {bindings.map(([name, value]) => (
              <span key={name} title={`${name} → ${value}`}>
                <i />
                {name}: {value}
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="bt-node-status">
        <div className={`bt-status-indicator status-${status}`} />
      </div>
      <Handle
        type="source"
        position={Position.Bottom}
        className="bt-handle"
        isConnectableStart={(data as SourceNode).childrenPolicy !== 'none'}
      />
    </div>
  );
}
const nodeTypes = { native: NativeNode };

function NativeViewport({
  arrange,
  follow,
  nodes,
  viewKey,
  onArrange,
}: {
  arrange: number;
  follow: boolean;
  nodes: SourceNode[];
  viewKey: string;
  onArrange: (positions: Array<{ id: string; x: number; y: number }>) => void;
}) {
  const { fitView, getNodes, getEdges, setNodes } = useReactFlow();
  // Wait for THIS view, not the previous React Flow store's measured nodes.
  const initialized = useStore(
    state =>
      nodes.length > 0 &&
      state.nodeInternals.size === nodes.length &&
      nodes.every(node => {
        const measured = state.nodeInternals.get(node.id);
        return !!measured?.width && !!measured.height;
      })
  );
  const fitted = useRef<string>();
  const arrangeCommit = useRef(onArrange);
  arrangeCommit.current = onArrange;
  const size = useStore(state => `${state.width}:${state.height}`);
  useEffect(() => {
    if (!initialized || size.split(':').some(dimension => Number(dimension) <= 0)) return;
    const request = `${size}:${arrange}`;
    if (fitted.current === request) return;
    const explicitArrange = fitted.current !== undefined && !fitted.current.endsWith(`:${arrange}`);
    fitted.current = request;
    const arranged =
      explicitArrange || !nodes.some(node => node.position) ? arrangeBehaviorTree(getNodes(), getEdges()) : null;
    if (arranged) setNodes(arranged);
    // Layout first, then fit the painted, measured graph. Live status updates
    // never rerun this effect; user zoom/pan owns the viewport between views.
    let paintFrame = 0;
    const layoutFrame = requestAnimationFrame(() => {
      paintFrame = requestAnimationFrame(() => {
        void fitView({ padding: 0.22 });
        if (explicitArrange && arranged)
          arrangeCommit.current(
            arranged.filter(node => node.data.editId).map(node => ({ id: node.data.editId, ...node.position }))
          );
      });
    });
    return () => {
      cancelAnimationFrame(layoutFrame);
      cancelAnimationFrame(paintFrame);
    };
  }, [initialized, size, viewKey, arrange, fitView, getNodes, getEdges, setNodes]);
  const active = [...nodes].reverse().find(node => node.status === 'running')?.id;
  useEffect(() => {
    if (initialized && follow && active) void fitView({ nodes: [{ id: active }], maxZoom: 1.2, duration: 250 });
  }, [initialized, follow, active, fitView]);
  return null;
}

function NativeCanvasContent({
  controller,
  state,
  interactionMode,
  follow,
  arrange,
  onManualNavigation,
}: {
  controller: NativeTreeController;
  state: RuntimeState;
  interactionMode: 'pan' | 'select';
  follow: boolean;
  arrange: number;
  onManualNavigation: () => void;
}) {
  const { screenToFlowPosition } = useReactFlow();
  const [edgeChild, setEdgeChild] = useState<string | null>(null);
  const [inspectedId, setInspectedId] = useState<string | null>(null);
  const inspectTimer = useRef<ReturnType<typeof setTimeout>>();
  const pendingClick = useRef<string | null>(null);
  const clearPendingClick = () => {
    clearTimeout(inspectTimer.current);
    pendingClick.current = null;
  };
  useEffect(() => clearPendingClick, [controller.viewKey]);
  useEffect(() => {
    clearPendingClick();
    setInspectedId(null);
  }, [controller.viewKey, controller.sourceOpen]);
  useEffect(() => {
    if (!controller.sourceOpen && !inspectedId) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        clearPendingClick();
        controller.setSourceOpen(false);
        setInspectedId(null);
      }
    };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [controller.sourceOpen, controller.setSourceOpen, inspectedId]);
  const edges = useMemo(
    () =>
      controller.nodes
        .filter(node => node.parentId)
        .map(node => ({
          id: `${node.parentId}-${node.id}`,
          source: node.parentId!,
          target: node.id,
          label: node.childOrder ? String(node.childOrder) : undefined,
          animated: node.status === 'running',
        })),
    [controller.nodes]
  );
  const [nodes, setNodes, onNodesChange] = useNodesState<SourceNode>([]);
  const canvasRef = useRef<HTMLDivElement>(null);
  const parentAnchor = useSubtreeReturnAnchor(canvasRef, !!controller.viewTreeId, controller.viewKey, nodes);
  useEffect(() => {
    setNodes(previous => {
      const existing = new Map(previous.map(node => [node.id, node]));
      const updated = controller.nodes.map(data => ({
        ...existing.get(data.id),
        id: data.id,
        type: 'native',
        position: data.position || existing.get(data.id)?.position || { x: 0, y: 0 },
        data,
      }));
      if (!previous.length || updated.some(node => !existing.has(node.id) && !node.data.position)) {
        return arrangeBehaviorTree(updated, edges).map(node => ({
          ...node,
          position: node.data.position || node.position,
        }));
      }
      return updated;
    });
  }, [controller.nodes, controller.viewKey, edges, setNodes]);
  const selected = controller.nodes.find(node => node.id === inspectedId);
  const nodeLogs = !controller.observed && selected?.runtimeId ? state.logs.filter(log => log.id === selected.runtimeId) : [];
  return (
    <div
      ref={canvasRef}
      className="bt-canvas"
      data-testid="bt-canvas"
      onDragOver={event => {
        if (controller.editable) {
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
        }
      }}
      onDrop={event => {
        event.preventDefault();
        if (!controller.editable) return;
        try {
          const payload = JSON.parse(event.dataTransfer.getData('application/reactflow'));
          const position = screenToFlowPosition({ x: event.clientX, y: event.clientY });
          if (payload.native && payload.savedTree) controller.addSaved(payload.savedTree, position);
          else if (payload.native && typeof payload.tag === 'string')
            controller.addNode(payload.tag, payload.attributes, position);
          else if (payload.item?.nativeDocument) controller.addSaved(payload.item, position);
          else throw new Error('Drop a node or a subtree of this tree type.');
        } catch (err) {
          controller.reportError((err as Error).message);
        }
      }}
      onPointerDownCapture={event => {
        if ((event.target as Element).closest('.react-flow__minimap')) onManualNavigation();
      }}
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        nodeTypes={nodeTypes}
        nodesDraggable={controller.editable}
        nodeDragThreshold={4}
        nodesConnectable={controller.editable}
        onConnect={connection => {
          const parent = controller.nodes.find(node => node.id === connection.source)?.editId;
          const child = controller.nodes.find(node => node.id === connection.target)?.editId;
          if (parent && child) controller.connect(parent, child);
        }}
        onNodeDragStop={(_, __, dragged) => {
          controller.move(
            dragged.filter(node => node.data.editId).map(node => ({ id: node.data.editId!, ...node.position }))
          );
        }}
        onEdgeClick={(_, edge) => {
          clearPendingClick();
          setInspectedId(null);
          setEdgeChild(controller.nodes.find(node => node.id === edge.target)?.editId || null);
        }}
        zoomOnDoubleClick={false}
        panOnDrag={interactionMode === 'pan'}
        selectionOnDrag={interactionMode === 'select'}
        onNodeClick={(event, node) => {
          const second = pendingClick.current === node.id;
          clearPendingClick();
          setEdgeChild(null);
          const path = node.data.subtreeView;
          if (!path || !event.detail) setInspectedId(node.id);
          // Counted here because Firefox sends no double-click for two taps.
          else if (second) controller.openSubtree(path);
          else {
            // Wait for a second click before an inspector can cover the node.
            pendingClick.current = node.id;
            inspectTimer.current = setTimeout(() => {
              pendingClick.current = null;
              setInspectedId(node.id);
            }, 400);
          }
        }}
        onPaneClick={() => {
          clearPendingClick();
          setInspectedId(null);
          setEdgeChild(null);
        }}
        onMoveStart={event => {
          if (event) onManualNavigation();
        }}
        minZoom={0.05}
        maxZoom={2}
        deleteKeyCode={null}
        defaultEdgeOptions={{
          style: { stroke: 'var(--primary-color)', strokeWidth: 2 },
          ...ORDERED_EDGE_STYLE,
        }}
      >
        <NativeViewport
          arrange={arrange}
          follow={follow}
          nodes={controller.nodes}
          viewKey={controller.viewKey}
          onArrange={controller.move}
        />
        <Background variant={BackgroundVariant.Dots} gap={16} size={1} />
        <Controls
          showInteractive={false}
          onZoomIn={onManualNavigation}
          onZoomOut={onManualNavigation}
          onFitView={onManualNavigation}
        />
        <MiniMap zoomable pannable style={{ background: 'var(--card-bg)', border: '1px solid var(--border-color)' }} />
      </ReactFlow>
      {parentAnchor && <SubtreeParentButton anchor={parentAnchor} onNavigate={controller.parentView} />}
      {controller.error && (
        <div className="bt-native-alert" role="alert">
          {controller.error}
        </div>
      )}
      {edgeChild && controller.editable && (
        <div className="bt-native-edge-actions">
          <button
            className="ui-action"
            onClick={() => {
              controller.disconnect(edgeChild);
              setEdgeChild(null);
            }}
          >
            Disconnect nodes
          </button>
        </div>
      )}
      {controller.sourceOpen ? (
        <SourceInspector controller={controller} onClose={() => controller.setSourceOpen(false)} />
      ) : (
        selected && (
          <NodeInspector node={selected} logs={nodeLogs} controller={controller} onClose={() => setInspectedId(null)} />
        )
      )}
    </div>
  );
}

export default function NativeTreeCanvas(props: React.ComponentProps<typeof NativeCanvasContent>) {
  // A new definition/view needs fresh DOM measurements, even if its source IDs
  // overlap the old view. Execution updates keep this store and viewport intact.
  return (
    <ReactFlowProvider key={props.controller.viewKey}>
      <NativeCanvasContent {...props} />
    </ReactFlowProvider>
  );
}
