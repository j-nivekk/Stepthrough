import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';

import { stepScoreRows } from '../lib/stepScores';
import { isCommandBarInput } from '../lib/utils';
import type { CandidateFrame } from '../types';
import { MENUBAR_HEIGHT } from './AppMenuBar';

const POPOVER_WIDTH = 248;
const POPOVER_ROOM = 340; // the tallest list there is, with every score a step can have
const EDGE_MARGIN = 16;

export type StepScoresAnchor = HTMLElement | { x: number; y: number } | null;

export interface StepScoresProps {
  candidate: CandidateFrame;
  stepName: string;
  anchor: StepScoresAnchor;
  returnFocusTo: HTMLElement | null;
  onClose: () => void;
}

function computeScoresPlace(anchor: StepScoresAnchor): CSSProperties {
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
  if (below < POPOVER_ROOM && above < POPOVER_ROOM) {
    // A card that fills the window leaves no room under or over it: lie over the card, with every score in view.
    const top = Math.max(topFloor, Math.min(rect.top + 6, window.innerHeight - POPOVER_ROOM - EDGE_MARGIN));
    return { left, top, maxHeight: window.innerHeight - top - EDGE_MARGIN };
  }
  if (below >= POPOVER_ROOM || below >= above) {
    const top = Math.max(topFloor, Math.min(rect.bottom + 6, window.innerHeight - 160));
    return { left, top, maxHeight: Math.max(140, window.innerHeight - top - EDGE_MARGIN) };
  }
  const bottom = Math.max(EDGE_MARGIN, Math.min(window.innerHeight - rect.top + 6, window.innerHeight - topFloor - 140));
  return { left, bottom, maxHeight: Math.max(140, window.innerHeight - bottom - topFloor) };
}

/**
 * Floating popover showing one step's detection scores while the researcher looks at them.
 * Closes on Escape, outside click, scrolling or resizing, and gives focus back when it held it.
 */
export function StepScores({ candidate, stepName, anchor, returnFocusTo, onClose }: StepScoresProps) {
  const [place, setPlace] = useState<CSSProperties>({});
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const rows = useMemo(() => stepScoreRows(candidate), [candidate]);

  useLayoutEffect(() => {
    setPlace(computeScoresPlace(anchor));
  }, [anchor]);

  // Focus the popover while open, and return focus when closing if focus is still inside it.
  useEffect(() => {
    popoverRef.current?.focus({ preventScroll: true });
    return () => {
      if (popoverRef.current && popoverRef.current.contains(document.activeElement)) {
        if (returnFocusTo?.isConnected) returnFocusTo.focus({ preventScroll: true });
      }
    };
  }, [returnFocusTo]);

  useEffect(() => {
    function closeOutside(event: PointerEvent) {
      const target = event.target as Node | null;
      if (!target || !popoverRef.current?.contains(target)) onClose();
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || isCommandBarInput(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
      if (returnFocusTo?.isConnected) returnFocusTo.focus({ preventScroll: true });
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
  }, [onClose, returnFocusTo]);

  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();
  const heading = `scores of ${stepName}`;

  const popover = (
    <div
      aria-label={heading}
      className="screen-choice-popover step-scores-popover"
      onClick={stop}
      onContextMenu={stop}
      onPointerDown={stop}
      ref={popoverRef}
      role="dialog"
      style={place}
      tabIndex={-1}
    >
      <p className="screen-choice-heading">{heading}</p>
      <dl className="step-scores-list">
        {rows.map((row) => (
          <div className="step-scores-row" key={row.label}>
            <dt className="step-scores-name" title={row.title}>
              {row.label}
            </dt>
            <dd className={`step-scores-value ${row.tone ? `${row.tone}-text` : ''}`}>{row.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(popover, document.body) : popover;
}
