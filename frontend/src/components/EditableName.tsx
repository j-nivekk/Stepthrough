import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { lowerOutsideQuotes } from '../lib/formatters';
import { joinFilename, splitFilename } from '../lib/utils';

export interface EditableNameProps {
  /** Allow clearing the field to save an empty string (e.g. removing a run's custom name). */
  allowEmpty?: boolean;
  buttonClassName?: string;
  containerClassName?: string;
  disabled?: boolean;
  displayButtonClassName?: string;
  /** Optional extra classes on the inline edit wrapper (e.g. a field wrapper with a save button inside). */
  editClassName?: string;
  editRequestToken?: number | string | null;
  inputClassName?: string;
  lockedExtension?: boolean;
  maxLength?: number;
  onDisplayClick?: () => void;
  /** Called whenever inline editing begins or ends (including on unmount), for shared-account presence. */
  onEditingChange?: (editing: boolean) => void;
  onSave: (nextValue: string, previousValue: string) => Promise<void> | void;
  renameLabel: string;
  /** Double-clicking the name starts renaming too (for names that a click does not open). */
  renameOnDoubleClick?: boolean;
  saveButtonClassName?: string;
  /** When set, renders a save button inside the edit wrapper; elsewhere the component stays unchanged. */
  saveLabel?: string;
  showRenameButton?: boolean;
  textClassName?: string;
  /** Optional inline mark placed right after the text, kept together with its last word on wrap. */
  textSuffix?: ReactNode;
  value: string;
}

// Cap the unbreakable tail so a single very long word can still wrap instead of overflowing its row.
const MAX_NOWRAP_TAIL = 16;

/** The last word apart, or the end of a very long one. */
function splitNameTail(value: string): [string, string] {
  const name = value.trimEnd();
  const word = name.slice(name.search(/\S+$/));
  const tail = word.length <= MAX_NOWRAP_TAIL ? word : Array.from(word).slice(-3).join('');
  return [name.slice(0, name.length - tail.length), tail];
}

export function EditableName({
  allowEmpty = false,
  buttonClassName,
  containerClassName,
  disabled = false,
  displayButtonClassName,
  editClassName,
  editRequestToken,
  inputClassName,
  lockedExtension = false,
  maxLength,
  onDisplayClick,
  onEditingChange,
  onSave,
  renameLabel,
  renameOnDoubleClick = false,
  saveButtonClassName,
  saveLabel,
  showRenameButton = true,
  textClassName,
  textSuffix,
  value,
}: EditableNameProps) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [isEditing, setIsEditing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [originalValue, setOriginalValue] = useState(value);
  const saving = useRef(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const onEditingChangeRef = useRef(onEditingChange);
  onEditingChangeRef.current = onEditingChange;
  const wasEditingRef = useRef(false);
  const editValue = isEditing ? originalValue : value;
  const { base, extension } = useMemo(
    () => (lockedExtension ? splitFilename(editValue) : { base: editValue, extension: '' }),
    [lockedExtension, editValue],
  );

  useEffect(() => {
    if (wasEditingRef.current !== isEditing) {
      wasEditingRef.current = isEditing;
      onEditingChangeRef.current?.(isEditing);
    }
  }, [isEditing]);

  useEffect(() => {
    return () => {
      if (wasEditingRef.current) {
        wasEditingRef.current = false;
        onEditingChangeRef.current?.(false);
      }
    };
  }, []);

  useEffect(() => {
    if (!isEditing) {
      setDraft(base);
      setError('');
      return;
    }
    setDraft(base);
    setError('');
  }, [base, isEditing]);

  useEffect(() => {
    if (!isEditing) {
      return;
    }
    const rafId = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [isEditing]);

  useEffect(() => {
    if (editRequestToken == null || disabled) {
      return;
    }
    startEditing();
  }, [disabled, editRequestToken]);

  function startEditing() {
    setOriginalValue(value);
    setIsEditing(true);
  }

  async function commitRename() {
    if (saving.current) return false;
    const nextBase = draft.trim();
    if (!nextBase && !allowEmpty) {
      setError('name required');
      return false;
    }

    const nextValue = lockedExtension ? joinFilename(nextBase, extension) : nextBase;
    if (nextValue === originalValue) {
      setIsEditing(false);
      setError('');
      return true;
    }

    saving.current = true;
    setIsSaving(true);
    try {
      await onSave(nextValue, originalValue);
      setIsEditing(false);
      setError('');
      return true;
    } catch (renameError) {
      setError(renameError instanceof Error ? lowerOutsideQuotes(renameError.message) : 'could not rename.');
      return false;
    } finally {
      saving.current = false;
      setIsSaving(false);
    }
  }

  const canDoubleClick = renameOnDoubleClick && !disabled;
  const [head, tail] = textSuffix ? splitNameTail(value) : [value, ''];
  const shownValue = (
    <>
      {head}
      {textSuffix ? (
        <span className="editable-name-tail">
          {tail}
          {textSuffix}
        </span>
      ) : null}
    </>
  );
  const rootClassName = [
    'editable-name',
    containerClassName,
    isEditing ? 'editable-name-editing' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={rootClassName}>
      {isEditing ? (
        <div className={editClassName ? `editable-name-edit ${editClassName}` : 'editable-name-edit'}>
          <input
            aria-label={renameLabel}
            className={inputClassName ? `editable-name-input ${inputClassName}` : 'editable-name-input'}
            disabled={isSaving}
            maxLength={maxLength}
            onBlur={() => {
              void commitRename();
            }}
            onChange={(event) => {
              setDraft(event.target.value);
              if (error) {
                setError('');
              }
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                void commitRename();
                return;
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                setDraft(base);
                setError('');
                setIsEditing(false);
              }
            }}
            ref={inputRef}
            type="text"
            value={draft}
          />
          {lockedExtension && extension ? <span className="editable-name-suffix">{extension}</span> : null}
          {saveLabel ? (
            <button
              className={saveButtonClassName ?? 'analysis-pill success'}
              disabled={isSaving}
              onClick={() => void commitRename()}
              // Keep the input focused until click runs so blur does not trigger a second save.
              onMouseDown={(event) => event.preventDefault()}
              onPointerDown={(event) => event.preventDefault()}
              type="button"
            >
              {saveLabel}
            </button>
          ) : null}
        </div>
      ) : (
        <>
          {onDisplayClick ? (
            <button
              className={
                displayButtonClassName
                  ? `editable-name-display-button ${displayButtonClassName}`
                  : 'editable-name-display-button'
              }
              onClick={onDisplayClick}
              type="button"
            >
              <span
                className={textClassName ? `editable-name-text ${textClassName}` : 'editable-name-text'}
                title={value}
              >
                {shownValue}
              </span>
            </button>
          ) : (
            <span
              className={textClassName ? `editable-name-text ${textClassName}` : 'editable-name-text'}
              onDoubleClick={canDoubleClick ? startEditing : undefined}
              // The second press would select a word of the name just before the field takes its place.
              onMouseDown={canDoubleClick ? (event) => event.detail > 1 && event.preventDefault() : undefined}
              title={value}
            >
              {shownValue}
            </span>
          )}
          {showRenameButton ? (
            <button
              className={buttonClassName ? `editable-name-button ${buttonClassName}` : 'editable-name-button'}
              disabled={disabled}
              onClick={startEditing}
              type="button"
            >
              rename
            </button>
          ) : null}
        </>
      )}
      {error ? <span className="editable-name-error">{error}</span> : null}
    </div>
  );
}
