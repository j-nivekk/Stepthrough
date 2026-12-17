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

import { ApiError, createCodingDimension, createCodingTag, downloadCodebook, getCodingScheme, tagRunCandidates } from '../api';
import {
  EMPTY_CODING_SCHEME,
  isSchemeRefusal,
  newTagCommandChoices,
  parseNewTagArg,
  patchCandidateTags,
  validateDimensionName,
  withCandidateTags,
  type TagDelta,
} from '../lib/coding';
import { codebookNoticeAnswered, keepCodebookNoticeAnswered } from '../lib/codebookNotice';
import { useCommands, type CommandHandlers } from '../lib/commandRegistry';
import { lowerOutsideQuotes } from '../lib/formatters';
import { reviewNumbers } from '../lib/stepNumbers';
import type { CandidateFrame, CodingScheme, CodingTag, RunDetail } from '../types';
import { codebookQuestion } from './CodebookQuestion';
import { CodingSchemeDialog } from './CodingSchemeDialog';
import { useConfirm } from './ConfirmDialog';
import { TagChoice, type TagPopoverAnchor } from './TagChoice';

const SETTLE_MS = 600;
const NO_CODEBOOK = { problem: 'the project stays without a codebook' };

export interface TagStepsOptions {
  /** Where to surface a refusal: 'popover' falls back to appError only if the popover closed before the answer;
   *  'handled' leaves display solely to the caller (e.g. command bar); 'app' always reports to appError. */
  reportError?: 'popover' | 'handled' | 'app';
}

export interface OpenSchemeDialogOptions {
  /** Open straight into the CSV codebook import view. */
  import?: boolean;
}

export interface CodingContextValue {
  scheme: CodingScheme;
  hasDimensions: boolean;
  tagSteps: (candidateIds: string[], delta: TagDelta, options?: TagStepsOptions) => Promise<void>;
  openTagPopover: (candidateIds: string[], anchor: TagPopoverAnchor) => void;
  /** False when the question about codebooks was answered with cancel, and the window stays closed. */
  openSchemeDialog: (options?: OpenSchemeDialogOptions) => Promise<boolean>;
}

