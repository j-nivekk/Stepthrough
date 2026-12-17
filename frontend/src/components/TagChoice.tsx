import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';

import {
  clearIfUnchanged,
  filterCodingScheme,
  tagPresence,
  tagToggleChange,
  type TagDelta,
} from '../lib/coding';
import { lowerOutsideQuotes } from '../lib/formatters';
import type { ReviewNumber } from '../lib/stepNumbers';
import { candidateNumber } from '../lib/stepNumbers';
import { isCommandBarInput } from '../lib/utils';
import type { CandidateFrame, CodingDimension, CodingScheme, CodingTag } from '../types';
import { MENUBAR_HEIGHT } from './AppMenuBar';

const POPOVER_WIDTH = 296;
const POPOVER_ROOM = 360;
const EDGE_MARGIN = 16;

export type TagPopoverAnchor = HTMLElement | { x: number; y: number } | null;

export interface TagChoiceProps {
  scheme: CodingScheme;
  steps: CandidateFrame[];
  stepNumbers?: Map<string, ReviewNumber>;
  anchor: TagPopoverAnchor;
  returnFocusTo: HTMLElement | null;
  onTag: (candidateIds: string[], delta: TagDelta) => Promise<void>;
  onCreateAndApplyTag: (dimensionId: string, name: string, candidateIds: string[]) => Promise<void>;
  onOpenScheme: () => void;
  onClose: () => void;
}

type NavItem =
  | { kind: 'tag'; key: string; dimension: CodingDimension; tag: CodingTag }
  | { kind: 'add'; key: string; dimension: CodingDimension; tagName: string };

function computePopoverPlace(anchor: TagPopoverAnchor): CSSProperties {
  const topFloor = MENUBAR_HEIGHT + 8;
  let rect: { left: number; top: number; bottom: number };
  if (anchor instanceof HTMLElement && anchor.isConnected) {
    const box = anchor.getBoundingClientRect();
    rect = { left: box.left, top: box.top, bottom: box.bottom };
  } else if (anchor && 'x' in anchor) {
    rect = { left: anchor.x, top: anchor.y, bottom: anchor.y };
  } else {
    const midX = Math.round((window.innerWidth - POPOVER_WIDTH) / 2);
    rect = { left: midX, top: Math.round(window.innerHeight * 0.22), bottom: Math.round(window.innerHeight * 0.22) };
  }

  const left = Math.max(EDGE_MARGIN, Math.min(rect.left, window.innerWidth - POPOVER_WIDTH - EDGE_MARGIN));
  const below = window.innerHeight - rect.bottom;
  const above = rect.top - topFloor;
  if (below >= POPOVER_ROOM || below >= above) {
    const top = Math.max(topFloor, Math.min(rect.bottom + 6, window.innerHeight - 180));
    return { left, top, maxHeight: Math.max(160, window.innerHeight - top - EDGE_MARGIN) };
  }
  const bottom = Math.max(EDGE_MARGIN, Math.min(window.innerHeight - rect.top + 6, window.innerHeight - topFloor - 160));
  return { left, bottom, maxHeight: Math.max(160, window.innerHeight - bottom - topFloor) };
}

/**
 * Floating popover to assign or remove coding tags on one step or on several selected steps.
 * Stays open while tags are toggled; filters as one types, navigates with arrows and Enter,
 * and offers to create a missing tag in a dimension on the spot.
 */
