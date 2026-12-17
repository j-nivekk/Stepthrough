import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react';

import { ApiError, downloadPathwayTables, mergePathwayScreens, notePathwayFigure, restoreRunPhases, setRunPhase } from '../../api';
import interItalicUrl from '../../assets/fonts/InterVariable-Italic.ttf?url';
import interUrl from '../../assets/fonts/InterVariable.ttf?url';
import { markPathwayTutorialSeen, PathwayTutorial, pathwayTutorialSeen } from '../../components/pathwayTutorial/PathwayTutorial';
import { downloadBlob, downloadText } from '../../lib/accountLinks';
import { APP_VERSION } from '../../lib/buildInfo';
import { buildPathwayFigure, formatPathwayTime, pathwayColumnsFor, pathwayFrameWidth, pathwayScale, type PathwayFigureOptions, type PathwayNotesPlacement } from '../../lib/pathwayFigure';
import { record, undoChanges } from '../../lib/pathwayHistory';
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
import { candidateIndices, reviewNumbers } from '../../lib/stepNumbers';
import { decisionMeta, pluralSteps } from '../../lib/stepTargets';
import { isCommandBarInput, splitFilename } from '../../lib/utils';
import type { CandidateChanges, CandidateFrame, CandidateStatus, Pathway, PathwayDetail, PathwayStep, RecordingSummary, RunDetail } from '../../types';
import { useCoding } from '../../components/CodingProvider';
import { dimensionsInUse, type PathwayTagsDisplay, type PathwayTagSource } from '../../lib/pathwayTags';
import { useElementWidth } from '../analysis/useElementWidth';
import { holdPlace, keepPlace, type HeldPlace } from './holdPlace';
import {
  PathwayCanvas,
  type PathwayCanvasHandle,
  type PathwayFocusRequest,
  type PathwayUndoable,
  type PhaseRequest,
} from './PathwayCanvas';
import { pathwayCommands } from './pathwayCommands';
import { usePathwayPeek } from './usePathwayPeek';
import { track } from '../../lib/usage';
import { PlaceholderFigure } from '../../components/Placeholders';
import { useCommands } from '../../lib/commandRegistry';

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
type DownloadKind = FigureFormat | 'tables';
const FORMATS: Array<[FigureFormat, string]> = [
  ['svg', 'a drawing to finish in a design program: sharp at any size, text stays text, every screen is a group'],
  ['png', "a picture at twice the figure's size, for slides, documents and the web"],
];
const TABLES_HINT = 'screens, moves and phases as csv tables (zip)';
const NOTES: Array<[PathwayNotesPlacement, string, string]> = [
  ['under', 'under screens', 'notes under each screen'],
  ['key', 'in a key', 'notes in a list below the chart'],
  ['hidden', 'off', 'leave the notes out'],
];
// As on the steps, or without the shorthand of the dimension. The name of a dimension, often a whole question, is only
// in the tooltip of a tag.
const TAGS: Array<[PathwayTagsDisplay, string, string]> = [
  ['shorthand', 'with shorthand', 'the shorthand of the dimension before its tags, where it has one'],
  ['names', 'tag only', 'the tags alone, without the shorthand of their dimension'],
  ['hidden', 'off', 'leave the tags out'],
];
const TAGS_WITHOUT_SHORTHAND: typeof TAGS = [['shorthand', 'under screens', 'the tags of the steps under each screen'], TAGS[2]];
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
  const [downloading, setDownloading] = useState<DownloadKind | null>(null);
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
  // The display menu: notes, tags, detours, times, title and legend. It closes with a click elsewhere, Escape, or the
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
    onError: (error: Error) => {
      if (error instanceof ApiError && error.status === 409) {
        void queryClient.invalidateQueries({ queryKey: ['run', runId] });
        void queryClient.invalidateQueries({ queryKey: ['pathway', runId] });
      }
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
    () => ({ notes: view.notes, times: view.times, caption: view.caption, countDetours: view.countDetours, tags: view.tags }),
    [view.notes, view.times, view.caption, view.countDetours, view.tags],
  );
  // The tags of the steps in the pathway. The display menu lists the dimensions they are in, also those left out.
  const { scheme } = useCoding();
  const stepTags = useMemo(() => {
    const tagsOf = new Map(run.candidates.map((candidate) => [candidate.id, candidate.tags ?? []]));
    return new Map((pathway?.steps ?? []).map((step) => [step.step_id, tagsOf.get(step.source_candidate_id) ?? []]));
  }, [pathway, run.candidates]);
  const usedDimensions = useMemo(() => dimensionsInUse(scheme, stepTags.values()), [scheme, stepTags]);
  const tags: PathwayTagSource | undefined = useMemo(
    () =>
      usedDimensions.length
        ? { dimensions: usedDimensions.filter((dimension) => !view.hiddenDimensions.includes(dimension.id)), ofStep: stepTags }
        : undefined,
    [usedDimensions, stepTags, view.hiddenDimensions],
  );
  const hasShorthand = usedDimensions.some((dimension) => dimension.short_name);
  const tagChoices = hasShorthand ? TAGS : TAGS_WITHOUT_SHORTHAND;
  const shownTags = !hasShorthand && view.tags === 'names' ? 'shorthand' : view.tags;
  const tagsInUse = useMemo(
    () => ({ shorthand: hasShorthand, dimensions: usedDimensions.map((dimension) => dimension.id) }),
    [hasShorthand, usedDimensions],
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
      tags,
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
    [pathway, options, tags, aspect, filename, projectName, recording?.duration_ms, columns, copyWidth],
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

  async function handleDownloadTables() {
    if (updating || downloading !== null) return;
    setDownloading('tables');
    setDownloadError('');
    try {
      await downloadPathwayTables(run.summary.id, 'accepted');
      return true;
    } catch (error) {
      setDownloadError(error instanceof Error ? error.message.toLocaleLowerCase() : 'could not download the pathway tables.');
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

  const candidateById = useMemo(() => new Map(run.candidates.map((candidate) => [candidate.id, candidate])), [run.candidates]);

  useCommands(
    commandsEnabled
      ? pathwayCommands({
          run,
          pathway,
          view,
          setView,
          setSize,
          canvasRef,
          updating,
          hasFigure: Boolean(figure),
          hasDetours,
          hasTags: usedDimensions.length > 0,
          hasShorthand,
          downloading: downloading !== null,
          history,
          stepNumbers,
          candidateIdx,
          candidateById,
          applyStatusDecision,
          undo,
          onGoToSteps,
          onPlayFromStep,
          onOpenPhases: setPhases,
          onDownload: handleDownload,
          onDownloadTables: handleDownloadTables,
        })
      : null,
  );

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
              title="notes, tags, optional detours, times, title and legend"
              type="button"
            >
              {pathwayDisplaySummary(view, hasDetours, tagsInUse)}
              <span aria-hidden="true" className="pathway-display-caret" />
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
                {usedDimensions.length ? (
                  <div aria-label="tags under the screens" className="pathway-control" role="group">
                    <span className="pathway-control-label">tags</span>
                    {tagChoices.map(([value, label, hint]) => (
                      <button
                        aria-pressed={shownTags === value}
                        className={`candidate-filter-tab ${shownTags === value ? 'active' : ''}`}
                        key={value}
                        onClick={() => setView((current) => ({ ...current, tags: value }))}
                        title={hint}
                        type="button"
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                ) : null}
                {usedDimensions.length > 1 && view.tags !== 'hidden' ? (
                  <div aria-label="dimensions whose tags are shown" className="pathway-control pathway-display-dimensions" role="group">
                    <span aria-hidden="true" className="pathway-control-label" />
                    {usedDimensions.map((dimension) => {
                      const shown = !view.hiddenDimensions.includes(dimension.id);
                      return (
                        <button
                          aria-pressed={shown}
                          className={`candidate-filter-tab ${shown ? 'active' : ''}`}
                          key={dimension.id}
                          onClick={() =>
                            setView((current) => ({
                              ...current,
                              hiddenDimensions: shown
                                ? [...current.hiddenDimensions, dimension.id]
                                : current.hiddenDimensions.filter((id) => id !== dimension.id),
                            }))
                          }
                          title={`${dimension.name}: click to ${shown ? 'leave out' : 'show'} its tags`}
                          type="button"
                        >
                          {dimension.short_name || dimension.name}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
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
          <div aria-label="download the pathway" className="pathway-control pathway-download" role="group">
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
            <button
              aria-busy={downloading === 'tables'}
              className="analysis-pill success"
              disabled={!pathway || downloading !== null || updating}
              onClick={() => void handleDownloadTables()}
              title={TABLES_HINT}
              type="button"
            >
              tables
            </button>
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
            try {
              const answer = await setRunPhase(runId, phase);
              await Promise.all([
                queryClient.invalidateQueries({ queryKey: ['pathway', runId] }),
                queryClient.invalidateQueries({ queryKey: ['run', runId] }),
                queryClient.invalidateQueries({ queryKey: ['recording', run.summary.recording_id] }),
              ]);
              return answer.phases;
            } catch (error) {
              if (error instanceof ApiError && error.status === 409) {
                void queryClient.invalidateQueries({ queryKey: ['pathway', runId] });
                void queryClient.invalidateQueries({ queryKey: ['run', runId] });
              }
              throw error;
            }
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
