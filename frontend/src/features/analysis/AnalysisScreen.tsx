import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type Dispatch, type SetStateAction } from 'react';
import { busyElsewhere, busyRunIds } from '../../lib/live';
import { useLive } from '../live/LiveProvider';
import { absoluteApiUrl, downloadPathwayTables, getRunPathway, getRunText, setRunPhase } from '../../api';
import { findText, indexRunText } from '../../lib/textHits';
import { screenshotUrl } from '../../lib/screenshots';
import { DecisionIcon } from '../../components/CandidateCard';
import { onSelectedText, shouldIgnoreContextMenu } from '../../components/ContextMenu';
import { CandidateGallery } from '../../components/CandidateGallery';
import { EditableName } from '../../components/EditableName';
import {
  activeRunStatuses,
  analysisTaskFilters,
  candidateFilters,
  candidateMatchesFilter,
  candidateMatchesLabels,
  candidateLabelType,
  getNextCandidateFocusId,
  transitionLabels,
  type AnalysisHintKey,
  type AnalysisPopoverKey,
  type AnalysisTaskFilter,
  type AnalysisTaskGroup,
  type AnalysisTaskItem,
  type CandidateFilter,
  type PendingManualMark,
  type SimilarLink,
} from '../../lib/analysis';
import {
  formatPercent,
  formatPhase,
  formatRelativeTime,
  formatRunNumber,
  formatRunShortTimestamp,
  formatAnalysisWait,
  formatRunTiming,
  formatRunTitle,
} from '../../lib/formatters';
import { summarizeRunReview } from '../../lib/taskGroups';
import { useCommands, type CommandHandlers } from '../../lib/commandRegistry';
import { argNumber, parseFrames, parseRename, parseStepList, parseTime, type CommandHandler } from '../../lib/commands';
import { pathwayQueryOptions } from '../../lib/pathwayQuery';
import { loadPathwayView, savePathwayView, type PathwayView } from '../../lib/pathwayView';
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
import { useConfirm } from '../../components/ConfirmDialog';
import { useReadTextQuestion } from '../../components/ReadTextQuestion';
import { runTextNotice } from '../../lib/stepText';
import { flushSync } from 'react-dom';
import { AppMenuBar, MENUBAR_HEIGHT } from '../../components/AppMenuBar';
import { StageNavigator } from '../../components/StageNavigator';
import { formatRunSummaryLabel, parseRunPresetText } from '../../lib/runSettings';
import {
  buildReviewExportName,
  createLocalId,
  formatPlaybackTimestamp,
  isCommandBarInput,
  isEditableElement,
  isInsideDialog,
  joinFilename,
  jumpToAnchor,
  splitFilename,
  clampInteger,
} from '../../lib/utils';
import { formatExportMessage, type ExportPartsSelection } from '../../lib/exportChoice';
import { ExportMenu } from '../../components/ExportMenu';
import { clickSelection, invertSelection, keepShown, selectionState } from '../../lib/stepSelection';
import type {
  AnalysisMetadata,
  CandidateChanges,
  CandidateFrame,
  CandidateStatus,
  ExportMode,
  PathwayScreen,
  Project,
  RecordingDetail,
  RecordingSummary,
  RunDetail,
  RunSettings,
  RunSummary,
  StableSettings,
  TransitionType,
} from '../../types';
import { AnalysisParametersPanel } from './components/AnalysisParametersPanel';
import { AnalysisTasksPanel } from './components/AnalysisTasksPanel';
import { AnalysisVideosPanel } from './components/AnalysisVideosPanel';
import { LayoutSwitch } from './components/LayoutSwitch';
import { RunComparison, type CarryOverPair } from './components/RunComparison';
import { RunTextControl } from './components/RunTextControl';
import { IgnoreAreasOpenRefContext } from './components/StableParametersSection';
import { WhatsNewTour, whatsNewDue } from '../../components/WhatsNewTour';
import { StepMenu } from './components/StepMenu';
import { defaultComparisonPair } from '../../lib/runComparison';
import type { ImportQueueItem } from '../../lib/importQueue';
import type { WorkflowStage } from '../../lib/workflow';
import { defaultStableSettings, getEffectiveStableValues, getRecordingTypeMetadata, sanitizeStableSettings, statusBarShare } from '../../lib/stableSettings';
import {
  clampStepSize,
  fitStepGrid,
  galleryLayoutSizing,
  loadStepLayout,
  recordingAspect,
  saveStepLayout,
  STEP_SIZE_DEFAULT,
  STEP_SIZE_MAX,
  STEP_SIZE_MIN,
  stepImageBox,
  stepThumbBox,
  type StepLayout,
} from '../../lib/stepLayout';
import { rangeFillStyle } from '../../lib/rangeFill';
import { playbackWindows, stepClip } from '../../lib/stepClips';
import type { StepHoverProps } from '../../components/CandidateCard';
import { PathwayPanel } from '../pathway/PathwayPanel';
import type { PathwayFocusRequest } from '../pathway/PathwayCanvas';
import { useElementWidth } from './useElementWidth';
import { useHeightVariable } from './useHeightVariable';
import { useStepPlace } from './useStepPlace';
import { useStuck } from './useStuck';
import { PlaceholderCards } from '../../components/Placeholders';
import { changeWithTransition, moveCardsWithTransition } from '../../lib/viewTransition';
import { useHoverClips } from './useHoverClips';
import { usePlaybackHighlight } from './usePlaybackHighlight';
import { track } from '../../lib/usage';
import { phaseAt, withPhaseHeaders } from '../../components/PhaseChoice';
import { PhaseNamePopover } from '../../components/PhaseNamePopover';
import { isPopupStep, popupChange } from '../../components/ScreenChoice';
import { ReviewCard, ReviewRow } from '../../components/ReviewSteps';
import { StepNumbersProvider } from '../../components/StepNumbers';
import { TextHitsProvider } from '../../components/TextHits';
import { StepScores, type StepScoresAnchor } from '../../components/StepScores';
import { useCoding } from '../../components/CodingProvider';
import { buildTagCommandHandler } from '../../lib/codingCommands';
import type { StepMenuContext } from '../../lib/stepMenu';
import { candidateNumber, returnLinks, reviewNumbers, START } from '../../lib/stepNumbers';
import { useStable } from '../../lib/useStable';
import { TUCK_IDLE_MS, scrolledIntoReview } from '../../lib/workspaceTuck';
import { rememberStep, stepToReturnTo } from '../../lib/lastStep';


export interface AnalysisScreenProps {
  acceptedStepSimilarityLinks: Map<string, SimilarLink>;
  analysisMetadata: AnalysisMetadata | null;
  abortRunPending: boolean;
  activeProject: Project | null;
  analysisActionMessage: string;
  analysisTaskItems: AnalysisTaskItem[];
  appError: string;
  bulkDeletePending: boolean;
  bulkExportPending: boolean;
  candidateSimilarityLinks: Map<string, SimilarLink>;
  createManualCandidatePending: boolean;
  createManualRunPending: boolean;
  createRunPending: boolean;
  duplicateRunPending: boolean;
  exportParts: ExportPartsSelection;
  exportRunPending: boolean;
  healthMessage: string | null;
  healthWarning: boolean;
  liveMessage: string;
  onAbortRun: (runId: string) => void;
  onApplyImportedPreset: (settings: RunSettings) => void;
  onBulkUpdateCandidates: (
    runId: string,
    recordingId: string,
    candidateIds: string[],
    status: CandidateStatus,
  ) => Promise<string[]>;
  onCreateManualCandidate: (runId: string, timestampMs: number) => Promise<CandidateFrame>;
  onCreateManualRun: (recordingId: string) => Promise<RunSummary>;
  onDeleteRecording: (recordingId: string, filename: string) => Promise<boolean> | void;
  onDropFiles: (files: FileList | File[]) => void;
  /** Videos of the project still on their way in, and how to stop one. */
  uploads: ImportQueueItem[];
  onCancelUpload: (localId: string) => void;
  onDeleteSelectedRuns: (runIds: string[]) => Promise<string[] | null>;
  onChangeExportParts: (next: ExportPartsSelection) => void;
  onDownloadCodebook: () => Promise<void> | void;
  onDownloadPathwayTables: (runId: string, mode: ExportMode) => Promise<void> | void;
  onDuplicateRun: (runId: string) => Promise<void>;
  onExportRun: (runId: string, mode: ExportMode, downloadName?: string) => Promise<number>;
  onExportTaskRuns: (runIds: string[]) => Promise<{ exported: number; failed: number }>;
  onNavigateStage: (stage: WorkflowStage) => void;
  onPreviewRecording: (recordingId: string) => void;
  /** Open the preview on a recording without toggling it closed when it is already open. */
  onOpenPreview: (recordingId: string) => void;
  onRenameProject: (projectId: string, name: string, previousName: string) => Promise<void>;
  onRenameRecording: (recordingId: string, filename: string, previousFilename: string) => Promise<void>;
  /** Name a run ('' takes the name away); `previousName` is the name shown when the rename began ('' for none). */
  onRenameRun: (runId: string, name: string, previousName: string) => Promise<void>;
  onResetToProjectDefaults: () => void;
  onResetToUniversalDefaults: () => void;
  onRestoreFactorySettings: () => Promise<boolean> | void;
  /** Brings the review of one run over to another run of the same recording; resolves once it is in. */
  onCarryOverReview: (sourceRunId: string, targetRunId: string, pairs: CarryOverPair[]) => Promise<boolean>;
  carryOverPending: boolean;
  /** Opens the about panel at the bottom right. */
  onOpenAbout: () => void;
  onSaveProjectPreset: () => void;
  onSaveUniversalPreset: () => void;
  onSelectRecording: (recordingId: string) => void;
  /** Opens a run; the page goes to the anchor, or stays where it is without one. */
  onSelectRun: (recordingId: string, runId: string, anchorId?: 'analysis-candidate-review' | 'analysis-run-detail') => void;
  onStartRun: () => void;
  onUpdateCandidate: (
    candidateId: string,
    payload: CandidateChanges,
  ) => void;
  /** Changes to several steps at once. */
  onUpdateCandidates: (runId: string, recordingId: string, changes: Array<[string, CandidateChanges]>) => Promise<void>;
  /** The step the review of the run was left at (lib/lastStep.ts), and whether the page went there: the review says so. */
  returnedTo: { runId: string; candidateId: string; reached: boolean } | null;
  onGoToLeftStep: () => void;
  ocrAvailable: boolean;
  ocrStatusMessage: string | null;
  ocrProblem: string | null;
  onReadText: (runId: string) => void;
  onStopReadingText: (runId: string) => void;
  textPending: boolean;
  previewRecording: RecordingSummary | null;
  projectDefaultSettings: RunSettings;
  recordings: RecordingSummary[];
  recordingsLoading: boolean;
  /** The tasks list has not heard from every video yet: it shows placeholders, not that there are none. */
  tasksLoading: boolean;
  runSettings: RunSettings;
  selectedRecording: RecordingDetail | null;
  selectedRecordingId: string | null;
  selectedRecordingSummary: RecordingSummary | null;
  /** Video focus bumped when selecting a video in the video list (not when picking a run in the tasks list). */
  videoListFocus: { recordingId: string; nonce: number } | null;
  selectedRunId: string | null;
  selectedRun: RunDetail | null;
  selectedRunLoading?: boolean;
  /** The run shown is the one chosen before, kept until the chosen one has loaded: dimmed, and not to be acted on. */
  selectedRunStale?: boolean;
  setRunSettings: Dispatch<SetStateAction<RunSettings>>;
  settingsFeedback: string;
  showPresetText: string;
}

type PreviewSizeKey = 'sm' | 'md' | 'lg';
type TimelineSegmentType = TransitionType | 'dwell';
type TimelineSegmentKind = 'event' | 'dwell_before' | 'dwell_after';

interface TimelineSegment {
  candidateId: string;
  endMs: number;
  key: string;
  kind: TimelineSegmentKind;
  startMs: number;
  type: TimelineSegmentType;
}

interface PositionedTimelineSegment extends TimelineSegment {
  endPct: number;
  startPct: number;
}

const TIMELINE_DWELL_VISIBILITY_MS = 500;
const NO_STEPS: CandidateFrame[] = [];
/** How to select many steps at once, on what selects them. */
const RANGE_HINT = 'shift-click a step\'s box, drag across checkboxes, or press shift+x to select a range';
const PREVIEW_TIMELINE_MIN_WIDTH_PCT: Record<PreviewSizeKey, number> = {
  sm: 0.42,
  md: 0.26,
  lg: 0.16,
};
const CANDIDATE_TIMELINE_MIN_WIDTH_PCT = 0.2;

function positionTimelineSegments(
  segments: TimelineSegment[],
  durationMs: number,
  minWidthPct: number,
): PositionedTimelineSegment[] {
  if (durationMs <= 0) {
    return [];
  }
  return segments.flatMap((segment) => {
    const startMs = Math.max(0, Math.min(durationMs, Math.min(segment.startMs, segment.endMs)));
    const endMs = Math.max(0, Math.min(durationMs, Math.max(segment.startMs, segment.endMs)));
    if (endMs <= startMs) {
      return [];
    }
    const rawStartPct = (startMs / durationMs) * 100;
    const rawEndPct = (endMs / durationMs) * 100;
    const widthPct = Math.min(100, Math.max(minWidthPct, rawEndPct - rawStartPct));
    const startPct = Math.max(0, Math.min(100 - widthPct, rawStartPct));
    return [
      {
        ...segment,
        startPct,
        endPct: Math.min(100, startPct + widthPct),
      },
    ];
  });
}

const letterWidthCache = new Map<string, number>();
let letterWidthContext: CanvasRenderingContext2D | null | undefined;

/** Width of a letter in a plain sans-serif face, in em, cached per letter on a lazily created canvas. */
function measureLetterWidth(letter: string): number {
  const cached = letterWidthCache.get(letter);
  if (cached !== undefined) return cached;
  if (letterWidthContext === undefined) {
    const canvas = typeof document !== 'undefined' ? document.createElement('canvas') : null;
    letterWidthContext = canvas?.getContext('2d') ?? null;
    if (letterWidthContext) letterWidthContext.font = '100px Helvetica, Arial, sans-serif';
  }
  const width = letterWidthContext ? letterWidthContext.measureText(letter).width / 100 : 0.5;
  letterWidthCache.set(letter, width);
  return width;
}

