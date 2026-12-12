// The command bar: a slash, outside a text field, opens a line at the bottom of the window to type a command in
// (lib/commands.ts lists them). What is typed is completed as it goes: the commands, then what the command takes.
// Enter runs it, Esc closes the bar; up in an empty bar goes back through earlier commands. Overwriting bulk
// commands ask for a quick inline confirmation (Enter or y to confirm, Esc or n to cancel).

import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';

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
import { useCommandLookup, useCommands } from '../lib/commandRegistry';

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
  const inputRef = useRef<HTMLInputElement | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const running = useRef(false);
  const session = useRef(0);
  const listId = useId();

  // /help and /keys are the bar's own
  useCommands({ help: { run: () => undefined }, keys: { run: () => undefined } });

  const close = useCallback(() => {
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
      if (event.target instanceof Element && event.target.closest('[aria-modal="true"], dialog[open]')) return;
      if (barRef.current && !barRef.current.contains(event.target as Node)) close();
    }
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [open, close]);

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

  return (
    <>
      {open ? (
        <div aria-label="command bar" className="command-bar" ref={barRef} role="region">
          {panel === 'help' ? (
            <div className="command-bar-list" id={listId} role="listbox">
              <div className="command-bar-inner">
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
            </div>
          ) : panel === 'keys' ? (
            <div className="command-bar-list" id={listId}>
              <div className="command-bar-inner">
                {KEYS.map(([keys, does]) => (
                  <div className="command-bar-item" key={keys}>
                    <span className="command-bar-label">{keys}</span>
                    <span className="command-bar-note">{does}</span>
                  </div>
                ))}
              </div>
            </div>
          ) : groupedBrowse ? (
            <div className="command-bar-list" id={listId} role="listbox">
              <div className="command-bar-inner">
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
            </div>
          ) : items.length ? (
            <div className="command-bar-list" id={listId} role="listbox">
              <div className="command-bar-inner">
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
            </div>
          ) : null}

          {activePreview ? <CommandPreviewStrip preview={activePreview} /> : null}

          {pendingConfirm ? (
            <div aria-live="assertive" className="command-bar-confirm" role="alert">
              <div className="command-bar-inner command-bar-confirm-inner">
                <span className="command-bar-confirm-prompt">
                  <span aria-hidden="true" className="command-bar-confirm-dot" />
                  {pendingConfirm.prompt}
                </span>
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
          ) : null}

          <div className="command-bar-line">
            <div className="command-bar-inner command-bar-line-inner">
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
              {busy ? (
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
              ) : (
                <span className="command-bar-status" id={`${listId}-status`}>
                  <kbd className="command-bar-kbd">tab</kbd> complete
                  <span aria-hidden="true" className="command-bar-sep">·</span>
                  <kbd className="command-bar-kbd">enter</kbd> run
                  <span aria-hidden="true" className="command-bar-sep">·</span>
                  <kbd className="command-bar-kbd">esc</kbd> close
                </span>
              )}
            </div>
          </div>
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

function CommandPreviewStrip({ preview }: { preview: CommandPreview }) {
  const { items, total, heading } = preview;
  if (!items.length) return null;
  const single = items.length === 1 && total === 1;
  const extra = Math.max(0, total - items.length);
  return (
    <div aria-label="target preview" className={`command-bar-preview ${single ? 'is-single' : 'is-multi'}`}>
      <div className="command-bar-inner command-bar-preview-inner">
        {single ? (
          <div className="command-bar-preview-single">
            {items[0].imageUrl ? (
              <div className="command-bar-preview-frame">
                <img alt="" src={items[0].imageUrl} />
              </div>
            ) : null}
            <div className="command-bar-preview-copy">
              <span className="command-bar-preview-head">
                {items[0].status ? <span aria-hidden="true" className={`command-bar-preview-dot ${items[0].status}`} /> : null}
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
                    {item.status ? <span aria-hidden="true" className={`command-bar-preview-dot ${item.status}`} /> : null}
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
          <span aria-hidden="true" className="command-bar-now-dot" />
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
