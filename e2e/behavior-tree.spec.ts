import { test, expect, type Locator, type Page } from '@playwright/test';
import { Buffer } from 'node:buffer';
import { installRosMock } from './helpers/rosMock';

const MULTI_SELECT_MODIFIER = (process.platform === 'darwin' ? 'Meta' : 'Control') as
  | 'Meta'
  | 'Control';

async function connectWithMockRos(page: Page) {
  await installRosMock(page);
  await page.goto('/');
  await page.getByTitle('Advanced options').click();
  await expect(page.locator('#ros2Value')).toBeVisible();
  await page.locator('#ros2Value').fill('127.0.0.1');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByLabel('Status: Connected')).toBeVisible();
}

async function openBehaviorTree(page: Page) {
  if (await page.locator('.workspace-card-behaviorTree').count() === 0) {
    await page.getByLabel('Add workspace panel').first().click();
    await page.getByRole('button', { name: 'Behavior tree', exact: true }).click();
  }
  await expect(page.getByTestId('behavior-tree-panel')).toBeVisible();
  await expect(page.getByTestId('bt-canvas')).toBeVisible();
}

async function openNodePalette(page: Page) {
  const palette = page.getByTestId('bt-node-palette');
  if ((await palette.count()) > 0 && (await palette.first().isVisible())) {
    return;
  }

  const toggle = page.getByTestId('bt-palette-toggle');
  const isActive = await toggle.evaluate((element) => element.classList.contains('active'));

  if (isActive) {
    await toggle.click();
    await expect(palette).toHaveCount(0);
  }

  await toggle.click();
  await expect(palette).toBeVisible();
}

async function closeNodePalette(page: Page) {
  const palette = page.getByTestId('bt-node-palette');
  if ((await palette.count()) === 0 || !(await palette.first().isVisible())) {
    return;
  }

  await page.getByTestId('bt-palette-toggle').click();
  await expect(palette).toHaveCount(0);
}

async function multiSelectClick(locator: Locator) {
  await locator.evaluate((element, modifier) => {
    const isMeta = modifier === 'Meta';
    element.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        pointerType: 'mouse',
        button: 0,
        buttons: 1,
        ctrlKey: !isMeta,
        metaKey: isMeta,
      })
    );
    element.dispatchEvent(
      new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        button: 0,
        ctrlKey: !isMeta,
        metaKey: isMeta,
      })
    );
  }, MULTI_SELECT_MODIFIER);
}

async function touchDoubleTap(locator: Locator) {
  await locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const eventInit = {
      bubbles: true,
      cancelable: true,
      pointerId: 7,
      pointerType: 'touch',
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
    };

    for (let tap = 0; tap < 2; tap += 1) {
      element.dispatchEvent(new PointerEvent('pointerdown', { ...eventInit, buttons: 1 }));
      element.dispatchEvent(new PointerEvent('pointerup', { ...eventInit, buttons: 0 }));
    }
  });
}

async function seedSavedTree(page: Page) {
  await page.evaluate(() => {
    const now = Date.now();
    const tree = {
      id: 'e2e-duplicate-source',
      name: 'Duplicate Source',
      nodes: [
        {
          id: 'node-0',
          type: 'sequence',
          position: { x: 0, y: 0 },
          data: { label: 'Sequence', type: 'sequence' },
        },
        {
          id: 'node-1',
          type: 'selector',
          position: { x: 0, y: 140 },
          data: { label: 'Selector', type: 'selector' },
        },
      ],
      edges: [
        {
          id: 'edge-0',
          source: 'node-0',
          target: 'node-1',
          sourceHandle: null,
          targetHandle: null,
          animated: true,
        },
      ],
      createdAt: now,
      updatedAt: now,
    };

    localStorage.setItem(
      'robo-boy-behavior-trees',
      JSON.stringify([{ tree, version: '1.0.0' }])
    );
  });
}

async function seedRunningActionTree(page: Page) {
  await page.evaluate(() => {
    const now = Date.now();
    const tree = {
      id: 'e2e-running-action',
      name: 'Long Action Tree',
      nodes: [
        {
          id: 'node-0',
          type: 'action',
          position: { x: 0, y: 0 },
          data: {
            label: 'Navigate',
            actionName: '/navigate_to_pose',
            actionType: 'nav2_msgs/action/NavigateToPose',
            parameters: { target: { x: 0, y: 0 } },
            timeout: 60000,
          },
        },
      ],
      edges: [],
      createdAt: now,
      updatedAt: now,
    };

    localStorage.setItem(
      'robo-boy-behavior-trees',
      JSON.stringify([{ tree, version: '1.0.0' }])
    );
  });
}

/** Resolves once React Flow's viewport transform has stopped changing, e.g. after an animated fitView. */
async function waitForSettledViewport(page: Page) {
  const viewport = page.locator('.react-flow__viewport');
  let previous: string | null = null;
  await expect
    .poll(async () => {
      const current = await viewport.getAttribute('style');
      const settled = current !== null && current === previous;
      previous = current;
      return settled;
    }, { intervals: [150] })
    .toBe(true);
}

