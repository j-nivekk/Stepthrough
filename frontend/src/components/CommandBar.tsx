// The command bar: a slash, outside a text field, opens a line at the bottom of the window to type a command in
// (lib/commands.ts lists them). What is typed is completed as it goes: the commands, then what the command takes.
// Enter runs it, Esc closes the bar; up in an empty bar goes back through earlier commands. Overwriting bulk
// commands ask for a quick inline confirmation (Enter or y to confirm, Esc or n to cancel).

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';

import {
  COMMANDS,
  CONTEXT_GROUP_ORDER,
  GROUP_PLACE,
  KEYS,
  argProblem,
  argSignature,
  barState,
  choicesOf,
  findCommand,
  isStepShorthand,
  matchChoice,
  parseLine,
  type CommandGroup,
  type CommandHandler,
  type CommandPreview,
  type CommandSpec,
  type Suggestion,
} from '../lib/commands';
import {
  DRAG_START_THRESHOLD_PX,
  clampFloatingPosition,
  isInDockSnapZone,
  loadCommandBarPlacement,
  saveCommandBarPlacement,
  shouldUndockFromDrag,
  undockFloatingOrigin,
  type CommandBarPlacement,
} from '../lib/commandBarLayout';
import { useCommandLookup, useCommands } from '../lib/commandRegistry';
import { MENUBAR_HEIGHT } from './AppMenuBar';

const HISTORY_KEY = 'stepthrough.command-history.v1';
const HISTORY_LENGTH = 50;
/** Dispatched by the watermark's quiet "/" keycap so mouse users can open the bar too. */
export const OPEN_COMMAND_BAR_EVENT = 'stepthrough:open-command-bar';
/** How long what a command did stays on screen. */
const SAID_MS = 2600;

const GROUP_TITLE: Record<CommandGroup, string> = {
  everywhere: 'everywhere',
  analysis: 'videos and tasks',
  parameters: 'parameters',
  playback: 'the video',
  steps: 'the steps',
  pathway: 'the pathway',
};

function readHistory(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch {
    return [];
  }
}

function keepInHistory(line: string) {
  try {
    const history = [line, ...readHistory().filter((entry) => entry !== line)].slice(0, HISTORY_LENGTH);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
  } catch {
    // a private window: no history, the bar works the same
  }
}

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || Boolean(target.closest('input, textarea, select, [role="textbox"]'));
}

type Panel = 'help' | 'keys' | null;

interface PendingConfirm {
  line: string;
  taken: string;
  spec: CommandSpec;
  handler: CommandHandler;
  prompt: string;
}

