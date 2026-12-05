import assert from 'node:assert/strict';
import test from 'node:test';

import {
  AREA_HANDLES,
  MIN_AREA_SIZE,
  areaFromPoints,
  clampArea,
  clampPoint,
  fitInside,
  moveArea,
  nudgeArea,
  nudgeDelta,
  resizeArea,
  roundArea,
} from '../src/lib/areaGeometry';
import type { Area } from '../src/lib/areaGeometry';

function near(actual: Area, expected: Area) {
  for (const key of ['x', 'y', 'width', 'height'] as const) {
    assert.ok(Math.abs(actual[key] - expected[key]) < 1e-9, `${key}: ${actual[key]} is not ${expected[key]}`);
  }
}

function inside(area: Area, minSize = MIN_AREA_SIZE) {
  assert.ok(area.x >= 0 && area.y >= 0, `starts outside: ${JSON.stringify(area)}`);
  assert.ok(area.x + area.width <= 1 + 1e-9 && area.y + area.height <= 1 + 1e-9, `ends outside: ${JSON.stringify(area)}`);
  assert.ok(area.width >= minSize - 1e-9 && area.height >= minSize - 1e-9, `too small: ${JSON.stringify(area)}`);
}

const box: Area = { x: 0.2, y: 0.3, width: 0.4, height: 0.2 };

test('a box drawn between two points runs from the smaller to the larger, held inside the frame', () => {
  near(areaFromPoints({ x: 0.6, y: 0.5 }, { x: 0.2, y: 0.1 }), { x: 0.2, y: 0.1, width: 0.4, height: 0.4 });
  near(areaFromPoints({ x: -0.5, y: 0.5 }, { x: 0.25, y: 1.4 }), { x: 0, y: 0.5, width: 0.25, height: 0.5 });
  assert.deepEqual(clampPoint({ x: Number.NaN, y: 2 }), { x: 0, y: 1 });
});

test('clamping slides an area back inside the frame and grows it to the smallest size', () => {
  near(clampArea({ x: 0.9, y: -0.1, width: 0.3, height: 0.2 }), { x: 0.7, y: 0, width: 0.3, height: 0.2 });
  near(clampArea({ x: 0.5, y: 0.5, width: 0.001, height: 0 }), { x: 0.5, y: 0.5, width: MIN_AREA_SIZE, height: MIN_AREA_SIZE });
  near(clampArea({ x: 0.999, y: 0.999, width: 0.001, height: 0.001 }), { x: 0.99, y: 0.99, width: 0.01, height: 0.01 });
  near(clampArea({ x: 0, y: 0, width: 2, height: 1.5 }), { x: 0, y: 0, width: 1, height: 1 });
  near(clampArea({ x: 0.1, y: 0.1, width: 0.05, height: 0.05 }, 0.2), { x: 0.1, y: 0.1, width: 0.2, height: 0.2 });
});

test('moving keeps the size and stops at the edge of the frame', () => {
  near(moveArea(box, 0.1, -0.1), { x: 0.3, y: 0.2, width: 0.4, height: 0.2 });
  near(moveArea(box, 0.9, 0.9), { x: 0.6, y: 0.8, width: 0.4, height: 0.2 });
  near(moveArea(box, -5, -5), { x: 0, y: 0, width: 0.4, height: 0.2 });
});

test('each handle moves only its own edges, the opposite ones staying put', () => {
  near(resizeArea(box, 'e', 0.1, 0.3), { x: 0.2, y: 0.3, width: 0.5, height: 0.2 });
  near(resizeArea(box, 'w', 0.1, 0.3), { x: 0.3, y: 0.3, width: 0.3, height: 0.2 });
  near(resizeArea(box, 'n', 0.3, -0.1), { x: 0.2, y: 0.2, width: 0.4, height: 0.3 });
  near(resizeArea(box, 's', 0.3, 0.1), { x: 0.2, y: 0.3, width: 0.4, height: 0.3 });
  near(resizeArea(box, 'se', 0.1, 0.1), { x: 0.2, y: 0.3, width: 0.5, height: 0.3 });
  near(resizeArea(box, 'nw', -0.1, -0.1), { x: 0.1, y: 0.2, width: 0.5, height: 0.3 });
  near(resizeArea(box, 'ne', 0.1, 0.1), { x: 0.2, y: 0.4, width: 0.5, height: 0.1 });
  near(resizeArea(box, 'sw', 0.1, 0.1), { x: 0.3, y: 0.3, width: 0.3, height: 0.3 });
});

