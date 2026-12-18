import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import type { CodingSchemeSummary } from '../types';
import { DragGrip } from './DragGrip';
import { SchemeStripe } from './SchemeStripe';
import { useSortByDrag, type DragGripHandlers } from './useSortByDrag';

/** How long a new row takes to slot in (its stripe drawing in last), and a deleted one to slide out. In step with
 *  the animations in schemeEditor.css. */
const ARRIVE_MS = 520;
const LEAVE_MS = 340;

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}

export type SchemeRowPhase = 'arriving' | 'present' | 'leaving';

export interface SchemeListRow {
  scheme: CodingSchemeSummary;
  phase: SchemeRowPhase;
}

/** "4 dimensions and 3 runs", "1 dimension and no runs". */
export function schemeCountsText(dimensions: number, runs: number): string {
  const dimensionText = dimensions === 0 ? 'no dimensions' : dimensions === 1 ? '1 dimension' : `${dimensions} dimensions`;
  const runText = runs === 0 ? 'no runs' : runs === 1 ? '1 run' : `${runs} runs`;
  return `${dimensionText} and ${runText}`;
}

/**
 * The project's schemes as rows, with the ones that just came marked as arriving and the ones just gone kept a
 * moment longer, where they were, as leaving: so that a row can slot in and slide out. Lives in the dialog, not in
 * the list, so that the row that makes a list of one into a list of two slots in as well. The first list it is
 * given, and one that comes after an empty list (still loading), is taken as it is.
 */
export function useSchemeListPresence(schemes: CodingSchemeSummary[]): SchemeListRow[] {
  const previousRef = useRef<CodingSchemeSummary[] | null>(null);
  const [arriving, setArriving] = useState<ReadonlySet<string>>(() => new Set());
  const [leaving, setLeaving] = useState<Array<{ scheme: CodingSchemeSummary; index: number }>>([]);
  const timersRef = useRef<number[]>([]);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, []);

  useLayoutEffect(() => {
    const previous = previousRef.current;
    previousRef.current = schemes;
    if (!previous || previous.length === 0 || previous === schemes || prefersReducedMotion()) return;
    const now = new Set(schemes.map((scheme) => scheme.id));
    const before = new Set(previous.map((scheme) => scheme.id));
    const added = schemes.filter((scheme) => !before.has(scheme.id)).map((scheme) => scheme.id);
    const removed = previous
      .map((scheme, index) => ({ scheme, index }))
      .filter(({ scheme }) => !now.has(scheme.id));
    if (added.length > 0) {
      setArriving((current) => new Set([...current, ...added]));
      timersRef.current.push(
        window.setTimeout(() => {
          setArriving((current) => new Set([...current].filter((id) => !added.includes(id))));
        }, ARRIVE_MS),
      );
    }
    if (removed.length > 0) {
      const gone = removed.map(({ scheme }) => scheme.id);
      setLeaving((current) => [...current.filter(({ scheme }) => !gone.includes(scheme.id)), ...removed]);
      timersRef.current.push(
        window.setTimeout(() => {
          setLeaving((current) => current.filter(({ scheme }) => !gone.includes(scheme.id)));
        }, LEAVE_MS),
      );
    }
  }, [schemes]);

  return useMemo(() => {
    const rows: SchemeListRow[] = schemes.map((scheme) => ({
      scheme,
      phase: arriving.has(scheme.id) ? 'arriving' : 'present',
    }));
    const present = new Set(schemes.map((scheme) => scheme.id));
    // A scheme that is back (a refused delete) is no longer leaving.
    const ghosts = leaving.filter(({ scheme }) => !present.has(scheme.id)).sort((a, b) => a.index - b.index);
    for (const ghost of ghosts) {
      rows.splice(Math.min(ghost.index, rows.length), 0, { scheme: ghost.scheme, phase: 'leaving' });
    }
    return rows;
  }, [arriving, leaving, schemes]);
}