async function seedOrderedSequenceTree(page: Page) {
  await page.evaluate(() => {
    const now = Date.now();
    const tree = {
      id: 'e2e-ordered-sequence',
      name: 'Ordered Sequence',
      nodes: [
        {
          id: 'node-0',
          type: 'sequence',
          position: { x: 260, y: 260 },
          data: { label: 'Sequence', type: 'sequence' },
        },
        {
          id: 'node-1',
          type: 'action',
          position: { x: 220, y: -120 },
          data: {
            label: 'First Action',
            actionName: '/first_action',
            actionType: 'example_msgs/action/First',
            parameters: {},
          },
        },
        {
          id: 'node-2',
          type: 'action',
          position: { x: -220, y: 100 },
          data: {
            label: 'Second Action',
            actionName: '/second_action',
            actionType: 'example_msgs/action/Second',
            parameters: {},
          },
        },
      ],
      edges: [
        { id: 'edge-0', source: 'node-0', target: 'node-1', animated: true },
        { id: 'edge-1', source: 'node-0', target: 'node-2', animated: true },
      ],
      createdAt: now,
      updatedAt: now,
    };

    localStorage.setItem(
      'robo-boy-behavior-trees',
      JSON.stringify([{ tree, version: '1.0.0' }])
    );
  });
}

async function importTreeFromMenu(page: Page, tree: Record<string, unknown>) {
  await page.getByTestId('bt-menu-button').click();
  const input = page.locator('input[type="file"][accept=".json,.xml"]');
  await input.setInputFiles({
    name: 'imported-tree.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ tree, version: '1.0.0' })),
  });
}

