import { createContext, useContext, type ReactNode } from 'react';
import type { TextFound } from '../lib/textHits';

const TextHitsContext = createContext<TextFound | null>(null);

/** Shares the current text search hits so cards, rows and thumbnails draw marks without re-rendering their shells. */
export function TextHitsProvider({ value, children }: { value: TextFound | null; children: ReactNode }) {
  return <TextHitsContext.Provider value={value}>{children}</TextHitsContext.Provider>;
}

/** Hit boxes laid over a screenshot, scaling with it at any size; nothing when the step has no marked hits. */
export function TextHits({ candidateId, crop = false }: { candidateId: string; crop?: boolean }) {
  const found = useContext(TextHitsContext);
  const hit = found?.steps.get(candidateId);
  if (!hit || !hit.path || !hit.width || !hit.height) return null;
  return (
    <svg
      aria-hidden="true"
      className="text-hits"
      preserveAspectRatio={crop ? 'xMidYMid slice' : 'xMidYMid meet'}
      viewBox={`0 0 ${hit.width} ${hit.height}`}
    >
      <path d={hit.path} />
    </svg>
  );
}

/** How many text hits a step has; nothing when nothing is looked for. */
export function TextHitCount({ candidateId }: { candidateId: string }) {
  const found = useContext(TextHitsContext);
  const hit = found?.steps.get(candidateId);
  if (!hit) return null;
  return (
    <span className="text-hit-count">
      {hit.count} {hit.count === 1 ? 'hit' : 'hits'}
    </span>
  );
}
