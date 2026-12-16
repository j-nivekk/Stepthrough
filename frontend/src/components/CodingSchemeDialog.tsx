import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';

import {
  ApiError,
  createCodingDimension,
  createCodingTag,
  deleteCodingDimension,
  deleteCodingTag,
  downloadCodebook,
  updateCodingDimension,
  updateCodingTag,
} from '../api';
import { useLive } from '../features/live/LiveProvider';
import {
  DESCRIPTION_MAX,
  DIMENSION_NAME_MAX,
  SHORT_NAME_MAX,
  TAG_NAME_MAX,
  clearIfUnchanged,
  isSchemeRefusal,
  moveDimensionInScheme,
  moveTagInScheme,
  reconcileSavedDraft,
  validateDimensionName,
  validateTagName,
} from '../lib/coding';
import { lowerOutsideQuotes } from '../lib/formatters';
import { schemeItemEditor } from '../lib/live';
import { isCommandBarInput } from '../lib/utils';
import type { CodingDimension, CodingScheme, CodingTag } from '../types';
import { EDITED_ELSEWHERE } from './CandidateCard';
import { useConfirm, type ConfirmRequest } from './ConfirmDialog';
import { EditableName } from './EditableName';
import { useSortByDrag, type DragGripHandlers } from './useSortByDrag';

export interface CodingSchemeDialogProps {
  projectId: string;
  scheme: CodingScheme;
  loading: boolean;
  loadError: string | null;
  onSchemeChange: (projectId: string, scheme: CodingScheme, options?: { deleted?: boolean }) => Promise<void> | void;
  onSchemeRefusal: (projectId: string) => void;
  onMovingChange: (moving: boolean) => void;
  onClose: () => void;
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])';

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? lowerOutsideQuotes(error.message) : fallback;
}

function conflictDescriptionError(error: ApiError, typed: string): string {
  return lowerOutsideQuotes(typed ? `${error.message} Your text: “${typed}”` : error.message);
}

/**
 * Shared-account editing presence for one dimension or tag: claims the item while this browser is renaming or
 * describing it, releases when done or unmounted, and reports when another browser holds it. Someone already
 * typing when another browser turns out to have been first keeps typing; the server settles it.
 */
function useSchemeItemEditing(projectId: string, itemId: string) {
  const { enabled, clientId, presence, setPresence } = useLive();
  const [renaming, setRenaming] = useState(false);
  const [shortNaming, setShortNaming] = useState(false);
  const [describing, setDescribing] = useState(false);
  const editingHere = renaming || shortNaming || describing;

  const editor = enabled ? schemeItemEditor(presence, projectId, itemId) : null;
  const heldElsewhere = editor !== null && editor !== clientId;
  const lockedElsewhere = heldElsewhere && !editingHere;

  const key = `editing_scheme:${itemId}`;
  useEffect(() => {
    if (editingHere) {
      setPresence(key, { kind: 'editing_scheme', project_id: projectId, item_id: itemId });
    } else {
      setPresence(key, null);
    }
  }, [editingHere, itemId, key, projectId, setPresence]);

  useEffect(() => () => setPresence(key, null), [key, setPresence]);

  return {
    lockedElsewhere,
    onRenamingChange: setRenaming,
    onShortNamingChange: setShortNaming,
    onDescribingChange: setDescribing,
  };
}

/**
 * Shared draft, optimistic save and 409 conflict handling for inline dimension text fields
 * (short name and description). Live reloads update the field only while it is untouched.
 */
