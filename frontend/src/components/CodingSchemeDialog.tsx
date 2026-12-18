import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';

import {
  ApiError,
  copyCodingScheme,
  createCodingDimension,
  createCodingScheme,
  createCodingTag,
  deleteCodingDimension,
  deleteCodingScheme,
  deleteCodingTag,
  downloadCodebook,
  downloadCodebookTemplate,
  getCodingScheme,
  updateCodingDimension,
  updateCodingScheme,
  updateCodingTag,
} from '../api';
import { useLive } from '../features/live/LiveProvider';
import {
  DESCRIPTION_MAX,
  DIMENSION_NAME_MAX,
  EMPTY_CODING_SCHEME,
  SHORT_NAME_MAX,
  TAG_NAME_MAX,
  clearIfUnchanged,
  codingSchemeKey,
  codingSchemesKey,
  isSchemeRefusal,
  moveDimensionInScheme,
  moveTagInScheme,
  reconcileSavedDraft,
  tagCountsOf,
  dimensionNamesOf,
  validateDimensionName,
  validateTagName,
} from '../lib/coding';
import { lowerOutsideQuotes } from '../lib/formatters';
import { schemeItemEditor } from '../lib/live';
import { isCommandBarInput } from '../lib/utils';
import type { CodingDimension, CodingScheme, CodingSchemeSummary, CodingTag } from '../types';
import { FloatingActionMenu, type ActionItem } from './ActionMenu';
import { EDITED_ELSEWHERE } from './CandidateCard';
import { CodebookImport } from './CodebookImport';
import { secondSchemeQuestion } from './CodebookQuestion';
import { useConfirm, type ConfirmRequest } from './ConfirmDialog';
import { keepSecondSchemeNoticeAnswered, secondSchemeNoticeAnswered } from '../lib/codebookNotice';
import { DragGrip } from './DragGrip';
import { EditableName } from './EditableName';
import { GrowingText } from './GrowingText';
import { SchemeList, prefersReducedMotion, useSchemeListPresence } from './SchemeList';
import { SchemeStripe } from './SchemeStripe';
import { useSortByDrag, type DragGripHandlers } from './useSortByDrag';

export interface CodingSchemeDialogProps {
  projectId: string;
  /** The project's schemes in order; [] when it has none. */
  schemes: CodingSchemeSummary[];
  /** The scheme shown first; null when the project has none. */
  initialSchemeId: string | null;
  /** The open run's scheme, marked in the list; null without a run. */
  runSchemeId: string | null;
  initialView?: 'scheme' | 'import';
  viewRequestNonce?: number;
  onSchemeChange: (projectId: string, scheme: CodingScheme, options?: { deleted?: boolean }) => Promise<void> | void;
  /** The list changed: a scheme was created, copied, renamed, moved or deleted. */
  onSchemesChange: (projectId: string) => void;
  onSchemeRefusal: (projectId: string, schemeId?: string | null) => void;
  onMovingChange: (moving: boolean) => void;
  onClose: () => void;
}

/** Reload a scheme after a refusal: the change may have been refused because it was changed elsewhere. */
type SchemeRefusal = (projectId: string, schemeId?: string | null) => void;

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
 * An optional text of a dimension or tag (shorthand, description): a field only while it is being edited. Holds the
 * draft, saves it, and handles a change made elsewhere meanwhile; a live reload updates a field nothing was typed in.
 */
function useSchemeTextField({
  projectId,
  schemeId,
  savedValue,
  clean,
  lockedElsewhere,
  save,
  fallbackError,
  onSchemeChange,
  onSchemeRefusal,
}: {
  projectId: string;
  schemeId: string | null;
  savedValue: string;
  clean: (raw: string) => string;
  lockedElsewhere: boolean;
  save: (next: string | null, previous: string) => Promise<CodingScheme>;
  fallbackError: string;
  onSchemeChange: (projectId: string, scheme: CodingScheme) => Promise<void> | void;
  onSchemeRefusal: SchemeRefusal;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const openRef = useRef(false); // as isOpen, but known at once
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

  function putBack() {
    typingRef.current = false;
    baseRef.current = savedValue;
    draftRef.current = savedValue;
    setDraft(savedValue);
  }

  function close() {
    openRef.current = false;
    setIsOpen(false);
  }

  const open = useCallback(() => {
    if (lockedElsewhere) return;
    typingRef.current = false;
    baseRef.current = savedValue;
    draftRef.current = savedValue;
    setDraft(savedValue);
    setError('');
    openRef.current = true;
    setIsOpen(true);
  }, [lockedElsewhere, savedValue]);

  function onChange(value: string) {
    if (lockedElsewhere) return;
    typingRef.current = true;
    draftRef.current = value;
    setDraft(value);
    if (error) setError('');
  }

  /** Saves the draft and closes the field; one that could not be saved stays open with the reason. */
  async function commit({ leaving = false }: { leaving?: boolean } = {}) {
    if (savingRef.current) return;
    const sent = draftRef.current;
    const typed = clean(sent);
    const current = clean(savedValue);
    const previous = baseRef.current;
    if (typed === current) {
      putBack();
      // Going elsewhere does not take away a message that has the text someone typed.
      if (leaving && error) return;
      setError('');
      close();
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
      if (!typingRef.current) close();
    } catch (saveError) {
      if (saveError instanceof ApiError && saveError.status === 409) {
        // Put the current saved text back in the field (and reload the latest), keeping what was typed in the message.
        const lost = clean(draftRef.current) || typed;
        putBack();
        onSchemeRefusal(projectId, schemeId);
        setError(conflictDescriptionError(saveError, lost));
      } else {
        if (isSchemeRefusal(saveError)) onSchemeRefusal(projectId, schemeId);
        setError(errorText(saveError, fallbackError));
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  function cancel() {
    putBack();
    setError('');
    close();
  }

  const dirty = clean(draft) !== clean(savedValue);
  return { isOpen, openRef, draft, saving, error, dirty, open, onChange, commit, cancel };
}

/**
 * The field of an optional text, there only while it is open. Enter saves, escape leaves the text as it was, and going
 * elsewhere saves too. Closed from within, the focus goes where `onDone` puts it.
 */
function SchemeTextEdit({
  field,
  grows = false,
  label,
  locked,
  maxLength,
  onEditingChange,
  onDone,
  placeholder,
}: {
  field: ReturnType<typeof useSchemeTextField>;
  grows?: boolean;
  label: string;
  locked: boolean;
  maxLength: number;
  onEditingChange: (editing: boolean) => void;
  onDone: () => void;
  placeholder: string;
}) {
  const inputRef = useRef<(HTMLInputElement & HTMLTextAreaElement) | null>(null);
  const handOnFocusRef = useRef(false);
  const pressedRef = useRef(false);
  const waitingRef = useRef(false);
  const latest = { field, locked, onEditingChange, onDone };
  const latestRef = useRef(latest);
  useLayoutEffect(() => {
    latestRef.current = latest;
  });

  function save() {
    const { field: current, locked: readOnly } = latestRef.current;
    waitingRef.current = false;
    if (!readOnly) void current.commit({ leaving: true });
  }

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    // The field closes when something else is clicked, and what is below moves up: not before that click has landed.
    let timer: number | undefined;
    const press = () => {
      pressedRef.current = true;
    };
    const release = () => {
      timer = window.setTimeout(() => {
        pressedRef.current = false;
        if (waitingRef.current) save();
      }, 0);
    };
    window.addEventListener('pointerdown', press, true);
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      window.removeEventListener('pointerdown', press, true);
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', release, true);
      const { field: last, onEditingChange: report, onDone: done } = latestRef.current;
      report(false);
      if (handOnFocusRef.current) window.requestAnimationFrame(done);
      // The whole editor was closed with something typed here.
      if (last.openRef.current && last.dirty) save();
    };
  }, []);

  const control = {
    'aria-label': label,
    className: 'coding-scheme-field-input coding-scheme-desc-input',
    maxLength,
    onBlur: () => {
      handOnFocusRef.current = false;
      onEditingChange(false);
      if (pressedRef.current) waitingRef.current = true;
      else save();
    },
    onFocus: () => {
      waitingRef.current = false;
      if (!locked) onEditingChange(true);
    },
    onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
      if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
      event.preventDefault();
      handOnFocusRef.current = true;
      if (event.key === 'Escape') field.cancel();
      else if (!locked) void field.commit();
    },
    placeholder,
    readOnly: locked,
    ref: inputRef,
    title: locked ? EDITED_ELSEWHERE : undefined,
    value: field.draft,
  };

  return (
    <div className="coding-scheme-text-edit">
      <div className={`coding-scheme-field coding-scheme-field-sm ${grows ? 'is-growing' : ''} ${locked ? 'is-readonly' : ''}`}>
        {grows ? (
          <GrowingText {...control} onValueChange={field.onChange} />
        ) : (
          <input {...control} onChange={(event) => field.onChange(event.target.value)} type="text" />
        )}
        {locked ? null : (
          <button
            className="analysis-pill success coding-scheme-field-btn"
            disabled={field.saving}
            onClick={() => {
              handOnFocusRef.current = true;
              void field.commit();
            }}
            onMouseDown={(event) => event.preventDefault()}
            onPointerDown={(event) => event.preventDefault()}
            type="button"
          >
            save
          </button>
        )}
      </div>
      {field.error ? (
        <span className="editable-name-error" role="alert">
          {field.error}
        </span>
      ) : null}
    </div>
  );
}