export function TagChoice({
  scheme,
  steps,
  stepNumbers,
  anchor,
  returnFocusTo,
  onTag,
  onCreateAndApplyTag,
  onOpenScheme,
  onClose,
}: TagChoiceProps) {
  const [filter, setFilter] = useState('');
  const [markedIndex, setMarkedIndex] = useState(0);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const [place, setPlace] = useState<CSSProperties>({});

  const popoverRef = useRef<HTMLDivElement | null>(null);
  const filterRef = useRef<HTMLInputElement | null>(null);
  const editSchemeRef = useRef<HTMLButtonElement | null>(null);
  const itemRefs = useRef(new Map<string, HTMLButtonElement>());

  const candidateIds = useMemo(() => steps.map((step) => step.id), [steps]);
  const hasDimensions = scheme.dimensions.length > 0;
  const filtered = useMemo(() => filterCodingScheme(scheme, filter), [scheme, filter]);

  const navItems = useMemo<NavItem[]>(() => {
    const items: NavItem[] = [];
    for (const group of filtered.groups) {
      for (const tag of group.tags) {
        items.push({ kind: 'tag', key: `tag:${tag.id}`, dimension: group.dimension, tag });
      }
    }
    for (const target of filtered.addTargets) {
      items.push({ kind: 'add', key: `add:${target.dimension.id}`, dimension: target.dimension, tagName: target.tagName });
    }
    return items;
  }, [filtered]);

  const navIndexByKey = useMemo(() => {
    const map = new Map<string, number>();
    navItems.forEach((item, index) => map.set(item.key, index));
    return map;
  }, [navItems]);

  // Reset highlighted item whenever the filter changes.
  useEffect(() => {
    setMarkedIndex(0);
  }, [filter]);

  const safeMarked = navItems.length ? Math.min(markedIndex, navItems.length - 1) : -1;

  useLayoutEffect(() => {
    setPlace(computePopoverPlace(anchor));
  }, [anchor]);

  // Focus the filter field on open (when dimensions exist).
  useEffect(() => {
    if (hasDimensions) {
      filterRef.current?.focus();
    }
  }, [hasDimensions]);

  // Close on outside click, outside scroll, resize or Escape (matching PhaseChoice).
  useEffect(() => {
    const inside = (node: Node | null) =>
      Boolean(
        node &&
          (popoverRef.current?.contains(node) || (anchor instanceof HTMLElement && anchor.contains(node))),
      );
    function closeOutside(event: PointerEvent) {
      if (!inside(event.target as Node | null)) onClose();
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || isCommandBarInput(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
      returnFocusTo?.focus?.();
    }
    function closeOnScroll(event: Event) {
      if (!(event.target instanceof Node) || !popoverRef.current?.contains(event.target)) onClose();
    }
    document.addEventListener('pointerdown', closeOutside, true);
    document.addEventListener('keydown', closeOnEscape, true);
    window.addEventListener('scroll', closeOnScroll, true);
    window.addEventListener('resize', onClose);
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true);
      document.removeEventListener('keydown', closeOnEscape, true);
      window.removeEventListener('scroll', closeOnScroll, true);
      window.removeEventListener('resize', onClose);
    };
  }, [anchor, onClose, returnFocusTo]);

  function scrollMarkedIntoView(index: number) {
    const item = navItems[index];
    if (!item) return;
    itemRefs.current.get(item.key)?.scrollIntoView({ block: 'nearest' });
  }

  async function toggleTag(tagId: string, clearFilter: boolean) {
    setError('');
    const delta = tagToggleChange(steps, tagId);
    if (clearFilter) setFilter('');
    try {
      await onTag(candidateIds, delta);
    } catch (tagError) {
      setError(tagError instanceof Error ? lowerOutsideQuotes(tagError.message) : 'could not update tags.');
    }
  }

  async function createAndApply(dimensionId: string, tagName: string) {
    if (creating) return;
    const sentFilter = filter;
    setCreating(true);
    setError('');
    try {
      await onCreateAndApplyTag(dimensionId, tagName, candidateIds);
      setFilter((current) => clearIfUnchanged(current, sentFilter));
      filterRef.current?.focus();
    } catch (createError) {
      setError(createError instanceof Error ? lowerOutsideQuotes(createError.message) : 'could not add the tag.');
    } finally {
      setCreating(false);
    }
  }

  function handlePopoverKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    // Keep page shortcuts (a, r, u, t, x, p, arrows) from firing behind the popover.
    event.stopPropagation();
    if (!hasDimensions) return;

    if (event.key === 'ArrowDown' && navItems.length > 0) {
      event.preventDefault();
      const next = (safeMarked + 1) % navItems.length;
      setMarkedIndex(next);
      scrollMarkedIntoView(next);
      return;
    }
    if (event.key === 'ArrowUp' && navItems.length > 0) {
      event.preventDefault();
      const next = (safeMarked - 1 + navItems.length) % navItems.length;
      setMarkedIndex(next);
      scrollMarkedIntoView(next);
      return;
    }
    if (event.key === 'Enter' && event.target !== editSchemeRef.current) {
      const marked = safeMarked >= 0 ? navItems[safeMarked] : undefined;
      if (!marked) return;
      event.preventDefault();
      if (marked.kind === 'tag') {
        void toggleTag(marked.tag.id, true);
        filterRef.current?.focus();
      } else {
        void createAndApply(marked.dimension.id, marked.tagName);
      }
    }
  }

  const label =
    steps.length === 1
      ? (stepNumbers?.get(steps[0].id) ?? candidateNumber(steps[0].detector_index)).name
      : `${steps.length} selected steps`;

  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();

  const popover = (
    <div
      aria-label={`tags for ${label}`}
      className="screen-choice-popover tag-choice-popover"
      onClick={stop}
      onContextMenu={stop}
      onKeyDown={handlePopoverKeyDown}
      onPointerDown={stop}
      ref={popoverRef}
      role="dialog"
      style={place}
    >
      <p className="screen-choice-heading">tags for {label}</p>

      {!hasDimensions ? (
        <div className="tag-choice-empty-box">
          <p className="tag-choice-empty">
            no dimensions yet. each dimension becomes a column in the csv export.
          </p>
          <button
            autoFocus
            className="analysis-pill success tag-choice-setup"
            onClick={() => {
              onClose();
              onOpenScheme();
            }}
            type="button"
          >
            set up the coding scheme
          </button>
        </div>
      ) : (
        <>
          <input
            aria-label="filter tags"
            className="candidate-field tag-choice-filter"
            onChange={(event) => {
              setFilter(event.target.value);
              if (error) setError('');
            }}
            placeholder="filter or add a tag…"
            ref={filterRef}
            type="text"
            value={filter}
          />

          <div className="tag-choice-body">
            {filtered.groups.map(({ dimension, tags }) => (
              <div className="tag-choice-dimension" key={dimension.id}>
                <div className="tag-choice-dim-head">
                  <span className="tag-choice-dim-name">{dimension.name}</span>
                  {!dimension.multiple ? <span className="tag-choice-dim-hint">one tag</span> : null}
                </div>
                {tags.length > 0 ? (
                  <div className="tag-choice-pills">
                    {tags.map((tag) => {
                      const presence = tagPresence(steps, tag.id);
                      const key = `tag:${tag.id}`;
                      const navIndex = navIndexByKey.get(key) ?? -1;
                      const isMarked = navIndex === safeMarked;
                      return (
                        <button
                          aria-pressed={presence === 'all' ? true : presence === 'some' ? 'mixed' : false}
                          className={`tag-choice-pill ${presence === 'all' ? 'is-on' : presence === 'some' ? 'is-mixed' : ''} ${isMarked ? 'is-marked' : ''}`}
                          key={tag.id}
                          onClick={() => {
                            void toggleTag(tag.id, false);
                            filterRef.current?.focus();
                          }}
                          onFocus={() => {
                            if (navIndex >= 0) setMarkedIndex(navIndex);
                          }}
                          onMouseEnter={() => {
                            if (navIndex >= 0) setMarkedIndex(navIndex);
                          }}
                          ref={(node) => {
                            if (node) itemRefs.current.set(key, node);
                            else itemRefs.current.delete(key);
                          }}
                          title={tag.description ?? undefined}
                          type="button"
                        >
                          {tag.name}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <span className="tag-choice-dim-empty">no tags yet</span>
                )}
              </div>
            ))}

            {filtered.addTargets.length > 0 ? (
              <div className="tag-choice-add-list">
                {filtered.addTargets.map(({ dimension, tagName }) => {
                  const key = `add:${dimension.id}`;
                  const navIndex = navIndexByKey.get(key) ?? -1;
                  const isMarked = navIndex === safeMarked;
                  return (
                    <button
                      className={`screen-choice-option tag-choice-add ${isMarked ? 'is-marked' : ''}`}
                      disabled={creating}
                      key={dimension.id}
                      onClick={() => void createAndApply(dimension.id, tagName)}
                      onFocus={() => {
                        if (navIndex >= 0) setMarkedIndex(navIndex);
                      }}
                      onMouseEnter={() => {
                        if (navIndex >= 0) setMarkedIndex(navIndex);
                      }}
                      ref={(node) => {
                        if (node) itemRefs.current.set(key, node);
                        else itemRefs.current.delete(key);
                      }}
                      type="button"
                    >
                      <span>
                        add “{tagName}” to {dimension.name}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : null}

            {filtered.addProblem ? <p className="tag-choice-note">{filtered.addProblem}</p> : null}
          </div>

          {error ? (
            <span className="editable-name-error" role="alert">
              {error}
            </span>
          ) : null}

          <div className="tag-choice-footer">
            <button
              className="screen-choice-option tag-choice-edit-scheme"
              onClick={() => {
                onClose();
                onOpenScheme();
              }}
              ref={editSchemeRef}
              type="button"
            >
              <span>edit coding scheme…</span>
            </button>
          </div>
        </>
      )}
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(popover, document.body) : popover;
}