function useDimensionTextField({
  projectId,
  savedValue,
  clean,
  lockedElsewhere,
  save,
  fallbackError,
  onSchemeChange,
  onSchemeRefusal,
}: {
  projectId: string;
  savedValue: string;
  clean: (raw: string) => string;
  lockedElsewhere: boolean;
  save: (next: string | null, previous: string) => Promise<CodingScheme>;
  fallbackError: string;
  onSchemeChange: (projectId: string, scheme: CodingScheme) => Promise<void> | void;
  onSchemeRefusal: (projectId: string) => void;
}) {
  const [draft, setDraft] = useState(savedValue);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const draftRef = useRef(savedValue);
  const baseRef = useRef(savedValue);
  const typingRef = useRef(false);
  const savingRef = useRef(false);

  useEffect(() => {
    if (!typingRef.current) {
      baseRef.current = savedValue;
      draftRef.current = savedValue;
      setDraft(savedValue);
    }
  }, [savedValue]);

  function onChange(value: string) {
    if (lockedElsewhere) return;
    typingRef.current = true;
    draftRef.current = value;
    setDraft(value);
    if (error) setError('');
  }

  async function commit() {
    if (savingRef.current) return;
    const sent = draftRef.current;
    const typed = clean(sent);
    const current = clean(savedValue);
    const previous = baseRef.current;
    if (typed === current) {
      typingRef.current = false;
      baseRef.current = savedValue;
      draftRef.current = savedValue;
      setDraft(savedValue);
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setError('');
    try {
      const updated = await save(typed || null, previous);
      // The field stays editable while saving: keep any text typed since pressing save, rebased on what just saved.
      const next = reconcileSavedDraft(draftRef.current, sent, typed);
      typingRef.current = next.typing;
      baseRef.current = next.base;
      draftRef.current = next.draft;
      setDraft(next.draft);
      await onSchemeChange(projectId, updated);
    } catch (saveError) {
      if (saveError instanceof ApiError && saveError.status === 409) {
        // Put the current saved text back in the field (and reload the latest), keeping what was typed in the message.
        const lost = clean(draftRef.current) || typed;
        typingRef.current = false;
        baseRef.current = savedValue;
        draftRef.current = savedValue;
        setDraft(savedValue);
        onSchemeRefusal(projectId);
        setError(conflictDescriptionError(saveError, lost));
      } else {
        if (isSchemeRefusal(saveError)) onSchemeRefusal(projectId);
        setError(errorText(saveError, fallbackError));
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  function cancel(): boolean {
    if (draftRef.current === savedValue) return false;
    typingRef.current = false;
    baseRef.current = savedValue;
    draftRef.current = savedValue;
    setDraft(savedValue);
    if (error) setError('');
    return true;
  }

  const dirty = clean(draft) !== clean(savedValue);
  return { draft, saving, error, dirty, onChange, commit, cancel };
}

/** Six-dot grip: dragged with the pointer, or moved with the arrow keys when it has the focus. It is never
 *  really disabled, as that would lose the focus between two presses; a move that cannot start is ignored. */
function DragGrip({
  disabled,
  dragging,
  handlers,
  index,
  label,
  onMove,
  total,
}: {
  disabled: boolean;
  dragging: boolean;
  handlers: DragGripHandlers;
  index: number;
  label: string;
  onMove: (toIndex: number) => void;
  total: number;
}) {
  const gripRef = useRef<HTMLButtonElement | null>(null);
  const movedByKeyRef = useRef(false);

  // Follow a row that the arrow keys moved out of the visible part of the dialog.
  useEffect(() => {
    if (!movedByKeyRef.current) return;
    movedByKeyRef.current = false;
    gripRef.current?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  return (
    <button
      aria-disabled={disabled}
      aria-label={`move ${label}, ${index + 1} of ${total}`}
      className={`coding-scheme-grip ${dragging ? 'is-dragging' : ''} ${disabled ? 'is-disabled' : ''}`}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
        event.preventDefault();
        const toIndex = index + (event.key === 'ArrowUp' ? -1 : 1);
        if (disabled || dragging || toIndex < 0 || toIndex >= total) return;
        movedByKeyRef.current = true;
        onMove(toIndex);
      }}
      onLostPointerCapture={handlers.onLostPointerCapture}
      onPointerCancel={handlers.onPointerCancel}
      onPointerDown={disabled ? undefined : handlers.onPointerDown}
      onPointerMove={handlers.onPointerMove}
      onPointerUp={handlers.onPointerUp}
      ref={gripRef}
      title="drag to sort, or use the arrow keys"
      type="button"
    >
      <svg aria-hidden="true" fill="currentColor" height="12" viewBox="0 0 10 14" width="9">
        <circle cx="3" cy="2.5" r="1.15" />
        <circle cx="7" cy="2.5" r="1.15" />
        <circle cx="3" cy="7" r="1.15" />
        <circle cx="7" cy="7" r="1.15" />
        <circle cx="3" cy="11.5" r="1.15" />
        <circle cx="7" cy="11.5" r="1.15" />
      </svg>
    </button>
  );
}

/**
 * Modal dialog for editing a project's coding scheme: ordered dimensions (name, description,
 * one-tag or several-tags per step, export column, reorder, delete) and each dimension's ordered tags.
 * Every change saves at once; refusals appear beside the control they concern.
 */
export function CodingSchemeDialog({
  projectId,
  scheme,
  loading,
  loadError,
  onSchemeChange,
  onSchemeRefusal,
  onMovingChange,
  onClose,
}: CodingSchemeDialogProps) {
  const titleId = useId();
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const scrollBodyRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const newDimInputRef = useRef<HTMLInputElement | null>(null);
  const confirmingRef = useRef(false);
  const sortingRef = useRef(false);
  const movingRef = useRef(false);
  const { confirm, dialog: confirmDialog } = useConfirm();
  const queryClient = useQueryClient();

  const [newDimName, setNewDimName] = useState('');
  const [addingDim, setAddingDim] = useState(false);
  const [newDimError, setNewDimError] = useState('');
  const [downloadingCodebook, setDownloadingCodebook] = useState(false);
  const [codebookError, setCodebookError] = useState('');
  const [sorting, setSorting] = useState(false);
  const [moving, setMoving] = useState(false);
  /** Refused moves, by the id of the dimension or tag. */
  const [moveErrors, setMoveErrors] = useState<Record<string, string>>({});

  const schemeRef = useRef(scheme);
  schemeRef.current = scheme;

  const handleSortingChange = useCallback((active: boolean) => {
    sortingRef.current = active;
    setSorting(active);
  }, []);

  useEffect(() => () => onMovingChange(false), [onMovingChange]);

  // Shows the new order at once and then saves it; only one move saves at a time.
  const saveMove = useCallback(
    async (
      itemId: string,
      reorder: (scheme: CodingScheme) => CodingScheme,
      send: (before: CodingScheme) => Promise<CodingScheme>,
      fallback: string,
    ) => {
      if (movingRef.current || reorder(schemeRef.current) === schemeRef.current) return;
      const queryKey = ['coding-scheme', projectId];
      movingRef.current = true;
      onMovingChange(true);
      setMoving(true);
      setMoveErrors(({ [itemId]: _cleared, ...others }) => others);
      // A reload already on its way would put the old order back while the new one is being saved.
      await queryClient.cancelQueries({ queryKey });
      const before = schemeRef.current;
      queryClient.setQueryData<CodingScheme>(queryKey, reorder(before));
      try {
        const updated = await send(before);
        await onSchemeChange(projectId, updated);
      } catch (error) {
        queryClient.setQueryData<CodingScheme>(queryKey, before);
        // The refusal may mean that the scheme was changed elsewhere, so look at what it is now.
        onSchemeRefusal(projectId);
        setMoveErrors((current) => ({ ...current, [itemId]: errorText(error, fallback) }));
      } finally {
        movingRef.current = false;
        onMovingChange(false);
        setMoving(false);
      }
    },
    [onMovingChange, onSchemeChange, onSchemeRefusal, projectId, queryClient],
  );

  const handleMoveDimension = (dimensionId: string, position: number) =>
    void saveMove(
      dimensionId,
      (current) => moveDimensionInScheme(current, dimensionId, position),
      (before) =>
        updateCodingDimension(projectId, dimensionId, {
          position,
          previous_order: before.dimensions.map((dimension) => dimension.id),
        }),
      'could not move the dimension.',
    );

  const handleMoveTag = (dimensionId: string, tagId: string, position: number) =>
    void saveMove(
      tagId,
      (current) => moveTagInScheme(current, dimensionId, tagId, position),
      (before) =>
        updateCodingTag(projectId, tagId, {
          position,
          previous_order: (before.dimensions.find((dimension) => dimension.id === dimensionId)?.tags ?? []).map(
            (tag) => tag.id,
          ),
        }),
      'could not move the tag.',
    );

  const dimensionIds = useMemo(() => scheme.dimensions.map((dimension) => dimension.id), [scheme.dimensions]);
  const dimensionDrag = useSortByDrag({
    itemIds: dimensionIds,
    scrollContainerRef: scrollBodyRef,
    disabled: moving,
    onMove: handleMoveDimension,
    onDraggingChange: handleSortingChange,
  });

  async function askConfirm(request: ConfirmRequest): Promise<boolean> {
    confirmingRef.current = true;
    try {
      return await confirm(request);
    } finally {
      confirmingRef.current = false;
    }
  }

  // Shared handler for Esc (close, unless cancelled by inline edit, confirm, or command bar) and
  // Tab (keep focus inside the modal), used both on the overlay and on window (when focus lands on body).
  const handleModalKeyDown = useCallback(
    (event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'defaultPrevented' | 'preventDefault' | 'stopPropagation' | 'target'>) => {
      if (confirmingRef.current || isCommandBarInput(event.target)) return;
      if (event.key === 'Escape') {
        if (event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key === 'Tab') {
        const container = dialogRef.current;
        if (!container) return;
        const stops = [...container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter(
          (element) => element.getClientRects().length > 0,
        );
        if (!stops.length) return;
        event.preventDefault();
        const here = stops.indexOf(document.activeElement as HTMLElement);
        const next =
          here < 0
            ? event.shiftKey
              ? stops.length - 1
              : 0
            : (here + (event.shiftKey ? -1 : 1) + stops.length) % stops.length;
        stops[next]?.focus();
      }
    },
    [onClose],
  );

  // Move focus into the modal on open, and restore it when the dialog closes.
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (scheme.dimensions.length === 0) {
      newDimInputRef.current?.focus();
    } else {
      closeButtonRef.current?.focus();
    }
    return () => {
      previous?.focus?.();
    };
    // Run once on mount/unmount so focus does not jump while editing dimensions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Fallback for when focus is outside the overlay (e.g. on document.body after a focused button becomes disabled).
  useEffect(() => {
    function onWindowKeyDown(event: KeyboardEvent) {
      if (event.target instanceof Node && overlayRef.current?.contains(event.target)) return;
      handleModalKeyDown(event);
    }
    window.addEventListener('keydown', onWindowKeyDown);
    return () => window.removeEventListener('keydown', onWindowKeyDown);
  }, [handleModalKeyDown]);

  async function handleAddDimension(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (addingDim) return;
    const sent = newDimName;
    const checked = validateDimensionName(scheme, sent);
    if ('problem' in checked) {
      setNewDimError(checked.problem);
      return;
    }
    setAddingDim(true);
    setNewDimError('');
    try {
      const updated = await createCodingDimension(projectId, { name: checked.name });
      await onSchemeChange(projectId, updated);
      setNewDimName((current) => clearIfUnchanged(current, sent));
      window.requestAnimationFrame(() => newDimInputRef.current?.focus());
    } catch (error) {
      if (isSchemeRefusal(error)) onSchemeRefusal(projectId);
      setNewDimError(errorText(error, 'could not add the dimension.'));
    } finally {
      setAddingDim(false);
    }
  }

  async function handleDownloadCodebook() {
    if (downloadingCodebook || scheme.dimensions.length === 0) return;
    setDownloadingCodebook(true);
    setCodebookError('');
    try {
      await downloadCodebook(projectId);
    } catch (error) {
      setCodebookError(errorText(error, 'could not download the codebook.'));
    } finally {
      setDownloadingCodebook(false);
    }
  }

  const content = (
    <>
      <div
        className={`confirm-overlay coding-scheme-overlay ${sorting ? 'is-sorting' : ''}`}
        onKeyDown={(event) => {
          handleModalKeyDown(event);
          event.stopPropagation();
          event.nativeEvent.stopPropagation();
        }}
        onPointerDown={(event) => {
          if (event.target === event.currentTarget && !confirmingRef.current && !sortingRef.current) onClose();
        }}
        ref={overlayRef}
      >
        <div
          aria-labelledby={titleId}
          aria-modal="true"
          className="confirm-dialog coding-scheme-dialog"
          ref={dialogRef}
          role="dialog"
        >
          <div className="coding-scheme-header">
            <div>
              <h2 className="coding-scheme-title" id={titleId}>
                coding scheme
              </h2>
              <p className="coding-scheme-intro">
                each dimension becomes a column in the csv export.
              </p>
              {codebookError ? (
                <p className="editable-name-error" role="alert">
                  {codebookError}
                </p>
              ) : null}
            </div>
            <div className="coding-scheme-header-actions">
              {scheme.dimensions.length > 0 ? (
                <button
                  className="analysis-task-link subtle"
                  disabled={downloadingCodebook}
                  onClick={() => void handleDownloadCodebook()}
                  type="button"
                >
                  {downloadingCodebook ? 'downloading…' : 'download codebook'}
                </button>
              ) : null}
              <button
                aria-label="close coding scheme"
                className="coding-scheme-close"
                onClick={onClose}
                ref={closeButtonRef}
                type="button"
              >
                ×
              </button>
            </div>
          </div>

          <div className="coding-scheme-body" ref={scrollBodyRef}>
            {loading && scheme.dimensions.length === 0 ? (
              <p className="coding-scheme-empty">loading coding scheme…</p>
            ) : loadError ? (
              <p className="editable-name-error" role="alert">
                {loadError}
              </p>
            ) : scheme.dimensions.length === 0 ? (
              <p className="coding-scheme-empty">
                no dimensions yet. add one below to start tagging steps.
              </p>
            ) : (
              <div className="coding-scheme-dimensions">
                {scheme.dimensions.map((dimension, index) => (
                  <DimensionSection
                    dimension={dimension}
                    dropEdge={
                      dimensionDrag.dropIndicator?.index === index ? dimensionDrag.dropIndicator.edge : null
                    }
                    grip={scheme.dimensions.length > 1 ? dimensionDrag.gripProps(dimension.id, index) : null}
                    index={index}
                    isDragged={dimensionDrag.draggedIndex === index}
                    key={dimension.id}
                    moveError={moveErrors[dimension.id] ?? ''}
                    moving={moving}
                    onConfirm={askConfirm}
                    onMoveDimension={(toIndex) => handleMoveDimension(dimension.id, toIndex)}
                    onMoveTag={(tagId, toIndex) => handleMoveTag(dimension.id, tagId, toIndex)}
                    onSchemeChange={onSchemeChange}
                    onSchemeRefusal={onSchemeRefusal}
                    onSortingChange={handleSortingChange}
                    projectId={projectId}
                    scheme={scheme}
                    scrollBodyRef={scrollBodyRef}
                    sectionRef={dimensionDrag.setItemRef(dimension.id)}
                    moveErrors={moveErrors}
                    total={scheme.dimensions.length}
                  />
                ))}
              </div>
            )}
          </div>

          <form className="coding-scheme-new-dim" onSubmit={(event) => void handleAddDimension(event)}>
            <div className="coding-scheme-field coding-scheme-field-lg">
              <input
                aria-label="new dimension name"
                className="coding-scheme-field-input"
                maxLength={DIMENSION_NAME_MAX}
                onChange={(event) => {
                  setNewDimName(event.target.value);
                  if (newDimError) setNewDimError('');
                }}
                placeholder="new dimension, e.g. type of post"
                ref={newDimInputRef}
                type="text"
                value={newDimName}
              />
              <button
                className="analysis-pill success coding-scheme-field-btn"
                disabled={addingDim || !newDimName.trim()}
                onMouseDown={(event) => event.preventDefault()}
                onPointerDown={(event) => event.preventDefault()}
                type="submit"
              >
                add dimension
              </button>
            </div>
            {newDimError ? (
              <span className="editable-name-error" role="alert">
                {newDimError}
              </span>
            ) : null}
          </form>
        </div>
      </div>
      {confirmDialog}
    </>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
}

interface DimensionSectionProps {
  projectId: string;
  scheme: CodingScheme;
  dimension: CodingDimension;
  index: number;
  total: number;
  moving: boolean;
  moveError: string;
  moveErrors: Record<string, string>;
  grip: DragGripHandlers | null;
  isDragged: boolean;
  dropEdge: 'before' | 'after' | null;
  sectionRef: (node: HTMLElement | null) => void;
  scrollBodyRef: RefObject<HTMLElement | null>;
  onConfirm: (request: ConfirmRequest) => Promise<boolean>;
  onMoveDimension: (toIndex: number) => void;
  onMoveTag: (tagId: string, toIndex: number) => void;
  onSchemeChange: (projectId: string, scheme: CodingScheme, options?: { deleted?: boolean }) => Promise<void> | void;
  onSchemeRefusal: (projectId: string) => void;
  onSortingChange: (active: boolean) => void;
}

function DimensionSection({
  projectId,
  scheme,
  dimension,
  index,
  total,
  moving,
  moveError,
  moveErrors,
  grip,
  isDragged,
  dropEdge,
  sectionRef,
  scrollBodyRef,
  onConfirm,
  onMoveDimension,
  onMoveTag,
  onSchemeChange,
  onSchemeRefusal,
  onSortingChange,
}: DimensionSectionProps) {
  const live = useLive();
  const dimEditing = useSchemeItemEditing(projectId, dimension.id);
  const [modeError, setModeError] = useState('');
  const [dimError, setDimError] = useState('');
  const [busy, setBusy] = useState(false);

  const [newTagName, setNewTagName] = useState('');
  const [addingTag, setAddingTag] = useState(false);
  const [addTagError, setAddTagError] = useState('');
  const addTagInputRef = useRef<HTMLInputElement | null>(null);

  const shortNameField = useDimensionTextField({
    projectId,
    savedValue: dimension.short_name ?? '',
    clean: (raw) => raw.trim().replace(/\s+/g, ' '),
    lockedElsewhere: dimEditing.lockedElsewhere,
    save: (next, previous) =>
      updateCodingDimension(projectId, dimension.id, {
        short_name: next,
        previous_short_name: previous,
      }),
    fallbackError: 'could not save the short name.',
    onSchemeChange,
    onSchemeRefusal,
  });

  const descField = useDimensionTextField({
    projectId,
    savedValue: dimension.description ?? '',
    clean: (raw) => raw.trim(),
    lockedElsewhere: dimEditing.lockedElsewhere,
    save: (next, previous) =>
      updateCodingDimension(projectId, dimension.id, {
        description: next,
        previous_description: previous,
      }),
    fallbackError: 'could not save the description.',
    onSchemeChange,
    onSchemeRefusal,
  });

  const tagIds = useMemo(() => dimension.tags.map((tag) => tag.id), [dimension.tags]);
  const tagDrag = useSortByDrag({
    itemIds: tagIds,
    scrollContainerRef: scrollBodyRef,
    disabled: moving,
    onMove: onMoveTag,
    onDraggingChange: onSortingChange,
  });

  async function saveName(nextName: string, previousName: string) {
    const checked = validateDimensionName(scheme, nextName, dimension.id);
    if ('problem' in checked) throw new Error(checked.problem);
    try {
      const updated = await updateCodingDimension(projectId, dimension.id, {
        name: checked.name,
        previous_name: previousName,
      });
      await onSchemeChange(projectId, updated);
    } catch (error) {
      if (isSchemeRefusal(error)) onSchemeRefusal(projectId);
      throw error;
    }
  }

  async function setMultiple(multiple: boolean) {
    if (dimension.multiple === multiple || busy) return;
    setBusy(true);
    setModeError('');
    try {
      const updated = await updateCodingDimension(projectId, dimension.id, { multiple });
      await onSchemeChange(projectId, updated);
    } catch (error) {
      if (isSchemeRefusal(error)) onSchemeRefusal(projectId);
      setModeError(errorText(error, 'could not change this setting.'));
    } finally {
      setBusy(false);
    }
  }

  async function removeDimension() {
    if (busy || moving || deleteLocked) return;
    const seenUses = dimension.tags.reduce((sum, tag) => sum + tag.step_count, 0);
    const seenTags = dimension.tags.length;
    const usedTags = dimension.tags.filter((tag) => tag.step_count > 0);
    if (usedTags.length > 0) {
      const maxSteps = Math.max(...usedTags.map((tag) => tag.step_count));
      const detail =
        !dimension.multiple || usedTags.length === 1
          ? `${seenUses === 1 ? '1 step in this project loses its tag' : `${seenUses} steps in this project lose their tags`} from this dimension. this cannot be undone.`
          : `at least ${maxSteps} ${maxSteps === 1 ? 'step' : 'steps'} in this project lose tags from this dimension. this cannot be undone.`;
      const confirmed = await onConfirm({
        message: `delete dimension "${dimension.name}"?`,
        detail,
        confirmLabel: 'delete',
        danger: true,
      });
      if (!confirmed) return;
    }
    setBusy(true);
    setDimError('');
    try {
      const updated = await deleteCodingDimension(projectId, dimension.id, {
        seen_uses: seenUses,
        seen_tags: seenTags,
      });
      await onSchemeChange(projectId, updated, { deleted: true });
    } catch (error) {
      if (isSchemeRefusal(error)) onSchemeRefusal(projectId);
      setDimError(errorText(error, 'could not delete the dimension.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleAddTag(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (addingTag) return;
    const sent = newTagName;
    const checked = validateTagName(dimension, sent);
    if ('problem' in checked) {
      setAddTagError(checked.problem);
      return;
    }
    setAddingTag(true);
    setAddTagError('');
    try {
      const updated = await createCodingTag(projectId, dimension.id, { name: checked.name });
      await onSchemeChange(projectId, updated);
      setNewTagName((current) => clearIfUnchanged(current, sent));
    } catch (error) {
      if (isSchemeRefusal(error)) onSchemeRefusal(projectId);
      setAddTagError(errorText(error, 'could not add the tag.'));
    } finally {
      setAddingTag(false);
      // Keep focus in the input so the researcher can type the next tag straight away.
      window.requestAnimationFrame(() => addTagInputRef.current?.focus());
    }
  }

  const anyTagEditedElsewhere =
    live.enabled &&
    dimension.tags.some((tag) => {
      const editor = schemeItemEditor(live.presence, projectId, tag.id);
      return editor !== null && editor !== live.clientId;
    });
  const deleteLocked = dimEditing.lockedElsewhere || anyTagEditedElsewhere;
  const shownDimError = dimError || moveError;

  return (
    <section
      className={`coding-scheme-dimension ${isDragged ? 'is-dragged' : ''} ${dropEdge === 'before' ? 'is-drop-before' : dropEdge === 'after' ? 'is-drop-after' : ''}`}
      ref={sectionRef}
    >
      <div className="coding-scheme-dim-top">
        {grip ? (
          <DragGrip
            disabled={busy || moving}
            dragging={isDragged}
            handlers={grip}
            index={index}
            label={`dimension ${dimension.name}`}
            onMove={onMoveDimension}
            total={total}
          />
        ) : null}
        <div className="coding-scheme-dim-name-wrap">
          <EditableName
            containerClassName="coding-scheme-editable"
            editClassName="coding-scheme-field coding-scheme-field-sm coding-scheme-rename-field"
            inputClassName="coding-scheme-field-input coding-scheme-dim-name-input"
            maxLength={DIMENSION_NAME_MAX}
            onEditingChange={dimEditing.onRenamingChange}
            onSave={(next, previous) => saveName(next, previous)}
            renameLabel={`rename dimension ${dimension.name}`}
            saveButtonClassName="analysis-pill success coding-scheme-field-btn"
            saveLabel="save"
            showRenameButton={!dimEditing.lockedElsewhere}
            textClassName="coding-scheme-dim-name"
            value={dimension.name}
          />
          {dimEditing.lockedElsewhere ? (
            <span className="live-pill coding-scheme-live-pill">{EDITED_ELSEWHERE}</span>
          ) : null}
          <code className="coding-scheme-column" title={`${dimension.column} (column name in the csv export)`}>
            {dimension.column}
          </code>
        </div>
        <div className="coding-scheme-row-actions">
          <button
            aria-label={`delete dimension ${dimension.name}`}
            className="analysis-task-link danger coding-scheme-delete-btn"
            disabled={busy || moving || deleteLocked}
            onClick={() => void removeDimension()}
            title={deleteLocked ? EDITED_ELSEWHERE : undefined}
            type="button"
          >
            delete
          </button>
        </div>
      </div>

      {shownDimError ? (
        <span className="editable-name-error" role="alert">
          {shownDimError}
        </span>
      ) : null}

      <div className="coding-scheme-dim-meta">
        <div className="coding-scheme-short-name-wrap">
          <div className={`coding-scheme-field coding-scheme-field-sm ${dimEditing.lockedElsewhere ? 'is-readonly' : ''}`}>
            <input
              aria-label={`short name of ${dimension.name}`}
              className="coding-scheme-field-input coding-scheme-desc-input"
              maxLength={SHORT_NAME_MAX}
              onBlur={() => {
                dimEditing.onShortNamingChange(false);
                if (!dimEditing.lockedElsewhere) void shortNameField.commit();
              }}
              onChange={(event) => shortNameField.onChange(event.target.value)}
              onFocus={() => {
                if (!dimEditing.lockedElsewhere) dimEditing.onShortNamingChange(true);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  event.currentTarget.blur();
                } else if (event.key === 'Escape' && shortNameField.cancel()) {
                  event.preventDefault();
                  event.stopPropagation();
                  event.currentTarget.blur();
                }
              }}
              placeholder="short name"
              readOnly={dimEditing.lockedElsewhere}
              title={dimEditing.lockedElsewhere ? EDITED_ELSEWHERE : 'shown before its tags on steps'}
              type="text"
              value={shortNameField.draft}
            />
            {shortNameField.dirty && !dimEditing.lockedElsewhere ? (
              <button
                className="analysis-pill success coding-scheme-field-btn"
                disabled={shortNameField.saving}
                onClick={() => void shortNameField.commit()}
                onMouseDown={(event) => event.preventDefault()}
                onPointerDown={(event) => event.preventDefault()}
                type="button"
              >
                save
              </button>
            ) : null}
          </div>
          {shortNameField.error ? (
            <span className="editable-name-error" role="alert">
              {shortNameField.error}
            </span>
          ) : null}
        </div>

        <div className="coding-scheme-desc-wrap">
          <div className={`coding-scheme-field coding-scheme-field-sm ${dimEditing.lockedElsewhere ? 'is-readonly' : ''}`}>
            <input
              aria-label={`description of ${dimension.name}`}
              className="coding-scheme-field-input coding-scheme-desc-input"
              maxLength={DESCRIPTION_MAX}
              onBlur={() => {
                dimEditing.onDescribingChange(false);
                if (!dimEditing.lockedElsewhere) void descField.commit();
              }}
              onChange={(event) => descField.onChange(event.target.value)}
              onFocus={() => {
                if (!dimEditing.lockedElsewhere) dimEditing.onDescribingChange(true);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  event.currentTarget.blur();
                } else if (event.key === 'Escape' && descField.cancel()) {
                  event.preventDefault();
                  event.stopPropagation();
                  event.currentTarget.blur();
                }
              }}
              placeholder="optional description"
              readOnly={dimEditing.lockedElsewhere}
              title={dimEditing.lockedElsewhere ? EDITED_ELSEWHERE : undefined}
              type="text"
              value={descField.draft}
            />
            {descField.dirty && !dimEditing.lockedElsewhere ? (
              <button
                className="analysis-pill success coding-scheme-field-btn"
                disabled={descField.saving}
                onClick={() => void descField.commit()}
                onMouseDown={(event) => event.preventDefault()}
                onPointerDown={(event) => event.preventDefault()}
                type="button"
              >
                save
              </button>
            ) : null}
          </div>
          {descField.error ? (
            <span className="editable-name-error" role="alert">
              {descField.error}
            </span>
          ) : null}
        </div>

        <div className="coding-scheme-mode-wrap">
          <div aria-label={`tags per step for ${dimension.name}`} className="coding-scheme-mode-switch" role="group">
            <button
              aria-pressed={dimension.multiple}
              className={`coding-scheme-mode-btn ${dimension.multiple ? 'active' : ''}`}
              disabled={busy}
              onClick={() => void setMultiple(true)}
              type="button"
            >
              several tags per step
            </button>
            <button
              aria-pressed={!dimension.multiple}
              className={`coding-scheme-mode-btn ${!dimension.multiple ? 'active' : ''}`}
              disabled={busy}
              onClick={() => void setMultiple(false)}
              type="button"
            >
              one tag per step
            </button>
          </div>
          {modeError ? (
            <span className="editable-name-error" role="alert">
              {modeError}
            </span>
          ) : null}
        </div>
      </div>

      <div className="coding-scheme-tags">
        {dimension.tags.map((tag, tagIndex) => (
          <TagRow
            dimension={dimension}
            dropEdge={tagDrag.dropIndicator?.index === tagIndex ? tagDrag.dropIndicator.edge : null}
            grip={dimension.tags.length > 1 ? tagDrag.gripProps(tag.id, tagIndex) : null}
            index={tagIndex}
            isDragged={tagDrag.draggedIndex === tagIndex}
            key={tag.id}
            moveError={moveErrors[tag.id] ?? ''}
            moving={moving}
            onConfirm={onConfirm}
            onMoveTag={(toIndex) => onMoveTag(tag.id, toIndex)}
            onSchemeChange={onSchemeChange}
            onSchemeRefusal={onSchemeRefusal}
            projectId={projectId}
            rowRef={tagDrag.setItemRef(tag.id)}
            tag={tag}
            total={dimension.tags.length}
          />
        ))}
      </div>

      <form className="coding-scheme-add-tag" onSubmit={(event) => void handleAddTag(event)}>
        <div className="coding-scheme-field coding-scheme-field-lg">
          <input
            aria-label={`add a tag to ${dimension.name}`}
            className="coding-scheme-field-input"
            maxLength={TAG_NAME_MAX}
            onChange={(event) => {
              setNewTagName(event.target.value);
              if (addTagError) setAddTagError('');
            }}
            placeholder="add a tag…"
            ref={addTagInputRef}
            type="text"
            value={newTagName}
          />
          <button
            className="analysis-pill success coding-scheme-field-btn"
            disabled={addingTag || !newTagName.trim()}
            onMouseDown={(event) => event.preventDefault()}
            onPointerDown={(event) => event.preventDefault()}
            type="submit"
          >
            add
          </button>
        </div>
        {addTagError ? (
          <span className="editable-name-error" role="alert">
            {addTagError}
          </span>
        ) : null}
      </form>
    </section>
  );
}

interface TagRowProps {
  projectId: string;
  dimension: CodingDimension;
  tag: CodingTag;
  index: number;
  total: number;
  moving: boolean;
  moveError: string;
  grip: DragGripHandlers | null;
  isDragged: boolean;
  dropEdge: 'before' | 'after' | null;
  rowRef: (node: HTMLElement | null) => void;
  onConfirm: (request: ConfirmRequest) => Promise<boolean>;
  onMoveTag: (toIndex: number) => void;
  onSchemeChange: (projectId: string, scheme: CodingScheme, options?: { deleted?: boolean }) => Promise<void> | void;
  onSchemeRefusal: (projectId: string) => void;
}

function TagRow({
  projectId,
  dimension,
  tag,
  index,
  total,
  moving,
  moveError,
  grip,
  isDragged,
  dropEdge,
  rowRef,
  onConfirm,
  onMoveTag,
  onSchemeChange,
  onSchemeRefusal,
}: TagRowProps) {
  const tagEditing = useSchemeItemEditing(projectId, tag.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [editingDesc, setEditingDesc] = useState(false);
  const [descDraft, setDescDraft] = useState(tag.description ?? '');
  const [savingDesc, setSavingDesc] = useState(false);
  const [descError, setDescError] = useState('');
  const descBaseRef = useRef(tag.description ?? '');
  const descTypingRef = useRef(false);
  const savingDescRef = useRef(false);
  const descInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const next = tag.description ?? '';
    if (!descTypingRef.current) {
      descBaseRef.current = next;
      setDescDraft(next);
    }
  }, [tag.description]);

  useEffect(() => {
    if (!editingDesc) {
      tagEditing.onDescribingChange(false);
      return;
    }
    const rafId = window.requestAnimationFrame(() => {
      descInputRef.current?.focus();
      descInputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [editingDesc, tagEditing.onDescribingChange]);

  async function saveName(nextName: string, previousName: string) {
    const checked = validateTagName(dimension, nextName, tag.id);
    if ('problem' in checked) throw new Error(checked.problem);
    try {
      const updated = await updateCodingTag(projectId, tag.id, {
        name: checked.name,
        previous_name: previousName,
      });
      await onSchemeChange(projectId, updated);
    } catch (saveError) {
      if (isSchemeRefusal(saveError)) onSchemeRefusal(projectId);
      throw saveError;
    }
  }

  async function commitDesc() {
    if (savingDescRef.current) return;
    const typed = descDraft.trim();
    const current = (tag.description ?? '').trim();
    const previousDescription = descBaseRef.current;
    if (typed === current) {
      descTypingRef.current = false;
      descBaseRef.current = tag.description ?? '';
      setDescDraft(tag.description ?? '');
      setDescError('');
      setEditingDesc(false);
      return;
    }
    savingDescRef.current = true;
    setSavingDesc(true);
    setDescError('');
    try {
      const updated = await updateCodingTag(projectId, tag.id, {
        description: typed || null,
        previous_description: previousDescription,
      });
      descTypingRef.current = false;
      descBaseRef.current = typed;
      await onSchemeChange(projectId, updated);
      setEditingDesc(false);
    } catch (saveError) {
      if (saveError instanceof ApiError && saveError.status === 409) {
        // Keep the field open with the server's current description and preserve what was typed in the message.
        descTypingRef.current = false;
        descBaseRef.current = tag.description ?? '';
        setDescDraft(tag.description ?? '');
        onSchemeRefusal(projectId);
        setDescError(conflictDescriptionError(saveError, typed));
      } else {
        if (isSchemeRefusal(saveError)) onSchemeRefusal(projectId);
        setDescError(errorText(saveError, 'could not save the description.'));
      }
    } finally {
      savingDescRef.current = false;
      setSavingDesc(false);
    }
  }

  async function removeTag() {
    if (busy || moving || tagEditing.lockedElsewhere) return;
    const seenUses = tag.step_count;
    if (seenUses > 0) {
      const confirmed = await onConfirm({
        message: `delete tag "${tag.name}"?`,
        detail: `${seenUses === 1 ? '1 step in this project loses' : `${seenUses} steps in this project lose`} this tag. this cannot be undone.`,
        confirmLabel: 'delete',
        danger: true,
      });
      if (!confirmed) return;
    }
    setBusy(true);
    setError('');
    try {
      const updated = await deleteCodingTag(projectId, tag.id, { seen_uses: seenUses });
      await onSchemeChange(projectId, updated, { deleted: true });
    } catch (deleteError) {
      if (isSchemeRefusal(deleteError)) onSchemeRefusal(projectId);
      setError(errorText(deleteError, 'could not delete the tag.'));
    } finally {
      setBusy(false);
    }
  }

  const shownTagError = error || moveError;

  return (
    <div
      className={`coding-scheme-tag-row-wrap ${isDragged ? 'is-dragged' : ''} ${dropEdge === 'before' ? 'is-drop-before' : dropEdge === 'after' ? 'is-drop-after' : ''}`}
      ref={rowRef}
    >
      <div className="coding-scheme-tag-row">
        {grip ? (
          <DragGrip
            disabled={busy || moving}
            dragging={isDragged}
            handlers={grip}
            index={index}
            label={`tag ${tag.name}`}
            onMove={onMoveTag}
            total={total}
          />
        ) : null}
        <div className="coding-scheme-tag-main">
          <div className="coding-scheme-tag-head">
            <EditableName
              containerClassName="coding-scheme-editable coding-scheme-tag-editable"
              editClassName="coding-scheme-field coding-scheme-field-sm coding-scheme-rename-field"
              inputClassName="coding-scheme-field-input coding-scheme-tag-name-input"
              maxLength={TAG_NAME_MAX}
              onEditingChange={tagEditing.onRenamingChange}
              onSave={(next, previous) => saveName(next, previous)}
              renameLabel={`rename tag ${tag.name}`}
              saveButtonClassName="analysis-pill success coding-scheme-field-btn"
              saveLabel="save"
              showRenameButton={!tagEditing.lockedElsewhere}
              textClassName="coding-scheme-tag-name"
              value={tag.name}
            />
            {tagEditing.lockedElsewhere ? (
              <span className="live-pill coding-scheme-live-pill">{EDITED_ELSEWHERE}</span>
            ) : !editingDesc ? (
              <button
                aria-label={tag.description ? `edit description of tag ${tag.name}` : `describe tag ${tag.name}`}
                className="coding-scheme-describe-btn"
                disabled={busy}
                onClick={() => {
                  const current = tag.description ?? '';
                  descBaseRef.current = current;
                  descTypingRef.current = false;
                  setDescDraft(current);
                  setDescError('');
                  setEditingDesc(true);
                }}
                type="button"
              >
                {tag.description ? 'edit description' : 'describe'}
              </button>
            ) : null}
          </div>
          {editingDesc ? (
            <div className="coding-scheme-tag-desc-edit">
              <div className="coding-scheme-field coding-scheme-field-sm">
                <input
                  aria-label={`description of tag ${tag.name}`}
                  className="coding-scheme-field-input coding-scheme-tag-desc-input"
                  disabled={savingDesc}
                  maxLength={DESCRIPTION_MAX}
                  onBlur={() => {
                    tagEditing.onDescribingChange(false);
                    void commitDesc();
                  }}
                  onChange={(event) => {
                    descTypingRef.current = true;
                    setDescDraft(event.target.value);
                    if (descError) setDescError('');
                  }}
                  onFocus={() => tagEditing.onDescribingChange(true)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      void commitDesc();
                      return;
                    }
                    if (event.key === 'Escape') {
                      event.preventDefault();
                      descTypingRef.current = false;
                      descBaseRef.current = tag.description ?? '';
                      setDescDraft(tag.description ?? '');
                      setDescError('');
                      setEditingDesc(false);
                    }
                  }}
                  placeholder="what this tag means, or when to use it"
                  ref={descInputRef}
                  type="text"
                  value={descDraft}
                />
                <button
                  className="analysis-pill success coding-scheme-field-btn"
                  disabled={savingDesc}
                  onClick={() => void commitDesc()}
                  onMouseDown={(event) => event.preventDefault()}
                  onPointerDown={(event) => event.preventDefault()}
                  type="button"
                >
                  save
                </button>
              </div>
              {descError ? (
                <span className="editable-name-error" role="alert">
                  {descError}
                </span>
              ) : null}
            </div>
          ) : tag.description ? (
            <p className="coding-scheme-tag-desc">{tag.description}</p>
          ) : null}
        </div>
        <span className="coding-scheme-count">
          {tag.step_count === 1 ? '1 step' : `${tag.step_count} steps`}
        </span>
        <div className="coding-scheme-row-actions">
          <button
            aria-label={`delete tag ${tag.name}`}
            className="analysis-task-link danger coding-scheme-delete-btn"
            disabled={busy || moving || tagEditing.lockedElsewhere}
            onClick={() => void removeTag()}
            title={tagEditing.lockedElsewhere ? EDITED_ELSEWHERE : undefined}
            type="button"
          >
            delete
          </button>
        </div>
      </div>
      {shownTagError ? (
        <span className="editable-name-error" role="alert">
          {shownTagError}
        </span>
      ) : null}
    </div>
  );
}
