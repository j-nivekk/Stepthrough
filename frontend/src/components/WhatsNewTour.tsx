import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** The version whose changes the tour shows: it opens once per browser for each. */
export const WHATS_NEW_VERSION = '1.5.12';
const SEEN_KEY = 'stepthrough.whats-new';

/** Whether to open the tour by itself: for someone who saw the tour of an earlier version, so knew the app before.
 *  Someone new to it finds the tour under about. */
export function whatsNewDue(): boolean {
  try {
    const seen = window.localStorage.getItem(SEEN_KEY);
    return seen !== null && seen !== WHATS_NEW_VERSION;
  } catch {
    return false;
  }
}

export function markWhatsNewSeen(): void {
  try {
    window.localStorage.setItem(SEEN_KEY, WHATS_NEW_VERSION);
  } catch {
    // only a convenience
  }
}

interface Stop {
  title: string;
  text: ReactNode;
  /** What the stop points at, on the pathway; nothing found, the note shows in the middle of the window. */
  find: () => Element[];
  /** Only for someone who can share projects and join them. */
  sharing?: boolean;
}

const all = (selector: string) => [...document.querySelectorAll(selector)];
const one = (selector: string) => all(selector).slice(0, 1);
/** The first of these that shows on the page: the bar over the steps hides some of its controls when it is narrow. */
const first = (...selectors: string[]) => {
  for (const selector of selectors) {
    const found = all(selector).filter((element) => element.getClientRects().length > 0).slice(0, 1);
    if (found.length) return found;
  }
  return [];
};

// 1.5.7 to 1.5.12 came out within days of each other, so few people saw the earlier tours: their stops stay, behind
// those of 1.5.12 (the first two) and 1.5.11 (the three after them). Together they cover what changed since 1.5.1.
const STOPS: Stop[] = [
  {
    title: 'a coding scheme for each run',
    text: (
      <>
        a project can hold several coding schemes, and each run uses one of them. click the scheme&apos;s name above the
        steps to slot another one in: the run&apos;s tags stay with the scheme they were made in, and come back when you
        switch back. <b>new scheme…</b> in the editor starts one empty, as a copy, or from a codebook. every scheme has a
        stripe of its own, drawn from its dimensions and tags.
      </>
    ),
    find: () => first('.scheme-slot-trigger', '.coding-scheme-toolbar-btn', '#analysis-review-toolbar'),
  },
  {
    title: 'stack runs with different schemes',
    text: (
      <>
        a run&apos;s <b>export</b> names the coding scheme it uses, and <code>step_tags.csv</code> has a row for each tag
        on a step, so runs coded with different schemes stack in one table. the codebook in a run&apos;s export submenu
        is that run&apos;s scheme, and a project file keeps every scheme.
      </>
    ),
    find: () => first('.candidate-export-shell', '.review-mode-bar'),
  },
  {
    title: 'work in a project together',
    sharing: true,
    text: (
      <>
        <b>share project…</b>, under <b>projects</b> or in a project&apos;s <b>⋯</b> menu, shows a pairing code and a
        link. whoever has an account on this server joins with it, and works in the project from their own account. a
        small sign with two people marks a shared project. reload the page to see what the others changed.
      </>
    ),
    find: () => first('[data-menubar-projects]', '.app-menubar-left'),
  },
  {
    title: 'new project and import pages',
    text: (
      <>
        the list of projects has a column of its own, with everything to start with beside it, and <b>import</b> and{' '}
        <b>⋯</b> are always in view. the import page lists the videos together, with long names in full and a thin line
        that shows how far each upload is.
      </>
    ),
    find: () => first('.app-menubar-nav', '.app-menubar-left'),
  },
  {
    title: 'see what a run is doing',
    text: (
      <>
        under <b>tasks</b> in the <b>workspace</b>, four small lights beside a run show the work at hand: preparing the
        video, looking for still screens, taking the screenshots and comparing them. amber means that the run waits for
        its turn, and red shows where it failed.
      </>
    ),
    // what is in the column, as the column itself reaches the edge of the window; folded away, the way to it
    find: () => {
      const tasks = all('.analysis-setup:not(.is-folded) #analysis-tasks > *');
      return tasks.length ? tasks : one('.analysis-layout-switch');
    },
  },
  {
    title: 'tags in the pathway',
    text: (
      <>
        step tags now appear under the screens in <b>pathway</b> and in saved svg and png figures. under{' '}
        <b>display</b>, switch between <b>with shorthand</b>, <b>tag only</b> and <b>off</b>, or turn individual
        dimensions off.
      </>
    ),
    find: () => one('.review-mode-switch'),
  },
  {
    title: 'code steps with your own tags',
    text: (
      <>
        give a project a <b>coding scheme</b>, or <b>import codebook</b> from a csv (or <b>download a template</b> to
        start from). a dimension&apos;s <b>shorthand</b> shows before its tags, as in <i>finished yes</i>. click{' '}
        <b>tags</b> or <b>+</b> on a step, or select several and press <code>t</code>.
      </>
    ),
    find: () => first('.coding-scheme-toolbar-btn', '#analysis-review-toolbar'),
  },
  {
    title: 'words marked on the screenshots',
    text: (
      <>
        <b>find text</b> now marks the words it finds straight on the screenshots, with a hit count on each step, and
        stays below the bar while you scroll.
      </>
    ),
    find: () => first('.run-text-field', '.run-text', '#analysis-review-toolbar'),
  },
  {
    title: 'choose what to export',
    text: (
      <>
        <b>export</b> now lets you tick what goes into the zip: codebook, pathway tables, screenshots, text and json.
        your choice is kept, and a dot on the button says that something is left out. <code>columns.csv</code> explains
        every column.
      </>
    ),
    find: () => first('.candidate-export-shell', '.review-mode-bar'),
  },
  {
    title: 'calmer steps',
    text: (
      <>
        a step shows its name, type, notes and tags. point at it for its screen in the pathway, and right-click it for{' '}
        <b>details…</b>, with its status and detection scores.
      </>
    ),
    find: () => first('.candidate-card', '.candidate-row', '.candidate-gallery-inspector', '#analysis-review-toolbar'),
  },
  {
    title: 'one pattern for every command',
    text: (
      <>
        press <code>/</code> for the command bar. commands now read as a verb, an object and which one:{' '}
        <code>/accept 3-7</code>, <code>/export steps accepted</code>, <code>/delete run 2</code>. <code>/set</code>{' '}
        lists every setting, and <code>←</code> <code>→</code> change it in place. the old commands still work.
      </>
    ),
    find: () => first('.app-watermark-shell [aria-label="open command bar"]', '#analysis-review-toolbar'),
  },
  {
    title: 'prune in the pathway',
    text: (
      <>
        open <b>pathway</b> before you review, accept all steps there, and reject the screens you do not need from the
        chart itself. <code>⌘Z</code> (<code>ctrl+Z</code>) takes a change back.
      </>
    ),
    find: () => one('.review-mode-switch'),
  },
  {
    title: 'the workspace stays open',
    text: (
      <>
        click from video to video and run to run: the workspace only tucks away once you scroll into the steps. pull up at
        the top of the page to bring it back. under <b>parameters</b>, you can now move and resize ignore areas.
      </>
    ),
    find: () => one('.analysis-layout-switch'),
  },
  {
    title: 'menus at the top',
    text: (
      <>
        <b>stepthrough</b> has the theme, settings and guides, <b>projects</b> opens or imports one, and{' '}
        <b>analysis</b> switches videos and runs. right-click a project, run or step for a menu of its own.
      </>
    ),
    find: () => one('.app-menubar-left'),
  },
  {
    title: 'dark mode',
    text: (
      <>
        stepthrough follows the light or dark setting of your system, or the one you choose under <b>settings</b>. pathway
        figures stay white, ready for publication. this tour stays under <b>about</b>.
      </>
    ),
    find: () => one('.app-watermark-shell'),
  },
];

