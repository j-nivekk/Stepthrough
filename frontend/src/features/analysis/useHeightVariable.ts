import { useCallback, useState } from 'react';

/** Keeps the height of an element in a CSS variable on the element around it, for what is laid out below it. */
export function useHeightVariable<T extends HTMLElement>(name: `--${string}`): (node: T | null) => void {
  const [observer] = useState(
    () =>
      new ResizeObserver((entries) => {
        const node = entries[entries.length - 1]?.target;
        if (node instanceof HTMLElement) node.parentElement?.style.setProperty(name, `${node.offsetHeight}px`);
      }),
  );
  return useCallback(
    (node: T | null) => {
      observer.disconnect();
      if (node) observer.observe(node);
    },
    [observer],
  );
}
