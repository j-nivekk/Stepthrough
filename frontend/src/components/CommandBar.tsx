// The command bar: a slash, colon or Cmd/Ctrl+K opens a line at the bottom of the window to type a command in
// (lib/commands.ts lists them). What is typed is completed as it goes: verbs, objects, then arguments. Enter runs it
// and closes, Cmd/Ctrl+Enter keeps it open, Esc closes; up in an empty bar goes back through earlier commands.
// Questions from commands are asked inline in the bar.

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
import { flushSync } from 'react-dom';

import {
  adjacentValue,
  argProblem,
  barState,
  choicesOf,
  handlerKey,
  helpRows,
  parseLine,
  phraseOf,
  placeOf,
  settledValue,
  type CommandHandler,
  type CommandOutcome,
  type CommandPreview,
  type CommandSpec,
  type HandlerLookup,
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
import { moveAtOnce, setCommandAsker } from '../lib/commandRun';
import { MENUBAR_HEIGHT } from './AppMenuBar';
import {
  CommandBarDockedHints,
  CommandBarFooter,
  CommandBarList,
  CommandPreviewRail,
  CommandPreviewStrip,
  CommandQuestionPanel,
  type BarQuestion,
} from './CommandBarParts';
import type { ConfirmRequest } from './ConfirmDialog';

const HISTORY_KEY = 'stepthrough.command-history.v1';
const HISTORY_LENGTH = 50;
/** Dispatched by the watermark's quiet "/" keycap so mouse users can open the bar too. */
export const OPEN_COMMAND_BAR_EVENT = 'stepthrough:open-command-bar';
/** How long what a command did stays on screen. */
const SAID_MS = 2600;
/** Duration of the quiet emphasis on the "y" key when Enter is pressed on a careful question. */
const NUDGE_MS = 400;

const IS_MAC = typeof navigator !== 'undefined' && /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
const MOD_KEY = IS_MAC ? '⌘' : 'ctrl';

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

function formatSettingValue(spec: CommandSpec, value: string): string {
  const unit = spec.arg?.unit && value !== 'fit' ? ` ${spec.arg.unit}` : '';
  return `${value}${unit}`;
}

type Panel = 'help' | 'keys' | null;

interface ActivePeek {
  key: string;
  value: string;
  originalCurrent: string | null;
  undo: () => void;
}

export function CommandBar() {
  const lookup = useCommandLookup();
  const lookupRef = useRef(lookup);
  lookupRef.current = lookup;

  const [open, setOpen] = useState(false);
  const [line, setLine] = useState('/');
  const [highlight, setHighlight] = useState(-1);
  const [panel, setPanel] = useState<Panel>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [did, setDid] = useState<string | null>(null);
  const [question, setQuestion] = useState<BarQuestion | null>(null);
  const [nudgeY, setNudgeY] = useState(false);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ text: string; key: number } | null>(null);
  const [historyAt, setHistoryAt] = useState(-1);
  const [selectLineTick, setSelectLineTick] = useState(0);
  const [adjustTick, setAdjustTick] = useState(0);
  const [placement, setPlacement] = useState<CommandBarPlacement>(() => loadCommandBarPlacement());
  const [dragging, setDragging] = useState(false);
  const [dockPullOffset, setDockPullOffset] = useState(0);
  const [snapPreview, setSnapPreview] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const questionBoxRef = useRef<HTMLDivElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const questionRef = useRef<BarQuestion | null>(null);
  const nudgeTimerRef = useRef<number | null>(null);
  const peekRef = useRef<ActivePeek | null>(null);
  const adjustedRef = useRef<{ id: string; said: string } | null>(null);
  const running = useRef(false);
  const session = useRef(0);
  const draggingRef = useRef(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const placementRef = useRef(placement);
  placementRef.current = placement;
  const listId = useId();

  const clearNudge = useCallback(() => {
    if (nudgeTimerRef.current !== null) {
      window.clearTimeout(nudgeTimerRef.current);
      nudgeTimerRef.current = null;
    }
    setNudgeY(false);
  }, []);

  const triggerNudgeY = useCallback(() => {
    if (nudgeTimerRef.current !== null) window.clearTimeout(nudgeTimerRef.current);
    setNudgeY(true);
    nudgeTimerRef.current = window.setTimeout(() => {
      nudgeTimerRef.current = null;
      setNudgeY(false);
    }, NUDGE_MS);
  }, []);

  const endPeek = useCallback(() => {
    const active = peekRef.current;
    if (!active) return;
    peekRef.current = null;
    active.undo();
  }, []);

  /** Undo any peek synchronously so the next handler lookup sees the page's real state. */
  const endPeekSync = useCallback(() => {
    const active = peekRef.current;
    if (!active) return;
    peekRef.current = null;
    flushSync(() => {
      active.undo();
    });
  }, []);

  useEffect(
    () => () => {
      dragCleanupRef.current?.();
      clearNudge();
      setCommandAsker(null);
      questionRef.current?.answer(false);
      questionRef.current = null;
      endPeek();
    },
    [clearNudge, endPeek],
  );

  const updatePlacement = useCallback((next: CommandBarPlacement, persist = true) => {
    placementRef.current = next;
    setPlacement(next);
    if (persist) saveCommandBarPlacement(next);
  }, []);

  // /help and /help keys are the bar's own
  useCommands({ help: { run: () => undefined }, keys: { run: () => undefined } });

  const close = useCallback(() => {
    dragCleanupRef.current?.();
    session.current += 1;
    setCommandAsker(null);
    questionRef.current?.answer(false);
    questionRef.current = null;
    endPeek();
    clearNudge();
    adjustedRef.current = null;
    setOpen(false);
    setPanel(null);
    setProblem(null);
    setDid(null);
    setQuestion(null);
    setHighlight(-1);
    setHistoryAt(-1);
    const back = returnFocusRef.current;
    returnFocusRef.current = null;
    // Only give focus back if it is still in the bar (not already moved into a dialog or popover the command opened).
    const active = document.activeElement;
    const focusInBar = !active || active === document.body || Boolean(barRef.current?.contains(active));
    if (focusInBar && back && back.isConnected && back !== document.body) back.focus({ preventScroll: true });
  }, [clearNudge, endPeek]);

  // /, : outside a text field, or ⌘K (Mac) / Ctrl+K (elsewhere) anywhere open/toggle the bar, never over a modal dialog
  useEffect(() => {
    function openBar() {
      if (open || document.querySelector('[aria-modal="true"], dialog[open]')) return;
      returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      adjustedRef.current = null;
      setLine('/');
      setPanel(null);
      setProblem(null);
      setDid(null);
      setQuestion(null);
      setHighlight(-1);
      setHistoryAt(-1);
      setOpen(true);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      const isToggleKey =
        (IS_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
        !event.altKey &&
        event.key.toLowerCase() === 'k';
      if (isToggleKey) {
        if (document.querySelector('[aria-modal="true"], dialog[open]')) return;
        event.preventDefault();
        if (open) close();
        else openBar();
        return;
      }
      if (open || (event.key !== '/' && event.key !== ':') || event.metaKey || event.ctrlKey || event.altKey) return;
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
  }, [open, close]);

  useEffect(() => {
    if (open) inputRef.current?.focus({ preventScroll: true });
  }, [open]);

  useLayoutEffect(() => {
    if (!selectLineTick || !open) return;
    const input = inputRef.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    input.select();
  }, [selectLineTick, open]);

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

  // While peeking, keep "now" markers and current() anchored to the value from before the peek began.
  void adjustTick;
  const barLookup: HandlerLookup = (key) => {
    const handler = lookup(key);
    if (!handler) return undefined;
    const active = peekRef.current;
    if (active && active.key === key && handler.current) {
      return { ...handler, current: () => active.originalCurrent };
    }
    return handler;
  };

  const state = open ? barState(line, barLookup) : null;
  const parsed = parseLine(line);
  const helpItems = open && panel === 'help' ? helpRows(barLookup) : [];
  const items = panel === 'help' ? helpItems : panel === 'keys' ? [] : (state?.items ?? []);
  const optionCount = items.length;
  const typed = line.replace(/^\s*\/?\s*/, '');
  const hasTyped = typed.length > 0;
  // Right after a verb and a space (/delete , /set , /open , /return to ), nothing is selected until typed after it.
  const afterFirstWord = typed.replace(/^\S+\s*/, '').trim();
  const afterVerbEmpty = Boolean(
    parsed.verb && parsed.named && (!afterFirstWord || (parsed.spec && !parsed.spec.object && !parsed.arg)),
  );
  // A complete command whose argument is absent and optional (or takes none), blocked right now by its handler's check.
  const blockedCommand = Boolean(
    !panel &&
      !question &&
      parsed.spec &&
      !parsed.arg &&
      (!parsed.spec.arg || parsed.spec.arg.optional) &&
      barLookup(handlerKey(parsed.spec))?.check?.(parsed.spec.fixed ?? ''),
  );
  const emptySettingSpec =
    !panel &&
    !question &&
    state?.mode === 'argument' &&
    state.spec?.verb === 'set' &&
    !parsed.arg &&
    barLookup(handlerKey(state.spec))
      ? state.spec
      : null;
  const emptySettingCurrent = emptySettingSpec ? (barLookup(handlerKey(emptySettingSpec))?.current?.() ?? null) : null;
  const queryableSetting = Boolean(
    emptySettingSpec && emptySettingSpec.arg && !emptySettingSpec.arg.optional && emptySettingCurrent !== null,
  );
  const defaultSelected =
    !panel &&
    !question &&
    state &&
    !state.ready &&
    hasTyped &&
    !afterVerbEmpty &&
    !blockedCommand &&
    !queryableSetting &&
    items.length > 0 &&
    !items[0].elsewhere
      ? 0
      : -1;
  const activeIndex = highlight >= 0 && highlight < optionCount ? highlight : defaultSelected;
  const activeItem = activeIndex >= 0 ? items[activeIndex] : undefined;
  const adjustableSpec: CommandSpec | null =
    panel === 'keys' || question ? null : (activeItem?.adjust ?? emptySettingSpec);
  const optionId = activeIndex >= 0 && !question ? `${listId}-${activeIndex}` : undefined;
  const historyLength = historyAt >= 0 ? readHistory().length : 0;

  useEffect(() => {
    if (optionId) document.getElementById(optionId)?.scrollIntoView({ block: 'nearest' });
  }, [optionId]);

  // Preview harmless view settings on the page only after moving with arrows or typing a valid value.
  const peekTarget: { key: string; value: string } | null = (() => {
    if (!open || panel || question || busy || !state || state.mode !== 'argument' || !state.spec) return null;
    const key = handlerKey(state.spec);
    const handler = lookup(key);
    if (!handler?.peek) return null;
    if (highlight >= 0 && items[highlight] && !items[highlight].elsewhere) {
      const rowArg = parseLine(items[highlight].line).arg;
      return rowArg ? { key, value: rowArg } : null;
    }
    if (highlight < 0 && parsed.arg.trim() && state.ready) {
      const choices = state.spec.fixed === undefined ? choicesOf(state.spec, barLookup(key)).map((c) => c.value) : [];
      const value = state.spec.fixed ?? settledValue(state.spec, parsed.arg, choices);
      return value ? { key, value } : null;
    }
    return null;
  })();
  const peekKey = peekTarget?.key ?? null;
  const peekValue = peekTarget?.value ?? null;

  useEffect(() => {
    const prev = peekRef.current;
    if (!peekKey || peekValue === null) {
      if (prev) {
        peekRef.current = null;
        prev.undo();
      }
      return;
    }
    if (prev && prev.key === peekKey && prev.value === peekValue) return;
    const sameCommand = Boolean(prev && prev.key === peekKey);
    if (prev && !sameCommand) {
      peekRef.current = null;
      prev.undo();
    }
    const handler = lookupRef.current(peekKey);
    if (!handler?.peek) {
      if (prev && sameCommand) {
        peekRef.current = null;
        prev.undo();
      }
      return;
    }
    const savedCurrent = prev && sameCommand ? prev.originalCurrent : (handler.current?.() ?? null);
    const nextUndo = handler.peek(peekValue);
    if (!nextUndo) {
      if (prev && sameCommand) {
        peekRef.current = null;
        prev.undo();
      }
      return;
    }
    // Keep only the first peek's undo while stepping across values of the same command.
    const undo = prev && sameCommand ? prev.undo : nextUndo;
    peekRef.current = { key: peekKey, value: peekValue, originalCurrent: savedCurrent, undo };
  }, [peekKey, peekValue]);

  function say(text: string) {
    setSaid({ text, key: Date.now() });
  }

  function askInBar(request: ConfirmRequest): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      questionRef.current?.answer(false);
      clearNudge();
      let settled = false;
      const next: BarQuestion = {
        ...request,
        answer: (yes: boolean) => {
          if (settled) return;
          settled = true;
          clearNudge();
          if (questionRef.current === next) {
            questionRef.current = null;
            setQuestion(null);
          }
          resolve(yes);
        },
      };
      questionRef.current = next;
      setQuestion(next);
    });
  }

  /** Run a command handler with inline confirmation, asker routing, instant motion, and cancel handling. */
  async function invokeHandler(
    handler: CommandHandler,
    taken: string,
    mode:
      | { kind: 'run'; spec: CommandSpec; text: string; keepOpen: boolean }
      | { kind: 'adjust'; spec: CommandSpec; clearHighlight: boolean },
  ) {
    if (running.current) return;
    const opened = session.current;
    running.current = true;
    let cancelledInBar = false;
    endPeek();
    setProblem(null);
    setDid(null);
    setSaid(null);
    try {
      const confirmPrompt = handler.confirm?.(taken) ?? null;
      if (confirmPrompt) {
        const ok = await askInBar({ message: confirmPrompt, confirmLabel: 'confirm' });
        if (!ok) {
          if (opened === session.current) inputRef.current?.focus({ preventScroll: true });
          return;
        }
      }
      setCommandAsker((request) =>
        askInBar(request).then((yes) => {
          if (!yes) cancelledInBar = true;
          return yes;
        }),
      );
      moveAtOnce();
      const result = handler.run(taken);
      const outcome: CommandOutcome =
        result && typeof (result as PromiseLike<CommandOutcome>).then === 'function'
          ? (setBusy(true), await result)
          : (result as CommandOutcome);
      if (cancelledInBar) {
        if (opened === session.current) {
          setProblem(null);
          inputRef.current?.focus({ preventScroll: true });
        }
        return;
      }
      if (outcome && typeof outcome === 'object') {
        if (opened === session.current) setProblem(outcome.problem);
        else if (mode.kind === 'run') say(outcome.problem);
        return;
      }
      if (mode.kind === 'adjust') {
        if (opened === session.current) {
          const saidText =
            typeof outcome === 'string' && outcome
              ? outcome
              : `${mode.spec.object ?? phraseOf(mode.spec)}: ${formatSettingValue(mode.spec, taken)}`;
          adjustedRef.current = { id: mode.spec.id, said: saidText };
          if (mode.clearHighlight) setHighlight(-1);
          setAdjustTick((n) => n + 1);
          inputRef.current?.focus({ preventScroll: true });
        }
        return;
      }
      // Keep shortcuts and settings in history without storing annotation text or search queries.
      adjustedRef.current = null;
      if (mode.spec.arg?.kind !== 'text') keepInHistory(mode.text.trim());
      if (mode.keepOpen && opened === session.current) {
        setLine(mode.text);
        setHighlight(-1);
        setPanel(null);
        setProblem(null);
        setDid(typeof outcome === 'string' && outcome ? outcome : 'done');
        setSelectLineTick((n) => n + 1);
        return;
      }
      if (opened === session.current) close();
      if (typeof outcome === 'string' && outcome) say(outcome);
    } catch (error) {
      if (cancelledInBar) {
        if (opened === session.current) {
          setProblem(null);
          inputRef.current?.focus({ preventScroll: true });
        }
        return;
      }
      const message = error instanceof Error ? error.message : 'that did not work';
      if (opened === session.current) setProblem(message);
      else if (mode.kind === 'run') say(message);
    } finally {
      setCommandAsker(null);
      running.current = false;
      setBusy(false);
    }
  }

  async function adjustSetting(spec: CommandSpec, by: 1 | -1) {
    if (running.current) return;
    const clearHighlight = highlight >= 0 && !items[highlight]?.adjust;
    endPeekSync();
    const handler = lookupRef.current(handlerKey(spec));
    if (!handler) return;
    const next = adjacentValue(spec, handler, by);
    if (next === null) return;
    const choices = choicesOf(spec, handler).map((choice) => choice.value);
    const wrong = argProblem(spec, next, choices) ?? handler.check?.(next) ?? null;
    if (wrong) {
      setProblem(wrong);
      return;
    }
    await invokeHandler(handler, next, { kind: 'adjust', spec, clearHighlight });
  }

  async function run(text: string, keepOpen = false) {
    if (running.current) return;
    const raw = text.replace(/^\s*\/?\s*/, '').trim();
    if (!raw) return;
    const lineParsed = parseLine(text);
    const spec = lineParsed.spec;
    if (!spec) {
      const problemText = lineParsed.verb ? barState(text, lookupRef.current).problem : null;
      setProblem(problemText ?? `there is no /${raw}`);
      return;
    }
    endPeekSync();
    const handler = lookupRef.current(handlerKey(spec));
    if (!handler) {
      setProblem(`/${phraseOf(spec)} works ${placeOf(spec)}`);
      return;
    }
    const choices = spec.fixed === undefined ? choicesOf(spec, handler).map((choice) => choice.value) : [];
    const taken = spec.fixed ?? settledValue(spec, lineParsed.arg, choices);
    const wrong = argProblem(spec, lineParsed.arg, choices) ?? handler.check?.(taken) ?? null;
    if (wrong) {
      setProblem(wrong);
      return;
    }
    if (spec.id === 'help' || spec.id === 'keys') {
      adjustedRef.current = null;
      setSaid(null);
      setPanel(spec.id);
      setLine('/');
      setProblem(null);
      setDid(null);
      setQuestion(null);
      setHighlight(-1);
      keepInHistory(`/${phraseOf(spec)}`);
      return;
    }
    await invokeHandler(handler, taken, { kind: 'run', spec, text, keepOpen });
  }

  /** Take a suggestion: run it when `runs`, otherwise put its line in the bar to type the rest. */
  function chooseRow(item: Suggestion, keepOpen = false) {
    if (item.elsewhere) return;
    adjustedRef.current = null;
    setHighlight(-1);
    setPanel(null);
    setProblem(null);
    setDid(null);
    if (item.runs) {
      void run(item.line, keepOpen);
      return;
    }
    setLine(item.line);
    inputRef.current?.focus({ preventScroll: true });
  }

  function handleEnter(keepOpen: boolean) {
    if (panel === 'keys') return;
    // What has been set with ← → is already applied: Enter only confirms it without running again.
    if (adjustableSpec && adjustedRef.current?.id === adjustableSpec.id) {
      const summary = adjustedRef.current.said;
      adjustedRef.current = null;
      if (keepOpen) {
        setDid(summary);
        setSelectLineTick((n) => n + 1);
      } else {
        close();
        if (summary) say(summary);
      }
      return;
    }
    if (panel === 'help') {
      if (highlight >= 0 && items[highlight]) chooseRow(items[highlight], keepOpen);
      return;
    }
    if (!state) return;
    if (highlight >= 0) {
      const chosen = items[highlight];
      if (chosen) chooseRow(chosen, keepOpen);
      return;
    }
    if (queryableSetting && emptySettingSpec && emptySettingCurrent !== null) {
      const report = `${emptySettingSpec.object ?? phraseOf(emptySettingSpec)}: ${formatSettingValue(emptySettingSpec, emptySettingCurrent)}`;
      if (keepOpen) {
        setDid(report);
        setSelectLineTick((n) => n + 1);
      } else {
        close();
        say(report);
      }
      return;
    }
    if (state.ready || blockedCommand) {
      void run(line, keepOpen);
      return;
    }
    if (defaultSelected === 0 && items[0] && !items[0].elsewhere) {
      if (state.mode === 'verb') {
        // Complete without running so a short prefix like /exp can never export.
        adjustedRef.current = null;
        setLine(items[0].line);
        setHighlight(-1);
        setProblem(null);
        setDid(null);
        return;
      }
      chooseRow(items[0], keepOpen);
      return;
    }
    if (afterVerbEmpty && !state.problem) return;
    if (hasTyped) void run(line, keepOpen);
  }

  function onBarKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (!question) return;
    if (event.nativeEvent.isComposing) return;
    const careful = Boolean(question.danger || question.caution);
    const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    if (event.key === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
      const stops = [...(questionBoxRef.current?.querySelectorAll<HTMLElement>('a[href], button:not(:disabled)') ?? [])];
      if (!stops.length) return;
      const here = activeEl ? stops.indexOf(activeEl) : -1;
      const next =
        here < 0
          ? event.shiftKey
            ? stops.length - 1
            : 0
          : (here + (event.shiftKey ? -1 : 1) + stops.length) % stops.length;
      stops[next]?.focus();
      return;
    }

    if (event.metaKey || event.ctrlKey || event.altKey) return;

    if (event.key === 'Escape' || event.key === 'n' || event.key === 'N') {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) question.answer(false);
      return;
    }

    if (event.key === 'y' || event.key === 'Y') {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) question.answer(true);
      return;
    }

    const focusedAction = activeEl?.dataset.questionAction;
    if (event.key === 'Enter' || event.key === ' ') {
      // A button tabbed to on purpose does what it says with Enter or space, also for danger/caution.
      if (focusedAction === 'confirm' || focusedAction === 'cancel') {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) question.answer(focusedAction === 'confirm');
        return;
      }
      if (event.key === 'Enter') {
        if (activeEl?.tagName === 'A') {
          if (event.repeat) event.preventDefault();
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        if (careful) {
          triggerNudgeY();
          return;
        }
        question.answer(true);
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    if (event.key.length === 1) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  function onInputKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (question) return;
    if (event.nativeEvent.isComposing || event.altKey) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      if (event.repeat) return;
      handleEnter(event.metaKey || event.ctrlKey);
      return;
    }
    if (event.metaKey || event.ctrlKey) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const atEnd = event.currentTarget.selectionStart === line.length && event.currentTarget.selectionEnd === line.length;
      if (adjustableSpec && atEnd) {
        event.preventDefault();
        void adjustSetting(adjustableSpec, event.key === 'ArrowRight' ? 1 : -1);
        return;
      }
      return;
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      const chosen = highlight >= 0 && items[highlight] && !items[highlight].elsewhere ? items[highlight].line : null;
      const first = items[0] && !items[0].elsewhere ? items[0].line : null;
      const current =
        state?.mode === 'argument' && !parsed.arg && state.spec
          ? barLookup(handlerKey(state.spec))?.current?.()
          : null;
      if (chosen) {
        setLine(chosen);
      } else if (state?.ghost) {
        setLine(state.mode === 'argument' ? line + state.ghost : (first ?? line + state.ghost));
      } else if (current) {
        setLine(line.replace(/\s*$/, ' ') + current);
      } else if (first) {
        setLine(first);
      }
      adjustedRef.current = null;
      setHighlight(-1);
      setPanel(null);
      setProblem(null);
      setDid(null);
      return;
    }
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const up = event.key === 'ArrowUp';
      // up in an empty bar (or while going through it) is the history
      if ((!panel && line === '/' && highlight < 0 && up) || historyAt >= 0) {
        const history = readHistory();
        const next = up ? Math.min(history.length - 1, historyAt + 1) : historyAt - 1;
        adjustedRef.current = null;
        if (next < 0) {
          setHistoryAt(-1);
          setLine('/');
        } else if (history[next]) {
          setHistoryAt(next);
          setLine(history[next]);
        }
        setProblem(null);
        setDid(null);
        return;
      }
      if (!optionCount) return;
      adjustedRef.current = null;
      setDid(null);
      setHighlight((current) => {
        if (current < 0) {
          if (up) return optionCount - 1;
          return defaultSelected === 0 && optionCount > 1 ? 1 : 0;
        }
        return up ? (current <= 0 ? optionCount - 1 : current - 1) : current >= optionCount - 1 ? 0 : current + 1;
      });
    }
  }

  const placeholder = (() => {
    if (emptySettingSpec && emptySettingCurrent !== null) {
      const shown = formatSettingValue(emptySettingSpec, emptySettingCurrent);
      return /\s$/.test(line) ? shown : ` ${shown}`;
    }
    if (state?.mode === 'argument' && state.spec?.arg && !parsed.arg && parsed.named && /\s$/.test(line)) {
      return `‹${state.spec.arg.label}›`;
    }
    return '';
  })();
  const missingHandler = Boolean(state?.mode === 'argument' && state.spec && !barLookup(handlerKey(state.spec)));
  const allElsewhere = Boolean(state && !state.items.some((item) => !item.elsewhere));
  const status = problem ?? state?.problem ?? null;
  const showProblem =
    Boolean(problem) ||
    (Boolean(state?.problem) &&
      hasTyped &&
      (state?.mode === 'verb' ||
        (state?.mode === 'object' && (parsed.query.length > 0 || allElsewhere)) ||
        (state?.mode === 'argument' && (parsed.arg.length > 0 || missingHandler))));

  const adjustSelected = Boolean(adjustableSpec);

  // Live thumbnail preview: updates as you type targets or move through rows.
  const activePreview: CommandPreview | null = (() => {
    if (!state || panel) return null;
    if (activeItem && !activeItem.elsewhere) {
      const chosenParsed = parseLine(activeItem.line);
      if (chosenParsed.spec) {
        const handler = barLookup(handlerKey(chosenParsed.spec));
        if (handler?.preview) {
          const fromRow = handler.preview(chosenParsed.spec.fixed ?? chosenParsed.arg);
          if (fromRow) return fromRow;
        }
      }
    }
    return state.preview;
  })();

  const isFloating = placement.mode === 'floating';
  const hasList = !question && Boolean(panel === 'keys' || items.length);
  const isSinglePreview = Boolean(activePreview && activePreview.items.length === 1 && activePreview.total === 1);
  const useSidePreviewRail = !question && isFloating && hasList && isSinglePreview;

  useLayoutEffect(() => {
    if (!open || !isFloating || dragging) return;
    clampFloatingIntoView();
  }, [open, isFloating, dragging, panel, line, items.length, Boolean(activePreview), Boolean(question), clampFloatingIntoView]);

  const listSection = question ? null : (
    <CommandBarList
      activeIndex={activeIndex}
      items={items}
      listId={listId}
      lookup={barLookup}
      onAdjust={(spec, by) => void adjustSetting(spec, by)}
      onChoose={chooseRow}
      panel={panel}
    />
  );

  const questionSection = question ? (
    <CommandQuestionPanel containerRef={questionBoxRef} nudgeY={nudgeY} question={question} />
  ) : null;

  const statusNode = question ? null : busy ? (
    <span aria-live="polite" className="command-bar-status is-busy" id={`${listId}-status`}>
      working…
    </span>
  ) : status && showProblem ? (
    <span aria-live="polite" className="command-bar-status is-problem" id={`${listId}-status`}>
      {status}
    </span>
  ) : did ? (
    <span aria-live="polite" className="command-bar-status is-detail" id={`${listId}-status`}>
      {did}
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
  ) : panel === 'help' ? (
    <span className="command-bar-status" id={`${listId}-status`}>
      commands usable here
    </span>
  ) : isFloating ? (
    <span className="sr-only" id={`${listId}-status`}>
      {adjustSelected ? 'left and right arrows to change, enter to run, escape to close' : 'tab to complete, enter to run, escape to close'}
    </span>
  ) : (
    <CommandBarDockedHints adjustSelected={adjustSelected} id={`${listId}-status`} modKey={MOD_KEY} />
  );

  const inputSection = (
    <div className="command-bar-line" onPointerDown={(event) => startDrag(event, false)}>
      <div className="command-bar-line-inner">
        <div className="command-bar-field">
          <span aria-hidden="true" className="command-bar-ghost">
            <span className="command-bar-typed">{line}</span>
            {question ? '' : state?.ghost ? state.ghost : placeholder}
          </span>
          <input
            aria-activedescendant={optionId}
            aria-autocomplete="both"
            aria-busy={(busy && !question) || undefined}
            aria-controls={!question && optionCount ? listId : undefined}
            aria-describedby={question ? undefined : `${listId}-status`}
            aria-expanded={!question && optionCount > 0}
            aria-label="command"
            autoCapitalize="off"
            autoComplete="off"
            autoCorrect="off"
            className="command-bar-input"
            data-command-input=""
            onChange={(event) => {
              if (question) return;
              const raw = event.target.value;
              if (!raw) {
                // the slash taken away: the bar goes, as in vim
                close();
                return;
              }
              let next = raw.startsWith('/') ? raw : `/${raw}`;
              // Expand old and short names when a space is added at the end, never while deleting.
              if (next.length > line.length && next.startsWith(line)) {
                const nextParsed = parseLine(next);
                if (nextParsed.named && nextParsed.expanded) next = nextParsed.expanded;
              }
              adjustedRef.current = null;
              setLine(next);
              setHighlight(-1);
              setHistoryAt(-1);
              setPanel(null);
              setProblem(null);
              setDid(null);
            }}
            onKeyDown={onInputKeyDown}
            readOnly={Boolean(question)}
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
      title={isFloating ? 'drag to move, drag to bottom or double-click to dock' : 'drag up to float'}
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
          onKeyDown={onBarKeyDown}
          ref={barRef}
          role="region"
          style={barStyle}
        >
          {gripSection}
          {isFloating ? (
            <>
              {inputSection}
              {questionSection}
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
              {!question ? (
                <CommandBarFooter
                  adjustSelected={adjustSelected}
                  modKey={MOD_KEY}
                  onStartDrag={(event) => startDrag(event, false)}
                />
              ) : null}
            </>
          ) : (
            <>
              {listSection}
              {activePreview ? <CommandPreviewStrip preview={activePreview} /> : null}
              {questionSection}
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