/** Where the stops are, for when they are not on the page. */
const WHERE = 'open the steps of a finished run to see it in place.';

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

function stillPreferred(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/** Where the elements are in the window, together; null when none of them is on the page. */
function around(elements: Element[]): Rect | null {
  const rects = elements.map((element) => element.getBoundingClientRect()).filter((rect) => rect.width > 0 && rect.height > 0);
  if (!rects.length) return null;
  const left = Math.min(...rects.map((rect) => rect.left));
  const top = Math.min(...rects.map((rect) => rect.top));
  const right = Math.max(...rects.map((rect) => rect.right));
  const bottom = Math.max(...rects.map((rect) => rect.bottom));
  return { left, top, width: right - left, height: bottom - top };
}

/**
 * What changed, shown in place: each stop lights up one control, with the rest of the page dimmed, and says what it
 * does now. Next, back and skip (or the arrow keys and Escape); the page cannot be used meanwhile. Opened by itself
 * once per browser for each version, where the changes are (for 1.5.12 the steps of a finished run: AnalysisScreen),
 * and from about at any time. Without them on the page, the notes are shown in the middle of the window, with a word
 * to open them. Without `canShare` (a server without logins, a shared or visitor account), it leaves sharing out.
 */
export function WhatsNewTour({ canShare, onClose }: { canShare: boolean; onClose: () => void }) {
  const [stops] = useState(() => STOPS.filter((entry) => canShare || !entry.sharing));
  const [index, setIndex] = useState(0);
  const [spot, setSpot] = useState<Rect | null>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const noteRef = useRef<HTMLDivElement | null>(null);
  const nextRef = useRef<HTMLButtonElement | null>(null);
  const stop = stops[index];
  const last = index === stops.length - 1;

  const close = useCallback(() => {
    markWhatsNewSeen();
    onClose();
  }, [onClose]);

  // Each stop brings what it points at into view (skipping scroll when already clearly visible, e.g. sticky bars),
  // then follows it as the page scrolls or the window changes.
  useEffect(() => {
    const show = (smooth: boolean) => {
      const first = stop.find()[0];
      if (!first) return;
      const rect = first.getBoundingClientRect();
      const visible = rect.top >= 16 && rect.bottom <= window.innerHeight - 16;
      if (!visible) {
        first.scrollIntoView({ block: 'center', inline: 'nearest', behavior: smooth && !stillPreferred() ? 'smooth' : 'auto' });
      }
    };
    show(true);
    const measure = () => setSpot(around(stop.find()));
    measure();
    const later = window.setTimeout(measure, 350); // once a smooth scroll has arrived
    // The page may scroll by itself as the tour opens (to a run just opened): then it is shown again.
    const settled = window.setTimeout(() => {
      show(false);
      measure();
    }, 900);
    window.addEventListener('scroll', measure, true);
    window.addEventListener('resize', measure);
    return () => {
      window.clearTimeout(later);
      window.clearTimeout(settled);
      window.removeEventListener('scroll', measure, true);
      window.removeEventListener('resize', measure);
    };
  }, [stop]);

  // The note goes below what is lit up, or above it, or beside it, inside the window; in the middle without one.
  useLayoutEffect(() => {
    const note = noteRef.current?.getBoundingClientRect();
    if (!note) return;
    const width = note.width;
    const height = note.height;
    if (!spot) {
      setPlace({ left: (window.innerWidth - width) / 2, top: (window.innerHeight - height) / 2 });
      return;
    }
    const gap = 14;
    const clampX = (x: number) => Math.max(8, Math.min(x, window.innerWidth - width - 8));
    const clampY = (y: number) => Math.max(8, Math.min(y, window.innerHeight - height - 8));
    if (spot.top + spot.height + gap + height < window.innerHeight - 8) {
      setPlace({ left: clampX(spot.left), top: spot.top + spot.height + gap });
    } else if (spot.top - gap - height > 8) {
      setPlace({ left: clampX(spot.left), top: spot.top - gap - height });
    } else {
      const right = spot.left + spot.width + gap;
      setPlace({ left: right + width < window.innerWidth - 8 ? right : clampX(spot.left - gap - width), top: clampY(spot.top) });
    }
  }, [spot, index]);

  useEffect(() => {
    nextRef.current?.focus();
  }, [index]);

  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        close();
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (last) close();
        else setIndex((current) => current + 1);
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        event.stopImmediatePropagation();
        setIndex((current) => Math.max(0, current - 1));
      } else if (event.key === 'Tab') {
        // the focus stays in the note
        const controls = [...(noteRef.current?.querySelectorAll<HTMLElement>('button') ?? [])];
        const at = controls.indexOf(document.activeElement as HTMLElement);
        event.preventDefault();
        controls[(at + (event.shiftKey ? -1 : 1) + controls.length) % controls.length]?.focus();
      } else {
        // the page's own keys (the review board's a, r, u, the pathway's P) wait until the tour is over
        event.stopImmediatePropagation();
      }
    }
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [close, last]);

  const pad = 6;
  return createPortal(
    <div aria-label={`what's new in ${WHATS_NEW_VERSION}`} aria-modal="true" className="whats-new" role="dialog">
      {spot ? (
        <div
          aria-hidden="true"
          className="whats-new-spot"
          style={{ left: spot.left - pad, top: spot.top - pad, width: spot.width + 2 * pad, height: spot.height + 2 * pad }}
        />
      ) : (
        <div aria-hidden="true" className="whats-new-dim" />
      )}
      <div
        className="whats-new-note"
        key={index}
        ref={noteRef}
        style={place ? { left: place.left, top: place.top } : { visibility: 'hidden' }}
      >
        <span className="whats-new-kicker">
          what's new in {WHATS_NEW_VERSION}, {index + 1} of {stops.length}
        </span>
        <p className="whats-new-title">{stop.title}</p>
        <p className="whats-new-text">{stop.text}</p>
        {!spot ? <p className="whats-new-hint">{WHERE}</p> : null}
        <div className="whats-new-actions">
          <button className="analysis-task-link subtle" onClick={close} type="button">
            skip
          </button>
          <span className="whats-new-spacer" />
          {index > 0 ? (
            <button className="pathway-tool" onClick={() => setIndex(index - 1)} type="button">
              back
            </button>
          ) : null}
          <button className="analysis-pill success" onClick={() => (last ? close() : setIndex(index + 1))} ref={nextRef} type="button">
            {last ? 'done' : 'next'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