/** The name the project's first scheme is given; a project with one scheme by that name shows "coding scheme". */
const DEFAULT_SCHEME_NAME = 'Coding scheme';
const SCHEME_NAME_MAX = 60;
const NO_ERRORS: Record<string, string> = {};

function isDefaultSchemeName(name: string | null | undefined): boolean {
  return !name || name.toLocaleLowerCase() === DEFAULT_SCHEME_NAME.toLocaleLowerCase();
}

/** A name for a new scheme that no other scheme of the project has: `base`, else `base 2`, `base 3` and so on. */
function uniqueSchemeName(base: string, taken: readonly string[]): string {
  const used = new Set(taken.map((name) => name.toLocaleLowerCase()));
  const clean = base.trim().replace(/\s+/g, ' ').slice(0, SCHEME_NAME_MAX).trim() || DEFAULT_SCHEME_NAME;
  if (!used.has(clean.toLocaleLowerCase())) return clean;
  for (let number = 2; ; number += 1) {
    const suffix = ` ${number}`;
    const candidate = `${clean.slice(0, SCHEME_NAME_MAX - suffix.length).trimEnd()}${suffix}`;
    if (!used.has(candidate.toLocaleLowerCase())) return candidate;
  }
}

/** A scheme made from a codebook is named after the file, without its extension. */
function schemeNameFromFile(fileName: string): string {
  return fileName.replace(/\.[^.]*$/, '').trim() || 'Codebook';
}

/** The list with one scheme moved to `toIndex`, as the server places it. */
function moveInList(list: CodingSchemeSummary[], schemeId: string, toIndex: number): CodingSchemeSummary[] {
  const moved = list.find((item) => item.id === schemeId);
  if (!moved) return list;
  const rest = list.filter((item) => item.id !== schemeId);
  rest.splice(Math.max(0, Math.min(toIndex, rest.length)), 0, moved);
  return rest;
}

/** What deleting a scheme takes with it, for the question before. */
function deleteSchemeDetail(dimensions: number, tags: number, uses: number): string {
  const parts = [dimensions === 1 ? '1 dimension' : `${dimensions} dimensions`];
  if (tags > 0) parts.push(tags === 1 ? '1 tag' : `${tags} tags`);
  const kept = uses > 0 ? `, with ${uses === 1 ? '1 tag' : `${uses} tags`} on steps of runs that used it before` : '';
  return `its ${parts.join(' and ')} go with it${kept}. this cannot be undone.`;
}

/**
 * Modal dialog for editing a project's coding schemes. It shows one scheme at a time: ordered dimensions (name,
 * description, one-tag or several-tags per step, export column, reorder, delete) and each dimension's ordered tags.
 * With two or more schemes, a list beside it shows the others, sorts them, and makes and deletes them; with one, the
 * editor looks as it did before there could be several. Every change saves at once; refusals appear beside the
 * control they concern.
 */
