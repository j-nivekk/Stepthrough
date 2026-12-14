// Geometry, clamping, dock-snap detection, and session persistence for the CommandBar's two modes:
// - 'dock' (default): centered floating bottom tray
// - 'floating': freely draggable Spotlight-style palette strictly below the top menu bar

export type CommandBarPlacement =
  | { mode: 'dock' }
  | { mode: 'floating'; x: number; y: number };

export interface BoxSize {
  width: number;
  height: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

const STORAGE_KEY = 'stepthrough.command-bar-placement.v1';

/** Edge margin kept around the floating palette and below the pinned top menu bar. */
export const FLOATING_MARGIN = 10;
/** Minimum pointer travel before a press on the grip/chrome begins dragging. */
export const DRAG_START_THRESHOLD_PX = 6;
/** Upward travel from the docked bar needed to detach into floating mode. */
export const UNDOCK_DRAG_PX = 28;
/** Lower viewport band (measured up from the bottom edge) where dropping snaps back into the bottom dock. */
export const DOCK_SNAP_ZONE_PX = 108;

/** Clamp a floating palette origin so it never overlaps the top menu bar or leaves the viewport. */
export function clampFloatingPosition(
  pos: { x: number; y: number },
  size: BoxSize,
  viewport: ViewportSize,
  menubarHeight: number,
  margin: number = FLOATING_MARGIN,
): { x: number; y: number } {
  const minX = margin;
  const maxX = Math.max(minX, viewport.width - size.width - margin);
  const minY = menubarHeight + margin;
  const maxY = Math.max(minY, viewport.height - size.height - margin);
  return {
    x: Math.round(Math.max(minX, Math.min(pos.x, maxX))),
    y: Math.round(Math.max(minY, Math.min(pos.y, maxY))),
  };
}

/** Whether a floating drag at pointerY / cardTop should snap back into the centered bottom dock on release. */
export function isInDockSnapZone(
  pointerY: number,
  cardBottom: number,
  viewportHeight: number,
): boolean {
  if (viewportHeight <= 0) return false;
  if (pointerY >= viewportHeight - DOCK_SNAP_ZONE_PX) return true;
  // Also snap when pushing the card's bottom edge right into the dock margin from the lower third.
  return pointerY >= viewportHeight * 0.7 && cardBottom >= viewportHeight - 28;
}

/** Whether dragging upward from the docked bar has gone far enough to detach into floating mode. */
export function shouldUndockFromDrag(startPointerY: number, currentPointerY: number, viewportHeight: number): boolean {
  const movedUp = startPointerY - currentPointerY;
  return movedUp >= UNDOCK_DRAG_PX && currentPointerY < viewportHeight - 72;
}

/** Compute the initial floating origin when detaching from dock mode so the grabbed handle stays under the pointer. */
export function undockFloatingOrigin(args: {
  pointerX: number;
  pointerY: number;
  dockRect: { left: number; width: number; top: number };
  floatingWidth: number;
  fromTopGrip: boolean;
  topGripOffsetY: number;
}): { x: number; y: number } {
  const ratioX = args.dockRect.width > 0 ? Math.max(0, Math.min(1, (args.pointerX - args.dockRect.left) / args.dockRect.width)) : 0.5;
  const x = args.pointerX - ratioX * args.floatingWidth;
  // When pulled from the bottom input row, that input becomes the top bar of the floating palette (~26px down).
  const y = args.fromTopGrip ? args.pointerY - args.topGripOffsetY : args.pointerY - 26;
  return { x, y };
}

export function loadCommandBarPlacement(): CommandBarPlacement {
  try {
    if (typeof sessionStorage === 'undefined') return { mode: 'dock' };
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return { mode: 'dock' };
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (
      parsed &&
      parsed.mode === 'floating' &&
      typeof parsed.x === 'number' &&
      Number.isFinite(parsed.x) &&
      typeof parsed.y === 'number' &&
      Number.isFinite(parsed.y)
    ) {
      return { mode: 'floating', x: parsed.x, y: parsed.y };
    }
  } catch {
    // ignore storage errors
  }
  return { mode: 'dock' };
}

export function saveCommandBarPlacement(placement: CommandBarPlacement): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    if (placement.mode === 'dock') {
      sessionStorage.removeItem(STORAGE_KEY);
    } else {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(placement));
    }
  } catch {
    // ignore storage errors
  }
}
