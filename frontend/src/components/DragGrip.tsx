import { useEffect, useRef } from 'react';

import type { DragGripHandlers } from './useSortByDrag';

/** Six-dot grip: dragged with the pointer, or moved with the arrow keys when it has the focus. It is never
 *  really disabled, as that would lose the focus between two presses; a move that cannot start is ignored.
 *  Used for the dimensions and tags of a coding scheme and for the list of schemes. */
export function DragGrip({
  disabled,
  dragging,
  handlers,
  index,
  label,
  onMove,
  total,
}: {
  disabled: boolean;
  dragging: boolean;
  handlers: DragGripHandlers;
  index: number;
  label: string;
  onMove: (toIndex: number) => void;
  total: number;
}) {
  const gripRef = useRef<HTMLButtonElement | null>(null);
  const movedByKeyRef = useRef(false);

  // Follow a row that the arrow keys moved out of the visible part of the dialog.
  useEffect(() => {
    if (!movedByKeyRef.current) return;
    movedByKeyRef.current = false;
    gripRef.current?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  return (
    <button
      aria-disabled={disabled}
      aria-label={`move ${label}, ${index + 1} of ${total}`}
      className={`coding-scheme-grip ${dragging ? 'is-dragging' : ''} ${disabled ? 'is-disabled' : ''}`}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
        event.preventDefault();
        const toIndex = index + (event.key === 'ArrowUp' ? -1 : 1);
        if (disabled || dragging || toIndex < 0 || toIndex >= total) return;
        movedByKeyRef.current = true;
        onMove(toIndex);
      }}
      onLostPointerCapture={handlers.onLostPointerCapture}
      onPointerCancel={handlers.onPointerCancel}
      onPointerDown={disabled ? undefined : handlers.onPointerDown}
      onPointerMove={handlers.onPointerMove}
      onPointerUp={handlers.onPointerUp}
      ref={gripRef}
      title="drag to sort, or use the arrow keys"
      type="button"
    >
      <svg aria-hidden="true" fill="currentColor" height="12" viewBox="0 0 10 14" width="9">
        <circle cx="3" cy="2.5" r="1.15" />
        <circle cx="7" cy="2.5" r="1.15" />
        <circle cx="3" cy="7" r="1.15" />
        <circle cx="7" cy="7" r="1.15" />
        <circle cx="3" cy="11.5" r="1.15" />
        <circle cx="7" cy="11.5" r="1.15" />
      </svg>
    </button>
  );
}
