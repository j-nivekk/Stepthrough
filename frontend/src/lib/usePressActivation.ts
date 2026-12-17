import { useEffect, useRef, type FocusEvent, type MouseEvent } from 'react';

interface PressActivation {
  onClickCapture: (event: MouseEvent) => void;
  onFocus: (event: FocusEvent) => void;
  onMouseDownCapture: (event: MouseEvent) => void;
}

/**
 * Make a step the active one when something in it takes the focus. With the keyboard that is at once; with the mouse
 * only when the click is complete. An active step shows more of itself, so doing it as the button goes down would move
 * what is under the pointer, and the click would miss it: "+" beside the tags took two clicks that way. Here the same
 * click activates the step and reaches the button.
 */
export function usePressActivation(onActivate: () => void): PressActivation {
  const pressedRef = useRef(false);
  const waitingRef = useRef(false);
  const endPressRef = useRef<(() => void) | null>(null);

  useEffect(() => () => endPressRef.current?.(), []);

  function activateIfWaiting() {
    if (!waitingRef.current) return;
    waitingRef.current = false;
    onActivate();
  }

  return {
    onMouseDownCapture: () => {
      endPressRef.current?.();
      pressedRef.current = true;
      const stopListening = () => {
        pressedRef.current = false;
        endPressRef.current = null;
        for (const type of ['mouseup', 'dragend', 'blur']) window.removeEventListener(type, release, true);
      };
      // The click comes right after the release. A press that ends without one here (text selected in a field, with the
      // pointer let go outside the step) still activates the step.
      const release = (event: Event) => {
        if (event.type === 'blur' && event.target !== window) return;
        stopListening();
        window.setTimeout(activateIfWaiting, 0);
      };
      endPressRef.current = stopListening;
      for (const type of ['mouseup', 'dragend', 'blur']) window.addEventListener(type, release, true);
    },
    onFocus: () => {
      if (pressedRef.current) waitingRef.current = true;
      else onActivate();
    },
    onClickCapture: activateIfWaiting,
  };
}
