import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react';

import { mergePathwayScreens, notePathwayFigure, restoreRunPhases, setRunPhase } from '../../api';
import interItalicUrl from '../../assets/fonts/InterVariable-Italic.ttf?url';
import interUrl from '../../assets/fonts/InterVariable.ttf?url';
import { markPathwayTutorialSeen, PathwayTutorial, pathwayTutorialSeen } from '../../components/pathwayTutorial/PathwayTutorial';
import { downloadBlob, downloadText } from '../../lib/accountLinks';
import { APP_VERSION } from '../../lib/buildInfo';
import { buildPathwayFigure, formatPathwayTime, pathwayColumnsFor, pathwayFrameWidth, pathwayScale, type PathwayFigureOptions, type PathwayNotesPlacement } from '../../lib/pathwayFigure';
import { record, undoChanges } from '../../lib/pathwayHistory';
import { screenName } from '../../lib/pathwayReturns';
import { screenshotUrl, screenshotWidth } from '../../lib/screenshots';
import { renderPathwayPng } from '../../lib/pathwayPng';
import {
  clampPathwayZoom,
  pathwayDisplaySummary,
  PATHWAY_ZOOM_MAX,
  PATHWAY_ZOOM_MIN,
  type PathwayView,
} from '../../lib/pathwayView';
import { rangeFillStyle } from '../../lib/rangeFill';
import { recordingAspect } from '../../lib/stepLayout';
import { candidateCode, candidateIndices, candidatePhrase, reviewNumbers } from '../../lib/stepNumbers';
import {
  buildStepCommandPreview,
  bulkDecisionConfirm,
  decisionMeta,
  describeResolvedTargets,
  normalizeStepScope,
  pluralSteps,
  resolveStepTargets,
  type StepScope,
} from '../../lib/stepTargets';
import { isCommandBarInput, splitFilename } from '../../lib/utils';
import type { CandidateChanges, CandidateFrame, CandidateStatus, Pathway, PathwayDetail, PathwayStep, RecordingSummary, RunDetail } from '../../types';
import { useElementWidth } from '../analysis/useElementWidth';
import { holdPlace, keepPlace, type HeldPlace } from './holdPlace';
import {
  PathwayCanvas,
  type PathwayCanvasHandle,
  type PathwayFocusRequest,
  type PathwayUndoable,
  type PhaseRequest,
} from './PathwayCanvas';
import { usePathwayPeek } from './usePathwayPeek';
import { track } from '../../lib/usage';
import { PlaceholderFigure } from '../../components/Placeholders';
import { useCommands, type CommandHandlers } from '../../lib/commandRegistry';
import { argNumber, type CommandHandler } from '../../lib/commands';

interface PathwayPanelProps {
  busyExternal?: boolean;
  commandsEnabled: boolean;
  downloadHandlerRef?: MutableRefObject<((format: 'png' | 'svg') => void) | null>;
  focusRequest?: PathwayFocusRequest | null;
  onGoToSteps: (candidateId?: string) => void;
  /** Opens the about panel at the bottom right, where the tutorial stays within reach. */
  onOpenAbout: () => void;
  onPlayFromStep: (candidate: CandidateFrame) => void;
  onSetStatuses: (candidateIds: string[], status: CandidateStatus) => Promise<string[]>;
  onUpdateCandidate: (candidateId: string, changes: CandidateChanges) => void;
  onViewChange: (updater: PathwayView | ((current: PathwayView) => PathwayView)) => void;
  pathway: Pathway | undefined;
  pathwayError: boolean;
  pathwayFetching: boolean;
  pathwayPlaceholder: boolean;
  projectName: string;
  recording: RecordingSummary | null;
  run: RunDetail;
  view: PathwayView;
}

/** Both draw boxes as screens; they differ in how readily two steps count as one. The tooltip says when to use
 * which, the line under the controls what the chosen one does. */
const DETAILS: Array<[PathwayDetail, string, string, string]> = [
  [
    'screens',
    'screens',
    'for the journey as places: how many screens, in what order, and where people came back',
    'by screens, a page stays one box while it is scrolled or typed in, after a pop-up over it closes, and when it comes back.',
  ],
  [
    'steps',
    'steps',
    'for every action on its own, such as each scroll through a feed; also to check what screens put together',
    'by steps, every step has a box of its own; only the same picture again, or your own correction, shares one.',
  ],
];
type FigureFormat = 'svg' | 'png';
const FORMATS: Array<[FigureFormat, string]> = [
  ['svg', 'a drawing to finish in a design program: sharp at any size, text stays text, every screen is a group'],
  ['png', "a picture at twice the figure's size, for slides, documents and the web"],
];
const NOTES: Array<[PathwayNotesPlacement, string, string]> = [
  ['under', 'under screens', 'notes under each screen'],
  ['key', 'in a key', 'notes in a list below the chart'],
  ['hidden', 'off', 'leave the notes out'],
];
// Optional detours: trips off the main way through that come back to it (services/pathway.py). Some interactions
// are optional, so counting their steps would not say faithfully how many steps an activity takes.
const DETOURS: Array<[boolean, string, string]> = [
  [true, 'counted', 'the steps of optional detours count as the others'],
  [false, 'left out', 'leave the steps of optional detours (trips off the main way that come back to it) out of the counts and the numbers; they get letters, as in 13a'],
];

/** The borders of the frame the figure is in (styles.css .pathway-scroll), in pixels. */
const FRAME_BORDERS = 2;

/** Today as YYYY-MM-DD, by the clock of this computer. */
function localDate(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** A screenshot as a data URI no wider than `maxWidth`, so the downloaded figure needs no other files. */
async function embedImage(url: string, maxWidth: number): Promise<string> {
  const response = await fetch(url, { credentials: 'include' });
  if (!response.ok) throw new Error('could not load a screenshot for the figure.');
  const bitmap = await createImageBitmap(await response.blob());
  const scale = Math.min(1, maxWidth / bitmap.width);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  try {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('could not prepare a screenshot for the figure.');
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  } finally {
    bitmap.close();
  }
  return canvas.toDataURL('image/jpeg', 0.86);
}

const HISTORY_LIMIT = 30;

function isEditableTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
}

