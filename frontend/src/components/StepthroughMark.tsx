import { useEffect, useRef, useState } from 'react';

const BOOT =
  'M4.5 0 H12.5 Q17 0 17 4.5 V18.5 Q17 23 21.5 24 L29 25.8 Q38 28.3 38 35 V36.5 Q38 40 34.5 40 H20 C18.4 40 17.9 37.2 15.8 37.2 H12.6 C10.5 37.2 10 40 8.4 40 H3 Q0 40 0 37 V4.5 Q0 0 4.5 0 Z';

/** Stepthrough's logo, a green boot lifted over a black one, as in public/favicon.svg. Drawn in the page rather than
 *  loaded from there, so that the black boot turns light with the app's theme and not with the system's.
 *  Pointing at the navigator it is in makes it take a few steps on the spot, always to the end: stopping halfway,
 *  when the pointer leaves, would make the boots jump. */
export function StepthroughMark({ className }: { className?: string }) {
  const markRef = useRef<SVGSVGElement>(null);
  const [stepping, setStepping] = useState(false);

  useEffect(() => {
    const host = markRef.current?.closest('.app-menubar-brand, .stage-pill') ?? markRef.current;
    const step = () => setStepping(true);
    host?.addEventListener('pointerenter', step);
    return () => host?.removeEventListener('pointerenter', step);
  }, []);

  return (
    <svg
      aria-hidden="true"
      className={`stepthrough-mark${stepping ? ' is-stepping' : ''}${className ? ` ${className}` : ''}`}
      onAnimationEnd={() => setStepping(false)}
      ref={markRef}
      viewBox="4 4 56 56"
    >
      {/* mirrored: the toes point left. Each boot's own place is on its group, as the steps replace its transform. */}
      <g transform="translate(4.32 4) scale(0.8872) translate(64 0) scale(-1 1)">
        <g transform="translate(4 22)">
          <path className="stepthrough-mark-back" d={BOOT} />
        </g>
        <g transform="translate(24 4) rotate(-12 20 40)">
          <path className="stepthrough-mark-front" d={BOOT} />
        </g>
      </g>
    </svg>
  );
}
