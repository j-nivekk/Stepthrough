import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';

import { dragChangesOrder, dragTargetIndex, type RowBox } from '../lib/coding';

/** Pointer movement required before a press on a grip becomes a drag, so a stray click does nothing. */
const DRAG_THRESHOLD_PX = 4;
/** Distance from the top or bottom of the scrolling area where auto-scroll begins. */
const SCROLL_EDGE_PX = 52;
const SCROLL_MIN_PX_PER_SEC = 140;
const SCROLL_MAX_PX_PER_SEC = 660;

export interface UseSortByDragOptions {
  /** Ordered ids of the items in this list. */
  itemIds: readonly string[];
  /** The scrolling ancestor of the list, scrolled automatically near its top and bottom edges. */
  scrollContainerRef: RefObject<HTMLElement | null>;
  /** Prevents starting a drag (e.g. while a move is already saving). */
  disabled: boolean;
  /** Called on drop when the landing position differs from the starting one. */
  onMove: (itemId: string, toIndex: number) => void;
  /** Notifies the enclosing dialog while a drag is active so it can show a grabbing cursor and block backdrop close. */
  onDraggingChange?: (dragging: boolean) => void;
}

export interface DropIndicator {
  index: number;
  edge: 'before' | 'after';
}

export interface DragGripHandlers {
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
  onLostPointerCapture: (event: ReactPointerEvent<HTMLElement>) => void;
}

export interface SortByDragResult {
  draggedIndex: number | null;
  dropIndicator: DropIndicator | null;
  isDragging: boolean;
  setItemRef: (id: string) => (node: HTMLElement | null) => void;
  gripProps: (id: string, index: number) => DragGripHandlers;
}

interface DragSession {
  id: string;
  fromIndex: number;
  pointerId: number;
  startX: number;
  startY: number;
  lastY: number;
  active: boolean;
  toIndex: number;
  handleEl: HTMLElement;
}

/**
 * Pointer-based vertical drag sorting for a single list (dimensions, or tags within one dimension).
 * Uses pointer capture rather than HTML5 drag-and-drop so mouse, pen and touch behave uniformly,
 * never selects text, auto-scrolls the dialog body near its edges, and cancels cleanly on Escape,
 * pointer cancel, lost capture or a concurrent scheme update.
 */