test('resizing stops at the frame and never turns an area inside out', () => {
  near(resizeArea(box, 'se', 5, 5), { x: 0.2, y: 0.3, width: 0.8, height: 0.7 });
  near(resizeArea(box, 'nw', -5, -5), { x: 0, y: 0, width: 0.6, height: 0.5 });
  // dragged past the opposite edge, it stops at the smallest size
  near(resizeArea(box, 'e', -1, 0), { x: 0.2, y: 0.3, width: MIN_AREA_SIZE, height: 0.2 });
  near(resizeArea(box, 'n', 0, 1), { x: 0.2, y: 0.5 - MIN_AREA_SIZE, width: 0.4, height: MIN_AREA_SIZE });
  near(resizeArea(box, 'w', 0.5, 0, 0.1), { x: 0.5, y: 0.3, width: 0.1, height: 0.2 });
});

test('every handle keeps any area inside the frame and above the smallest size', () => {
  const areas: Area[] = [box, { x: 0, y: 0, width: 1, height: 1 }, { x: 0.995, y: 0.4, width: 0.002, height: 0.3 }];
  const moves = [-2, -0.3, -0.01, 0, 0.01, 0.3, 2];
  for (const area of areas) {
    for (const handle of AREA_HANDLES) {
      for (const dx of moves) {
        for (const dy of moves) {
          inside(resizeArea(area, handle, dx, dy));
          inside(moveArea(area, dx, dy));
        }
      }
    }
  }
});

test('arrow keys nudge by one shown pixel, ten with shift, and leave other keys alone', () => {
  assert.deepEqual(nudgeDelta('ArrowRight', false, 200, 100), { x: 0.005, y: 0 });
  assert.deepEqual(nudgeDelta('ArrowUp', false, 200, 100), { x: 0, y: -0.01 });
  assert.deepEqual(nudgeDelta('ArrowLeft', true, 200, 100), { x: -0.05, y: 0 });
  assert.deepEqual(nudgeDelta('ArrowDown', true, 200, 100), { x: 0, y: 0.1 });
  assert.equal(nudgeDelta('Enter', false, 200, 100), null);
  assert.equal(nudgeArea(box, 'a', false, 200, 100), null);
  near(nudgeArea(box, 'ArrowDown', true, 200, 100)!, { x: 0.2, y: 0.4, width: 0.4, height: 0.2 });
  near(nudgeArea({ x: 0.99, y: 0, width: 0.01, height: 0.01 }, 'ArrowRight', true, 200, 100)!, {
    x: 0.99,
    y: 0,
    width: 0.01,
    height: 0.01,
  });
});

test('rounding keeps four decimals and the area inside the frame', () => {
  assert.deepEqual(roundArea({ x: 0.1 + 0.2, y: 0.123456, width: 0.4, height: 0.5 }), { x: 0.3, y: 0.1235, width: 0.4, height: 0.5 });
  const rounded = roundArea({ x: 0.33335, y: 0, width: 0.66665, height: 1 });
  assert.ok(rounded.x + rounded.width <= 1 + 1e-9);
});

test('fitting keeps the aspect inside the space there is', () => {
  assert.deepEqual(fitInside(1000, 500, 16 / 9), { width: 500 * (16 / 9), height: 500 });
  assert.deepEqual(fitInside(300, 900, 1), { width: 300, height: 300 });
  assert.deepEqual(fitInside(400, 1000, 0.5), { width: 400, height: 800 });
  assert.deepEqual(fitInside(-10, 100, 2), { width: 0, height: 0 });
  const fallback = fitInside(160, 900, 0);
  assert.equal(fallback.width, 160);
  assert.ok(Math.abs(fallback.height - 90) < 1e-9);
});
