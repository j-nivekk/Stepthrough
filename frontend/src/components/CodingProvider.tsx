import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import {
  ApiError,
  clearRunHiddenTags,
  createCodingDimension,
  createCodingTag,
  downloadCodebook,
  getCodingScheme,
  getRunCodingScheme,
  listCodingSchemes,
  previewRunCodingScheme,
  switchRunCodingScheme,
  tagRunCandidates,
} from '../api';
import {
  EMPTY_CODING_SCHEME,
  codingSchemeKey,
  codingSchemesKey,
  isSchemeRefusal,
  newTagCommandChoices,
  parseNewTagArg,
  patchCandidateTags,
  runCodingSchemeKey,
  tagCountsOf,
  dimensionNamesOf,
  validateDimensionName,
  withCandidateTags,
  type TagDelta,
} from '../lib/coding';
import { codebookNoticeAnswered, keepCodebookNoticeAnswered } from '../lib/codebookNotice';
import { useCommands, type CommandHandlers } from '../lib/commandRegistry';
import { lowerOutsideQuotes } from '../lib/formatters';
import { reviewNumbers } from '../lib/stepNumbers';
import type {
  CandidateFrame,
  CodingScheme,
  CodingSchemeSummary,
  CodingTag,
  HiddenTags,
  RunCodingScheme,
  RunDetail,
  SchemeSwitchPreview,
} from '../types';
import { codebookQuestion } from './CodebookQuestion';
import { CodingSchemeDialog } from './CodingSchemeDialog';
import { useConfirm } from './ConfirmDialog';
import { TagChoice, type TagPopoverAnchor } from './TagChoice';
import { SchemePaletteProvider } from './SchemeStripe';

const SETTLE_MS = 600;
const NO_CODEBOOK = { problem: 'the project stays without a codebook' };
const NO_SCHEMES: CodingSchemeSummary[] = [];
const NO_HIDDEN_TAGS: HiddenTags[] = [];
const NO_RUN_OPEN = 'open a run to switch its coding scheme.';
const SWITCHING = 'the coding scheme of this run is being switched.';

export interface TagStepsOptions {
  /** Where to surface a refusal: 'popover' falls back to appError only if the popover closed before the answer;
   *  'handled' leaves display solely to the caller (e.g. command bar); 'app' always reports to appError. */
  reportError?: 'popover' | 'handled' | 'app';
}

export interface OpenSchemeDialogOptions {
  /** Open straight into the CSV codebook import view. */
  import?: boolean;
  /** The scheme the editor shows first; by default the one in use (the open run's, else the project's first). */
  schemeId?: string | null;
}

export interface CodingContextValue {
  /** The open run's scheme; without a run the project's first; empty while it loads and when the project has none. */
  scheme: CodingScheme;
  hasDimensions: boolean;
  /** The project's schemes in order; none while the project has none. */
  schemes: CodingSchemeSummary[];
  /** The id of the scheme in use: the open run's, else the project's first; null when the project has none. */
  activeSchemeId: string | null;
  /** The tags the open run's steps keep in schemes it no longer uses; none without a run. */
  hiddenTags: HiddenTags[];
  tagSteps: (candidateIds: string[], delta: TagDelta, options?: TagStepsOptions) => Promise<void>;
  openTagPopover: (candidateIds: string[], anchor: TagPopoverAnchor) => void;
  /** False when the question about codebooks was answered with cancel, and the window stays closed. */
  openSchemeDialog: (options?: OpenSchemeDialogOptions) => Promise<boolean>;
  /** What switching the open run to this scheme with bring-over would give. */
  previewSwitch: (schemeId: string) => Promise<SchemeSwitchPreview>;
  /** Have the open run use another scheme. Resolves once the run, the lists and the schemes have reloaded; throws on
   *  a refusal (the caller shows its message). */
  switchRunScheme: (schemeId: string, bringOver: boolean) => Promise<RunCodingScheme>;
  /** Delete the tags the open run keeps in schemes it no longer uses (or in that one); how many were deleted. */
  clearHiddenTags: (schemeId?: string | null) => Promise<number>;
}

const NO_CODING: CodingContextValue = {
  scheme: EMPTY_CODING_SCHEME,
  hasDimensions: false,
  schemes: NO_SCHEMES,
  activeSchemeId: null,
  hiddenTags: NO_HIDDEN_TAGS,
  tagSteps: async () => undefined,
  openTagPopover: () => undefined,
  openSchemeDialog: async () => false,
  previewSwitch: async () => {
    throw new Error(NO_RUN_OPEN);
  },
  switchRunScheme: async () => {
    throw new Error(NO_RUN_OPEN);
  },
  clearHiddenTags: async () => 0,
};