export function CommandBar() {
  const lookup = useCommandLookup();
  const [open, setOpen] = useState(false);
  const [line, setLine] = useState('/');
  const [highlight, setHighlight] = useState(-1);
  const [panel, setPanel] = useState<Panel>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ text: string; key: number } | null>(null);
  const [historyAt, setHistoryAt] = useState(-1);
  const [placement, setPlacement] = useState<CommandBarPlacement>(() => loadCommandBarPlacement());
  const [dragging, setDragging] = useState(false);
  const [dockPullOffset, setDockPullOffset] = useState(0);
  const [snapPreview, setSnapPreview] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const running = useRef(false);
  const session = useRef(0);
  const draggingRef = useRef(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const placementRef = useRef(placement);
  placementRef.current = placement;
  const listId = useId();

  useEffect(() => () => dragCleanupRef.current?.(), []);

  const updatePlacement = useCallback((next: CommandBarPlacement, persist = true) => {
    placementRef.current = next;
    setPlacement(next);
    if (persist) saveCommandBarPlacement(next);
  }, []);

  // /help and /keys are the bar's own
  useCommands({ help: { run: () => undefined }, keys: { run: () => undefined } });

  const close = useCallback(() => {
    dragCleanupRef.current?.();
    session.current += 1;
    setOpen(false);
    setPanel(null);
    setProblem(null);
    setPendingConfirm(null);
    setHighlight(-1);
    setHistoryAt(-1);
    const back = returnFocusRef.current;
    returnFocusRef.current = null;
    if (back && back.isConnected && back !== document.body) back.focus({ preventScroll: true });
  }, []);

  // a slash outside a text field opens the bar (not over a dialog that holds the page)
  useEffect(() => {
    function openBar() {
      if (open || document.querySelector('[aria-modal="true"], dialog[open]')) return;
      returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setLine('/');
      setPanel(null);
      setProblem(null);
      setPendingConfirm(null);
      setHighlight(-1);
      setHistoryAt(-1);
      setOpen(true);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (open || event.defaultPrevented || event.isComposing || event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
      if (isTyping(event.target) || document.querySelector('[aria-modal="true"], dialog[open]')) return;
      if (event.target instanceof Element && event.target.closest('[role="menu"]')) return;
      event.preventDefault();
      openBar();
    }
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener(OPEN_COMMAND_BAR_EVENT, openBar);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener(OPEN_COMMAND_BAR_EVENT, openBar);
    };
  }, [open]);

  useEffect(() => {
    if (open) inputRef.current?.focus({ preventScroll: true });
  }, [open]);

  // a click elsewhere closes it
  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (draggingRef.current) return;
      if (event.target instanceof Element && event.target.closest('[aria-modal="true"], dialog[open]')) return;
      if (barRef.current && !barRef.current.contains(event.target as Node)) close();
    }
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [open, close]);

  // Keep a floating palette strictly below the menu bar and inside the viewport as its height or window changes.
  const clampFloatingIntoView = useCallback(() => {
    if (draggingRef.current) return;
    const current = placementRef.current;
    const el = barRef.current;
    if (current.mode !== 'floating' || !el) return;
    const rect = el.getBoundingClientRect();
    const clamped = clampFloatingPosition(
      { x: current.x, y: current.y },
      { width: rect.width, height: rect.height },
      { width: window.innerWidth, height: window.innerHeight },
      MENUBAR_HEIGHT,
    );
    if (clamped.x !== current.x || clamped.y !== current.y) {
      updatePlacement({ mode: 'floating', x: clamped.x, y: clamped.y }, false);
    }
  }, [updatePlacement]);

  useEffect(() => {
    if (!open || placement.mode !== 'floating') return;
    window.addEventListener('resize', clampFloatingIntoView);
    return () => window.removeEventListener('resize', clampFloatingIntoView);
  }, [open, placement.mode, clampFloatingIntoView]);

  /** Hidden drag affordance: pull upward from the bottom dock to detach into a floating palette,
   *  and drag back into the lower viewport band (or double-click the grip) to snap back to the bottom dock. */
  function startDrag(event: ReactPointerEvent<HTMLElement>, fromTopGrip: boolean) {
    if (event.button !== 0) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!fromTopGrip && target?.closest('input, button, a, [role="option"]')) return;
    const el = barRef.current;
    if (!el) return;

    const startX = event.clientX;
    const startY = event.clientY;
    const startRect = el.getBoundingClientRect();
    let mode = placementRef.current.mode;
    let active = false;
    let offsetX = startX - startRect.left;
    let offsetY = startY - startRect.top;
    let cardWidth = startRect.width;
    let cardHeight = startRect.height;
    let willSnap = false;
    let latestPos: { x: number; y: number } | null =
      placementRef.current.mode === 'floating' ? { x: placementRef.current.x, y: placementRef.current.y } : null;

    const onMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      if (!active) {
        if (Math.hypot(dx, dy) < DRAG_START_THRESHOLD_PX) return;
        active = true;
        draggingRef.current = true;
        setDragging(true);
      }
      moveEvent.preventDefault();

      if (mode === 'dock') {
        const pullUp = Math.max(0, startY - moveEvent.clientY);
        if (shouldUndockFromDrag(startY, moveEvent.clientY, window.innerHeight)) {
          mode = 'floating';
          setDockPullOffset(0);
          const floatingWidth = Math.min(680, window.innerWidth - 24);
          const origin = undockFloatingOrigin({
            pointerX: moveEvent.clientX,
            pointerY: moveEvent.clientY,
            dockRect: { left: startRect.left, width: startRect.width, top: startRect.top },
            floatingWidth,
            fromTopGrip,
            topGripOffsetY: Math.min(20, Math.max(6, startY - startRect.top)),
          });
          cardWidth = floatingWidth;
          const clamped = clampFloatingPosition(
            origin,
            { width: cardWidth, height: cardHeight },
            { width: window.innerWidth, height: window.innerHeight },
            MENUBAR_HEIGHT,
          );
          offsetX = moveEvent.clientX - clamped.x;
          offsetY = moveEvent.clientY - clamped.y;
          latestPos = clamped;
          willSnap = false;
          setSnapPreview(false);
          updatePlacement({ mode: 'floating', x: clamped.x, y: clamped.y }, false);
        } else {
          // Subtle physical lift while tugging upward before detaching from the bottom dock.
          setDockPullOffset(Math.min(14, Math.round(pullUp * 0.45)));
        }
        return;
      }

      const liveRect = barRef.current?.getBoundingClientRect();
      if (liveRect) {
        cardWidth = liveRect.width;
        cardHeight = liveRect.height;
      }
      const next = clampFloatingPosition(
        { x: moveEvent.clientX - offsetX, y: moveEvent.clientY - offsetY },
        { width: cardWidth, height: cardHeight },
        { width: window.innerWidth, height: window.innerHeight },
        MENUBAR_HEIGHT,
      );
      latestPos = next;
      const inSnap = isInDockSnapZone(moveEvent.clientY, next.y + cardHeight, window.innerHeight);
      if (inSnap !== willSnap) {
        willSnap = inSnap;
        setSnapPreview(inSnap);
      }
      updatePlacement({ mode: 'floating', x: next.x, y: next.y }, false);
    };

    const onEnd = () => {
      cleanup();
      if (!active) return;
      if (mode === 'floating') {
        if (willSnap) {
          updatePlacement({ mode: 'dock' }, true);
        } else if (latestPos) {
          updatePlacement({ mode: 'floating', x: latestPos.x, y: latestPos.y }, true);
        }
      }
      inputRef.current?.focus({ preventScroll: true });
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null;
      if (draggingRef.current) {
        draggingRef.current = false;
        setDragging(false);
      }
      setDockPullOffset(0);
      setSnapPreview(false);
    };

    dragCleanupRef.current?.();
    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
  }

  useEffect(() => {
    if (!said) return;
    const timer = window.setTimeout(() => setSaid(null), SAID_MS);
    return () => window.clearTimeout(timer);
  }, [said]);

  const state = open ? barState(line, lookup) : null;
  const { arg } = parseLine(line);
  const items = state?.items ?? [];
  const available =
    open && panel === 'help'
      ? CONTEXT_GROUP_ORDER.flatMap((group) => COMMANDS.filter((command) => command.group === group && lookup(command.name)))
      : [];
  const optionCount = panel === 'help' ? available.length : panel === 'keys' ? 0 : items.length;
  const optionId = highlight >= 0 && highlight < optionCount ? `${listId}-${highlight}` : undefined;
  const historyLength = historyAt >= 0 ? readHistory().length : 0;

  useEffect(() => {
    if (optionId) document.getElementById(optionId)?.scrollIntoView({ block: 'nearest' });
  }, [optionId]);

  function say(text: string) {
    setSaid({ text, key: Date.now() });
  }

  async function execute(spec: CommandSpec, handler: CommandHandler, taken: string, text: string) {
    if (running.current) return;
    const opened = session.current;
    running.current = true;
    setBusy(true);
    try {
      const outcome = await handler.run(taken);
      if (outcome && typeof outcome === 'object') {
        if (opened === session.current) setProblem(outcome.problem);
        else say(outcome.problem);
        return;
      }
      // Keep shortcuts and settings in history without storing annotation text or OCR queries.
      if (spec.arg?.kind !== 'text') keepInHistory(text.trim());
      if (opened === session.current) close();
      if (typeof outcome === 'string' && outcome) say(outcome);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'that did not work';
      if (opened === session.current) setProblem(message);
      else say(message);
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  async function run(text: string) {
    if (running.current) return;
    const { name, arg: rawArg } = parseLine(text);
    const spec = findCommand(name);
    if (!name) return;
    if (!spec) {
      setProblem(`there is no /${name}`);
      return;
    }
    const handler = lookup(spec.name);
    if (!handler) {
      setProblem(`/${spec.name} works ${GROUP_PLACE[spec.group]}`);
      return;
    }
    // a step/screen/candidate token alone is a jump: /30, /13a, /s5, /c14
    const shorthand = isStepShorthand(name) && spec.name === 'step';
    if (shorthand && rawArg) {
      setProblem(`/${name} takes nothing after it`);
      return;
    }
    const value = shorthand ? name : rawArg;
    const choices = choicesOf(spec, handler).map((choice) => choice.value);
    const taken = spec.arg?.kind === 'choice' || spec.arg?.kind === 'steps' ? matchChoice(value, choices) ?? value : value;
    const wrong = argProblem(spec, value, choices) ?? handler.check?.(taken) ?? null;
    if (wrong) {
      setProblem(wrong);
      return;
    }
    if (spec.name === 'help' || spec.name === 'keys') {
      setPanel(spec.name);
      setLine('/');
      setProblem(null);
      setPendingConfirm(null);
      setHighlight(-1);
      keepInHistory(`/${spec.name}`);
      return;
    }
    const confirmPrompt = handler.confirm?.(taken) ?? null;
    if (confirmPrompt) {
      setPendingConfirm({ line: text, taken, spec, handler, prompt: confirmPrompt });
      setProblem(null);
      return;
    }
    await execute(spec, handler, taken, text);
  }

  function confirmPending() {
    if (!pendingConfirm || running.current) return;
    const next = pendingConfirm;
    setPendingConfirm(null);
    void execute(next.spec, next.handler, next.taken, next.line);
  }

  function cancelPending() {
    setPendingConfirm(null);
    inputRef.current?.focus({ preventScroll: true });
  }

  function take(index: number): string | null {
    if (panel === 'help') {
      const command = available[index];
      return command ? `/${command.name}${command.arg ? ' ' : ''}` : null;
    }
    const item = items[index];
    return item && !item.elsewhere ? item.line : null;
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    if (pendingConfirm) {
      if (event.key === 'Enter' || event.key === 'y' || event.key === 'Y') {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) confirmPending();
        return;
      }
      if (event.key === 'Escape' || event.key === 'n' || event.key === 'N') {
        event.preventDefault();
        event.stopPropagation();
        cancelPending();
        return;
      }
      setPendingConfirm(null);
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      const chosen = highlight >= 0 ? take(highlight) : null;
      const first = take(0);
      const current = state?.mode === 'argument' && !arg && state.spec ? lookup(state.spec.name)?.current?.() : null;
      if (chosen) {
        setLine(chosen);
      } else if (state?.ghost) {
        const spec = state.mode === 'commands' ? findCommand(parseLine(line + state.ghost).name) : null;
        setLine(line + state.ghost + (spec?.arg ? ' ' : ''));
      } else if (current) {
        setLine(line.replace(/\s*$/, ' ') + current);
      } else if (first) {
        setLine(first);
      }
      setHighlight(-1);
      setPanel(null);
      setProblem(null);
      return;
    }
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const up = event.key === 'ArrowUp';
      // up in an empty bar (or while going through it) is the history
      if ((!panel && line === '/' && highlight < 0 && up) || historyAt >= 0) {
        const history = readHistory();
        const next = up ? Math.min(history.length - 1, historyAt + 1) : historyAt - 1;
        if (next < 0) {
          setHistoryAt(-1);
          setLine('/');
        } else if (history[next]) {
          setHistoryAt(next);
          setLine(history[next]);
        }
        setProblem(null);
        return;
      }
      if (!optionCount) return;
      setHighlight((current) =>
        up ? (current <= 0 ? optionCount - 1 : current - 1) : current >= optionCount - 1 ? 0 : current + 1,
      );
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (event.repeat) return;
      // Only an explicit choice can resolve ambiguous arguments.
      const { name, named } = parseLine(line);
      const command = findCommand(name);
      const chosen = highlight >= 0 ? take(highlight) : null;
      if (chosen && chosen.trim() !== line.trim()) {
        choose(chosen, state?.mode === 'commands' || panel === 'help');
        return;
      }
      // Complete an unfinished name before running it, so a prefix like /exp cannot download a project.
      if (name && !command && state?.mode === 'commands' && items[0] && !items[0].elsewhere) {
        setLine(items[0].line);
        setHighlight(-1);
        setProblem(null);
        return;
      }
      if (command?.arg && !command.arg.optional && !named && state?.mode === 'commands' && lookup(command.name)) {
        setLine(line + ' ');
        setHighlight(-1);
        setProblem(null);
        return;
      }
      void run(line);
    }
  }

  /** Take a suggestion: any command with an argument enters argument mode; zero-arg commands and argument choices run. */
  function choose(chosen: string, isCommand: boolean) {
    const spec = findCommand(parseLine(chosen).name);
    setHighlight(-1);
    setPanel(null);
    setPendingConfirm(null);
    if (isCommand && spec?.arg) {
      setLine(chosen);
      inputRef.current?.focus();
      return;
    }
    void run(chosen);
  }

  const { name: typedName } = parseLine(line);
  const placeholder =
    state?.mode === 'argument' && state.spec?.arg && !arg && !isStepShorthand(typedName)
      ? `‹${state.spec.arg.label}›`
      : '';
  const status = problem ?? state?.problem ?? null;
  const showProblem = Boolean(problem) || (Boolean(state?.problem) && (arg.length > 0 || state?.mode === 'commands') && line.trim() !== '/');

  // Live thumbnail preview: updates as you type targets or arrow through argument choices / commands.
  const activePreview: CommandPreview | null = (() => {
    if (!state || panel) return null;
    if (highlight >= 0 && items[highlight] && !items[highlight].elsewhere) {
      if (state.mode === 'argument' && state.spec) {
        const fromChoice = lookup(state.spec.name)?.preview?.(items[highlight].label);
        if (fromChoice) return fromChoice;
      } else if (state.mode === 'commands') {
        const chosenSpec = findCommand(parseLine(items[highlight].line).name);
        const fromCmd = chosenSpec ? lookup(chosenSpec.name)?.preview?.('') : null;
        if (fromCmd) return fromCmd;
      }
    }
    return state.preview;
  })();

  const groupedBrowse =
    !panel && state?.mode === 'commands' && line === '/' && items.length
      ? CONTEXT_GROUP_ORDER.map((group) => ({
          group,
          entries: items.map((item, index) => ({ item, index })).filter(({ item }) => item.group === group),
        })).filter(({ entries }) => entries.length > 0)
      : null;

  const isFloating = placement.mode === 'floating';
  const hasList = Boolean(panel === 'help' || panel === 'keys' || groupedBrowse || items.length);
  const isSinglePreview = Boolean(activePreview && activePreview.items.length === 1 && activePreview.total === 1);
  const useSidePreviewRail = isFloating && hasList && isSinglePreview;

  useLayoutEffect(() => {
    if (!open || !isFloating || dragging) return;
    clampFloatingIntoView();
  }, [open, isFloating, dragging, panel, line, items.length, Boolean(activePreview), Boolean(pendingConfirm), clampFloatingIntoView]);

  const listSection =
    panel === 'help' ? (
      <div className="command-bar-list" id={listId} role="listbox">
        {CONTEXT_GROUP_ORDER.map((group) => {
          const here = available.filter((command) => command.group === group);
          if (!here.length) return null;
          return (
            <div aria-label={GROUP_TITLE[group]} className="command-bar-group" key={group} role="group">
              <p className="command-bar-group-title">{GROUP_TITLE[group]}</p>
              {here.map((command) => {
                const index = available.indexOf(command);
                return (
                  <CommandItem
                    active={index === highlight}
                    command={command}
                    id={`${listId}-${index}`}
                    key={command.name}
                    onChoose={() => choose(`/${command.name}${command.arg ? ' ' : ''}`, true)}
                  />
                );
              })}
            </div>
          );
        })}
      </div>
    ) : panel === 'keys' ? (
      <div className="command-bar-list" id={listId}>
        {KEYS.map(([keys, does]) => (
          <div className="command-bar-item" key={keys}>
            <span className="command-bar-label">{keys}</span>
            <span className="command-bar-note">{does}</span>
          </div>
        ))}
      </div>
    ) : groupedBrowse ? (
      <div className="command-bar-list" id={listId} role="listbox">
        {groupedBrowse.map(({ group, entries }) => (
          <div aria-label={GROUP_TITLE[group]} className="command-bar-group" key={group} role="group">
            <p className="command-bar-group-title">{GROUP_TITLE[group]}</p>
            {entries.map(({ item, index }) => (
              <SuggestionRow
                active={index === highlight}
                id={`${listId}-${index}`}
                item={item}
                key={item.line + item.label}
                onChoose={() => choose(item.line, true)}
              />
            ))}
          </div>
        ))}
      </div>
    ) : items.length ? (
      <div className="command-bar-list" id={listId} role="listbox">
        {items.map((item, index) => (
          <SuggestionRow
            active={index === highlight}
            id={`${listId}-${index}`}
            item={item}
            key={item.line + item.label}
            onChoose={() => (item.elsewhere ? undefined : choose(item.line, state?.mode === 'commands'))}
          />
        ))}
      </div>
    ) : null;

  const confirmSection = pendingConfirm ? (
    <div aria-live="assertive" className="command-bar-confirm" role="alert">
      <div className="command-bar-confirm-inner">
        <span className="command-bar-confirm-prompt">{pendingConfirm.prompt}</span>
        <span className="command-bar-confirm-actions">
          <button
            className="command-bar-confirm-button is-accept"
            onClick={confirmPending}
            onPointerDown={(event) => event.preventDefault()}
            type="button"
          >
            <kbd className="command-bar-kbd">enter</kbd> / <kbd className="command-bar-kbd">y</kbd> confirm
          </button>
          <button
            className="command-bar-confirm-button"
            onClick={cancelPending}
            onPointerDown={(event) => event.preventDefault()}
            type="button"
          >
            <kbd className="command-bar-kbd">esc</kbd> / <kbd className="command-bar-kbd">n</kbd> cancel
          </button>
        </span>
      </div>
    </div>
  ) : null;

  const statusNode = busy ? (
    <span aria-live="polite" className="command-bar-status is-busy" id={`${listId}-status`}>
      working…
    </span>
  ) : status && showProblem ? (
    <span aria-live="polite" className="command-bar-status is-problem" id={`${listId}-status`}>
      {status}
    </span>
  ) : state?.detail ? (
    <span className="command-bar-status is-detail" id={`${listId}-status`}>
      → {state.detail}
    </span>
  ) : state?.hint ? (
    <span className="command-bar-status" id={`${listId}-status`}>
      {state.hint}
    </span>
  ) : historyAt >= 0 && historyLength > 0 ? (
    <span className="command-bar-status" id={`${listId}-status`}>
      history {historyAt + 1} of {historyLength}
    </span>
  ) : panel === 'keys' ? (
    <span className="command-bar-status" id={`${listId}-status`}>
      the keyboard shortcuts
    </span>
  ) : isFloating ? (
    <span className="sr-only" id={`${listId}-status`}>
      tab to complete, enter to run, escape to close
    </span>
  ) : (
    <span className="command-bar-status" id={`${listId}-status`}>
      <kbd className="command-bar-kbd">tab</kbd> complete
      <span aria-hidden="true" className="command-bar-sep">·</span>
      <kbd className="command-bar-kbd">enter</kbd> run
      <span aria-hidden="true" className="command-bar-sep">·</span>
      <kbd className="command-bar-kbd">esc</kbd> close
    </span>
  );

  const inputSection = (
    <div className="command-bar-line" onPointerDown={(event) => startDrag(event, false)}>
      <div className="command-bar-line-inner">
        <div className="command-bar-field">
          <span aria-hidden="true" className="command-bar-ghost">
            <span className="command-bar-typed">{line}</span>
            {state?.ghost ? state.ghost : placeholder}
          </span>
          <input
            aria-activedescendant={optionId}
            aria-autocomplete="both"
            aria-busy={busy || undefined}
            aria-controls={optionCount ? listId : undefined}
            aria-describedby={`${listId}-status`}
            aria-expanded={optionCount > 0}
            aria-label="command"
            autoCapitalize="off"
            autoComplete="off"
            autoCorrect="off"
            className="command-bar-input"
            data-command-input=""
            onChange={(event) => {
              const next = event.target.value;
              if (!next.startsWith('/')) {
                // the slash taken away: the bar goes, as in vim
                if (!next) close();
                else setLine(`/${next}`);
                return;
              }
              setLine(next);
              setHighlight(-1);
              setHistoryAt(-1);
              setPanel(null);
              setProblem(null);
              setPendingConfirm(null);
            }}
            onKeyDown={onKeyDown}
            ref={inputRef}
            role="combobox"
            spellCheck={false}
            value={line}
          />
        </div>
        {statusNode}
      </div>
    </div>
  );

  const gripSection = (
    <div
      aria-hidden="true"
      className="command-bar-grip"
      onDoubleClick={() => {
        if (isFloating) updatePlacement({ mode: 'dock' }, true);
      }}
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={(event) => startDrag(event, true)}
      title={isFloating ? 'drag to move · drag to bottom or double-click to dock' : 'drag up to float'}
    >
      <span className="command-bar-grip-pill" />
    </div>
  );

  const barStyle = isFloating
    ? { left: placement.x, top: placement.y }
    : dockPullOffset > 0
      ? { transform: `translateX(-50%) translateY(${-dockPullOffset}px)` }
      : undefined;

  return (
    <>
      {open && snapPreview ? (
        <div aria-hidden="true" className="command-bar-dock-target">
          <span>release to dock</span>
        </div>
      ) : null}
      {open ? (
        <div
          aria-label="command bar"
          className={`command-bar ${isFloating ? 'is-floating' : 'is-dock'}${dragging ? ' is-dragging' : ''}${
            snapPreview ? ' is-snapping' : ''
          }`}
          ref={barRef}
          role="region"
          style={barStyle}
        >
          {gripSection}
          {isFloating ? (
            <>
              {inputSection}
              {confirmSection}
              {useSidePreviewRail && activePreview ? (
                <div className="command-bar-split">
                  {listSection}
                  <CommandPreviewRail preview={activePreview} />
                </div>
              ) : (
                <>
                  {listSection}
                  {activePreview ? <CommandPreviewStrip preview={activePreview} /> : null}
                </>
              )}
              <div
                className="command-bar-footer"
                onMouseDown={(event) => event.preventDefault()}
                onPointerDown={(event) => startDrag(event, false)}
              >
                <span className="command-bar-footer-keys">
                  <span className="command-bar-footer-pair">
                    <kbd className="command-bar-kbd">↑</kbd>
                    <kbd className="command-bar-kbd">↓</kbd> navigate
                  </span>
                  <span className="command-bar-footer-pair">
                    <kbd className="command-bar-kbd">tab</kbd> complete
                  </span>
                  <span className="command-bar-footer-pair">
                    <kbd className="command-bar-kbd">enter</kbd> run
                  </span>
                </span>
                <span className="command-bar-footer-pair">
                  <kbd className="command-bar-kbd">esc</kbd> close
                </span>
              </div>
            </>
          ) : (
            <>
              {listSection}
              {activePreview ? <CommandPreviewStrip preview={activePreview} /> : null}
              {confirmSection}
              {inputSection}
            </>
          )}
        </div>
      ) : null}
      <div aria-live="polite" className="sr-only" role="status">
        {said?.text ?? ''}
      </div>
      {said && !open ? (
        <div aria-hidden="true" className="command-bar-said" key={said.key}>
          {said.text}
        </div>
      ) : null}
    </>
  );
}