export function AnalysisScreen({
  acceptedStepSimilarityLinks,
  analysisMetadata,
  abortRunPending,
  activeProject,
  analysisActionMessage,
  analysisTaskItems,
  appError,
  bulkDeletePending,
  bulkExportPending,
  candidateSimilarityLinks,
  createManualCandidatePending,
  createManualRunPending,
  createRunPending,
  duplicateRunPending,
  exportParts,
  exportRunPending,
  healthMessage,
  healthWarning,
  liveMessage,
  onApplyImportedPreset,
  onAbortRun,
  onBulkUpdateCandidates,
  onCreateManualCandidate,
  onCreateManualRun,
  onDeleteRecording,
  onDropFiles,
  uploads,
  onCancelUpload,
  onDeleteSelectedRuns,
  onChangeExportParts,
  onDownloadCodebook,
  onDownloadPathwayTables,
  onDuplicateRun,
  onExportRun,
  onExportTaskRuns,
  onNavigateStage,
  onPreviewRecording,
  onOpenPreview,
  onRenameProject,
  onRenameRecording,
  onRenameRun,
  onResetToProjectDefaults,
  onResetToUniversalDefaults,
  onRestoreFactorySettings,
  onCarryOverReview,
  carryOverPending,
  onOpenAbout,
  onSaveProjectPreset,
  onSaveUniversalPreset,
  onSelectRecording,
  onSelectRun,
  onStartRun,
  onUpdateCandidate,
  onUpdateCandidates,
  returnedTo,
  onGoToLeftStep,
  ocrAvailable,
  onReadText,
  onStopReadingText,
  textPending,
  ocrProblem,
  ocrStatusMessage,
  previewRecording,
  projectDefaultSettings,
  recordings,
  recordingsLoading,
  tasksLoading,
  runSettings,
  selectedRecording,
  selectedRecordingId,
  selectedRecordingSummary,
  videoListFocus,
  selectedRunId,
  selectedRun,
  selectedRunLoading = false,
  selectedRunStale = false,
  setRunSettings,
  settingsFeedback,
  showPresetText,
}: AnalysisScreenProps) {
  const coding = useCoding();
  const [expandedTaskRunId, setExpandedTaskRunId] = useState<string | null>(null);
  const [selectedTaskRunIds, setSelectedTaskRunIds] = useState<string[]>([]);
  const [taskFilter, setTaskFilter] = useState<AnalysisTaskFilter>('all');
  const [taskSelectMode, setTaskSelectMode] = useState(false);
  const [videoRenameRequest, setVideoRenameRequest] = useState<{ id: string; nonce: number } | null>(null);
  const [openPopover, setOpenPopover] = useState<AnalysisPopoverKey | null>(null);
  const [activeCandidateFilter, setActiveCandidateFilter] = useState<CandidateFilter>('all');
  const [activeCandidateId, setActiveCandidateId] = useState<string | null>(null);
  // The step last made active by the page rather than the reviewer: it is not remembered as where the review was left.
  const automaticStepRef = useRef<string | null>(null);
  const [pendingPlayFromMs, setPendingPlayFromMs] = useState<number | null>(null);
  const [selectedCandidateIds, setSelectedCandidateIds] = useState<string[]>([]);
  // The step whose box was clicked last: shift with a box selects from it (lib/stepSelection.ts). A ref, as the
  // keyboard's x reads it from a handler made once.
  const selectionAnchorRef = useRef<string | null>(null);
  const [bulkCandidatePending, setBulkCandidatePending] = useState(false);
  // The right-click menu of a step (or of the selected steps, when it is one of several), and the naming of a phase
  // that it can lead to.
  const [stepMenu, setStepMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const closeStepMenu = useCallback(() => setStepMenu(null), []);
  // Whether the pointer came down on selected text. By the time the menu is asked for it is too late to tell: on a Mac,
  // a right click selects the word it is on first.
  const pressedTextRef = useRef(false);
  useEffect(() => {
    const note = (event: PointerEvent) => {
      pressedTextRef.current = onSelectedText(event.clientX, event.clientY);
    };
    window.addEventListener('pointerdown', note, true);
    return () => window.removeEventListener('pointerdown', note, true);
  }, []);
  const [phaseNaming, setPhaseNaming] = useState<{ first: CandidateFrame; last: CandidateFrame; x: number; y: number; problem?: string } | null>(null);
  const closePhaseNaming = useCallback(() => setPhaseNaming(null), []);
  const [scoresPopover, setScoresPopover] = useState<{
    id: string;
    anchor: StepScoresAnchor;
    returnFocusTo: HTMLElement | null;
  } | null>(null);
  const closeScoresPopover = useCallback(() => setScoresPopover(null), []);
  const queryClient = useQueryClient();
  const [queuedManualMarkItems, setQueuedManualMarkItems] = useState<PendingManualMark[]>([]);
  const [manualCapturePulseToken, setManualCapturePulseToken] = useState(0);
  const [expandedAnnotationCandidateId, setExpandedAnnotationCandidateId] = useState<string | null>(null);
  const [exportNameDraft, setExportNameDraft] = useState('');
  const [pendingExportMenuRunId, setPendingExportMenuRunId] = useState<string | null>(null);
  const [presetImportDraft, setPresetImportDraft] = useState('');
  const [presetImportError, setPresetImportError] = useState('');
  const [previewPlaybackMs, setPreviewPlaybackMs] = useState(0);
  const [isPreviewPlaying, setIsPreviewPlaying] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [previewSizeKey, setPreviewSizeKey] = useState<PreviewSizeKey>('md');
  const [previewBg, setPreviewBg] = useState<'dark' | 'light'>('dark');
  // Two runs of one recording side by side (RunComparison), opened from the tasks list.
  const [comparison, setComparison] = useState<{ recordingId: string; left: string; right: string } | null>(null);
  const [presetCopyFeedback, setPresetCopyFeedback] = useState('');
  const [showHints, setShowHints] = useState(false);
  const [taskClockMs, setTaskClockMs] = useState(() => Date.now());
  const [focusedHintKey, setFocusedHintKey] = useState<AnalysisHintKey | null>(null);
  const [hoveredHintKey, setHoveredHintKey] = useState<AnalysisHintKey | null>(null);
  const [hintCardPosition, setHintCardPosition] = useState<{ left: number; top: number } | null>(null);
  const [hoveredLegendType, setHoveredLegendType] = useState<string | null>(null);
  const [hiddenSegmentTypes, setHiddenSegmentTypes] = useState<Set<string>>(new Set());
  const [hoveredCandidateId, setHoveredCandidateId] = useState<string | null>(null);
  const [timelineScrub, setTimelineScrub] = useState<{
    pct: number;
    ms: number;
    candidate: CandidateFrame | null;
    dragging: boolean;
  } | null>(null);
  const [acceptedStripPanning, setAcceptedStripPanning] = useState(false);
  const acceptedStripDragRef = useRef<{
    startX: number;
    startScroll: number;
    moved: boolean;
  } | null>(null);
  const paintSelectRef = useRef<{
    mode: 'select' | 'deselect';
    dragged: boolean;
  } | null>(null);
  const [stepLayout, setStepLayout] = useState<StepLayout>(() => loadStepLayout());
  const [reviewMode, setReviewMode] = useState<'steps' | 'pathway'>('steps');
  const reviewModeBarRef = useRef<HTMLDivElement | null>(null);
  // The videos, parameters and tasks shelf is tucked away while a finished run is reviewed: by scrolling past it, or
  // with the workspace / review switcher in the top navigation bar.
  const [setupFolded, setSetupFolded] = useState(false);
  const setupRef = useRef<HTMLDivElement | null>(null);
  const setupAnimRef = useRef<Animation | null>(null);
  const setupRunRef = useRef<string | null>(null);
  // Where the page was when steps and pathway were switched, to keep the tabs where they were (see below).
  const reviewSwitchRef = useRef<number | null>(null);
  const [stepAreaRef, stepAreaWidth] = useElementWidth<HTMLDivElement>();
  // The bar over the steps stays docked right below the pinned menu bar while steps scroll; stuck, it names the run.
  const [toolbarStuckRef, toolbarStuck] = useStuck<HTMLDivElement>(MENUBAR_HEIGHT);
  const toolbarHeightRef = useHeightVariable<HTMLDivElement>('--steps-bar-height');
  const setStepToolbar = useCallback(
    (node: HTMLDivElement | null) => {
      stepAreaRef(node);
      toolbarStuckRef(node);
      toolbarHeightRef(node);
    },
    [stepAreaRef, toolbarHeightRef, toolbarStuckRef],
  );
  const parameterColumnRef = useRef<HTMLElement | null>(null);
  const openAreasRef = useRef<(() => void) | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const presetMenuRef = useRef<HTMLDivElement | null>(null);
  const resetMenuRef = useRef<HTMLDivElement | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const activeManualMarkIdRef = useRef<string | null>(null);
  const creatingManualRuns = useRef(new Map<string, Promise<RunSummary>>());


  const previewVideoUrl = previewRecording ? absoluteApiUrl(previewRecording.source_url) : null;
  const hintCopy: Record<AnalysisHintKey, string> = {
    presets:
      'save the current parameters for this project or as universal defaults, or load and share them as preset text.',
    reset:
      'reset the current analysis parameters to this project or universal defaults, or restore factory settings.',
    run: 'start a new analysis task for the selected video using the current parameter set.',
    stable_advanced:
      'expert settings. the defaults work for screen recordings; change them only when a specific recording needs it.',
    stable_group_typing:
      'on: a burst of typing with short pauses becomes one step showing the finished text. off: every pause longer than the minimum time on screen is its own step.',
    stable_ignore_areas:
      'draw boxes over parts of the screen that change without being a step, such as a live clock, an animated banner or an embedded video. changes inside them are ignored.',
    stable_min_change:
      'the smallest connected change, as a share of the screen, that counts. lower it to catch tiny badges or toggles; raise it if a moving pointer or small animation creates extra steps.',
    stable_min_dwell_ms:
      'how long the screen must stay still to count as a step. shorter catches brief screens; longer skips screens the user only passed through.',
    stable_ocr:
      'reads the text on each screenshot once the steps are found, to show, search and export it (ocr_text). it is not needed to find steps, and the analysis does not wait for it.',
    stable_opening_screen: 'include the screen the recording starts on as step 0.',
    stable_recording_type:
      'sets sensible defaults: phone recordings ignore the status bar; computer recordings ignore small changes such as the moving mouse pointer.',
    stable_sample_fps:
      'how many frames per second are analysed. the default of 15 is enough for interfaces; lower is faster.',
    stable_scroll_mode:
      'each stop: every place the page comes to rest is a step. merge stops: a page scrolled in several stops becomes one step.',
    stable_sensitivity:
      'how much a pixel must change to count, in multiples of the compression noise measured on this recording (never below 10 grey levels). raise it for noisy recordings.',
    stable_status_bar:
      'the phone status bar (clock, battery, recording indicator) changes on its own. ignore it unless it matters for your analysis.',
  };
  const activeHintKey = focusedHintKey ?? hoveredHintKey;
  const hintText = showHints && activeHintKey ? hintCopy[activeHintKey] : null;
  const isCompletedReview = selectedRun?.summary.status === 'completed';
  const canReviewCandidates = Boolean(
    selectedRun &&
      selectedRun.candidates.length > 0 &&
      ['completed', 'failed', 'cancelled'].includes(selectedRun.summary.status),
  );
  // The pathway takes the place of the whole step review, so its shortcuts are off while it shows.
  const showPathway = canReviewCandidates && isCompletedReview && reviewMode === 'pathway';
  // Close the temporary scores popover whenever another step becomes active or the view changes.
  useEffect(() => {
    setScoresPopover(null);
  }, [activeCandidateId, selectedRunId, showPathway, activeProject?.id, stepLayout.view]);
  const stepAnchorElement = useCallback(
    (candidateId: string, preferTagTrigger = false): HTMLElement | null => {
      if (stepLayout.view === 'gallery') {
        return (
          (preferTagTrigger ? document.querySelector<HTMLElement>('.candidate-gallery-inspector [data-tag-trigger]') : null) ??
          document.querySelector<HTMLElement>('.candidate-gallery-inspector')
        );
      }
      return (
        (preferTagTrigger ? document.querySelector<HTMLElement>(`#candidate-${CSS.escape(candidateId)} [data-tag-trigger]`) : null) ??
        document.getElementById(`candidate-${candidateId}`)
      );
    },
    [stepLayout.view],
  );
  const openScoresPopover = useCallback((candidateId: string, anchor: StepScoresAnchor) => {
    const stepElement = document.getElementById(`candidate-${candidateId}`);
    const returnFocusTo =
      stepElement ??
      (anchor instanceof HTMLElement ? anchor : document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setScoresPopover({ id: candidateId, anchor, returnFocusTo });
  }, []);
  // What changed in this version is in the steps of a finished run: the tour of it opens there, once per browser, for
  // someone who knew the app before (WhatsNewTour).
  const [whatsNew, setWhatsNew] = useState(false);
  const showsSteps = canReviewCandidates && isCompletedReview && reviewMode === 'steps';
  useEffect(() => {
    if (!showsSteps || !whatsNewDue()) return;
    const timer = window.setTimeout(() => setWhatsNew(true), 600); // once the steps are drawn
    return () => window.clearTimeout(timer);
  }, [showsSteps]);
  const previewMatchesSelectedRun = Boolean(
    previewRecording && selectedRun && previewRecording.id === selectedRun.summary.recording_id,
  );
  // Shared accounts: what other browsers are doing to tasks right now (see LiveProvider).
  const live = useLive();
  const runsBusyElsewhere = useMemo(() => busyRunIds(live.busy, live.clientId), [live.busy, live.clientId]);
  const selectedRunBusy = busyElsewhere(live.busy, selectedRun?.summary.id ?? null, live.clientId);
  const canAddManualCandidate = Boolean(
    previewMatchesSelectedRun &&
      selectedRun &&
      ['completed', 'failed', 'cancelled'].includes(selectedRun.summary.status),
  );
  const showLowCandidateHint = Boolean(
    selectedRun &&
      (selectedRun.summary.status === 'completed' ||
        selectedRun.summary.status === 'failed' ||
        selectedRun.summary.status === 'cancelled') &&
      selectedRun.candidates.length <= 2,
  );
  const filteredAnalysisTaskItems = useMemo(() => {
    if (taskFilter === 'all') {
      return analysisTaskItems;
    }
    if (taskFilter === 'active') {
      return analysisTaskItems.filter((item) => ['queued', 'running', 'awaiting_fallback'].includes(item.run.status));
    }
    if (taskFilter === 'completed') {
      return analysisTaskItems.filter((item) => item.run.status === 'completed');
    }
    return analysisTaskItems.filter((item) => ['failed', 'cancelled'].includes(item.run.status));
  }, [analysisTaskItems, taskFilter]);
  const runNumberById = useMemo(() => {
    const nextMap = new Map<string, number>();
    const itemsByRecordingId = new Map<string, AnalysisTaskItem[]>();

    analysisTaskItems.forEach((item) => {
      const bucket = itemsByRecordingId.get(item.recording.id);
      if (bucket) {
        bucket.push(item);
        return;
      }
      itemsByRecordingId.set(item.recording.id, [item]);
    });

    itemsByRecordingId.forEach((items) => {
      items
        .slice()
        .sort(
          (left, right) =>
            new Date(left.run.created_at).getTime() - new Date(right.run.created_at).getTime(),
        )
        .forEach((item, index) => {
          // stored with the run since runs have numbers; worked out from the order only for a server without them
          nextMap.set(item.run.id, item.run.run_number ?? index + 1);
        });
    });

    return nextMap;
  }, [analysisTaskItems]);
  const groupedTaskItems = useMemo<AnalysisTaskGroup[]>(() => {
    const groups = new Map<string, AnalysisTaskGroup>();

    filteredAnalysisTaskItems.forEach((item) => {
      const existingGroup = groups.get(item.recording.id);
      if (existingGroup) {
        existingGroup.runs.push(item);
        return;
      }

      groups.set(item.recording.id, {
        recording: item.recording,
        runs: [item],
      });
    });

    return Array.from(groups.values())
      .map((group) => ({
        ...group,
        runs: group.runs
          .slice()
          .sort(
            (left, right) =>
              new Date(right.run.created_at).getTime() - new Date(left.run.created_at).getTime(),
          ),
      }))
      .sort((left, right) => {
        const leftTimestamp = new Date(left.runs[0]?.run.created_at ?? 0).getTime();
        const rightTimestamp = new Date(right.runs[0]?.run.created_at ?? 0).getTime();
        return rightTimestamp - leftTimestamp;
      });
  }, [filteredAnalysisTaskItems]);
  // Labels switched off in the timeline legend hide those steps too; the status tabs count what is left.
  const labelVisibleCandidates = useMemo(
    () => (selectedRun?.candidates ?? []).filter((candidate) => candidateMatchesLabels(candidate, hiddenSegmentTypes)),
    [hiddenSegmentTypes, selectedRun],
  );
  const labelHiddenCount = (selectedRun?.candidates.length ?? 0) - labelVisibleCandidates.length;
  // Words looked for in the text of the screens mark hits on the screenshots at once and hide other steps as soon as ready.
  const [textQuery, setTextQuery] = useState('');
  const [textWanted, setTextWanted] = useState(false); // the field is in use, so that its first key finds the text there
  const runId = selectedRun?.summary.id;
  const runText = selectedRun?.summary.text;
  useEffect(() => setTextQuery(''), [runId]);
  const runTextQuery = useQuery({
    queryKey: ['run-text', runId, runText?.read, runText?.earlier],
    queryFn: async ({ signal }) => {
      const id = runId ?? '';
      return indexRunText(id, await getRunText(id, signal));
    },
    enabled: Boolean(selectedRun) && (textWanted || textQuery.trim() !== ''),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    structuralSharing: false,
  });
  const runTextIndex = runId && runTextQuery.data?.runId === runId ? runTextQuery.data : undefined;
  const textFound = useMemo(() => findText(runTextIndex, textQuery, measureLetterWidth), [runTextIndex, textQuery]);
  const deferredFound = useDeferredValue(textFound);
  const shownFound = runId && deferredFound?.runId === runId ? deferredFound : null;
  const stepsFound = shownFound?.steps ?? null;
  const foundCandidates = useMemo(
    () => (stepsFound ? labelVisibleCandidates.filter((candidate) => stepsFound.has(candidate.id)) : labelVisibleCandidates),
    [labelVisibleCandidates, stepsFound],
  );
  const candidateCounts = useMemo(() => {
    const candidates = foundCandidates;
    return {
      pending: candidates.filter((candidate) => candidate.status === 'pending').length,
      accepted: candidates.filter((candidate) => candidate.status === 'accepted').length,
      rejected: candidates.filter((candidate) => candidate.status === 'rejected').length,
      all: candidates.length,
    };
  }, [foundCandidates]);
  const filteredCandidates = useMemo(() => {
    if (!selectedRun || !canReviewCandidates) {
      return [];
    }
    return foundCandidates.filter((candidate) => candidateMatchesFilter(candidate, activeCandidateFilter));
  }, [activeCandidateFilter, canReviewCandidates, foundCandidates, selectedRun]);
  const rememberStepPlace = useStepPlace(
    reviewModeBarRef,
    selectedRun?.candidates ?? NO_STEPS,
    filteredCandidates,
    shownFound,
    runId,
  );
  function changeTextQuery(value: string) {
    rememberStepPlace();
    setTextQuery(value);
  }
  const stepAspect = recordingAspect(selectedRecordingSummary?.width, selectedRecordingSummary?.height);
  // Fitted (the default): cards fill the width of the page. A size from the slider keeps cards exactly that size.
  const fittedStepGrid = stepLayout.size === null && stepAreaWidth > 0 ? fitStepGrid(stepAreaWidth, stepAspect) : null;
  const stepSize = stepLayout.size ?? fittedStepGrid?.size ?? STEP_SIZE_DEFAULT;
  const stepCardWidth = fittedStepGrid?.cardWidth ?? stepImageBox(stepSize, stepAspect).width;
  const stepThumb = stepThumbBox(stepSize, stepAspect);
  const gallerySizing = galleryLayoutSizing(stepLayout.size, stepAspect);
  const stepSliderValue = clampStepSize(stepSize);
  // Do not write a peeked view or size to storage; the undo clears this flag before the next save.
  const peekingLayoutRef = useRef(false);
  useEffect(() => {
    if (!peekingLayoutRef.current) saveStepLayout(stepLayout);
  }, [stepLayout]);
  const scrubDurationMs = previewRecording?.duration_ms ?? selectedRecordingSummary?.duration_ms ?? 0;
  // Hover clips and "play from here" use the selected run's recording; the ring follows the preview.
  const runRecording = recordings.find((recording) => recording.id === selectedRun?.summary.recording_id) ?? null;
  const hoverClips = useHoverClips(runRecording ? absoluteApiUrl(runRecording.source_url) : null);
  const stepPlaybackWindows = useMemo(
    () => playbackWindows(selectedRun?.candidates ?? [], runRecording?.duration_ms ?? 0),
    [runRecording?.duration_ms, selectedRun?.candidates],
  );
  // What each screenshot is called: accepted steps as in the pathway and the files, the others as candidates.
  const stepNumbers = useMemo(
    () => reviewNumbers(selectedRun?.candidates ?? [], selectedRun?.accepted_steps ?? []),
    [selectedRun?.candidates, selectedRun?.accepted_steps],
  );
  const [pathwayView, setPathwayView] = useState<PathwayView>(() => loadPathwayView());
  const pathwayDownloadRef = useRef<((format: 'png' | 'svg') => void) | null>(null);
  const [pathwayFocus, setPathwayFocus] = useState<PathwayFocusRequest | null>(null);
  useEffect(() => {
    savePathwayView(pathwayView);
  }, [pathwayView]);
  const pathwayQuery = useQuery(pathwayQueryOptions(selectedRunStale ? null : selectedRun, pathwayView.detail, getRunPathway));
  const pathway = selectedRun && !selectedRunStale && selectedRun.accepted_steps.length > 0 ? pathwayQuery.data : undefined;
  const screenByCandidateId = useMemo(() => {
    const map = new Map<string, PathwayScreen>();
    if (!pathway) return map;
    const screens = new Map(pathway.screens.map((screen) => [screen.id, screen]));
    for (const step of pathway.steps) {
      const screen = screens.get(step.screen_id);
      if (screen) map.set(step.source_candidate_id, screen);
    }
    return map;
  }, [pathway]);
  const backLinks = useMemo(() => returnLinks(selectedRun?.candidates ?? [], stepNumbers), [selectedRun?.candidates, stepNumbers]);
  // "back at step 30": the run opened where its review was left (App, lib/lastStep.ts), or a link "back to step 30"
  // when the page stayed where it was, until another step is taken up.
  const returnNote =
    returnedTo && selectedRun && !showPathway && returnedTo.runId === selectedRun.summary.id && activeCandidateId === returnedTo.candidateId
      ? stepNumbers.get(returnedTo.candidateId)?.name ?? null
      : null;
  const stepPhases = useMemo(
    () => (selectedRun ? { runId: selectedRun.summary.id, boundaries: selectedRun.phases } : undefined),
    [selectedRun?.summary.id, selectedRun?.phases],
  );
  // For the steps a phase holds: the opening screen is where they start and none of them.
  const stepsToCount = useMemo(
    () => (selectedRun?.candidates ?? []).filter((candidate) => stepNumbers.get(candidate.id)?.number !== START),
    [selectedRun?.candidates, stepNumbers],
  );
  const timelineCandidates = useMemo(() => {
    if (!selectedRun) {
      return [];
    }
    return [...selectedRun.candidates].sort((left, right) => left.timestamp_ms - right.timestamp_ms);
  }, [selectedRun]);
  const timelineSegments = useMemo(() => {
    const durationMs = selectedRecordingSummary?.duration_ms ?? 0;
    if (durationMs <= 0 || timelineCandidates.length === 0) {
      return [];
    }
    return timelineCandidates.flatMap((candidate) => {
      const breakdown = candidate.score_breakdown;
      if (!breakdown) {
        return [];
      }
      const eventStartMs = Math.max(0, breakdown.event_start_ms ?? candidate.timestamp_ms);
      const eventEndMs = Math.max(eventStartMs, breakdown.event_end_ms ?? candidate.timestamp_ms);
      const segments: TimelineSegment[] = [];

      if (eventEndMs > eventStartMs) {
        segments.push({
          candidateId: candidate.id,
          endMs: eventEndMs,
          key: `${candidate.id}-event`,
          kind: 'event',
          startMs: eventStartMs,
          type: breakdown.transition_type ?? 'unknown',
        });
      }

      const dwellBeforeMs = breakdown.dwell_before_ms ?? 0;
      if (dwellBeforeMs >= TIMELINE_DWELL_VISIBILITY_MS && eventStartMs > 0) {
        segments.push({
          candidateId: candidate.id,
          endMs: eventStartMs,
          key: `${candidate.id}-dwell-before`,
          kind: 'dwell_before',
          startMs: eventStartMs - dwellBeforeMs,
          type: 'dwell',
        });
      }

      const dwellAfterMs = breakdown.dwell_after_ms ?? 0;
      if (dwellAfterMs >= TIMELINE_DWELL_VISIBILITY_MS && eventEndMs < durationMs) {
        segments.push({
          candidateId: candidate.id,
          endMs: eventEndMs + dwellAfterMs,
          key: `${candidate.id}-dwell-after`,
          kind: 'dwell_after',
          startMs: eventEndMs,
          type: 'dwell',
        });
      }

      return segments;
    });
  }, [selectedRecordingSummary?.duration_ms, timelineCandidates]);
  const previewTimelineSegments = useMemo(
    () =>
      previewMatchesSelectedRun
        ? positionTimelineSegments(
            timelineSegments,
            scrubDurationMs,
            PREVIEW_TIMELINE_MIN_WIDTH_PCT[previewSizeKey],
          )
        : [],
    [previewMatchesSelectedRun, previewSizeKey, scrubDurationMs, timelineSegments],
  );
  const candidateTimelineSegments = useMemo(
    () =>
      positionTimelineSegments(
        timelineSegments,
        selectedRecordingSummary?.duration_ms ?? 0,
        CANDIDATE_TIMELINE_MIN_WIDTH_PCT,
      ),
    [selectedRecordingSummary?.duration_ms, timelineSegments],
  );
  const activeCandidate = useMemo(() => {
    if (!selectedRun || !activeCandidateId) {
      return null;
    }
    return selectedRun.candidates.find((candidate) => candidate.id === activeCandidateId) ?? null;
  }, [activeCandidateId, selectedRun]);
  // Steps are selected among the ones shown, whatever their decision, to accept, reject or reset them together.
  const shownCandidateIds = useMemo(() => filteredCandidates.map((candidate) => candidate.id), [filteredCandidates]);
  const selectedShownCandidateIds = useMemo(
    () => keepShown(selectedCandidateIds, shownCandidateIds),
    [selectedCandidateIds, shownCandidateIds],
  );
  const shownSelectionState = selectionState(selectedCandidateIds, shownCandidateIds);
  const canShowTimeline = Boolean(
    isCompletedReview &&
      selectedRecordingSummary &&
      selectedRecordingSummary.duration_ms > 0 &&
      timelineCandidates.length > 0,
  );
  const canExportAccepted = Boolean(
    selectedRun && selectedRun.summary.status === 'completed' && selectedRun.accepted_steps.length > 0,
  );
  const canExportAll = Boolean(
    selectedRun && selectedRun.summary.status === 'completed' && selectedRun.candidates.length > 0,
  );
  const selectedRunExportLabel = useMemo(() => {
    if (!selectedRun?.summary.export_bundle_id) {
      return null;
    }
    if (selectedRun.export_bundle?.created_at) {
      return `last exported ${formatRelativeTime(selectedRun.export_bundle.created_at, taskClockMs)}`;
    }
    return 'exported';
  }, [selectedRun, taskClockMs]);

  useEffect(() => {
    if (!expandedTaskRunId) {
      return;
    }
    if (!analysisTaskItems.some((item) => item.run.id === expandedTaskRunId)) {
      setExpandedTaskRunId(null);
    }
  }, [analysisTaskItems, expandedTaskRunId]);

  useEffect(() => {
    setSelectedTaskRunIds((current) =>
      current.filter((runId) => analysisTaskItems.some((item) => item.run.id === runId)),
    );
  }, [analysisTaskItems]);

  useEffect(() => {
    setSelectedCandidateIds((current) => keepShown(current, shownCandidateIds));
  }, [shownCandidateIds]);

  useEffect(() => {
    if (!showHints) {
      setFocusedHintKey(null);
      setHoveredHintKey(null);
      setHintCardPosition(null);
    }
  }, [showHints]);

  useEffect(() => {
    if (!focusedHintKey && !hoveredHintKey) {
      setHintCardPosition(null);
    }
  }, [focusedHintKey, hoveredHintKey]);

  useEffect(() => {
    setActiveCandidateFilter(canReviewCandidates ? 'all' : 'pending');
    setExpandedAnnotationCandidateId(null);
    setSelectedCandidateIds([]);
    selectionAnchorRef.current = null;
    setBulkCandidatePending(false);
  }, [canReviewCandidates, selectedRun?.summary.id]);

  // Forget a pending export menu if the user switches projects or selects another run before it loads.
  useEffect(() => {
    setPendingExportMenuRunId(null);
  }, [activeProject?.id]);

  useEffect(() => {
    setPendingExportMenuRunId((current) => (current && current !== selectedRunId ? null : current));
  }, [selectedRunId]);

  // The export menu belongs to the run it was opened for. Only a change of run closes it: were the pending run among the
  // dependencies, the menu that the next effect opens would close again at once.
  useEffect(() => {
    setOpenPopover((current) => (current === 'export' ? null : current));
  }, [selectedRun?.summary.id]);

  // Open the export menu once a task chosen via "choose…" finishes loading (or forget it if it cannot be exported).
  useEffect(() => {
    if (!pendingExportMenuRunId || !selectedRun || selectedRunStale) return;
    if (selectedRun.summary.id !== pendingExportMenuRunId) return;
    setPendingExportMenuRunId(null);
    if (selectedRun.summary.status === 'completed' && selectedRun.candidates.length > 0) {
      setOpenPopover('export');
    }
  }, [pendingExportMenuRunId, selectedRun, selectedRunStale]);

  useEffect(() => {
    setQueuedManualMarkItems((current) => current.filter((mark) => mark.runId === selectedRunId));
    setManualCapturePulseToken(0);
  }, [selectedRunId]);

  useEffect(() => {
    if (!openPopover) {
      return;
    }

    function handlePointerDown(event: MouseEvent) {
      const target = event.target as Node;
      if (
        presetMenuRef.current?.contains(target) ||
        resetMenuRef.current?.contains(target) ||
        exportMenuRef.current?.contains(target)
      ) {
        return;
      }
      setOpenPopover(null);
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (openPopover !== 'export' && event.key === 'Escape' && !isCommandBarInput(event.target)) {
        event.stopPropagation();
        setOpenPopover(null);
      }
    }

    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [openPopover]);

  useEffect(() => {
    setPreviewPlaybackMs(0);
  }, [previewRecording?.id]);

  useEffect(() => {
    if (!selectedRun?.candidates.length) {
      setActiveCandidateId(null);
      return;
    }
    // where the review of the run was left, or its first step
    const ids = selectedRun.candidates.map((candidate) => candidate.id);
    const next = stepToReturnTo(selectedRun.summary.id, ids) ?? ids[0];
    automaticStepRef.current = next;
    setActiveCandidateId(next);
  }, [selectedRun?.summary.id, selectedRun?.candidates.length]);

  useEffect(() => {
    if (!filteredCandidates.length) {
      return;
    }
    if (activeCandidateId && filteredCandidates.some((candidate) => candidate.id === activeCandidateId)) {
      return;
    }
    // Opening another run, this runs with the last run's step still active: the step just chosen above (where the
    // review was left) stays, when it is shown.
    const chosen = automaticStepRef.current;
    const next = chosen && filteredCandidates.some((candidate) => candidate.id === chosen) ? chosen : filteredCandidates[0].id;
    automaticStepRef.current = next;
    setActiveCandidateId(next);
  }, [activeCandidateId, filteredCandidates]);

  // Switching between steps and pathway keeps the tabs where they were in the window. The other view may be shorter,
  // or still loading, and the page would then end higher and pull them down: the run's section keeps the room the
  // window had below them until the next switch.
  useLayoutEffect(() => {
    const scrollY = reviewSwitchRef.current;
    reviewSwitchRef.current = null;
    const section = reviewModeBarRef.current?.closest('section');
    if (scrollY === null || !(section instanceof HTMLElement)) return;
    section.style.minHeight = '';
    const sectionTop = section.getBoundingClientRect().top + window.scrollY;
    const needed = Math.ceil(scrollY + window.innerHeight - sectionTop);
    if (section.offsetHeight < needed) section.style.minHeight = `${needed}px`;
    if (window.scrollY !== scrollY) window.scrollTo({ top: scrollY });
  }, [reviewMode]);
  useEffect(() => {
    const section = reviewModeBarRef.current?.closest('section');
    if (section instanceof HTMLElement) section.style.minHeight = '';
  }, [selectedRun?.summary.id]);

  // Opening a run leaves the videos, parameters and tasks as they are: a click on a video or a run never tucks them
  // away. A run still at work, or none, has no review to make room for and opens them.
  const setupFoldable = Boolean(
    selectedRun && !selectedRunStale && selectedRun.summary.status === 'completed' && selectedRun.candidates.length > 0,
  );
  useLayoutEffect(() => {
    const id = selectedRun?.summary.id ?? null;
    if (!id) {
      setupRunRef.current = null;
      setSetupFolded(false);
      return;
    }
    if (selectedRunStale || setupRunRef.current === id) return;
    setupRunRef.current = id;
    if (!setupFoldable) setSetupFolded(false);
  }, [selectedRun?.summary.id, selectedRunStale]);

  // Scrolling past them, down into the review, tucks them away (lib/workspaceTuck.ts): once the page is still, and with
  // nothing in sight moving, as they are all above the window by then. Only at the end of a page too short for that
  // does the review slide up over what is left of them.
  useEffect(() => {
    if (!setupFoldable || setupFolded) return;
    let seen = false;
    let timer: number | undefined;

    function tuckWhenPast() {
      const shell = setupRef.current;
      // not there while two runs are compared: they are chosen in the tasks list
      const review = document.getElementById('analysis-run-detail');
      if (!shell || !review) return;
      const position = {
        workspaceBottom: shell.getBoundingClientRect().bottom,
        reviewTop: review.getBoundingClientRect().top,
        windowHeight: window.innerHeight,
        atEnd: window.scrollY > 0 && window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2,
        seen,
      };
      const focused = shell.contains(document.activeElement) ? document.activeElement : null;
      // not from under someone typing in it
      if (!scrolledIntoReview(position) || isEditableElement(focused)) return;
      const root = document.documentElement;
      // the browser's own scroll anchoring would move the page a second time
      root.style.overflowAnchor = 'none';
      setupAnimRef.current?.cancel();
      flushSync(() => setSetupFolded(true));
      window.scrollBy({ top: review.getBoundingClientRect().top - position.reviewTop, behavior: 'instant' });
      const left = position.reviewTop - review.getBoundingClientRect().top;
      const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      if (left > 1 && !still && typeof shell.animate === 'function') {
        const style = getComputedStyle(root);
        setupAnimRef.current = shell.animate([{ height: `${left}px` }, { height: '0px' }], {
          duration: parseFloat(style.getPropertyValue('--motion-slow')) || 320,
          easing: style.getPropertyValue('--ease-move').trim() || 'ease-in-out',
        });
      }
      if (focused) review.focus({ preventScroll: true });
      window.requestAnimationFrame(() => {
        root.style.overflowAnchor = '';
      });
    }

    function handleScroll() {
      if (!seen) seen = (setupRef.current?.getBoundingClientRect().bottom ?? 0) > 0;
      window.clearTimeout(timer);
      timer = window.setTimeout(tuckWhenPast, TUCK_IDLE_MS);
    }

    handleScroll();
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('scroll', handleScroll);
    };
  }, [setupFoldable, setupFolded]);

  /** Switch between workspace (videos, parameters and tasks shown) and review (tucked away into the top bar). */
  function foldSetup(folded: boolean) {
    if (folded === setupFolded) return;
    const shell = setupRef.current;
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (!shell || still || typeof shell.animate !== 'function') {
      setSetupFolded(folded);
      return;
    }
    const fromH = shell.getBoundingClientRect().height;
    const fromMb = getComputedStyle(shell).marginBottom;
    setupAnimRef.current?.cancel();
    flushSync(() => setSetupFolded(folded));
    const toH = shell.getBoundingClientRect().height;
    const toMb = getComputedStyle(shell).marginBottom;
    const root = getComputedStyle(document.documentElement);
    shell.classList.add('is-moving');
    const animation = shell.animate(
      [
        { height: `${fromH}px`, marginBottom: fromMb, opacity: folded ? 1 : 0 },
        { height: `${toH}px`, marginBottom: toMb, opacity: folded ? 0 : 1 },
      ],
      {
        duration: parseFloat(root.getPropertyValue('--motion-slow')) || 320,
        easing: root.getPropertyValue('--ease-move').trim() || 'ease-in-out',
      },
    );
    setupAnimRef.current = animation;
    const done = () => {
      if (setupAnimRef.current === animation) {
        setupAnimRef.current = null;
        shell.classList.remove('is-moving');
      }
    };
    animation.finished.then(done, done);
  }

  // The step the reviewer works on is where the run opens next time (lib/lastStep.ts); a step made active by the page
  // itself (on opening, or when a filter hides the active one) is not.
  useEffect(() => {
    if (!selectedRun || !activeCandidateId) return;
    if (activeCandidateId === automaticStepRef.current) return;
    // still the step of a run left a moment ago, before the next one has loaded
    if (!selectedRun.candidates.some((candidate) => candidate.id === activeCandidateId)) return;
    automaticStepRef.current = null;
    rememberStep(selectedRun.summary.id, activeCandidateId);
  }, [activeCandidateId]);

  useEffect(() => {
    if (!selectedRun || !queuedManualMarkItems.length) {
      return;
    }
    if (activeManualMarkIdRef.current) {
      return;
    }

    const nextMark = queuedManualMarkItems.find((mark) => mark.runId === selectedRun.summary.id);
    if (!nextMark) return;
    activeManualMarkIdRef.current = nextMark.id;

    void (async () => {
      try {
        await onCreateManualCandidate(selectedRun.summary.id, nextMark.timestampMs);
      } catch {
        // The app reports save failures next to the review.
      } finally {
        activeManualMarkIdRef.current = null;
        setQueuedManualMarkItems((current) => current.filter((item) => item.id !== nextMark.id));
      }
    })();
  }, [onCreateManualCandidate, queuedManualMarkItems, selectedRun]);

  useEffect(() => {
    if (!selectedRun || selectedRun.summary.status !== 'completed') {
      setExportNameDraft('');
      return;
    }

    setExportNameDraft(
      buildReviewExportName(selectedRecordingSummary?.filename ?? selectedRun.summary.recording_id),
    );
  }, [
    selectedRecordingSummary?.filename,
    selectedRun?.summary.id,
    selectedRun?.summary.recording_id,
    selectedRun?.summary.status,
  ]);

  useEffect(() => {
    if (!presetCopyFeedback) {
      return;
    }
    const timeoutId = globalThis.setTimeout(() => setPresetCopyFeedback(''), 1800);
    return () => globalThis.clearTimeout(timeoutId);
  }, [presetCopyFeedback]);

  useEffect(() => {
    if (openPopover !== 'load' && presetImportError) {
      setPresetImportError('');
    }
    if (openPopover !== 'preset' && presetCopyFeedback) {
      setPresetCopyFeedback('');
    }
  }, [openPopover, presetCopyFeedback, presetImportError]);

  // The clock moves the elapsed time of running analyses each second, and "last exported 5 min ago" each minute.
  // Each tick draws the whole page again (every step card, the pathway), so it ticks each second only while an
  // analysis is running.
  const anyRunActive = analysisTaskItems.some((item) => activeRunStatuses.includes(item.run.status));
  useEffect(() => {
    setTaskClockMs(Date.now());
    const intervalId = globalThis.setInterval(() => setTaskClockMs(Date.now()), anyRunActive ? 1000 : 60_000);
    return () => globalThis.clearInterval(intervalId);
  }, [anyRunActive]);

  useEffect(() => {
    if (!canReviewCandidates || showPathway) {
      return;
    }

    function handleReviewKeydown(event: KeyboardEvent) {
      if (isEditableElement(event.target) || isInsideDialog(event.target) || openPopover === 'export' || scoresPopover !== null) {
        return;
      }
      // the steps of the run left a moment ago, while the next one loads
      if (selectedRunStale) {
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      if (event.key === 'Escape') {
        if (selectedCandidateIds.length > 0) {
          event.preventDefault();
          selectionAnchorRef.current = null;
          setSelectedCandidateIds([]);
        }
        return;
      }
      if (!activeCandidate && filteredCandidates.length > 0) {
        setActiveCandidateId(filteredCandidates[0].id);
        return;
      }

      if (!activeCandidate) {
        return;
      }

      if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
        // The lists of tasks and videos have menus of their own.
        const review = document.getElementById('analysis-candidate-review');
        const elsewhere = event.target instanceof Element && event.target !== document.body && !review?.contains(event.target);
        const box = document.getElementById(`candidate-${activeCandidate.id}`)?.getBoundingClientRect();
        if (elsewhere || !box) return;
        event.preventDefault();
        openStepMenu(activeCandidate.id, box.left + 18, Math.max(12, box.top + 18));
        return;
      }

      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        handleStepCandidate(-1);
        return;
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        handleStepCandidate(1);
        return;
      }

      const lowerKey = event.key.toLowerCase();
      if (lowerKey === 'a') {
        event.preventDefault();
        handleCandidateStatusChange(activeCandidate, 'accepted');
      } else if (lowerKey === 'r') {
        event.preventDefault();
        handleCandidateStatusChange(activeCandidate, 'rejected');
      } else if (lowerKey === 'x') {
        // select the step in focus (with shift, every step from the one selected last)
        event.preventDefault();
        toggleCandidateSelection(activeCandidate.id, event.shiftKey);
      } else if (lowerKey === 'u') {
        event.preventDefault();
        handleCandidateStatusChange(activeCandidate, 'pending');
      } else if (lowerKey === 'p') {
        event.preventDefault();
        handlePlayFromHere(activeCandidate);
      } else if (lowerKey === 't' && !event.repeat) {
        event.preventDefault();
        const targetIds = selectedShownCandidateIds.length > 0 ? selectedShownCandidateIds : [activeCandidate.id];
        const anchor =
          selectedShownCandidateIds.length > 0
            ? document.querySelector<HTMLElement>('[data-bulk-tags]')
            : stepAnchorElement(activeCandidate.id, true);
        coding.openTagPopover(targetIds, anchor);
      }
    }

    window.addEventListener('keydown', handleReviewKeydown);
    return () => window.removeEventListener('keydown', handleReviewKeydown);
  }, [activeCandidate, canReviewCandidates, coding, filteredCandidates, openPopover, previewMatchesSelectedRun, scoresPopover, selectedCandidateIds.length, selectedRun?.summary.id, selectedRunStale, selectedShownCandidateIds, showPathway, stepAnchorElement]);

  useEffect(() => {
    if (!previewVideoUrl) {
      return;
    }

    function handleManualTagKeydown(event: KeyboardEvent) {
      if (
        isEditableElement(event.target) ||
        isInsideDialog(event.target) ||
        openPopover === 'export' ||
        scoresPopover !== null ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.repeat
      ) {
        return;
      }
      if (event.key.toLowerCase() !== 'k') {
        return;
      }
      event.preventDefault();
      void handleCreateManualCandidate();
    }

    window.addEventListener('keydown', handleManualTagKeydown);
    return () => window.removeEventListener('keydown', handleManualTagKeydown);
  }, [canAddManualCandidate, openPopover, previewVideoUrl, previewPlaybackMs, scoresPopover, selectedRun?.summary.id]);

  useEffect(() => {
    if (!previewVideoUrl) return;

    function handleTransportKeydown(event: KeyboardEvent) {
      if (isEditableElement(event.target)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === ' ') {
        // Let Space toggle a focused checkbox or activate a focused button/disclosure instead of play/pausing video.
        if (
          event.target instanceof Element &&
          event.target.closest('button, input[type="checkbox"], input[type="radio"], summary, [role="checkbox"], [role="switch"]')
        ) {
          return;
        }
        event.preventDefault();
        const video = previewVideoRef.current;
        if (video) {
          if (video.paused) void video.play();
          else video.pause();
        }
        return;
      }
      if (event.repeat) return;
      const frameMs = 1000 / 30;
      const durationMs = selectedRecordingSummary?.duration_ms ?? 0;
      if (event.key === ',') {
        event.preventDefault();
        const video = previewVideoRef.current;
        if (video) {
          const clamped = Math.max(0, durationMs > 0 ? Math.min(durationMs - 1, previewPlaybackMs - frameMs) : previewPlaybackMs - frameMs);
          video.currentTime = clamped / 1000;
          setPreviewPlaybackMs(clamped);
        }
      } else if (event.key === '.') {
        event.preventDefault();
        const video = previewVideoRef.current;
        if (video) {
          const clamped = Math.max(0, durationMs > 0 ? Math.min(durationMs - 1, previewPlaybackMs + frameMs) : previewPlaybackMs + frameMs);
          video.currentTime = clamped / 1000;
          setPreviewPlaybackMs(clamped);
        }
      }
    }

    window.addEventListener('keydown', handleTransportKeydown);
    return () => window.removeEventListener('keydown', handleTransportKeydown);
  }, [previewVideoUrl, previewPlaybackMs, selectedRecordingSummary?.duration_ms]);

  useEffect(() => {
    if (previewVideoRef.current) {
      previewVideoRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate]);

  useEffect(() => {
    const video = previewVideoRef.current;
    if (!video) return;
    const observer = new IntersectionObserver(
      ([entry]) => { if (!entry.isIntersecting) video.pause(); },
      { threshold: 0 },
    );
    observer.observe(video);
    return () => observer.disconnect();
  }, [previewVideoUrl]);

  usePlaybackHighlight(previewVideoRef, stepPlaybackWindows, previewMatchesSelectedRun && canReviewCandidates, previewVideoUrl);

  // "Play from here": once the preview shows this run's recording, seek, scroll it into view and start
  // playing when it is visible (the preview pauses itself while it is scrolled out of view).
  useEffect(() => {
    if (pendingPlayFromMs === null || !previewMatchesSelectedRun) return;
    const video = previewVideoRef.current;
    if (!video) return;
    const startMs = pendingPlayFromMs;
    let observer: IntersectionObserver | null = null;
    let fallback: number | null = null;
    let done = false;

    function go() {
      if (done || !video) return;
      done = true;
      observer?.disconnect();
      if (fallback !== null) window.clearTimeout(fallback);
      void video.play().catch(() => undefined);
      setPendingPlayFromMs(null);
    }

    function seekAndReveal() {
      if (!video) return;
      video.currentTime = startMs / 1000;
      setPreviewPlaybackMs(startMs);
      jumpToAnchor('analysis-video-preview');
      observer = new IntersectionObserver(([entry]) => {
        if (entry.intersectionRatio >= 0.5) go();
      }, { threshold: [0.5] });
      observer.observe(video);
      fallback = window.setTimeout(go, 1500);
    }

    if (video.readyState >= 1) seekAndReveal();
    else video.addEventListener('loadedmetadata', seekAndReveal, { once: true });
    return () => {
      done = true;
      observer?.disconnect();
      if (fallback !== null) window.clearTimeout(fallback);
      video.removeEventListener('loadedmetadata', seekAndReveal);
    };
  }, [pendingPlayFromMs, previewMatchesSelectedRun, previewVideoUrl]);

  function updateHintCardPosition(element: HTMLElement) {
    const container = parameterColumnRef.current;
    if (!container) {
      return;
    }
    const containerRect = container.getBoundingClientRect();
    const elementRect = element.getBoundingClientRect();
    const maxLeft = Math.max(0, containerRect.width - 220);
    const left = Math.min(Math.max(0, elementRect.left - containerRect.left), maxLeft);
    const maxTop = Math.max(0, containerRect.height - 88);
    const top = Math.min(Math.max(0, elementRect.bottom - containerRect.top + 10), maxTop);
    setHintCardPosition({ left, top });
  }

  function bindHint(key: AnalysisHintKey) {
    if (!showHints) {
      return {};
    }
    return {
      onBlur: () => {
        setFocusedHintKey((current) => (current === key ? null : current));
      },
      onFocus: (event: React.FocusEvent<HTMLElement>) => {
        updateHintCardPosition(event.currentTarget);
        setFocusedHintKey(key);
      },
      onMouseEnter: (event: React.MouseEvent<HTMLElement>) => {
        updateHintCardPosition(event.currentTarget);
        setFocusedHintKey(null);
        setHoveredHintKey(key);
      },
      onMouseLeave: () => {
        setHoveredHintKey((current) => (current === key ? null : current));
      },
    };
  }

  function togglePopover(key: AnalysisPopoverKey) {
    setOpenPopover((current) => (current === key ? null : key));
  }

  function closePopover() {
    setOpenPopover(null);
  }

  function handlePresetImportDraftChange(nextValue: string) {
    setPresetImportDraft(nextValue);
    if (presetImportError) {
      setPresetImportError('');
    }
  }

  function applyPresetText(text: string): string | null {
    const parseResult = parseRunPresetText(text);
    if ('error' in parseResult) {
      return parseResult.error;
    }

    onApplyImportedPreset(parseResult.settings);
    setPresetImportDraft('');
    setPresetImportError('');
    closePopover();
    return null;
  }

  function handleApplyImportedPreset() {
    const error = applyPresetText(presetImportDraft);
    if (error) {
      setPresetImportError(error);
    }
  }

  function toggleTaskSelection(runId: string) {
    setSelectedTaskRunIds((current) =>
      current.includes(runId) ? current.filter((value) => value !== runId) : [...current, runId],
    );
  }

  async function handleDeleteSelectedTasks() {
    const failedRunIds = await onDeleteSelectedRuns(selectedTaskRunIds);
    if (failedRunIds === null) {
      return;
    }
    setSelectedTaskRunIds(failedRunIds);
  }

  function handleDeleteRun(runId: string) {
    void onDeleteSelectedRuns([runId]);
  }

  async function handleExportSelectedTasks() {
    await onExportTaskRuns(selectedTaskRunIds);
  }

  async function handleExportAllCompletedTasks() {
    await onExportTaskRuns(
      analysisTaskItems.filter((item) => item.run.status === 'completed').map((item) => item.run.id),
    );
  }

  function openExportMenuForOpenRun() {
    if (!selectedRun || selectedRunStale || !canExportAll) return;
    setOpenPopover('export');
  }

  function handleChooseExportForTask(recordingId: string, runId: string) {
    setComparison(null);
    if (selectedRun?.summary.id === runId && !selectedRunStale && selectedRun.summary.status === 'completed') {
      openExportMenuForOpenRun();
      return;
    }
    setPendingExportMenuRunId(runId);
    onSelectRun(recordingId, runId);
  }

  async function handleSelectedRunExport(mode: ExportMode, closeAfter = true): Promise<number | null> {
    if (!selectedRun) {
      return null;
    }
    const count = await onExportRun(selectedRun.summary.id, mode, exportNameDraft);
    if (closeAfter) closePopover();
    return count;
  }

  async function handleCopyPresetText() {
    if (typeof navigator === 'undefined' || !navigator.clipboard) {
      setPresetCopyFeedback('copy unavailable');
      return;
    }
    try {
      await navigator.clipboard.writeText(showPresetText);
      setPresetCopyFeedback('copied');
    } catch {
      setPresetCopyFeedback('copy failed');
    }
  }

  /** A step's box: toggles it, or with shift every step from the last one clicked (or active step) to this one. */
  function toggleCandidateSelection(candidateId: string, shift = false) {
    const anchor = selectionAnchorRef.current ?? (shift ? activeCandidateId : null);
    selectionAnchorRef.current = candidateId;
    setSelectedCandidateIds((current) => clickSelection(current, shownCandidateIds, candidateId, anchor, shift));
  }

  /** Accept, reject or reset (to undecided) the selected steps, skipping the ones that are so already. The selection
   *  stays, so that a mistaken choice can be put right at once. */
  async function handleBulkCandidateStatusChange(status: Extract<CandidateStatus, 'accepted' | 'rejected' | 'pending'>) {
    if (!selectedRun) {
      return;
    }
    const byId = new Map(selectedRun.candidates.map((candidate) => [candidate.id, candidate]));
    const changing = selectedShownCandidateIds.filter((candidateId) => byId.get(candidateId)?.status !== status);
    if (!changing.length) {
      return;
    }

    setBulkCandidatePending(true);
    try {
      await onBulkUpdateCandidates(selectedRun.summary.id, selectedRun.summary.recording_id, changing, status);
    } finally {
      setBulkCandidatePending(false);
    }
  }

  async function handleUpdateSelectedCandidates(changes: Array<[string, CandidateChanges]>) {
    if (!selectedRun || !changes.length) return;
    setBulkCandidatePending(true);
    try {
      await onUpdateCandidates(selectedRun.summary.id, selectedRun.summary.recording_id, changes);
    } finally {
      setBulkCandidatePending(false);
    }
  }

  function getCurrentPreviewTimestampMs() {
    const previewDurationMs = previewRecording?.duration_ms ?? selectedRecordingSummary?.duration_ms ?? null;
    const directSeconds = previewVideoRef.current?.currentTime;
    const fallbackSeconds = previewPlaybackMs / 1000;
    const rawSeconds =
      typeof directSeconds === 'number' && Number.isFinite(directSeconds)
        ? directSeconds
        : Number.isFinite(fallbackSeconds)
          ? fallbackSeconds
          : null;
    if (rawSeconds === null) {
      return null;
    }

    const clampedSeconds =
      previewDurationMs && previewDurationMs > 0
        ? Math.min(rawSeconds, Math.max(0, (previewDurationMs - 1) / 1000))
        : Math.max(0, rawSeconds);
    return Math.max(0, Math.round(clampedSeconds * 1000));
  }

  function seekPreviewTo(ms: number) {
    const video = previewVideoRef.current;
    if (!video) return;
    const durationMs = previewRecording?.duration_ms ?? selectedRecordingSummary?.duration_ms ?? 0;
    const clamped = Math.max(0, durationMs > 0 ? Math.min(durationMs - 1, ms) : ms);
    video.currentTime = clamped / 1000;
    setPreviewPlaybackMs(clamped);
    return clamped;
  }

  function handlePreviewPlayPause() {
    const video = previewVideoRef.current;
    if (!video) return;
    if (video.paused) {
      void video.play();
    } else {
      video.pause();
    }
  }

  function handlePreviewStepFrame(delta: 1 | -1) {
    const frameMs = 1000 / 30;
    seekPreviewTo(previewPlaybackMs + delta * frameMs);
  }

  function handleCyclePlaybackRate() {
    const rates = [0.5, 1, 1.5, 2] as const;
    setPlaybackRate((current) => {
      const idx = rates.indexOf(current as (typeof rates)[number]);
      return rates[(idx + 1) % rates.length];
    });
  }

  function handlePreviewJumpToPin(direction: 'next' | 'prev') {
    if (!previewMatchesSelectedRun || timelineCandidates.length === 0) return;
    const buffer = 250;
    if (direction === 'next') {
      const next = timelineCandidates.find((c) => c.timestamp_ms > previewPlaybackMs + buffer);
      if (next) seekPreviewTo(next.timestamp_ms);
    } else {
      const prev = [...timelineCandidates].reverse().find((c) => c.timestamp_ms < previewPlaybackMs - buffer);
      if (prev) seekPreviewTo(prev.timestamp_ms);
    }
  }

  function handleCreateManualCandidate(timestampOverrideMs?: number) {
    if (!previewRecording) return;
    const timestamp = timestampOverrideMs ?? getCurrentPreviewTimestampMs();
    if (timestamp === null) return;

    setManualCapturePulseToken((current) => current + 1);
    function queueMark(runId: string, timestampMs: number) {
      setQueuedManualMarkItems((current) => [...current, { id: createLocalId('manual-mark'), runId, timestampMs }]);
    }
    if (canAddManualCandidate && selectedRun) {
      queueMark(selectedRun.summary.id, timestamp);
      return;
    }
    const recordingId = previewRecording.id;
    let creating = creatingManualRuns.current.get(recordingId);
    if (!creating) {
      creating = onCreateManualRun(recordingId).finally(() => creatingManualRuns.current.delete(recordingId));
      creatingManualRuns.current.set(recordingId, creating);
    }
    void creating.then((run) => queueMark(run.id, timestamp)).catch(() => {});
  }

  function handleToggleCandidateAnnotation(candidateId: string) {
    setExpandedAnnotationCandidateId((current) => (current === candidateId ? null : candidateId));
  }

  // End checkbox paint-select whenever the pointer lifts anywhere in the window.
  useEffect(() => {
    function endPaint() {
      paintSelectRef.current = null;
    }
    window.addEventListener('pointerup', endPaint);
    window.addEventListener('pointercancel', endPaint);
    return () => {
      window.removeEventListener('pointerup', endPaint);
      window.removeEventListener('pointercancel', endPaint);
    };
  }, []);

  function startPaintSelect(candidateId: string, currentlySelected: boolean) {
    const mode = currentlySelected ? 'deselect' : 'select';
    selectionAnchorRef.current = candidateId;
    paintSelectRef.current = { mode, dragged: false };
    setSelectedCandidateIds((current) =>
      mode === 'select'
        ? current.includes(candidateId)
          ? current
          : [...current, candidateId]
        : current.filter((id) => id !== candidateId),
    );
  }

  function continuePaintSelect(candidateId: string) {
    const paint = paintSelectRef.current;
    if (!paint) return;
    paint.dragged = true;
    selectionAnchorRef.current = candidateId;
    setSelectedCandidateIds((current) =>
      paint.mode === 'select'
        ? current.includes(candidateId)
          ? current
          : [...current, candidateId]
        : current.filter((id) => id !== candidateId),
    );
  }

  function resolveTimelinePoint(clientX: number, rect: DOMRect): { pct: number; ms: number; candidate: CandidateFrame | null } {
    const duration = Math.max(1, selectedRecordingSummary?.duration_ms ?? 1);
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    const pct = ratio * 100;
    const ms = ratio * duration;
    let nearest: CandidateFrame | null = null;
    let bestDiff = Infinity;
    for (const candidate of timelineCandidates) {
      const cPct = Math.max(0, Math.min(100, (candidate.timestamp_ms / duration) * 100));
      const diff = Math.abs(cPct - pct);
      if (diff < bestDiff) {
        bestDiff = diff;
        nearest = candidate;
      }
    }
    // Snap to a candidate pin within 3.5% of the rail width (about 16–45px).
    return { pct, ms, candidate: bestDiff <= 3.5 ? nearest : null };
  }

  function handleTimelinePointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    // Direct click on a pin button lets the pin handle activation cleanly unless dragged.
    if (event.target instanceof Element && event.target.closest('.candidate-timeline-pin')) return;
    const rail = event.currentTarget;
    rail.setPointerCapture(event.pointerId);
    const point = resolveTimelinePoint(event.clientX, rail.getBoundingClientRect());
    setTimelineScrub({ ...point, dragging: true });
    setHoveredCandidateId(point.candidate?.id ?? null);
    if (previewMatchesSelectedRun) seekPreviewTo(point.ms);
  }

  function handleTimelinePointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const rail = event.currentTarget;
    const point = resolveTimelinePoint(event.clientX, rail.getBoundingClientRect());
    const dragging = Boolean(timelineScrub?.dragging);
    setTimelineScrub({ ...point, dragging });
    setHoveredCandidateId(point.candidate?.id ?? null);
    if (dragging && previewMatchesSelectedRun) seekPreviewTo(point.ms);
  }

  function handleTimelinePointerUp(event: React.PointerEvent<HTMLDivElement>) {
    if (!timelineScrub?.dragging) return;
    const rail = event.currentTarget;
    if (rail.hasPointerCapture(event.pointerId)) rail.releasePointerCapture(event.pointerId);
    const point = resolveTimelinePoint(event.clientX, rail.getBoundingClientRect());
    setTimelineScrub({ ...point, dragging: false });
    if (point.candidate) activateCandidate(point.candidate.id, { reveal: true, seekPreview: true });
    else if (previewMatchesSelectedRun) seekPreviewTo(point.ms);
  }

  function handleTimelinePointerLeave() {
    if (timelineScrub?.dragging) return;
    setTimelineScrub(null);
    setHoveredCandidateId(null);
  }

  function activateCandidate(candidateId: string, options?: { reveal?: boolean; seekPreview?: boolean }) {
    const candidate = selectedRun?.candidates.find((entry) => entry.id === candidateId);
    if (!candidate) {
      return;
    }

    if (options?.reveal && !candidateMatchesFilter(candidate, activeCandidateFilter)) {
      setActiveCandidateFilter('all');
    }
    if (
      options?.reveal &&
      textQuery.trim() &&
      ((stepsFound && !stepsFound.has(candidate.id)) || (textFound && !textFound.steps.has(candidate.id)))
    ) {
      setTextQuery('');
    }
    const labelType = candidateLabelType(candidate);
    if (options?.reveal && labelType && hiddenSegmentTypes.has(labelType)) {
      setHiddenSegmentTypes((current) => {
        const next = new Set(current);
        next.delete(labelType);
        return next;
      });
    }
    setActiveCandidateId(candidate.id);

    if (options?.seekPreview && previewMatchesSelectedRun && previewVideoRef.current) {
      previewVideoRef.current.currentTime = candidate.timestamp_ms / 1000;
      setPreviewPlaybackMs(candidate.timestamp_ms);
    }

    if (stepLayout.view === 'gallery') {
      if (options?.reveal) {
        window.setTimeout(() => jumpToAnchor('analysis-candidate-review'), 0);
      }
      return;
    }
    window.setTimeout(() => jumpToAnchor(`candidate-${candidate.id}`), 0);
  }

  function handleCandidateStatusChange(candidate: CandidateFrame, status: CandidateStatus) {
    setActiveCandidateId(candidate.id);
    onUpdateCandidate(candidate.id, { status });
    if (status === 'pending') {
      return;
    }
    const nextCandidateId = getNextCandidateFocusId(
      selectedRun?.candidates ?? [],
      candidate.id,
      activeCandidateFilter,
      hiddenSegmentTypes,
    );
    if (!nextCandidateId) {
      return;
    }
    setActiveCandidateId(nextCandidateId);
    if (stepLayout.view !== 'gallery') {
      window.setTimeout(() => jumpToAnchor(`candidate-${nextCandidateId}`), 0);
    }
  }

  function handlePlayFromHere(candidate: CandidateFrame) {
    if (!selectedRun) return;
    hoverClips.stop();
    setActiveCandidateId(candidate.id);
    setPendingPlayFromMs(stepClip(candidate).startMs);
    if (!previewMatchesSelectedRun) onOpenPreview(selectedRun.summary.recording_id);
  }

  function stepHover(candidate: CandidateFrame): StepHoverProps {
    return {
      state: hoverClips.hover?.id === candidate.id ? hoverClips.hover.state : null,
      onEnter: (slot) => hoverClips.start(candidate, slot),
      onLeave: () => hoverClips.leave(candidate.id),
      onPlayFromHere: () => handlePlayFromHere(candidate),
    };
  }

  // Cards and rows get the same actions on every render, so that only those that look different are drawn again.
  const stepActions = useStable({
    activate: (candidateId: string) => setActiveCandidateId(candidateId),
    hoverChange: (candidateId: string, hovering: boolean) =>
      setHoveredCandidateId((current) => (hovering ? candidateId : current === candidateId ? null : current)),
    jumpTo: jumpToAnchor,
    paintEnter: continuePaintSelect,
    paintStart: startPaintSelect,
    setStatus: handleCandidateStatusChange,
    toggleSelection: toggleCandidateSelection,
    toggleAnnotation: handleToggleCandidateAnnotation,
    update: onUpdateCandidate,
    clipStart: hoverClips.start,
    clipLeave: hoverClips.leave,
    playFromHere: handlePlayFromHere,
  });
  const stepPathwayActions = useStable({
    showInPathway: (candidateId: string) => handleShowInPathway(candidateId, 'step'),
  });
  const selectedShown = new Set(selectedShownCandidateIds);
  const taskActions = useStable({
    onAbortRun,
    onChooseExport: handleChooseExportForTask,
    onCompareRuns: handleCompareRuns,
    onDeleteRun: handleDeleteRun,
    onDownloadCodebook: () => {
      void onDownloadCodebook();
    },
    onDownloadPathwayTables: (runId: string, mode: ExportMode) => {
      void onDownloadPathwayTables(runId, mode);
    },
    onDuplicateRun,
    onRenameRun,
    onDeleteSelectedTasks: () => void handleDeleteSelectedTasks(),
    onEnterTaskSelectMode: handleEnterTaskSelectMode,
    onExitTaskSelectMode: handleExitTaskSelectMode,
    onExpandTaskRun: (runId: string) => setExpandedTaskRunId((current) => (current === runId ? null : runId)),
    onExportRun: async (runId: string, mode: ExportMode) => {
      await onExportRun(runId, mode);
    },
    onExportAllCompletedTasks: () => void handleExportAllCompletedTasks(),
    onExportSelectedTasks: () => void handleExportSelectedTasks(),
    onSelectRun: handleSelectTaskRun,
    onSetTaskFilter: setTaskFilter,
    onToggleTaskSelection: toggleTaskSelection,
  });

  // ── the right-click menu of the steps ──
  function openStepMenu(candidateId: string, x: number, y: number) {
    hoverClips.stop();
    setPhaseNaming(null);
    // One of several selected steps stands for all of them; any other is the one it is about.
    if (!(selectedShownCandidateIds.length > 1 && selectedShownCandidateIds.includes(candidateId))) setActiveCandidateId(candidateId);
    setStepMenu({ id: candidateId, x, y });
  }

  /** For all the views: a card, a row or a thumbnail, or in the gallery the large screenshot and what is beside it. */
  function handleStepContextMenu(event: React.MouseEvent<HTMLElement>) {
    const target = event.target instanceof Element ? event.target : null;
    const own = target?.closest('[data-step-id], [id^="candidate-"]');
    if (!target || !own || (shouldIgnoreContextMenu(target) && !target.closest('input[type="checkbox"]'))) return;
    if (pressedTextRef.current) return;
    event.preventDefault();
    window.getSelection()?.removeAllRanges(); // the word the click selected
    openStepMenu(own.getAttribute('data-step-id') ?? own.id.slice('candidate-'.length), event.clientX, event.clientY);
  }

  /** The accepted steps from one to another, in a phase or ('') in none; `null` asks for the name of a new one. */
  async function setPhaseOfSteps(first: CandidateFrame, last: CandidateFrame, name: string) {
    if (!selectedRun) return;
    await setRunPhase(selectedRun.summary.id, { name, first_step: first.id, last_step: last.id });
    await Promise.all(
      [['run', selectedRun.summary.id], ['pathway', selectedRun.summary.id], ['recording', selectedRun.summary.recording_id]].map((queryKey) =>
        queryClient.invalidateQueries({ queryKey }),
      ),
    );
  }

  function stepMenuContext(step: CandidateFrame, at: { x: number; y: number }): Omit<StepMenuContext, 'returns'> {
    const steps = selectedRun?.candidates ?? [];
    const selected = new Set(selectedShownCandidateIds);
    return {
      step,
      selected: steps.filter((each) => selected.has(each.id)),
      steps,
      view: stepLayout.view,
      annotating: expandedAnnotationCandidateId === step.id,
      anchor: selectionAnchorRef.current,
      phases: [...new Set((selectedRun?.phases ?? []).map((boundary) => boundary.name).filter(Boolean))],
      phaseAt: (ms) => phaseAt(selectedRun?.phases, ms),
      numberOf: (candidate) => stepNumbers.get(candidate.id) ?? candidateNumber(candidate.detector_index),
      similar: candidateSimilarityLinks.get(step.id),
      back: backLinks.get(step.id),
      thumbOf: (imageUrl) => screenshotUrl(imageUrl, 34),
      isPopup: isPopupStep,
      popupChange,
      actions: {
        setStatus: handleCandidateStatusChange,
        setStatusOfSelected: (status) => void handleBulkCandidateStatusChange(status),
        update: onUpdateCandidate,
        updateSeveral: (changes) => void handleUpdateSelectedCandidates(changes),
        setPhase: (first, last, name) => {
          if (name === null) setPhaseNaming({ first, last, ...at });
          else {
            void setPhaseOfSteps(first, last, name).catch((error: unknown) =>
              setPhaseNaming({ first, last, ...at, problem: error instanceof Error ? error.message.toLocaleLowerCase() : 'could not save the phase.' }),
            );
          }
        },
        playFromHere: handlePlayFromHere,
        openScreenshot: (candidate) => window.open(screenshotUrl(candidate.image_url), '_blank', 'noopener'),
        openScores: (candidate) => openScoresPopover(candidate.id, at),
        annotate: (candidate) => {
          if (stepLayout.view === 'grid') handleToggleCandidateAnnotation(candidate.id);
          else {
            const field = stepLayout.view === 'list' ? `#candidate-${CSS.escape(candidate.id)} .candidate-row-title input` : '.candidate-gallery-title-field';
            window.setTimeout(() => document.querySelector<HTMLElement>(field)?.focus(), 0);
          }
        },
        editTags: (candidates) => coding.openTagPopover(candidates.map((candidate) => candidate.id), at),
        jumpTo: (targetId) => activateCandidate(targetId.slice('candidate-'.length), { reveal: true }),
        toggleSelection: toggleCandidateSelection,
        invertSelection: () => setSelectedCandidateIds(invertSelection(selectedCandidateIds, shownCandidateIds)),
        clearSelection: () => {
          selectionAnchorRef.current = null;
          setSelectedCandidateIds([]);
        },
        showInPathway: (candidate) => handleShowInPathway(candidate.id, 'step'),
      },
    };
  }

  function handleStepCandidate(direction: -1 | 1) {
    if (!filteredCandidates.length) {
      return;
    }

    const currentIndex = activeCandidateId
      ? filteredCandidates.findIndex((candidate) => candidate.id === activeCandidateId)
      : -1;
    const nextIndex =
      currentIndex === -1
        ? direction > 0
          ? 0
          : filteredCandidates.length - 1
        : clampInteger(currentIndex + direction, 0, filteredCandidates.length - 1);
    activateCandidate(filteredCandidates[nextIndex].id);
  }

  function handleToggleHints() {
    setShowHints((current) => !current);
    setFocusedHintKey(null);
    setHoveredHintKey(null);
    setHintCardPosition(null);
  }

  function handleRequestVideoRename(recordingId: string) {
    setVideoRenameRequest((current) => ({
      id: recordingId,
      nonce: current?.id === recordingId ? current.nonce + 1 : 1,
    }));
  }

  /** From the step a run opened at back to its first step, at the top of the run. */
  function returnToStart() {
    const first = filteredCandidates[0];
    if (first) setActiveCandidateId(first.id);
    jumpToAnchor('analysis-run-detail');
  }

  /** A run clicked in the tasks list opens below them, and the page stays where it is. */
  function handleSelectTaskRun(recordingId: string, runId: string) {
    setActiveCandidateFilter('all');
    onSelectRun(recordingId, runId);
  }

  function handleReviewTaskOutputs(recordingId: string, runId: string) {
    setActiveCandidateFilter('all');
    onSelectRun(recordingId, runId, 'analysis-candidate-review');
  }

  /** Compare two finished runs of a recording: the newest, and the earlier one with the most review. */
  function handleCompareRuns(recordingId: string) {
    const runs = analysisTaskItems.filter((item) => item.recording.id === recordingId).map((item) => item.run);
    const pair = defaultComparisonPair(runs);
    if (!pair) return;
    setComparison({ recordingId, ...pair });
    track({ kind: 'comparison_opened' });
    window.setTimeout(() => jumpToAnchor('analysis-run-compare'), 0);
  }

  function leaveComparisonFor(runId: string) {
    const recordingId = comparison?.recordingId;
    setComparison(null);
    if (recordingId) handleReviewTaskOutputs(recordingId, runId);
  }

  function handleCloseComparison() {
    setComparison(null);
  }

  async function handleCarryOverComparison(sourceRunId: string, targetRunId: string, pairs: CarryOverPair[]): Promise<boolean> {
    const done = await onCarryOverReview(sourceRunId, targetRunId, pairs);
    if (done) leaveComparisonFor(targetRunId);
    return done;
  }

  function handleFilterSteps(filter: CandidateFilter) {
    if (filter === activeCandidateFilter) return;
    // the steps that stay move to their new places, the others fade (where the browser can)
    moveCardsWithTransition(
      () => document.getElementById('analysis-candidate-review'),
      '.candidate-card, .candidate-row',
      () => setActiveCandidateFilter(filter),
    );
  }

  function setSegmentTypeHidden(type: string, hidden: boolean) {
    setHiddenSegmentTypes((previous) => {
      const next = new Set(previous);
      if (hidden) next.add(type);
      else next.delete(type);
      return next;
    });
  }

  function toggleSegmentTypeHidden(type: string) {
    setHiddenSegmentTypes((previous) => {
      const next = new Set(previous);
      if (next.has(type)) next.delete(type);
      else next.add(type);
      return next;
    });
  }

  function showAllLabels() {
    setHiddenSegmentTypes(new Set());
  }

  const legendLabels = useMemo(
    () =>
      canShowTimeline
        ? transitionLabels.filter(
            ({ type }) =>
              candidateTimelineSegments.some((segment) => segment.type === type) ||
              previewTimelineSegments.some((segment) => segment.type === type),
          )
        : [],
    [canShowTimeline, candidateTimelineSegments, previewTimelineSegments],
  );

  function handleEnterTaskSelectMode() {
    setTaskSelectMode(true);
    setSelectedTaskRunIds([]);
  }

  function handleExitTaskSelectMode() {
    setTaskSelectMode(false);
    setSelectedTaskRunIds([]);
  }


  // ── the command bar (components/CommandBar.tsx, lib/commands.ts): what its commands do on this page ──────────────
  const { confirm: confirmCommand, dialog: commandDialog } = useConfirm();
  const readTextQuestion = useReadTextQuestion();
  const stepName = (step: CandidateFrame) => stepNumbers.get(step.id)?.name ?? `candidate ${step.detector_index}`;
  const effectiveStable = getEffectiveStableValues(runSettings.stable, analysisMetadata);
  const recordingType = runSettings.stable.recording_type;
  const typeDefaults = getRecordingTypeMetadata(analysisMetadata, recordingType);
  const parameterDefaults = getEffectiveStableValues({ ...projectDefaultSettings.stable, recording_type: recordingType }, analysisMetadata);
  const statusBarVisible = recordingType === 'phone' && statusBarShare(selectedRecordingSummary?.width, selectedRecordingSummary?.height) > 0;
  const onOff = (value: string, now: boolean) => (value ? value === 'on' : !now);

  function updateStable(patch: Partial<StableSettings>) {
    setRunSettings((current) => ({ ...current, stable: sanitizeStableSettings({ ...current.stable, ...patch }) }));
  }

  const isStepsFiltered = activeCandidateFilter !== 'all' || Boolean(textQuery.trim());

  /** The steps a command means: those typed ("3-7", "s5", "c14", "13a"), or else the selected ones shown, or else the active one. */
  function commandSteps(
    arg: string,
    single = false,
    allowScreenInSingle = false,
  ): { steps: CandidateFrame[]; description?: string } | { problem: string } {
    if (!selectedRun) return { problem: 'no run is open' };
    if (!arg.trim()) {
      const byId = new Map(selectedRun.candidates.map((step) => [step.id, step]));
      const selected = selectedShownCandidateIds.map((id) => byId.get(id)).filter((step): step is CandidateFrame => Boolean(step));
      if (selected.length) return { steps: selected };
      return activeCandidate ? { steps: [activeCandidate] } : { problem: 'no step is active' };
    }
    const resolved = resolveStepTargets(
      arg,
      {
        candidates: selectedRun.candidates,
        acceptedSteps: selectedRun.accepted_steps,
        pathway,
        preferPathStep: false,
        numbers: stepNumbers,
      },
      { single, allowScreenInSingle },
    );
    if ('problem' in resolved) return resolved;
    return {
      steps: resolved.steps,
      description: describeResolvedTargets(resolved, selectedRun.candidates, stepNumbers),
    };
  }

  function resolveDecisionSteps(
    arg: string,
  ): { steps: CandidateFrame[]; scope: StepScope | null; description?: string } | { problem: string } {
    if (!selectedRun) return { problem: 'no run is open' };
    const scope = normalizeStepScope(arg);
    if (!scope) {
      const found = commandSteps(arg);
      return 'problem' in found ? found : { steps: found.steps, scope: null, description: found.description };
    }
    if (scope === 'all') {
      return selectedRun.candidates.length ? { steps: selectedRun.candidates, scope } : { problem: 'this run has no steps' };
    }
    if (scope === 'shown') {
      return filteredCandidates.length ? { steps: filteredCandidates, scope } : { problem: 'no steps are shown' };
    }
    if (scope === 'selected') {
      const byId = new Map(selectedRun.candidates.map((step) => [step.id, step]));
      const selected = selectedShownCandidateIds.map((id) => byId.get(id)).filter((step): step is CandidateFrame => Boolean(step));
      return selected.length ? { steps: selected, scope } : { problem: 'no steps are selected' };
    }
    const matching = selectedRun.candidates.filter((step) => step.status === scope);
    if (!matching.length) {
      const emptyLabel = scope === 'pending' ? 'undecided' : scope;
      return { problem: `there are no ${emptyLabel} steps` };
    }
    return { steps: matching, scope };
  }

  function stepsLabel(steps: CandidateFrame[], arg: string, scope: StepScope | null = null, description?: string): string {
    if (scope === 'all') return `all ${pluralSteps(steps.length)}`;
    if (scope === 'shown') return `${isStepsFiltered ? 'all ' : ''}${pluralSteps(steps.length, 'shown')}`;
    if (scope === 'pending') return pluralSteps(steps.length, 'undecided');
    if (scope === 'accepted') return pluralSteps(steps.length, 'accepted');
    if (scope === 'rejected') return pluralSteps(steps.length, 'rejected');
    if (scope === 'selected') return `the ${pluralSteps(steps.length, 'selected')}`;
    if (description && arg.trim()) return description;
    if (steps.length === 1) return stepName(steps[0]);
    if (!arg.trim()) return `the ${pluralSteps(steps.length, 'selected')}`;
    const names = steps.map(stepName);
    const range = /^(?:candidates?\s+)?(?:start|\d+)\s*-\s*\d+$/i.test(arg);
    const span = range
      ? `${names[0]} to ${names[names.length - 1]}`
      : names.length <= 4 ? names.join(', ') : `${names.slice(0, 3).join(', ')}, …`;
    return `${span} (${steps.length} steps)`;
  }

  function decisionChoices(status: CandidateStatus) {
    const { verb, doneWord } = decisionMeta(status);
    const all = selectedRun?.candidates ?? [];
    const shown = filteredCandidates;
    const byId = new Map(all.map((step) => [step.id, step]));
    const selected = selectedShownCandidateIds.map((id) => byId.get(id)).filter((step): step is CandidateFrame => Boolean(step));
    const pendingCount = all.filter((step) => step.status === 'pending').length;
    const acceptedCount = all.filter((step) => step.status === 'accepted').length;
    const rejectedCount = all.filter((step) => step.status === 'rejected').length;

    const scopeNote = (steps: CandidateFrame[], prefix: string) => {
      if (!steps.length) return `none ${prefix}`;
      const changing = steps.filter((step) => step.status !== status).length;
      if (!changing) return `${steps.length} ${prefix} (already ${doneWord})`;
      return `${steps.length} ${prefix} (${changing} to ${verb})`;
    };

    const allChanging = all.filter((step) => step.status !== status).length;
    const allNote = !all.length
      ? 'no steps'
      : !allChanging
        ? `all ${all.length} already ${doneWord}`
        : `${all.length} steps in run (${allChanging} to ${verb})`;
    const shownNote = !shown.length
      ? 'none shown'
      : !isStepsFiltered
        ? `${shown.length} steps (all shown)`
        : scopeNote(shown, 'shown');

    const choices: Array<{ value: string; note?: string; suggest?: boolean }> = [
      { value: 'all', note: allNote },
      { value: 'shown', note: shownNote },
      { value: 'visible', note: shownNote, suggest: false },
    ];
    if (status !== 'pending') {
      choices.push({ value: 'pending', note: pendingCount ? `${pendingCount} undecided` : 'none undecided' });
    }
    if (status !== 'accepted') {
      choices.push({ value: 'accepted', note: acceptedCount ? `${acceptedCount} accepted` : 'none accepted' });
    }
    if (status !== 'rejected') {
      choices.push({ value: 'rejected', note: rejectedCount ? `${rejectedCount} rejected` : 'none rejected' });
    }
    choices.push(
      selected.length
        ? { value: 'selected', note: scopeNote(selected, 'selected') }
        : { value: 'selected', note: 'none selected', suggest: false },
    );
    return choices;
  }

  function previewCommandSteps(steps: CandidateFrame[], heading?: string) {
    if (!selectedRun) return null;
    return buildStepCommandPreview(steps, {
      candidates: selectedRun.candidates,
      acceptedSteps: selectedRun.accepted_steps,
      pathway,
      numbers: stepNumbers,
      heading,
    });
  }

  function visibleStepAt(position: 'first' | 'previous' | 'next' | 'last'): CandidateFrame | null {
    if (!filteredCandidates.length) return null;
    const last = filteredCandidates.length - 1;
    const at = filteredCandidates.findIndex((step) => step.id === activeCandidate?.id);
    let index = 0;
    if (position === 'last') index = last;
    if (position === 'next') index = at + 1;
    if (position === 'previous') index = at < 0 ? last : at - 1;
    return filteredCandidates[index] ?? null;
  }

  function nextPendingCandidate(): CandidateFrame | null {
    const shown = filteredCandidates;
    const from = shown.findIndex((step) => step.id === activeCandidate?.id);
    return [...shown.slice(from + 1), ...shown.slice(0, from + 1)].find((step) => step.status === 'pending') ?? null;
  }

  function decisionHandler(status: CandidateStatus): CommandHandler {
    const { verb, doneWord } = decisionMeta(status);
    return {
      choices: () => decisionChoices(status),
      check: (arg: string) => {
        if (bulkCandidatePending) return 'a step update is in progress';
        const found = resolveDecisionSteps(arg);
        return 'problem' in found ? found.problem : null;
      },
      describe: (arg: string) => {
        const found = resolveDecisionSteps(arg);
        if ('problem' in found) return null;
        const { steps, scope, description } = found;
        const label = stepsLabel(steps, arg, scope, description);
        if (!scope && steps.length === 1) return label;
        const changing = steps.filter((step) => step.status !== status).length;
        const already = steps.length - changing;
        if (!changing) return `${label} (already ${doneWord})`;
        return already ? `${label} (${changing} to ${verb}, ${already} already ${doneWord})` : `${label} (${changing} to ${verb})`;
      },
      preview: (arg: string) => {
        const found = resolveDecisionSteps(arg);
        if ('problem' in found) return null;
        const changing = found.steps.filter((step) => step.status !== status);
        const shown = changing.length ? changing : found.steps;
        const label = stepsLabel(found.steps, arg, found.scope, found.description);
        return previewCommandSteps(shown, found.steps.length > 1 ? label : undefined);
      },
      confirm: (arg: string) => {
        const found = resolveDecisionSteps(arg);
        if ('problem' in found) return null;
        return bulkDecisionConfirm(status, found.steps, found.scope);
      },
      run: (arg: string) => decide(status, arg),
    };
  }

  async function decide(status: CandidateStatus, arg: string) {
    if (bulkCandidatePending) return { problem: 'a step update is in progress' };
    const found = resolveDecisionSteps(arg);
    if ('problem' in found) return found;
    const { steps, scope, description } = found;
    const { doneWord, past } = decisionMeta(status);
    const label = stepsLabel(steps, arg, scope, description);
    const changing = steps.filter((step) => step.status !== status);
    if (!changing.length) {
      return `${label} already ${doneWord}`;
    }
    if (steps.length === 1) {
      handleCandidateStatusChange(steps[0], status);
      return `${past} ${label}`;
    }
    if (selectedRun) {
      setBulkCandidatePending(true);
      try {
        const failed = await onBulkUpdateCandidates(
          selectedRun.summary.id,
          selectedRun.summary.recording_id,
          changing.map((step) => step.id),
          status,
        );
        if (failed.length) return { problem: `could not update ${failed.length} of ${changing.length} steps` };
      } finally {
        setBulkCandidatePending(false);
      }
    }
    const already = steps.length - changing.length;
    return already > 0 ? `${past} ${pluralSteps(changing.length)} (${already} already ${doneWord})` : `${past} ${label}`;
  }

  function withActive(does: (step: CandidateFrame) => string | void) {
    return activeCandidate ? does(activeCandidate) : { problem: 'no step is active' };
  }

  function jumpToNextPending() {
    const shown = filteredCandidates;
    const from = shown.findIndex((step) => step.id === activeCandidate?.id);
    const next = [...shown.slice(from + 1), ...shown.slice(0, from + 1)].find((step) => step.status === 'pending');
    if (!next) return { problem: 'every step shown is decided' };
    activateCandidate(next.id, { reveal: true });
    return stepName(next);
  }

  const recordingRuns = (() => {
    const recordingId = selectedRecordingId;
    return recordingId ? analysisTaskItems.filter((item) => item.recording.id === recordingId) : [];
  })();
  const runTitleOf = (run: RunSummary) => formatRunTitle(run, runNumberById.get(run.id));
  const runNumberOf = (run: RunSummary) => run.run_number ?? runNumberById.get(run.id);

  /** From the command bar: in workspace mode like a click on the run, in review mode at its steps. */
  function openRun(item: AnalysisTaskItem) {
    const finished = ['completed', 'failed', 'cancelled'].includes(item.run.status) && item.run.candidate_count > 0;
    if (!setupFolded) handleSelectTaskRun(item.recording.id, item.run.id);
    else if (finished) handleReviewTaskOutputs(item.recording.id, item.run.id);
    else onSelectRun(item.recording.id, item.run.id, 'analysis-run-detail');
    return `opened ${runTitleOf(item.run)}`;
  }

  const switchToMode = (mode: 'steps' | 'pathway') => {
    if (mode === reviewMode) return;
    track({ kind: 'page', name: mode === 'pathway' ? 'pathway' : 'review' });
    changeWithTransition(() => {
      reviewSwitchRef.current = window.scrollY;
      setReviewMode(mode);
    });
  };

  function handleShowInPathway(candidateId: string, mode: 'screen' | 'step' = 'step') {
    setPathwayFocus({ candidateId, mode, key: Date.now() });
    switchToMode('pathway');
  }

  function handleShowInSteps(candidateId?: string) {
    if (reviewMode !== 'steps') switchToMode('steps');
    if (candidateId) {
      window.setTimeout(() => activateCandidate(candidateId, { reveal: true }), 40);
    }
  }

  const previewOpen = previewVideoUrl ? previewRecording : null;
  const reviewingSteps = Boolean(selectedRun && !selectedRunStale && !comparison && showsSteps);
  const textNotice = selectedRun ? runTextNotice(selectedRun.summary.text, selectedRun.candidates.length) : null;
  const videoChoices = () => recordings.map((recording) => ({ value: recording.filename }));
  function namedVideo(name: string): RecordingSummary | { problem: string } {
    const [recording, duplicate] = recordings.filter((entry) => entry.filename === name);
    if (duplicate) return { problem: `more than one video is named ${name}. choose it from the videos list` };
    return recording ?? { problem: `there is no video called ${name}` };
  }

  const sections = [
    { value: 'videos', anchor: 'analysis-videos', unfold: true },
    { value: 'parameters', anchor: 'analysis-parameter-section', unfold: true },
    { value: 'tasks', anchor: 'analysis-tasks', unfold: true },
  ];
  if (previewOpen) sections.push({ value: 'preview', anchor: 'analysis-video-preview', unfold: false });
  if (comparison) sections.push({ value: 'comparison', anchor: 'analysis-run-compare', unfold: false });
  if (selectedRun && !selectedRunStale && !comparison) {
    sections.push({ value: 'run', anchor: 'analysis-run-detail', unfold: false });
    if (reviewingSteps && canShowTimeline) sections.push({ value: 'timeline', anchor: 'analysis-timeline', unfold: false });
    if (reviewingSteps) sections.push({ value: 'steps', anchor: 'analysis-review-toolbar', unfold: false });
    if (showPathway) sections.push({ value: 'pathway', anchor: 'analysis-pathway', unfold: false });
  }

  const completedRuns = analysisTaskItems.filter((item) => item.run.status === 'completed');
  function exportableRunIds(scope: string): string[] {
    const selected = new Set(selectedTaskRunIds);
    return completedRuns
      .filter(({ recording, run }) => scope === 'completed' || (scope === 'video' ? recording.id === selectedRecordingId : selected.has(run.id)))
      .map(({ run }) => run.id);
  }

  function moveToVisibleStep(position: 'first' | 'previous' | 'next' | 'last') {
    if (!filteredCandidates.length) return { problem: 'no steps are visible' };
    const last = filteredCandidates.length - 1;
    const at = filteredCandidates.findIndex((step) => step.id === activeCandidate?.id);
    let index = 0;
    if (position === 'last') index = last;
    if (position === 'next') index = at + 1;
    if (position === 'previous') index = at < 0 ? last : at - 1;
    const step = filteredCandidates[index];
    if (!step) return { problem: position === 'next' ? 'this is the last visible step' : 'this is the first visible step' };
    activateCandidate(step.id, { reveal: true, seekPreview: true });
    return stepName(step);
  }

  const runChoicesFor = (items: AnalysisTaskItem[], suggestWhen?: (item: AnalysisTaskItem) => boolean) =>
    items.flatMap((item) => {
      const review = summarizeRunReview(item.run);
      const title = runTitleOf(item.run);
      const number = runNumberOf(item.run);
      const numberLabel = formatRunNumber(item.run, number);
      const duplicate = recordingRuns.some((other) => other !== item && runTitleOf(other.run) === title);
      const progress =
        item.run.status === 'completed' && review
          ? `${review.reviewed} of ${review.total} reviewed`
          : item.run.status.replace('_', ' ');
      const suggest = suggestWhen ? suggestWhen(item) : true;
      const numbered =
        number === undefined
          ? []
          : [
              { value: String(number), suggest: false },
              { value: `#${number}`, suggest: false },
            ];
      return duplicate || title === numberLabel
        ? [{ value: numberLabel, note: duplicate ? `${title}, ${progress}` : progress, ...(suggest ? {} : { suggest: false }) }, ...numbered]
        : [
            { value: title, note: `${numberLabel}, ${progress}`, ...(suggest ? {} : { suggest: false }) },
            ...numbered,
            { value: numberLabel, suggest: false },
          ];
    });

  const runChoices = () => runChoicesFor(recordingRuns);

  function resolveRecordingRun(value: string): AnalysisTaskItem | null {
    const trimmed = value.trim();
    const lower = trimmed.toLowerCase();
    const number = /^#?(\d+)$/.exec(lower.replace(/^run\s+/, ''));
    const named = recordingRuns.filter((entry) => runTitleOf(entry.run) === trimmed);
    return (
      (number
        ? recordingRuns.find((entry) => runNumberOf(entry.run) === Number(number[1]))
        : named.length === 1
          ? named[0]
          : undefined) ?? null
    );
  }

  function adjacentVideo(direction: 1 | -1): RecordingSummary | { problem: string } {
    if (!recordings.length) return { problem: 'this project has no videos' };
    const at = recordings.findIndex((entry) => entry.id === selectedRecordingId);
    const index = at < 0 ? (direction > 0 ? 0 : recordings.length - 1) : at + direction;
    const target = recordings[index];
    if (!target) return { problem: direction > 0 ? 'this is the last video' : 'this is the first video' };
    return target;
  }

  function videoStepHandler(direction: 1 | -1): CommandHandler {
    return {
      check: () => {
        const target = adjacentVideo(direction);
        return 'problem' in target ? target.problem : null;
      },
      describe: () => {
        const target = adjacentVideo(direction);
        return 'problem' in target ? null : target.filename;
      },
      run: () => {
        const target = adjacentVideo(direction);
        if ('problem' in target) return target;
        onSelectRecording(target.id);
        if (setupFolded) window.setTimeout(() => jumpToAnchor('analysis-run-detail'), 0);
        return `selected ${target.filename}`;
      },
    };
  }

  function peekValue<T>(was: T, next: T, set: (value: T) => void): (() => void) | null {
    if (was === next) return null;
    set(next);
    return () => set(was);
  }

  function peekLayout<K extends 'view' | 'size'>(key: K, next: StepLayout[K]): (() => void) | null {
    const was = stepLayout[key];
    if (was === next) return null;
    peekingLayoutRef.current = true;
    setStepLayout((current) => ({ ...current, [key]: next }));
    return () => {
      peekingLayoutRef.current = false;
      setStepLayout((current) => ({ ...current, [key]: was }));
    };
  }

  const selectedRunTask = selectedRun
    ? analysisTaskItems.find((entry) => entry.run.id === selectedRun.summary.id) ?? null
    : null;

  function resolveDeleteVideo(name: string): RecordingSummary | { problem: string } {
    const trimmed = name.trim();
    return (trimmed ? namedVideo(trimmed) : selectedRecordingSummary) ?? { problem: 'select a video or name one to delete' };
  }

  function resolveRenameVideo(arg: string): { recording: RecordingSummary; nextFilename: string } | { problem: string } {
    const { which, name } = parseRename(arg, (candidate) => recordings.some((entry) => entry.filename === candidate));
    const recording = which ? namedVideo(which) : selectedRecordingSummary;
    if (!recording) return { problem: 'select a video or name one to rename' };
    if ('problem' in recording) return recording;
    const { extension } = splitFilename(recording.filename);
    const trimmed = name.trim();
    const nextBase =
      extension && trimmed.toLowerCase().endsWith(extension.toLowerCase())
        ? trimmed.slice(0, -extension.length).trim()
        : trimmed;
    if (!nextBase) return { problem: 'give a new name' };
    return { recording, nextFilename: joinFilename(nextBase, extension) };
  }

  function resolveRenameRun(
    arg: string,
  ): { item: AnalysisTaskItem; nextName: string; previousName: string; numberLabel: string } | { problem: string } {
    const { which, name } = parseRename(arg, (candidate) => resolveRecordingRun(candidate) !== null);
    const item = which ? resolveRecordingRun(which) : selectedRunTask;
    if (!item) return { problem: which ? `there is no run ${which} of this video` : 'open a run or name one to rename' };
    if (runsBusyElsewhere.includes(item.run.id)) return { problem: `${runTitleOf(item.run)} is busy in another browser` };
    const trimmed = name.trim();
    if (!trimmed) return { problem: 'give a new name' };
    const numberLabel = formatRunNumber(item.run, runNumberOf(item.run));
    const nextName = trimmed === numberLabel ? '' : trimmed;
    const previousName = item.run.name?.trim() ?? '';
    return { item, nextName, previousName, numberLabel };
  }

  function resolveDuplicateRun(value: string): AnalysisTaskItem | { problem: string } {
    if (duplicateRunPending) return { problem: 'a run is being duplicated' };
    const trimmed = value.trim();
    const item = trimmed ? resolveRecordingRun(trimmed) : selectedRunTask;
    if (!item) return { problem: trimmed ? `there is no run ${trimmed} of this video` : 'open a run or name one to duplicate' };
    if (item.run.status !== 'completed') return { problem: 'only completed runs can be duplicated' };
    if (runsBusyElsewhere.includes(item.run.id)) return { problem: `${runTitleOf(item.run)} is busy in another browser` };
    return item;
  }

  const abortableRecordingRuns = recordingRuns.filter((item) => item.run.is_abortable);
  const allAbortableRuns = analysisTaskItems.filter((item) => item.run.is_abortable);

  function resolveStopRun(value: string): AnalysisTaskItem | { problem: string } {
    if (abortRunPending) return { problem: 'a run is already being stopped' };
    const trimmed = value.trim();
    let item: AnalysisTaskItem | null = null;
    if (trimmed) {
      item = resolveRecordingRun(trimmed);
      if (!item) return { problem: `there is no run ${trimmed} of this video` };
      if (!item.run.is_abortable) return { problem: `${runTitleOf(item.run)} is not going` };
    } else if (selectedRun?.summary.is_abortable) {
      item = selectedRunTask;
    } else if (abortableRecordingRuns.length === 1) {
      item = abortableRecordingRuns[0];
    } else if (allAbortableRuns.length === 1) {
      item = allAbortableRuns[0];
    } else if (abortableRecordingRuns.length > 1 || allAbortableRuns.length > 1) {
      return { problem: 'more than one run is going: name which one to stop' };
    } else {
      return { problem: 'no run is going' };
    }
    if (!item) return { problem: 'no run is going' };
    if (runsBusyElsewhere.includes(item.run.id)) return { problem: `${runTitleOf(item.run)} is busy in another browser` };
    return item;
  }

  function resolveDetailsRun(value: string): AnalysisTaskItem | { problem: string } {
    const trimmed = value.trim();
    const item = trimmed ? resolveRecordingRun(trimmed) : selectedRunTask;
    if (!item) return { problem: trimmed ? `there is no run ${trimmed} of this video` : 'open a run or name one' };
    return item;
  }

  const selectableRuns = (selectedRecordingId ? recordingRuns : analysisTaskItems).filter(
    (item) => !runsBusyElsewhere.includes(item.run.id),
  );

  function resolveSelectRuns(arg: string): { kind: 'none' } | { kind: 'select'; runIds: string[] } | { problem: string } {
    const usage = 'give run numbers (as 2, 1-3, 1 4), all, completed or none';
    const trimmed = arg.trim();
    const lower = trimmed.toLowerCase();
    if (!trimmed) return { problem: usage };
    if (lower === 'none') return { kind: 'none' };
    if (lower === 'all') {
      if (!selectableRuns.length) return { problem: 'there are no runs to select' };
      return { kind: 'select', runIds: selectableRuns.map((item) => item.run.id) };
    }
    if (lower === 'completed') {
      const done = selectableRuns.filter((item) => item.run.status === 'completed');
      if (!done.length) return { problem: 'there are no completed runs to select' };
      return { kind: 'select', runIds: done.map((item) => item.run.id) };
    }
    if (!recordingRuns.length) return { problem: 'the selected video has no runs' };
    const numbers = parseStepList(trimmed.replace(/#(\d+)/g, '$1'));
    if (!numbers) return { problem: usage };
    const matched: AnalysisTaskItem[] = [];
    const missing: number[] = [];
    for (const number of numbers) {
      const found = recordingRuns.find((item) => runNumberOf(item.run) === number);
      if (found) matched.push(found);
      else missing.push(number);
    }
    if (missing.length) {
      return {
        problem:
          missing.length === 1
            ? `there is no run #${missing[0]} of this video`
            : `there are no runs ${missing.map((n) => `#${n}`).join(', ')} of this video`,
      };
    }
    const busy = matched.find((item) => runsBusyElsewhere.includes(item.run.id));
    if (busy) return { problem: `${runTitleOf(busy.run)} is busy in another browser` };
    return { kind: 'select', runIds: matched.map((item) => item.run.id) };
  }

  const legendLabel = (value: string) =>
    legendLabels.find((item) => item.label.toLowerCase() === value.trim().toLowerCase());
  const absentLabelChoices = () => {
    const legendSet = new Set(legendLabels.map((entry) => entry.type));
    return transitionLabels.filter((entry) => !legendSet.has(entry.type)).map(({ label }) => ({ value: label, suggest: false }));
  };

  function resolvePlayFromStep(value: string): CandidateFrame | { problem: string } {
    if (!value.trim()) return activeCandidate ?? { problem: 'no step is active' };
    const found = commandSteps(value, true);
    return 'problem' in found ? found : found.steps[0];
  }

  const canStopReading = Boolean(
    selectedRun && !selectedRunStale && !comparison && canReviewCandidates && isCompletedReview && textNotice?.action?.does === 'stop',
  );
  const canDuplicateAnyRun =
    recordingRuns.some((item) => item.run.status === 'completed') || selectedRun?.summary.status === 'completed';

  function resolveDeleteRuns(value: string): { runIds: string[]; label: string } | { problem: string } {
    const trimmed = value.trim();
    const lower = trimmed.toLowerCase();
    if (!trimmed) {
      if (!selectedRun) return { problem: 'open a run or name one to delete' };
      return { runIds: [selectedRun.summary.id], label: runTitleOf(selectedRun.summary) };
    }
    if (lower === 'selected') {
      if (!selectedTaskRunIds.length) return { problem: 'select runs in the tasks list first' };
      return {
        runIds: selectedTaskRunIds,
        label: `${selectedTaskRunIds.length} selected ${selectedTaskRunIds.length === 1 ? 'run' : 'runs'}`,
      };
    }
    if (lower === 'all') {
      if (!recordingRuns.length) return { problem: 'the selected video has no runs' };
      const filename = selectedRecordingSummary?.filename ?? 'this video';
      return {
        runIds: recordingRuns.map((item) => item.run.id),
        label: `all ${recordingRuns.length} ${recordingRuns.length === 1 ? 'run' : 'runs'} of ${filename}`,
      };
    }
    const item = resolveRecordingRun(trimmed);
    if (!item) return { problem: `there is no run ${trimmed} of this video` };
    return { runIds: [item.run.id], label: runTitleOf(item.run) };
  }

  const commandHandlers: CommandHandlers = {
    // the analysis page
    video: recordings.length ? {
      choices: videoChoices,
      current: () => selectedRecordingSummary?.filename ?? null,
      run: (name) => {
        const recording = namedVideo(name);
        if ('problem' in recording) return recording;
        onSelectRecording(recording.id);
        if (setupFolded) window.setTimeout(() => jumpToAnchor('analysis-run-detail'), 0);
        return `selected ${recording.filename}`;
      },
    } : undefined,
    nextvideo: recordings.length ? videoStepHandler(1) : undefined,
    prevvideo: recordings.length ? videoStepHandler(-1) : undefined,
    renamevideo: recordings.length
      ? {
          current: () => selectedRecordingSummary?.filename ?? null,
          check: (arg) => {
            const found = resolveRenameVideo(arg);
            return 'problem' in found ? found.problem : null;
          },
          describe: (arg) => {
            const found = resolveRenameVideo(arg);
            if ('problem' in found) return null;
            return found.nextFilename === found.recording.filename
              ? `already named ${found.recording.filename}`
              : `rename ${found.recording.filename} to ${found.nextFilename}`;
          },
          run: async (arg) => {
            const found = resolveRenameVideo(arg);
            if ('problem' in found) return found;
            if (found.nextFilename === found.recording.filename) return `already named ${found.recording.filename}`;
            try {
              await onRenameRecording(found.recording.id, found.nextFilename, found.recording.filename);
              return `renamed ${found.recording.filename} to ${found.nextFilename}`;
            } catch (error) {
              return { problem: error instanceof Error ? error.message.toLocaleLowerCase() : 'could not rename the video' };
            }
          },
        }
      : undefined,
    deletevideo: recordings.length
      ? {
          choices: videoChoices,
          current: () => selectedRecordingSummary?.filename ?? null,
          check: (name) => {
            const found = resolveDeleteVideo(name);
            return 'problem' in found ? found.problem : null;
          },
          describe: (name) => {
            const found = resolveDeleteVideo(name);
            return 'problem' in found ? null : `delete ${found.filename}`;
          },
          run: async (name) => {
            const found = resolveDeleteVideo(name);
            if ('problem' in found) return found;
            const deleted = await onDeleteRecording(found.id, found.filename);
            return deleted ? `deleted ${found.filename}` : undefined;
          },
        }
      : undefined,
    preview: recordings.length ? {
      choices: videoChoices,
      current: () => selectedRecordingSummary?.filename ?? previewRecording?.filename ?? null,
      check: (name) => !name && !selectedRecordingSummary && !previewRecording ? 'give a video name' : null,
      run: (name) => {
        const recording = name ? namedVideo(name) : selectedRecordingSummary ?? previewRecording;
        if (!recording) return { problem: 'give a video name' };
        if ('problem' in recording) return recording;
        onOpenPreview(recording.id);
        window.setTimeout(() => jumpToAnchor('analysis-video-preview'), 0);
        return `previewing ${recording.filename}`;
      },
    } : undefined,
    goto: {
      choices: () => sections,
      run: (value) => {
        const section = sections.find((entry) => entry.value === value);
        if (!section) return { problem: `the ${value} section is unavailable` };
        if (setupFolded && section.unfold) foldSetup(false);
        window.setTimeout(() => jumpToAnchor(section.anchor), 0);
      },
    },
    run: recordingRuns.length
      ? {
          choices: runChoices,
          current: () => (selectedRun ? runTitleOf(selectedRun.summary) : null),
          run: (value) => {
            const lower = value.trim().toLowerCase();
            const at = recordingRuns.findIndex((item) => item.run.id === selectedRun?.summary.id);
            let item: AnalysisTaskItem | undefined;
            if (lower === 'next' || lower === 'previous') {
              // as the tasks list shows them: newest first, so "next" goes down the list
              const index = at < 0 ? 0 : at + (lower === 'next' ? 1 : -1);
              item = recordingRuns[index];
              if (!item) return { problem: lower === 'next' ? 'this is the last run of the video' : 'this is the first run of the video' };
            } else {
              item = resolveRecordingRun(value) ?? undefined;
              if (!item) return { problem: `there is no run ${value} of this video` };
            }
            return openRun(item);
          },
        }
      : undefined,
    details: recordingRuns.length || selectedRun
      ? {
          choices: runChoices,
          current: () => (selectedRun ? runTitleOf(selectedRun.summary) : null),
          check: (value) => {
            const found = resolveDetailsRun(value);
            return 'problem' in found ? found.problem : null;
          },
          describe: (value) => {
            const found = resolveDetailsRun(value);
            if ('problem' in found) return null;
            return expandedTaskRunId === found.run.id
              ? `hide details of ${runTitleOf(found.run)}`
              : `show details of ${runTitleOf(found.run)}`;
          },
          run: (value) => {
            const found = resolveDetailsRun(value);
            if ('problem' in found) return found;
            if (expandedTaskRunId === found.run.id) {
              setExpandedTaskRunId(null);
              return `hid details of ${runTitleOf(found.run)}`;
            }
            if (setupFolded) foldSetup(false);
            if (!filteredAnalysisTaskItems.some((item) => item.run.id === found.run.id)) {
              setTaskFilter('all');
            }
            setExpandedTaskRunId(found.run.id);
            window.setTimeout(() => {
              if (!jumpToAnchor(`analysis-task-${found.run.id}`)) {
                jumpToAnchor('analysis-tasks');
              }
            }, 0);
            return `showing details of ${runTitleOf(found.run)}`;
          },
        }
      : undefined,
    renamerun: recordingRuns.length || selectedRun
      ? {
          current: () => (selectedRun ? runTitleOf(selectedRun.summary) : null),
          check: (arg) => {
            const found = resolveRenameRun(arg);
            return 'problem' in found ? found.problem : null;
          },
          describe: (arg) => {
            const found = resolveRenameRun(arg);
            if ('problem' in found) return null;
            if (found.nextName === found.previousName) return `already named ${runTitleOf(found.item.run)}`;
            return found.nextName
              ? `rename ${runTitleOf(found.item.run)} to ${found.nextName}`
              : `rename ${runTitleOf(found.item.run)} back to ${found.numberLabel}`;
          },
          run: async (arg) => {
            const found = resolveRenameRun(arg);
            if ('problem' in found) return found;
            if (found.nextName === found.previousName) return `already named ${runTitleOf(found.item.run)}`;
            try {
              await onRenameRun(found.item.run.id, found.nextName, found.previousName);
              return found.nextName ? `renamed to ${found.nextName}` : `renamed to ${found.numberLabel}`;
            } catch (error) {
              return { problem: error instanceof Error ? error.message.toLocaleLowerCase() : 'could not rename the run' };
            }
          },
        }
      : undefined,
    duplicaterun: canDuplicateAnyRun
      ? {
          choices: () => runChoicesFor(recordingRuns, (item) => item.run.status === 'completed'),
          current: () => (selectedRun?.summary.status === 'completed' ? runTitleOf(selectedRun.summary) : null),
          check: (value) => {
            const found = resolveDuplicateRun(value);
            return 'problem' in found ? found.problem : null;
          },
          describe: (value) => {
            const found = resolveDuplicateRun(value);
            return 'problem' in found ? null : `duplicate ${runTitleOf(found.run)}`;
          },
          run: async (value) => {
            const found = resolveDuplicateRun(value);
            if ('problem' in found) return found;
            await onDuplicateRun(found.run.id);
            return `duplicated ${runTitleOf(found.run)}`;
          },
        }
      : undefined,
    stoprun: allAbortableRuns.length > 0 || Boolean(selectedRun?.summary.is_abortable)
      ? {
          choices: () => runChoicesFor(recordingRuns, (item) => Boolean(item.run.is_abortable)),
          current: () =>
            selectedRun?.summary.is_abortable
              ? runTitleOf(selectedRun.summary)
              : abortableRecordingRuns.length === 1
                ? runTitleOf(abortableRecordingRuns[0].run)
                : null,
          check: (value) => {
            const found = resolveStopRun(value);
            return 'problem' in found ? found.problem : null;
          },
          describe: (value) => {
            const found = resolveStopRun(value);
            return 'problem' in found ? null : `stop ${runTitleOf(found.run)}`;
          },
          run: (value) => {
            const found = resolveStopRun(value);
            if ('problem' in found) return found;
            onAbortRun(found.run.id);
            return `stopping ${runTitleOf(found.run)}`;
          },
        }
      : undefined,
    stopreading: canStopReading && selectedRun
      ? {
          check: () => (textPending ? 'the text request is in progress' : null),
          run: () => {
            onStopReadingText(selectedRun.summary.id);
            return 'stopped reading text';
          },
        }
      : undefined,
    selectruns: analysisTaskItems.length
      ? {
          choices: () => {
            const doneCount = selectableRuns.filter((item) => item.run.status === 'completed').length;
            return [
              { value: 'all', note: selectableRuns.length ? `${selectableRuns.length} ${selectableRuns.length === 1 ? 'run' : 'runs'}` : 'no runs' },
              { value: 'completed', note: doneCount ? `${doneCount} completed` : 'none completed' },
              { value: 'none', note: selectedTaskRunIds.length ? `clear ${selectedTaskRunIds.length} selected` : 'nothing selected' },
            ];
          },
          check: (arg) => {
            const found = resolveSelectRuns(arg);
            return 'problem' in found ? found.problem : null;
          },
          describe: (arg) => {
            const found = resolveSelectRuns(arg);
            if ('problem' in found) return null;
            if (found.kind === 'none') {
              return selectedTaskRunIds.length ? `clear ${selectedTaskRunIds.length} selected` : 'nothing selected';
            }
            return `select ${found.runIds.length} ${found.runIds.length === 1 ? 'run' : 'runs'}`;
          },
          run: (arg) => {
            const found = resolveSelectRuns(arg);
            if ('problem' in found) return found;
            if (found.kind === 'none') {
              handleExitTaskSelectMode();
              return 'cleared run selection';
            }
            setTaskSelectMode(true);
            setSelectedTaskRunIds(found.runIds);
            return `selected ${found.runIds.length} ${found.runIds.length === 1 ? 'run' : 'runs'}`;
          },
        }
      : undefined,
    deleterun: recordingRuns.length || selectedTaskRunIds.length || selectedRun
      ? {
          choices: () => [
            ...runChoices(),
            selectedTaskRunIds.length
              ? {
                  value: 'selected',
                  note: `${selectedTaskRunIds.length} selected ${selectedTaskRunIds.length === 1 ? 'run' : 'runs'}`,
                }
              : { value: 'selected', note: 'select runs in the tasks list first', suggest: false },
            recordingRuns.length
              ? {
                  value: 'all',
                  note: `all ${recordingRuns.length} ${recordingRuns.length === 1 ? 'run' : 'runs'} of ${
                    selectedRecordingSummary?.filename ?? 'this video'
                  }`,
                }
              : { value: 'all', note: 'the selected video has no runs', suggest: false },
          ],
          current: () => (selectedRun ? runTitleOf(selectedRun.summary) : null),
          check: (value) => {
            if (bulkDeletePending) return 'a task deletion is in progress';
            const found = resolveDeleteRuns(value);
            return 'problem' in found ? found.problem : null;
          },
          describe: (value) => {
            const found = resolveDeleteRuns(value);
            return 'problem' in found ? null : `delete ${found.label}`;
          },
          run: async (value) => {
            if (bulkDeletePending) return { problem: 'a task deletion is in progress' };
            const found = resolveDeleteRuns(value);
            if ('problem' in found) return found;
            const failedRunIds = await onDeleteSelectedRuns(found.runIds);
            if (failedRunIds === null) return undefined;
            const failedSet = new Set(failedRunIds);
            const deletedIds = found.runIds.filter((id) => !failedSet.has(id));
            if (deletedIds.length) {
              const deletedSet = new Set(deletedIds);
              setSelectedTaskRunIds((current) => current.filter((id) => !deletedSet.has(id)));
            }
            if (!deletedIds.length) return { problem: 'could not delete the run' };
            return deletedIds.length === 1 && found.runIds.length === 1
              ? `deleted ${found.label}`
              : `deleted ${deletedIds.length} ${deletedIds.length === 1 ? 'run' : 'runs'}`;
          },
        }
      : undefined,
    tasks: {
      current: () => taskFilter,
      peek: (value) =>
        analysisTaskFilters.includes(value as AnalysisTaskFilter)
          ? peekValue(taskFilter, value as AnalysisTaskFilter, setTaskFilter)
          : null,
      run: (value) => {
        setTaskFilter(value as AnalysisTaskFilter);
        return `tasks: ${value}`;
      },
    },
    compare: recordingRuns.filter((item) => item.run.status === 'completed').length > 1
      ? { run: () => handleCompareRuns(recordingRuns[0].recording.id) }
      : undefined,
    closecomparison: comparison
      ? {
          run: () => {
            handleCloseComparison();
            return 'closed comparison';
          },
        }
      : undefined,
    exportruns: completedRuns.length ? {
      check: (scope) => {
        if (bulkExportPending || exportRunPending) return 'an export is in progress';
        if (exportableRunIds(scope).length) return null;
        return scope === 'selected' ? 'select completed runs in the tasks list first' : 'the selected video has no completed runs';
      },
      run: async (scope) => {
        const { exported, failed } = await onExportTaskRuns(exportableRunIds(scope));
        const runs = (count: number) => `${count} ${count === 1 ? 'run' : 'runs'}`;
        if (failed > 0) {
          return {
            problem: exported > 0 ? `exported ${runs(exported)}, ${failed} failed` : `could not export ${runs(failed)}`,
          };
        }
        if (!exported) return { problem: 'no completed runs to export' };
        return formatExportMessage(`exported ${runs(exported)}`, exportParts);
      },
    } : undefined,
    export: canExportAll && !selectedRunStale && !comparison ? {
      check: (value) => {
        if (exportRunPending || bulkExportPending) return 'an export is in progress';
        if (value === 'choose') return null;
        return value === 'accepted' && !canExportAccepted ? 'no step is accepted yet' : null;
      },
      run: async (value) => {
        if (value === 'choose') {
          openExportMenuForOpenRun();
          return 'opened the export menu';
        }
        const mode: ExportMode = value === 'accepted' ? 'accepted' : 'all';
        try {
          const count = await handleSelectedRunExport(mode);
          if (count === null) return { problem: 'no run is open' };
          const steps = `${count} ${count === 1 ? 'step' : 'steps'}`;
          const base = mode === 'accepted' ? `exported ${count} accepted ${count === 1 ? 'step' : 'steps'}` : `exported all ${steps}`;
          return formatExportMessage(base, exportParts);
        } catch (error) {
          return { problem: error instanceof Error ? error.message.toLocaleLowerCase() : 'could not export the steps' };
        }
      },
    } : undefined,
    download: canExportAll && !selectedRunStale && !comparison && selectedRun && !showPathway ? {
      choices: () => [
        { value: 'csv', note: canExportAccepted ? 'screens, moves and phases' : 'accept at least one step first' },
        { value: 'png', note: 'open the pathway first', suggest: false },
        { value: 'svg', note: 'open the pathway first', suggest: false },
      ],
      check: (value) =>
        value === 'csv'
          ? canExportAccepted
            ? null
            : 'accept at least one step first'
          : 'open the pathway to export its figure',
      run: async (value) => {
        if (value !== 'csv') return { problem: 'open the pathway to export its figure' };
        if (!canExportAccepted) return { problem: 'accept at least one step first' };
        try {
          await downloadPathwayTables(selectedRun.summary.id, 'accepted');
          return 'downloaded the pathway tables';
        } catch (error) {
          return {
            problem: error instanceof Error ? error.message.toLocaleLowerCase() : 'could not download the pathway tables',
          };
        }
      },
    } : undefined,
    fold: setupFoldable || setupFolded
      ? {
          run: () => {
            if (setupFolded) return 'already in review mode';
            foldSetup(true);
            return 'review mode';
          },
        }
      : undefined,
    unfold: setupFoldable || setupFolded
      ? {
          run: () => {
            if (!setupFolded) return 'already in workspace mode';
            foldSetup(false);
            return 'workspace mode';
          },
        }
      : undefined,
    analyse: {
      check: () => {
        if (healthWarning) return healthMessage ?? 'video tools are not ready';
        if (!selectedRecordingId) return 'select a video first';
        return createRunPending ? 'an analysis is starting' : null;
      },
      run: () => {
        onStartRun();
        return `analysing ${selectedRecordingSummary?.filename ?? 'the video'}`;
      },
    },
    // parameters
    type: {
      current: () => (runSettings.stable.recording_type === 'desktop' ? 'computer' : 'phone'),
      run: (value) => {
        updateStable({ recording_type: value === 'computer' ? 'desktop' : 'phone' });
        return `recording type: ${value}`;
      },
    },
    min: {
      current: () => String(effectiveStable.minDwellMs),
      defaultValue: () => String(parameterDefaults.minDwellMs),
      run: (value) => {
        const ms = argNumber(value);
        updateStable({ min_dwell_ms: ms });
        return ms !== null ? `minimum time ${ms} ms` : undefined;
      },
    },
    change: {
      current: () => String(effectiveStable.minChangePercent),
      defaultValue: () => String(parameterDefaults.minChangePercent),
      run: (value) => {
        const percent = argNumber(value);
        updateStable({ min_change_percent: percent });
        return percent !== null ? `smallest change ${percent} %` : undefined;
      },
    },
    statusbar: statusBarVisible ? {
      current: () => (effectiveStable.ignoreStatusBar ? 'ignore' : 'include'),
      run: (value) => {
        const ignore = value === 'ignore';
        updateStable({ ignore_status_bar: ignore === typeDefaults.ignore_status_bar ? null : ignore });
        return `phone status bar: ${ignore ? 'ignore' : 'include'}`;
      },
    } : undefined,
    scrolling: {
      current: () => (runSettings.stable.scroll_mode === 'merge' ? 'merge' : 'each'),
      run: (value) => {
        updateStable({ scroll_mode: value === 'merge' ? 'merge' : 'each_stop' });
        return `scrolling: ${value === 'merge' ? 'merge stops' : 'each stop'}`;
      },
    },
    typing: {
      current: () => (runSettings.stable.group_typing ? 'on' : 'off'),
      run: (value) => {
        const next = onOff(value, runSettings.stable.group_typing);
        updateStable({ group_typing: next });
        return `group typing ${next ? 'on' : 'off'}`;
      },
    },
    opening: {
      current: () => (runSettings.stable.include_opening_screen ? 'on' : 'off'),
      run: (value) => {
        const next = onOff(value, runSettings.stable.include_opening_screen);
        updateStable({ include_opening_screen: next });
        return `opening screen ${next ? 'on' : 'off'}`;
      },
    },
    text: {
      current: () => (runSettings.stable.enable_ocr ? 'on' : 'off'),
      check: (value) => (onOff(value, runSettings.stable.enable_ocr) && !ocrAvailable ? ocrStatusMessage ?? 'text cannot be read here' : null),
      run: async (value) => {
        const on = onOff(value, runSettings.stable.enable_ocr);
        // turned on only after the question, as the switch does
        if (on && !runSettings.stable.enable_ocr && !(await confirmCommand(readTextQuestion))) return { problem: 'text stays off' };
        updateStable({ enable_ocr: on });
        return on ? 'text will be read' : 'text will not be read';
      },
    },
    threshold: {
      current: () => String(effectiveStable.sensitivity),
      defaultValue: () => String(parameterDefaults.sensitivity),
      run: (value) => {
        const threshold = argNumber(value);
        updateStable({ sensitivity: threshold });
        return threshold !== null ? `pixel threshold ${threshold} × noise` : undefined;
      },
    },
    rate: {
      current: () => String(effectiveStable.sampleFps),
      defaultValue: () => String(parameterDefaults.sampleFps),
      run: (value) => {
        const fps = argNumber(value);
        updateStable({ sample_fps: fps });
        return fps !== null ? `analysis rate ${fps} fps` : undefined;
      },
    },
    areas: {
      run: () => {
        if (setupFolded) foldSetup(false);
        openAreasRef.current?.();
        window.setTimeout(() => {
          if (!jumpToAnchor('analysis-ignore-areas')) {
            jumpToAnchor('analysis-parameter-section');
          }
        }, 0);
      },
    },
    preset: {
      choices: () => [
        { value: 'project', note: 'save current parameters for this project' },
        { value: 'universal', note: 'save current parameters as universal defaults' },
        { value: 'copy', note: 'copy preset text to clipboard', suggest: false },
      ],
      run: async (value) => {
        if (value === 'copy') {
          if (!navigator.clipboard?.writeText) return { problem: 'clipboard is unavailable' };
          try {
            await navigator.clipboard.writeText(showPresetText);
            return 'copied preset text';
          } catch {
            return { problem: 'could not copy preset text' };
          }
        }
        if (value === 'universal') {
          onSaveUniversalPreset();
          return 'saved universal defaults';
        }
        onSaveProjectPreset();
        return 'saved project preset';
      },
    },
    loadpreset: {
      describe: (value) => (value.trim() ? 'apply preset text' : 'open load preset popover'),
      run: (value) => {
        const trimmed = value.trim();
        if (!trimmed) {
          if (setupFolded) foldSetup(false);
          setOpenPopover('load');
          window.setTimeout(() => jumpToAnchor('analysis-parameter-section'), 0);
          return undefined;
        }
        const error = applyPresetText(trimmed);
        if (error) return { problem: error };
        return 'applied preset text';
      },
    },
    defaults: {
      choices: () => [
        { value: 'project', note: "restore this project's defaults" },
        { value: 'universal', note: 'restore universal defaults' },
        { value: 'factory', note: "restore stepthrough's factory settings" },
      ],
      describe: (value) => (!value ? "reset parameters to this project's defaults" : null),
      run: async (value) => {
        if (value === 'factory') {
          const restored = await onRestoreFactorySettings();
          return restored ? 'restored factory settings' : undefined;
        }
        if (value === 'universal') {
          onResetToUniversalDefaults();
          return 'parameters back to the universal defaults';
        }
        onResetToProjectDefaults();
        return "parameters back to the project's defaults";
      },
    },
    hints: {
      current: () => (showHints ? 'on' : 'off'),
      run: (value) => {
        const next = onOff(value, showHints);
        if (next !== showHints) handleToggleHints();
        return `hints ${next ? 'on' : 'off'}`;
      },
    },
    // the video
    ...(previewOpen
      ? {
          play: {
            run: () => {
              void previewVideoRef.current?.play();
              return 'playing';
            },
          },
          pause: {
            run: () => {
              previewVideoRef.current?.pause();
              return 'paused';
            },
          },
          seek: {
            current: () => formatPlaybackTimestamp(previewPlaybackMs),
            run: (value) => {
              const ms = parseTime(value);
              if (ms === null) return { problem: 'a time, as 1:23 or 83.5' };
              const reached = seekPreviewTo(ms);
              return reached === undefined ? { problem: 'the video is still opening' } : `at ${formatPlaybackTimestamp(reached)}`;
            },
          },
          frame: {
            run: (value) => {
              const frames = parseFrames(value) ?? 1;
              const reached = seekPreviewTo(previewPlaybackMs + (frames * 1000) / 30);
              return reached === undefined ? undefined : `at ${formatPlaybackTimestamp(reached)}`;
            },
          },
          speed: {
            current: () => String(playbackRate),
            run: (value) => {
              setPlaybackRate(Number(value));
              return `playback speed ${value}×`;
            },
          },
          mark: { run: () => handleCreateManualCandidate() },
          player: {
            current: () => ({ sm: 'small', md: 'medium', lg: 'large' })[previewSizeKey],
            peek: (value) =>
              value === 'small' || value === 'medium' || value === 'large'
                ? peekValue(previewSizeKey, value === 'small' ? 'sm' : value === 'large' ? 'lg' : 'md', setPreviewSizeKey)
                : null,
            run: (value) => {
              setPreviewSizeKey(value === 'small' ? 'sm' : value === 'large' ? 'lg' : 'md');
              return `video size: ${value}`;
            },
          },
          closepreview: { run: () => onPreviewRecording(previewOpen.id) },
        }
      : {}),
    // the steps
    ...(reviewingSteps && selectedRun
      ? {
          step: {
            choices: () => {
              const shown = filteredCandidates;
              const at = shown.findIndex((step) => step.id === activeCandidate?.id);
              const nextStep = shown[at + 1];
              const prevStep = at < 0 ? shown[shown.length - 1] : shown[at - 1];
              const pendingStep = [...shown.slice(at + 1), ...shown.slice(0, at + 1)].find((step) => step.status === 'pending');
              return [
                { value: 'next', note: nextStep ? stepName(nextStep) : 'at the last shown step' },
                { value: 'previous', note: prevStep ? stepName(prevStep) : 'at the first shown step' },
                { value: 'prev', note: prevStep ? stepName(prevStep) : 'at the first shown step', suggest: false },
                { value: 'first', note: shown[0] ? stepName(shown[0]) : 'no steps shown' },
                { value: 'last', note: shown.length ? stepName(shown[shown.length - 1]) : 'no steps shown' },
                { value: 'pending', note: pendingStep ? stepName(pendingStep) : 'every step shown is decided' },
                { value: 'start', suggest: false },
              ];
            },
            describe: (value: string) => {
              const lower = value.trim().toLowerCase();
              if (lower === 'next' || lower === 'previous' || lower === 'prev' || lower === 'first' || lower === 'last') {
                const shown = filteredCandidates;
                if (!shown.length) return null;
                const at = shown.findIndex((step) => step.id === activeCandidate?.id);
                const index =
                  lower === 'first'
                    ? 0
                    : lower === 'last'
                      ? shown.length - 1
                      : lower === 'next'
                        ? at + 1
                        : at < 0
                          ? shown.length - 1
                          : at - 1;
                const target = shown[index];
                return target ? `${stepName(target)}, ${target.timestamp_tc}` : null;
              }
              if (lower === 'pending') {
                const shown = filteredCandidates;
                const at = shown.findIndex((step) => step.id === activeCandidate?.id);
                const next = [...shown.slice(at + 1), ...shown.slice(0, at + 1)].find((step) => step.status === 'pending');
                return next ? `${stepName(next)}, ${next.timestamp_tc}` : null;
              }
              const found = commandSteps(value, true, true);
              return 'steps' in found ? `${found.description ?? stepName(found.steps[0])}, ${found.steps[0].timestamp_tc}` : null;
            },
            preview: (value: string) => {
              const lower = value.trim().toLowerCase();
              if (!lower) return null;
              if (lower === 'next' || lower === 'previous' || lower === 'prev' || lower === 'first' || lower === 'last') {
                const target = visibleStepAt(lower === 'prev' ? 'previous' : lower);
                return target ? previewCommandSteps([target]) : null;
              }
              if (lower === 'pending') {
                const target = nextPendingCandidate();
                return target ? previewCommandSteps([target]) : null;
              }
              const found = commandSteps(value, true, true);
              return 'steps' in found ? previewCommandSteps(found.steps, found.steps.length > 1 ? found.description : undefined) : null;
            },
            check: (value: string) => {
              const lower = value.trim().toLowerCase();
              if (lower === 'next' || lower === 'previous' || lower === 'prev' || lower === 'first' || lower === 'last') {
                if (!filteredCandidates.length) return 'no steps are visible';
                const at = filteredCandidates.findIndex((step) => step.id === activeCandidate?.id);
                if (lower === 'next' && at >= filteredCandidates.length - 1) return 'this is the last visible step';
                if ((lower === 'previous' || lower === 'prev') && at === 0) return 'this is the first visible step';
                return null;
              }
              if (lower === 'pending') {
                return filteredCandidates.some((step) => step.status === 'pending') ? null : 'every step shown is decided';
              }
              const found = commandSteps(value, true, true);
              return 'problem' in found ? found.problem : null;
            },
            run: (value: string) => {
              const lower = value.trim().toLowerCase();
              if (lower === 'next') return moveToVisibleStep('next');
              if (lower === 'previous' || lower === 'prev') return moveToVisibleStep('previous');
              if (lower === 'first') return moveToVisibleStep('first');
              if (lower === 'last') return moveToVisibleStep('last');
              if (lower === 'pending') return jumpToNextPending();
              const found = commandSteps(value, true, true);
              if ('problem' in found) return found;
              activateCandidate(found.steps[0].id, { reveal: true });
              return found.description ?? stepName(found.steps[0]);
            },
          },
          nextstep: {
            preview: () => {
              const target = visibleStepAt('next');
              return target ? previewCommandSteps([target]) : null;
            },
            run: () => moveToVisibleStep('next'),
          },
          prevstep: {
            preview: () => {
              const target = visibleStepAt('previous');
              return target ? previewCommandSteps([target]) : null;
            },
            run: () => moveToVisibleStep('previous'),
          },
          pending: {
            preview: () => {
              const target = nextPendingCandidate();
              return target ? previewCommandSteps([target]) : null;
            },
            run: () => jumpToNextPending(),
          },
          accept: decisionHandler('accepted'),
          reject: decisionHandler('rejected'),
          reset: decisionHandler('pending'),
          select: {
            choices: () => {
              const shown = filteredCandidates;
              const pendingCount = shown.filter((step) => step.status === 'pending').length;
              const acceptedCount = shown.filter((step) => step.status === 'accepted').length;
              const rejectedCount = shown.filter((step) => step.status === 'rejected').length;
              const selectedCount = selectedShownCandidateIds.length;
              return [
                { value: 'all', note: shown.length ? `${shown.length} shown steps` : 'none shown' },
                { value: 'none', note: selectedCount ? `clear ${selectedCount} selected` : 'nothing selected' },
                { value: 'invert', note: shown.length ? `select ${shown.length - selectedCount} of ${shown.length}` : 'none shown' },
                { value: 'pending', note: pendingCount ? `${pendingCount} undecided shown` : 'none undecided shown' },
                { value: 'accepted', note: acceptedCount ? `${acceptedCount} accepted shown` : 'none accepted shown' },
                { value: 'rejected', note: rejectedCount ? `${rejectedCount} rejected shown` : 'none rejected shown' },
                { value: 'shown', note: `${shown.length} shown steps`, suggest: false },
                { value: 'visible', note: `${shown.length} shown steps`, suggest: false },
              ];
            },
            check: (arg: string) => {
              const lower = arg.trim().toLowerCase();
              if (!lower || ['all', 'none', 'invert', 'pending', 'accepted', 'rejected', 'shown', 'visible'].includes(lower)) return null;
              const found = commandSteps(arg);
              return 'problem' in found ? found.problem : null;
            },
            describe: (arg: string) => {
              const lower = arg.trim().toLowerCase();
              if (!lower) return activeCandidate ? `toggle ${stepName(activeCandidate)}` : null;
              if (lower === 'all' || lower === 'shown' || lower === 'visible') return `all ${pluralSteps(filteredCandidates.length, 'shown')}`;
              if (lower === 'none') return selectedShownCandidateIds.length ? `clear ${pluralSteps(selectedShownCandidateIds.length, 'selected')}` : 'nothing selected';
              if (lower === 'invert') return `select ${pluralSteps(filteredCandidates.length - selectedShownCandidateIds.length)}`;
              if (lower === 'pending' || lower === 'accepted' || lower === 'rejected') {
                const count = filteredCandidates.filter((step) => step.status === lower).length;
                const label = lower === 'pending' ? 'undecided' : lower;
                return `${pluralSteps(count, label)} shown`;
              }
              const found = commandSteps(arg);
              return 'problem' in found ? null : stepsLabel(found.steps, arg, null, found.description);
            },
            preview: (arg: string) => {
              const lower = arg.trim().toLowerCase();
              if (!lower) return activeCandidate ? previewCommandSteps([activeCandidate]) : null;
              if (lower === 'all' || lower === 'shown' || lower === 'visible') {
                return previewCommandSteps(filteredCandidates, `all ${pluralSteps(filteredCandidates.length, 'shown')}`);
              }
              if (lower === 'none') return null;
              if (lower === 'invert') {
                const inverted = new Set(invertSelection(selectedCandidateIds, shownCandidateIds));
                const list = filteredCandidates.filter((step) => inverted.has(step.id));
                return previewCommandSteps(list, pluralSteps(list.length));
              }
              if (lower === 'pending' || lower === 'accepted' || lower === 'rejected') {
                const list = filteredCandidates.filter((step) => step.status === lower);
                return previewCommandSteps(list, pluralSteps(list.length, lower === 'pending' ? 'undecided' : lower));
              }
              const found = commandSteps(arg);
              return 'problem' in found ? null : previewCommandSteps(found.steps, found.steps.length > 1 ? found.description : undefined);
            },
            run: (arg: string) => {
              const lower = arg.trim().toLowerCase();
              if (!lower) {
                return withActive((step) => {
                  const wasSelected = selectedCandidateIds.includes(step.id);
                  toggleCandidateSelection(step.id);
                  return `${wasSelected ? 'deselected' : 'selected'} ${stepName(step)}`;
                });
              }
              if (lower === 'all' || lower === 'shown' || lower === 'visible') {
                setSelectedCandidateIds(shownCandidateIds);
                return shownCandidateIds.length ? `selected ${pluralSteps(shownCandidateIds.length, 'shown')}` : 'no steps are shown';
              }
              if (lower === 'none') {
                setSelectedCandidateIds([]);
                return 'cleared selection';
              }
              if (lower === 'invert') {
                const inverted = invertSelection(selectedCandidateIds, shownCandidateIds);
                setSelectedCandidateIds(inverted);
                return `selected ${pluralSteps(inverted.length)}`;
              }
              if (lower === 'pending' || lower === 'accepted' || lower === 'rejected') {
                const ids = filteredCandidates.filter((step) => step.status === lower).map((step) => step.id);
                setSelectedCandidateIds(ids);
                const label = lower === 'pending' ? 'undecided' : lower;
                return ids.length ? `selected ${pluralSteps(ids.length, label)}` : `no ${label} steps are shown`;
              }
              const found = commandSteps(arg);
              if ('problem' in found) return found;
              const visible = keepShown(found.steps.map((step) => step.id), shownCandidateIds);
              if (visible.length !== found.steps.length) return { problem: 'some of those steps are hidden by the current filters' };
              setSelectedCandidateIds(visible);
              return `selected ${stepsLabel(found.steps, arg)}`;
            },
          },
          filter: {
            current: () => activeCandidateFilter,
            peek: (value: string) =>
              candidateFilters.includes(value as CandidateFilter)
                ? peekValue(activeCandidateFilter, value as CandidateFilter, setActiveCandidateFilter)
                : null,
            run: (value: string) => {
              handleFilterSteps(value as CandidateFilter);
              return `showing ${value === 'pending' ? 'undecided' : value} steps`;
            },
          },
          view: {
            current: () => stepLayout.view,
            peek: (value: string) =>
              value === 'grid' || value === 'list' || value === 'gallery' ? peekLayout('view', value) : null,
            run: (value: string) => {
              setStepLayout((current) => ({ ...current, view: value as StepLayout['view'] }));
              return `step layout: ${value}`;
            },
          },
          size: {
            current: () => (stepLayout.size === null ? 'fit' : String(stepLayout.size)),
            defaultValue: () => 'fit',
            peek: (value: string) => {
              if (!value.trim()) return null;
              const next = argNumber(value);
              if (next !== null && (!Number.isFinite(next) || next < STEP_SIZE_MIN || next > STEP_SIZE_MAX)) return null;
              return peekLayout('size', next);
            },
            run: (value: string) => {
              const size = argNumber(value);
              setStepLayout((current) => ({ ...current, size }));
              return size === null ? 'step size: fit' : `step size: ${size} px`;
            },
          },
          find: {
            check: () => (selectedRun.summary.text.read + selectedRun.summary.text.earlier === 0 ? 'the text of this run has not been read: /read text' : null),
            current: () => textQuery || null,
            run: (value: string) => {
              changeTextQuery(value);
              return value.trim() ? `searching text: ${value.trim()}` : 'cleared text search';
            },
          },
          title: {
            current: () => activeCandidate?.title || null,
            preview: () => (activeCandidate ? previewCommandSteps([activeCandidate]) : null),
            run: (value: string) =>
              withActive((step) => {
                onUpdateCandidate(step.id, { title: value.trim(), previous_title: step.title ?? '' });
                return `titled ${stepName(step)}`;
              }),
          },
          note: {
            current: () => activeCandidate?.notes || null,
            preview: () => (activeCandidate ? previewCommandSteps([activeCandidate]) : null),
            run: (value: string) =>
              withActive((step) => {
                onUpdateCandidate(step.id, { notes: value.trim(), previous_notes: step.notes ?? '' });
                return `annotated ${stepName(step)}`;
              }),
          },
          ...(() => {
            const byId = new Map(selectedRun.candidates.map((step) => [step.id, step]));
            const selected = selectedShownCandidateIds
              .map((id) => byId.get(id))
              .filter((step): step is CandidateFrame => Boolean(step));
            const tagCtx = {
              scheme: coding.scheme,
              selected,
              active: activeCandidate,
              stepName,
              preview: previewCommandSteps,
              tagSteps: coding.tagSteps,
              openTagPopover: (candidateIds: string[]) => {
                const anchorId = activeCandidate?.id ?? candidateIds[0];
                coding.openTagPopover(candidateIds, anchorId ? stepAnchorElement(anchorId, true) : null);
              },
            };
            return {
              tag: buildTagCommandHandler('add', tagCtx),
              untag: buildTagCommandHandler('remove', tagCtx),
              scores: {
                check: () => (activeCandidate ? null : 'no step is active'),
                describe: () => (activeCandidate ? `details of ${stepName(activeCandidate)}` : null),
                preview: () => (activeCandidate ? previewCommandSteps([activeCandidate]) : null),
                run: () =>
                  withActive((step) => {
                    openScoresPopover(step.id, stepAnchorElement(step.id));
                  }),
              },
            };
          })(),
          popup: {
            current: () => (activeCandidate && isPopupStep(activeCandidate) ? 'on' : 'off'),
            preview: () => {
              const byId = new Map(selectedRun.candidates.map((step) => [step.id, step]));
              const selected = selectedShownCandidateIds.map((id) => byId.get(id)).filter((step): step is CandidateFrame => Boolean(step));
              if (selected.length > 1) return previewCommandSteps(selected, `${selected.length} selected steps`);
              return activeCandidate ? previewCommandSteps([activeCandidate]) : null;
            },
            run: (value: string) => {
              const byId = new Map(selectedRun.candidates.map((step) => [step.id, step]));
              const selected = selectedShownCandidateIds.map((id) => byId.get(id)).filter((step): step is CandidateFrame => Boolean(step));
              if (selected.length > 1) {
                const allPopup = selected.every(isPopupStep);
                const on = onOff(value, allPopup);
                const changes = selected
                  .filter((step) => isPopupStep(step) !== on)
                  .map((step): [string, CandidateChanges] => [step.id, popupChange(step, on)]);
                if (!changes.length) return `all ${pluralSteps(selected.length, 'selected')} already ${on ? 'pop-ups' : 'not pop-ups'}`;
                void handleUpdateSelectedCandidates(changes);
                return `${on ? 'marked' : 'unmarked'} ${pluralSteps(changes.length)} ${on ? 'as pop-ups' : 'as not pop-ups'}`;
              }
              return withActive((step) => {
                const on = onOff(value, isPopupStep(step));
                onUpdateCandidate(step.id, popupChange(step, on));
                return `${stepName(step)} is ${on ? '' : 'not '}a pop-up`;
              });
            },
          },
          same: {
            choices: () => [
              { value: 'auto', note: 'automatic stacking' },
              { value: 'automatic', note: 'automatic stacking', suggest: false },
            ],
            check: (value: string) => {
              const lower = value.trim().toLowerCase();
              if (!activeCandidate) return 'no step is active';
              if (lower === 'auto' || lower === 'automatic') return null;
              const found = commandSteps(value, true);
              if ('problem' in found) return found.problem;
              const target = found.steps[0];
              return target.detector_index < activeCandidate.detector_index && target.status !== 'rejected'
                ? null
                : 'choose an earlier step that is not rejected';
            },
            describe: (value: string) => {
              if (!activeCandidate) return null;
              const lower = value.trim().toLowerCase();
              if (lower === 'auto' || lower === 'automatic') return `${stepName(activeCandidate)}: automatic stacking`;
              const found = commandSteps(value, true);
              return 'steps' in found ? `${stepName(activeCandidate)} shows the screen of ${stepName(found.steps[0])}` : null;
            },
            preview: (value: string) => {
              if (!activeCandidate) return null;
              const lower = value.trim().toLowerCase();
              if (!lower || lower === 'auto' || lower === 'automatic') return previewCommandSteps([activeCandidate]);
              const found = commandSteps(value, true);
              return 'steps' in found
                ? previewCommandSteps([activeCandidate, found.steps[0]], `stack ${stepName(activeCandidate)} with ${stepName(found.steps[0])}`)
                : null;
            },
            run: (value: string) =>
              withActive((step) => {
                const lower = value.trim().toLowerCase();
                if (lower === 'auto' || lower === 'automatic') {
                  onUpdateCandidate(step.id, { screen_link: 'auto' });
                  return `${stepName(step)} stacking set to automatic`;
                }
                const found = commandSteps(value, true);
                if ('steps' in found) {
                  onUpdateCandidate(step.id, { screen_link: found.steps[0].id });
                  return `${stepName(step)} stacked with ${stepName(found.steps[0])}`;
                }
              }),
          },
          newscreen: {
            choices: () => [
              { value: 'all', suggest: false },
              { value: 'visits', suggest: false },
            ],
            check: (value: string) => {
              if (value.trim()) return 'that works in the pathway';
              return activeCandidate ? null : 'no step is active';
            },
            describe: (value: string) => (!value.trim() && activeCandidate ? `${stepName(activeCandidate)} as a screen of its own` : null),
            preview: (value: string) => (!value.trim() && activeCandidate ? previewCommandSteps([activeCandidate]) : null),
            run: () =>
              withActive((step) => {
                onUpdateCandidate(step.id, { screen_link: 'new' });
                return `${stepName(step)} is a new screen`;
              }),
          },
          playfrom: {
            check: (value: string) => {
              const found = resolvePlayFromStep(value);
              return 'problem' in found ? found.problem : null;
            },
            describe: (value: string) => {
              const found = resolvePlayFromStep(value);
              return 'problem' in found ? null : `play from ${stepName(found)}, ${found.timestamp_tc}`;
            },
            preview: (value: string) => {
              const found = resolvePlayFromStep(value);
              return 'problem' in found ? null : previewCommandSteps([found]);
            },
            run: (value: string) => {
              const found = resolvePlayFromStep(value);
              if ('problem' in found) return found;
              handlePlayFromHere(found);
              return `playing from ${stepName(found)}`;
            },
          },
          readtext: {
            check: () => {
              if (!ocrAvailable) return ocrStatusMessage ?? 'text cannot be read here';
              if (textPending) return 'the text request is in progress';
              return textNotice?.action?.does === 'read' ? null : textNotice?.label || 'the text of this run is already read';
            },
            run: async () => {
              if (!(await confirmCommand(readTextQuestion))) return { problem: 'the text is not read' };
              onReadText(selectedRun.summary.id);
              return 'reading the text';
            },
          },
          pathway: { run: () => switchToMode('pathway') },
          showpathway: activeCandidate?.status === 'accepted'
            ? {
                describe: () => `show ${stepName(activeCandidate)} in the pathway`,
                preview: () => previewCommandSteps([activeCandidate]),
                run: () => {
                  handleShowInPathway(activeCandidate.id, 'step');
                  return `showing ${stepName(activeCandidate)} in the pathway`;
                },
              }
            : undefined,
          showlabel: legendLabels.length
            ? {
                choices: () => {
                  const hiddenLegendCount = legendLabels.filter((entry) => hiddenSegmentTypes.has(entry.type)).length;
                  return [
                    ...legendLabels.map(({ type, label }) =>
                      hiddenSegmentTypes.has(type)
                        ? { value: label, note: 'hidden' }
                        : { value: label, note: 'already shown', suggest: false },
                    ),
                    hiddenLegendCount > 0 || hiddenSegmentTypes.size > 0
                      ? { value: 'all', note: `show all ${hiddenLegendCount || hiddenSegmentTypes.size} hidden` }
                      : { value: 'all', note: 'no labels are hidden', suggest: false },
                    ...absentLabelChoices(),
                  ];
                },
                check: (value: string) => {
                  if (value.trim().toLowerCase() === 'all') return hiddenSegmentTypes.size > 0 ? null : 'no labels are hidden';
                  const entry = legendLabel(value);
                  if (!entry) return `this run has no ${value} label`;
                  return hiddenSegmentTypes.has(entry.type) ? null : `${entry.label} is already shown`;
                },
                run: (value: string) => {
                  if (value.trim().toLowerCase() === 'all') {
                    showAllLabels();
                    return 'showing all labels';
                  }
                  const entry = legendLabel(value);
                  if (!entry) return;
                  setSegmentTypeHidden(entry.type, false);
                  return `showing ${entry.label}`;
                },
              }
            : undefined,
          hidelabel: legendLabels.length
            ? {
                choices: () => [
                  ...legendLabels.map(({ type, label }) =>
                    hiddenSegmentTypes.has(type)
                      ? { value: label, note: 'already hidden', suggest: false }
                      : { value: label },
                  ),
                  ...absentLabelChoices(),
                ],
                check: (value: string) => {
                  const entry = legendLabel(value);
                  if (!entry) return `this run has no ${value} label`;
                  return hiddenSegmentTypes.has(entry.type) ? `${entry.label} is already hidden` : null;
                },
                run: (value: string) => {
                  const entry = legendLabel(value);
                  if (!entry) return;
                  setSegmentTypeHidden(entry.type, true);
                  return `hiding ${entry.label}`;
                },
              }
            : undefined,
        }
      : {}),
    ...(showPathway && !comparison && !selectedRunStale ? { steps: { run: () => switchToMode('steps') } } : {}),
  };
  useCommands(commandHandlers);

  return (
    <div className="entry-screen analysis-screen has-menubar">
      <AppMenuBar
        center={
          activeProject ? (
            <EditableName
              buttonClassName="entry-rename-button"
              containerClassName="app-menubar-project"
              onSave={(nextValue, previousValue) => onRenameProject(activeProject.id, nextValue, previousValue)}
              renameLabel={`rename project ${activeProject.name}`}
              textClassName="app-menubar-project-text"
              value={activeProject.name}
            />
          ) : null
        }
        left={
          <StageNavigator
            activeStage="analysis"
            analysisMenuExtras={{
              reviewMode,
              canSwitchReviewMode: Boolean(canReviewCandidates && isCompletedReview && !selectedRunStale && !comparison),
              onSetReviewMode: switchToMode,
              canCompareRuns: recordingRuns.filter((item) => item.run.status === 'completed').length >= 2,
              onCompareRuns: () => {
                if (recordingRuns[0]) handleCompareRuns(recordingRuns[0].recording.id);
              },
              canExportAll: Boolean(canExportAll && !selectedRunStale && !comparison),
              canExportAccepted: Boolean(canExportAccepted),
              exportPending: exportRunPending || bulkExportPending,
              hasDimensions: coding.hasDimensions,
              onExportRun: (mode) => {
                void handleSelectedRunExport(mode);
              },
              onDownloadCodebook: () => {
                void onDownloadCodebook();
              },
              onDownloadPathwayTables: () => {
                if (selectedRun && canExportAccepted) void onDownloadPathwayTables(selectedRun.summary.id, 'accepted');
              },
              onChooseExport: openExportMenuForOpenRun,
              canDownloadPathway: Boolean(showPathway && !selectedRunStale && !comparison && pathway && pathway.screens.length > 0),
              onDownloadPathway: (format) => {
                pathwayDownloadRef.current?.(format);
              },
            }}
            onNavigate={onNavigateStage}
          />
        }
        right={
          <>
            {liveMessage ? (
              <span aria-live="polite" className="analysis-live-status" role="status" title={liveMessage}>
                {liveMessage}
              </span>
            ) : null}
            {setupFoldable || setupFolded ? (
              <LayoutSwitch
                controlsId="analysis-setup"
                mode={setupFolded ? 'review' : 'workspace'}
                onChange={(next) => foldSetup(next === 'review')}
              />
            ) : null}
          </>
        }
      />
      <div className="analysis-stage-shell">

        {(healthMessage || ocrProblem || appError || settingsFeedback || analysisActionMessage) && (
          <div aria-atomic="true" aria-live="polite" className="analysis-notices" role="status">
            {healthMessage && <p className="entry-notice warning">{healthMessage}</p>}
            {ocrProblem && <p className="entry-notice warning">{ocrProblem}</p>}
            {appError && <p className="entry-notice error">{appError}</p>}
            {settingsFeedback && <p className="entry-notice">{settingsFeedback}</p>}
            {analysisActionMessage && <p className="entry-notice">{analysisActionMessage}</p>}
          </div>
        )}

        <div className={`analysis-setup ${setupFolded ? 'is-folded' : ''}`} id="analysis-setup" ref={setupRef}>
        {/* Selecting tasks needs a wider toolbar: the tasks column then takes more room and the others give way. */}
        <div className={`analysis-grid ${taskSelectMode ? 'tasks-widened' : ''}`} inert={setupFolded}>
          <AnalysisVideosPanel
            onDeleteRecording={onDeleteRecording}
            onCancelUpload={onCancelUpload}
            onFilesDropped={onDropFiles}
            onPreviewRecording={onPreviewRecording}
            onRenameRecording={onRenameRecording}
            onRequestRename={handleRequestVideoRename}
            onSelectRecording={onSelectRecording}
            previewRecording={previewRecording}
            projectId={activeProject?.id ?? null}
            recordings={recordings}
            recordingsLoading={recordingsLoading}
            selectedRecordingId={selectedRecordingId}
            uploads={uploads}
            videoRenameRequest={videoRenameRequest}
          />

          <IgnoreAreasOpenRefContext.Provider value={openAreasRef}>
            <AnalysisParametersPanel
              analysisMetadata={analysisMetadata}
              bindHint={bindHint}
              closePopover={closePopover}
              createRunPending={createRunPending}
              healthWarning={healthWarning}
              hintCardPosition={hintCardPosition}
              hintText={hintText}
              onApplyImportedPreset={handleApplyImportedPreset}
              onCopyPresetText={() => {
                void handleCopyPresetText();
              }}
              onResetToProjectDefaults={onResetToProjectDefaults}
              onResetToUniversalDefaults={onResetToUniversalDefaults}
              onRestoreFactorySettings={onRestoreFactorySettings}
              onSaveProjectPreset={onSaveProjectPreset}
              onSaveUniversalPreset={onSaveUniversalPreset}
              onStartRun={onStartRun}
              onToggleHints={handleToggleHints}
              openPopover={openPopover}
              ocrAvailable={ocrAvailable}
              ocrStatusMessage={ocrStatusMessage}
              parameterColumnRef={parameterColumnRef}
              presetCopyFeedback={presetCopyFeedback}
              presetImportDraft={presetImportDraft}
              presetImportError={presetImportError}
              presetMenuRef={presetMenuRef}
              projectDefaultSettings={projectDefaultSettings}
              resetMenuRef={resetMenuRef}
              runSettings={runSettings}
              selectedRecordingId={selectedRecordingId}
              selectedRecordingSummary={selectedRecordingSummary}
              setPresetImportDraftChange={handlePresetImportDraftChange}
              setRunSettings={setRunSettings}
              showHints={showHints}
              showLowCandidateHint={showLowCandidateHint}
              showPresetText={showPresetText}
              togglePopover={togglePopover}
            />
          </IgnoreAreasOpenRefContext.Provider>

          <AnalysisTasksPanel
            {...taskActions}
            analysisTaskItems={analysisTaskItems}
            loading={tasksLoading}
            busyRunIds={runsBusyElsewhere}
            analysisMetadata={analysisMetadata}
            bulkDeletePending={bulkDeletePending}
            bulkExportPending={bulkExportPending}
            duplicateRunPending={duplicateRunPending}
            exportRunPending={exportRunPending}
            expandedTaskRunId={expandedTaskRunId}
            videoListFocus={videoListFocus}
            groupedTaskItems={groupedTaskItems}
            hasDimensions={coding.hasDimensions}
            projectDefaultSettings={projectDefaultSettings}
            runNumberById={runNumberById}
            selectedRunId={selectedRunId}
            selectedRunSummary={selectedRun?.summary ?? null}
            selectedTaskRunIds={selectedTaskRunIds}
            taskClockMs={taskClockMs}
            taskFilter={taskFilter}
            taskSelectMode={taskSelectMode}
          />
        </div>
        </div>

        {previewVideoUrl && (
          <div className="analysis-preview-wrap" data-bg={previewBg}>
            <div className="analysis-preview-close-rail">
              <button
                aria-label="close preview"
                className="preview-control-btn analysis-preview-close"
                onClick={() => {
                  if (previewRecording) onPreviewRecording(previewRecording.id);
                }}
                title="close preview"
                type="button"
              >
                <svg aria-hidden="true" fill="none" height="14" stroke="currentColor" strokeLinecap="round" strokeWidth="1.6" viewBox="0 0 14 14" width="14">
                  <path d="M3.5 3.5l7 7M10.5 3.5l-7 7" />
                </svg>
              </button>
            </div>
            <section className="analysis-panel analysis-preview-panel" data-size={previewSizeKey} id="analysis-video-preview" tabIndex={-1}>
                  <span className="analysis-preview-filename">{previewRecording?.filename}</span>
                  <video
                    className="analysis-preview-video"
                    onLoadedMetadata={(event) => setPreviewPlaybackMs(event.currentTarget.currentTime * 1000)}
                    onPause={() => setIsPreviewPlaying(false)}
                    onPlay={() => setIsPreviewPlaying(true)}
                    onSeeked={(event) => setPreviewPlaybackMs(event.currentTarget.currentTime * 1000)}
                    onTimeUpdate={(event) => setPreviewPlaybackMs(event.currentTarget.currentTime * 1000)}
                    playsInline
                    ref={previewVideoRef}
                    src={previewVideoUrl}
                  />
                  {scrubDurationMs > 0 ? (
                    <div
                      className="preview-scrubber"
                      onPointerDown={(event) => {
                        if (event.button !== 0) return;
                        event.currentTarget.setPointerCapture(event.pointerId);
                        const rect = event.currentTarget.getBoundingClientRect();
                        seekPreviewTo(Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) * scrubDurationMs);
                      }}
                      onPointerMove={(event) => {
                        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
                        const rect = event.currentTarget.getBoundingClientRect();
                        seekPreviewTo(Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) * scrubDurationMs);
                      }}
                    >
                      <div className="preview-scrubber-track">
                        <div
                          className="preview-scrubber-progress"
                          style={{ width: `${Math.min(100, Math.max(0, (previewPlaybackMs / scrubDurationMs) * 100))}%` }}
                        />
                        {previewTimelineSegments
                          .filter((segment) => !hiddenSegmentTypes.has(segment.type))
                          .map((segment) => (
                          <span
                            aria-hidden="true"
                            className={`preview-scrubber-segment timeline-segment timeline-segment--${segment.type}`}
                            data-kind={segment.kind}
                            key={segment.key}
                            style={{
                              left: `${segment.startPct}%`,
                              width: `${segment.endPct - segment.startPct}%`,
                              opacity: hoveredLegendType && hoveredLegendType !== segment.type ? 0.1 : 1,
                              transition: 'opacity 150ms ease',
                            }}
                          />
                        ))}
                        {previewMatchesSelectedRun &&
                          timelineCandidates.map((candidate) => (
                            <span
                              className={`preview-scrubber-pin ${candidate.status}`}
                              key={candidate.id}
                              style={{ left: `${Math.min(100, Math.max(0, (candidate.timestamp_ms / scrubDurationMs) * 100))}%` }}
                            />
                          ))}
                        {queuedManualMarkItems.map((item) => (
                          <span
                            className="preview-scrubber-pin pending manual"
                            key={item.id}
                            style={{ left: `${Math.min(100, Math.max(0, (item.timestampMs / scrubDurationMs) * 100))}%` }}
                          />
                        ))}
                        <div
                          className="preview-scrubber-playhead"
                          style={{ left: `${Math.min(100, Math.max(0, (previewPlaybackMs / scrubDurationMs) * 100))}%` }}
                        />
                      </div>
                    </div>
                  ) : null}
                  <div className="preview-transport">
                    <div className="preview-transport-controls">
                      <button
                        className="preview-control-btn"
                        disabled={!previewMatchesSelectedRun || timelineCandidates.length === 0}
                        onClick={() => handlePreviewJumpToPin('prev')}
                        title="jump to the previous step"
                        type="button"
                      >
                        <svg aria-hidden="true" fill="none" height="16" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7" viewBox="0 0 16 16" width="16">
                          <path d="M3.5 3.5v9" />
                          <path d="M4.5 8 11.5 3.8v8.4z" fill="currentColor" stroke="none" />
                        </svg>
                      </button>
                      <button
                        className="preview-control-btn"
                        onClick={() => handlePreviewStepFrame(-1)}
                        title="step back one frame (,)"
                        type="button"
                      >
                        <svg aria-hidden="true" fill="none" height="16" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" viewBox="0 0 16 16" width="16">
                          <path d="M9.5 5 6 8l3.5 3" />
                        </svg>
                      </button>
                      <button
                        className="preview-control-btn preview-control-btn--play"
                        onClick={handlePreviewPlayPause}
                        title={isPreviewPlaying ? 'pause (space)' : 'play (space)'}
                        type="button"
                      >
                        {isPreviewPlaying ? (
                          <svg aria-hidden="true" height="16" stroke="currentColor" strokeLinecap="round" strokeWidth="2.2" viewBox="0 0 16 16" width="16">
                            <path d="M5.5 3.5v9M10.5 3.5v9" />
                          </svg>
                        ) : (
                          <svg aria-hidden="true" fill="currentColor" height="16" viewBox="0 0 16 16" width="16">
                            <path d="M5 3.5 13 8l-8 4.5z" />
                          </svg>
                        )}
                      </button>
                      <button
                        className="preview-control-btn"
                        onClick={() => handlePreviewStepFrame(1)}
                        title="step forward one frame (.)"
                        type="button"
                      >
                        <svg aria-hidden="true" fill="none" height="16" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" viewBox="0 0 16 16" width="16">
                          <path d="M6.5 5 10 8l-3.5 3" />
                        </svg>
                      </button>
                      <button
                        className="preview-control-btn"
                        disabled={!previewMatchesSelectedRun || timelineCandidates.length === 0}
                        onClick={() => handlePreviewJumpToPin('next')}
                        title="jump to the next step"
                        type="button"
                      >
                        <svg aria-hidden="true" fill="none" height="16" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7" viewBox="0 0 16 16" width="16">
                          <path d="M12.5 3.5v9" />
                          <path d="M11.5 8 4.5 3.8v8.4z" fill="currentColor" stroke="none" />
                        </svg>
                      </button>
                    </div>
                    <span className="preview-timecode">{formatPlaybackTimestamp(previewPlaybackMs)}</span>
                    <div className="preview-transport-right">
                      <button
                        className="preview-control-btn preview-rate-btn"
                        onClick={handleCyclePlaybackRate}
                        title="playback speed"
                        type="button"
                      >
                        {playbackRate === 1 ? '1×' : `${playbackRate}×`}
                      </button>
                      <button
                        className="preview-control-btn preview-bg-btn"
                        onClick={() => setPreviewBg(previewBg === 'dark' ? 'light' : 'dark')}
                        title={previewBg === 'dark' ? 'switch to light background' : 'switch to dark background'}
                        type="button"
                      >
                        {previewBg === 'dark' ? (
                          <svg aria-hidden="true" fill="currentColor" height="14" viewBox="0 0 14 14" width="14">
                            <circle cx="7" cy="7" r="2.5" />
                            <path d="M7 1.5v1M7 11.5v1M1.5 7h1M11.5 7h1M3.4 3.4l.7.7M9.9 9.9l.7.7M9.9 4.1l-.7.7M4.4 9.6l-.7.7" stroke="currentColor" strokeLinecap="round" strokeWidth="1.25" fill="none"/>
                          </svg>
                        ) : (
                          <svg aria-hidden="true" fill="currentColor" height="14" viewBox="0 0 14 14" width="14">
                            <path d="M7 2a5 5 0 1 0 5 5 5.006 5.006 0 0 0-5-5zm0 1a4 4 0 0 1 0 8V3z"/>
                          </svg>
                        )}
                      </button>
                      <div className="preview-size-group" role="group" aria-label="video size">
                        {(['sm', 'md', 'lg'] as const).map((size) => (
                          <button
                            aria-pressed={previewSizeKey === size}
                            className={`preview-control-btn preview-size-btn ${previewSizeKey === size ? 'active' : ''}`}
                            key={size}
                            onClick={() => setPreviewSizeKey(size)}
                            title={size === 'sm' ? 'small' : size === 'md' ? 'medium' : 'large'}
                            type="button"
                          >
                            <svg aria-hidden="true" fill="currentColor" height="14" viewBox="0 0 14 14" width="14">
                              {size === 'sm' && <rect height="6" rx="1" width="8" x="3" y="4" />}
                              {size === 'md' && <rect height="8" rx="1" width="10" x="2" y="3" />}
                              {size === 'lg' && <rect height="10" rx="1" width="12" x="1" y="2" />}
                            </svg>
                          </button>
                        ))}
                      </div>
                      <button
                        aria-busy={createManualCandidatePending || createManualRunPending || queuedManualMarkItems.length > 0}
                        className="preview-mark-btn"
                        onClick={(event) => {
                          if (event.detail !== 0) return;
                          handleCreateManualCandidate();
                        }}
                        onPointerDown={(event) => {
                          if (event.button !== 0) return;
                          event.preventDefault();
                          const timestampMs = getCurrentPreviewTimestampMs();
                          if (timestampMs !== null) handleCreateManualCandidate(timestampMs);
                        }}
                        title="mark the current frame as a new step (k)"
                        type="button"
                      >
                        {manualCapturePulseToken > 0 ? (
                          <span aria-hidden="true" className="preview-mark-pulse" key={manualCapturePulseToken} />
                        ) : null}
                        <svg aria-hidden="true" height="12" stroke="currentColor" strokeLinecap="round" strokeWidth="2" viewBox="0 0 16 16" width="12">
                          <path d="M8 2v12M2 8h12" />
                        </svg>
                        <span>mark</span>
                        <kbd>k</kbd>
                        {queuedManualMarkItems.length > 0 ? (
                          <span className="preview-mark-queue">{queuedManualMarkItems.length}</span>
                        ) : null}
                      </button>
                    </div>
                  </div>
            </section>
          </div>
        )}

        {comparison ? (
          (() => {
            const items = analysisTaskItems.filter((item) => item.recording.id === comparison.recordingId);
            const recording = items[0]?.recording;
            return recording ? (
              <RunComparison
                analysisMetadata={analysisMetadata}
                busyRunIds={runsBusyElsewhere}
                carryOverPending={carryOverPending}
                key={comparison.recordingId}
                leftRunId={comparison.left}
                onCarryOver={handleCarryOverComparison}
                onChangeRuns={(left, right) => setComparison({ ...comparison, left, right })}
                onClose={handleCloseComparison}
                onReview={leaveComparisonFor}
                recording={recording}
                rightRunId={comparison.right}
                runs={items.map((item) => item.run)}
              />
            ) : null;
          })()
        ) : selectedRun ? (
          <section
            aria-busy={selectedRunStale || undefined}
            className={`analysis-detail-section stack-gap ${selectedRunStale ? 'is-stale' : ''}`}
            id="analysis-run-detail"
            tabIndex={-1}
          >
            {/* One title row: the file name on the left, when it ran and its logs on the right. Its settings are in the
                tasks list (details), so they are not repeated here. */}
            <div className="analysis-detail-header">
              <div className="analysis-detail-copy">
                <div className="run-title-row">
                  <h2>{selectedRecordingSummary?.filename ?? selectedRun.summary.recording_id}</h2>
                </div>
              </div>
              <div className="analysis-detail-side">
                <p className="analysis-detail-meta">{formatRunTiming(selectedRun.summary)}</p>
                {selectedRun.summary.is_abortable ? (
                  <button
                    className="analysis-task-link danger"
                    disabled={abortRunPending}
                    onClick={() => onAbortRun(selectedRun.summary.id)}
                    type="button"
                  >
                    end
                  </button>
                ) : null}
              </div>
            </div>

            {selectedRunBusy.length ? (
              <div className="live-banner" role="status">
                <span className="live-banner-label">busy</span>
                <span>
                  another browser is {selectedRunBusy.map((entry) => entry.label).join(' and ')}. it updates here as soon as that
                  is done.
                </span>
              </div>
            ) : null}

            {!isCompletedReview ? (() => {
              const status = selectedRun.summary.status;
              const tone =
                status === 'failed'
                  ? 'failed'
                  : status === 'cancelled'
                    ? 'cancelled'
                    : status === 'queued'
                      ? 'queued'
                      : 'running';
              const statusLabel =
                status === 'cancelled' ? 'aborted' : status === 'awaiting_fallback' ? 'awaiting fallback' : status;
              const detailText = selectedRun.summary.message?.trim()
                ? selectedRun.summary.message.trim().toLocaleLowerCase()
                : formatPhase(selectedRun.summary.phase);
              const waitText = formatAnalysisWait(selectedRun.summary);
              const progressPct = Math.max(0, Math.min(100, Math.round(selectedRun.summary.progress * 100)));
              const indeterminate = tone === 'queued' && progressPct === 0;
              return (
                <div aria-live="polite" className={`analysis-run-status is-${tone}`} role="status">
                  <div className="analysis-run-status-head">
                    <div className="analysis-run-status-main">
                      <span className="analysis-run-status-label">{statusLabel}</span>
                      {detailText && detailText !== statusLabel ? (
                        <span className="analysis-run-status-message">{detailText}</span>
                      ) : null}
                    </div>
                    <div className="analysis-run-status-meta">
                      {waitText ? <span className="analysis-run-status-wait">{waitText}</span> : null}
                      {!indeterminate ? (
                        <span className="analysis-run-status-percent">{formatPercent(selectedRun.summary.progress)}</span>
                      ) : null}
                    </div>
                  </div>
                  <div
                    aria-label={`${statusLabel}, ${indeterminate ? 'waiting to start' : `${progressPct} percent`}`}
                    aria-valuemax={100}
                    aria-valuemin={0}
                    aria-valuenow={indeterminate ? undefined : progressPct}
                    className={`analysis-run-status-track ${indeterminate ? 'is-indeterminate' : ''}`}
                    role="progressbar"
                  >
                    <div
                      className="analysis-run-status-fill"
                      style={indeterminate ? undefined : { width: `${progressPct}%` }}
                    />
                  </div>
                </div>
              );
            })() : null}

            {canReviewCandidates && isCompletedReview ? (
              <div className="review-mode-bar" ref={reviewModeBarRef}>
                <div aria-label="what to review" className="review-mode-switch" role="tablist">
                  {(['steps', 'pathway'] as const).map((mode) => (
                    <button
                      aria-selected={reviewMode === mode}
                      className={`candidate-filter-tab ${reviewMode === mode ? 'active' : ''}`}
                      key={mode}
                      onClick={() => switchToMode(mode)}
                      role="tab"
                      title={
                        mode === 'steps'
                          ? 'review the steps: accept, reject, title and annotate them'
                          : 'the accepted steps as a chart of screens and the moves between them'
                      }
                      type="button"
                    >
                      {mode}
                    </button>
                  ))}
                </div>
                <RunTextControl
                  available={ocrAvailable}
                  onFocusChange={setTextWanted}
                  focused={textWanted}
                  found={shownFound ? { steps: foundCandidates.length, of: labelVisibleCandidates.length } : null}
                  onQueryChange={changeTextQuery}
                  onRead={() => onReadText(selectedRun.summary.id)}
                  onStop={() => onStopReadingText(selectedRun.summary.id)}
                  pending={textPending}
                  query={reviewMode === 'steps' ? textQuery : null}
                  text={selectedRun.summary.text}
                  total={selectedRun.candidates.length}
                />
                <div className="review-mode-side">
                  {/* Export sits right-aligned under the run finish time, reachable from both steps and pathway views. */}
                  <ExportMenu
                    key={selectedRun.summary.id}
                    canExportAccepted={canExportAccepted}
                    canExportAll={canExportAll}
                    exportNameDraft={exportNameDraft}
                    exportParts={exportParts}
                    exportRunPending={exportRunPending}
                    hasDimensions={coding.hasDimensions}
                    lastExportLabel={selectedRunExportLabel}
                    menuRef={exportMenuRef}
                    onChangeExportName={setExportNameDraft}
                    onChangeExportParts={onChangeExportParts}
                    onClose={closePopover}
                    onExport={(mode) => handleSelectedRunExport(mode, false)}
                    onToggle={() => togglePopover('export')}
                    open={openPopover === 'export'}
                    runText={selectedRun.summary.text}
                  />
                </div>
              </div>
            ) : null}

            {showPathway ? (
              <PathwayPanel
                busyExternal={bulkCandidatePending}
                commandsEnabled={!selectedRunStale}
                downloadHandlerRef={pathwayDownloadRef}
                focusRequest={pathwayFocus}
                onGoToSteps={handleShowInSteps}
                onOpenAbout={onOpenAbout}
                onPlayFromStep={handlePlayFromHere}
                onSetStatuses={(candidateIds, status) =>
                  onBulkUpdateCandidates(selectedRun.summary.id, selectedRun.summary.recording_id, candidateIds, status)
                }
                onUpdateCandidate={onUpdateCandidate}
                onViewChange={setPathwayView}
                pathway={pathway}
                pathwayError={pathwayQuery.isError}
                pathwayFetching={pathwayQuery.isFetching}
                pathwayPlaceholder={pathwayQuery.isPlaceholderData}
                projectName={activeProject?.name ?? ''}
                recording={selectedRecordingSummary}
                run={selectedRun}
                view={pathwayView}
              />
            ) : null}

            {canReviewCandidates && !showPathway ? (
              <StepNumbersProvider
                numbers={stepNumbers}
                onShowInPathway={stepPathwayActions.showInPathway}
                screens={screenByCandidateId}
              >
                <TextHitsProvider value={reviewMode === 'steps' ? textFound : null}>
                {selectedRun.accepted_steps.length > 0 && (
                  <div
                    className={`accepted-strip-shell ${stepLayout.hideAccepted ? 'collapsed' : ''}`}
                    id="analysis-accepted-steps"
                  >
                    <button
                      aria-controls="analysis-accepted-strip"
                      aria-expanded={!stepLayout.hideAccepted}
                      className="accepted-strip-toggle"
                      onClick={() => setStepLayout((current) => ({ ...current, hideAccepted: !current.hideAccepted }))}
                      title={stepLayout.hideAccepted ? 'show the accepted steps' : 'hide the accepted steps'}
                      type="button"
                    >
                      <span aria-hidden="true" className="analysis-task-group-chevron" />
                      <span className="accepted-strip-title">accepted steps</span>
                      <small>{selectedRun.accepted_steps.length}</small>
                    </button>
                    <div
                      className={`accepted-strip ${acceptedStripPanning ? 'is-panning' : ''}`}
                      hidden={stepLayout.hideAccepted}
                      id="analysis-accepted-strip"
                      onPointerDown={(event) => {
                        if (event.button !== 0) return;
                        if (event.target instanceof Element && event.target.closest('button')) return;
                        const strip = event.currentTarget;
                        if (strip.scrollWidth <= strip.clientWidth) return;
                        acceptedStripDragRef.current = {
                          startX: event.clientX,
                          startScroll: strip.scrollLeft,
                          moved: false,
                        };
                      }}
                      onPointerMove={(event) => {
                        const drag = acceptedStripDragRef.current;
                        if (!drag) return;
                        const dx = event.clientX - drag.startX;
                        if (!drag.moved && Math.abs(dx) < 5) return;
                        if (!drag.moved) {
                          drag.moved = true;
                          event.currentTarget.setPointerCapture(event.pointerId);
                          setAcceptedStripPanning(true);
                        }
                        event.currentTarget.scrollLeft = drag.startScroll - dx;
                      }}
                      onPointerUp={(event) => {
                        const drag = acceptedStripDragRef.current;
                        if (!drag) return;
                        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                          event.currentTarget.releasePointerCapture(event.pointerId);
                        }
                        if (drag.moved) {
                          // Swallow the trailing click caused by pointer release after panning.
                          window.setTimeout(() => {
                            acceptedStripDragRef.current = null;
                          }, 0);
                        } else {
                          acceptedStripDragRef.current = null;
                        }
                        setAcceptedStripPanning(false);
                      }}
                      onPointerCancel={() => {
                        acceptedStripDragRef.current = null;
                        setAcceptedStripPanning(false);
                      }}
                    >
                      {selectedRun.accepted_steps.map((step) => {
                        const similarityLink = acceptedStepSimilarityLinks.get(step.step_id);
                        return (
                          <div
                            className={`accepted-step-chip ${hoveredCandidateId === step.source_candidate_id ? 'is-cross-hovered' : ''}`}
                            id={`accepted-step-${step.step_id}`}
                            key={step.step_id}
                            onClick={() => {
                              if (acceptedStripDragRef.current?.moved) return;
                              activateCandidate(step.source_candidate_id, { reveal: true });
                            }}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault();
                                activateCandidate(step.source_candidate_id, { reveal: true });
                              }
                            }}
                            onMouseEnter={() => setHoveredCandidateId(step.source_candidate_id)}
                            onMouseLeave={() => setHoveredCandidateId((id) => (id === step.source_candidate_id ? null : id))}
                            role="button"
                            tabIndex={0}
                          >
                            <div className="accepted-step-topline">
                              <span className="accepted-step-id">{step.step_id}</span>
                              <small>{step.timestamp_tc}</small>
                            </div>
                            <strong className="accepted-step-title" title={step.title}>
                              {step.title}
                            </strong>
                            {similarityLink ? (
                              <div className="linked-scene-row">
                                <span className="accepted-step-link-label">returning screen</span>
                                <button
                                  className="inline-link-button"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    jumpToAnchor(similarityLink.targetId);
                                  }}
                                  type="button"
                                >
                                  {similarityLink.label}
                                </button>
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {canShowTimeline ? (
                  <div className="candidate-timeline-wrapper" id="analysis-timeline" tabIndex={-1}>
                    <div className="timeline-legend" aria-hidden="false">
                      {legendLabels.map(({ type, label }) => (
                          <button
                            key={type}
                            aria-pressed={!hiddenSegmentTypes.has(type)}
                            className={`timeline-legend-item ${hiddenSegmentTypes.has(type) ? 'hidden' : ''}`}
                            title={
                              type === 'dwell'
                                ? `${hiddenSegmentTypes.has(type) ? 'show' : 'hide'} dwell on the timeline`
                                : `${hiddenSegmentTypes.has(type) ? 'show' : 'hide'} ${label} steps`
                            }
                            onMouseEnter={() => setHoveredLegendType(type)}
                            onMouseLeave={() => setHoveredLegendType(null)}
                            onClick={() => toggleSegmentTypeHidden(type)}
                            type="button"
                          >
                            <span className={`timeline-legend-color ${type}`} />
                            {label}
                          </button>
                        ))}
                    </div>
                    <div className="candidate-timeline-shell">
                      <div
                        aria-label="candidate timeline: hover to preview steps, click or drag to scrub"
                        className={`candidate-timeline-rail ${timelineScrub?.dragging ? 'is-scrubbing' : ''}`}
                        onPointerCancel={handleTimelinePointerUp}
                        onPointerDown={handleTimelinePointerDown}
                        onPointerLeave={handleTimelinePointerLeave}
                        onPointerMove={handleTimelinePointerMove}
                        onPointerUp={handleTimelinePointerUp}
                      >
                      {candidateTimelineSegments
                        .filter((segment) => !hiddenSegmentTypes.has(segment.type))
                        .map((segment) => (
                        <span
                          aria-hidden="true"
                          className={`candidate-timeline-segment timeline-segment timeline-segment--${segment.type}`}
                          data-kind={segment.kind}
                          key={segment.key}
                          style={{
                            left: `${segment.startPct}%`,
                            width: `${segment.endPct - segment.startPct}%`,
                            opacity: hoveredLegendType && hoveredLegendType !== segment.type ? 0.1 : 1,
                            transition: 'opacity 150ms ease',
                          }}
                        />
                      ))}
                      {previewMatchesSelectedRun ? (
                        <span
                          aria-hidden="true"
                          className="candidate-timeline-playhead"
                          style={{
                            left: `${Math.min(
                              100,
                              Math.max(
                                0,
                                (previewPlaybackMs / Math.max(1, selectedRecordingSummary?.duration_ms ?? 1)) * 100,
                              ),
                            )}%`,
                          }}
                        />
                      ) : null}
                      {timelineScrub ? (
                        <>
                          <span
                            aria-hidden="true"
                            className="candidate-timeline-hover-line"
                            style={{ left: `${timelineScrub.pct}%` }}
                          />
                          <div
                            aria-hidden="true"
                            className="candidate-timeline-preview"
                            style={{ left: `${Math.min(92, Math.max(8, timelineScrub.pct))}%` }}
                          >
                            {timelineScrub.candidate ? (
                              <>
                                <img
                                  alt=""
                                  className="candidate-timeline-preview-thumb"
                                  src={screenshotUrl(timelineScrub.candidate.image_url, 78)}
                                />
                                <div className="candidate-timeline-preview-meta">
                                  <span className="candidate-timeline-preview-head">
                                    <strong>
                                      {timelineScrub.candidate.candidate_origin === 'manual' ? 'manual ' : ''}
                                      {stepNumbers.get(timelineScrub.candidate.id)?.name ?? 'step'}
                                    </strong>
                                    <small>{timelineScrub.candidate.timestamp_tc}</small>
                                  </span>
                                  {timelineScrub.candidate.title ? (
                                    <span className="candidate-timeline-preview-title">
                                      {timelineScrub.candidate.title}
                                    </span>
                                  ) : null}
                                </div>
                              </>
                            ) : (
                              <span className="candidate-timeline-preview-time">
                                {formatPlaybackTimestamp(timelineScrub.ms)}
                              </span>
                            )}
                          </div>
                        </>
                      ) : null}
                      {timelineCandidates.map((candidate) => {
                        const tooltip = `${candidate.candidate_origin === 'manual' ? 'manual ' : ''}${stepNumbers.get(candidate.id)?.name ?? 'step'} · ${candidate.timestamp_tc} · ${candidate.status}`;
                        const pinPct = Math.min(
                          100,
                          Math.max(
                            0,
                            (candidate.timestamp_ms / Math.max(1, selectedRecordingSummary?.duration_ms ?? 1)) * 100,
                          ),
                        );
                        return (
                          <button
                            aria-label={tooltip}
                            className={`candidate-timeline-pin ${candidate.status} ${activeCandidateId === candidate.id ? 'active' : ''} ${hoveredCandidateId === candidate.id ? 'is-hovered' : ''}`}
                            data-tooltip={tooltip}
                            key={candidate.id}
                            onClick={() => activateCandidate(candidate.id, { reveal: true, seekPreview: true })}
                            onMouseEnter={() => {
                              setHoveredCandidateId(candidate.id);
                              setTimelineScrub((current) =>
                                current?.dragging ? current : { pct: pinPct, ms: candidate.timestamp_ms, candidate, dragging: false },
                              );
                            }}
                            style={{ left: `${pinPct}%` }}
                            title={tooltip}
                            type="button"
                          />
                        );
                      })}
                      {queuedManualMarkItems.map((item) => (
                        <span
                          aria-hidden="true"
                          className="candidate-timeline-pin pending manual-pending active"
                          data-tooltip={`manual mark · ${formatPlaybackTimestamp(item.timestampMs)}`}
                          key={item.id}
                          style={{
                            left: `${Math.min(
                              100,
                              Math.max(
                                0,
                                (item.timestampMs / Math.max(1, selectedRecordingSummary?.duration_ms ?? 1)) * 100,
                              ),
                            )}%`,
                          }}
                        />
                      ))}
                    </div>
                  </div>
                  </div>
                ) : null}

                <div
                  className={`candidate-review-toolbar ${selectedShownCandidateIds.length > 0 ? 'has-selection' : ''} ${toolbarStuck ? 'is-stuck' : ''}`}
                  id="analysis-review-toolbar"
                  ref={setStepToolbar}
                  tabIndex={-1}
                >
                  <div className="candidate-review-nav-group">
                    <div aria-label="candidate review filters" className="candidate-filter-tabs" role="tablist">
                      {candidateFilters.map((filter) => (
                        <button
                          aria-selected={activeCandidateFilter === filter}
                          className={`candidate-filter-tab ${activeCandidateFilter === filter ? 'active' : ''}`}
                          key={filter}
                          onClick={() => handleFilterSteps(filter)}
                          role="tab"
                          type="button"
                        >
                          <span>{filter}</span>
                          <small>{candidateCounts[filter]}</small>
                        </button>
                      ))}
                    </div>
                    {canReviewCandidates && (
                      <span
                        aria-label="keyboard shortcuts: slash for commands, a to accept, r to reject, u to reset to undecided, t to tag, x to select (shift+x for a range), p to play from the step, arrow keys to step, shift+F10 for a menu of every action"
                        className="candidate-review-key-hint"
                        title="right-click a step for a menu of every action, or one of several selected steps for all of them"
                      >
                        <span><span className="candidate-key-badge">/</span> commands</span>
                        <span><span className="candidate-key-badge">a</span> accept</span>
                        <span><span className="candidate-key-badge">r</span> reject</span>
                        <span><span className="candidate-key-badge">u</span> reset</span>
                        <span><span className="candidate-key-badge">t</span> tag</span>
                        <span><span className="candidate-key-badge">x</span> select</span>
                        <span><span className="candidate-key-badge">p</span> play</span>
                        <span><span className="candidate-key-badge">← →</span> step</span>
                      </span>
                    )}
                    {canReviewCandidates && filteredCandidates.length > 0 ? (
                      // Two groups: which steps (of the ones shown), and what to do with them.
                      <div className="candidate-bulk-actions">
                        {/* What is selected comes first, then only what can still be done: with nothing selected, that
                            is selecting all; "select all" is an action here, not a choice that is on. */}
                        <div aria-label="select steps" className="candidate-bulk-group" role="group">
                          {shownSelectionState !== 'none' ? (
                            <span className="candidate-bulk-count" title={RANGE_HINT}>
                              {selectedShownCandidateIds.length} of {shownCandidateIds.length} selected
                            </span>
                          ) : null}
                          {shownSelectionState !== 'all' ? (
                            <button
                              className="analysis-task-link subtle"
                              onClick={() => setSelectedCandidateIds(shownCandidateIds)}
                              title={`every step shown. ${RANGE_HINT}`}
                              type="button"
                            >
                              select all
                            </button>
                          ) : null}
                          {shownSelectionState !== 'none' ? (
                            <button
                              className="analysis-task-link subtle"
                              onClick={() => {
                                selectionAnchorRef.current = null;
                                setSelectedCandidateIds([]);
                              }}
                              title="select no step (esc)"
                              type="button"
                            >
                              clear
                            </button>
                          ) : null}
                          {shownSelectionState === 'some' ? (
                            <button
                              className="analysis-task-link subtle"
                              onClick={() => setSelectedCandidateIds((current) => invertSelection(current, shownCandidateIds))}
                              title="the steps shown that are not selected, instead of the ones that are"
                              type="button"
                            >
                              invert
                            </button>
                          ) : null}
                        </div>
                        {selectedShownCandidateIds.length > 0 ? (
                          <div aria-label="act on the selected steps" className="candidate-bulk-group" role="group">
                            <button
                              className="candidate-bulk-decision accepted"
                              disabled={bulkCandidatePending}
                              onClick={() => void handleBulkCandidateStatusChange('accepted')}
                              type="button"
                            >
                              <span aria-hidden="true" className="candidate-bulk-decision-dot">
                                <DecisionIcon intent="accepted" />
                              </span>
                              accept
                            </button>
                            <button
                              className="candidate-bulk-decision rejected"
                              disabled={bulkCandidatePending}
                              onClick={() => void handleBulkCandidateStatusChange('rejected')}
                              type="button"
                            >
                              <span aria-hidden="true" className="candidate-bulk-decision-dot">
                                <DecisionIcon intent="rejected" />
                              </span>
                              reject
                            </button>
                            <button
                              className="candidate-bulk-decision pending"
                              disabled={bulkCandidatePending}
                              onClick={() => void handleBulkCandidateStatusChange('pending')}
                              title="back to undecided"
                              type="button"
                            >
                              <span aria-hidden="true" className="candidate-bulk-decision-dot">
                                <DecisionIcon intent="pending" />
                              </span>
                              reset
                            </button>
                            <button
                              className="candidate-bulk-decision tags"
                              data-bulk-tags=""
                              disabled={bulkCandidatePending}
                              onClick={(event) => coding.openTagPopover(selectedShownCandidateIds, event.currentTarget)}
                              title="tag the selected steps (t)"
                              type="button"
                            >
                              tags…
                            </button>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                    {returnNote ? (
                      <span className="candidate-review-context" role="status">
                        {returnedTo?.reached ? (
                          <>
                            <span className="candidate-review-context-text">back at {returnNote}</span>
                            <button className="analysis-task-link subtle" onClick={returnToStart} type="button">
                              to the start
                            </button>
                          </>
                        ) : (
                          <button
                            className="analysis-task-link subtle"
                            onClick={onGoToLeftStep}
                            title="where you left off in this run"
                            type="button"
                          >
                            back to {returnNote}
                          </button>
                        )}
                      </span>
                    ) : toolbarStuck ? (
                      <span
                        className="candidate-review-context"
                        title={selectedRecordingSummary?.filename ?? undefined}
                      >
                        <span className="candidate-review-context-text">
                          {selectedRecordingSummary?.filename ?? ''}
                        </span>
                      </span>
                    ) : null}
                  </div>

                  <div className="candidate-view-controls">
                    <button
                      className="analysis-task-link subtle coding-scheme-toolbar-btn"
                      onClick={() => coding.openSchemeDialog()}
                      title="edit the project's coding scheme"
                      type="button"
                    >
                      coding scheme
                    </button>
                    <div aria-label="step layout" className="candidate-view-switch" role="group">
                      {(['grid', 'list', 'gallery'] as const).map((view) => (
                        <button
                          aria-pressed={stepLayout.view === view}
                          className={`candidate-filter-tab ${stepLayout.view === view ? 'active' : ''}`}
                          key={view}
                          onClick={() => setStepLayout((current) => ({ ...current, view }))}
                          type="button"
                        >
                          {view}
                        </button>
                      ))}
                    </div>
                    <div className="candidate-size-control">
                      <label className="candidate-size-slider" title="image size">
                        <svg aria-hidden="true" fill="currentColor" height="14" viewBox="0 0 14 14" width="14">
                          <rect height="6" rx="1" width="6" x="4" y="4" />
                        </svg>
                        <input
                          aria-label="step image size"
                          max={STEP_SIZE_MAX}
                          min={STEP_SIZE_MIN}
                          onChange={(event) => setStepLayout((current) => ({ ...current, size: Number(event.target.value) }))}
                          step={10}
                          style={rangeFillStyle(stepSliderValue, STEP_SIZE_MIN, STEP_SIZE_MAX)}
                          type="range"
                          value={stepSliderValue}
                        />
                        <svg aria-hidden="true" fill="currentColor" height="14" viewBox="0 0 14 14" width="14">
                          <rect height="12" rx="1" width="12" x="1" y="1" />
                        </svg>
                      </label>
                      <button
                        aria-pressed={stepLayout.size === null}
                        className={`candidate-filter-tab ${stepLayout.size === null ? 'active' : ''}`}
                        onClick={() => setStepLayout((current) => ({ ...current, size: null }))}
                        title="size the images to fill the width of the page"
                        type="button"
                      >
                        fit
                      </button>
                    </div>
                  </div>
                </div>

                {shownFound ? (
                  <div className="candidate-view-bar">
                    <span className="candidate-view-note">
                      {foundCandidates.length} of {labelVisibleCandidates.length}{' '}
                      {labelVisibleCandidates.length === 1 ? 'step' : 'steps'} with “{shownFound.query}” on the screen{' '}
                      <button className="analysis-task-link subtle" onClick={() => changeTextQuery('')} type="button">
                        show all
                      </button>
                    </span>
                  </div>
                ) : null}

                {labelHiddenCount > 0 ? (
                  <div className="candidate-view-bar">
                    <span className="candidate-view-note">
                      {labelHiddenCount} {labelHiddenCount === 1 ? 'step' : 'steps'} hidden by label{' · '}
                      <button
                        className="analysis-task-link subtle"
                        onClick={showAllLabels}
                        type="button"
                      >
                        show all
                      </button>
                    </span>
                  </div>
                ) : null}

                {filteredCandidates.length && stepLayout.view === 'gallery' ? (
                  <CandidateGallery
                    activeCandidateId={activeCandidateId}
                    allSteps={selectedRun.candidates}
                    onContextMenu={handleStepContextMenu}
                    backLinks={backLinks}
                    aspect={stepAspect}
                    candidates={filteredCandidates}
                    durationMs={selectedRecordingSummary?.duration_ms}
                    hoverFor={stepHover}
                    hoveredCandidateId={hoveredCandidateId}
                    onActivate={(candidateId) => setActiveCandidateId(candidateId)}
                    onHoverChange={setHoveredCandidateId}
                    onJumpToSimilar={(targetId) => {
                      if (targetId.startsWith('candidate-')) {
                        activateCandidate(targetId.slice('candidate-'.length), { reveal: true });
                      } else {
                        jumpToAnchor(targetId);
                      }
                    }}
                    onPaintEnter={(candidateId) => continuePaintSelect(candidateId)}
                    onPaintStart={(candidateId, currentlySelected) => startPaintSelect(candidateId, currentlySelected)}
                    onSetStatus={handleCandidateStatusChange}
                    onStep={handleStepCandidate}
                    onToggleSelection={(candidateId, shift) => toggleCandidateSelection(candidateId, shift)}
                    onUpdate={(candidateId, payload) => onUpdateCandidate(candidateId, payload)}
                    phases={{ runId: selectedRun.summary.id, boundaries: selectedRun.phases }}
                    selectedCandidateIds={selectedShownCandidateIds}
                    similarityLinks={candidateSimilarityLinks}
                    sizing={gallerySizing}
                  />
                ) : filteredCandidates.length && stepLayout.view === 'list' ? (
                  <div
                    aria-label="steps"
                    className="candidate-list"
                    id="analysis-candidate-review"
                    onContextMenu={handleStepContextMenu}
                    role="table"
                    style={{ '--candidate-thumb-width': `${stepThumb.width}px` } as CSSProperties}
                  >
                    <div className="candidate-row candidate-row-head" role="row">
                      <span className="candidate-row-select" role="columnheader">
                        <input
                          aria-label={shownSelectionState === 'all' ? 'select none of the steps shown' : 'select every step shown'}
                          checked={shownSelectionState === 'all'}
                          onChange={() => {
                            if (shownSelectionState === 'all') selectionAnchorRef.current = null;
                            setSelectedCandidateIds(shownSelectionState === 'all' ? [] : shownCandidateIds);
                          }}
                          ref={(box) => {
                            if (box) box.indeterminate = shownSelectionState === 'some';
                          }}
                          type="checkbox"
                        />
                      </span>
                      <span className="candidate-row-thumb" role="columnheader">
                        <span className="sr-only">screenshot</span>
                      </span>
                      <span className="candidate-row-step" role="columnheader">step</span>
                      <span className="candidate-row-label" role="columnheader">{coding.hasDimensions ? 'label, tags' : 'label'}</span>
                      <span className="candidate-row-duration" role="columnheader">on screen</span>
                      <span className="candidate-row-title" role="columnheader">title</span>
                      <span className="candidate-row-notes" role="columnheader">notes</span>
                      <span className="candidate-row-actions" role="columnheader">
                        <span className="sr-only">decision</span>
                      </span>
                    </div>
                    {withPhaseHeaders(filteredCandidates, selectedRun.phases, (candidate) => {
                      return (
                        <ReviewRow
                          actions={stepActions}
                          candidate={candidate}
                          hoverState={hoverClips.hover?.id === candidate.id ? hoverClips.hover.state : null}
                          isActive={activeCandidateId === candidate.id}
                          isCrossHovered={hoveredCandidateId === candidate.id}
                          isSelected={selectedShown.has(candidate.id)}
                          key={candidate.id}
                          phases={stepPhases}
                          backLink={backLinks.get(candidate.id)}
                          similarLink={candidateSimilarityLinks.get(candidate.id)}
                          steps={selectedRun.candidates}
                          thumbHeight={stepThumb.height}
                          thumbWidth={stepThumb.width}
                        />
                      );
                    }, { list: true, allSteps: stepsToCount, durationMs: selectedRecordingSummary?.duration_ms })}
                  </div>
                ) : filteredCandidates.length ? (
                  <div
                    className={`candidate-grid sized ${fittedStepGrid ? 'fitted' : ''} ${filteredCandidates.length < 3 ? 'sparse' : ''}`}
                    id="analysis-candidate-review"
                    onContextMenu={handleStepContextMenu}
                    style={
                      fittedStepGrid
                        ? ({ '--candidate-columns': fittedStepGrid.columns } as CSSProperties)
                        : ({ '--candidate-card-width': `${stepCardWidth}px` } as CSSProperties)
                    }
                  >
                    {withPhaseHeaders(filteredCandidates, selectedRun.phases, (candidate) => {
                      return (
                        <ReviewCard
                          actions={stepActions}
                          candidate={candidate}
                          compact={stepCardWidth < 190}
                          hoverState={hoverClips.hover?.id === candidate.id ? hoverClips.hover.state : null}
                          imageWidth={stepCardWidth}
                          isActive={activeCandidateId === candidate.id}
                          isAnnotationExpanded={expandedAnnotationCandidateId === candidate.id}
                          isCrossHovered={hoveredCandidateId === candidate.id}
                          isSelected={selectedShown.has(candidate.id)}
                          key={candidate.id}
                          phases={stepPhases}
                          recordingHeight={selectedRecordingSummary?.height}
                          recordingWidth={selectedRecordingSummary?.width}
                          backLink={backLinks.get(candidate.id)}
                          similarLink={candidateSimilarityLinks.get(candidate.id)}
                          steps={selectedRun.candidates}
                        />
                      );
                    }, { list: false, allSteps: stepsToCount, durationMs: selectedRecordingSummary?.duration_ms })}
                  </div>
                ) : (
                  <p className="entry-empty-copy candidate-empty-copy">
                    {labelHiddenCount > 0 && labelVisibleCandidates.length === 0
                      ? 'every step in this run has a hidden label.'
                      : shownFound && foundCandidates.length === 0
                      ? 'no step has these words on the screen.'
                      : activeCandidateFilter === 'all'
                      ? 'no steps in this run.'
                      : activeCandidateFilter === 'pending'
                        ? 'no pending steps left in this run.'
                        : `no ${activeCandidateFilter} steps in this view.`}
                  </p>
                )}
                {(() => {
                  const step = stepMenu ? selectedRun.candidates.find((candidate) => candidate.id === stepMenu.id) : undefined;
                  if (!stepMenu || !step) return null;
                  return (
                    <StepMenu
                      context={stepMenuContext(step, stepMenu)}
                      onClose={closeStepMenu}
                      pathway={pathway}
                      run={selectedRun}
                      x={stepMenu.x}
                      y={stepMenu.y}
                    />
                  );
                })()}
                {phaseNaming ? (
                  <PhaseNamePopover
                    label={
                      phaseNaming.first.id === phaseNaming.last.id
                        ? stepNumbers.get(phaseNaming.first.id)?.name ?? 'this step'
                        : `from ${stepNumbers.get(phaseNaming.first.id)?.name ?? 'step'} to ${stepNumbers.get(phaseNaming.last.id)?.name ?? 'step'}`
                    }
                    onClose={closePhaseNaming}
                    onSave={(name) => setPhaseOfSteps(phaseNaming.first, phaseNaming.last, name)}
                    problem={phaseNaming.problem}
                    x={phaseNaming.x}
                    y={phaseNaming.y}
                  />
                ) : null}
                {(() => {
                  const scored = scoresPopover
                    ? selectedRun.candidates.find((candidate) => candidate.id === scoresPopover.id)
                    : undefined;
                  if (!scoresPopover || !scored) return null;
                  const called = stepNumbers.get(scored.id) ?? candidateNumber(scored.detector_index);
                  return (
                    <StepScores
                      anchor={scoresPopover.anchor}
                      candidate={scored}
                      onClose={closeScoresPopover}
                      returnFocusTo={scoresPopover.returnFocusTo}
                      stepName={called.name}
                    />
                  );
                })()}
                </TextHitsProvider>
              </StepNumbersProvider>
            ) : null}
          </section>
        ) : selectedRecording ? (
          <section className="analysis-detail-section empty-state">
            <h2>{selectedRecording.filename}</h2>
            {selectedRunId && selectedRunLoading ? (
              <PlaceholderCards aspect={stepAspect} count={8} label="loading the steps of the run" />
            ) : null}
            {!selectedRunId && !selectedRunLoading && (
              <p>select a video or a run to review steps and exports here.</p>
            )}
          </section>
        ) : null}
      </div>
      {whatsNew ? <WhatsNewTour onClose={() => setWhatsNew(false)} /> : null}
      {commandDialog}
    </div>
  );
}
