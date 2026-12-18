import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';

import { frontFace, reelDuration, reelShape, reelTurn } from '../lib/schemeReel';
import type { CodingSchemeSummary } from '../types';
import { SchemeStripe } from './SchemeStripe';

export interface SchemeReelProps {
  /** The project's schemes, in the order of the list. */
  schemes: CodingSchemeSummary[];
  /** The scheme to show at the front; the drum turns to it when it changes. */
  schemeId: string | null;
}

const prefersReducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/**
 * The slot on the run page as an opening onto a drum, which carries every scheme of the project round its face in
 * the order of the list. At rest only the scheme at the front shows. The schemes either side show while the slot is
 * pointed at or its menu is open (the styles see to that), and while the drum turns to another scheme, the short way
 * round, settling with a little give. A new list (a scheme added, moved or deleted) sets the drum afresh, unturned.
 */
export function SchemeReel({ schemes, schemeId }: SchemeReelProps) {
  const shape = useMemo(() => reelShape(schemes.length), [schemes.length]);
  const order = schemes.map((item) => item.id).join(' ');
  const index = schemes.findIndex((item) => item.id === schemeId);
  const [angle, setAngle] = useState(() => Math.max(index, 0) * shape.step);
  const [duration, setDuration] = useState(0);
  const [turning, setTurning] = useState(false);
  const orderRef = useRef(order);

  useLayoutEffect(() => {
    if (index < 0) return;
    if (orderRef.current !== order) {
      orderRef.current = order;
      setDuration(0);
      setTurning(false);
      setAngle(index * shape.step);
      return;
    }
    const next = reelTurn(angle, index, shape);
    if (next === angle) return;
    setDuration(reelDuration(angle, next, shape));
    setAngle(next);
    if (!prefersReducedMotion()) setTurning(true);
    // `angle` is left out on purpose: the drum turns when the scheme or the list changes, not when it has turned
  }, [index, order, shape]);

  // The schemes either side fade again once the drum has settled.
  useEffect(() => {
    if (!turning) return;
    const timer = window.setTimeout(() => setTurning(false), duration + 120);
    return () => window.clearTimeout(timer);
  }, [angle, duration, turning]);

  const front = frontFace(angle, shape);
  const drumStyle = {
    transform: `translateZ(${(-shape.radius).toFixed(2)}px) rotateX(${angle}deg)`,
    '--reel-turn': `${duration}ms`,
  } as CSSProperties;

  return (
    <span className={`scheme-slot${turning ? ' is-turning' : ''}`}>
      <span className="scheme-reel" style={{ perspective: `${(shape.radius * 6).toFixed(1)}px` }}>
        <span className="scheme-reel-drum" style={drumStyle}>
          {Array.from({ length: shape.faces }, (_, face) => {
            const item = schemes[face % shape.count];
            return (
              <span
                className={`scheme-reel-face${face === front ? ' is-front' : ''}`}
                key={face}
                style={{ transform: `rotateX(${-face * shape.step}deg) translateZ(${shape.radius.toFixed(2)}px)` }}
              >
                {item ? (
                  <SchemeStripe height={6} names={item.dimension_names} tagCounts={item.tag_counts} width={26} />
                ) : null}
              </span>
            );
          })}
        </span>
      </span>
      <span aria-hidden="true" className="scheme-reel-shade" />
    </span>
  );
}