export function CodingSchemeDialog({
  projectId,
  schemes,
  initialSchemeId,
  runSchemeId,
  initialView = 'scheme',
  viewRequestNonce = 0,
  onSchemeChange,
  onSchemesChange,
  onSchemeRefusal,
  onMovingChange,
  onClose,
}: CodingSchemeDialogProps) {
  const titleId = useId();
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const scrollBodyRef = useRef<HTMLDivElement | null>(null);
  const ghostLayerRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const importButtonRef = useRef<HTMLButtonElement | null>(null);
  const newTriggerRef = useRef<HTMLButtonElement | null>(null);
  const newDimInputRef = useRef<HTMLInputElement | null>(null);
  const returnFocusRef = useRef<'import' | 'new' | null>(null);
  const initialNonceRef = useRef(viewRequestNonce);
  const confirmingRef = useRef(false);
  const sortingRef = useRef(false);
  const movingRef = useRef(false);
  const menuOpenRef = useRef(false);
  const creatingRef = useRef(false);
  const deletingRef = useRef(false);
  const schemeMovingRef = useRef(false);
  /** A scheme made for a codebook that is not imported yet: taken away again when the import is left. */
  const freshRef = useRef<{ id: string; fileName: string } | null>(null);
  /** The scheme shown before "from a codebook…", to go back to when that is left. */
  const returnToRef = useRef<string | null>(null);
  const prepareChainRef = useRef<Promise<unknown>>(Promise.resolve());
  const importBusyRef = useRef(false);
  const { confirm, dialog: confirmDialog } = useConfirm();
  const queryClient = useQueryClient();

  const [shownId, setShownId] = useState<string | null>(initialSchemeId);
  const shownIdRef = useRef(shownId);
  shownIdRef.current = shownId;
  const schemesRef = useRef(schemes);
  schemesRef.current = schemes;

  const schemeQuery = useQuery<CodingScheme>({
    queryKey: codingSchemeKey(projectId, shownId),
    queryFn: async () => {
      const loaded = await getCodingScheme(projectId, shownId);
      // The project's first, asked for before its id was known: kept under its id too.
      if (!shownId && loaded.id) queryClient.setQueryData(codingSchemeKey(projectId, loaded.id), loaded);
      return loaded;
    },
  });
  const scheme = schemeQuery.data ?? EMPTY_CODING_SCHEME;
  const loading = schemeQuery.isPending;
  const loadError = schemeQuery.isError
    ? schemeQuery.error instanceof Error
      ? lowerOutsideQuotes(schemeQuery.error.message)
      : 'could not load the coding scheme.'
    : null;

  const [view, setView] = useState<'scheme' | 'import'>(initialView);
  const viewRef = useRef(view);
  viewRef.current = view;
  /** What the import view imports into: the scheme shown, or a new scheme made from the file. */
  const [importTarget, setImportTarget] = useState<'shown' | 'new'>('shown');
  const importTargetRef = useRef(importTarget);
  const [freshId, setFreshId] = useState<string | null>(null);
  const [importStatus, setImportStatus] = useState('');
  const [newDimName, setNewDimName] = useState('');
  const [addingDim, setAddingDim] = useState(false);
  const [newDimError, setNewDimError] = useState('');
  /** The dimension just added here: it opens on its description, which folds away when left empty. */
  const [addedDimId, setAddedDimId] = useState<string | null>(null);
  const [downloadingCodebook, setDownloadingCodebook] = useState(false);
  const [downloadingTemplate, setDownloadingTemplate] = useState(false);
  const [codebookError, setCodebookError] = useState('');
  const [sorting, setSorting] = useState(false);
  const [moving, setMoving] = useState(false);
  /** Refused moves, by the id of the dimension or tag. */
  const [moveErrors, setMoveErrors] = useState<Record<string, string>>({});
  /** How many times another scheme was shown: the body and the stripe come in anew each time. */
  const [switchCount, setSwitchCount] = useState(0);
  /** The body fades in: another scheme was shown since it was last on screen (not on coming back from an import). */
  const [bodyFade, setBodyFade] = useState(false);
  const [schemeMoving, setSchemeMoving] = useState(false);
  const [creating, setCreating] = useState(false);
  /** A refusal about the schemes themselves, shown where it was asked for: a scheme's row, the header or "new". */
  const [schemeError, setSchemeError] = useState<{ at: string; text: string } | null>(null);
  /** A scheme just made: its name opens for renaming as soon as it shows. */
  const [renameRequest, setRenameRequest] = useState<{ schemeId: string; token: number } | null>(null);
  const [renamingScheme, setRenamingScheme] = useState(false);
  const [newMenu, setNewMenu] = useState<{ x: number; y: number; alignRight: boolean; anchorTop: number } | null>(
    null,
  );
  menuOpenRef.current = Boolean(newMenu);

  const rows = useSchemeListPresence(schemes);
  const hasList = rows.length >= 2;
  const hasListRef = useRef(hasList);
  hasListRef.current = hasList;
  const [listAtOpen] = useState(hasList);

  const shownSummary = useMemo(() => schemes.find((item) => item.id === shownId) ?? null, [schemes, shownId]);
  const loadedShown = Boolean(shownId) && scheme.id === shownId;
  const shownName = (loadedShown ? scheme.name : null) ?? shownSummary?.name ?? null;
  // One scheme by its first name reads "coding scheme", as before there could be several; a name someone gave it,
  // or a list beside it, makes the name the title.
  const named = Boolean(shownId && shownName) && (hasList || !isDefaultSchemeName(shownName));
  const shownTagCounts = useMemo(
    () => (loadedShown ? tagCountsOf(scheme) : (shownSummary?.tag_counts ?? [])),
    [loadedShown, scheme, shownSummary],
  );
  const shownNames = useMemo(
    () => (loadedShown ? dimensionNamesOf(scheme) : (shownSummary?.dimension_names ?? [])),
    [loadedShown, scheme, shownSummary],
  );

  const schemeRef = useRef(scheme);
  schemeRef.current = scheme;

  const handleSortingChange = useCallback((active: boolean) => {
    sortingRef.current = active;
    setSorting(active);
  }, []);

  useEffect(() => () => onMovingChange(false), [onMovingChange]);

  /** The body as it was, laid over the new one and faded out, while the new one fades in. */
  const crossFade = useCallback(() => {
    const body = scrollBodyRef.current;
    const layer = ghostLayerRef.current;
    const dialog = dialogRef.current;
    if (!body || !layer || !dialog || prefersReducedMotion()) return;
    const from = body.getBoundingClientRect();
    const origin = dialog.getBoundingClientRect();
    const ghost = body.cloneNode(true) as HTMLElement;
    for (const element of ghost.querySelectorAll('[id]')) element.removeAttribute('id');
    ghost.classList.remove('is-switched');
    ghost.classList.add('scheme-body-ghost');
    ghost.inert = true;
    ghost.style.left = `${from.left - origin.left - dialog.clientLeft}px`;
    ghost.style.top = `${from.top - origin.top - dialog.clientTop}px`;
    ghost.style.width = `${from.width}px`;
    ghost.style.height = `${from.height}px`;
    layer.replaceChildren(ghost);
    ghost.scrollTop = body.scrollTop;
    const remove = () => ghost.remove();
    ghost.addEventListener('animationend', remove, { once: true });
    window.setTimeout(remove, 600);
  }, []);

  /** Show another of the project's schemes; what was typed or refused for the one before goes with it. */
  const showScheme = useCallback(
    (nextId: string | null, { fade = true }: { fade?: boolean } = {}) => {
      if (nextId === shownIdRef.current) return;
      if (fade) crossFade();
      shownIdRef.current = nextId;
      setShownId(nextId);
      setSwitchCount((count) => count + 1);
      setBodyFade(true);
      setNewDimName('');
      setNewDimError('');
      setAddedDimId(null);
      setMoveErrors({});
      setImportStatus('');
      setCodebookError('');
      setRenamingScheme(false);
    },
    [crossFade],
  );

  /** The project's first scheme, once it has one: made here by a first dimension or an import, or elsewhere. */
  const adopt = useCallback((schemeId: string) => {
    if (shownIdRef.current) return;
    shownIdRef.current = schemeId;
    setShownId(schemeId);
  }, []);

  useEffect(() => {
    if (!shownId && scheme.id) adopt(scheme.id);
  }, [adopt, scheme.id, shownId]);

  // A scheme shown that is no longer in the list was deleted (elsewhere: here the next one is shown first). One made
  // here a moment ago that the list has not caught up with yet is not taken for one.
  const seenInListRef = useRef(new Set<string>());
  useEffect(() => {
    for (const item of schemes) seenInListRef.current.add(item.id);
    const current = shownIdRef.current;
    if (!current) {
      if (schemes[0]) adopt(schemes[0].id);
      return;
    }
    if (schemes.some((item) => item.id === current) || !seenInListRef.current.has(current)) return;
    const next = schemes.find((item) => item.id === runSchemeId) ?? schemes[0] ?? null;
    showScheme(next?.id ?? null, { fade: false });
  }, [adopt, runSchemeId, schemes, showScheme]);

  const handleSchemeChange = useCallback(
    async (targetProjectId: string, updated: CodingScheme, options?: { deleted?: boolean }) => {
      await onSchemeChange(targetProjectId, updated, options);
      if (targetProjectId === projectId && updated.id && !shownIdRef.current) {
        adopt(updated.id);
        onSchemesChange(targetProjectId);
      }
    },
    [adopt, onSchemeChange, onSchemesChange, projectId],
  );

  /** Change the project's list of schemes in the cache at once; the list reloads after (`onSchemesChange`). */
  const patchList = useCallback(
    async (update: (list: CodingSchemeSummary[]) => CodingSchemeSummary[]) => {
      const queryKey = codingSchemesKey(projectId);
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<CodingSchemeSummary[]>(queryKey, (current) =>
        Array.isArray(current) ? update(current) : current,
      );
    },
    [projectId, queryClient],
  );

  const prefetchScheme = useCallback(
    (schemeId: string) => {
      void queryClient.prefetchQuery({
        queryKey: codingSchemeKey(projectId, schemeId),
        queryFn: () => getCodingScheme(projectId, schemeId),
        staleTime: 30_000,
      });
    },
    [projectId, queryClient],
  );

  /** After a delete took away what had the focus: the scheme shown in the list, else the close button. */
  const keepFocusInside = useCallback(() => {
    const dialog = dialogRef.current;
    const active = document.activeElement;
    if (!dialog || (active instanceof HTMLElement && dialog.contains(active) && !active.closest('[inert]'))) return;
    (dialog.querySelector<HTMLElement>('.scheme-list-select[aria-current="true"]') ?? closeButtonRef.current)?.focus();
  }, []);

  // Shows the new order at once and then saves it; only one move saves at a time.
  const saveMove = useCallback(
    async (
      itemId: string,
      reorder: (scheme: CodingScheme) => CodingScheme,
      send: (before: CodingScheme, schemeId: string | null) => Promise<CodingScheme>,
      fallback: string,
    ) => {
      if (movingRef.current || reorder(schemeRef.current) === schemeRef.current) return;
      const schemeId = shownIdRef.current;
      const queryKey = codingSchemeKey(projectId, schemeId);
      movingRef.current = true;
      onMovingChange(true);
      setMoving(true);
      setMoveErrors(({ [itemId]: _cleared, ...others }) => others);
      // A reload already on its way would put the old order back while the new one is being saved.
      await queryClient.cancelQueries({ queryKey });
      const before = schemeRef.current;
      queryClient.setQueryData<CodingScheme>(queryKey, reorder(before));
      try {
        const updated = await send(before, schemeId);
        await handleSchemeChange(projectId, updated);
      } catch (error) {
        queryClient.setQueryData<CodingScheme>(queryKey, before);
        // The refusal may mean that the scheme was changed elsewhere, so look at what it is now.
        onSchemeRefusal(projectId, schemeId);
        setMoveErrors((current) => ({ ...current, [itemId]: errorText(error, fallback) }));
      } finally {
        movingRef.current = false;
        onMovingChange(false);
        setMoving(false);
      }
    },
    [handleSchemeChange, onMovingChange, onSchemeRefusal, projectId, queryClient],
  );

  const handleMoveDimension = (dimensionId: string, position: number) =>
    void saveMove(
      dimensionId,
      (current) => moveDimensionInScheme(current, dimensionId, position),
      (before, schemeId) =>
        updateCodingDimension(
          projectId,
          dimensionId,
          {
            position,
            previous_order: before.dimensions.map((dimension) => dimension.id),
          },
          schemeId,
        ),
      'could not move the dimension.',
    );

  const handleMoveTag = (dimensionId: string, tagId: string, position: number) =>
    void saveMove(
      tagId,
      (current) => moveTagInScheme(current, dimensionId, tagId, position),
      (before, schemeId) =>
        updateCodingTag(
          projectId,
          tagId,
          {
            position,
            previous_order: (before.dimensions.find((dimension) => dimension.id === dimensionId)?.tags ?? []).map(
              (tag) => tag.id,
            ),
          },
          schemeId,
        ),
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

  /** Take away a scheme made for a codebook that was not imported, unless something was put in it meanwhile. */
  const discardScheme = useCallback(
    async (schemeId: string) => {
      try {
        const current = await getCodingScheme(projectId, schemeId);
        if (current.dimensions.length > 0) return;
        await deleteCodingScheme(projectId, schemeId);
        queryClient.removeQueries({ queryKey: codingSchemeKey(projectId, schemeId), exact: true });
        await patchList((list) => list.filter((item) => item.id !== schemeId));
      } catch {
        // It stays in the list, empty, for whoever wants it.
      } finally {
        onSchemesChange(projectId);
      }
    },
    [onSchemesChange, patchList, projectId, queryClient],
  );
  const discardSchemeRef = useRef(discardScheme);
  discardSchemeRef.current = discardScheme;

  // The dialog closed during "from a codebook…" with a scheme made for a file that was not imported.
  useEffect(
    () => () => {
      const fresh = freshRef.current;
      if (fresh && !importBusyRef.current) void discardSchemeRef.current(fresh.id);
    },
    [],
  );

  const enterImportView = useCallback(() => {
    setCodebookError('');
    setImportStatus('');
    setBodyFade(false);
    importTargetRef.current = 'shown';
    setImportTarget('shown');
    setView('import');
  }, []);

  /** Back to the scheme from the import view. Leaving a new scheme from a codebook before it was imported takes
   *  the scheme made for it away again and shows the one before (or `showInstead`, a row that was clicked). */
  const closeImportView = useCallback(
    ({ returnFocus = true, showInstead }: { returnFocus?: boolean; showInstead?: string | null } = {}) => {
      const fresh = freshRef.current;
      if (returnFocus) returnFocusRef.current = importTargetRef.current === 'new' ? 'new' : 'import';
      if (fresh && !importBusyRef.current) {
        freshRef.current = null;
        setFreshId(null);
        const back =
          showInstead ??
          [returnToRef.current, ...schemesRef.current.map((item) => item.id)].find(
            (id) => id && id !== fresh.id && schemesRef.current.some((item) => item.id === id),
          ) ??
          null;
        showScheme(back, { fade: false });
        void discardScheme(fresh.id);
      } else if (showInstead) {
        showScheme(showInstead, { fade: false });
      }
      importTargetRef.current = 'shown';
      setImportTarget('shown');
      setView('scheme');
    },
    [discardScheme, showScheme],
  );

  /** Asked before a project's second scheme is made, once per project and tab: from then on its project file only
   *  opens in versions that know several schemes. */
  async function maySecondScheme(): Promise<boolean> {
    if (schemesRef.current.length !== 1 || secondSchemeNoticeAnswered(projectId)) return true;
    if (!(await askConfirm(secondSchemeQuestion(projectId)))) return false;
    keepSecondSchemeNoticeAnswered(projectId);
    return true;
  }

  /** "from a codebook…": the import view, for a scheme that is made (named after the file) once one is chosen. */
  async function startFromCodebook() {
    if (viewRef.current === 'import' && importTargetRef.current === 'new') return;
    if (!(await maySecondScheme())) return;
    if (viewRef.current === 'import') closeImportView({ returnFocus: false });
    returnToRef.current = shownIdRef.current;
    setBodyFade(false);
    importTargetRef.current = 'new';
    setImportTarget('new');
    setCodebookError('');
    setImportStatus('');
    setSchemeError(null);
    setView('import');
  }

  /** Makes the scheme for a codebook's file, or renames it for another file; one at a time. */
  const prepareNewScheme = useCallback(
    (file: File): Promise<string> => {
      const prepare = async (): Promise<string> => {
        const fileName = schemeNameFromFile(file.name);
        const fresh = freshRef.current;
        if (fresh) {
          if (fresh.fileName !== fileName) {
            fresh.fileName = fileName;
            try {
              const taken = schemesRef.current.filter((item) => item.id !== fresh.id).map((item) => item.name);
              const renamed = await updateCodingScheme(projectId, fresh.id, { name: uniqueSchemeName(fileName, taken) });
              queryClient.setQueryData<CodingScheme>(codingSchemeKey(projectId, fresh.id), (current) =>
                current ? { ...current, name: renamed.name } : current,
              );
              await patchList((list) =>
                list.map((item) => (item.id === fresh.id ? { ...item, name: renamed.name } : item)),
              );
              onSchemesChange(projectId);
            } catch {
              // It keeps the name of the first file.
            }
          }
          return fresh.id;
        }
        const created = await createCodingScheme(projectId, {
          name: uniqueSchemeName(fileName, schemesRef.current.map((item) => item.name)),
        });
        freshRef.current = { id: created.id, fileName };
        setFreshId(created.id);
        queryClient.setQueryData<CodingScheme>(codingSchemeKey(projectId, created.id), {
          id: created.id,
          name: created.name,
          description: created.description,
          dimensions: [],
        });
        showScheme(created.id, { fade: false });
        await patchList((list) => (list.some((item) => item.id === created.id) ? list : [...list, created]));
        onSchemesChange(projectId);
        return created.id;
      };
      const next = prepareChainRef.current.then(prepare, prepare);
      prepareChainRef.current = next.catch(() => undefined);
      return next;
    },
    [onSchemesChange, patchList, projectId, queryClient, showScheme],
  );

  /** A new scheme, empty or a copy of the one shown; it slots into the list and shows, with its name to type. */
  async function createScheme(kind: 'empty' | 'copy') {
    if (creatingRef.current) return;
    const sourceId = shownIdRef.current;
    if (kind === 'copy' && !sourceId) return;
    creatingRef.current = true;
    if (!(await maySecondScheme())) {
      creatingRef.current = false;
      return;
    }
    setCreating(true);
    setSchemeError(null);
    try {
      const created =
        kind === 'copy' && sourceId
          ? await copyCodingScheme(projectId, sourceId)
          : await createCodingScheme(projectId, {
              name: uniqueSchemeName(
                DEFAULT_SCHEME_NAME,
                schemesRef.current.map((item) => item.name),
              ),
            });
      const queryKey = codingSchemeKey(projectId, created.id);
      if (kind === 'copy') {
        // Loaded before it shows, so that it comes in whole.
        await queryClient.prefetchQuery({ queryKey, queryFn: () => getCodingScheme(projectId, created.id) });
      } else {
        queryClient.setQueryData<CodingScheme>(queryKey, {
          id: created.id,
          name: created.name,
          description: created.description,
          dimensions: [],
        });
      }
      if (viewRef.current === 'import') closeImportView({ returnFocus: false });
      // The list that appears with a second scheme moves the body: no cross-fade then.
      showScheme(created.id, { fade: hasListRef.current });
      setRenameRequest({ schemeId: created.id, token: Date.now() });
      await patchList((list) => (list.some((item) => item.id === created.id) ? list : [...list, created]));
      onSchemesChange(projectId);
    } catch (error) {
      setSchemeError({ at: 'new', text: errorText(error, 'could not make the coding scheme.') });
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  }

  async function renameScheme(schemeId: string, next: string) {
    const name = next.trim().replace(/\s+/g, ' ');
    const updated = await updateCodingScheme(projectId, schemeId, { name });
    const current = queryClient.getQueryData<CodingScheme>(codingSchemeKey(projectId, schemeId));
    if (current) await onSchemeChange(projectId, { ...current, name: updated.name });
    await patchList((list) => list.map((item) => (item.id === schemeId ? { ...item, name: updated.name } : item)));
    onSchemesChange(projectId);
  }

  /** Delete a scheme that no run uses, after asking when it has dimensions; `at` is where a refusal is shown. */
  async function deleteScheme(schemeId: string, at: string) {
    if (deletingRef.current) return;
    const summary = schemesRef.current.find((item) => item.id === schemeId);
    if (!summary) return;
    setSchemeError(null);
    if (summary.run_count > 0) {
      setSchemeError({
        at,
        text:
          summary.run_count === 1
            ? '1 run uses this coding scheme. switch it to another first.'
            : `${summary.run_count} runs use this coding scheme. switch them to another first.`,
      });
      return;
    }
    deletingRef.current = true;
    let reload = false;
    try {
      const queryKey = codingSchemeKey(projectId, schemeId);
      let full = queryClient.getQueryData<CodingScheme>(queryKey);
      if (!full) {
        try {
          full = await queryClient.fetchQuery({ queryKey, queryFn: () => getCodingScheme(projectId, schemeId) });
        } catch {
          full = undefined;
        }
      }
      const dimensions = full ? full.dimensions.length : summary.dimension_count;
      const tags = full
        ? full.dimensions.reduce((sum, dimension) => sum + dimension.tags.length, 0)
        : summary.tag_counts.reduce((sum, count) => sum + count, 0);
      const uses = full
        ? full.dimensions.reduce((sum, dimension) => sum + dimension.tags.reduce((n, tag) => n + tag.step_count, 0), 0)
        : 0;
      if (dimensions > 0 || uses > 0) {
        const confirmed = await askConfirm({
          message: `delete coding scheme "${summary.name}"?`,
          detail: deleteSchemeDetail(dimensions, tags, uses),
          confirmLabel: 'delete',
          danger: true,
        });
        if (!confirmed) return;
      }
      await deleteCodingScheme(projectId, schemeId);
      reload = true;
      if (shownIdRef.current === schemeId) {
        const list = schemesRef.current;
        const index = list.findIndex((item) => item.id === schemeId);
        const rest = list.filter((item) => item.id !== schemeId);
        // The one that takes its place in the list, else the one above.
        showScheme(rest[Math.min(Math.max(index, 0), rest.length - 1)]?.id ?? null, { fade: rest.length >= 2 });
      }
      await patchList((list) => list.filter((item) => item.id !== schemeId));
      queryClient.removeQueries({ queryKey, exact: true });
      window.requestAnimationFrame(keepFocusInside);
    } catch (error) {
      setSchemeError({ at, text: errorText(error, 'could not delete the coding scheme.') });
      // A run may have taken it meanwhile: the list shows how many use it now.
      reload = true;
    } finally {
      deletingRef.current = false;
      if (reload) onSchemesChange(projectId);
    }
  }

  /** Sort the list of schemes: the new order shows at once and then saves. */
  const handleMoveScheme = useCallback(
    async (schemeId: string, toIndex: number) => {
      if (schemeMovingRef.current) return;
      const from = schemesRef.current.findIndex((item) => item.id === schemeId);
      if (from < 0 || from === toIndex) return;
      schemeMovingRef.current = true;
      setSchemeMoving(true);
      setSchemeError(null);
      await patchList((list) => moveInList(list, schemeId, toIndex));
      try {
        await updateCodingScheme(projectId, schemeId, { position: toIndex });
      } catch (error) {
        await patchList((list) => moveInList(list, schemeId, from));
        setSchemeError({ at: schemeId, text: errorText(error, 'could not move the coding scheme.') });
      } finally {
        schemeMovingRef.current = false;
        setSchemeMoving(false);
        onSchemesChange(projectId);
      }
    },
    [onSchemesChange, patchList, projectId],
  );

  const selectScheme = useCallback(
    (schemeId: string) => {
      setSchemeError(null);
      if (viewRef.current === 'import') {
        closeImportView({ returnFocus: false, showInstead: schemeId });
        return;
      }
      showScheme(schemeId);
    },
    [closeImportView, showScheme],
  );

  function openNewMenu(event: React.MouseEvent<HTMLButtonElement>) {
    event.stopPropagation();
    if (newMenu) {
      setNewMenu(null);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    // From the header it opens to the left, under the link; from the foot of the list, to the right.
    setNewMenu(
      hasList
        ? { x: rect.left, y: rect.bottom + 4, alignRight: false, anchorTop: rect.top - 4 }
        : { x: rect.right, y: rect.bottom + 4, alignRight: true, anchorTop: rect.top - 4 },
    );
  }

  const newMenuItems: ActionItem[] = [
    { key: 'empty', label: 'empty', run: () => void createScheme('empty') },
    {
      key: 'copy',
      label: `a copy of ${shownName ?? 'this scheme'}`,
      disabled: !shownId || scheme.dimensions.length === 0,
      run: () => void createScheme('copy'),
    },
    { key: 'codebook', label: 'from a codebook…', run: () => void startFromCodebook() },
  ];

  // Respond when a command opens the dialog again while it is open: another scheme, or the import view.
  useEffect(() => {
    if (viewRequestNonce === initialNonceRef.current) return;
    initialNonceRef.current = viewRequestNonce;
    const target = initialSchemeId && initialSchemeId !== shownIdRef.current ? initialSchemeId : undefined;
    if (viewRef.current === 'import') {
      closeImportView({ returnFocus: false, showInstead: target });
    } else if (target) {
      showScheme(target);
    }
    if (initialView === 'import') enterImportView();
  }, [closeImportView, enterImportView, initialSchemeId, initialView, showScheme, viewRequestNonce]);

  useEffect(() => {
    if (view !== 'scheme' || !returnFocusRef.current) return;
    const target = returnFocusRef.current;
    returnFocusRef.current = null;
    const frame = window.requestAnimationFrame(() => {
      ((target === 'new' ? newTriggerRef : importButtonRef).current ?? closeButtonRef.current)?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [view]);

  // Shared handler for Esc (back from import first, then close, unless cancelled by inline edit, confirm, menu or
  // command bar) and Tab (keep focus inside the modal), used both on the overlay and on window (when focus lands on
  // body).
  const handleModalKeyDown = useCallback(
    (event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'defaultPrevented' | 'preventDefault' | 'stopPropagation' | 'target'>) => {
      if (confirmingRef.current || menuOpenRef.current || isCommandBarInput(event.target)) return;
      if (event.key === 'Escape') {
        if (event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        if (view === 'import') {
          closeImportView();
        } else {
          onClose();
        }
        return;
      }
      if (event.key === 'Tab') {
        const container = dialogRef.current;
        if (!container) return;
        // Not what is on its way out (a row sliding out, the body fading): it is there, but inert.
        const stops = [...container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter(
          (element) => element.getClientRects().length > 0 && !element.closest('[inert]'),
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
    [closeImportView, onClose, view],
  );

  // Move focus into the modal on open (unless opening straight into import, which focuses its choose area),
  // and restore it when the dialog closes.
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (initialView !== 'import') {
      if (scheme.dimensions.length === 0) {
        newDimInputRef.current?.focus();
      } else {
        closeButtonRef.current?.focus();
      }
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
    const schemeId = shownIdRef.current;
    const checked = validateDimensionName(scheme, sent);
    if ('problem' in checked) {
      setNewDimError(checked.problem);
      return;
    }
    setAddingDim(true);
    setNewDimError('');
    try {
      const updated = await createCodingDimension(projectId, { name: checked.name }, schemeId);
      setAddedDimId(updated.dimensions.find((dimension) => dimension.name === checked.name)?.id ?? null);
      await handleSchemeChange(projectId, updated);
      setNewDimName((current) => clearIfUnchanged(current, sent));
    } catch (error) {
      if (isSchemeRefusal(error)) onSchemeRefusal(projectId, schemeId);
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
      await downloadCodebook(projectId, shownIdRef.current);
    } catch (error) {
      setCodebookError(errorText(error, 'could not download the codebook.'));
    } finally {
      setDownloadingCodebook(false);
    }
  }

  async function handleDownloadTemplate() {
    if (downloadingTemplate) return;
    setDownloadingTemplate(true);
    setCodebookError('');
    try {
      await downloadCodebookTemplate();
    } catch (error) {
      setCodebookError(errorText(error, 'could not download the template.'));
    } finally {
      setDownloadingTemplate(false);
    }
  }

  async function handleCodebookImported(updated: CodingScheme, status: string) {
    // Imported: the scheme made for it stays, and leaving the view goes back to it, not to the one before.
    freshRef.current = null;
    importTargetRef.current = 'shown';
    setFreshId(null);
    await handleSchemeChange(projectId, updated);
    setImportStatus(status);
  }

  const listErrors = useMemo(
    () =>
      schemeError && schemeError.at !== 'header' && schemeError.at !== 'new'
        ? { [schemeError.at]: schemeError.text }
        : NO_ERRORS,
    [schemeError],
  );
  const headerError =
    schemeError && (schemeError.at === 'header' || (schemeError.at === 'new' && !hasList)) ? schemeError.text : '';
  // On its way to a new scheme from a codebook, before a file made it, no scheme in the list is the one at work.
  const selectedId = view === 'import' && importTarget === 'new' && !freshId ? null : shownId;
  const titledByName = view === 'scheme' && named;

  const newSchemeTrigger = (
    <button
      aria-expanded={Boolean(newMenu)}
      aria-haspopup="menu"
      className="analysis-task-link subtle"
      data-new-scheme-trigger=""
      disabled={creating}
      onClick={openNewMenu}
      ref={newTriggerRef}
      type="button"
    >
      {creating ? 'making a scheme…' : 'new scheme…'}
    </button>
  );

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
          if (
            event.target === event.currentTarget &&
            !confirmingRef.current &&
            !sortingRef.current &&
            !menuOpenRef.current
          ) {
            onClose();
          }
        }}
        ref={overlayRef}
      >
        <div
          aria-label={titledByName ? `coding scheme ${shownName}` : undefined}
          aria-labelledby={titledByName ? undefined : titleId}
          aria-modal="true"
          className={`confirm-dialog coding-scheme-dialog ${hasList ? 'has-list' : ''}`}
          ref={dialogRef}
          role="dialog"
        >
          {hasList ? (
            <SchemeList
              appearing={!listAtOpen}
              errors={listErrors}
              footer={
                <>
                  {newSchemeTrigger}
                  {schemeError?.at === 'new' ? (
                    <span className="editable-name-error" role="alert">
                      {schemeError.text}
                    </span>
                  ) : null}
                </>
              }
              live={loadedShown && shownId ? { id: shownId, names: shownNames, tagCounts: shownTagCounts } : null}
              moving={schemeMoving}
              onDelete={(schemeId) => void deleteScheme(schemeId, schemeId)}
              onMove={(schemeId, toIndex) => void handleMoveScheme(schemeId, toIndex)}
              onPrefetch={prefetchScheme}
              onSelect={selectScheme}
              onSortingChange={handleSortingChange}
              rows={rows}
              runSchemeId={runSchemeId}
              selectedId={selectedId}
            />
          ) : null}

          <div className="coding-scheme-main">
            <div className="coding-scheme-header">
              <div className="coding-scheme-header-copy">
                {view === 'import' ? (
                  <h2 className="coding-scheme-title" id={titleId}>
                    {importTarget === 'new' ? 'new scheme from a codebook' : 'import a codebook'}
                  </h2>
                ) : named && shownId ? (
                  <div className={`scheme-editor-heading ${renamingScheme ? 'is-renaming' : ''}`}>
                    <span
                      className={`scheme-editor-stripe-wrap ${switchCount > 0 ? 'is-drawing' : ''}`}
                      key={`stripe:${switchCount}`}
                    >
                      <SchemeStripe
                        className="scheme-editor-stripe"
                        height={10}
                        names={shownNames}
                        tagCounts={shownTagCounts}
                        width={64}
                      />
                    </span>
                    <h2 className="coding-scheme-title scheme-editor-title" id={titleId}>
                      <EditableName
                        containerClassName="coding-scheme-editable scheme-editor-name"
                        editClassName="coding-scheme-field coding-scheme-field-sm coding-scheme-rename-field"
                        editRequestToken={renameRequest?.schemeId === shownId ? renameRequest.token : null}
                        inputClassName="coding-scheme-field-input scheme-editor-name-input"
                        key={shownId}
                        maxLength={SCHEME_NAME_MAX}
                        onEditingChange={(editing) => {
                          setRenamingScheme(editing);
                          if (editing) setRenameRequest(null);
                        }}
                        onSave={(next) => renameScheme(shownId, next)}
                        renameLabel={`rename coding scheme ${shownName}`}
                        renameOnDoubleClick
                        saveButtonClassName="analysis-pill success coding-scheme-field-btn"
                        saveLabel="save"
                        textClassName="scheme-editor-name-text"
                        value={shownName ?? ''}
                      />
                    </h2>
                    {hasList && !renamingScheme ? (
                      <button
                        aria-label={`delete coding scheme ${shownName}`}
                        className="coding-scheme-describe-btn scheme-editor-delete"
                        onClick={() => void deleteScheme(shownId, 'header')}
                        type="button"
                      >
                        delete
                      </button>
                    ) : null}
                  </div>
                ) : (
                  <h2 className="coding-scheme-title" id={titleId}>
                    coding scheme
                  </h2>
                )}
                {view === 'scheme' && importStatus ? (
                  <p className="coding-scheme-status" role="status">
                    {importStatus}
                  </p>
                ) : null}
                {view === 'scheme' && codebookError ? (
                  <p className="editable-name-error" role="alert">
                    {codebookError}
                  </p>
                ) : null}
                {headerError ? (
                  <p className="editable-name-error" role="alert">
                    {headerError}
                  </p>
                ) : null}
              </div>
              <div className="coding-scheme-header-actions">
                {view === 'scheme' && scheme.dimensions.length > 0 ? (
                  <>
                    <button
                      className="analysis-task-link subtle"
                      onClick={enterImportView}
                      ref={importButtonRef}
                      type="button"
                    >
                      import codebook
                    </button>
                    <button
                      className="analysis-task-link subtle"
                      disabled={downloadingCodebook}
                      onClick={() => void handleDownloadCodebook()}
                      type="button"
                    >
                      {downloadingCodebook ? 'downloading…' : 'download codebook'}
                    </button>
                  </>
                ) : null}
                {view === 'scheme' && !hasList && shownId ? newSchemeTrigger : null}
              </div>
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

            {view === 'import' ? (
              <CodebookImport
                dialogRef={dialogRef}
                key={importTarget}
                onImported={handleCodebookImported}
                onImportingChange={(busy) => {
                  importBusyRef.current = busy;
                }}
                onLeave={() => closeImportView()}
                onSchemeRefusal={onSchemeRefusal}
                prepareScheme={importTarget === 'new' ? prepareNewScheme : undefined}
                projectId={projectId}
                schemeId={importTarget === 'new' ? null : shownId}
              />
            ) : (
              <>
                <div
                  className={`coding-scheme-body ${bodyFade ? 'is-switched' : ''}`}
                  key={`body:${switchCount}`}
                  ref={scrollBodyRef}
                >
                  {loading && scheme.dimensions.length === 0 ? (
                    <p className="coding-scheme-empty">loading coding scheme…</p>
                  ) : loadError ? (
                    <p className="editable-name-error" role="alert">
                      {loadError}
                    </p>
                  ) : scheme.dimensions.length === 0 ? (
                    <p className="coding-scheme-empty">
                      no dimensions yet. add one below to start tagging steps,{' '}
                      <button
                        className="analysis-task-link subtle"
                        onClick={enterImportView}
                        ref={importButtonRef}
                        type="button"
                      >
                        import a codebook
                      </button>
                      , or{' '}
                      <button
                        className="analysis-task-link subtle"
                        disabled={downloadingTemplate}
                        onClick={() => void handleDownloadTemplate()}
                        type="button"
                      >
                        {downloadingTemplate ? 'downloading template…' : 'download a template'}
                      </button>{' '}
                      to fill in.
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
                          justAdded={dimension.id === addedDimId}
                          key={dimension.id}
                          moveError={moveErrors[dimension.id] ?? ''}
                          moving={moving}
                          onConfirm={askConfirm}
                          onMoveDimension={(toIndex) => handleMoveDimension(dimension.id, toIndex)}
                          onMoveTag={(tagId, toIndex) => handleMoveTag(dimension.id, tagId, toIndex)}
                          onSchemeChange={handleSchemeChange}
                          onSchemeRefusal={onSchemeRefusal}
                          onSortingChange={handleSortingChange}
                          projectId={projectId}
                          scheme={scheme}
                          schemeId={shownId}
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
              </>
            )}
          </div>
          {/* The body of the scheme shown before, fading out over the new one (crossFade). */}
          <div aria-hidden="true" className="scheme-body-ghosts" ref={ghostLayerRef} />
        </div>
      </div>
      {newMenu ? (
        <FloatingActionMenu
          alignRight={newMenu.alignRight}
          anchorTop={newMenu.anchorTop}
          compact
          items={newMenuItems}
          onClose={() => setNewMenu(null)}
          triggerSelector="[data-new-scheme-trigger]"
          x={newMenu.x}
          y={newMenu.y}
        />
      ) : null}
      {confirmDialog}
    </>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
}

interface DimensionSectionProps {
  projectId: string;
  /** The scheme the dimension is in, which every change goes to; null for the project's first, while unknown. */
  schemeId: string | null;
  scheme: CodingScheme;
  dimension: CodingDimension;
  index: number;
  total: number;
  moving: boolean;
  moveError: string;
  moveErrors: Record<string, string>;
  grip: DragGripHandlers | null;
  isDragged: boolean;
  justAdded: boolean;
  dropEdge: 'before' | 'after' | null;
  sectionRef: (node: HTMLElement | null) => void;
  scrollBodyRef: RefObject<HTMLElement | null>;
  onConfirm: (request: ConfirmRequest) => Promise<boolean>;
  onMoveDimension: (toIndex: number) => void;
  onMoveTag: (tagId: string, toIndex: number) => void;
  onSchemeChange: (projectId: string, scheme: CodingScheme, options?: { deleted?: boolean }) => Promise<void> | void;
  onSchemeRefusal: SchemeRefusal;
  onSortingChange: (active: boolean) => void;
}

function DimensionSection({
  projectId,
  schemeId,
  scheme,
  dimension,
  index,
  total,
  moving,
  moveError,
  moveErrors,
  grip,
  isDragged,
  justAdded,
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

  const shortNameField = useSchemeTextField({
    projectId,
    schemeId,
    savedValue: dimension.short_name ?? '',
    clean: (raw) => raw.trim().replace(/\s+/g, ' '),
    lockedElsewhere: dimEditing.lockedElsewhere,
    save: (next, previous) =>
      updateCodingDimension(
        projectId,
        dimension.id,
        {
          short_name: next,
          previous_short_name: previous,
        },
        schemeId,
      ),
    fallbackError: 'could not save the shorthand.',
    onSchemeChange,
    onSchemeRefusal,
  });

  const descField = useSchemeTextField({
    projectId,
    schemeId,
    savedValue: dimension.description ?? '',
    clean: (raw) => raw.trim(),
    lockedElsewhere: dimEditing.lockedElsewhere,
    save: (next, previous) =>
      updateCodingDimension(
        projectId,
        dimension.id,
        {
          description: next,
          previous_description: previous,
        },
        schemeId,
      ),
    fallbackError: 'could not save the description.',
    onSchemeChange,
    onSchemeRefusal,
  });

  const shortNameWordRef = useRef<HTMLButtonElement | null>(null);
  const describeWordRef = useRef<HTMLButtonElement | null>(null);
  const firstDescriptionRef = useRef(false);
  const openDescription = descField.open;
  useEffect(() => {
    if (!justAdded) return;
    firstDescriptionRef.current = true;
    openDescription();
    // Only when it has just been added, not each time the description changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [justAdded]);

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
      const updated = await updateCodingDimension(
        projectId,
        dimension.id,
        {
          name: checked.name,
          previous_name: previousName,
        },
        schemeId,
      );
      await onSchemeChange(projectId, updated);
    } catch (error) {
      if (isSchemeRefusal(error)) onSchemeRefusal(projectId, schemeId);
      throw error;
    }
  }

  async function setMultiple(multiple: boolean) {
    if (dimension.multiple === multiple || busy) return;
    setBusy(true);
    setModeError('');
    try {
      const updated = await updateCodingDimension(projectId, dimension.id, { multiple }, schemeId);
      await onSchemeChange(projectId, updated);
    } catch (error) {
      if (isSchemeRefusal(error)) onSchemeRefusal(projectId, schemeId);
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
      const updated = await deleteCodingDimension(
        projectId,
        dimension.id,
        {
          seen_uses: seenUses,
          seen_tags: seenTags,
        },
        schemeId,
      );
      await onSchemeChange(projectId, updated, { deleted: true });
    } catch (error) {
      if (isSchemeRefusal(error)) onSchemeRefusal(projectId, schemeId);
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
      const updated = await createCodingTag(projectId, dimension.id, { name: checked.name }, schemeId);
      await onSchemeChange(projectId, updated);
      setNewTagName((current) => clearIfUnchanged(current, sent));
    } catch (error) {
      if (isSchemeRefusal(error)) onSchemeRefusal(projectId, schemeId);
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
            renameOnDoubleClick={!dimEditing.lockedElsewhere && !busy}
            saveButtonClassName="analysis-pill success coding-scheme-field-btn"
            saveLabel="save"
            showRenameButton={!dimEditing.lockedElsewhere}
            textClassName="coding-scheme-dim-name"
            value={dimension.name}
          />
          {dimEditing.lockedElsewhere ? (
            <span className="live-pill coding-scheme-live-pill">{EDITED_ELSEWHERE}</span>
          ) : (
            <>
              {shortNameField.isOpen ? null : (
                <button
                  aria-label={`${dimension.short_name ? 'edit' : 'add a'} shorthand of ${dimension.name}`}
                  className="coding-scheme-describe-btn"
                  disabled={busy}
                  onClick={shortNameField.open}
                  ref={shortNameWordRef}
                  title="shown before its tags on steps"
                  type="button"
                >
                  {dimension.short_name ? 'edit shorthand' : 'shorthand'}
                </button>
              )}
              {descField.isOpen ? null : (
                <button
                  aria-label={dimension.description ? `edit description of ${dimension.name}` : `describe ${dimension.name}`}
                  className="coding-scheme-describe-btn"
                  disabled={busy}
                  onClick={() => {
                    firstDescriptionRef.current = false;
                    descField.open();
                  }}
                  ref={describeWordRef}
                  type="button"
                >
                  {dimension.description ? 'edit description' : 'describe'}
                </button>
              )}
            </>
          )}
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

      {descField.isOpen ? (
        <SchemeTextEdit
          field={descField}
          grows
          label={`description of ${dimension.name}`}
          locked={dimEditing.lockedElsewhere}
          maxLength={DESCRIPTION_MAX}
          onEditingChange={dimEditing.onDescribingChange}
          onDone={() => {
            // a dimension just added goes on to its tags
            (firstDescriptionRef.current ? addTagInputRef : describeWordRef).current?.focus();
            firstDescriptionRef.current = false;
          }}
          placeholder="what this dimension is about, or when to use it (optional)"
        />
      ) : dimension.description ? (
        <p className="coding-scheme-desc">{dimension.description}</p>
      ) : null}

      <div className="coding-scheme-dim-meta">
        <div className="coding-scheme-dim-facts">
          <code className="coding-scheme-column" title={`${dimension.column} (column name in the csv export)`}>
          {dimension.column}
        </code>
          {shortNameField.isOpen ? (
            <SchemeTextEdit
              field={shortNameField}
              label={`shorthand of ${dimension.name}`}
              locked={dimEditing.lockedElsewhere}
              maxLength={SHORT_NAME_MAX}
              onEditingChange={dimEditing.onShortNamingChange}
              onDone={() => shortNameWordRef.current?.focus()}
              placeholder="shorthand"
            />
          ) : dimension.short_name ? (
            <span className="coding-scheme-shorthand" title="shown before its tags on steps">
              shorthand: <span className="coding-scheme-shorthand-text">{dimension.short_name}</span>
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
            schemeId={schemeId}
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
  schemeId: string | null;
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
  onSchemeRefusal: SchemeRefusal;
}

function TagRow({
  projectId,
  schemeId,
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
  const describeWordRef = useRef<HTMLButtonElement | null>(null);
  const descField = useSchemeTextField({
    projectId,
    schemeId,
    savedValue: tag.description ?? '',
    clean: (raw) => raw.trim(),
    lockedElsewhere: tagEditing.lockedElsewhere,
    save: (next, previous) =>
      updateCodingTag(projectId, tag.id, { description: next, previous_description: previous }, schemeId),
    fallbackError: 'could not save the description.',
    onSchemeChange,
    onSchemeRefusal,
  });

  async function saveName(nextName: string, previousName: string) {
    const checked = validateTagName(dimension, nextName, tag.id);
    if ('problem' in checked) throw new Error(checked.problem);
    try {
      const updated = await updateCodingTag(
        projectId,
        tag.id,
        {
          name: checked.name,
          previous_name: previousName,
        },
        schemeId,
      );
      await onSchemeChange(projectId, updated);
    } catch (saveError) {
      if (isSchemeRefusal(saveError)) onSchemeRefusal(projectId, schemeId);
      throw saveError;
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
      const updated = await deleteCodingTag(projectId, tag.id, { seen_uses: seenUses }, schemeId);
      await onSchemeChange(projectId, updated, { deleted: true });
    } catch (deleteError) {
      if (isSchemeRefusal(deleteError)) onSchemeRefusal(projectId, schemeId);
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
              renameOnDoubleClick={!tagEditing.lockedElsewhere && !busy}
              saveButtonClassName="analysis-pill success coding-scheme-field-btn"
              saveLabel="save"
              showRenameButton={!tagEditing.lockedElsewhere}
              textClassName="coding-scheme-tag-name"
              value={tag.name}
            />
            {tagEditing.lockedElsewhere ? (
              <span className="live-pill coding-scheme-live-pill">{EDITED_ELSEWHERE}</span>
            ) : !descField.isOpen ? (
              <button
                aria-label={tag.description ? `edit description of tag ${tag.name}` : `describe tag ${tag.name}`}
                className="coding-scheme-describe-btn"
                disabled={busy}
                onClick={descField.open}
                ref={describeWordRef}
                type="button"
              >
                {tag.description ? 'edit description' : 'describe'}
              </button>
            ) : null}
          </div>
          {descField.isOpen ? (
            <SchemeTextEdit
              field={descField}
              grows
              label={`description of tag ${tag.name}`}
              locked={tagEditing.lockedElsewhere}
              maxLength={DESCRIPTION_MAX}
              onEditingChange={tagEditing.onDescribingChange}
              onDone={() => describeWordRef.current?.focus()}
              placeholder="what this tag means, or when to use it"
            />
          ) : tag.description ? (
            <p className="coding-scheme-desc">{tag.description}</p>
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