export function useSortByDrag({
  itemIds,
  scrollContainerRef,
  disabled,
  onMove,
  onDraggingChange,
}: UseSortByDragOptions): SortByDragResult {
  const [uiState, setUiState] = useState<{ fromIndex: number; toIndex: number } | null>(null);

  const itemRefs = useRef(new Map<string, HTMLElement>());
  const refCallbacks = useRef(new Map<string, (node: HTMLElement | null) => void>());
  const sessionRef = useRef<DragSession | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastFrameTimeRef = useRef<number>(0);
  const escapeListenerRef = useRef<((event: KeyboardEvent) => void) | null>(null);

  // Keep latest values in refs so pointer callbacks and the auto-scroll loop never read stale state.
  const itemIdsRef = useRef(itemIds);
  itemIdsRef.current = itemIds;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const onMoveRef = useRef(onMove);
  onMoveRef.current = onMove;
  const onDraggingChangeRef = useRef(onDraggingChange);
  onDraggingChangeRef.current = onDraggingChange;

  const measureBoxes = useCallback((): RowBox[] => {
    return itemIdsRef.current.map((id) => {
      const rect = itemRefs.current.get(id)?.getBoundingClientRect();
      return rect ? { top: rect.top, bottom: rect.bottom } : { top: 0, bottom: 0 };
    });
  }, []);

  const updateTarget = useCallback(
    (pointerY: number): number => {
      const session = sessionRef.current;
      if (!session) return 0;
      const toIndex = dragTargetIndex(measureBoxes(), session.fromIndex, pointerY);
      if (toIndex !== session.toIndex) {
        session.toIndex = toIndex;
        setUiState({ fromIndex: session.fromIndex, toIndex });
      }
      return toIndex;
    },
    [measureBoxes],
  );

  const stopAutoScroll = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const detachEscape = useCallback(() => {
    if (escapeListenerRef.current) {
      window.removeEventListener('keydown', escapeListenerRef.current, true);
      escapeListenerRef.current = null;
    }
  }, []);

  const endSession = useCallback(() => {
    const session = sessionRef.current;
    if (!session) return;
    sessionRef.current = null;
    stopAutoScroll();
    detachEscape();
    if (session.handleEl.hasPointerCapture?.(session.pointerId)) {
      try {
        session.handleEl.releasePointerCapture(session.pointerId);
      } catch {
        // Capture may already have been released by the browser.
      }
    }
    if (session.active) {
      setUiState(null);
      onDraggingChangeRef.current?.(false);
    }
  }, [detachEscape, stopAutoScroll]);

  const startAutoScroll = useCallback(() => {
    if (rafRef.current !== null) return;
    lastFrameTimeRef.current = performance.now();

    const step = (now: number) => {
      const session = sessionRef.current;
      if (!session?.active) {
        rafRef.current = null;
        return;
      }
      const dtSeconds = Math.min(50, Math.max(0, now - lastFrameTimeRef.current)) / 1000;
      lastFrameTimeRef.current = now;

      const container = scrollContainerRef.current;
      if (container) {
        const rect = container.getBoundingClientRect();
        const edge = Math.min(SCROLL_EDGE_PX, rect.height * 0.25);
        const boxes = measureBoxes();
        const firstBox = boxes[0];
        const lastBox = boxes[boxes.length - 1];
        let delta = 0;

        if (edge > 0 && session.lastY < rect.top + edge && firstBox && firstBox.top < rect.top) {
          const ratio = Math.min(1, Math.max(0, (rect.top + edge - session.lastY) / edge));
          const speed = SCROLL_MIN_PX_PER_SEC + (SCROLL_MAX_PX_PER_SEC - SCROLL_MIN_PX_PER_SEC) * ratio * ratio;
          delta = -speed * dtSeconds;
        } else if (edge > 0 && session.lastY > rect.bottom - edge && lastBox && lastBox.bottom > rect.bottom) {
          const ratio = Math.min(1, Math.max(0, (session.lastY - (rect.bottom - edge)) / edge));
          const speed = SCROLL_MIN_PX_PER_SEC + (SCROLL_MAX_PX_PER_SEC - SCROLL_MIN_PX_PER_SEC) * ratio * ratio;
          delta = speed * dtSeconds;
        }

        if (delta !== 0) {
          const before = container.scrollTop;
          container.scrollTop += delta;
          if (container.scrollTop !== before) {
            updateTarget(session.lastY);
          }
        }
      }

      rafRef.current = window.requestAnimationFrame(step);
    };

    rafRef.current = window.requestAnimationFrame(step);
  }, [measureBoxes, scrollContainerRef, updateTarget]);

  // Cancel an active drag only when the ids or order of the list being sorted change, so unrelated
  // scheme edits in another browser (renaming, describing, editing another dimension) do not interrupt a drag.
  const prevItemIdsRef = useRef<readonly string[]>(itemIds);
  useEffect(() => {
    const prev = prevItemIdsRef.current;
    const changed = prev.length !== itemIds.length || prev.some((id, index) => id !== itemIds[index]);
    if (changed) {
      prevItemIdsRef.current = itemIds;
      endSession();
    }
  }, [itemIds, endSession]);

  useEffect(() => () => endSession(), [endSession]);

  const setItemRef = useCallback((id: string) => {
    let callback = refCallbacks.current.get(id);
    if (!callback) {
      callback = (node: HTMLElement | null) => {
        if (node) itemRefs.current.set(id, node);
        else itemRefs.current.delete(id);
      };
      refCallbacks.current.set(id, callback);
    }
    return callback;
  }, []);

  const gripProps = useCallback(
    (id: string, index: number): DragGripHandlers => ({
      onPointerDown: (event) => {
        if (disabledRef.current || itemIdsRef.current.length <= 1) return;
        if (!event.isPrimary || event.button !== 0) return;
        // Stop text selection during mouse drag and keep the press out of the modal backdrop.
        event.preventDefault();
        event.stopPropagation();
        endSession();
        const handleEl = event.currentTarget;
        try {
          handleEl.setPointerCapture(event.pointerId);
        } catch {
          return;
        }
        sessionRef.current = {
          id,
          fromIndex: index,
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          lastY: event.clientY,
          active: false,
          toIndex: index,
          handleEl,
        };
      },
      onPointerMove: (event) => {
        const session = sessionRef.current;
        if (!session || event.pointerId !== session.pointerId) return;
        session.lastY = event.clientY;
        if (!session.active) {
          if (Math.hypot(event.clientX - session.startX, event.clientY - session.startY) < DRAG_THRESHOLD_PX) {
            return;
          }
          session.active = true;
          const toIndex = dragTargetIndex(measureBoxes(), session.fromIndex, event.clientY);
          session.toIndex = toIndex;
          setUiState({ fromIndex: session.fromIndex, toIndex });
          onDraggingChangeRef.current?.(true);

          // Capture-phase Esc cancels only the drag and keeps the coding scheme dialog open.
          const onEscape = (keyEvent: KeyboardEvent) => {
            if (keyEvent.key !== 'Escape') return;
            keyEvent.preventDefault();
            keyEvent.stopPropagation();
            endSession();
          };
          escapeListenerRef.current = onEscape;
          window.addEventListener('keydown', onEscape, true);
          startAutoScroll();
          return;
        }
        updateTarget(event.clientY);
      },
      onPointerUp: (event) => {
        const session = sessionRef.current;
        if (!session || event.pointerId !== session.pointerId) return;
        event.stopPropagation();
        const active = session.active;
        const fromIndex = session.fromIndex;
        const draggedId = session.id;
        const toIndex = active ? updateTarget(event.clientY) : fromIndex;
        // A plain click focuses the grip, which the prevented press did not, so that the arrow keys work on it.
        if (!active) session.handleEl.focus({ preventScroll: true });
        // End the drag before committing so the optimistic scheme update does not look like an outside change.
        endSession();
        if (active && itemIdsRef.current[fromIndex] === draggedId && dragChangesOrder(fromIndex, toIndex)) {
          onMoveRef.current(draggedId, toIndex);
        }
      },
      onPointerCancel: (event) => {
        const session = sessionRef.current;
        if (!session || event.pointerId !== session.pointerId) return;
        endSession();
      },
      onLostPointerCapture: (event) => {
        const session = sessionRef.current;
        if (!session || event.pointerId !== session.pointerId) return;
        endSession();
      },
    }),
    [endSession, measureBoxes, startAutoScroll, updateTarget],
  );

  let dropIndicator: DropIndicator | null = null;
  if (uiState && dragChangesOrder(uiState.fromIndex, uiState.toIndex)) {
    dropIndicator = {
      index: uiState.toIndex,
      edge: uiState.toIndex < uiState.fromIndex ? 'before' : 'after',
    };
  }

  return {
    draggedIndex: uiState ? uiState.fromIndex : null,
    dropIndicator,
    isDragging: uiState !== null,
    setItemRef,
    gripProps,
  };
}
