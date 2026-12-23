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
const importXml = (text: string, name = 'tree.xml') => {
  openMenu();
  const input = document.querySelector('input[type="file"][accept=".json,.xml"]')!;
  fireEvent.change(input, { target: { files: [file(name, text)] } });
};

describe('tree types', () => {
  beforeEach(() => {
    window.localStorage.clear();
    runtime.client.setEnabled.mockClear();
    Object.assign(runtime.state, {
      connected: true,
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

  const mission = (runtimeId: string, name: string) => ({
    id: name, runtime: runtimeId, name, source: name, connected: true, updatedAt: 1, state: 'running', result: null, error: null, nodes: [],
  });
  const typeRow = (name: string) => screen.getByRole('switch', { name: `Use ${name}` }).closest('label') as HTMLElement;

  it('lists the running trees of the robot under their type, and says when they are hidden', () => {
    runtime.state.observations = [mission('btcpp', 'Cpp mission'), mission('py_trees', 'Python mission')];
    const { rerender } = render(<BehaviorTreePanel ros={null} isConnected={false} isActive />);
    openMenu();
    const menu = within(screen.getByTestId('bt-menu-panel'));
    const python = menu.getByRole('button', { name: /Python mission/ });
    expect(typeRow('py_trees').nextElementSibling).toBe(python);
    expect(typeRow('py_trees').textContent).toBe('py_trees');
    fireEvent.click(python);
    expect(treeName()).toContain('Python mission');
    runtime.state.runtimes = [engine('btcpp'), engine('py_trees', false)];
    rerender(<BehaviorTreePanel ros={null} isConnected={false} isActive={false} />);
    expect(menu.queryByRole('button', { name: /Python mission/ })).not.toBeInTheDocument();
    expect(typeRow('py_trees')).toHaveTextContent('Trees hidden');
    expect(typeRow('BehaviorTree.CPP')).not.toHaveTextContent('Trees hidden');
  });

  it('warns on the switch only while turning it off would stop a run', () => {
    runtime.state.session = { id: 'one', runtime: 'btcpp', xml: blankXml('btcpp'), state: 'running', result: null, error: null, nodes: [] };
    render(<BehaviorTreePanel ros={null} isConnected={false} isActive />);
    openMenu();
    expect(typeRow('BehaviorTree.CPP')).toHaveTextContent('Off stops its run');
    expect(typeRow('py_trees').textContent).toBe('py_trees');
  });

  it('keeps the switches in view while the robot does not answer', () => {
    Object.assign(runtime.state, { connected: false, runtimes: [] });
    render(<BehaviorTreePanel ros={null} isConnected={false} isActive />);
    openMenu();
    expect(screen.getByText('No answer')).toBeInTheDocument();
    for (const name of ['BehaviorTree.CPP', 'py_trees'])
      expect(screen.getByRole('switch', { name: `Use ${name}` })).toBeDisabled();
    expect(typeRow('py_trees').textContent).toBe('py_trees');
    expect(screen.getByRole('button', { name: 'Look for tree types again' })).toBeEnabled();
  });

  it('offers to look again only when the robot lacks a type', () => {
    const { rerender } = render(<BehaviorTreePanel ros={null} isConnected={false} isActive />);
    openMenu();
    expect(screen.queryByRole('button', { name: 'Look for tree types again' })).not.toBeInTheDocument();
    runtime.state.runtimes = [engine('btcpp'), { ...engine('py_trees'), available: false, reason: 'No module named py_trees' }];
    rerender(<BehaviorTreePanel ros={null} isConnected={false} isActive={false} />);
    expect(typeRow('py_trees')).toHaveTextContent('Not installed');
    expect(typeRow('py_trees')).toHaveAttribute('title', 'No module named py_trees');
    expect(screen.getByRole('switch', { name: 'Use py_trees' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Look for tree types again' }));
    expect(runtime.client.discover).toHaveBeenCalled();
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
    importXml(blankXml('btcpp').replace('</BehaviorTree>', '<!-- mine --></BehaviorTree>'));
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

  it('imports a file as the type it is', async () => {
    render(<BehaviorTreePanel ros={null} isConnected={false} isActive />);
    importXml(blankXml('py_trees'));
    await waitFor(() => expect(type('py_trees')).toHaveAttribute('aria-pressed', 'true'));
    importXml(blankXml('btcpp'));
    await waitFor(() => expect(type('BehaviorTree.CPP')).toHaveAttribute('aria-pressed', 'true'));
  });

  describe('XML that both native types can read', () => {
    const shared = '<root><BehaviorTree ID="Main"><Wait seconds="1"/></BehaviorTree></root>';

    it('takes the type in use', async () => {
      render(<BehaviorTreePanel ros={null} isConnected={false} isActive />);
      fireEvent.click(type('py_trees'));
      importXml(shared);
      await waitFor(() => expect(treeName()).toContain('tree'));
      expect(type('py_trees')).toHaveAttribute('aria-pressed', 'true');
    });

    it('takes the only type that the robot can run', async () => {
      runtime.state.runtimes = [engine('btcpp'), engine('py_trees', false)];
      render(<BehaviorTreePanel ros={null} isConnected={false} isActive />);
      importXml(shared);
      await waitFor(() => expect(type('BehaviorTree.CPP')).toHaveAttribute('aria-pressed', 'true'));
    });

    it('asks when either would do', async () => {
      render(<BehaviorTreePanel ros={null} isConnected={false} isActive />);
      importXml(shared);
      await waitFor(() => expect(screen.getByTestId('bt-runtime-state')).toHaveTextContent('Choose type'));
    });
  });

  it('says so when a file is not a tree', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<BehaviorTreePanel ros={null} isConnected={false} isActive />);
    importXml('{"configuration":true}', 'config.json');
    expect(await screen.findByRole('alert')).toHaveTextContent('Not a behavior tree');
    vi.restoreAllMocks();
  });
});
