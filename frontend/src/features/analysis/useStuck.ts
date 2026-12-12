import { useCallback, useEffect, useState } from 'react';

/**
 * Whether an element with `position: sticky; top: (topOffset - 1)px` is stuck below the top edge (or pinned menu bar).
 * Stuck, one pixel of it crosses `topOffset`, which an IntersectionObserver notices without listening to every scroll.
 */
export function useStuck<T extends HTMLElement>(topOffset = 0): [(node: T | null) => void, boolean] {
  const [stuck, setStuck] = useState(false);
  const [observer] = useState(() =>
    typeof IntersectionObserver === 'undefined'
      ? null
      : new IntersectionObserver(
          (entries) => {
            const entry = entries[entries.length - 1];
            if (entry) setStuck(entry.intersectionRatio < 1 && entry.boundingClientRect.top < topOffset);
          },
          { threshold: [1], rootMargin: topOffset ? `-${topOffset}px 0px 0px 0px` : '0px' },
        ),
  );
  const ref = useCallback(
    (node: T | null) => {
      observer?.disconnect();
      if (node) observer?.observe(node);
      else setStuck(false);
    },
    [observer],
  );
  useEffect(() => () => observer?.disconnect(), [observer]);
  return [ref, stuck];
}