test.describe('Behavior Tree panel', () => {
  test.beforeEach(async ({ page }) => {
    page.on('dialog', (dialog) => dialog.accept());
    await connectWithMockRos(page);
  });

  test('renders toolbar, canvas, menu, and palette with mocked ROS discovery', async ({ page }) => {
    await openBehaviorTree(page);

    await expect(page.getByTestId('bt-menu-button')).toBeVisible();
    await expect(page.getByTestId('bt-palette-toggle')).toBeVisible();
    await expect(page.getByTestId('bt-select-mode')).toBeVisible();
    await expect(page.getByTestId('bt-pan-mode')).toBeVisible();
    await expect(page.getByTestId('bt-follow-mode')).toBeVisible();
    await expect(page.getByTestId('bt-redo')).toBeDisabled();
    await expect(page.getByTestId('bt-pan-mode')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('bt-follow-mode')).toHaveAttribute('aria-pressed', 'false');

    await page.getByTestId('bt-select-mode').click();
    await expect(page.getByTestId('bt-select-mode')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('bt-pan-mode').click();
    await expect(page.getByTestId('bt-pan-mode')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('bt-follow-mode').click();
    await expect(page.getByTestId('bt-follow-mode')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('bt-follow-mode').click();
    await expect(page.getByTestId('bt-follow-mode')).toHaveAttribute('aria-pressed', 'false');

    await openNodePalette(page);
    await expect(page.getByTestId('bt-node-palette')).toBeVisible();
    await expect(page.getByText('Node palette')).toBeVisible();
    await expect(page.getByText('Control flow')).toBeVisible();

    const resourceSearch = page.getByRole('searchbox', { name: 'Search available ROS resources' });
    await expect(resourceSearch).toBeVisible();
    await resourceSearch.fill('NavigateToPose');
    await expect(page.getByText('/navigate_to_pose', { exact: true })).toBeVisible();
    await resourceSearch.fill('SetBool');
    await expect(page.getByText('/set_bool', { exact: true })).toBeVisible();
    await expect(page.getByText('/navigate_to_pose', { exact: true })).toHaveCount(0);
    await resourceSearch.fill('Twist');
    await expect(page.getByText('/cmd_vel', { exact: true })).toBeVisible();
    await resourceSearch.fill('missing resource');
    await expect(page.getByText('No matching actions, services, or topics')).toBeVisible();

    await page.getByTestId('bt-menu-button').click();
    await expect(page.getByTestId('bt-menu-panel')).toBeVisible();
    // Nothing is saved yet, so there is no list to show.
    await expect(page.getByTestId('bt-menu-panel').getByRole('button', { name: 'Import', exact: true })).toBeVisible();
    await expect(page.getByTestId('bt-menu-panel').getByText('Saved trees', { exact: true })).toHaveCount(0);
  });

  test('renames and saves a tree into localStorage', async ({ page }) => {
    await openBehaviorTree(page);

    await page.getByTestId('bt-menu-button').click();
    await page.locator('.bt-menu-name-input').fill('Inspection Tree');
    await page.keyboard.press('Enter');
    await expect(page.locator('.bt-float-name')).toHaveText('Inspection Tree');

    await page.getByRole('button', { name: 'Save' }).click();

    const savedTreeNames = await page.evaluate(() => {
      const stored = localStorage.getItem('robo-boy-behavior-trees');
      if (!stored) return [];
      return JSON.parse(stored).map((item: { tree: { name: string } }) => item.tree.name);
    });
    expect(savedTreeNames).toContain('Inspection Tree');
    const savedTrees = page.getByTestId('bt-menu-panel').locator('.bt-menu-tree-section');
    await expect(savedTrees.getByText(/^Saved trees/)).toBeVisible();
    await expect(savedTrees.getByText('Inspection Tree', { exact: true })).toBeVisible();
  });

  test('searches loaded nodes by ROS name and focuses the result', async ({ page }) => {
    await openBehaviorTree(page);
    await seedRunningActionTree(page);

    await page.getByTestId('bt-menu-button').click();
    await page.locator('.bt-menu-tree-row').filter({ hasText: 'Long Action Tree' }).click();

    const search = page.getByRole('combobox', { name: 'Search tree nodes' });
    await search.fill('navigate_to_pose');
    await page.getByRole('option', { name: /Navigate/ }).click();

    await expect(search).toHaveValue('Navigate');
    await expect(page.locator('.bt-node.selected').filter({ hasText: 'Navigate' })).toHaveCount(1);
  });

  test('uses the mobile bottom sheet to tap-add a Sequence node', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openBehaviorTree(page);

    await expect(page.getByTestId('bt-node-palette')).toHaveCount(0);
    await expect(page.locator('.behavior-tree-panel .react-flow__controls')).toBeHidden();

    await page.getByTestId('bt-palette-toggle').click();
    await expect(page.getByTestId('bt-node-palette')).toBeVisible();
    await expect(page.getByTestId('bt-node-palette')).toHaveClass(/mobile-sheet/);

    await page.getByTestId('bt-node-palette').getByText('Sequence').click();

    await expect(page.getByTestId('bt-node-palette')).toHaveCount(0);
    await expect(page.locator('.react-flow__node').filter({ hasText: 'Sequence' })).toHaveCount(1);
  });

  test('uses one menu scroll area when saved trees and blackboard values overflow', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 620 });
    await openBehaviorTree(page);
    await page.evaluate(() => {
      const now = Date.now();
      const values = Object.fromEntries(Array.from({ length: 10 }, (_, index) => [`value_${index}`, index]));
      const saved = Array.from({ length: 12 }, (_, index) => ({
        version: '1.0.0',
        tree: {
          id: `scroll-tree-${index}`,
          name: `Scroll Tree ${index}`,
          nodes: [],
          edges: [],
          blackboardDefaults: values,
          createdAt: now,
          updatedAt: now,
        },
      }));
      localStorage.setItem('robo-boy-behavior-trees', JSON.stringify(saved));
    });

    await page.getByTestId('bt-menu-button').click();
    await page.locator('.bt-menu-tree-row').first().click();
    await page.getByTestId('bt-menu-button').click();

    const scrollOwners = await page.getByTestId('bt-menu-panel').evaluate(panel => (
      [panel, ...Array.from(panel.querySelectorAll<HTMLElement>('*'))]
        .filter(element => {
          const overflow = getComputedStyle(element).overflowY;
          return ['auto', 'scroll'].includes(overflow) && element.scrollHeight > element.clientHeight + 1;
        })
        .map(element => element.className)
    ));
    expect(scrollOwners).toHaveLength(1);
    expect(String(scrollOwners[0])).toContain('tree-panel-menu-scroll');
  });

  test('keeps blackboard and action selectors inside a mobile viewport', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 620 });
    await openBehaviorTree(page);

    await page.getByTestId('bt-menu-button').click();
    await page.getByLabel('New blackboard variable').fill('goal_value');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByLabel('Type for goal_value').click();
    const typeOptions = page.getByRole('listbox', { name: 'Type for goal_value options' });
    await expect(typeOptions).toBeVisible();
    let box = await typeOptions.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(620);
    await typeOptions.getByRole('option', { name: 'Double' }).click();
    await page.getByRole('button', { name: 'Close menu' }).click();

    await seedRunningActionTree(page);
    await page.getByTestId('bt-menu-button').click();
    await page.locator('.bt-menu-tree-row').filter({ hasText: 'Long Action Tree' }).click();
    const actionNode = page.locator('.react-flow__node').filter({ hasText: 'Navigate' });
    await touchDoubleTap(actionNode);
    const inputs = page.getByLabel('input blackboard bindings');
    await inputs.getByRole('button', { name: '+ Connect' }).click();
    await page.getByLabel('Goal field 1').click();
    const goalOptions = page.getByRole('listbox', { name: 'Goal field 1 options' });
    await expect(goalOptions).toBeVisible();
    box = await goalOptions.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(620);
  });

  test('defaults an action node name and lets the user rename it', async ({ page }) => {
    await openBehaviorTree(page);
    await openNodePalette(page);

    await page.getByText('ROS Actions', { exact: true }).click();
    await page.getByTestId('bt-node-palette').getByTitle('/navigate_to_pose').click();

    const actionNode = page.locator('.react-flow__node').filter({ hasText: '/navigate_to_pose' });
    await expect(actionNode).toHaveCount(1);
    await actionNode.click();

    await page.getByTestId('bt-rename-selected').click();
    const dialog = page.getByRole('dialog', { name: 'Name node' });
    await expect(dialog.getByLabel('Node name')).toHaveValue('/navigate_to_pose');
    await dialog.getByLabel('Node name').fill('Navigate home');
    await dialog.getByRole('button', { name: 'Save name' }).click();

    await expect(actionNode).toContainText('Navigate home');
    await expect(actionNode).toContainText('/navigate_to_pose');

    await page.getByTestId('bt-menu-button').click();
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    const savedAction = await page.evaluate(() => {
      const stored = localStorage.getItem('robo-boy-behavior-trees');
      if (!stored) return null;
      return JSON.parse(stored)[0]?.tree.nodes[0]?.data ?? null;
    });
    expect(savedAction).toMatchObject({
      label: 'Navigate home',
      actionName: '/navigate_to_pose',
    });
  });

  test('keeps loaded nodes when adding another node after load', async ({ page }) => {
    await openBehaviorTree(page);

    await openNodePalette(page);
    await page.getByTestId('bt-node-palette').getByText('Sequence').click();
    await expect(page.locator('.react-flow__node').filter({ hasText: 'Sequence' })).toHaveCount(1);

    await page.getByTestId('bt-menu-button').click();
    await page.locator('.bt-menu-name-input').fill('Collision Tree');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('button', { name: 'New', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Create new tree?' })).toBeVisible();
    await page.getByRole('button', { name: 'Create new tree' }).click();

    await expect(page.locator('.react-flow__node')).toHaveCount(0);

    await page.getByTestId('bt-menu-button').click();
    await page.locator('.bt-menu-tree-row').filter({ hasText: 'Collision Tree' }).click();
    await expect(page.locator('.react-flow__node').filter({ hasText: 'Sequence' })).toHaveCount(1);

    await openNodePalette(page);
    await page.getByTestId('bt-node-palette').getByText('Selector').click();
    await expect(page.locator('.react-flow__node').filter({ hasText: 'Sequence' })).toHaveCount(1);
    await expect(page.locator('.react-flow__node').filter({ hasText: 'Selector' })).toHaveCount(1);
    await expect(page.locator('.react-flow__node')).toHaveCount(2);
  });

  test('duplicates selected nodes and their internal edge', async ({ page }) => {
    await openBehaviorTree(page);
    await seedSavedTree(page);

    await page.getByTestId('bt-menu-button').click();
    await page.locator('.bt-menu-tree-row').filter({ hasText: 'Duplicate Source' }).click();

    const sequence = page.locator('.react-flow__node').filter({ hasText: 'Sequence' });
    const selector = page.locator('.react-flow__node').filter({ hasText: 'Selector' });
    await expect(sequence).toHaveCount(1);
    await expect(selector).toHaveCount(1);
    await expect(page.locator('.react-flow__edge')).toHaveCount(1);

    await sequence.click();
    await multiSelectClick(selector);
    await expect(page.locator('.bt-node.clicked')).toHaveCount(2);

    await expect(page.getByTestId('bt-duplicate-selected')).toBeVisible();
    await page.getByTestId('bt-duplicate-selected').click();

    await expect(page.locator('.react-flow__node').filter({ hasText: 'Sequence' })).toHaveCount(2);
    await expect(page.locator('.react-flow__node').filter({ hasText: 'Selector' })).toHaveCount(2);
    await expect(page.locator('.react-flow__edge')).toHaveCount(2);
  });

  test('highlights all ctrl-selected nodes and clears them with one pane click', async ({ page }) => {
    await openBehaviorTree(page);
    await seedOrderedSequenceTree(page);

    await page.getByTestId('bt-menu-button').click();
    await page.locator('.bt-menu-tree-row').filter({ hasText: 'Ordered Sequence' }).click();

    const firstAction = page.locator('.react-flow__node').filter({ hasText: 'First Action' });
    const secondAction = page.locator('.react-flow__node').filter({ hasText: 'Second Action' });

    await firstAction.click();
    await multiSelectClick(secondAction);

    await expect(page.locator('.bt-node.clicked')).toHaveCount(2);
    await expect(firstAction.locator('.bt-node')).toHaveClass(/clicked/);
    await expect(secondAction.locator('.bt-node')).toHaveClass(/clicked/);

    await page.getByTestId('bt-canvas').click({ position: { x: 24, y: 260 } });

    await expect(page.locator('.bt-node.clicked')).toHaveCount(0);
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(0);
  });

  test('box-select stays active while dragging across nodes', async ({ page }) => {
    await openBehaviorTree(page);
    await seedOrderedSequenceTree(page);

    await page.getByTestId('bt-menu-button').click();
    await page.locator('.bt-menu-tree-row').filter({ hasText: 'Ordered Sequence' }).click();

    const firstAction = page.locator('.react-flow__node').filter({ hasText: 'First Action' });
    const secondAction = page.locator('.react-flow__node').filter({ hasText: 'Second Action' });
    await page.getByTestId('bt-select-mode').click();
    // Loading a tree animates fitView. Wait for the viewport to settle before taking drag coordinates.
    // A trial click would not do: it scrolls the node into view, and mid-animation that scrolls
    // React Flow's overflow-hidden wrapper, so every coordinate taken after it is off.
    await waitForSettledViewport(page);
    const firstBox = await firstAction.boundingBox();
    const secondBox = await secondAction.boundingBox();
    const canvasBox = await page.getByTestId('bt-canvas').boundingBox();
    expect(firstBox).not.toBeNull();
    expect(secondBox).not.toBeNull();
    expect(canvasBox).not.toBeNull();

    const startX = Math.max((canvasBox?.x ?? 0) + 72, Math.min(firstBox?.x ?? 0, secondBox?.x ?? 0) - 36);
    const startY = Math.max((canvasBox?.y ?? 0) + 72, Math.min(firstBox?.y ?? 0, secondBox?.y ?? 0) - 36);
    const firstCenterX = (firstBox?.x ?? 0) + (firstBox?.width ?? 0) / 2;
    const firstCenterY = (firstBox?.y ?? 0) + (firstBox?.height ?? 0) / 2;
    const endX = Math.max((firstBox?.x ?? 0) + (firstBox?.width ?? 0), (secondBox?.x ?? 0) + (secondBox?.width ?? 0)) + 36;
    const endY = Math.max((firstBox?.y ?? 0) + (firstBox?.height ?? 0), (secondBox?.y ?? 0) + (secondBox?.height ?? 0)) + 36;

    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(firstCenterX, firstCenterY, { steps: 5 });
    await expect(firstAction.locator('.bt-node')).toHaveClass(/clicked/);
    await page.mouse.move(endX, endY, { steps: 8 });
    await page.mouse.up();

    await expect(page.locator('.bt-node.clicked')).toHaveCount(2);
    await expect(firstAction.locator('.bt-node')).toHaveClass(/clicked/);
    await expect(secondAction.locator('.bt-node')).toHaveClass(/clicked/);
    await expect(page.getByTestId('bt-selection-actions')).toBeVisible();
  });

  test('wraps and explodes from the contextual selection actions', async ({ page }) => {
    await openBehaviorTree(page);
    await seedOrderedSequenceTree(page);

    await page.getByTestId('bt-menu-button').click();
    await page.locator('.bt-menu-tree-row').filter({ hasText: 'Ordered Sequence' }).click();

    const firstAction = page.locator('.react-flow__node').filter({ hasText: 'First Action' });
    const secondAction = page.locator('.react-flow__node').filter({ hasText: 'Second Action' });

    await firstAction.click();
    await expect(firstAction.locator('.bt-node')).toHaveClass(/clicked/);
    await multiSelectClick(secondAction);
    await expect(page.locator('.bt-node.clicked')).toHaveCount(2);

    await expect(page.getByTestId('bt-selection-actions')).toBeVisible();
    await expect(page.getByTestId('bt-context-wrap')).toBeVisible();
    await page.getByTestId('bt-context-wrap').evaluate(element => (element as HTMLButtonElement).click());

    const subtreeNode = page.locator('.react-flow__node').filter({ hasText: 'Subtree' });
    await expect(subtreeNode).toHaveCount(1);
    await expect(page.getByTestId('bt-undo')).toBeEnabled();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Z' : 'Control+Z');

    await expect(page.locator('.react-flow__node').filter({ hasText: 'Subtree' })).toHaveCount(0);
    await expect(page.locator('.react-flow__node').filter({ hasText: 'First Action' })).toHaveCount(1);
    await expect(page.locator('.react-flow__node').filter({ hasText: 'Second Action' })).toHaveCount(1);
    await expect(page.getByTestId('bt-redo')).toBeEnabled();

    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+Z' : 'Control+Shift+Z');

    await expect(page.locator('.react-flow__node').filter({ hasText: 'Subtree' })).toHaveCount(1);
    await expect(page.getByTestId('bt-redo')).toBeDisabled();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Z' : 'Control+Z');
    await expect(page.locator('.react-flow__node').filter({ hasText: 'Subtree' })).toHaveCount(0);

    await firstAction.click();
    await expect(firstAction.locator('.bt-node')).toHaveClass(/clicked/);
    await multiSelectClick(secondAction);
    await expect(page.locator('.bt-node.clicked')).toHaveCount(2);
    await expect(page.getByTestId('bt-context-wrap')).toBeVisible();
    await page.getByTestId('bt-context-wrap').evaluate(element => (element as HTMLButtonElement).click());

    await expect(subtreeNode).toHaveCount(1);
    await expect(page.getByTestId('bt-context-open-subtree')).toBeVisible();
    await expect(page.getByTestId('bt-context-save-subtree')).toBeVisible();
    await expect(page.getByTestId('bt-context-explode')).toBeVisible();
    await page.getByTestId('bt-context-explode').click();

    await expect(page.locator('.react-flow__node').filter({ hasText: 'Subtree' })).toHaveCount(0);
    await expect(page.locator('.react-flow__node').filter({ hasText: 'Sequence' })).toHaveCount(1);
    await expect(page.locator('.react-flow__node').filter({ hasText: 'First Action' })).toHaveCount(1);
    await expect(page.locator('.react-flow__node').filter({ hasText: 'Second Action' })).toHaveCount(1);
    await expect(page.locator('.react-flow__edge-text').filter({ hasText: '1' })).toHaveCount(1);
    await expect(page.locator('.react-flow__edge-text').filter({ hasText: '2' })).toHaveCount(1);
  });

  test('undoes loading, creating, importing, and subtree-path changes safely', async ({ page }) => {
    await openBehaviorTree(page);
    await seedSavedTree(page);

    await page.getByTestId('bt-menu-button').click();
    await page.locator('.bt-menu-tree-row').filter({ hasText: 'Duplicate Source' }).click();
    await expect(page.locator('.react-flow__node').filter({ hasText: 'Sequence' })).toHaveCount(1);

    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Z' : 'Control+Z');
    await expect(page.locator('.react-flow__node')).toHaveCount(0);
    await expect(page.getByTestId('bt-redo')).toBeEnabled();

    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+Z' : 'Control+Shift+Z');
    await expect(page.locator('.react-flow__node').filter({ hasText: 'Sequence' })).toHaveCount(1);

    await page.getByTestId('bt-menu-button').click();
    await page.getByRole('button', { name: 'New', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Create new tree?' })).toBeVisible();
    await page.getByRole('button', { name: 'Create new tree' }).click();
    await expect(page.locator('.react-flow__node')).toHaveCount(0);
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Z' : 'Control+Z');
    await expect(page.locator('.react-flow__node').filter({ hasText: 'Sequence' })).toHaveCount(1);

    const now = Date.now();
    await importTreeFromMenu(page, {
      id: 'e2e-imported-tree',
      name: 'Imported Tree',
      nodes: [
        {
          id: 'node-imported',
          type: 'action',
          position: { x: 0, y: 0 },
          data: {
            label: 'Imported Action',
            actionName: '/imported',
            actionType: 'example_msgs/action/Imported',
          },
        },
      ],
      edges: [],
      createdAt: now,
      updatedAt: now,
    });
    await expect(page.locator('.react-flow__node').filter({ hasText: 'Imported Action' })).toHaveCount(1);
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Z' : 'Control+Z');
    await expect(page.locator('.react-flow__node').filter({ hasText: 'Sequence' })).toHaveCount(1);

    await page.locator('.react-flow__node').filter({ hasText: 'Sequence' }).click();
    await multiSelectClick(page.locator('.react-flow__node').filter({ hasText: 'Selector' }));
    await page.getByTestId('bt-context-wrap').click();
    await expect(page.locator('.react-flow__node').filter({ hasText: 'Subtree' })).toHaveCount(1);
    await page.getByTestId('bt-context-open-subtree').click();
    await expect(page.getByTestId('bt-subtree-parent')).toBeVisible();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Z' : 'Control+Z');
    await expect(page.getByTestId('bt-subtree-parent')).toHaveCount(0);
    await expect(page.locator('.react-flow__node').filter({ hasText: 'Subtree' })).toHaveCount(0);
    await expect(page.locator('.react-flow__node').filter({ hasText: 'Sequence' })).toHaveCount(1);
    await expect(page.locator('.react-flow__node').filter({ hasText: 'Selector' })).toHaveCount(1);
  });

  test('opens a saved tree as root when selected from inside a subtree', async ({ page }) => {
    await openBehaviorTree(page);
    await page.evaluate(() => {
      const now = Date.now();
      const subtreeSource = {
        id: 'e2e-subtree-load-source',
        name: 'Subtree Load Source',
        nodes: [
          {
            id: 'node-a',
            type: 'action',
            position: { x: 0, y: 0 },
            data: {
              label: 'Source A',
              actionName: '/source_a',
              actionType: 'example_msgs/action/SourceA',
              parameters: {},
            },
          },
          {
            id: 'node-b',
            type: 'action',
            position: { x: 260, y: 0 },
            data: {
              label: 'Source B',
              actionName: '/source_b',
              actionType: 'example_msgs/action/SourceB',
              parameters: {},
            },
          },
        ],
        edges: [],
        createdAt: now,
        updatedAt: now,
      };
      const freshRoot = {
        id: 'e2e-fresh-root-tree',
        name: 'Fresh Root Tree',
        nodes: [
          {
            id: 'node-root',
            type: 'action',
            position: { x: 0, y: 0 },
            data: {
              label: 'Fresh Root Action',
              actionName: '/fresh_root',
              actionType: 'example_msgs/action/FreshRoot',
              parameters: {},
            },
          },
        ],
        edges: [],
        createdAt: now,
        updatedAt: now,
      };

      localStorage.setItem(
        'robo-boy-behavior-trees',
        JSON.stringify([
          { tree: subtreeSource, version: '1.0.0' },
          { tree: freshRoot, version: '1.0.0' },
        ])
      );
    });

    await page.getByTestId('bt-menu-button').click();
    await page.locator('.bt-menu-tree-row').filter({ hasText: 'Subtree Load Source' }).click();

    const sourceA = page.locator('.react-flow__node').filter({ hasText: 'Source A' });
    const sourceB = page.locator('.react-flow__node').filter({ hasText: 'Source B' });
    await sourceA.click();
    await multiSelectClick(sourceB);
    await page.getByTestId('bt-context-wrap').click();
    await expect(page.locator('.react-flow__node').filter({ hasText: 'Subtree' })).toHaveCount(1);
    await page.getByTestId('bt-context-open-subtree').click();
    await expect(page.getByTestId('bt-subtree-parent')).toBeVisible();

    await page.getByTestId('bt-menu-button').click();
    await page.locator('.bt-menu-tree-row').filter({ hasText: 'Fresh Root Tree' }).click();

    await expect(page.locator('.react-flow__node').filter({ hasText: 'Fresh Root Action' })).toHaveCount(1);
    await expect(page.getByTestId('bt-subtree-parent')).toHaveCount(0);
  });

  test('adds retry and repeat nodes and edits their iteration counts', async ({ page }) => {
    await openBehaviorTree(page);
    await openNodePalette(page);

    await page.getByTestId('bt-node-palette').getByText('Retry').click();
    await openNodePalette(page);
    await page.getByTestId('bt-node-palette').getByText('Repeat').click();

    const retryNode = page.locator('.react-flow__node').filter({ hasText: 'Retry' });
    const repeatNode = page.locator('.react-flow__node').filter({ hasText: 'Repeat' });
    await expect(retryNode).toHaveCount(1);
    await expect(retryNode).toContainText('3 attempts');
    await expect(repeatNode).toHaveCount(1);
    await expect(repeatNode).toContainText('3 repeats');

    await retryNode.click({ force: true });
    await page.getByTestId('bt-configure-iteration').click();
    await page.getByLabel('Attempts').fill('-1');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(retryNode).toContainText('Infinite');

    await repeatNode.click({ position: { x: 16, y: 16 } });
    await page.getByTestId('bt-configure-iteration').click();
    await page.getByLabel('Repeats').fill('5');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(repeatNode).toContainText('5 repeats');
  });

  test('selects a clicked connection without keeping stale node highlights', async ({ page }) => {
    await openBehaviorTree(page);
    await seedSavedTree(page);

    await page.getByTestId('bt-menu-button').click();
    await page.locator('.bt-menu-tree-row').filter({ hasText: 'Duplicate Source' }).click();

    const edge = page
      .locator('.react-flow__edge')
      .filter({ has: page.locator('.react-flow__edge-interaction') });
    const parent = page.locator('.react-flow__node').filter({ hasText: 'Sequence' });
    const child = page.locator('.react-flow__node').filter({ hasText: 'Selector' });

    await parent.click();
    const parentBox = await parent.boundingBox();
    const childBox = await child.boundingBox();
    expect(parentBox).not.toBeNull();
    expect(childBox).not.toBeNull();
    await page.mouse.click(
      (parentBox?.x ?? 0) + (parentBox?.width ?? 0) / 2,
      ((parentBox?.y ?? 0) + (parentBox?.height ?? 0) + (childBox?.y ?? 0)) / 2
    );

    await expect(edge).toHaveClass(/selected/);
    await expect(edge.locator('.react-flow__edge-path')).toHaveCSS('stroke', 'rgb(50, 205, 50)');
    await expect(edge.locator('.react-flow__edge-path')).toHaveCSS('stroke-width', '5px');
    await expect(child).not.toHaveClass(/selected/);
    await expect(parent).not.toHaveClass(/selected/);
  });

  test('ctrl-selects multiple links without selecting nodes', async ({ page }) => {
    await openBehaviorTree(page);
    await seedOrderedSequenceTree(page);

    await page.getByTestId('bt-menu-button').click();
    await page.locator('.bt-menu-tree-row').filter({ hasText: 'Ordered Sequence' }).click();

    const edges = page.locator('.react-flow__edge');
    await edges.nth(0).dispatchEvent('click');
    await edges.nth(1).dispatchEvent('click', { ctrlKey: true });

    await expect(page.locator('.react-flow__edge.selected')).toHaveCount(2);
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(0);
    await expect(page.locator('.bt-node.clicked')).toHaveCount(0);
  });

  test('stacks mobile toolbar groups vertically without overlap', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 740 });
    await openBehaviorTree(page);
    await seedSavedTree(page);

    await page.getByTestId('bt-menu-button').click();
    await page.locator('.bt-menu-tree-row').filter({ hasText: 'Duplicate Source' }).click();
    await page.locator('.react-flow__node').filter({ hasText: 'Sequence' }).click();

    const leftTools = page.locator('.bt-float-bar');
    const rightTools = page.locator('.bt-float-actions');
    const menuButton = page.getByTestId('bt-menu-button');
    const paletteButton = page.getByTestId('bt-palette-toggle');
    const arrangeButton = page.getByTestId('bt-arrange-tree');
    const selectionActions = page.getByTestId('bt-selection-actions');
    await expect(page.getByTestId('bt-rename-selected')).toBeVisible();
    await expect(page.getByTestId('bt-duplicate-selected')).toBeVisible();
    await expect(selectionActions).toBeVisible();

    const leftBox = await leftTools.boundingBox();
    const rightBox = await rightTools.boundingBox();
    const menuBox = await menuButton.boundingBox();
    const paletteBox = await paletteButton.boundingBox();
    const arrangeBox = await arrangeButton.boundingBox();

    expect(leftBox).not.toBeNull();
    expect(rightBox).not.toBeNull();
    expect((leftBox?.x ?? 0) + (leftBox?.width ?? 0)).toBeLessThanOrEqual(rightBox?.x ?? 0);
    expect(menuBox?.x).toBe(paletteBox?.x);
    expect(paletteBox?.x).toBe(arrangeBox?.x);
    expect(menuBox?.y ?? 0).toBeLessThan(paletteBox?.y ?? 0);
    expect(paletteBox?.y ?? 0).toBeLessThan(arrangeBox?.y ?? 0);
  });

  test('keeps desktop toolbar groups apart at mid panel widths', async ({ page }) => {
    await openBehaviorTree(page);
    await seedSavedTree(page);
    await page.getByTestId('bt-menu-button').click();
    await page.locator('.bt-menu-tree-row').filter({ hasText: 'Duplicate Source' }).click();

    // Wide enough for the labelled actions group, then inside the compact (<= 640px panel) range.
    for (const width of [1000, 780, 640]) {
      await page.setViewportSize({ width, height: 800 });
      await expect
        .poll(() =>
          page.evaluate(() => {
            const actions = document.querySelector('.bt-float-actions')!.getBoundingClientRect();
            const tools = [...document.querySelectorAll('.bt-float-bar button')]
              .map(element => element.getBoundingClientRect())
              .filter(box => box.width > 0 && box.height > 0);
            return tools.filter(
              box =>
                box.right > actions.left && box.left < actions.right && box.bottom > actions.top && box.top < actions.bottom
            ).length;
          })
        )
        .toBe(0);
    }
  });

  test('shows sequence child order and reorders children', async ({ page }) => {
    await openBehaviorTree(page);
    await seedOrderedSequenceTree(page);

    await page.getByTestId('bt-menu-button').click();
    await page.locator('.bt-menu-tree-row').filter({ hasText: 'Ordered Sequence' }).click();

    await expect(page.locator('.react-flow__edge-text').filter({ hasText: '1' })).toHaveCount(1);
    await expect(page.locator('.react-flow__edge-text').filter({ hasText: '2' })).toHaveCount(1);

    const sequenceNode = page.locator('.react-flow__node').filter({ hasText: 'Sequence' });
    await sequenceNode.click();
    await expect(page.getByTestId('bt-child-order-panel')).toHaveCount(0);
    await sequenceNode.dblclick();
    const orderPanel = page.getByTestId('bt-child-order-panel');
    await expect(orderPanel).toBeVisible();
    await expect(orderPanel.getByTestId('bt-order-row')).toHaveCount(2);
    await expect(orderPanel.getByTestId('bt-order-row').nth(0)).toContainText('First Action');
    await expect(orderPanel.getByTestId('bt-order-row').nth(1)).toContainText('Second Action');

    await orderPanel.getByLabel('Move Second Action earlier').click();

    await expect(orderPanel.getByTestId('bt-order-row').nth(0)).toContainText('Second Action');
    await expect(orderPanel.getByTestId('bt-order-row').nth(1)).toContainText('First Action');
  });

  test('keeps the canvas in place when the browser scrolls a node into view', async ({ page }) => {
    await openBehaviorTree(page);
    await seedOrderedSequenceTree(page);
    await page.getByTestId('bt-menu-button').click();
    await page.locator('.bt-menu-tree-row').filter({ hasText: 'Ordered Sequence' }).click();

    const canvas = page.locator('.bt-canvas .react-flow');
    const sequence = page.locator('.react-flow__node').filter({ hasText: 'Sequence' });
    // Zoom in around the top-left corner until the Sequence node lies past the canvas's edge.
    const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + 20, box.y + 80);
    await expect.poll(async () => {
      await page.mouse.wheel(0, -400);
      const node = (await sequence.boundingBox())!;
      return node.y > box.y + box.height || node.x > box.x + box.width;
    }).toBe(true);

    // Keyboard focus and scrollIntoView both scroll the nearest scrollable box. The canvas's own box
    // must not be one, or the whole graph shifts away from its pan and zoom.
    await sequence.evaluate(node => node.scrollIntoView({ block: 'center', inline: 'center' }));
    await page.keyboard.press('Tab');
    expect(await canvas.evaluate(element => [element.scrollLeft, element.scrollTop])).toEqual([0, 0]);
  });

  test('arranges a messy tree on a mobile viewport', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openBehaviorTree(page);
    await seedOrderedSequenceTree(page);

    await page.getByTestId('bt-menu-button').click();
    await page.locator('.bt-menu-tree-row').filter({ hasText: 'Ordered Sequence' }).click();

    const sequence = page.locator('.react-flow__node').filter({ hasText: 'Sequence' });
    const firstAction = page.locator('.react-flow__node').filter({ hasText: 'First Action' });
    const secondAction = page.locator('.react-flow__node').filter({ hasText: 'Second Action' });
    const sequenceBefore = await sequence.boundingBox();
    const firstBefore = await firstAction.boundingBox();

    expect(sequenceBefore?.y).toBeGreaterThan(firstBefore?.y ?? 0);
    await page.getByRole('button', { name: 'Arrange tree' }).click();

    await expect.poll(async () => {
      const sequenceBox = await sequence.boundingBox();
      const firstBox = await firstAction.boundingBox();
      const secondBox = await secondAction.boundingBox();
      if (!sequenceBox || !firstBox || !secondBox) return false;

      return sequenceBox.y < firstBox.y && sequenceBox.y < secondBox.y && firstBox.x < secondBox.x;
    }).toBe(true);
  });

  test('opens action settings with a mobile double tap', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openBehaviorTree(page);
    await seedRunningActionTree(page);

    await page.getByTestId('bt-menu-button').click();
    await page.locator('.bt-menu-tree-row').filter({ hasText: 'Long Action Tree' }).click();

    const actionNode = page.locator('.react-flow__node').filter({ hasText: 'Navigate' });
    await expect(actionNode).toHaveCount(1);

    await touchDoubleTap(actionNode);

    await expect(page.locator('.ape-overlay')).toBeVisible();
  });

  test('keeps execution alive beside a 3D panel across responsive layouts', async ({ page }) => {
    await openBehaviorTree(page);
    await seedRunningActionTree(page);

    await page.getByTestId('bt-menu-button').click();
    await page.locator('.bt-menu-tree-row').filter({ hasText: 'Long Action Tree' }).click();
    await expect(page.locator('.react-flow__node').filter({ hasText: 'Navigate' })).toHaveCount(1);

    await page.getByRole('button', { name: 'Run' }).click();
    await expect(page.locator('.bt-node').filter({ hasText: 'Navigate' })).toHaveClass(/status-running/);
    await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
    await expect(page.getByTestId('bt-stop')).toBeEnabled();
    await expect(page.getByTestId('bt-menu-button')).toBeDisabled();
    await expect(page.getByTestId('bt-palette-toggle')).toBeDisabled();

    await page.getByRole('button', { name: 'Pause' }).click();
    await expect(page.getByRole('button', { name: 'Resume' })).toBeVisible();
    await expect(page.getByTestId('bt-stop')).toBeEnabled();
    await expect(page.getByTestId('bt-menu-button')).toBeDisabled();

    await page.getByRole('button', { name: 'Resume' }).click();
    await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();


    await page.getByLabel('Add workspace panel').first().click();
    await page.getByRole('button', { name: '3D panel', exact: true }).click();
    await expect(page.getByRole('region', { name: '3D view' })).toBeVisible();
    await expect(page.locator('.bt-node').filter({ hasText: 'Navigate' })).toHaveClass(/status-running/);

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId('behavior-tree-panel')).toHaveCount(1);
    await expect(page.getByTestId('behavior-tree-panel')).toBeVisible();
    await expect(page.locator('.bt-node').filter({ hasText: 'Navigate' })).toHaveClass(/status-running/);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    await page.getByTestId('bt-stop').click();
    await expect(page.getByTestId('behavior-tree-panel')).toHaveCount(1);
    await expect(page.locator('.bt-node').filter({ hasText: 'Navigate' })).not.toHaveClass(/status-running/);
  });

  test('leaves room in the top bar to add a panel while a tree runs', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openBehaviorTree(page);
    await seedRunningActionTree(page);
    await page.getByTestId('bt-menu-button').click();
    await page.locator('.bt-menu-tree-row').filter({ hasText: 'Long Action Tree' }).click();
    await page.getByRole('button', { name: 'Run' }).click();
    const island = page.locator('.workspace-bt-execution-island');
    const add = page.locator('.workspace-add-control > button');
    await expect(island).toBeVisible();

    for (const width of [768, 600, 461, 390, 360, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(add).toBeVisible();
      const boxes = await Promise.all(
        [page.locator('.top-bar > .connection-tabs'), island, add, page.locator('.top-bar > .status-controls')].map(item => item.boundingBox())
      );
      boxes.slice(1).forEach((box, index) => {
        const previous = boxes[index]!;
        expect(box!.x, `item ${index + 1} at ${width} px`).toBeGreaterThanOrEqual(previous.x + previous.width);
      });
      expect(boxes[3]!.x + boxes[3]!.width).toBeLessThanOrEqual(width);
      await expect(page.getByRole('button', { name: 'Stop behavior tree' })).toBeInViewport({ ratio: 1 });
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await add.click();
    const menu = page.locator('.workspace-add-control .workspace-add-menu');
    const box = (await menu.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    await menu.getByRole('button', { name: '3D panel', exact: true }).click();
    await expect(page.getByRole('region', { name: '3D view' })).toBeVisible();
    await expect(page.locator('.bt-node').filter({ hasText: 'Navigate' })).toHaveClass(/status-running/);
  });
});