/** The width an element is given by the layout (without transforms), kept up to date. */
function useMeasuredWidth(): [(node: HTMLElement | null) => void, number] {
  const [width, setWidth] = useState(0);
  const observerRef = useRef<ResizeObserver | null>(null);
  const ref = useCallback((node: HTMLElement | null) => {
    observerRef.current?.disconnect();
    observerRef.current = null;
    if (!node) return;
    setWidth(node.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setWidth(node.clientWidth));
    observer.observe(node);
    observerRef.current = observer;
  }, []);
  return [ref, width];
}

export interface SchemeListProps {
  rows: SchemeListRow[];
  /** The list came while the dialog was open (a second scheme was made): it slides in. */
  appearing?: boolean;
  /** The row that is selected: the scheme the editor shows; null for none (a new scheme on its way from a codebook). */
  selectedId: string | null;
  /** The open run's scheme, marked quietly. */
  runSchemeId: string | null;
  /** The shown scheme as it is loaded, so that its row follows each edit at once. */
  live: { id: string; names: string[]; tagCounts: number[] } | null;
  /** A move of a scheme is being saved. */
  moving: boolean;
  /** Refusals by the id of the scheme they are about. */
  errors: Record<string, string>;
  /** The "new scheme…" trigger, and what it says when that was refused. */
  footer: ReactNode;
  onSelect: (schemeId: string) => void;
  onPrefetch: (schemeId: string) => void;
  onMove: (schemeId: string, toIndex: number) => void;
  onDelete: (schemeId: string) => void;
  onSortingChange: (active: boolean) => void;
}

/**
 * The project's coding schemes, beside the scheme the editor shows: each with its stripe across the row, its name,
 * and its numbers of dimensions and runs. A click shows a scheme; the grip sorts them (the first is the one new runs
 * take); "delete" comes up on the row the pointer is on, and stands in the editor's header for the keyboard.
 */
export function SchemeList({
  rows,
  appearing = false,
  selectedId,
  runSchemeId,
  live,
  moving,
  errors,
  footer,
  onSelect,
  onPrefetch,
  onMove,
  onDelete,
  onSortingChange,
}: SchemeListProps) {
  const listRef = useRef<HTMLOListElement | null>(null);
  const realRows = useMemo(() => rows.filter((row) => row.phase !== 'leaving'), [rows]);
  const itemIds = useMemo(() => realRows.map((row) => row.scheme.id), [realRows]);
  const drag = useSortByDrag({
    itemIds,
    scrollContainerRef: listRef,
    disabled: moving,
    onMove,
    onDraggingChange: onSortingChange,
  });

  // The arrow keys go from one scheme to the next, as in a list; Enter shows it.
  function focusNeighbour(from: HTMLElement, step: number) {
    const buttons = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('.scheme-list-row:not(.is-leaving) .scheme-list-select') ?? [])];
    const index = buttons.indexOf(from as HTMLButtonElement);
    buttons[index + step]?.focus();
  }

  return (
    <section aria-label="coding schemes" className={`scheme-list-pane ${appearing ? 'is-appearing' : ''}`}>
      <p className="scheme-list-hint">new runs take the first</p>
      <ol className="scheme-list" ref={listRef}>
        {rows.map((row) => {
          const { scheme } = row;
          if (row.phase === 'leaving') {
            return <SchemeRow key={`leaving:${scheme.id}`} names={scheme.dimension_names} row={row} tagCounts={scheme.tag_counts} />;
          }
          const index = itemIds.indexOf(scheme.id);
          const tagCounts = live?.id === scheme.id ? live.tagCounts : scheme.tag_counts;
          const names = live?.id === scheme.id ? live.names : scheme.dimension_names;
          return (
            <SchemeRow
              dropEdge={drag.dropIndicator?.index === index ? drag.dropIndicator.edge : null}
              error={errors[scheme.id] ?? ''}
              grip={itemIds.length > 1 ? drag.gripProps(scheme.id, index) : null}
              index={index}
              isDragged={drag.draggedIndex === index}
              isRun={scheme.id === runSchemeId}
              key={scheme.id}
              moving={moving}
              onArrow={focusNeighbour}
              onDelete={() => onDelete(scheme.id)}
              onMove={(toIndex) => onMove(scheme.id, toIndex)}
              onPrefetch={() => onPrefetch(scheme.id)}
              onSelect={() => onSelect(scheme.id)}
              row={row}
              rowRef={drag.setItemRef(scheme.id)}
              selected={scheme.id === selectedId}
              names={names}
              tagCounts={tagCounts}
              total={itemIds.length}
            />
          );
        })}
      </ol>
      <div className="scheme-list-footer">{footer}</div>
    </section>
  );
}