export function PathwayPanel({
  busyExternal = false,
  commandsEnabled,
  downloadHandlerRef,
  focusRequest,
  onGoToSteps,
  onOpenAbout,
  onPlayFromStep,
  onSetStatuses,
  onUpdateCandidate,
  onViewChange: setView,
  pathway: pathwayData,
  pathwayError,
  pathwayFetching,
  pathwayPlaceholder,
  projectName,
  recording,
  run,
  view,
}: PathwayPanelProps) {
  const queryClient = useQueryClient();
  const editingCandidates = useIsMutating({ mutationKey: ['candidate-update'] }) > 0;
  const [areaRef, areaWidth] = useElementWidth<HTMLDivElement>();
  const [downloading, setDownloading] = useState<FigureFormat | null>(null);
  const [downloadError, setDownloadError] = useState('');
  const [statusBusy, setStatusBusy] = useState(false);
  const [tutorialOpen, setTutorialOpen] = useState(false);
  const canvasRef = useRef<PathwayCanvasHandle | null>(null);
  // Shared undo history and status message across both populated and empty pathway states.
  const [history, setHistory] = useState<PathwayUndoable[]>([]);
  const [message, setMessage] = useState<{ text: string; key: number } | null>(null);
  // Shown once, until the tutorial is started or the invitation dismissed.
  const [invite, setInvite] = useState(() => !pathwayTutorialSeen());
  useEffect(() => {
    if (invite) track({ kind: 'tutorial_invited' });
    // once, when the pathway first shows with the invitation
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // After the invitation goes, a note in its place says where the tutorial is from then on. Its colour drains
  // from right to left as a countdown, and the note goes when it is empty (or with its ×).
  const [aboutNote, setAboutNote] = useState(false);
  const [tutorialFromInvite, setTutorialFromInvite] = useState(false);
  // The phases panel, open on its list, on a stretch of steps for a new phase, or on a phase to change.
  const [phases, setPhases] = useState<PhaseRequest | null>(null);
  // The display menu: notes, detours, times, title and legend. It closes with a click elsewhere, Escape, or the
  // focus leaving it.
  const [displayOpen, setDisplayOpen] = useState(false);
  const displayRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!displayOpen) return;
    const closeOutside = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || !displayRef.current?.contains(event.target)) setDisplayOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isCommandBarInput(event.target)) return;
      event.stopPropagation();
      setDisplayOpen(false);
      displayRef.current?.querySelector<HTMLButtonElement>('[data-display-toggle]')?.focus();
    };
    window.addEventListener('pointerdown', closeOutside, true);
    document.addEventListener('keydown', closeOnEscape, true);
    return () => {
      window.removeEventListener('pointerdown', closeOutside, true);
      document.removeEventListener('keydown', closeOnEscape, true);
    };
  }, [displayOpen]);

  const runId = run.summary.id;
  useEffect(() => {
    setPhases(null);
    setHistory([]);
    setMessage(null);
  }, [runId]);

  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage((current) => (current?.key === message.key ? null : current)), 6000);
    return () => window.clearTimeout(timer);
  }, [message]);

  const say = useCallback((text: string | null) => {
    setMessage(text ? { text, key: Date.now() } : null);
  }, []);

  const pushHistory = useCallback((entry: PathwayUndoable) => {
    setHistory((current) => [...current.slice(-(HISTORY_LIMIT - 1)), entry]);
  }, []);

  const replaceHistory = useCallback((target: PathwayUndoable, next: PathwayUndoable) => {
    setHistory((current) => current.map((item) => (item === target ? next : item)));
  }, []);

  const removeHistory = useCallback((target: PathwayUndoable) => {
    setHistory((current) => current.filter((item) => item !== target));
  }, []);

  const mergeMutation = useMutation({
    mutationFn: ({ sourceId, targetId }: { sourceId: string; targetId: string }) =>
      mergePathwayScreens(runId, sourceId, targetId, view.detail),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['run', runId] }),
        queryClient.invalidateQueries({ queryKey: ['pathway', runId] }),
      ]);
    },
  });
  const pathway = run.accepted_steps.length > 0 ? pathwayData : undefined;
  const updating = pathwayFetching || pathwayPlaceholder || mergeMutation.isPending || editingCandidates || statusBusy || busyExternal;
  const stepNumbers = useMemo(() => reviewNumbers(run.candidates, run.accepted_steps), [run.candidates, run.accepted_steps]);
  const candidateIdx = useMemo(() => candidateIndices(run.candidates), [run.candidates]);

  const setStatuses = useCallback(
    async (candidateIds: string[], status: CandidateStatus): Promise<string[]> => {
      setStatusBusy(true);
      try {
        return await onSetStatuses(candidateIds, status);
      } finally {
        setStatusBusy(false);
      }
    },
    [onSetStatuses],
  );

  const undo = useCallback(async () => {
    const entry = history[history.length - 1];
    if (!entry || updating) return;
    setHistory((current) => current.slice(0, -1));
    if ('phases' in entry) {
      try {
        await restoreRunPhases(runId, entry.phases.before, entry.phases.after);
        say(`undone: ${entry.label}`);
      } catch {
        say(`not undone (${entry.label}): someone else has changed the phases since, so they stay as they are`);
      } finally {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['pathway', runId] }),
          queryClient.invalidateQueries({ queryKey: ['run', runId] }),
        ]);
      }
      return;
    }
    const { changes, kept } = undoChanges(entry, run.candidates);
    const statusBatches = new Map<CandidateStatus, string[]>();
    const otherChanges: Array<[string, CandidateChanges]> = [];
    for (const [id, change] of changes) {
      const keys = Object.keys(change);
      if (keys.length === 1 && change.status) {
        const batch = statusBatches.get(change.status) ?? [];
        batch.push(id);
        statusBatches.set(change.status, batch);
      } else {
        otherChanges.push([id, change]);
      }
    }
    let failedCount = 0;
    for (const [targetStatus, ids] of statusBatches) {
      const failed = await setStatuses(ids, targetStatus);
      failedCount += failed.length;
    }
    for (const [id, change] of otherChanges) onUpdateCandidate(id, change);
    const others = kept ? `; ${kept === 1 ? 'one change' : `${kept} changes`} someone else made since stayed` : '';
    if (failedCount > 0) {
      say(`could not undo ${failedCount} of ${changes.length} steps`);
      return;
    }
    say(changes.length ? `undone: ${entry.label}${others}` : `nothing to undo of: ${entry.label}${others}`);
  }, [history, onUpdateCandidate, queryClient, run.candidates, runId, say, setStatuses, updating]);

  // Allow ⌘Z undo even if the pathway just became empty (e.g. after rejecting the last screen).
  useEffect(() => {
    if (run.accepted_steps.length > 0 || !history.length) return;
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z' && !event.shiftKey && !isEditableTarget(event.target)) {
        event.preventDefault();
        void undo();
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [history.length, run.accepted_steps.length, undo]);

  async function applyStatusDecision(
    steps: CandidateFrame[],
    status: CandidateStatus,
    label: string,
  ): Promise<string | { problem: string }> {
    const { doneWord, past } = decisionMeta(status);
    const changing = steps.filter((step) => step.status !== status);
    if (!changing.length) return `${label} already ${doneWord}`;
    const ids = changing.map((step) => step.id);
    const entryLabel = `${past} ${label}`;
    const entry = record(
      entryLabel,
      run.candidates,
      ids.map((id): [string, CandidateChanges] => [id, { status }]),
    );
    pushHistory(entry);
    const failed = await setStatuses(ids, status);
    if (failed.length) {
      removeHistory(entry);
      const problem = `could not update ${failed.length} of ${ids.length} steps`;
      say(problem);
      return { problem };
    }
    say(entryLabel);
    const already = steps.length - changing.length;
    return already > 0 ? `${past} ${pluralSteps(changing.length)} (${already} already ${doneWord})` : entryLabel;
  }

  const aspect = recordingAspect(recording?.width, recording?.height);
  const options: PathwayFigureOptions = useMemo(
    () => ({ notes: view.notes, times: view.times, caption: view.caption, countDetours: view.countDetours }),
    [view.notes, view.times, view.caption, view.countDetours],
  );
  const filename = recording?.filename ?? run.summary.recording_id;
  const hasDetours = Boolean(pathway && pathway.main_step_count !== undefined && pathway.main_step_count < pathway.step_count);

  // On the page, a row takes as many boxes as fit the space with little shrinking, so its labels stay readable, or as
  // many as fit at the smaller size the reader chose; a downloaded figure has the same rows. Drawn anew only when that
  // number changes, not with every pixel of a resize.
  const space = Math.max(0, areaWidth - FRAME_BORDERS);
  const rowSize = view.zoom === null ? null : Math.min(1, view.zoom); // beyond 100% the rows stay
  const columns = useMemo(
    () => (pathway && space > 0 ? pathwayColumnsFor({ pathway, options, aspect }, space, rowSize) : undefined),
    [pathway, options, aspect, space, rowSize],
  );
  // The boxes draw a copy of each screenshot as wide as they are (at most at full size, or as zoomed in), not the
  // screenshot itself; the hovered step's preview shows in the same box. Only a different copy draws them again.
  const boxWidth = pathwayFrameWidth(aspect) * Math.max(1, view.zoom ?? 1);
  const copyWidth = screenshotWidth(boxWidth);

  /** The figure of a pathway, for a file or the page: there, its boxes and step numbers can be selected, dragged and
   *  previewed. Both have the same rows. */
  function figureFor(source: Pathway, imageFor: (step: PathwayStep) => string, page = false) {
    // With the optional detours left out, the counts are those of the main way through, and say what was left out.
    const detourSteps = source.main_step_count === undefined ? 0 : source.step_count - source.main_step_count;
    const counts =
      options.countDetours === false && detourSteps > 0
        ? `${plural(source.main_step_count ?? 0, 'step', 'steps')} on ${plural(source.main_screen_count ?? 0, 'screen', 'screens')}, ` +
          `plus ${detourSteps} in optional detours`
        : `${plural(source.step_count, 'step', 'steps')} on ${plural(source.screen_count, 'screen', 'screens')}`;
    const parts = [projectName, counts, recording ? formatPathwayTime(recording.duration_ms) : ''].filter(Boolean);
    return buildPathwayFigure({
      pathway: source,
      options,
      aspect,
      title: filename,
      subtitle: parts.join(' · '),
      date: localDate(),
      version: APP_VERSION,
      imageFor,
      peek: page,
      columns,
    });
  }

  const figure = useMemo(
    () =>
      pathway && pathway.screens.length
        ? figureFor(pathway, (step) => screenshotUrl(step.image_url, boxWidth), true)
        : null,
    // figureFor reads only what is listed here; the selection is drawn over the figure (PathwayCanvas)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- boxWidth matters only through copyWidth
    [pathway, options, aspect, filename, projectName, recording?.duration_ms, columns, copyWidth],
  );
  const peek = usePathwayPeek(pathway, figure?.svg, boxWidth, !view.countDetours);
  // One object per figure: React sets the markup again whenever it gets a new object, even with the same text, and
  // the analysis page renders every second for its clock. That would draw the chart anew each second and take
  // away the step a pointer is resting on.
  const figureMarkup = useMemo(() => (figure ? { __html: figure.svg } : undefined), [figure]);

  const scale = figure ? pathwayScale(figure.width, space, view.zoom) : 1;
  const heldRef = useRef<HeldPlace | null>(null);
  /** The size of the figure on the page (null fits it), keeping the reader's place in it. */
  function setSize(control: Element, zoom: number | null) {
    heldRef.current = holdPlace(control, heldRef.current);
    setView((current) => ({ ...current, zoom }));
  }
  useLayoutEffect(() => {
    if (heldRef.current) keepPlace(heldRef.current);
    // only when the size changed: the figure is drawn anew for other reasons as well, which hold nothing
  }, [view.zoom]);

  async function handleDownload(format: FigureFormat) {
    if (!pathway || updating) return;
    setDownloading(format);
    setDownloadError('');
    try {
      const shown = new Map(pathway.steps.map((step) => [step.step_id, step]));
      const images = new Map<string, string>();
      // Three times the size it is drawn at, so the screenshots stay sharp in print.
      const maxWidth = pathwayFrameWidth(aspect) * 3;
      for (const screen of pathway.screens) {
        const step = shown.get(screen.image_step_id);
        // a copy at least that wide (not the screenshot itself, often many times larger), made smaller to fit
        if (step) images.set(step.step_id, await embedImage(screenshotUrl(step.image_url, maxWidth, 1), maxWidth));
      }
      const file = figureFor(pathway, (step) => images.get(step.step_id) ?? '');
      const name = `${splitFilename(filename).base}-pathway.${format}`;
      if (format === 'svg') downloadText(name, `<?xml version="1.0" encoding="UTF-8"?>\n${file.svg}\n`, 'image/svg+xml');
      else downloadBlob(name, await renderPathwayPng(file, { regular: interUrl, italic: interItalicUrl }));
      void notePathwayFigure(run.summary.id, format).catch(() => undefined); // for the usage and progress reports
      return true;
    } catch (error) {
      setDownloadError(error instanceof Error ? error.message : 'could not make the figure.');
    } finally {
      setDownloading(null);
    }
  }

  useEffect(() => {
    if (!downloadHandlerRef) return;
    downloadHandlerRef.current =
      pathway && pathway.screens.length > 0 && !updating && !downloading
        ? (format) => {
            void handleDownload(format);
          }
        : null;
    return () => {
      downloadHandlerRef.current = null;
    };
  });

  function openTutorial() {
    track({ kind: 'tutorial_opened', from: invite ? 'invitation' : 'pathway' });
    markPathwayTutorialSeen();
    setTutorialFromInvite(invite);
    setInvite(false);
    setTutorialOpen(true);
  }

  function dismissInvite() {
    markPathwayTutorialSeen();
    setInvite(false);
    setAboutNote(true);
  }

  const tutorialLink = (
    <button className="analysis-task-link subtle" onClick={openTutorial} type="button">
      how to work with pathways
    </button>
  );
  const tutorial = tutorialOpen ? (
    <PathwayTutorial
      onClose={() => {
        setTutorialOpen(false);
        if (tutorialFromInvite) setAboutNote(true);
        setTutorialFromInvite(false);
      }}
    />
  ) : null;
  // keyed apart, so the note is a new element: the focus of a click on "not now" must not carry over into it and
  // hold its line (which stops while the note is hovered or focused)
  const invitation = invite ? (
    <div className="pathway-invite" key="invite">
      <span>
        <b>new to pathways?</b> a hands-on tutorial on a practice recording shows how to read, check and correct a
        pathway. it takes about 5 minutes.
      </span>
      <button className="analysis-pill success" onClick={openTutorial} type="button">
        start the tutorial
      </button>
      <button className="analysis-task-link subtle" onClick={dismissInvite} type="button">
        not now
      </button>
    </div>
  ) : aboutNote ? (
    <div aria-live="polite" className="pathway-invite pathway-invite-after" key="about-note">
      <span aria-hidden="true" className="pathway-invite-fill" onAnimationEnd={() => setAboutNote(false)} />
      <span>
        you can always come back to the tutorial under{' '}
        <button
          className="analysis-task-link"
          onClick={() => {
            setAboutNote(false);
            onOpenAbout();
          }}
          type="button"
        >
          about
        </button>
        , at the bottom right.
      </span>
      <button aria-label="close" className="pathway-invite-close" onClick={() => setAboutNote(false)} type="button">
        ×
      </button>
    </div>
  ) : null;

  // ── Command bar handlers in the pathway: both pathway controls and step decisions/navigation ──
  const onOrToggle = (value: string, now: boolean) => (value ? value === 'on' : !now);
  const candidateById = useMemo(() => new Map(run.candidates.map((candidate) => [candidate.id, candidate])), [run.candidates]);

  function selectionSummary(): { steps: CandidateFrame[]; label: string } | null {
    const sel = canvasRef.current?.getSelection();
    if (!sel || !sel.candidateIds.length) return null;
    const steps = sel.candidateIds
      .map((id) => candidateById.get(id))
      .filter((step): step is CandidateFrame => Boolean(step));
    if (!steps.length) return null;
    const cands = candidatePhrase(
      steps.map((step) => candidateIdx.get(step.id)).filter((value): value is number => value !== undefined),
    );
    if (sel.kind === 'boxes' && sel.boxes.length === 1) {
      const box = sel.boxes[0];
      const countPart = steps.length === 1 ? (stepNumbers.get(steps[0].id)?.name ?? '1 step') : pluralSteps(steps.length);
      return { steps, label: `${screenName(box)}: ${countPart}${cands ? ` (${cands})` : ''}` };
    }
    if (sel.kind === 'boxes' && sel.boxes.length > 1) {
      return { steps, label: `${sel.boxes.length} selected screens (${pluralSteps(steps.length)})` };
    }
    if (steps.length === 1) {
      const name = stepNumbers.get(steps[0].id)?.name ?? `candidate ${steps[0].detector_index}`;
      return { steps, label: cands ? `${name} (${cands})` : name };
    }
    return { steps, label: `the ${pluralSteps(steps.length, 'selected')}${cands ? ` (${cands})` : ''}` };
  }

  const previewSteps = (steps: CandidateFrame[], heading?: string) =>
    buildStepCommandPreview(steps, {
      candidates: run.candidates,
      acceptedSteps: run.accepted_steps,
      pathway,
      numbers: stepNumbers,
      heading,
    });

  const selectedFirstCandidate = (): CandidateFrame | null => {
    const sel = canvasRef.current?.getSelection();
    const firstId = sel?.candidateIds[0];
    return firstId ? candidateById.get(firstId) ?? null : null;
  };

  function resolvePathwayDecision(
    arg: string,
  ): { steps: CandidateFrame[]; scope: StepScope | null; label: string } | { problem: string } {
    if (!arg.trim()) {
      const sel = selectionSummary();
      return sel
        ? { steps: sel.steps, scope: null, label: sel.label }
        : { problem: 'select a box or step, or give a number (e.g. s5, 12, c14, all)' };
    }
    const scope = normalizeStepScope(arg);
    if (scope) {
      if (scope === 'all') {
        return run.candidates.length
          ? { steps: run.candidates, scope, label: `all ${pluralSteps(run.candidates.length)}` }
          : { problem: 'this run has no steps' };
      }
      if (scope === 'shown') {
        const shown = run.candidates.filter((step) => step.status === 'accepted');
        return shown.length
          ? { steps: shown, scope: 'accepted', label: pluralSteps(shown.length, 'accepted') }
          : { problem: 'there are no accepted steps in the pathway' };
      }
      if (scope === 'selected') {
        const sel = selectionSummary();
        return sel ? { steps: sel.steps, scope, label: sel.label } : { problem: 'no box or step is selected' };
      }
      const matching = run.candidates.filter((step) => step.status === scope);
      if (!matching.length) {
        const emptyLabel = scope === 'pending' ? 'undecided' : scope;
        return { problem: `there are no ${emptyLabel} steps` };
      }
      const adjective = scope === 'pending' ? 'undecided' : scope;
      return { steps: matching, scope, label: pluralSteps(matching.length, adjective) };
    }
    const resolved = resolveStepTargets(arg, {
      candidates: run.candidates,
      acceptedSteps: run.accepted_steps,
      pathway,
      preferPathStep: !view.countDetours,
      numbers: stepNumbers,
    });
    if ('problem' in resolved) return resolved;
    return {
      steps: resolved.steps,
      scope: null,
      label: describeResolvedTargets(resolved, run.candidates, stepNumbers),
    };
  }

  function pathwayDecisionChoices(status: CandidateStatus) {
    const { verb, doneWord } = decisionMeta(status);
    const all = run.candidates;
    const pendingCount = all.filter((step) => step.status === 'pending').length;
    const acceptedCount = all.filter((step) => step.status === 'accepted').length;
    const rejectedCount = all.filter((step) => step.status === 'rejected').length;
    const sel = selectionSummary();
    const allChanging = all.filter((step) => step.status !== status).length;
    const allNote = !all.length
      ? 'no steps'
      : !allChanging
        ? `all ${all.length} already ${doneWord}`
        : `${all.length} steps in run (${allChanging} to ${verb})`;
    const choices: Array<{ value: string; note?: string; suggest?: boolean }> = [{ value: 'all', note: allNote }];
    if (status !== 'pending') {
      choices.push({ value: 'pending', note: pendingCount ? `${pendingCount} undecided` : 'none undecided' });
    }
    if (status !== 'accepted') {
      choices.push({ value: 'accepted', note: acceptedCount ? `${acceptedCount} accepted` : 'none accepted' });
    }
    if (status !== 'rejected') {
      choices.push({ value: 'rejected', note: rejectedCount ? `${rejectedCount} rejected` : 'none rejected' });
    }
    if (sel && status !== 'accepted') {
      choices.push({ value: 'selected', note: sel.label });
    } else {
      choices.push({ value: 'selected', note: 'nothing selected', suggest: false });
    }
    return choices;
  }

  function pathwayDecisionHandler(status: CandidateStatus): CommandHandler {
    const { verb, doneWord } = decisionMeta(status);
    return {
      choices: () => pathwayDecisionChoices(status),
      check: (arg: string) => {
        if (updating) return 'a pathway update is in progress';
        const found = resolvePathwayDecision(arg);
        return 'problem' in found ? found.problem : null;
      },
      describe: (arg: string) => {
        const found = resolvePathwayDecision(arg);
        if ('problem' in found) return null;
        const { steps, scope, label } = found;
        if (!scope && steps.length === 1) return label;
        const changing = steps.filter((step) => step.status !== status).length;
        const already = steps.length - changing;
        if (!changing) return `${label} (already ${doneWord})`;
        return already ? `${label} (${changing} to ${verb}, ${already} already ${doneWord})` : `${label} (${changing} to ${verb})`;
      },
      preview: (arg: string) => {
        const found = resolvePathwayDecision(arg);
        if ('problem' in found) return null;
        const changing = found.steps.filter((step) => step.status !== status);
        const shown = changing.length ? changing : found.steps;
        return previewSteps(shown, found.steps.length > 1 ? found.label : undefined);
      },
      confirm: (arg: string) => {
        const found = resolvePathwayDecision(arg);
        if ('problem' in found) return null;
        return bulkDecisionConfirm(status, found.steps, found.scope);
      },
      run: (arg: string) => {
        if (updating) return { problem: 'a pathway update is in progress' };
        const found = resolvePathwayDecision(arg);
        if ('problem' in found) return found;
        return applyStatusDecision(found.steps, status, found.label);
      },
    };
  }

  const sharedDecisionCommands: CommandHandlers = {
    accept: pathwayDecisionHandler('accepted'),
    reject: pathwayDecisionHandler('rejected'),
    reset: pathwayDecisionHandler('pending'),
    undo: {
      check: () => (!history.length ? 'nothing to undo' : updating ? 'a pathway change is in progress' : null),
      describe: () => (history.length ? history[history.length - 1].label : null),
      run: async () => {
        const entry = history[history.length - 1];
        if (!entry) return { problem: 'nothing to undo' };
        await undo();
        return `undone: ${entry.label}`;
      },
    },
    tutorial: { run: () => openTutorial() },
  };

  const populatedCommands: CommandHandlers = {
    ...sharedDecisionCommands,
    step: pathway
      ? {
          choices: () => {
            const screens = pathway.screens;
            const sel = canvasRef.current?.getSelection();
            const currentScreen = sel?.boxes[0] ?? (sel?.steps[0] ? screens.find((s) => s.id === sel.steps[0].screen_id) : undefined);
            const at = currentScreen ? screens.findIndex((s) => s.id === currentScreen.id) : -1;
            const nextScreen = screens[at < 0 ? 0 : at + 1];
            const prevScreen = screens[at < 0 ? screens.length - 1 : at - 1];
            return [
              { value: 'next', note: nextScreen ? screenName(nextScreen) : 'at the last screen' },
              { value: 'previous', note: prevScreen ? screenName(prevScreen) : 'at the first screen' },
              { value: 'prev', note: prevScreen ? screenName(prevScreen) : 'at the first screen', suggest: false },
              { value: 'first', note: screens[0] ? screenName(screens[0]) : 'no screens' },
              { value: 'last', note: screens.length ? screenName(screens[screens.length - 1]) : 'no screens' },
              { value: 'start', suggest: false },
            ];
          },
          check: (value: string) => {
            const lower = value.trim().toLowerCase();
            if (lower === 'next' || lower === 'previous' || lower === 'prev' || lower === 'first' || lower === 'last') {
              if (!pathway.screens.length) return 'no screens in the pathway';
              const sel = canvasRef.current?.getSelection();
              const currentScreen = sel?.boxes[0] ?? (sel?.steps[0] ? pathway.screens.find((s) => s.id === sel.steps[0].screen_id) : undefined);
              const at = currentScreen ? pathway.screens.findIndex((s) => s.id === currentScreen.id) : -1;
              if (lower === 'next' && at >= pathway.screens.length - 1) return 'this is the last screen';
              if ((lower === 'previous' || lower === 'prev') && at === 0) return 'this is the first screen';
              return null;
            }
            if (lower === 'pending') return 'undecided steps are in /steps — or use /accept pending here';
            const found = resolveStepTargets(
              value,
              {
                candidates: run.candidates,
                acceptedSteps: run.accepted_steps,
                pathway,
                preferPathStep: !view.countDetours,
                numbers: stepNumbers,
              },
              { single: true, allowScreenInSingle: true },
            );
            if ('problem' in found) return found.problem;
            const first = found.steps[0];
            if (first && first.status !== 'accepted') {
              const idx = candidateIdx.get(first.id);
              const code = idx !== undefined ? candidateCode(idx) : '';
              return `${stepNumbers.get(first.id)?.name ?? 'step'} is ${first.status === 'pending' ? 'undecided' : first.status}${code ? ` — use /accept ${code} to add it` : ''}`;
            }
            return null;
          },
          describe: (value: string) => {
            const lower = value.trim().toLowerCase();
            if (lower === 'next' || lower === 'previous' || lower === 'prev' || lower === 'first' || lower === 'last') {
              if (!pathway.screens.length) return null;
              const sel = canvasRef.current?.getSelection();
              const currentScreen = sel?.boxes[0] ?? (sel?.steps[0] ? pathway.screens.find((s) => s.id === sel.steps[0].screen_id) : undefined);
              const at = currentScreen ? pathway.screens.findIndex((s) => s.id === currentScreen.id) : -1;
              const index =
                lower === 'first'
                  ? 0
                  : lower === 'last'
                    ? pathway.screens.length - 1
                    : lower === 'next'
                      ? at < 0
                        ? 0
                        : at + 1
                      : at < 0
                        ? pathway.screens.length - 1
                        : at - 1;
              const target = pathway.screens[index];
              return target ? screenName(target) : null;
            }
            const found = resolveStepTargets(
              value,
              {
                candidates: run.candidates,
                acceptedSteps: run.accepted_steps,
                pathway,
                preferPathStep: !view.countDetours,
                numbers: stepNumbers,
              },
              { single: true, allowScreenInSingle: true },
            );
            return 'problem' in found ? null : describeResolvedTargets(found, run.candidates, stepNumbers);
          },
          preview: (value: string) => {
            const lower = value.trim().toLowerCase();
            if (!lower) return null;
            if (lower === 'next' || lower === 'previous' || lower === 'prev' || lower === 'first' || lower === 'last') {
              if (!pathway.screens.length) return null;
              const sel = canvasRef.current?.getSelection();
              const currentScreen = sel?.boxes[0] ?? (sel?.steps[0] ? pathway.screens.find((s) => s.id === sel.steps[0].screen_id) : undefined);
              const at = currentScreen ? pathway.screens.findIndex((s) => s.id === currentScreen.id) : -1;
              const index =
                lower === 'first'
                  ? 0
                  : lower === 'last'
                    ? pathway.screens.length - 1
                    : lower === 'next'
                      ? at < 0
                        ? 0
                        : at + 1
                      : at < 0
                        ? pathway.screens.length - 1
                        : at - 1;
              const target = pathway.screens[index];
              if (!target) return null;
              const stepById = new Map(pathway.steps.map((s) => [s.step_id, s]));
              const targetSteps = target.visits
                .flatMap((v) => v.step_ids)
                .map((id) => stepById.get(id)?.source_candidate_id)
                .map((cid) => (cid ? candidateById.get(cid) : undefined))
                .filter((c): c is CandidateFrame => Boolean(c));
              return previewSteps(targetSteps, targetSteps.length > 1 ? screenName(target) : undefined);
            }
            const found = resolveStepTargets(
              value,
              {
                candidates: run.candidates,
                acceptedSteps: run.accepted_steps,
                pathway,
                preferPathStep: !view.countDetours,
                numbers: stepNumbers,
              },
              { single: true, allowScreenInSingle: true },
            );
            if ('problem' in found) return null;
            return previewSteps(
              found.steps,
              found.steps.length > 1 ? describeResolvedTargets(found, run.candidates, stepNumbers) : undefined,
            );
          },
          run: (value: string) => {
            const lower = value.trim().toLowerCase();
            if (lower === 'next' || lower === 'previous' || lower === 'prev' || lower === 'first' || lower === 'last') {
              const position = lower === 'prev' ? 'previous' : lower;
              const moved = canvasRef.current?.selectScreenStep(position);
              if (!moved) return { problem: 'the pathway is still loading' };
              return 'problem' in moved ? moved : screenName(moved);
            }
            const found = resolveStepTargets(
              value,
              {
                candidates: run.candidates,
                acceptedSteps: run.accepted_steps,
                pathway,
                preferPathStep: !view.countDetours,
                numbers: stepNumbers,
              },
              { single: true, allowScreenInSingle: true },
            );
            if ('problem' in found) return found;
            const first = found.steps[0];
            if (!first) return { problem: 'no matching step found' };
            if (first.status !== 'accepted') {
              const idx = candidateIdx.get(first.id);
              const code = idx !== undefined ? candidateCode(idx) : '';
              return {
                problem: `${stepNumbers.get(first.id)?.name ?? 'step'} is ${first.status === 'pending' ? 'undecided' : first.status}${code ? ` — use /accept ${code} to add it` : ''}`,
              };
            }
            const jumped = canvasRef.current?.jumpToCandidate(first.id, found.onlyScreens ? 'screen' : 'step');
            if (!jumped) return { problem: 'that step is not on the pathway canvas' };
            return describeResolvedTargets(found, run.candidates, stepNumbers);
          },
        }
      : undefined,
    title: {
      preview: () => {
        const sel = selectedFirstCandidate();
        return sel ? previewSteps([sel]) : null;
      },
      run: (value: string) => canvasRef.current?.renameSelected(value) ?? { problem: 'select a box or step first' },
    },
    note: {
      preview: () => {
        const sel = selectedFirstCandidate();
        return sel ? previewSteps([sel]) : null;
      },
      run: (value: string) => canvasRef.current?.annotateSelected(value) ?? { problem: 'select a box or step first' },
    },
    popup: {
      preview: () => {
        const sel = selectionSummary();
        return sel ? previewSteps(sel.steps, sel.steps.length > 1 ? sel.label : undefined) : null;
      },
      run: (value: string) => {
        const next = value ? value === 'on' : undefined;
        return canvasRef.current?.togglePopupSelected(next) ?? { problem: 'select a box or step first' };
      },
    },
    playfrom: {
      preview: () => {
        const sel = selectedFirstCandidate();
        return sel ? previewSteps([sel]) : null;
      },
      run: () => {
        const candidate = selectedFirstCandidate();
        if (!candidate) return { problem: 'select a box or step first' };
        onPlayFromStep(candidate);
      },
    },
    boxes: {
      current: () => view.detail,
      run: (value) => {
        const detail = value as PathwayDetail;
        if (view.detail !== detail) track({ kind: 'boxes_switched', to: detail });
        setView((current) => ({ ...current, detail }));
        return `boxes: ${detail}`;
      },
    },
    notes: {
      current: () => (view.notes === 'hidden' ? 'off' : view.notes),
      run: (value) => {
        setView((current) => ({
          ...current,
          notes: (value === 'key' ? 'key' : value === 'off' ? 'hidden' : 'under') as PathwayNotesPlacement,
        }));
        return `notes: ${value}`;
      },
    },
    detours: hasDetours
      ? {
          current: () => (view.countDetours ? 'counted' : 'out'),
          run: (value) => {
            setView((current) => ({ ...current, countDetours: value === 'counted' }));
            return `detours: ${value === 'counted' ? 'counted' : 'out'}`;
          },
        }
      : undefined,
    times: {
      current: () => (view.times ? 'on' : 'off'),
      run: (value) => {
        const next = onOrToggle(value, view.times);
        setView((current) => ({ ...current, times: next }));
        return `visit times ${next ? 'on' : 'off'}`;
      },
    },
    legend: {
      current: () => (view.caption ? 'on' : 'off'),
      run: (value) => {
        const next = onOrToggle(value, view.caption);
        setView((current) => ({ ...current, caption: next }));
        return `title and legend ${next ? 'on' : 'off'}`;
      },
    },
    phases: pathway
      ? {
          run: () => {
            const button = document.querySelector('[data-phases-toggle]')?.getBoundingClientRect();
            setPhases({ list: true, at: { x: button?.left ?? 24, y: (button?.bottom ?? 80) + 6 } });
          },
        }
      : undefined,
    zoom: {
      current: () => (view.zoom === null ? 'fit' : String(Math.round(view.zoom * 100))),
      defaultValue: () => 'fit',
      run: (value) => {
        const percent = argNumber(value);
        const control = document.querySelector('.pathway-panel .candidate-size-slider') ?? document.querySelector('.pathway-panel');
        if (!control) return;
        const clamped = percent === null ? null : clampPathwayZoom(percent / 100);
        setSize(control, clamped);
        return clamped === null ? 'zoom: fit' : `zoom: ${Math.round(clamped * 100)}%`;
      },
    },
    download: figure
      ? {
          check: () => (downloading !== null || updating ? 'the figure is being made' : null),
          run: async (value) => {
            const downloaded = await handleDownload(value === 'svg' ? 'svg' : 'png');
            return downloaded ? `downloaded the ${value.toUpperCase()} figure` : { problem: 'could not download the figure' };
          },
        }
      : undefined,
  };

  useCommands(!commandsEnabled ? null : run.accepted_steps.length === 0 ? sharedDecisionCommands : populatedCommands);

  if (run.accepted_steps.length === 0) {
    const total = run.candidates.length;
    const pendingCandidates = run.candidates.filter((candidate) => candidate.status === 'pending');
    const rejectedCount = run.candidates.filter((candidate) => candidate.status === 'rejected').length;
    const stepsLink = (
      <button className="analysis-task-link" onClick={() => onGoToSteps()} type="button">
        steps
      </button>
    );
    const acceptFromEmpty = (targets: CandidateFrame[], label: string) => {
      void applyStatusDecision(targets, 'accepted', label);
    };
    return (
      <div className="pathway-panel" id="analysis-pathway" tabIndex={-1}>
        {invitation}
        {message ? (
          <div className="pathway-status" role="status">
            <span className="pathway-status-text" key={message.key}>
              {message.text}.{' '}
              {history.length && message.text === history[history.length - 1]?.label ? (
                <button className="analysis-task-link" disabled={updating} onClick={() => void undo()} type="button">
                  undo
                </button>
              ) : null}
            </span>
            {history.length ? (
              <span className="pathway-status-meta">
                <span className="pathway-status-keys">
                  <button className="analysis-task-link subtle" disabled={updating} onClick={() => void undo()} type="button">
                    undo ⌘Z
                  </button>
                </span>
              </span>
            ) : null}
          </div>
        ) : null}
        <div className="pathway-empty">
          {total === 0 ? (
            <p className="entry-empty-copy candidate-empty-copy">
              this run has no steps yet. new to pathways? {tutorialLink}.
            </p>
          ) : pendingCandidates.length > 0 && rejectedCount === 0 ? (
            <>
              <p className="entry-empty-copy candidate-empty-copy">
                a pathway is drawn from accepted steps. accept all {pluralSteps(total)} to examine and prune them right
                here, or review them under {stepsLink} first. new to pathways? {tutorialLink}.
              </p>
              <div className="pathway-empty-actions">
                <button
                  className="analysis-pill success"
                  disabled={updating}
                  onClick={() => acceptFromEmpty(run.candidates, `all ${pluralSteps(total)}`)}
                  type="button"
                >
                  {statusBusy ? 'accepting…' : `accept all ${pluralSteps(total)}`}
                </button>
                <button className="analysis-task-link subtle" onClick={() => onGoToSteps()} type="button">
                  go to steps
                </button>
              </div>
            </>
          ) : pendingCandidates.length > 0 && rejectedCount > 0 ? (
            <>
              <p className="entry-empty-copy candidate-empty-copy">
                a pathway is drawn from accepted steps — {pluralSteps(pendingCandidates.length, 'undecided')} and{' '}
                {rejectedCount} rejected so far. accept the undecided ones here, or review them under {stepsLink}. new to
                pathways? {tutorialLink}.
              </p>
              <div className="pathway-empty-actions">
                <button
                  className="analysis-pill success"
                  disabled={updating}
                  onClick={() => acceptFromEmpty(pendingCandidates, pluralSteps(pendingCandidates.length, 'undecided'))}
                  type="button"
                >
                  {statusBusy ? 'accepting…' : `accept ${pluralSteps(pendingCandidates.length, 'undecided')}`}
                </button>
                <button
                  className="analysis-task-link subtle"
                  disabled={updating}
                  onClick={() => acceptFromEmpty(run.candidates, `all ${pluralSteps(total)}`)}
                  type="button"
                >
                  accept all {total}
                </button>
                <button className="analysis-task-link subtle" onClick={() => onGoToSteps()} type="button">
                  go to steps
                </button>
              </div>
            </>
          ) : (
            <>
              <p className="entry-empty-copy candidate-empty-copy">
                a pathway is drawn from accepted steps — all {pluralSteps(rejectedCount)} in this run are currently
                rejected. review them under {stepsLink}, or bring them all into the pathway. new to pathways?{' '}
                {tutorialLink}.
              </p>
              <div className="pathway-empty-actions">
                <button
                  className="analysis-task-link"
                  disabled={updating}
                  onClick={() => acceptFromEmpty(run.candidates, `all ${pluralSteps(rejectedCount, 'rejected')}`)}
                  type="button"
                >
                  {statusBusy ? 'accepting…' : `accept all ${rejectedCount} rejected`}
                </button>
                <button className="analysis-task-link subtle" onClick={() => onGoToSteps()} type="button">
                  go to steps
                </button>
              </div>
            </>
          )}
        </div>
        {tutorial}
      </div>
    );
  }

  const zoomPercent = Math.round((view.zoom ?? scale) * 100);
  const barNotes: ReactNode[] = [];
  if (pathwayError) barNotes.push('could not load the pathway.');
  else if (!pathway) barNotes.push('loading the pathway…');
  if (downloadError) barNotes.push(downloadError);
  if (mergeMutation.isError) barNotes.push(`could not merge the screens: ${mergeMutation.error.message}`);
  const controlsBar = (
    <div className="pathway-bar">
      {/* The step and screen counts are in the figure's subtitle; this line is only for what needs saying. */}
      {barNotes.length ? (
        <span className="candidate-view-note">
          {barNotes.map((note, index) => (
            <span key={index}>
              {index > 0 ? ' · ' : ''}
              {note}
            </span>
          ))}
        </span>
      ) : null}
      <div className="pathway-controls">
        {/* what the figure shows on the left; its size on the page and the download on the right */}
        <div className="pathway-controls-group">
          <div aria-label="view of the pathway" className="pathway-control" role="group">
            <span className="pathway-control-label" title={DETAILS.find(([value]) => value === view.detail)?.[3]}>
              view
            </span>
            {DETAILS.map(([value, label, hint]) => (
              <button
                aria-pressed={view.detail === value}
                className={`candidate-filter-tab ${view.detail === value ? 'active' : ''}`}
                key={value}
                onClick={() => {
                  if (view.detail !== value) track({ kind: 'boxes_switched', to: value });
                  setView((current) => ({ ...current, detail: value }));
                }}
                title={hint}
                type="button"
              >
                {label}
              </button>
            ))}
          </div>
          <div className="pathway-control pathway-display" ref={displayRef}>
            <span className="pathway-control-label">display</span>
            <button
              aria-controls="pathway-display-options"
              aria-expanded={displayOpen}
              aria-haspopup="dialog"
              className={`candidate-filter-tab pathway-display-toggle ${displayOpen ? 'active' : ''}`}
              data-display-toggle=""
              onClick={() => setDisplayOpen((open) => !open)}
              title="notes, optional detours, times, title and legend"
              type="button"
            >
              {pathwayDisplaySummary(view, hasDetours)}
              <span aria-hidden="true" className="pathway-display-caret">
                ▾
              </span>
            </button>
            {displayOpen ? (
              <div
                aria-label="what the figure shows"
                className="pathway-display-popover"
                id="pathway-display-options"
                onBlur={(event) => {
                  // tabbing out of it closes it; a click on its own background keeps it
                  if (event.relatedTarget instanceof Node && !displayRef.current?.contains(event.relatedTarget)) setDisplayOpen(false);
                }}
                role="dialog"
              >
                <div aria-label="where notes go" className="pathway-control" role="group">
                  <span className="pathway-control-label">notes</span>
                  {NOTES.map(([value, label, hint]) => (
                    <button
                      aria-pressed={view.notes === value}
                      className={`candidate-filter-tab ${view.notes === value ? 'active' : ''}`}
                      key={value}
                      onClick={() => setView((current) => ({ ...current, notes: value }))}
                      title={hint}
                      type="button"
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {hasDetours ? (
                  <div aria-label="optional detours" className="pathway-control" role="group">
                    <span className="pathway-control-label">detours</span>
                    {DETOURS.map(([value, label, hint]) => (
                      <button
                        aria-pressed={view.countDetours === value}
                        className={`candidate-filter-tab ${view.countDetours === value ? 'active' : ''}`}
                        key={label}
                        onClick={() => setView((current) => ({ ...current, countDetours: value }))}
                        title={hint}
                        type="button"
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                ) : null}
                <div aria-label="what else to show" className="pathway-control" role="group">
                  <span className="pathway-control-label">show</span>
                  <button
                    aria-pressed={view.times}
                    className={`candidate-filter-tab ${view.times ? 'active' : ''}`}
                    onClick={() => setView((current) => ({ ...current, times: !current.times }))}
                    title="the time of each visit, next to its step number"
                    type="button"
                  >
                    times
                  </button>
                  <button
                    aria-pressed={view.caption}
                    className={`candidate-filter-tab ${view.caption ? 'active' : ''}`}
                    onClick={() => setView((current) => ({ ...current, caption: !current.caption }))}
                    title="the title above the chart and the legend below it"
                    type="button"
                  >
                    title and legend
                  </button>
                </div>
              </div>
            ) : null}
          </div>
          <div aria-label="phases of the walkthrough" className="pathway-control" role="group">
            <span className="pathway-control-label">phases</span>
            <button
              aria-expanded={phases !== null}
              className={`candidate-filter-tab ${phases !== null ? 'active' : ''}`}
              data-phases-toggle=""
              disabled={!pathway}
              onClick={(event) => {
                const button = event.currentTarget.getBoundingClientRect();
                setPhases((current) => (current ? null : { list: true, at: { x: button.left, y: button.bottom + 6 } }));
              }}
              title="named stretches of steps, such as sign up: drawn over the boxes, and in the export"
              type="button"
            >
              {pathway?.phases?.length ? `${pathway.phases.length} named` : 'none yet'}
            </button>
          </div>
        </div>
        <div className="pathway-controls-group pathway-controls-end">
          <div className="candidate-size-control">
            <label className="candidate-size-slider" title={`size of the figure on the page: ${zoomPercent}%. smaller fits more screens on a row`}>
              <svg aria-hidden="true" fill="currentColor" height="14" viewBox="0 0 14 14" width="14">
                <rect height="6" rx="1" width="6" x="4" y="4" />
              </svg>
              <input
                aria-label="size of the figure on the page"
                max={PATHWAY_ZOOM_MAX * 100}
                min={PATHWAY_ZOOM_MIN * 100}
                onChange={(event) => setSize(event.currentTarget, clampPathwayZoom(Number(event.target.value) / 100))}
                step={5}
                style={rangeFillStyle(zoomPercent, PATHWAY_ZOOM_MIN * 100, PATHWAY_ZOOM_MAX * 100)}
                type="range"
                value={Math.min(PATHWAY_ZOOM_MAX * 100, Math.max(PATHWAY_ZOOM_MIN * 100, zoomPercent))}
              />
              <svg aria-hidden="true" fill="currentColor" height="14" viewBox="0 0 14 14" width="14">
                <rect height="12" rx="1" width="12" x="1" y="1" />
              </svg>
            </label>
            <button
              aria-pressed={view.zoom === null}
              className={`candidate-filter-tab ${view.zoom === null ? 'active' : ''}`}
              onClick={(event) => setSize(event.currentTarget, null)}
              title="size the figure to fill the width of the page"
              type="button"
            >
              fit
            </button>
          </div>
          <div aria-label="download the figure" className="pathway-control pathway-download" role="group">
            {/* "preparing…" takes the place of the label, which keeps room for it, so nothing moves while it works */}
            <span aria-live="polite" className="pathway-control-label pathway-download-label">
              <span>{downloading ? 'preparing…' : 'download'}</span>
              <span aria-hidden="true" className="pathway-download-room">
                preparing…
              </span>
            </span>
            {FORMATS.map(([format, hint]) => (
              <button
                aria-busy={downloading === format}
                className="analysis-pill success"
                disabled={!figure || downloading !== null || updating}
                key={format}
                onClick={() => void handleDownload(format)}
                title={hint}
                type="button"
              >
                {format}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <div className="pathway-panel" id="analysis-pathway" ref={areaRef} tabIndex={-1}>
      {invitation}
      {tutorial}
      {pathway && figure && figureMarkup ? (
        <PathwayCanvas
          ariaLabel={`pathway of ${filename}: select a box or a step number to change it`}
          busy={updating}
          candidates={run.candidates}
          canvasRef={canvasRef}
          encodings={figure.encodings}
          focusRequest={focusRequest}
          history={history}
          leaveOut={!view.countDetours}
          markup={figureMarkup}
          message={message}
          onMerge={async (sourceId, targetId) => (await mergeMutation.mutateAsync({ sourceId, targetId })).changed}
          onPhaseRequest={setPhases}
          onPushHistory={pushHistory}
          onRemoveHistory={removeHistory}
          onReplaceHistory={replaceHistory}
          onSay={say}
          onSetPhase={async (phase) => {
            const answer = await setRunPhase(runId, phase);
            await Promise.all([
              queryClient.invalidateQueries({ queryKey: ['pathway', runId] }),
              queryClient.invalidateQueries({ queryKey: ['run', runId] }),
              queryClient.invalidateQueries({ queryKey: ['recording', run.summary.recording_id] }),
            ]);
            return answer.phases;
          }}
          onSetStatuses={setStatuses}
          onShowInSteps={(candidateId) => onGoToSteps(candidateId)}
          onUndo={() => void undo()}
          phaseBoundaries={run.phases}
          phaseRequest={phases}
          onPointerLeave={peek.onPointerLeave}
          onPointerOver={peek.onPointerOver}
          onUpdateCandidate={onUpdateCandidate}
          pathway={pathway}
          runId={runId}
          stickyHeader={controlsBar}
          width={Math.floor(figure.width * scale)}
        />
      ) : (
        <>
          {controlsBar}
          {!pathwayError ? <PlaceholderFigure label="loading the pathway" /> : null}
        </>
      )}
    </div>
  );
}