const CodingContext = createContext<CodingContextValue>(NO_CODING);

export const useCoding = (): CodingContextValue => useContext(CodingContext);

export interface CodingProviderProps {
  projectId: string | null;
  run: RunDetail | null;
  onError?: (message: string) => void;
  children: ReactNode;
}

interface OpenTagPopover {
  candidateIds: string[];
  anchor: TagPopoverAnchor;
  returnFocusTo: HTMLElement | null;
}

interface OpenSchemeDialog {
  view: 'scheme' | 'import';
  nonce: number;
  /** The scheme to show first; null: the one in use. */
  schemeId: string | null;
}

/** The settle timer of one of a project's schemes (null: the first, as the routes of 1.5 give it). */
const settleKey = (projectId: string, schemeId: string | null) => `${projectId}\n${schemeId ?? 'first'}`;

/**
 * Provides the project's coding schemes, the one in use (the open run's), optimistic race-safe tagging, switching
 * the run to another scheme, the tag popover, and the scheme editor dialog to everything under it (cards, rows,
 * gallery, toolbar, menus, and commands).
 */
export function CodingProvider({ projectId, run, onError, children }: CodingProviderProps) {
  const queryClient = useQueryClient();
  const [popover, setPopover] = useState<OpenTagPopover | null>(null);
  const [schemeDialog, setSchemeDialog] = useState<OpenSchemeDialog | null>(null);

  const stepNumbers = useMemo(
    () => (run ? reviewNumbers(run.candidates, run.accepted_steps) : undefined),
    [run?.candidates, run?.accepted_steps],
  );

  const runId = run?.summary.id ?? null;
  const schemesQuery = useQuery<CodingSchemeSummary[]>({
    queryKey: codingSchemesKey(projectId),
    queryFn: () => listCodingSchemes(projectId as string),
    enabled: Boolean(projectId),
  });
  const schemes = schemesQuery.data ?? NO_SCHEMES;

  // The run's scheme comes with the run, together with its steps' tags in it, so the two always change together:
  // a switch never shows the old scheme's tags against the new one.
  const keySchemeId = run?.summary.coding_scheme_id ?? schemes[0]?.id ?? null;

  const loadScheme = useCallback(
    async (targetProjectId: string, schemeId: string | null): Promise<CodingScheme> => {
      const loaded = await getCodingScheme(targetProjectId, schemeId);
      // The project's first, asked for before its id was known: kept under its id too, for when it is.
      if (!schemeId && loaded.id) queryClient.setQueryData(codingSchemeKey(targetProjectId, loaded.id), loaded);
      return loaded;
    },
    [queryClient],
  );
  const schemeQuery = useQuery<CodingScheme>({
    queryKey: codingSchemeKey(projectId, keySchemeId),
    queryFn: () => loadScheme(projectId as string, keySchemeId),
    enabled: Boolean(projectId),
  });
  const scheme = schemeQuery.data ?? EMPTY_CODING_SCHEME;
  const activeSchemeId = keySchemeId ?? scheme.id ?? null;

  const runSchemeQuery = useQuery<RunCodingScheme>({
    queryKey: runCodingSchemeKey(runId),
    queryFn: () => getRunCodingScheme(runId as string),
    enabled: Boolean(runId),
  });
  const hiddenTags = useMemo(() => {
    const hidden = runId ? runSchemeQuery.data?.hidden : undefined;
    if (!hidden?.length) return NO_HIDDEN_TAGS;
    const shown = hidden.filter((item) => item.scheme_id !== activeSchemeId);
    return shown.length === hidden.length ? hidden : shown;
  }, [activeSchemeId, runId, runSchemeQuery.data]);

  // Keep latest values in refs so callbacks stay stable and quick successive clicks never read stale state.
  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;
  const schemeRef = useRef(scheme);
  schemeRef.current = scheme;
  const activeSchemeIdRef = useRef(activeSchemeId);
  activeSchemeIdRef.current = activeSchemeId;
  const runRef = useRef(run);
  runRef.current = run;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const popoverOpenRef = useRef(false);
  popoverOpenRef.current = Boolean(popover);

  // Close the popover when switching runs, projects or the run's scheme.
  useEffect(() => {
    popoverOpenRef.current = false;
    setPopover(null);
  }, [projectId, runId, activeSchemeId]);

  useEffect(() => {
    setSchemeDialog(null);
  }, [projectId]);

  // Optimistic tagging with per-run request serialisation and per-candidate sequence tracking so quick
  // successive clicks never overwrite each other (neither locally nor on the server). A switch to another scheme
  // waits in the same queue.
  const seqRef = useRef(0);
  const latestSeqByCandidateRef = useRef(new Map<string, number>());
  const inFlightCountRef = useRef(0);
  const queueByRunRef = useRef(new Map<string, Promise<unknown>>());
  const switchingRunsRef = useRef(new Set<string>());
  const settleTimerRef = useRef<number | undefined>(undefined);
  const schemeSettleTimersRef = useRef(new Map<string, number>());
  const schemeMovingRef = useRef(false);
  useEffect(() => {
    const timers = schemeSettleTimersRef.current;
    return () => {
      window.clearTimeout(settleTimerRef.current);
      for (const timer of timers.values()) window.clearTimeout(timer);
      timers.clear();
    };
  }, []);
  useEffect(() => {
    schemeMovingRef.current = false;
  }, [projectId]);

  const scheduleRunReconcile = useCallback(
    (targetRunId: string) => {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = window.setTimeout(() => {
        if (inFlightCountRef.current > 0) return;
        void queryClient.invalidateQueries({ queryKey: ['run', targetRunId] });
      }, SETTLE_MS);
    },
    [queryClient],
  );

  /** Stop the settle timer of one scheme, or with no scheme given, of every scheme of the project. */
  const clearSchemeSettleTimer = useCallback((targetProjectId: string, schemeId?: string | null) => {
    const timers = schemeSettleTimersRef.current;
    const only = schemeId === undefined ? null : settleKey(targetProjectId, schemeId);
    for (const [key, timer] of timers) {
      if (only ? key === only : key.startsWith(`${targetProjectId}\n`)) {
        window.clearTimeout(timer);
        timers.delete(key);
      }
    }
  }, []);

  // Answers from two concurrent scheme changes can arrive out of order: reload once the burst settles, with the
  // list of schemes (whose counts changed), unless a move is currently saving on that project (which holds an
  // optimistic order in the cache).
  const scheduleSchemeReconcile = useCallback(
    (targetProjectId: string, schemeId: string | null) => {
      clearSchemeSettleTimer(targetProjectId, schemeId);
      const key = settleKey(targetProjectId, schemeId);
      const timer = window.setTimeout(() => {
        schemeSettleTimersRef.current.delete(key);
        if (projectIdRef.current === targetProjectId && schemeMovingRef.current) return;
        void queryClient.invalidateQueries({ queryKey: codingSchemeKey(targetProjectId, schemeId) });
        void queryClient.invalidateQueries({ queryKey: codingSchemesKey(targetProjectId) });
      }, SETTLE_MS);
      schemeSettleTimersRef.current.set(key, timer);
    },
    [clearSchemeSettleTimer, queryClient],
  );

  /** Load a scheme again (with no scheme given, every scheme of the project), and the list of schemes. */
  const reloadScheme = useCallback(
    (targetProjectId?: string | null, schemeId?: string | null) => {
      const id = targetProjectId ?? projectIdRef.current;
      if (!id) return;
      clearSchemeSettleTimer(id, schemeId);
      void queryClient.invalidateQueries({
        queryKey: schemeId === undefined ? ['coding-scheme', id] : codingSchemeKey(id, schemeId),
      });
      void queryClient.invalidateQueries({ queryKey: codingSchemesKey(id) });
    },
    [clearSchemeSettleTimer, queryClient],
  );

  const handleSchemeRefusal = useCallback(
    (targetProjectId: string, schemeId?: string | null) => reloadScheme(targetProjectId, schemeId ?? undefined),
    [reloadScheme],
  );

  const handleSchemeMovingChange = useCallback(
    (moving: boolean) => {
      schemeMovingRef.current = moving;
      if (moving && projectIdRef.current) clearSchemeSettleTimer(projectIdRef.current);
    },
    [clearSchemeSettleTimer],
  );

  /** The open run of a project that has just been given its first scheme has it now: load it again, and its list. */
  const reloadRunWithoutScheme = useCallback(
    (targetProjectId: string) => {
      const currentRun = runRef.current;
      if (!currentRun || currentRun.summary.coding_scheme_id || projectIdRef.current !== targetProjectId) return;
      void queryClient.invalidateQueries({ queryKey: ['run', currentRun.summary.id] });
      void queryClient.invalidateQueries({ queryKey: ['recording', currentRun.summary.recording_id] });
      void queryClient.invalidateQueries({ queryKey: runCodingSchemeKey(currentRun.summary.id) });
    },
    [queryClient],
  );

  const tagSteps = useCallback(
    async (candidateIds: string[], delta: TagDelta, options?: TagStepsOptions): Promise<void> => {
      const currentRun = runRef.current;
      const uniqueIds = Array.from(new Set(candidateIds));
      if (!currentRun || !uniqueIds.length || (!delta.add.length && !delta.remove.length)) return;

      const targetRunId = currentRun.summary.id;
      const targetProjectId = projectIdRef.current;
      const targetSchemeId = activeSchemeIdRef.current;
      const reportMode = options?.reportError ?? 'app';
      const report = (error: unknown, fallback: string) => {
        if (reportMode === 'app' || (reportMode === 'popover' && !popoverOpenRef.current)) {
          onErrorRef.current?.(error instanceof Error ? error.message : fallback);
        }
      };

      // The tags shown are of the scheme the run is leaving: they would be refused once it has switched.
      if (switchingRunsRef.current.has(targetRunId)) {
        const error = new Error(SWITCHING);
        report(error, SWITCHING);
        throw error;
      }

      const seq = (seqRef.current += 1);
      for (const id of uniqueIds) {
        latestSeqByCandidateRef.current.set(id, seq);
      }

      // Cancel any in-flight run reload so it cannot put the old tags back while our change is on its way.
      await queryClient.cancelQueries({ queryKey: ['run', targetRunId] });
      const detailBefore = queryClient.getQueryData<RunDetail>(['run', targetRunId]);
      const beforeTagsById: Record<string, string[]> = {};
      for (const id of uniqueIds) {
        const candidate = detailBefore?.candidates.find((item) => item.id === id);
        if (candidate) beforeTagsById[id] = [...(candidate.tags ?? [])];
      }

      queryClient.setQueryData<RunDetail>(['run', targetRunId], (detail) =>
        withCandidateTags(detail, uniqueIds, delta, schemeRef.current),
      );

      inFlightCountRef.current += 1;
      const previous = queueByRunRef.current.get(targetRunId) ?? Promise.resolve();
      const send = previous
        .catch(() => undefined)
        .then(() =>
          tagRunCandidates(targetRunId, {
            candidate_ids: uniqueIds,
            add: delta.add,
            remove: delta.remove,
          }),
        );
      queueByRunRef.current.set(targetRunId, send);

      try {
        const response = await send;
        const skip = new Set<string>();
        for (const id of Object.keys(response.tags)) {
          if (latestSeqByCandidateRef.current.get(id) !== seq) skip.add(id);
        }
        queryClient.setQueryData<RunDetail>(['run', targetRunId], (detail) =>
          patchCandidateTags(detail, response.tags, skip),
        );
        scheduleRunReconcile(targetRunId);
      } catch (error) {
        // Put back any step that has no later click on its way, then reconcile from the server.
        const skip = new Set<string>();
        for (const id of uniqueIds) {
          if (latestSeqByCandidateRef.current.get(id) !== seq) skip.add(id);
        }
        queryClient.setQueryData<RunDetail>(['run', targetRunId], (detail) =>
          patchCandidateTags(detail, beforeTagsById, skip),
        );
        void queryClient.invalidateQueries({ queryKey: ['run', targetRunId] });
        // A refused tag change may mean a tag or dimension was changed or deleted elsewhere, or that the run was
        // switched to another scheme there.
        reloadScheme(targetProjectId, targetSchemeId);
        void queryClient.invalidateQueries({ queryKey: runCodingSchemeKey(targetRunId) });
        report(error, 'could not update tags.');
        throw error;
      } finally {
        inFlightCountRef.current -= 1;
        if (queueByRunRef.current.get(targetRunId) === send) {
          queueByRunRef.current.delete(targetRunId);
        }
      }
    },
    [queryClient, reloadScheme, scheduleRunReconcile],
  );

  const previewSwitch = useCallback(async (schemeId: string): Promise<SchemeSwitchPreview> => {
    const currentRun = runRef.current;
    if (!currentRun) throw new Error(NO_RUN_OPEN);
    return previewRunCodingScheme(currentRun.summary.id, schemeId);
  }, []);

  const switchRunScheme = useCallback(
    async (schemeId: string, bringOver: boolean): Promise<RunCodingScheme> => {
      const currentRun = runRef.current;
      const targetProjectId = projectIdRef.current;
      if (!currentRun || !targetProjectId) throw new Error(NO_RUN_OPEN);
      const targetRunId = currentRun.summary.id;
      const recordingId = currentRun.summary.recording_id;

      // Have the new scheme at hand by the time the run comes back with its tags in it, so they never show against
      // none while it loads. A failure here only means it loads with the run, as on any other page.
      const newSchemeKey = codingSchemeKey(targetProjectId, schemeId);
      const schemeReady = queryClient
        .ensureQueryData<CodingScheme>({ queryKey: newSchemeKey, queryFn: () => getCodingScheme(targetProjectId, schemeId) })
        .catch(() => undefined);

      // After the tag changes already on their way, and before any made later (which the switch would refuse).
      switchingRunsRef.current.add(targetRunId);
      const previous = queueByRunRef.current.get(targetRunId) ?? Promise.resolve();
      const send = previous.catch(() => undefined).then(() => switchRunCodingScheme(targetRunId, schemeId, bringOver));
      queueByRunRef.current.set(targetRunId, send);
      try {
        let switched: RunCodingScheme;
        try {
          switched = await send;
        } catch (error) {
          // The scheme may have been deleted, or the run switched or deleted, elsewhere.
          void queryClient.invalidateQueries({ queryKey: codingSchemesKey(targetProjectId) });
          void queryClient.invalidateQueries({ queryKey: runCodingSchemeKey(targetRunId) });
          void queryClient.invalidateQueries({ queryKey: ['run', targetRunId] });
          throw error;
        }
        await schemeReady;
        // The run comes back with the new scheme and its steps' tags in it at once; the tasks list names the scheme,
        // and the list of schemes counts its runs. Bringing tags over changed the new scheme's step counts.
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['run', targetRunId] }),
          queryClient.invalidateQueries({ queryKey: ['recording', recordingId] }),
          queryClient.invalidateQueries({ queryKey: codingSchemesKey(targetProjectId) }),
          queryClient.invalidateQueries({ queryKey: newSchemeKey }),
        ]);
        // Only now that the run shows the new scheme: the tags it keeps in the others.
        queryClient.setQueryData<RunCodingScheme>(runCodingSchemeKey(targetRunId), switched);
        return switched;
      } finally {
        switchingRunsRef.current.delete(targetRunId);
        if (queueByRunRef.current.get(targetRunId) === send) {
          queueByRunRef.current.delete(targetRunId);
        }
      }
    },
    [queryClient],
  );

  const clearHiddenTags = useCallback(
    async (schemeId?: string | null): Promise<number> => {
      const currentRun = runRef.current;
      const targetProjectId = projectIdRef.current;
      if (!currentRun || !targetProjectId) return 0;
      const targetRunId = currentRun.summary.id;
      let removed = 0;
      try {
        removed = await clearRunHiddenTags(targetRunId, schemeId);
        queryClient.setQueryData<RunCodingScheme>(runCodingSchemeKey(targetRunId), (current) =>
          current
            ? { ...current, hidden: schemeId ? current.hidden.filter((item) => item.scheme_id !== schemeId) : [] }
            : current,
        );
        return removed;
      } finally {
        void queryClient.invalidateQueries({ queryKey: runCodingSchemeKey(targetRunId) });
        // the step counts of those schemes' tags
        if (removed > 0) void queryClient.invalidateQueries({ queryKey: ['coding-scheme', targetProjectId] });
      }
    },
    [queryClient],
  );

  const openTagPopover = useCallback((candidateIds: string[], anchor: TagPopoverAnchor) => {
    const uniqueIds = Array.from(new Set(candidateIds));
    if (!uniqueIds.length) return;
    setPopover((current) => {
      if (
        current &&
        anchor instanceof HTMLElement &&
        current.anchor === anchor &&
        current.candidateIds.length === uniqueIds.length &&
        current.candidateIds.every((id, index) => id === uniqueIds[index])
      ) {
        return null;
      }
      const returnFocusTo =
        anchor instanceof HTMLElement
          ? anchor
          : document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
      return { candidateIds: uniqueIds, anchor, returnFocusTo };
    });
  }, []);

  const closeTagPopover = useCallback(() => {
    popoverOpenRef.current = false;
    setPopover(null);
  }, []);

  const { confirm, dialog: codebookDialog } = useConfirm();
  /** Asked before what gives a project a codebook, once per project and tab. The file of a project whose first
   *  scheme has dimensions already, or that has several schemes, only opens in versions that know them, whatever
   *  the answer: nothing to ask then, and too late to export it first. */
  const mayAddCodebook = useCallback(async (): Promise<boolean> => {
    const id = projectIdRef.current;
    if (!id) return false;
    if (codebookNoticeAnswered(id)) return true;
    try {
      const queryKey = codingSchemesKey(id);
      const current =
        queryClient.getQueryData<CodingSchemeSummary[]>(queryKey) ??
        (await queryClient.fetchQuery<CodingSchemeSummary[]>({ queryKey, queryFn: () => listCodingSchemes(id) }));
      if (current.length > 1 || (current[0]?.dimension_count ?? 0) > 0) return true;
    } catch {
      return true; // what was asked for says itself that the schemes could not be loaded
    }
    if (!(await confirm(codebookQuestion(id)))) return false;
    keepCodebookNoticeAnswered(id);
    return projectIdRef.current === id;
  }, [confirm, queryClient]);

  const openSchemeDialog = useCallback(
    async (options?: OpenSchemeDialogOptions): Promise<boolean> => {
      popoverOpenRef.current = false;
      setPopover(null);
      if (!(await mayAddCodebook())) return false;
      const shownId = options?.schemeId ?? activeSchemeIdRef.current;
      setSchemeDialog((current) => ({
        view: options?.import ? 'import' : 'scheme',
        nonce: (current?.nonce ?? 0) + 1,
        schemeId: shownId,
      }));
      // step_count and the runs of each scheme may have gone stale while tagging and switching since the last time
      // the dialog was open.
      const id = projectIdRef.current;
      if (id) {
        void queryClient.invalidateQueries({ queryKey: ['coding-scheme', id] });
        void queryClient.invalidateQueries({ queryKey: codingSchemesKey(id) });
      }
      return true;
    },
    [mayAddCodebook, queryClient],
  );

  const closeSchemeDialog = useCallback(() => setSchemeDialog(null), []);

  const handlePopoverTag = useCallback(
    (candidateIds: string[], delta: TagDelta) => tagSteps(candidateIds, delta, { reportError: 'popover' }),
    [tagSteps],
  );

  // Single entry point for taking in a scheme returned by the server: cancels any in-flight reload first so
  // an older answer cannot overwrite the newer one, updates the cache for the project and scheme the request was
  // for (and its entry in the list of schemes), and reconciles once a burst settles.
  const acceptScheme = useCallback(
    async (targetProjectId: string, updated: CodingScheme, options?: { deleted?: boolean }) => {
      if (!targetProjectId) return;
      const schemeId = updated.id ?? null;
      const queryKey = codingSchemeKey(targetProjectId, schemeId);
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<CodingScheme>(queryKey, updated);
      if (schemeId) {
        // The project's first, as the routes of 1.5 give it: while it had none, or when it is this one.
        const firstKey = codingSchemeKey(targetProjectId, null);
        const first = queryClient.getQueryData<CodingScheme>(firstKey);
        if (first && (!first.id || first.id === schemeId)) {
          await queryClient.cancelQueries({ queryKey: firstKey });
          queryClient.setQueryData<CodingScheme>(firstKey, updated);
        }
        // Its counts and stripe in the list, at once; the list reloads once the burst settles.
        const listKey = codingSchemesKey(targetProjectId);
        const list = queryClient.getQueryData<CodingSchemeSummary[]>(listKey);
        if (list?.some((item) => item.id === schemeId)) {
          queryClient.setQueryData<CodingSchemeSummary[]>(listKey, (current) =>
            current?.map((item) =>
              item.id === schemeId
                ? {
                    ...item,
                    dimension_count: updated.dimensions.length,
                    dimension_names: dimensionNamesOf(updated),
                    tag_counts: tagCountsOf(updated),
                  }
                : item,
            ),
          );
        } else {
          // A scheme the list does not know: the project's first, made by its first dimension.
          void queryClient.invalidateQueries({ queryKey: listKey });
          reloadRunWithoutScheme(targetProjectId);
        }
      }
      if (projectIdRef.current === targetProjectId && activeSchemeIdRef.current === schemeId) {
        schemeRef.current = updated;
      }
      if (options?.deleted) {
        void queryClient.invalidateQueries({ queryKey: ['run'] });
      }
      scheduleSchemeReconcile(targetProjectId, schemeId);
    },
    [queryClient, reloadRunWithoutScheme, scheduleSchemeReconcile],
  );

  // The list of schemes changed in the editor: one created, copied, renamed, moved or deleted.
  const handleSchemesChange = useCallback(
    (targetProjectId: string) => {
      void queryClient.invalidateQueries({ queryKey: codingSchemesKey(targetProjectId) });
      // A rename or a move changes the schemes as loaded (their names; which one is first), unless a move of a
      // dimension or tag holds an optimistic order in the cache.
      if (!(projectIdRef.current === targetProjectId && schemeMovingRef.current)) {
        void queryClient.invalidateQueries({ queryKey: ['coding-scheme', targetProjectId] });
      }
      const currentRun = runRef.current;
      if (currentRun && projectIdRef.current === targetProjectId) {
        // A deleted scheme takes the tags the run kept in it along.
        void queryClient.invalidateQueries({ queryKey: runCodingSchemeKey(currentRun.summary.id) });
      }
      reloadRunWithoutScheme(targetProjectId);
    },
    [queryClient, reloadRunWithoutScheme],
  );

  const handleCreateAndApplyTag = useCallback(
    async (dimensionId: string, name: string, candidateIds: string[]) => {
      if (!projectId) return;
      const schemeId = activeSchemeIdRef.current;
      let updated: CodingScheme;
      try {
        updated = await createCodingTag(projectId, dimensionId, { name }, schemeId);
        await acceptScheme(projectId, updated);
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) {
          let existing: CodingTag | undefined;
          // Another browser may have just made this tag: reload the scheme and look for it.
          try {
            const fresh = await getCodingScheme(projectId, schemeId);
            await acceptScheme(projectId, fresh);
            const dimension = fresh.dimensions.find((entry) => entry.id === dimensionId);
            const lower = name.trim().toLowerCase();
            existing = dimension?.tags.find((tag) => tag.name.toLowerCase() === lower);
          } catch {
            // Only the reload may be forgiven here; fall through to report the original 409.
          }
          if (existing) {
            // Apply outside the reload's try/catch so a refusal from tagSteps reaches the popover as its own error,
            // and only once (tagSteps itself falls back to appError if the popover closed).
            await tagSteps(candidateIds, { add: [existing.id], remove: [] }, { reportError: 'popover' });
            return;
          }
        } else if (isSchemeRefusal(error)) {
          reloadScheme(projectId, schemeId);
        }
        if (!popoverOpenRef.current) {
          onErrorRef.current?.(error instanceof Error ? error.message : 'could not add the tag.');
        }
        throw error;
      }
      const dimension = updated.dimensions.find((entry) => entry.id === dimensionId);
      const lower = name.trim().toLowerCase();
      const created = dimension?.tags.find((tag) => tag.name.toLowerCase() === lower);
      if (created) {
        await tagSteps(candidateIds, { add: [created.id], remove: [] }, { reportError: 'popover' });
      }
    },
    [acceptScheme, projectId, reloadScheme, tagSteps],
  );

  // Coding scheme commands, on the scheme in use: /open coding scheme, /import codebook, /export codebook,
  // /new dimension, /new tag.
  const schemeCommands = useMemo<CommandHandlers | null>(() => {
    if (!projectId) return null;
    return {
      codingscheme: {
        run: async () => ((await openSchemeDialog()) ? undefined : NO_CODEBOOK),
      },
      importcodebook: {
        run: async () => ((await openSchemeDialog({ import: true })) ? undefined : NO_CODEBOOK),
      },
      exportcodebook:
        scheme.dimensions.length > 0
          ? {
              run: async () => {
                try {
                  await downloadCodebook(projectId, activeSchemeId);
                  return 'downloaded the codebook';
                } catch (error) {
                  return {
                    problem:
                      error instanceof Error ? lowerOutsideQuotes(error.message) : 'could not download the codebook',
                  };
                }
              },
            }
          : undefined,
      newdimension: {
        check: (arg: string) => {
          const checked = validateDimensionName(scheme, arg);
          return 'problem' in checked ? checked.problem : null;
        },
        describe: (arg: string) => {
          const checked = validateDimensionName(scheme, arg);
          return 'problem' in checked ? null : `add dimension "${checked.name}"`;
        },
        run: async (arg: string) => {
          const checked = validateDimensionName(scheme, arg);
          if ('problem' in checked) return checked;
          if (!(await mayAddCodebook())) return NO_CODEBOOK;
          try {
            const updated = await createCodingDimension(projectId, { name: checked.name }, activeSchemeId);
            await acceptScheme(projectId, updated);
            return `added dimension ${checked.name}`;
          } catch (error) {
            if (isSchemeRefusal(error)) reloadScheme(projectId, activeSchemeId);
            return { problem: error instanceof Error ? lowerOutsideQuotes(error.message) : 'could not add the dimension' };
          }
        },
      },
      newtag: {
        choices: () => newTagCommandChoices(scheme),
        check: (arg: string) => {
          const parsed = parseNewTagArg(scheme, arg);
          return 'problem' in parsed ? parsed.problem : null;
        },
        describe: (arg: string) => {
          const parsed = parseNewTagArg(scheme, arg);
          return 'problem' in parsed ? null : `add tag "${parsed.name}" to ${parsed.dimension.name}`;
        },
        run: async (arg: string) => {
          const parsed = parseNewTagArg(scheme, arg);
          if ('problem' in parsed) return parsed;
          try {
            const updated = await createCodingTag(projectId, parsed.dimension.id, { name: parsed.name }, activeSchemeId);
            await acceptScheme(projectId, updated);
            return `added tag ${parsed.name} to ${parsed.dimension.name}`;
          } catch (error) {
            if (isSchemeRefusal(error)) reloadScheme(projectId, activeSchemeId);
            return { problem: error instanceof Error ? lowerOutsideQuotes(error.message) : 'could not add the tag' };
          }
        },
      },
    };
  }, [acceptScheme, activeSchemeId, mayAddCodebook, openSchemeDialog, projectId, reloadScheme, scheme]);
  useCommands(schemeCommands);

  const popoverSteps = useMemo<CandidateFrame[]>(() => {
    if (!popover || !run) return [];
    const byId = new Map(run.candidates.map((candidate) => [candidate.id, candidate]));
    return popover.candidateIds
      .map((id) => byId.get(id))
      .filter((candidate): candidate is CandidateFrame => Boolean(candidate));
  }, [popover, run]);

  const value = useMemo<CodingContextValue>(
    () => ({
      scheme,
      hasDimensions: scheme.dimensions.length > 0,
      schemes,
      activeSchemeId,
      hiddenTags,
      tagSteps,
      openTagPopover,
      openSchemeDialog,
      previewSwitch,
      switchRunScheme,
      clearHiddenTags,
    }),
    [
      activeSchemeId,
      clearHiddenTags,
      hiddenTags,
      openSchemeDialog,
      openTagPopover,
      previewSwitch,
      scheme,
      schemes,
      switchRunScheme,
      tagSteps,
    ],
  );

  const paletteSchemes = useMemo(() => schemes.map((item) => item.dimension_names ?? []), [schemes]);

  return (
    <CodingContext.Provider value={value}>
      <SchemePaletteProvider schemes={paletteSchemes}>
      {children}
      {popover && popoverSteps.length > 0 ? (
        <TagChoice
          anchor={popover.anchor}
          onClose={closeTagPopover}
          onCreateAndApplyTag={handleCreateAndApplyTag}
          onOpenScheme={() => void openSchemeDialog()}
          onTag={handlePopoverTag}
          returnFocusTo={popover.returnFocusTo}
          scheme={scheme}
          stepNumbers={stepNumbers}
          steps={popoverSteps}
        />
      ) : null}
      {schemeDialog && projectId ? (
        <CodingSchemeDialog
          initialSchemeId={schemeDialog.schemeId ?? activeSchemeId}
          initialView={schemeDialog.view}
          onClose={closeSchemeDialog}
          onMovingChange={handleSchemeMovingChange}
          onSchemeChange={acceptScheme}
          onSchemeRefusal={handleSchemeRefusal}
          onSchemesChange={handleSchemesChange}
          projectId={projectId}
          runSchemeId={run ? activeSchemeId : null}
          schemes={schemes}
          viewRequestNonce={schemeDialog.nonce}
        />
      ) : null}
      {codebookDialog}
      </SchemePaletteProvider>
    </CodingContext.Provider>
  );
}