function CommandPreviewRail({ preview }: { preview: CommandPreview }) {
  const item = preview.items[0];
  if (!item) return null;
  return (
    <aside aria-label="target preview" className="command-bar-preview-rail">
      {item.imageUrl ? (
        <div className="command-bar-preview-frame is-tall">
          <img alt="" src={item.imageUrl} />
        </div>
      ) : null}
      <div className="command-bar-preview-rail-copy">
        <strong className="command-bar-preview-label">{item.label}</strong>
        {item.title ? <span className="command-bar-preview-title">{item.title}</span> : null}
        {item.meta ? <span className="command-bar-preview-meta">{item.meta}</span> : null}
      </div>
    </aside>
  );
}

function CommandPreviewStrip({ preview }: { preview: CommandPreview }) {
  const { items, total, heading } = preview;
  if (!items.length) return null;
  const single = items.length === 1 && total === 1;
  const extra = Math.max(0, total - items.length);
  return (
    <div aria-label="target preview" className={`command-bar-preview ${single ? 'is-single' : 'is-multi'}`}>
      <div className="command-bar-preview-inner">
        {single ? (
          <div className="command-bar-preview-single">
            {items[0].imageUrl ? (
              <div className="command-bar-preview-frame">
                <img alt="" src={items[0].imageUrl} />
              </div>
            ) : null}
            <div className="command-bar-preview-copy">
              <span className="command-bar-preview-head">
                <strong className="command-bar-preview-label">{items[0].label}</strong>
                {items[0].title ? <span className="command-bar-preview-title">{items[0].title}</span> : null}
              </span>
              {items[0].meta ? <span className="command-bar-preview-meta">{items[0].meta}</span> : null}
            </div>
          </div>
        ) : (
          <div className="command-bar-preview-multi">
            {heading ? <span className="command-bar-preview-heading">{heading}</span> : null}
            <div className="command-bar-preview-thumbs">
              {items.map((item, index) => (
                <div
                  className="command-bar-preview-thumb-item"
                  key={`${item.imageUrl}-${index}`}
                  title={[item.label, item.title, item.meta].filter(Boolean).join(' — ')}
                >
                  <div className="command-bar-preview-frame is-compact">
                    {item.imageUrl ? <img alt="" src={item.imageUrl} /> : null}
                  </div>
                  <span className="command-bar-preview-thumb-caption">
                    <span>{item.label}</span>
                  </span>
                </div>
              ))}
              {extra > 0 ? <span className="command-bar-preview-more">+{extra} more</span> : null}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function HighlightedText({ text, range }: { text: string; range?: readonly [number, number] }) {
  if (!range) return <>{text}</>;
  const [start, end] = range;
  if (start < 0 || end <= start || end > text.length) return <>{text}</>;
  return (
    <>
      {text.slice(0, start)}
      <mark className="command-bar-match">{text.slice(start, end)}</mark>
      {text.slice(end)}
    </>
  );
}

function SuggestionRow({ item, active, id, onChoose }: { item: Suggestion; active: boolean; id: string; onChoose: () => void }) {
  return (
    <div
      aria-disabled={item.elsewhere ? true : undefined}
      aria-selected={active}
      className={`command-bar-item ${item.elsewhere ? 'is-elsewhere' : ''}`}
      id={id}
      onClick={onChoose}
      onPointerDown={(event) => event.preventDefault()}
      role="option"
    >
      <CommandLabel aliases={item.aliases} argLabel={item.argLabel} label={item.label} matchRange={item.matchRange} />
      <span className="command-bar-note">{item.note}</span>
      {item.elsewhere ? (
        <span className="command-bar-where">{item.elsewhere}</span>
      ) : item.current ? (
        <span className="command-bar-now">
          now
        </span>
      ) : null}
    </div>
  );
}

function CommandItem({ command, active, id, onChoose }: { command: CommandSpec; active: boolean; id: string; onChoose: () => void }) {
  return (
    <div
      aria-selected={active}
      className="command-bar-item"
      id={id}
      onClick={onChoose}
      onPointerDown={(event) => event.preventDefault()}
      role="option"
    >
      <CommandLabel aliases={command.aliases} argLabel={argSignature(command)} label={`/${command.name}`} />
      <span className="command-bar-note">{command.summary}</span>
    </div>
  );
}

function CommandLabel({
  aliases,
  argLabel,
  label,
  matchRange,
}: {
  aliases?: readonly string[];
  argLabel?: string;
  label: string;
  matchRange?: readonly [number, number];
}) {
  return (
    <span className="command-bar-label">
      <span className="command-bar-cmd">
        <HighlightedText range={matchRange} text={label} />
      </span>
      {argLabel ? <span className="command-bar-arg">{argLabel}</span> : null}
      {aliases?.length ? (
        <span className="command-bar-aliases">
          {aliases.map((alias) => (
            <span className="command-bar-alias" key={alias}>
              /{alias}
            </span>
          ))}
        </span>
      ) : null}
    </span>
  );
}