function SchemeRow({
  row,
  names,
  tagCounts,
  index = 0,
  total = 0,
  selected = false,
  isRun = false,
  error = '',
  grip = null,
  isDragged = false,
  dropEdge = null,
  moving = false,
  rowRef,
  onSelect,
  onPrefetch,
  onMove,
  onDelete,
  onArrow,
}: {
  row: SchemeListRow;
  names: readonly string[];
  tagCounts: readonly number[];
  index?: number;
  total?: number;
  selected?: boolean;
  isRun?: boolean;
  error?: string;
  grip?: DragGripHandlers | null;
  isDragged?: boolean;
  dropEdge?: 'before' | 'after' | null;
  moving?: boolean;
  rowRef?: (node: HTMLElement | null) => void;
  onSelect?: () => void;
  onPrefetch?: () => void;
  onMove?: (toIndex: number) => void;
  onDelete?: () => void;
  onArrow?: (from: HTMLElement, step: number) => void;
}) {
  const { scheme, phase } = row;
  const ghost = phase === 'leaving';
  const [stripeRef, stripeWidth] = useMeasuredWidth();
  const counts = schemeCountsText(tagCounts.length, scheme.run_count);
  const className = [
    'scheme-list-row',
    selected ? 'is-selected' : '',
    phase === 'arriving' ? 'is-arriving' : '',
    ghost ? 'is-leaving' : '',
    isDragged ? 'is-dragged' : '',
    dropEdge === 'before' ? 'is-drop-before' : dropEdge === 'after' ? 'is-drop-after' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <li
      aria-hidden={ghost || undefined}
      className={className}
      inert={ghost || undefined}
      onClick={(event) => {
        // The whole row shows its scheme; its grip and its delete do what they say.
        if (!onSelect || (event.target as Element).closest('.coding-scheme-grip, .scheme-list-delete')) return;
        onSelect();
      }}
      onPointerEnter={onPrefetch}
      ref={rowRef}
    >
      <div className="scheme-list-row-inner">
        <div className="scheme-list-row-body">
          {grip && onMove ? (
            <DragGrip
              disabled={moving}
              dragging={isDragged}
              handlers={grip}
              index={index}
              label={`coding scheme ${scheme.name}`}
              onMove={onMove}
              total={total}
            />
          ) : (
            <span aria-hidden="true" className="scheme-list-grip-room" />
          )}
          <div className="scheme-list-main">
            <span className="scheme-list-stripe" ref={stripeRef}>
              {stripeWidth > 0 ? (
                <SchemeStripe height={6} names={names} tagCounts={tagCounts} width={stripeWidth} />
              ) : null}
            </span>
            <button
              aria-current={selected || undefined}
              className="scheme-list-select"
              onFocus={onPrefetch}
              onKeyDown={(event) => {
                if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                event.preventDefault();
                onArrow?.(event.currentTarget, event.key === 'ArrowUp' ? -1 : 1);
              }}
              tabIndex={ghost ? -1 : undefined}
              title={scheme.name}
              type="button"
            >
              <span className="scheme-list-name">{scheme.name}</span>
              {isRun ? <span className="scheme-list-run">this run</span> : null}
            </button>
            <div className="scheme-list-meta">
              <span className="scheme-list-counts">{counts}</span>
              {onDelete ? (
                <button
                  aria-label={`delete coding scheme ${scheme.name}`}
                  className="scheme-list-delete"
                  disabled={moving}
                  onClick={onDelete}
                  // The keyboard deletes from the editor's header, which has the scheme it shows.
                  tabIndex={-1}
                  type="button"
                >
                  delete
                </button>
              ) : null}
            </div>
          </div>
        </div>
        {error ? (
          <span className="editable-name-error scheme-list-error" role="alert">
            {error}
          </span>
        ) : null}
      </div>
    </li>
  );
}
