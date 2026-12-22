import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import BehaviorTreePanel from './BehaviorTreePanel';
import { blankXml, nativeTreeFromXml } from '../runtime/xml';
import { listBehaviorTrees, saveBehaviorTree } from '../storage/treeStorage';

const runtime = vi.hoisted(() => ({
  client: { setEnabled: vi.fn(async () => {}), discover: vi.fn(async () => {}) },
  state: { connected: true, runtimes: [], session: null, logs: [], error: null, observations: [] } as Record<
    string,
    unknown
  >,
}));
vi.mock('../runtime/useRemoteTreeRuntime', () => ({ useRemoteTreeRuntime: () => runtime }));
vi.mock('./NodePalette', () => ({ default: () => null }));

const engine = (id: string, enabled = true) => ({ id, label: id, available: true, enabled, version: '1.2.3', nodes: [] });
const picker = () => screen.getByRole('group', { name: 'Tree type' });
const type = (name: string) => within(picker()).getByRole('button', { name });
const openMenu = () => fireEvent.click(screen.getByTestId('bt-menu-button'));
const treeName = () => screen.getByTestId('bt-menu-button').textContent;
const rename = (name: string) => {
  openMenu();
  const input = screen.getByPlaceholderText('Tree name…');
  fireEvent.change(input, { target: { value: name } });
  fireEvent.blur(input);
  fireEvent.click(screen.getByRole('button', { name: 'Close menu' }));
};
const file = (name: string, text: string) => new File([text], name, { type: 'application/xml' });

