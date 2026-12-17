import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
} from 'react';
import {
  EMPTY_PAIRING_CELLS,
  PAIRING_CODE_LENGTH,
  PAIRING_GROUP_SIZE,
  backspacePairingCells,
  deletePairingCells,
  formatPairingCode,
  movePairingCursor,
  pasteIntoPairingCells,
  reconcilePairingInput,
  spokenPairingCode,
  stripPairingChars,
  type PairingCellState,
  type PairingSelection,
} from '../lib/sharing';

export type PairingCodeProps =
  | {
      mode: 'shown';
      code: string;
      /** Called when the code is clicked (not drag-selected) or activated with the keyboard. */
      onCopy?: () => void;
      /** Ref to the selectable code wrapper, used to select the text when the clipboard is unavailable. */
      codeRef?: RefObject<HTMLDivElement | null>;
    }
  | {
      mode: 'entry';
      label?: string;
      disabled?: boolean;
      autoFocus?: boolean;
      error?: string | null;
      /** Bump on a rejected code to shake the cells, empty them and return focus. */
      errorNonce?: number;
      onComplete: (code: string) => void;
      onClearError?: () => void;
    };

const INDICES = [0, 1, 2, 3, 4, 5, 6, 7] as const;

/**
 * AirPlay-style 8-character pairing code in two groups of four with a short dash between.
 * Renders either a large selectable code (`shown`) or a single-input cell entry (`entry`).
 */
export function PairingCode(props: PairingCodeProps) {
  if (props.mode === 'shown') {
    return <ShownPairingCode code={props.code} codeRef={props.codeRef} onCopy={props.onCopy} />;
  }
  return <EntryPairingCode {...props} />;
}

function ShownPairingCode({
  code,
  codeRef,
  onCopy,
}: {
  code: string;
  codeRef?: RefObject<HTMLDivElement | null>;
  onCopy?: () => void;
}) {
  const internalRef = useRef<HTMLDivElement | null>(null);
  const containerRef = codeRef ?? internalRef;
  const chars = stripPairingChars(code).slice(0, PAIRING_CODE_LENGTH);
  const spoken = spokenPairingCode(code);

  function handleClick() {
    if (!onCopy) return;
    // Leave manual drag-selection alone instead of immediately replacing it with a copy action.
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.toString().trim()) {
      const anchor = selection.anchorNode;
      if (anchor && containerRef.current?.contains(anchor)) return;
    }
    onCopy();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!onCopy) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onCopy();
    }
  }

  return (
    <div
      aria-label={spoken}
      className={`pairing-code is-shown${onCopy ? ' is-clickable' : ''}`}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      ref={containerRef}
      role={onCopy ? 'button' : 'group'}
      tabIndex={onCopy ? 0 : undefined}
      title={onCopy ? 'click to copy code' : undefined}
    >
      <span aria-hidden="true" className="pairing-code-grid">
        {INDICES.slice(0, PAIRING_GROUP_SIZE).map((index) => (
          <span className="pairing-cell" key={index}>
            {chars[index] ?? ''}
          </span>
        ))}
        <span className="pairing-dash">-</span>
        {INDICES.slice(PAIRING_GROUP_SIZE).map((index) => (
          <span className="pairing-cell" key={index}>
            {chars[index] ?? ''}
          </span>
        ))}
      </span>
    </div>
  );
}