const NO_CODING: CodingContextValue = {
  scheme: EMPTY_CODING_SCHEME,
  hasDimensions: false,
  tagSteps: async () => undefined,
  openTagPopover: () => undefined,
  openSchemeDialog: async () => false,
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

/**
 * Provides the project's coding scheme, optimistic race-safe tagging, the tag popover, and the scheme
 * editor dialog to everything under it (cards, rows, gallery, toolbar, menus, and commands).
 */
export function CodingProvider({ projectId, run, onError, children }: CodingProviderProps) {
  const queryClient = useQueryClient();
  const [popover, setPopover] = useState<OpenTagPopover | null>(null);
  const [schemeDialog, setSchemeDialog] = useState<{ view: 'scheme' | 'import'; nonce: number } | null>(null);

  const stepNumbers = useMemo(
    () => (run ? reviewNumbers(run.candidates, run.accepted_steps) : undefined),
    [run?.candidates, run?.accepted_steps],
  );

  const schemeQuery = useQuery<CodingScheme>({
    queryKey: ['coding-scheme', projectId],
    queryFn: () => getCodingScheme(projectId as string),
    enabled: Boolean(projectId),
  });
  const scheme = schemeQuery.data ?? EMPTY_CODING_SCHEME;

  // Keep latest values in refs so callbacks stay stable and quick successive clicks never read stale state.
  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;
  const schemeRef = useRef(scheme);
  schemeRef.current = scheme;
  const runRef = useRef(run);
  runRef.current = run;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const popoverOpenRef = useRef(false);
  popoverOpenRef.current = Boolean(popover);

  // Close the popover when switching runs or projects.
  const runId = run?.summary.id ?? null;
  useEffect(() => {
    popoverOpenRef.current = false;
    setPopover(null);
  }, [projectId, runId]);

  useEffect(() => {
    setSchemeDialog(null);
  }, [projectId]);

  // Optimistic tagging with per-run request serialisation and per-candidate sequence tracking so quick
  // successive clicks never overwrite each other (neither locally nor on the server).
  const seqRef = useRef(0);
  const latestSeqByCandidateRef = useRef(new Map<string, number>());
  const inFlightCountRef = useRef(0);
  const queueByRunRef = useRef(new Map<string, Promise<unknown>>());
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

  const clearSchemeSettleTimer = useCallback((targetProjectId: string) => {
    const existing = schemeSettleTimersRef.current.get(targetProjectId);
    if (existing !== undefined) {
      window.clearTimeout(existing);
      schemeSettleTimersRef.current.delete(targetProjectId);
    }
  }, []);

  // Answers from two concurrent scheme changes can arrive out of order: reload once the burst settles,
  // unless a move is currently saving on that project (which holds an optimistic order in the cache).
  const scheduleSchemeReconcile = useCallback(
    (targetProjectId: string) => {
      clearSchemeSettleTimer(targetProjectId);
      const timer = window.setTimeout(() => {
        schemeSettleTimersRef.current.delete(targetProjectId);
        if (projectIdRef.current === targetProjectId && schemeMovingRef.current) return;
        void queryClient.invalidateQueries({ queryKey: ['coding-scheme', targetProjectId] });
      }, SETTLE_MS);
      schemeSettleTimersRef.current.set(targetProjectId, timer);
    },
    [clearSchemeSettleTimer, queryClient],
  );

  const reloadScheme = useCallback(
    (targetProjectId?: string | null) => {
      const id = targetProjectId ?? projectIdRef.current;
      if (!id) return;
      clearSchemeSettleTimer(id);
      void queryClient.invalidateQueries({ queryKey: ['coding-scheme', id] });
    },
    [clearSchemeSettleTimer, queryClient],
  );

  const handleSchemeMovingChange = useCallback(
    (moving: boolean) => {
      schemeMovingRef.current = moving;
      if (moving && projectIdRef.current) clearSchemeSettleTimer(projectIdRef.current);
    },
    [clearSchemeSettleTimer],
  );

  const tagSteps = useCallback(
    async (candidateIds: string[], delta: TagDelta, options?: TagStepsOptions): Promise<void> => {
      const currentRun = runRef.current;
      const uniqueIds = Array.from(new Set(candidateIds));
      if (!currentRun || !uniqueIds.length || (!delta.add.length && !delta.remove.length)) return;

      const targetRunId = currentRun.summary.id;
      const targetProjectId = projectIdRef.current;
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
        // A refused tag change may mean a tag or dimension was changed or deleted elsewhere.
        reloadScheme(targetProjectId);
        const reportMode = options?.reportError ?? 'app';
        if (reportMode === 'app' || (reportMode === 'popover' && !popoverOpenRef.current)) {
          const message = error instanceof Error ? error.message : 'could not update tags.';
          onErrorRef.current?.(message);
        }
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
  /** Asked before what gives a project a codebook, once per project and tab. One that has a codebook already only
   *  opens in versions that know them, whatever the answer: nothing to ask then, and too late to export it first. */
  const mayAddCodebook = useCallback(async (): Promise<boolean> => {
    const id = projectIdRef.current;
    if (!id) return false;
    if (codebookNoticeAnswered(id)) return true;
    try {
      const queryKey = ['coding-scheme', id];
      const current =
        queryClient.getQueryData<CodingScheme>(queryKey) ??
        (await queryClient.fetchQuery<CodingScheme>({ queryKey, queryFn: () => getCodingScheme(id) }));
      if (current.dimensions.length > 0) return true;
    } catch {
      return true; // what was asked for says itself that the scheme could not be loaded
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
      setSchemeDialog((current) => ({
        view: options?.import ? 'import' : 'scheme',
        nonce: (current?.nonce ?? 0) + 1,
      }));
      // step_count may have gone stale while tagging steps since the last time the dialog was open.
      if (projectId) {
        void queryClient.invalidateQueries({ queryKey: ['coding-scheme', projectId] });
      }
      return true;
    },
    [mayAddCodebook, projectId, queryClient],
  );

  const handlePopoverTag = useCallback(
    (candidateIds: string[], delta: TagDelta) => tagSteps(candidateIds, delta, { reportError: 'popover' }),
    [tagSteps],
  );

  // Single entry point for taking in a scheme returned by the server: cancels any in-flight reload first so
  // an older answer cannot overwrite the newer one, updates the cache for the project the request was for,
  // and reconciles once a burst settles.
  const acceptScheme = useCallback(
    async (targetProjectId: string, updated: CodingScheme, options?: { deleted?: boolean }) => {
      if (!targetProjectId) return;
      const queryKey = ['coding-scheme', targetProjectId];
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<CodingScheme>(queryKey, updated);
      if (projectIdRef.current === targetProjectId) {
        schemeRef.current = updated;
      }
      if (options?.deleted) {
        void queryClient.invalidateQueries({ queryKey: ['run'] });
      }
      scheduleSchemeReconcile(targetProjectId);
    },
    [queryClient, scheduleSchemeReconcile],
  );

  const handleCreateAndApplyTag = useCallback(
    async (dimensionId: string, name: string, candidateIds: string[]) => {
      if (!projectId) return;
      let updated: CodingScheme;
      try {
        updated = await createCodingTag(projectId, dimensionId, { name });
        await acceptScheme(projectId, updated);
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) {
          let existing: CodingTag | undefined;
          // Another browser may have just made this tag: reload the scheme and look for it.
          try {
            const fresh = await getCodingScheme(projectId);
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
          reloadScheme(projectId);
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

  // Project-level coding scheme commands: /open coding scheme, /import codebook, /export codebook, /new dimension, /new tag.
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
                  await downloadCodebook(projectId);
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
            const updated = await createCodingDimension(projectId, { name: checked.name });
            await acceptScheme(projectId, updated);
            return `added dimension ${checked.name}`;
          } catch (error) {
            if (isSchemeRefusal(error)) reloadScheme(projectId);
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
            const updated = await createCodingTag(projectId, parsed.dimension.id, { name: parsed.name });
            await acceptScheme(projectId, updated);
            return `added tag ${parsed.name} to ${parsed.dimension.name}`;
          } catch (error) {
            if (isSchemeRefusal(error)) reloadScheme(projectId);
            return { problem: error instanceof Error ? lowerOutsideQuotes(error.message) : 'could not add the tag' };
          }
        },
      },
    };
  }, [acceptScheme, mayAddCodebook, openSchemeDialog, projectId, reloadScheme, scheme]);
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
      tagSteps,
      openTagPopover,
      openSchemeDialog,
    }),
    [openSchemeDialog, openTagPopover, scheme, tagSteps],
  );

  return (
    <CodingContext.Provider value={value}>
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
          initialView={schemeDialog.view}
          loadError={
            schemeQuery.isError
              ? schemeQuery.error instanceof Error
                ? lowerOutsideQuotes(schemeQuery.error.message)
                : 'could not load the coding scheme.'
              : null
          }
          loading={schemeQuery.isLoading}
          onClose={() => setSchemeDialog(null)}
          onMovingChange={handleSchemeMovingChange}
          onSchemeChange={acceptScheme}
          onSchemeRefusal={reloadScheme}
          projectId={projectId}
          scheme={scheme}
          viewRequestNonce={schemeDialog.nonce}
        />
      ) : null}
      {codebookDialog}
    </CodingContext.Provider>
  );
}
