/**
 * Boxes drawn on a frame of a recording, kept as shares of the frame: x, y, width and height run from 0 to 1, so a box
 * keeps its place whatever size the frame is shown at. These pure functions do the arithmetic for the area editor
 * (components/AreaEditor.tsx): drawing, moving, resizing by a handle, nudging, and keeping a box inside the frame.
 */

export interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

/** The grips on a selected area: its four edges and four corners, named by compass point. */
export type AreaHandle = 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw';

/** Edges first, so that where an edge and a corner overlap on a small area the corner, drawn later, wins. */
export const AREA_HANDLES: readonly AreaHandle[] = ['n', 'e', 's', 'w', 'nw', 'ne', 'se', 'sw'];

/** The smallest an area can be, as a share of the frame on each axis. */
export const MIN_AREA_SIZE = 0.01;

/** How far an arrow key moves an area, in pixels of the frame as shown; with shift, the larger step. */
export const NUDGE_PX = 1;
export const NUDGE_PX_LARGE = 10;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function finite(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

/** A point on the frame, held inside it. */
export function clampPoint(point: Point): Point {
  return { x: clamp(finite(point.x, 0), 0, 1), y: clamp(finite(point.y, 0), 0, 1) };
}

/** The area, no smaller than `minSize` on either axis and wholly inside the frame; it slides back in rather than shrinking. */
export function clampArea(area: Area, minSize = MIN_AREA_SIZE): Area {
  const min = clamp(minSize, 0, 1);
  const width = clamp(finite(area.width, min), min, 1);
  const height = clamp(finite(area.height, min), min, 1);
  return {
    x: clamp(finite(area.x, 0), 0, 1 - width),
    y: clamp(finite(area.y, 0), 0, 1 - height),
    width,
    height,
  };
}

/** The box between two points on the frame, whichever corners they are. */
export function areaFromPoints(a: Point, b: Point): Area {
  const p = clampPoint(a);
  const q = clampPoint(b);
  return { x: Math.min(p.x, q.x), y: Math.min(p.y, q.y), width: Math.abs(q.x - p.x), height: Math.abs(q.y - p.y) };
}

/** The area moved by (dx, dy), its size kept; at the frame's edge it stops. */
export function moveArea(area: Area, dx: number, dy: number, minSize = MIN_AREA_SIZE): Area {
  const start = clampArea(area, minSize);
  return clampArea({ ...start, x: start.x + finite(dx, 0), y: start.y + finite(dy, 0) }, minSize);
}

/**
 * The area with the edges a handle holds moved by (dx, dy), the opposite edges staying put. An edge stops at the
 * frame, and `minSize` short of the edge facing it, so an area never turns inside out.
 */
export function resizeArea(area: Area, handle: AreaHandle, dx: number, dy: number, minSize = MIN_AREA_SIZE): Area {
  const start = clampArea(area, minSize);
  const min = clamp(minSize, 0, 1);
  let left = start.x;
  let top = start.y;
  let right = start.x + start.width;
  let bottom = start.y + start.height;
  const moveX = finite(dx, 0);
  const moveY = finite(dy, 0);
  if (handle.includes('w')) left = clamp(left + moveX, 0, right - min);
  if (handle.includes('e')) right = clamp(right + moveX, left + min, 1);
  if (handle.includes('n')) top = clamp(top + moveY, 0, bottom - min);
  if (handle.includes('s')) bottom = clamp(bottom + moveY, top + min, 1);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * How far an arrow key moves an area, as shares of the frame: one pixel of the frame as shown (ten with shift).
 * Null for any other key.
 */
export function nudgeDelta(key: string, large: boolean, shownWidth: number, shownHeight: number): Point | null {
  const px = large ? NUDGE_PX_LARGE : NUDGE_PX;
  const stepX = shownWidth > 0 ? px / shownWidth : 0.001 * px;
  const stepY = shownHeight > 0 ? px / shownHeight : 0.001 * px;
  switch (key) {
    case 'ArrowLeft':
      return { x: -stepX, y: 0 };
    case 'ArrowRight':
      return { x: stepX, y: 0 };
    case 'ArrowUp':
      return { x: 0, y: -stepY };
    case 'ArrowDown':
      return { x: 0, y: stepY };
    default:
      return null;
  }
}

/** The area moved by an arrow key, or null when the key is not an arrow. */
export function nudgeArea(
  area: Area,
  key: string,
  large: boolean,
  shownWidth: number,
  shownHeight: number,
  minSize = MIN_AREA_SIZE,
): Area | null {
  const delta = nudgeDelta(key, large, shownWidth, shownHeight);
  return delta ? moveArea(area, delta.x, delta.y, minSize) : null;
}

/** The area to four decimals, as the settings keep it, still inside the frame. */
export function roundArea(area: Area): Area {
  const round = (value: number) => Number(value.toFixed(4));
  const x = round(area.x);
  const y = round(area.y);
  return { x, y, width: round(Math.min(area.width, 1 - x)), height: round(Math.min(area.height, 1 - y)) };
}

/** The largest size with the given aspect (width over height) that fits inside a box of maxWidth by maxHeight. */
export function fitInside(maxWidth: number, maxHeight: number, aspect: number): { width: number; height: number } {
  const ratio = aspect > 0 && Number.isFinite(aspect) ? aspect : 16 / 9;
  const width = Math.max(0, maxWidth);
  const height = Math.max(0, maxHeight);
  if (width / ratio <= height) {
    return { width, height: width / ratio };
  }
  return { width: height * ratio, height };
}