function EntryPairingCode({
  label = 'pairing code',
  disabled = false,
  autoFocus = false,
  error = null,
  errorNonce = 0,
  onComplete,
  onClearError,
}: Extract<PairingCodeProps, { mode: 'entry' }>) {
  const errorId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const cellRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const [state, setState] = useState<PairingCellState>(EMPTY_PAIRING_CELLS);
  const [focused, setFocused] = useState(false);
  const [selectionRange, setSelectionRange] = useState<PairingSelection | null>(null);
  const [shaking, setShaking] = useState(false);
  const lastSubmittedRef = useRef<string | null>(null);
  const lastErrorNonceRef = useRef(errorNonce);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  useEffect(() => {
    if (!autoFocus || disabled) return;
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [autoFocus, disabled]);

  // Keep the real input's caret aligned with our cell cursor whenever React updates the value.
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input || document.activeElement !== input) return;
    if (selectionRange && selectionRange.end > selectionRange.start) return;
    try {
      input.setSelectionRange(state.cursor, state.cursor);
    } catch {
      // Ignore in environments that do not support selection ranges on the input.
    }
  }, [state, selectionRange]);

  // A rejected code shakes the cells briefly, empties them and returns focus for another try.
  useEffect(() => {
    if (errorNonce === lastErrorNonceRef.current) return;
    lastErrorNonceRef.current = errorNonce;
    lastSubmittedRef.current = null;
    setState(EMPTY_PAIRING_CELLS);
    setSelectionRange(null);
    setShaking(true);
    const timer = window.setTimeout(() => setShaking(false), 380);
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => {
      window.clearTimeout(timer);
      window.cancelAnimationFrame(frame);
    };
  }, [errorNonce]);

  function currentSelection(): PairingSelection {
    const input = inputRef.current;
    if (input && input.selectionStart !== null && input.selectionEnd !== null) {
      return { start: input.selectionStart, end: input.selectionEnd };
    }
    return { start: state.cursor, end: state.cursor };
  }

  function commit(next: PairingCellState) {
    setState(next);
    setSelectionRange(null);
    if (next.value.length > 0 && error) {
      onClearError?.();
    }
    if (next.value.length < PAIRING_CODE_LENGTH) {
      lastSubmittedRef.current = null;
      return;
    }
    if (!disabled) {
      const formatted = formatPairingCode(next.value);
      if (lastSubmittedRef.current !== formatted) {
        lastSubmittedRef.current = formatted;
        onCompleteRef.current(formatted);
      }
    }
  }

  function handleChange(event: ChangeEvent<HTMLInputElement>) {
    if (disabled) return;
    const next = reconcilePairingInput(state, event.target.value, event.target.selectionStart);
    commit(next);
  }

  function handlePaste(event: ClipboardEvent<HTMLInputElement>) {
    if (disabled) return;
    event.preventDefault();
    const pasted = event.clipboardData.getData('text');
    commit(pasteIntoPairingCells(state, pasted, currentSelection()));
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (disabled || event.nativeEvent.isComposing) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;

    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      setSelectionRange(null);
      setState((current) => movePairingCursor(current, 'left'));
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      setSelectionRange(null);
      setState((current) => movePairingCursor(current, 'right'));
    } else if (event.key === 'Home') {
      event.preventDefault();
      setSelectionRange(null);
      setState((current) => movePairingCursor(current, 'home'));
    } else if (event.key === 'End') {
      event.preventDefault();
      setSelectionRange(null);
      setState((current) => movePairingCursor(current, 'end'));
    } else if (event.key === 'Backspace') {
      event.preventDefault();
      commit(backspacePairingCells(state, currentSelection()));
    } else if (event.key === 'Delete') {
      event.preventDefault();
      commit(deletePairingCells(state, currentSelection()));
    }
  }

  function handleClick(event: MouseEvent<HTMLInputElement>) {
    if (disabled) return;
    // Map a click/tap anywhere on the overlaid input to the cell underneath so editing in the middle works naturally.
    let targetIndex = state.value.length;
    for (let index = 0; index < PAIRING_CODE_LENGTH; index += 1) {
      const box = cellRefs.current[index]?.getBoundingClientRect();
      if (!box) continue;
      if (event.clientX >= box.left && event.clientX <= box.right) {
        targetIndex = Math.min(index, state.value.length);
        break;
      }
      if (event.clientX < box.left) {
        targetIndex = Math.min(index, state.value.length);
        break;
      }
    }
    setSelectionRange(null);
    setState((current) => ({ ...current, cursor: targetIndex }));
  }

  function handleSelect() {
    const input = inputRef.current;
    if (!input || input.selectionStart === null || input.selectionEnd === null) return;
    if (input.selectionEnd > input.selectionStart) {
      setSelectionRange({ start: input.selectionStart, end: input.selectionEnd });
    } else {
      setSelectionRange(null);
    }
  }

  const activeCell = focused && !disabled ? Math.min(state.cursor, PAIRING_CODE_LENGTH - 1) : -1;

  function renderCell(index: number) {
    const char = state.value[index] ?? '';
    const isSelected = Boolean(
      focused &&
        selectionRange &&
        selectionRange.end > selectionRange.start &&
        index >= selectionRange.start &&
        index < selectionRange.end,
    );
    const isActive = !isSelected && index === activeCell;
    return (
      <span
        className={`pairing-cell${char ? ' is-filled' : ''}${isActive ? ' is-active' : ''}${
          isSelected ? ' is-selected' : ''
        }`}
        key={index}
        ref={(node) => {
          cellRefs.current[index] = node;
        }}
      >
        {char}
      </span>
    );
  }

  return (
    <div className="pairing-code-wrap">
      <div className={`pairing-code is-entry${focused ? ' is-focused' : ''}${shaking ? ' is-shaking' : ''}${disabled ? ' is-disabled' : ''}`}>
        {/* One real text input over the drawn cells: screen readers, password managers and mobile keyboards see a single field. */}
        <input
          aria-describedby={error ? errorId : undefined}
          aria-invalid={error ? true : undefined}
          aria-label={label}
          autoCapitalize="characters"
          autoComplete="one-time-code"
          autoCorrect="off"
          className="pairing-code-input"
          disabled={disabled}
          enterKeyHint="go"
          inputMode="text"
          onBlur={() => {
            setFocused(false);
            setSelectionRange(null);
          }}
          onChange={handleChange}
          onClick={handleClick}
          onFocus={() => setFocused(true)}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          onSelect={handleSelect}
          ref={inputRef}
          spellCheck={false}
          type="text"
          value={state.value}
        />
        <span aria-hidden="true" className="pairing-code-grid">
          {INDICES.slice(0, PAIRING_GROUP_SIZE).map(renderCell)}
          <span className="pairing-dash">-</span>
          {INDICES.slice(PAIRING_GROUP_SIZE).map(renderCell)}
        </span>
      </div>
      {error ? (
        <p className="pairing-code-error" id={errorId} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
