import { act, createEvent, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import NodePalette from '../components/NodePalette';
import { NodeInspector } from './NativeInspector';
import NativeTreeCanvas from './NativeTreeCanvas';
import type { SourceNode } from './projection';
import type { RuntimeObservation } from './types';
import { useNativeTreeController, type NativeTreeController } from './useNativeTreeController';
import type { useRemoteTreeRuntime } from './useRemoteTreeRuntime';
import { nativeTreeFromXml } from './xml';

const xml = `<root BTCPP_format="4" main_tree_to_execute="Main">
  <BehaviorTree ID="Main"><Sequence name="Mission">
    <Wait name="First" seconds="1"/><Wait name="Second" seconds="{pause}"/><SubTree ID="Dock" name="Dock"/>
  </Sequence></BehaviorTree>
  <BehaviorTree ID="Dock"><AlwaysSuccess name="Docked"/></BehaviorTree>
</root>`;
let controller: NativeTreeController;
let runtime: ReturnType<typeof useRemoteTreeRuntime>;

function Editor({ observed }: { observed?: RuntimeObservation }) {
  const [tree, setTree] = useState(() => nativeTreeFromXml(xml, 'btcpp'));
  controller = useNativeTreeController(tree, runtime, setTree, undefined, undefined, observed);
  return (
    <>
      <NodePalette
        ros={null}
        isConnected
        isCollapsed={false}
        onToggleCollapse={() => {}}
        nativeCatalog={{
          runtime: 'btcpp',
          locked: controller.locked,
          trees: [],
          onAdd: controller.addNode,
          onAddSaved: controller.addSaved,
        }}
      />
      <NativeTreeCanvas
        controller={controller}
        state={runtime.state}
        interactionMode="pan"
        follow={false}
        arrange={0}
        onManualNavigation={() => {}}
      />
    </>
  );
}
const canvas = () => screen.getByTestId('bt-canvas');
const node = (label: string) => within(canvas()).getByText(label, { selector: '.bt-node-label' }).closest('.bt-node')!;
/** A keyboard or assistive click has no click count, so it inspects at once. */
const inspect = (label: string) => fireEvent.click(node(label));
const button = (name: string) => screen.getByRole('button', { name });
/** Names of the main tree's leaves, in the order in which they run. */
const order = () =>
  Array.from(
    new DOMParser().parseFromString(controller.document!.xml, 'text/xml').querySelectorAll('[ID="Main"] > Sequence > *')
  ).map(element => element.getAttribute('name'));

describe('native tree canvas', () => {
  beforeEach(() => {
    window.localStorage.clear();
    runtime = {
      client: null,
      state: { connected: true, runtimes: [], session: null, logs: [], error: null, observations: [] },
    } as unknown as typeof runtime;
  });
  afterEach(() => vi.useRealTimers());

  it('edits, adds and removes the attributes of a node', () => {
    render(<Editor />);
    inspect('First');
    const seconds = screen.getByLabelText('Node attribute seconds');
    fireEvent.change(seconds, { target: { value: '2.5' } });
    expect(controller.document!.xml).not.toContain('seconds="2.5"');
    fireEvent.blur(seconds);
    expect(controller.document!.xml).toContain('seconds="2.5"');
    expect(button('Add port')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('New attribute or port'), { target: { value: ' _skipIf ' } });
    fireEvent.change(screen.getByLabelText('New port value'), { target: { value: 'done' } });
    fireEvent.click(button('Add port'));
    expect(controller.document!.xml).toContain('_skipIf="done"');
    expect(screen.getByLabelText('New attribute or port')).toHaveValue('');
    fireEvent.click(button('Remove attribute _skipIf'));
    expect(controller.document!.xml).not.toContain('_skipIf');
  });

  it('reorders, detaches and deletes nodes from the inspector', () => {
    render(<Editor />);
    expect(order()).toEqual(['First', 'Second', 'Dock']);
    inspect('Second');
    fireEvent.click(button('Earlier'));
    expect(order()).toEqual(['Second', 'First', 'Dock']);
    fireEvent.click(button('Later'));
    expect(order()).toEqual(['First', 'Second', 'Dock']);
    fireEvent.click(button('Delete branch'));
    expect(order()).toEqual(['First', 'Dock']);
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    inspect('First');
    fireEvent.click(button('Detach node'));
    expect(node('First')).toBeInTheDocument();
    expect(controller.error).toContain('Connect all nodes');
  });

  it('inspects a subtree after one click and opens it after two', () => {
    vi.useFakeTimers();
    render(<Editor />);
    fireEvent.click(node('Dock'), { detail: 1 });
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    act(() => void vi.advanceTimersByTime(400));
    expect(screen.getByRole('complementary')).toHaveTextContent('SubTree');
    fireEvent.click(button('Close inspector'));
    // Two taps on different nodes are not a double tap.
    fireEvent.click(node('Dock'), { detail: 1 });
    fireEvent.click(node('First'), { detail: 1 });
    expect(controller.viewTreeId).toBeFalsy();
    fireEvent.click(node('Dock'), { detail: 1 });
    fireEvent.click(node('Dock'), { detail: 1 });
    expect(node('Docked')).toBeInTheDocument();
    expect(within(canvas()).queryByTitle('First')).not.toBeInTheDocument();
  });

  it('adds nodes from the palette by click and by drop, and refuses foreign ones', () => {
    render(<Editor />);
    const drop = (payload: unknown) => {
      fireEvent.dragOver(canvas(), { dataTransfer: {} });
      const event = createEvent.drop(canvas(), { dataTransfer: { getData: () => JSON.stringify(payload) } });
      // jsdom has no DragEvent, so it leaves out where the drop happened.
      Object.assign(event, { clientX: 40, clientY: 60 });
      fireEvent(canvas(), event);
    };
    const before = controller.nodes.length;
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'inverter' } });
    const entry = screen.getByRole('button', { name: /Inverter/ });
    fireEvent.click(entry);
    const setData = vi.fn();
    fireEvent.dragStart(entry, { dataTransfer: { setData } });
    drop(JSON.parse(setData.mock.calls[0][1]));
    expect(controller.actionError).toBeNull();
    expect(controller.nodes.slice(before).map(added => added.type)).toEqual(['Inverter', 'Inverter']);
    drop({ type: 'action' });
    expect(controller.nodes).toHaveLength(before + 2);
    expect(controller.actionError).toContain('Drop a node or a subtree of this tree type');
  });

  it.each([
    [{ status: 'running', nativeStatus: 'RUNNING' }, 'Running'],
    [{ status: 'success', nativeStatus: 'SUCCESS' }, 'Succeeded'],
    [{ status: 'failure', nativeStatus: 'FAILURE' }, 'Failed'],
    [{ status: 'idle', nativeStatus: 'SKIPPED', lastResult: 'success' }, 'Skipped'],
    [{ status: 'idle', nativeStatus: 'IDLE', lastResult: 'success' }, 'Last run succeeded'],
    [{ status: 'idle', nativeStatus: 'IDLE' }, 'Idle'],
    [{ status: 'idle', nativeStatus: 'unavailable' }, 'State unknown'],
  ])('describes %o as %s', (state, text) => {
    const node = { id: '1', parentId: null, type: 'Drive', label: 'Drive', feedback: '', ...state } as unknown as SourceNode;
    render(<NodeInspector node={node} logs={[]} controller={{ editable: false } as NativeTreeController} onClose={() => {}} />);
    // The type is not repeated under a node that has no name of its own.
    expect(screen.getByRole('complementary').textContent).toBe(`${text}Drive`);
  });

  it('shows what the action behind a node reported', () => {
    const node = { id: '1', parentId: null, type: 'RosAction', label: 'Drive', feedback: '', status: 'failure', nativeStatus: 'FAILURE' } as unknown as SourceNode;
    const logs = [
      { type: 'feedback', id: '1', feedback: { progress: 0.2 } },
      { type: 'feedback', id: '1', feedback: { progress: 0.7 } },
      { type: 'result', id: '1', result: { reached: false }, error: 'Goal aborted' },
    ];
    render(<NodeInspector node={node} logs={logs} controller={{ editable: false } as NativeTreeController} onClose={() => {}} />);
    expect(screen.getByRole('region', { name: 'What went wrong' })).toHaveTextContent('Goal aborted');
    expect(screen.getByRole('region', { name: 'Feedback' })).toHaveTextContent('0.7');
    expect(screen.getByRole('region', { name: 'Feedback' })).not.toHaveTextContent('0.2');
    expect(screen.getByRole('region', { name: 'Result' })).toHaveTextContent('reached');
  });

  it('edits the XML source and closes it with Escape', () => {
    render(<Editor />);
    act(() => controller.setSourceOpen(true));
    fireEvent.change(screen.getByLabelText('Tree XML'), { target: { value: xml.replace('"First"', '"Renamed"') } });
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByLabelText('Tree XML')).not.toBeInTheDocument();
    expect(order()).toEqual(['Renamed', 'Second', 'Dock']);
  });

  it('shows a tree that the robot runs itself without any way to change it', () => {
    const nodes = [
      { id: '1', parentId: null, childOrder: 0, type: 'Sequence', label: 'Mission', status: 'running', nativeStatus: 'RUNNING' },
      { id: '2', parentId: '1', childOrder: 1, type: 'Drive', label: 'Drive', status: 'idle', nativeStatus: 'IDLE', lastResult: 'failure', feedback: 'No path', ports: { goal: '{dock}' } },
    ];
    const observed = { id: 'robot', runtime: 'btcpp', name: 'Robot', source: 'tcp://robot', connected: true, updatedAt: 1, state: 'running', result: null, error: null, xml, nodes };
    render(<Editor observed={observed as unknown as RuntimeObservation} />);
    expect(node('Drive')).toHaveTextContent('Last result: failure');
    expect(node('Drive')).toHaveTextContent('goal: {dock}');
    inspect('Drive');
    expect(screen.getByRole('complementary')).toHaveTextContent('Last run failed');
    expect(screen.getByRole('complementary')).toHaveTextContent('No path');
    expect(screen.queryByRole('button', { name: 'Delete branch' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Node attribute goal')).not.toBeInTheDocument();
    act(() => controller.setSourceOpen(true));
    expect(screen.getByLabelText('Tree XML')).toHaveAttribute('readonly');
  });
});
