import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DOCK_SNAP_ZONE_PX,
  FLOATING_MARGIN,
  UNDOCK_DRAG_PX,
  clampFloatingPosition,
  isInDockSnapZone,
  loadCommandBarPlacement,
  saveCommandBarPlacement,
  shouldUndockFromDrag,
  undockFloatingOrigin,
} from '../src/lib/commandBarLayout';

test('clampFloatingPosition keeps the palette strictly below the top menu bar and inside the viewport', () => {
  const viewport = { width: 1280, height: 800 };
  const size = { width: 680, height: 340 };
  const menubar = 36;

  // Trying to drag above the menu bar or past left edge clamps cleanly
  assert.deepEqual(clampFloatingPosition({ x: -120, y: 0 }, size, viewport, menubar), {
    x: FLOATING_MARGIN,
    y: menubar + FLOATING_MARGIN,
  });

  // Trying to drag past right or bottom edge clamps cleanly
  assert.deepEqual(clampFloatingPosition({ x: 900, y: 700 }, size, viewport, menubar), {
    x: viewport.width - size.width - FLOATING_MARGIN,
    y: viewport.height - size.height - FLOATING_MARGIN,
  });

  // Valid in-bounds position passes through unchanged
  assert.deepEqual(clampFloatingPosition({ x: 240, y: 120 }, size, viewport, menubar), { x: 240, y: 120 });
});

test('shouldUndockFromDrag requires deliberate upward pull above the bottom dock edge', () => {
  assert.equal(shouldUndockFromDrag(760, 750, 800), false);
  assert.equal(shouldUndockFromDrag(760, 760 - UNDOCK_DRAG_PX + 1, 800), false);
  assert.equal(shouldUndockFromDrag(760, 700, 800), true);
  // Dragging downward never undocks
  assert.equal(shouldUndockFromDrag(720, 770, 800), false);
});

test('isInDockSnapZone snaps when pointer enters the lower dock band or pushes the card bottom to the edge', () => {
  const height = 800;
  assert.equal(isInDockSnapZone(300, 620, height), false);
  assert.equal(isInDockSnapZone(height - DOCK_SNAP_ZONE_PX, 740, height), true);
  assert.equal(isInDockSnapZone(height - 40, 790, height), true);
  assert.equal(isInDockSnapZone(height * 0.75, height - 20, height), true);
});

test('undockFloatingOrigin anchors the grabbed handle under the pointer without horizontal drift', () => {
  const dockRect = { left: 260, width: 760, top: 440 };
  // Center grip grab keeps the floating palette horizontally centered on the pointer
  const fromGrip = undockFloatingOrigin({
    pointerX: 640,
    pointerY: 446,
    dockRect,
    floatingWidth: 680,
    fromTopGrip: true,
    topGripOffsetY: 6,
  });
  assert.equal(fromGrip.x, 300);
  assert.equal(fromGrip.y, 440);

  // Grabbing the bottom input row places the new top input row directly under the pointer
  const fromInput = undockFloatingOrigin({
    pointerX: 640,
    pointerY: 720,
    dockRect,
    floatingWidth: 680,
    fromTopGrip: false,
    topGripOffsetY: 12,
  });
  assert.equal(fromInput.x, 300);
  assert.equal(fromInput.y, 694);
});

test('placement persists in sessionStorage and resets to dock when cleared', () => {
  const store = new Map<string, string>();
  const prev = (globalThis as { sessionStorage?: Storage }).sessionStorage;
  (globalThis as { sessionStorage?: unknown }).sessionStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  };
  try {
    assert.deepEqual(loadCommandBarPlacement(), { mode: 'dock' });
    saveCommandBarPlacement({ mode: 'floating', x: 210, y: 110 });
    assert.deepEqual(loadCommandBarPlacement(), { mode: 'floating', x: 210, y: 110 });
    saveCommandBarPlacement({ mode: 'dock' });
    assert.deepEqual(loadCommandBarPlacement(), { mode: 'dock' });
  } finally {
    if (prev === undefined) delete (globalThis as { sessionStorage?: Storage }).sessionStorage;
    else (globalThis as { sessionStorage?: Storage }).sessionStorage = prev;
  }
});
