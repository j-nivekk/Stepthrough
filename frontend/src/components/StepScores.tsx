import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';

import { stepDetailRows, stepScoreRows } from '../lib/stepScores';
import { isCommandBarInput } from '../lib/utils';
import type { CandidateFrame } from '../types';
import { MENUBAR_HEIGHT } from './AppMenuBar';
import { useStepNumbers, useStepPathway } from './StepNumbers';

const POPOVER_WIDTH = 248;
const FALLBACK_HEIGHT = 240;
const EDGE_MARGIN = 16;
const GAP = 6;

export type StepScoresAnchor = HTMLElement | { x: number; y: number } | null;

export interface StepScoresProps {
  candidate: CandidateFrame;
  stepName: string;
  anchor: StepScoresAnchor;
  returnFocusTo: HTMLElement | null;
  onClose: () => void;
}

function computeScoresPlace(anchor: StepScoresAnchor, measuredHeight: number): CSSProperties {
  const topFloor = MENUBAR_HEIGHT + 8;
  const maxAvailable = Math.max(140, window.innerHeight - topFloor - EDGE_MARGIN);
  const needed = Math.min(measuredHeight, maxAvailable);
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
  const below = window.innerHeight - rect.bottom - GAP - EDGE_MARGIN;
  const above = rect.top - GAP - topFloor;
  if (below >= needed) {
    const top = Math.max(topFloor, rect.bottom + GAP);
    return { left, top, maxHeight: Math.max(140, window.innerHeight - top - EDGE_MARGIN) };
  }
  if (above >= needed) {
    const bottom = Math.max(EDGE_MARGIN, window.innerHeight - rect.top + GAP);
    return { left, bottom, maxHeight: Math.max(140, window.innerHeight - bottom - topFloor) };
  }
  // Neither below nor above fits the measured popover (e.g. a card that fills the window):
  // lie over the anchor, shifted up only as far as needed to keep every row in view.
  const maxTop = Math.max(topFloor, window.innerHeight - needed - EDGE_MARGIN);
  const top = Math.max(topFloor, Math.min(rect.top + GAP, maxTop));
  return { left, top, maxHeight: Math.max(140, window.innerHeight - top - EDGE_MARGIN) };
}

/**
 * Floating popover showing one step's details (status, candidate, screen) and detection scores.
 * Closes on Escape, outside click, scrolling or resizing, and gives focus back when it held it.
 */
export function StepScores({ candidate, stepName, anchor, returnFocusTo, onClose }: StepScoresProps) {
  const [place, setPlace] = useState<CSSProperties>({});
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const skipFocusRestoreRef = useRef(false);
  const called = useStepNumbers()(candidate);
  const { screenOf, showInPathway } = useStepPathway();
  const pathwayScreen = candidate.status === 'accepted' ? screenOf(candidate) : undefined;
  const detailRows = useMemo(
    () => stepDetailRows(candidate, { candidateIndex: called.candidateIndex, screen: pathwayScreen }),
    [candidate, called.candidateIndex, pathwayScreen],
  );
  const scoreRows = useMemo(() => stepScoreRows(candidate), [candidate]);

  useLayoutEffect(() => {
    const el = popoverRef.current;
    const measured = el ? Math.ceil(el.scrollHeight + (el.offsetHeight - el.clientHeight)) : FALLBACK_HEIGHT;
    setPlace(computeScoresPlace(anchor, measured));
  }, [anchor, candidate.id, detailRows.length, scoreRows.length]);

  // Focus the popover while open, and return focus in a layout cleanup (while the node is still in the DOM)
  // unless an outside click or pathway jump is taking focus elsewhere.
  useLayoutEffect(() => {
    const node = popoverRef.current;
    node?.focus({ preventScroll: true });
    return () => {
      if (!skipFocusRestoreRef.current && node && node.contains(document.activeElement)) {
        if (returnFocusTo?.isConnected) returnFocusTo.focus({ preventScroll: true });
      }
    };
  }, [returnFocusTo]);

  useEffect(() => {
    function closeOutside(event: PointerEvent) {
      const target = event.target as Node | null;
      if (!target || !popoverRef.current?.contains(target)) {
        skipFocusRestoreRef.current = true;
        onClose();
      }
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || isCommandBarInput(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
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
  }, [onClose]);

  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();

  const popover = (
    <div
      aria-label={`details of ${stepName}`}
      className="screen-choice-popover step-scores-popover"
      onClick={stop}
      onContextMenu={stop}
      onPointerDown={stop}
      ref={popoverRef}
      role="dialog"
      style={place}
      tabIndex={-1}
    >
      <p className="screen-choice-heading">{stepName}</p>
      <dl className="step-scores-list">
        {detailRows.map((row) => (
          <div className="step-scores-row" key={row.label}>
            <dt className="step-scores-name" title={row.title}>
              {row.label}
            </dt>
            <dd className={`step-scores-value ${row.tone ? `candidate-status-copy ${row.tone}` : ''}`}>
              {row.opensPathway && showInPathway ? (
                <button
                  aria-label={`open screen ${row.value} in pathway`}
                  className="inline-link-button step-details-link"
                  onClick={() => {
                    skipFocusRestoreRef.current = true;
                    onClose();
                    showInPathway(candidate.id);
                  }}
                  title={row.linkTitle ?? row.title}
                  type="button"
                >
                  {row.value}
                </button>
              ) : (
                row.value
              )}
            </dd>
          </div>
        ))}
      </dl>
      <hr className="step-scores-divider" />
      <dl className="step-scores-list">
        {scoreRows.map((row) => (
          <div className="step-scores-row" key={row.label}>
            <dt className="step-scores-name" title={row.title}>
              {row.label}
            </dt>
            <dd className="step-scores-value">{row.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(popover, document.body) : popover;
}