describe('tree types', () => {
  beforeEach(() => {
    window.localStorage.clear();
    runtime.client.setEnabled.mockClear();
    Object.assign(runtime.state, {
      runtimes: [engine('btcpp'), engine('py_trees')],
      observations: [],
      session: null,
    });
  });

  it('returns to the unsaved tree of each type', () => {
    render(<BehaviorTreePanel ros={null} isConnected={false} isActive />);
    expect(type('robo-boy')).toHaveAttribute('aria-pressed', 'true');
    rename('Patrol');
    fireEvent.click(type('BehaviorTree.CPP'));
    expect(type('BehaviorTree.CPP')).toHaveAttribute('aria-pressed', 'true');
    rename('Pick');
    fireEvent.click(type('py_trees'));
    expect(treeName()).toContain('Untitled');
    fireEvent.click(type('BehaviorTree.CPP'));
    expect(treeName()).toContain('Pick');
    fireEvent.click(type('robo-boy'));
    expect(treeName()).toContain('Patrol');
    expect(screen.queryByRole('dialog', { name: 'Create new tree?' })).not.toBeInTheDocument();
  });

  it('undoes only within the current type', () => {
    render(<BehaviorTreePanel ros={null} isConnected={false} isActive />);
    fireEvent.click(type('BehaviorTree.CPP'));
    rename('Pick');
    fireEvent.click(type('robo-boy'));
    expect(screen.getByTestId('bt-undo')).toBeDisabled();
  });

  it('opens the newest saved tree of a type the first time', () => {
    for (const [name, updatedAt] of [
      ['Older', 1],
      ['Newer', 2],
    ] as const)
      saveBehaviorTree({ ...nativeTreeFromXml(blankXml('py_trees'), 'py_trees', name), updatedAt });
    const newest = listBehaviorTrees().sort((a, b) => b.tree.updatedAt - a.tree.updatedAt)[0].tree.name;
    render(<BehaviorTreePanel ros={null} isConnected={false} isActive />);
    fireEvent.click(type('py_trees'));
    expect(treeName()).toContain(newest);
  });

  it('marks saved trees with the icon of their type', () => {
    saveBehaviorTree(nativeTreeFromXml(blankXml('btcpp'), 'btcpp', 'Pick'));
    saveBehaviorTree(nativeTreeFromXml(blankXml('py_trees'), 'py_trees', 'Dock'));
    render(<BehaviorTreePanel ros={null} isConnected={false} isActive />);
    openMenu();
    const row = (name: string) => screen.getByText(name).closest('.bt-menu-tree-row') as HTMLElement;
    expect(within(row('Pick')).getByRole('img', { name: 'BehaviorTree.CPP' })).toBeInTheDocument();
    expect(within(row('Dock')).getByRole('img', { name: 'py_trees' })).toBeInTheDocument();
  });

  it('turns a type off with one switch and hides it from the picker', async () => {
    const { rerender } = render(<BehaviorTreePanel ros={null} isConnected={false} isActive />);
    openMenu();
    fireEvent.click(screen.getByRole('switch', { name: 'Use py_trees' }));
    await waitFor(() => expect(runtime.client.setEnabled).toHaveBeenCalledWith('py_trees', false));
    runtime.state.runtimes = [engine('btcpp'), engine('py_trees', false)];
    rerender(<BehaviorTreePanel ros={null} isConnected={false} isActive={false} />);
    expect(within(picker()).queryByRole('button', { name: 'py_trees' })).not.toBeInTheDocument();
    runtime.state.runtimes = [engine('btcpp', false), engine('py_trees', false)];
    rerender(<BehaviorTreePanel ros={null} isConnected={false} isActive />);
    expect(screen.queryByRole('group', { name: 'Tree type' })).not.toBeInTheDocument();
  });

  it('says when a type is off, because its running trees are hidden', () => {
    const hint = 'py_trees is off, so its running trees are hidden. Turn it on below to see them.';
    const { rerender } = render(<BehaviorTreePanel ros={null} isConnected={false} isActive />);
    openMenu();
    expect(screen.queryByText('Trees on robot')).not.toBeInTheDocument();
    runtime.state.runtimes = [engine('btcpp'), engine('py_trees', false)];
    rerender(<BehaviorTreePanel ros={null} isConnected={false} isActive={false} />);
    expect(screen.getByText('Trees on robot')).toBeInTheDocument();
    expect(screen.getByText(hint)).toBeInTheDocument();
    expect(screen.queryByText(/BehaviorTree\.CPP is off/)).not.toBeInTheDocument();
  });

  it('leaves a watched robot tree for the editor of the chosen type', () => {
    runtime.state.observations = [
      {
        id: 'robot',
        runtime: 'btcpp',
        name: 'Robot mission',
        source: 'groot',
        connected: true,
        updatedAt: 1,
        state: 'running',
        result: null,
        error: null,
        nodes: [],
      },
    ];
    render(<BehaviorTreePanel ros={null} isConnected={false} isActive />);
    expect(treeName()).toContain('Robot mission');
    fireEvent.click(type('robo-boy'));
    expect(treeName()).toContain('Untitled');
    expect(type('robo-boy')).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows the running robot tree of a type when its icon is chosen', () => {
    const observe = (runtimeId: string, name: string, state = 'running') => ({
      id: name, runtime: runtimeId, name, source: name, connected: true, updatedAt: 1, state, result: null, error: null, nodes: [],
    });
    runtime.state.observations = [
      observe('py_trees', 'Python mission'),
      observe('btcpp', 'Idle mission', 'loaded'),
      observe('btcpp', 'Cpp mission'),
    ];
    render(<BehaviorTreePanel ros={null} isConnected={false} isActive />);
    expect(treeName()).toContain('Python mission');
    fireEvent.click(type('BehaviorTree.CPP'));
    expect(treeName()).toContain('Cpp mission');
    fireEvent.click(type('BehaviorTree.CPP'));
    expect(treeName()).toContain('Cpp mission');
    openMenu();
    fireEvent.click(screen.getByRole('button', { name: 'Back to editor' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close menu' }));
    expect(treeName()).toContain('Untitled');
    expect(type('BehaviorTree.CPP')).toHaveAttribute('aria-pressed', 'true');
    // An untouched blank tree is nothing to return to.
    fireEvent.click(type('py_trees'));
    expect(treeName()).toContain('Python mission');
    fireEvent.click(type('BehaviorTree.CPP'));
    expect(treeName()).toContain('Cpp mission');
  });

  it('returns to a tree being edited even while the robot runs one of its type', async () => {
    render(<BehaviorTreePanel ros={null} isConnected={false} isActive />);
    openMenu();
    fireEvent.click(screen.getByRole('button', { name: 'Examples' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Open Examples/go2_patrol_btcpp.xml' }));
    await waitFor(() => expect(type('BehaviorTree.CPP')).toHaveAttribute('aria-pressed', 'true'));
    const editing = treeName();
    runtime.state.observations = [
      { id: 'robot', runtime: 'btcpp', name: 'Cpp mission', source: 'groot', connected: true, updatedAt: 1, state: 'running', result: null, error: null, nodes: [] },
    ];
    fireEvent.click(type('py_trees'));
    fireEvent.click(type('BehaviorTree.CPP'));
    expect(treeName()).toBe(editing);
  });

  it('asks for a prefix only when subtree names clash', async () => {
    render(<BehaviorTreePanel ros={null} isConnected={false} isActive />);
    fireEvent.click(type('BehaviorTree.CPP'));
    openMenu();
    const library = '<root BTCPP_format="4"><BehaviorTree ID="Task"><AlwaysSuccess/></BehaviorTree></root>';
    const add = () =>
      fireEvent.change(screen.getByLabelText('Subtree library file'), {
        target: { files: [file('my tasks.xml', library)] },
      });
    add();
    await waitFor(() => expect(screen.getByLabelText('Main XML tree')).toBeInTheDocument());
    expect(screen.queryByLabelText('Prefix')).not.toBeInTheDocument();
    add();
    expect(await screen.findByLabelText('Prefix')).toHaveValue('my_tasks');
    fireEvent.change(screen.getByLabelText('Prefix'), { target: { value: 'two words' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add subtrees' }));
    expect(within(screen.getByRole('dialog', { name: 'Name already used' })).getByRole('alert')).toHaveTextContent('Use letters, numbers');
    fireEvent.change(screen.getByLabelText('Prefix'), { target: { value: 'extra' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add subtrees' }));
    expect(screen.queryByLabelText('Prefix')).not.toBeInTheDocument();
  });

  it('follows the next run of the robot until its tree is edited', () => {
    const run = (id: string, runtimeId: 'btcpp' | 'py_trees', mainTreeId: string) => {
      runtime.state = {
        ...runtime.state,
        session: { id, runtime: runtimeId, xml: blankXml(runtimeId).replace(/Main/g, mainTreeId), mainTreeId, state: 'running', result: null, error: null, nodes: [] },
      };
    };
    run('one', 'btcpp', 'First');
    const { rerender } = render(<BehaviorTreePanel ros={null} isConnected={false} isActive />);
    expect(type('BehaviorTree.CPP')).toHaveAttribute('aria-pressed', 'true');
    run('two', 'py_trees', 'Second');
    rerender(<BehaviorTreePanel ros={null} isConnected={false} isActive={false} />);
    expect(type('py_trees')).toHaveAttribute('aria-pressed', 'true');
    runtime.state = { ...runtime.state, session: { ...(runtime.state.session as object), state: 'completed' } };
    rerender(<BehaviorTreePanel ros={null} isConnected={false} isActive />);
    rename('Mine now');
    run('three', 'btcpp', 'Third');
    rerender(<BehaviorTreePanel ros={null} isConnected={false} isActive={false} />);
    expect(treeName()).toContain('Mine now');
    expect(type('py_trees')).toHaveAttribute('aria-pressed', 'true');
  });

  it('opens an example with its own type', async () => {
    render(<BehaviorTreePanel ros={null} isConnected={false} isActive />);
    openMenu();
    fireEvent.click(screen.getByRole('button', { name: 'Examples' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Open Examples/go2_patrol_py_trees.xml' }));
    await waitFor(() => expect(type('py_trees')).toHaveAttribute('aria-pressed', 'true'));
  });
});
