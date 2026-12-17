import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { MENUBAR_HEIGHT } from '../../components/AppMenuBar';
import { scrollToGoOn, stepToGoOnFrom } from '../../lib/stepPlace';
import type { CandidateFrame } from '../../types';

interface Place {
  /** Where the window was before the first change. */
  fromY: number;
  /** Where it is now; as long as that stays so, the next change starts from the same place. */
  scrollY: number;
  /** Whether the bar over the steps was stuck: the window was among the steps, the run's header out of sight. */
  amongSteps: boolean;
  /** The step on top of the window then, and how far down it was; none in the gallery. */
  step: { id: string; top: number } | null;
  /** A change is under way, and the steps it leaves are not on the page yet. */
  changing: boolean;
}

const bar = () => document.getElementById('analysis-review-toolbar');
const card = (step: CandidateFrame) => document.getElementById(`candidate-${step.id}`);

/**
 * Keeps the place in the steps while the words looked for change: each change leaves other steps and makes the page
 * longer or shorter, which would throw the window somewhere else, or pull the field away from under the typing.
 * Call the function it returns right before a change; `found` is what changes when the steps on the page do. `run` is
 * every step, `shown` the ones on the page, both in the order of the run.
 */
export function useStepPlace(
  within: RefObject<HTMLElement | null>,
  run: CandidateFrame[],
  shown: CandidateFrame[],
  found: unknown,
  runId: string | undefined,
): () => void {
  const placeRef = useRef<Place | null>(null);
  const roomRef = useRef(false); // the section was given more height than its steps need
  const stepsRef = useRef({ run, shown });
  useLayoutEffect(() => {
    stepsRef.current = { run, shown };
  });
  useEffect(() => {
    placeRef.current = null;
    roomRef.current = false;
  }, [runId]);

  useLayoutEffect(() => {
    const section = within.current?.closest('section');
    if (!(section instanceof HTMLElement)) return;
    const place = placeRef.current;
    if (!place?.changing) {
      if (!found && roomRef.current) {
        section.style.minHeight = '';
        roomRef.current = false;
      }
      return;
    }
    place.changing = false;
    const root = document.documentElement;
    root.style.overflowAnchor = 'none'; // the browser's own scroll anchoring would move the page a second time
    section.style.minHeight = '';
    let goTo = place.fromY;
    const endY = root.scrollHeight - window.innerHeight;
    const toolbar = bar();
    if (place.amongSteps && toolbar) {
      const next = place.step ? stepToGoOnFrom(stepsRef.current.run, stepsRef.current.shown, place.step.id) : null;
      const nextCard = next && card(next);
      if (place.step && nextCard) goTo = nextCard.getBoundingClientRect().top + window.scrollY - place.step.top;
      toolbar.style.position = 'static'; // where it is when it does not stick
      const startY = Math.ceil(toolbar.getBoundingClientRect().top + window.scrollY - MENUBAR_HEIGHT + 1);
      toolbar.style.position = '';
      goTo = scrollToGoOn(goTo, { startY, endY });
    }
    roomRef.current = goTo > endY;
    if (roomRef.current) {
      const top = section.getBoundingClientRect().top + window.scrollY;
      section.style.minHeight = `${Math.ceil(goTo + window.innerHeight - top)}px`;
    }
    if (Math.abs(window.scrollY - goTo) >= 1) window.scrollTo({ top: goTo, behavior: 'instant' });
    place.scrollY = window.scrollY;
    const frame = window.requestAnimationFrame(() => {
      root.style.overflowAnchor = '';
    });
    return () => {
      window.cancelAnimationFrame(frame);
      root.style.overflowAnchor = '';
    };
  }, [found, within]);

  return useCallback(() => {
    const place = placeRef.current;
    if (place && Math.abs(place.scrollY - window.scrollY) < 2) {
      place.changing = true;
      return;
    }
    const box = bar()?.getBoundingClientRect();
    const amongSteps = box !== undefined && box.top < MENUBAR_HEIGHT;
    let step: Place['step'] = null;
    if (amongSteps) {
      for (const candidate of stepsRef.current.shown) {
        const at = card(candidate)?.getBoundingClientRect();
        if (!at || (at.top + at.bottom) / 2 < box.bottom) continue;
        step = { id: candidate.id, top: at.top };
        break;
      }
    }
    placeRef.current = { fromY: window.scrollY, scrollY: window.scrollY, amongSteps, step, changing: true };
  }, []);
}
