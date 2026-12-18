import { useEffect, useId, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { keepPreviousData, useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';

import {
  abortRun,
  ApiError,
  apiSocketUrl,
  createManualCandidate,
  createManualRun,
  createProject,
  createRun,
  deleteProject,
  deleteRecording,
  deleteRun,
  downloadCodebook,
  downloadCodebookTemplate,
  downloadPathwayTables,
  duplicateRun,
  exportRun,
  getAnalysisMetadata,
  getProject,
  getRecording,
  getRun,
  getSavedRunSettings,
  health,
  importProjectFile,
  importProjectFromFile,
  getProjectFileSize,
  importRecording,
  projectFileUrl,
  isAbortError,
  listProjects,
  logOut,
  readRunText,
  recheckOcr,
  stopReadingRunText,
  getRunSummary,
  resetDatabase,
  saveRunSettings,
  forgetRunSettings,
  carryOverReview,
  setCandidateStatuses,
  updateCandidate,
  updateProject,
  updateRecording,
  updateRun,
} from './api';
import { AppSettings } from './components/AppSettings';
import { AppMenuProvider, type AppGuide, type AppMenuActions } from './components/AppMenuBar';
import { AppWatermark, type CornerPanel } from './components/AppWatermark';
import { CodingProvider } from './components/CodingProvider';
import { VisitorNotice } from './components/VisitorNotice';
import { useConfirm } from './components/ConfirmDialog';
import { AccountPanel } from './features/account/AccountPanel';
import { UsersScreen } from './features/account/UsersScreen';
import { PerformanceMonitor } from './components/PerformanceMonitor';
import { ViewportWarning } from './components/ViewportWarning';
import { AnalysisScreen } from './features/analysis/AnalysisScreen';
import { useLive } from './features/live/LiveProvider';
import { ImportScreen } from './features/import/ImportScreen';
import { EntryScreen, type ProjectFileUpload } from './features/projects/EntryScreen';
import { JoinProjectScreen } from './features/projects/JoinProjectScreen';
import { ShareDialog } from './features/projects/ShareDialog';
import {
  activeRunStatuses,
  getAnalysisTaskStatusRank,
  type AnalysisTaskItem,
  type SimilarLink,
} from './lib/analysis';
import { downloadExportBundle, jumpToAnchor, sleep, triggerDownload } from './lib/utils';
import {
  exportIncludeForRequest,
  formatExportMessage,
  loadExportParts,
  saveExportParts,
  type ExportPartsSelection,
} from './lib/exportChoice';
import { stepToReturnTo } from './lib/lastStep';
import { useCommands } from './lib/commandRegistry';
import { scrollMotion } from './lib/commandRun';
import { parseRename } from './lib/commands';
import { applyThemeToDocument, parseThemeArg, resolveTheme, systemPrefersDark } from './lib/theme';
import {
  applyBackdropCommand,
  BACKDROP_SCENE_NOTES,
  BACKDROP_SCENES,
  getEntryBackdropState,
} from './lib/entryBackdrop';
import { CommandBar } from './components/CommandBar';
import { formatCalendarDate, formatRunTitle, lowerOutsideQuotes } from './lib/formatters';
import { summarizeRunReview } from './lib/taskGroups';
import { applyCandidateChanges, isSharedAccount, patchCandidate, withCandidateStatuses } from './lib/live';
import { describeSharing } from './lib/sharedMark';
import { canDeleteProject, canOpenSharing, parsePairingCode } from './lib/sharing';
import { reviewNumbers, returnsTo } from './lib/stepNumbers';
import { formatSize, isVisitor, uploadProblem } from './lib/visitors';
import {
  collectImportQueueItems,
  getUploadedImportItems,
  importsInFlight,
  isProjectFile,
  markProjectFileUploaded,
  nextImportUpload,
  syncImportQueueWithRecordings,
  type ImportQueueItem,
} from './lib/importQueue';
import { loadAppPreferences, saveAppPreferences, type AppPreferences } from './lib/appPreferences';
import {
  areRunSettingsEqual,
  defaultRunSettings,
  enforceLocalOcrAvailability,
  findSavedRunSettings,
  forgetBrowserRunPresets,
  parseRunPresetText,
  readBrowserRunPresets,
  sanitizeRunSettings,
  serializeRunPresetText,
} from './lib/runSettings';
import { workflowViewportMinimums, type ProjectEntryTarget, type WorkflowStage } from './lib/workflow';
import { GONE, isGone, isOutOfDate, refusalMessage } from './lib/refusals';
import { track } from './lib/usage';
import type {
  AnalysisMetadata,
  CandidateChanges,
  CandidateFrame,
  CandidateStatus,
  ExportMode,
  HealthResponse,
  Project,
  RecordingDetail,
  RecordingSummary,
  RunDetail,
  RunSettings,
  RunSummary,
  SavedRunSettings,
  SessionInfo,
} from './types';

type PendingTaskNavigation = {
  /** Where the page goes once the run has loaded; null leaves it where it is (a run or video clicked in the workspace). */
  anchorId: 'analysis-candidate-review' | 'analysis-run-detail' | null;
  runId: string;
};

const SAVED_RUN_SETTINGS_KEY = ['saved-run-settings'];
const CANDIDATE_UPDATE = ['candidate-update'];
/** After changes to steps, what follows from them is loaded this long after the last one, so a burst of decisions
 *  costs one reload. */
const SETTLE_MS = 600;

// Logged-in people are reminded this many days before their account is deleted.
const DELETION_NOTICE_DAYS = 30;

function deletionNotice(deleteAfter: string | null | undefined): string | null {
  if (!deleteAfter) return null;
  const daysLeft = (new Date(`${deleteAfter}T00:00:00`).getTime() - Date.now()) / 86_400_000;
  if (daysLeft > DELETION_NOTICE_DAYS) return null;
  return `your account and the projects only it owns are deleted on ${formatCalendarDate(deleteAfter)}, unless someone else is an editor in them. export what you want to keep before then.`;
}

export interface AppProps {
  /** Who is logged in and how this server recognises people; null if the backend did not answer. */
  session: SessionInfo | null;
  /** Called after logging out, with the new (logged-out) session. */
  onSessionChange: (session: SessionInfo) => void;
  /** Raw code from `#join=` in the address bar when opening a shared-project link. */
  initialJoinCode?: string | null;
  /** Clear `#join=` from the address bar and Root state once joined or cancelled. */
  onClearInitialJoin?: () => void;
}

function App({ session, onSessionChange, initialJoinCode = null, onClearInitialJoin }: AppProps) {
  const queryClient = useQueryClient();
  const [projectName, setProjectName] = useState('');
  const [projectSearch, setProjectSearch] = useState('');
  const [projectSort, setProjectSort] = useState<'name' | 'recent'>('recent');
  const [workflowStage, setWorkflowStage] = useState<WorkflowStage>('projects');
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [pendingAnalysisProjectId, setPendingAnalysisProjectId] = useState<string | null>(null);
  const [selectedRecordingId, setSelectedRecordingId] = useState<string | null>(null);
  // Which video the tasks list focuses on (showing its runs and folding the others): bumped when a video is
  // chosen in the videos list or when entering analysis, NOT when a run is clicked directly in the tasks list.
  const [videoListFocus, setVideoListFocus] = useState<{ recordingId: string; nonce: number } | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [pendingTaskNavigation, setPendingTaskNavigation] = useState<PendingTaskNavigation | null>(null);
  // The step the review of a run was left at (see lib/lastStep.ts): `reached` when the page went there on opening it.
  const [returnedTo, setReturnedTo] = useState<{ runId: string; candidateId: string; reached: boolean } | null>(null);
  const [runSettings, setRunSettingsState] = useState<RunSettings>(defaultRunSettings);
  const [settingsFeedback, setSettingsFeedback] = useState('');
  const [importQueue, setImportQueue] = useState<ImportQueueItem[]>([]);
  // Asking before acting happens in the page: some embedded browsers block window.confirm.
  const { confirm, dialog: confirmDialog } = useConfirm();
  /** The upload under way, by row, so that it can be cancelled. */
  const uploadControllers = useRef(new Map<string, AbortController>());
  // An upload can take minutes: when it ends, it needs the selection as it is then, not as it was at its start.
  const selectedProjectIdRef = useRef(selectedProjectId);
  const selectedRecordingIdRef = useRef(selectedRecordingId);
  useEffect(() => {
    selectedProjectIdRef.current = selectedProjectId;
    selectedRecordingIdRef.current = selectedRecordingId;
  }, [selectedProjectId, selectedRecordingId]);
  const [importSelectionFeedback, setImportSelectionFeedback] = useState('');
  // A project file on its way in from the list of projects, to become a project of its own. It is kept here, not
  // on the list, so that opening another project meanwhile does not lose it.
  const [projectFileUpload, setProjectFileUpload] = useState<ProjectFileUpload | null>(null);
  const projectFileController = useRef<AbortController | null>(null);
  const workflowStageRef = useRef(workflowStage);
  useEffect(() => {
    workflowStageRef.current = workflowStage;
  }, [workflowStage]);
  const [previewRecordingId, setPreviewRecordingId] = useState<string | null>(null);
  const [liveMessage, setLiveMessage] = useState('');
  const [analysisActionMessage, setAnalysisActionMessage] = useState('');
  const [appError, setAppError] = useState('');
  const [bulkDeletePending, setBulkDeletePending] = useState(false);
  const [bulkExportPending, setBulkExportPending] = useState(false);
  const [exportParts, setExportParts] = useState<ExportPartsSelection>(() => loadExportParts());
  const [appPrefs, setAppPrefs] = useState<AppPreferences>(() => loadAppPreferences());
  // The account, settings and about panels share the bottom-right corner: one at a time.
  const [cornerPanel, setCornerPanel] = useState<CornerPanel | null>(null);
  const [openGuide, setOpenGuide] = useState<AppGuide | null>(null);
  const [newProjectDialogOpen, setNewProjectDialogOpen] = useState(false);
  const [shareProjectId, setShareProjectId] = useState<string | null>(null);
  const [manualJoin, setManualJoin] = useState<{ raw: string | null } | null>(null);
  const menuProjectFileInputRef = useRef<HTMLInputElement | null>(null);
  const importVideosFileInputRef = useRef<HTMLInputElement | null>(null);
  const closeCornerPanel = (panel: CornerPanel) =>
    setCornerPanel((current) => (current === panel ? null : current));
  const [showUsers, setShowUsers] = useState(false);
  // For the usage report: which page is open (lib/usage.ts sends nothing where usage is not recorded).
  useEffect(() => {
    if (!showUsers) track({ kind: 'page', name: workflowStage });
  }, [showUsers, workflowStage]);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const sessionUser = session?.user ?? null;
  // With password logins, who is logged in shows next to settings; the desktop app has one built-in user.
  const accountUser = session?.mode === 'password' ? sessionUser : null;
  const isAdmin = sessionUser?.is_admin ?? true;
  const isShared = isSharedAccount(accountUser);
  const canJoinWithCode = Boolean(accountUser && !isShared);
  const activeJoin =
    initialJoinCode !== null
      ? { raw: initialJoinCode, fromHash: true }
      : manualJoin
        ? { raw: manualJoin.raw, fromHash: false }
        : null;
  // What the account is told about itself (a visitor's room left, say), again after a change to what it keeps.
  const refreshSession = () => void queryClient.invalidateQueries({ queryKey: ['session'] });
  // After choosing another display name: also for "changed by", and the people in a project.
  const handleOwnNameChanged = () => {
    refreshSession();
    void queryClient.invalidateQueries({ queryKey: ['projects'] });
    void queryClient.invalidateQueries({ queryKey: ['project'] });
    void queryClient.invalidateQueries({ queryKey: ['project-sharing'] });
  };
  const [viewportSize, setViewportSize] = useState(() => ({
    height: typeof window === 'undefined' ? 900 : window.innerHeight,
    width: typeof window === 'undefined' ? 1440 : window.innerWidth,
  }));

  const healthQuery = useQuery<HealthResponse>({
    queryKey: ['health'],
    queryFn: health,
    retry: false,
    refetchInterval: (query) => {
      const current = query.state.data;
      return !current || current.ocr_status === 'checking' ? 1_500 : 30_000;
    },
  });
  const backendReady = healthQuery.isSuccess;
  const analysisMetadataQuery = useQuery<AnalysisMetadata>({
    queryKey: ['analysis-metadata'],
    queryFn: getAnalysisMetadata,
    enabled: backendReady,
    staleTime: Infinity,
  });
  const analysisMetadata = analysisMetadataQuery.data ?? null;
  // Settings saved to start new runs from. They are kept with the account, so they follow it to any computer.
  const savedRunSettingsQuery = useQuery<SavedRunSettings[]>({
    queryKey: SAVED_RUN_SETTINGS_KEY,
    queryFn: getSavedRunSettings,
    enabled: backendReady,
  });
  const savedRunSettings = savedRunSettingsQuery.data;
  const savedRunSettingsLoaded = savedRunSettings !== undefined;
  const universalDefaultSettings = useMemo(
    () => findSavedRunSettings(savedRunSettings ?? [], null) ?? defaultRunSettings,
    [savedRunSettings],
  );
  const projectDefaultSettings = useMemo(
    () =>
      (selectedProjectId ? findSavedRunSettings(savedRunSettings ?? [], selectedProjectId) : null) ??
      universalDefaultSettings,
    [savedRunSettings, selectedProjectId, universalDefaultSettings],
  );
  const ocrStatus = healthQuery.data?.ocr_status ?? null;
  const ocrAvailability = healthQuery.data?.ocr_available;
  const ocrStatusMessage = backendReady ? healthQuery.data?.ocr_message ?? null : null;
  // That text recognition does not work is for administrators to know, who can do something about it; where it is
  // turned off there is nothing to tell. Everyone else sees it at the settings it concerns.
  const ocrProblem = backendReady && isAdmin && ocrStatus === 'unavailable' ? ocrStatusMessage : null;
  const ocrAvailable = ocrAvailability !== false;
  const applyLocalOcrAvailability = (settings: RunSettings) =>
    enforceLocalOcrAvailability(settings, ocrAvailability);
  const setRunSettings: Dispatch<SetStateAction<RunSettings>> = (next) => {
    setRunSettingsState((current) =>
      applyLocalOcrAvailability(typeof next === 'function' ? next(current) : next),
    );
  };
  const projectsQuery = useQuery({
    queryKey: ['projects'],
    queryFn: listProjects,
    enabled: backendReady,
  });
  const projectDetailQuery = useQuery({
    queryKey: ['project', selectedProjectId],
    queryFn: () => getProject(selectedProjectId as string),
    enabled: Boolean(selectedProjectId),
  });
  const recordingDetailQuery = useQuery({
    queryKey: ['recording', selectedRecordingId],
    queryFn: () => getRecording(selectedRecordingId as string),
    enabled: Boolean(selectedRecordingId),
    refetchInterval: (query) => {
      const recording = query.state.data;
      return recording?.runs.some((run) => activeRunStatuses.includes(run.status)) ? 1500 : false;
    },
  });
  const runDetailQuery = useQuery({
    queryKey: ['run', selectedRunId],
    queryFn: ({ signal }) => getRun(selectedRunId as string, signal),
    enabled: Boolean(selectedRunId),
    // The run shown so far stays (dimmed, AnalysisScreen) until the next one has loaded, so the page does not empty
    // and fill again; with no run chosen there is nothing to keep.
    placeholderData: (previous) => (selectedRunId ? keepPreviousData(previous) : undefined),
    refetchInterval: (query) => {
      const run = query.state.data as RunDetail | undefined;
      return run && activeRunStatuses.includes(run.summary.status) ? 2000 : false;
    },
  });
  // The text of a finished run is read in the background: follow how far it is, without loading its steps each time.
  const runSummaryQuery = useQuery({
    queryKey: ['run-summary', selectedRunId],
    queryFn: ({ signal }) => getRunSummary(selectedRunId as string, signal),
    enabled: Boolean(selectedRunId) && (runDetailQuery.data?.summary.text.waiting ?? 0) > 0,
    refetchInterval: 2000,
    gcTime: 0,
  });
  useEffect(() => {
    const summary = runSummaryQuery.data;
    if (!summary) return;
    queryClient.setQueryData<RunDetail>(['run', summary.id], (run) => (run && run.summary.text.waiting > 0 ? { ...run, summary } : run));
    if (summary.text.waiting === 0) void refreshRunQueries(summary.id, summary.recording_id);
  }, [runSummaryQuery.data]);
  // In a shared account the other browsers see what this one uploads (see LiveProvider).
  const { setPresence } = useLive();

  const projectRecordings = projectDetailQuery.data?.recordings ?? [];
  const analysisRecordingQueries = useQueries({
    queries: projectRecordings.map((recording) => ({
      // the same entry as the selected video's (recordingDetailQuery), so it is loaded once
      queryKey: ['recording', recording.id],
      queryFn: () => getRecording(recording.id),
      enabled: workflowStage === 'analysis' && Boolean(selectedProjectId),
      refetchInterval: (query: { state: { data: RecordingDetail | undefined } }) =>
        query.state.data?.runs.some((run) => activeRunStatuses.includes(run.status)) ? 1500 : false,
    })),
  });

  useEffect(() => {
    if (!selectedProjectId) {
      setRunSettings(defaultRunSettings);
      setSettingsFeedback('');
      uploadControllers.current.forEach((controller) => controller.abort());
      setImportQueue([]);
      setImportSelectionFeedback('');
      setPendingAnalysisProjectId(null);
      setPreviewRecordingId(null);
      setWorkflowStage('projects');
      return;
    }

    setSettingsFeedback('');
  }, [selectedProjectId]);

  useEffect(() => {
    if (!(projectDetailQuery.error instanceof ApiError) || projectDetailQuery.error.status !== 404) {
      return;
    }
    setSelectedProjectId(null);
    setSelectedRecordingId(null);
    setVideoListFocus(null);
    setSelectedRunId(null);
    setPendingTaskNavigation(null);
    setAppError((current) => {
      // text that was not saved any more is given back
      const text = /Your text: “[^]*”$/.exec(current)?.[0];
      return `This project is no longer available.${text ? ` ${text}` : ''}`;
    });
    void queryClient.invalidateQueries({ queryKey: ['projects'] });
  }, [projectDetailQuery.error, queryClient]);

  // A project opens with the settings saved for it, or else the person's own defaults; again once those have
  // loaded. Saving, or fetching them again later, leaves the settings on screen alone.
  useEffect(() => {
    if (selectedProjectId) {
      setRunSettings(projectDefaultSettings);
    }
  }, [savedRunSettingsLoaded, selectedProjectId]);

  // Earlier versions kept saved settings in the browser. They go to the first account that opens the app here,
  // where it has saved nothing of its own, and are then forgotten, so they cannot reach a second account.
  useEffect(() => {
    if (!savedRunSettings) {
      return;
    }
    const presets = readBrowserRunPresets();
    if (!presets) {
      return;
    }
    const isSaved = (projectId: string | null) => savedRunSettings.some((item) => item.project_id === projectId);
    const missing = [
      ...(presets.defaults && !isSaved(null) ? [{ projectId: null, settings: presets.defaults }] : []),
      ...presets.projects.filter(({ projectId }) => !isSaved(projectId)),
    ];
    void Promise.allSettled(missing.map(({ projectId, settings }) => saveRunSettings(projectId, settings))).then(
      (results) => {
        results.forEach((result) => {
          if (result.status === 'fulfilled') {
            rememberSavedRunSettings(result.value);
          }
        });
        // A project this account cannot open is refused; keep the presets for another try only when the server
        // could not be reached.
        if (results.every((result) => result.status === 'fulfilled' || result.reason instanceof ApiError)) {
          forgetBrowserRunPresets(presets);
        }
      },
    );
  }, [savedRunSettingsLoaded]);

  useEffect(() => {
    function syncViewportSize() {
      setViewportSize({
        height: window.innerHeight,
        width: window.innerWidth,
      });
    }

    syncViewportSize();
    window.addEventListener('resize', syncViewportSize);
    return () => window.removeEventListener('resize', syncViewportSize);
  }, []);

  useEffect(() => {
    if (!selectedProjectId) {
      return;
    }
    setImportQueue((current) =>
      syncImportQueueWithRecordings(current, projectDetailQuery.data?.recordings ?? [], selectedProjectId),
    );
  }, [projectDetailQuery.data?.recordings, selectedProjectId]);

  useEffect(() => {
    if (!pendingAnalysisProjectId || pendingAnalysisProjectId !== selectedProjectId) {
      return;
    }

    const recordings = projectDetailQuery.data?.recordings ?? [];
    if (recordings.length > 0) {
      setSelectedRecordingId(recordings[0].id);
      focusVideoInTasks(recordings[0].id);
      setSelectedRunId(null);
      setPendingAnalysisProjectId(null);
      return;
    }

    if (projectDetailQuery.isFetched && !projectDetailQuery.isFetching) {
      setWorkflowStage('import');
      setPendingAnalysisProjectId(null);
    }
  }, [
    pendingAnalysisProjectId,
    projectDetailQuery.data?.recordings,
    projectDetailQuery.isFetched,
    projectDetailQuery.isFetching,
    selectedProjectId,
  ]);

  useEffect(() => {
    if (!importSelectionFeedback) {
      return;
    }
    const timeoutId = globalThis.setTimeout(() => setImportSelectionFeedback(''), 2400);
    return () => globalThis.clearTimeout(timeoutId);
  }, [importSelectionFeedback]);

  // A run or a video that is gone: look again at what it was in, which then leaves it.
  useEffect(() => {
    if (isGone(runDetailQuery.error)) void queryClient.invalidateQueries({ queryKey: ['recording'] });
  }, [queryClient, runDetailQuery.error]);
  useEffect(() => {
    if (isGone(recordingDetailQuery.error)) void queryClient.invalidateQueries({ queryKey: ['project'] });
  }, [queryClient, recordingDetailQuery.error]);

  // What was here the last time, to tell "deleted by someone else" from "not loaded yet".
  const lastRecordingsRef = useRef<{ projectId: string | null; ids: string[] }>({ projectId: null, ids: [] });
  const lastRunsRef = useRef<{ recordingId: string | null; ids: string[] }>({ recordingId: null, ids: [] });
  const tellGone = (what: string) =>
    // more precise than "this was deleted", but not in place of a message that gives back someone's text
    setAppError((current) => (current.includes(`${GONE}. `) ? current : `This ${what} was ${GONE}.`));

  useEffect(() => {
    const recordings = projectDetailQuery.data?.recordings ?? [];
    const stillSelected = recordings.some((recording) => recording.id === selectedRecordingId);
    const last = lastRecordingsRef.current;
    if (projectDetailQuery.data) {
      lastRecordingsRef.current = { projectId: selectedProjectId, ids: recordings.map(({ id }) => id) };
      if (!stillSelected && selectedRecordingId && last.projectId === selectedProjectId && last.ids.includes(selectedRecordingId)) {
        tellGone('video');
      }
    }
    if (!stillSelected) {
      setSelectedRecordingId(null);
      setVideoListFocus(null);
      setSelectedRunId(null);
    }
  }, [projectDetailQuery.data, selectedProjectId, selectedRecordingId]);

  useEffect(() => {
    if (!previewRecordingId) {
      return;
    }
    if (!projectRecordings.some((recording) => recording.id === previewRecordingId)) {
      setPreviewRecordingId(null);
    }
  }, [previewRecordingId, projectRecordings]);

  useEffect(() => {
    if (!recordingDetailQuery.data) {
      return;
    }
    const runs = recordingDetailQuery.data.runs ?? [];
    const stillSelected = runs.some((run) => run.id === selectedRunId);
    const last = lastRunsRef.current;
    lastRunsRef.current = { recordingId: selectedRecordingId, ids: runs.map(({ id }) => id) };
    if (!stillSelected && selectedRunId && last.recordingId === selectedRecordingId && last.ids.includes(selectedRunId)) {
      tellGone('run');
    }
    if (!stillSelected) {
      setSelectedRunId(null);
      setPendingTaskNavigation(null);
    }
  }, [recordingDetailQuery.data, selectedRecordingId, selectedRunId]);

  const selectedRunRecordingId = runDetailQuery.data?.summary.recording_id ?? null;
  const selectedRunIsActive = runDetailQuery.data
    ? activeRunStatuses.includes(runDetailQuery.data.summary.status)
    : false;

  // One progress connection per running task. It must not depend on the run data itself: every progress
  // event refreshes that data, and re-subscribing on each refresh closed the socket, blanked the message
  // and replayed every earlier event, so the progress line flickered and the page jumped.
  useEffect(() => {
    if (!selectedRunId || !selectedRunRecordingId) {
      return;
    }
    if (!selectedRunIsActive) {
      setLiveMessage('');
      return;
    }

    const runId = selectedRunId;
    const recordingId = selectedRunRecordingId;
    const socketUrl = apiSocketUrl(`/runs/${runId}/events`);
    const socket = new WebSocket(socketUrl);

    // A run sends several progress events a second; refresh the task list and run at most once a second.
    let refreshTimer: number | null = null;
    let lastRefreshAt = 0;
    function scheduleRefresh() {
      if (refreshTimer !== null) {
        return;
      }
      refreshTimer = window.setTimeout(() => {
        refreshTimer = null;
        lastRefreshAt = Date.now();
        void refreshRunQueries(runId, recordingId);
      }, Math.max(0, 1000 - (Date.now() - lastRefreshAt)));
    }

    socket.onmessage = (event) => {
      const payload = JSON.parse(event.data) as { message?: string };
      if (payload.message) {
        setLiveMessage(payload.message);
      }
      scheduleRefresh();
    };

    socket.onclose = () => {
      setLiveMessage('');
      void refreshRunQueries(runId, recordingId);
    };

    socket.onerror = () => {
      setLiveMessage('Live progress connection dropped. Polling will continue.');
    };

    return () => {
      if (refreshTimer !== null) {
        window.clearTimeout(refreshTimer);
      }
      socket.onclose = null;
      socket.onerror = null;
      socket.close();
    };
  }, [selectedRunId, selectedRunRecordingId, selectedRunIsActive]);

  const selectedProject = useMemo(
    () => projectsQuery.data?.find((project) => project.id === selectedProjectId) ?? null,
    [projectsQuery.data, selectedProjectId],
  );
  const activeProject = projectDetailQuery.data?.project ?? selectedProject;
  const selectedProjectSummary = activeProject?.id === selectedProjectId ? activeProject : selectedProject;
  const selectedProjectCanJumpToAnalysis = Boolean(selectedProjectSummary?.recording_count);
  const hasSelectedProject = Boolean(selectedProjectId);
  const activeViewportStage: WorkflowStage =
    workflowStage === 'projects' || !hasSelectedProject ? 'projects' : workflowStage;
  // The admin panel has the analysis page's columns, so it needs the same room.
  const viewportMinimum = workflowViewportMinimums[showUsers ? 'analysis' : activeViewportStage];
  const isViewportTooSmall =
    viewportSize.width < viewportMinimum.width || viewportSize.height < viewportMinimum.height;
  const viewportWarning =
    isViewportTooSmall && appPrefs.warnSmallWindow ? (
      <ViewportWarning
        currentHeight={viewportSize.height}
        currentWidth={viewportSize.width}
        minimumHeight={viewportMinimum.height}
        minimumWidth={viewportMinimum.width}
        onDismiss={() => updateAppPref('warnSmallWindow', false)}
      />
    ) : null;

  const selectedRecording = recordingDetailQuery.data ?? null;
  const selectedRun = runDetailQuery.data ?? null;
  const selectedRecordingSummary =
    projectRecordings.find((recording) => recording.id === selectedRecordingId) ?? null;
  const previewRecording =
    projectRecordings.find((recording) => recording.id === previewRecordingId) ?? null;

  async function refreshRecordingQueries(recordingId: string): Promise<void> {
    // one request: the tasks list and the selected video share the recording's entry
    await queryClient.invalidateQueries({ queryKey: ['recording', recordingId] });
  }

  async function refreshRunQueries(runId: string, recordingId: string): Promise<void> {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['run', runId] }),
      refreshRecordingQueries(recordingId),
    ]);
  }

  function updateAppPref<K extends keyof AppPreferences>(key: K, value: AppPreferences[K]) {
    setAppPrefs((prev) => {
      const next = { ...prev, [key]: value };
      saveAppPreferences(next);
      if (key === 'theme') applyThemeToDocument(next.theme);
      return next;
    });
  }

  useEffect(() => {
    if (!pendingTaskNavigation || !selectedRun || selectedRun.summary.id !== pendingTaskNavigation.runId) {
      return;
    }

    const anchorId =
      pendingTaskNavigation.anchorId === 'analysis-candidate-review' &&
      selectedRun.summary.status === 'completed' &&
      selectedRun.candidates.length > 0
        ? 'analysis-candidate-review'
        : 'analysis-run-detail';
    // A finished run opens where its review was left, when that was further than its first step (lib/lastStep.ts);
    // the review then says so (AnalysisScreen).
    const runId = selectedRun.summary.id;
    const back =
      selectedRun.summary.status === 'completed'
        ? stepToReturnTo(runId, selectedRun.candidates.map((candidate) => candidate.id))
        : null;

    if (pendingTaskNavigation.anchorId === null) {
      setReturnedTo(back ? { runId, candidateId: back, reached: false } : null);
      setPendingTaskNavigation(null);
      return;
    }

    window.setTimeout(() => {
      if (back && jumpToAnchor(`candidate-${back}`)) {
        setReturnedTo({ runId, candidateId: back, reached: true });
        return;
      }
      setReturnedTo(null);
      jumpToAnchor(anchorId);
    }, 0);
    setPendingTaskNavigation(null);
  }, [pendingTaskNavigation, selectedRun]);

  const effectiveProjectDefaultSettings = useMemo(
    () => applyLocalOcrAvailability(projectDefaultSettings),
    [projectDefaultSettings, selectedRecordingSummary?.fps, ocrAvailability],
  );
  const healthWarning = Boolean(healthQuery.data && healthQuery.data.missing_tools.length > 0);
  const projectsStatusMessage = !backendReady
    ? 'connecting to backend…'
    : projectsQuery.isLoading
      ? 'loading projects…'
      : projectsQuery.isError
        ? projectsQuery.error instanceof Error
          ? projectsQuery.error.message
          : 'Could not load projects.'
        : null;

  const presetText = useMemo(() => serializeRunPresetText(runSettings), [runSettings]);
  const uploadedImportItems = useMemo(() => getUploadedImportItems(importQueue), [importQueue]);
  const projectImportRows = useMemo(
    () => importQueue.filter((item) => item.projectId === null || item.projectId === selectedProjectId),
    [importQueue, selectedProjectId],
  );
  const projectImportsInFlight = useMemo(() => importsInFlight(importQueue, selectedProjectId), [importQueue, selectedProjectId]);
  // Done once a video is in, or on its way: uploads carry on while the analysis page is open.
  const canCompleteImport =
    uploadedImportItems.some((item) => item.projectId === selectedProjectId) || projectImportsInFlight.length > 0;
  // Until the project and its videos have answered, their lists show placeholders, not that they are empty.
  const analysisRecordingsLoading =
    workflowStage === 'analysis' &&
    Boolean(selectedProjectId) &&
    (!projectDetailQuery.data ||
      (pendingAnalysisProjectId === selectedProjectId && projectDetailQuery.data.recordings.length === 0));
  const analysisTasksLoading =
    analysisRecordingsLoading || (workflowStage === 'analysis' && analysisRecordingQueries.some((query) => query.isLoading));
  const analysisTaskItems = useMemo<AnalysisTaskItem[]>(() => {
    return projectRecordings
      .flatMap((recording, index) => {
        const detail = analysisRecordingQueries[index]?.data;
        return (detail?.runs ?? []).map((run) => ({ recording, run }));
      })
      .sort((left, right) => {
        const statusRankDelta = getAnalysisTaskStatusRank(left.run.status) - getAnalysisTaskStatusRank(right.run.status);
        if (statusRankDelta !== 0) {
          return statusRankDelta;
        }
        return new Date(right.run.created_at).getTime() - new Date(left.run.created_at).getTime();
      });
  }, [analysisRecordingQueries, projectRecordings]);

  useEffect(() => {
    if (ocrAvailability !== false) {
      return;
    }
    setRunSettingsState((current) => {
      const nextSettings = applyLocalOcrAvailability(current);
      return areRunSettingsEqual(current, nextSettings) ? current : nextSettings;
    });
  }, [ocrAvailability]);

  const latestRunByRecordingId = useMemo(() => {
    const nextMap = new Map<string, RunSummary>();
    analysisTaskItems.forEach((item) => {
      const existing = nextMap.get(item.recording.id);
      if (!existing || new Date(item.run.created_at).getTime() > new Date(existing.created_at).getTime()) {
        nextMap.set(item.recording.id, item.run);
      }
    });
    return nextMap;
  }, [analysisTaskItems]);
  const analysisTaskItemByRunId = useMemo(
    () => new Map(analysisTaskItems.map((item) => [item.run.id, item])),
    [analysisTaskItems],
  );
  const candidateSimilarityLinks = useMemo(() => {
    const links = new Map<string, SimilarLink>();
    if (!selectedRun) {
      return links;
    }

    const candidatesById = new Map(selectedRun.candidates.map((candidate) => [candidate.id, candidate]));
    const numbers = reviewNumbers(selectedRun.candidates, selectedRun.accepted_steps);
    const firstCandidateByGroup = new Map<string, CandidateFrame>();

    selectedRun.candidates.forEach((candidate) => {
      const directTarget = candidate.similar_to_candidate_id
        ? candidatesById.get(candidate.similar_to_candidate_id)
        : null;
      const groupedTarget =
        !directTarget && candidate.revisit_group_id
          ? firstCandidateByGroup.get(candidate.revisit_group_id)
          : null;
      const target = directTarget ?? groupedTarget;

      if (target && target.id !== candidate.id) {
        links.set(candidate.id, {
          targetId: `candidate-${target.id}`,
          label: `similar to ${numbers.get(target.id)?.name ?? 'an earlier step'}`,
        });
      } else {
        // Back on a screen that looks a little different now: scrolled, or with something changed on it.
        const again = returnsTo(candidate, selectedRun.candidates);
        if (again) links.set(candidate.id, { targetId: `candidate-${again.id}`, label: `same screen as ${numbers.get(again.id)?.name ?? 'an earlier step'}` });
      }

      if (candidate.revisit_group_id && !firstCandidateByGroup.has(candidate.revisit_group_id)) {
        firstCandidateByGroup.set(candidate.revisit_group_id, candidate);
      }
    });

    return links;
  }, [selectedRun]);

  const createProjectMutation = useMutation({
    mutationFn: createProject,
    onSuccess: (project) => {
      setProjectName('');
      openProject(project.id, 'import');
      queryClient.invalidateQueries({ queryKey: ['projects'] });
      queryClient.invalidateQueries({ queryKey: ['project', project.id] });
    },
    onError: (error: Error) => setAppError(error.message),
  });

  const updateProjectMutation = useMutation({
    mutationFn: ({ name, previousName, projectId }: { name: string; previousName: string; projectId: string }) =>
      updateProject(projectId, name, previousName),
    onSuccess: (project) => {
      queryClient.invalidateQueries({ queryKey: ['projects'] });
      queryClient.invalidateQueries({ queryKey: ['project', project.id] });
    },
    onError: (error: Error, { projectId }) => {
      if (isOutOfDate(error)) {
        void queryClient.invalidateQueries({ queryKey: ['projects'] });
        void queryClient.invalidateQueries({ queryKey: ['project', projectId] });
      }
      setAppError(refusalMessage(error));
    },
  });

  const saveRunSettingsMutation = useMutation({
    mutationFn: ({ projectId, settings }: { projectId: string | null; settings: RunSettings }) =>
      saveRunSettings(projectId, settings),
    onSuccess: (saved) => {
      rememberSavedRunSettings(saved);
      setSettingsFeedback(
        saved.project_id
          ? 'saved the current settings for this project.'
          : 'saved the current settings as universal defaults.',
      );
    },
    onError: (error: Error) => setAppError(error.message),
  });

  const carryOverReviewMutation = useMutation({
    mutationFn: ({ pairs, sourceRunId, targetRunId }: { pairs: Array<{ source_candidate_id: string; target_candidate_id: string }>; sourceRunId: string; targetRunId: string }) =>
      carryOverReview(targetRunId, sourceRunId, pairs),
    onSuccess: (result, { targetRunId }) => {
      const parts = [
        `${result.decisions} ${result.decisions === 1 ? 'decision' : 'decisions'}`,
        `${result.titles} ${result.titles === 1 ? 'title' : 'titles'}`,
        `${result.notes} ${result.notes === 1 ? 'note' : 'notes'}`,
        result.tags ? `tags on ${result.tags} ${result.tags === 1 ? 'step' : 'steps'}` : '',
        result.screen_choices ? `${result.screen_choices} screen ${result.screen_choices === 1 ? 'choice' : 'choices'}` : '',
        result.added_manual ? `${result.added_manual} ${result.added_manual === 1 ? 'step' : 'steps'} added by hand again` : '',
      ].filter(Boolean);
      setAnalysisActionMessage(
        `brought over ${parts.join(', ')}.${result.unmatched ? ` ${result.unmatched} reviewed ${result.unmatched === 1 ? 'step had' : 'steps had'} no match and stayed behind.` : ''}`,
      );
      void queryClient.invalidateQueries({ queryKey: ['run', targetRunId] });
      void queryClient.invalidateQueries({ queryKey: ['recording'] });
    },
    onError: (error: Error, { targetRunId }) => {
      if (isOutOfDate(error)) {
        void queryClient.invalidateQueries({ queryKey: ['run', targetRunId] });
        void queryClient.invalidateQueries({ queryKey: ['recording'] });
      }
      setAppError(refusalMessage(error));
    },
  });

  async function handleCarryOverReview(
    sourceRunId: string,
    targetRunId: string,
    pairs: Array<{ source_candidate_id: string; target_candidate_id: string }>,
  ): Promise<boolean> {
    clearAnalysisMessages();
    try {
      await carryOverReviewMutation.mutateAsync({ pairs, sourceRunId, targetRunId });
      return true;
    } catch {
      return false; // shown by onError
    }
  }

  // Back to the factory settings: forget the saved universal defaults and this project's, then use the factory ones.
  const restoreFactorySettingsMutation = useMutation({
    mutationFn: async ({ projectId }: { projectId: string | null }) => {
      await forgetRunSettings(null);
      if (projectId) await forgetRunSettings(projectId);
    },
    onSuccess: (_result, { projectId }) => {
      queryClient.setQueryData<SavedRunSettings[]>(SAVED_RUN_SETTINGS_KEY, (current = []) =>
        current.filter((item) => item.project_id !== null && item.project_id !== projectId),
      );
      applyAnalysisSettings(defaultRunSettings, 'restored the factory settings, and forgot the saved defaults.');
    },
    onError: (error: Error) => setAppError(error.message),
  });

  const deleteProjectMutation = useMutation({
    mutationFn: ({ projectId }: { projectId: string }) => deleteProject(projectId),
    onSuccess: (_result, variables) => {
      // The server drops the settings saved for it along with it.
      queryClient.setQueryData<SavedRunSettings[]>(SAVED_RUN_SETTINGS_KEY, (current) =>
        current?.filter((item) => item.project_id !== variables.projectId),
      );
      if (selectedProjectId === variables.projectId) {
        if (selectedRecordingId) {
          queryClient.removeQueries({ queryKey: ['recording', selectedRecordingId] });
        }
        if (previewRecordingId) {
          queryClient.removeQueries({ queryKey: ['recording', previewRecordingId] });
        }
        if (selectedRunId) {
          queryClient.removeQueries({ queryKey: ['run', selectedRunId] });
        }
        setSelectedProjectId(null);
        setProjectStage('projects');
        setPendingAnalysisProjectId(null);
        setSelectedRecordingId(null);
        setVideoListFocus(null);
        setSelectedRunId(null);
        setPreviewRecordingId(null);
      }
      queryClient.invalidateQueries({ queryKey: ['projects'] });
      queryClient.removeQueries({ queryKey: ['project', variables.projectId] });
      queryClient.removeQueries({ queryKey: ['coding-scheme', variables.projectId] });
      if (isVisitor(accountUser)) refreshSession();
    },
    onError: (error: Error, { projectId }) => {
      if (isOutOfDate(error)) {
        void queryClient.invalidateQueries({ queryKey: ['projects'] });
        void queryClient.invalidateQueries({ queryKey: ['project', projectId] });
      }
      setAppError(refusalMessage(error));
    },
  });

  const importRecordingMutation = useMutation({
    mutationFn: ({ file, filename, localId, projectId }: { file: File; filename?: string; localId: string; projectId: string }) => {
      const controller = new AbortController();
      uploadControllers.current.set(localId, controller);
      let shown = -1;
      // In a shared account the other browsers show this upload while it lasts, in steps of a tenth.
      const presenceKey = `upload:${localId}`;
      const announce = (progress: number) =>
        setPresence(presenceKey, { kind: 'uploading', project_id: projectId, name: filename || file.name, progress });
      announce(0);
      const options = {
        signal: controller.signal,
        onProgress: (fraction: number) => {
          // one update per whole percent is plenty
          const percent = Math.floor(fraction * 100);
          if (percent === shown) return;
          if (Math.floor(percent / 10) !== Math.floor(shown / 10)) announce(Math.floor(percent / 10) / 10);
          shown = percent;
          setImportQueue((current) =>
            current.map((item) => (item.localId === localId && item.status === 'uploading' ? { ...item, progress: fraction } : item)),
          );
        },
      };
      // A project file brings its videos with their runs, steps and phases; a video comes on its own.
      const sent = isProjectFile(file.name)
        ? importProjectFile(projectId, file, options)
        : importRecording(projectId, file, filename, options).then((recording) => [recording]);
      return sent.finally(() => {
        uploadControllers.current.delete(localId);
        setPresence(presenceKey, null);
      });
    },
    onSuccess: (recordings, variables) => {
      setImportQueue((current) => markProjectFileUploaded(current, variables.localId, recordings));
      if (isProjectFile(variables.file.name)) {
        queryClient.invalidateQueries({ queryKey: ['coding-scheme', variables.projectId] });
      }
      const [recording] = recordings;
      if (!recording) return;
      // The first video of a project becomes the selection; later ones do not take it from what is being worked on.
      if (recording.project_id === selectedProjectIdRef.current && !selectedRecordingIdRef.current) {
        setSelectedRecordingId(recording.id);
        focusVideoInTasks(recording.id);
        setSelectedRunId(null);
      }
      queryClient.invalidateQueries({ queryKey: ['projects'] });
      queryClient.invalidateQueries({ queryKey: ['project', recording.project_id] });
      for (const each of recordings) queryClient.invalidateQueries({ queryKey: ['recording', each.id] });
      // what a visitor account keeps has grown
      if (isVisitor(accountUser)) refreshSession();
    },
    onError: (error: Error, variables) => {
      if (isAbortError(error)) {
        // cancelled: the row goes
        setImportQueue((current) => current.filter((item) => item.localId !== variables.localId));
        return;
      }
      setAppError(error.message);
      setImportQueue((current) =>
        current.map((item) =>
          item.localId === variables.localId
            ? {
                ...item,
                status: 'error',
                progress: null,
                error: error.message,
              }
            : item,
        ),
      );
    },
  });

  // Closing or reloading the page would drop the videos (or the project file) still on their way: the browser asks first.
  const uploadsUnderWay =
    importQueue.some((item) => item.status === 'queued' || item.status === 'uploading') || projectFileUpload?.status === 'uploading';
  useEffect(() => {
    if (!uploadsUnderWay) {
      return;
    }
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [uploadsUnderWay]);

  // Chosen videos upload by themselves, one at a time, in the order they were chosen.
  useEffect(() => {
    const next = nextImportUpload(importQueue);
    if (!next?.file || !next.projectId) {
      return;
    }
    // A visitor account is told at once about a file that would be refused, rather than after sending it.
    const problem = uploadProblem(sessionUser, next.file, isProjectFile(next.file.name) ? 'project' : 'video');
    if (problem) {
      setImportQueue((current) =>
        current.map((item) => (item.localId === next.localId ? { ...item, status: 'error', progress: null, error: problem } : item)),
      );
      return;
    }
    setImportQueue((current) =>
      current.map((item) => (item.localId === next.localId ? { ...item, status: 'uploading', progress: 0, error: null } : item)),
    );
    importRecordingMutation.mutate({ projectId: next.projectId, file: next.file, filename: next.filename, localId: next.localId });
    // importRecordingMutation is stable enough: mutate() always runs the latest options
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [importQueue]);

  const updateRecordingMutation = useMutation({
    mutationFn: ({ filename, previousFilename, recordingId }: { filename: string; previousFilename: string; recordingId: string }) =>
      updateRecording(recordingId, filename, previousFilename),
    onSuccess: (recording) => {
      setImportQueue((current) =>
        current.map((item) =>
          item.recordingId === recording.id
            ? {
                ...item,
                filename: recording.filename,
              }
            : item,
        ),
      );
      queryClient.invalidateQueries({ queryKey: ['projects'] });
      queryClient.invalidateQueries({ queryKey: ['project', recording.project_id] });
      queryClient.invalidateQueries({ queryKey: ['recording', recording.id] });
    },
    onError: (error: Error, { recordingId }) => {
      if (isOutOfDate(error)) {
        void queryClient.invalidateQueries({ queryKey: ['projects'] });
        if (selectedProjectIdRef.current) {
          void queryClient.invalidateQueries({ queryKey: ['project', selectedProjectIdRef.current] });
        }
        void queryClient.invalidateQueries({ queryKey: ['recording', recordingId] });
      }
      setAppError(refusalMessage(error));
    },
  });

  const updateRunMutation = useMutation({
    mutationFn: ({ name, previousName, runId }: { name: string; previousName: string; runId: string }) =>
      updateRun(runId, name, previousName),
    onSuccess: (run) => {
      void queryClient.invalidateQueries({ queryKey: ['projects'] });
      return refreshRunQueries(run.id, run.recording_id);
    },
    onError: (error: Error, { runId }) => {
      if (isOutOfDate(error)) {
        const recordingId = analysisTaskItemByRunId.get(runId)?.run.recording_id ?? selectedRecordingIdRef.current;
        void queryClient.invalidateQueries({ queryKey: ['projects'] });
        void queryClient.invalidateQueries({ queryKey: ['run', runId] });
        if (recordingId) void refreshRecordingQueries(recordingId);
        else void queryClient.invalidateQueries({ queryKey: ['recording'] });
      }
    },
  });

  const duplicateRunMutation = useMutation({
    mutationFn: (runId: string) => duplicateRun(runId),
    onSuccess: async (run) => {
      rememberNewRun(run);
      setSelectedRecordingId(run.recording_id);
      setSelectedRunId(run.id);
      if (isVisitor(accountUser)) refreshSession();
      void queryClient.invalidateQueries({ queryKey: ['projects'] });
      if (selectedProjectId) void queryClient.invalidateQueries({ queryKey: ['project', selectedProjectId] });
      await refreshRunQueries(run.id, run.recording_id);
    },
    onError: (error: Error, runId) => {
      if (isOutOfDate(error)) {
        void queryClient.invalidateQueries({ queryKey: ['run', runId] });
        void queryClient.invalidateQueries({ queryKey: ['recording'] });
      }
      setAppError(refusalMessage(error));
    },
  });

  const deleteRecordingMutation = useMutation({
    mutationFn: ({ recordingId }: { localId?: string; recordingId: string }) => deleteRecording(recordingId),
    onSuccess: (_result, variables) => {
      if (isVisitor(accountUser)) refreshSession();
      setImportQueue((current) =>
        current.filter((item) => item.localId !== variables.localId && item.recordingId !== variables.recordingId),
      );
      if (selectedRecordingId === variables.recordingId) {
        setSelectedRecordingId(null);
        setVideoListFocus(null);
        setSelectedRunId(null);
        setPendingTaskNavigation(null);
      }
      queryClient.invalidateQueries({ queryKey: ['projects'] });
      queryClient.invalidateQueries({ queryKey: ['project', selectedProjectId] });
      queryClient.removeQueries({ queryKey: ['recording', variables.recordingId] });
    },
    onError: (error: Error, { recordingId }) => {
      if (isOutOfDate(error)) {
        void queryClient.invalidateQueries({ queryKey: ['projects'] });
        if (selectedProjectIdRef.current) {
          void queryClient.invalidateQueries({ queryKey: ['project', selectedProjectIdRef.current] });
        }
        void queryClient.invalidateQueries({ queryKey: ['recording', recordingId] });
      }
      setAppError(refusalMessage(error));
    },
  });

  const createRunMutation = useMutation({
    mutationFn: ({ recordingId, settings }: { recordingId: string; settings: RunSettings }) =>
      createRun(recordingId, settings),
    onSuccess: (run) => {
      rememberNewRun(run);
      setSelectedRunId(run.id);
      setLiveMessage('queued detection job.');
      void refreshRunQueries(run.id, run.recording_id);
    },
    onError: (error: Error, { recordingId }) => {
      if (isOutOfDate(error)) {
        void refreshRecordingQueries(recordingId);
      }
      setAppError(refusalMessage(error));
    },
  });

  const abortRunMutation = useMutation({
    mutationFn: abortRun,
    onSuccess: (run) => {
      void refreshRunQueries(run.id, run.recording_id);
    },
    onError: (error: Error, runId) => {
      if (isOutOfDate(error)) {
        void queryClient.invalidateQueries({ queryKey: ['run', runId] });
        void queryClient.invalidateQueries({ queryKey: ['recording'] });
      }
      setAppError(refusalMessage(error));
    },
  });

  const resetDatabaseMutation = useMutation({
    mutationFn: resetDatabase,
    onSuccess: () => {
      setSelectedProjectId(null);
      setSelectedRecordingId(null);
      setVideoListFocus(null);
      setSelectedRunId(null);
      setWorkflowStage('projects');
      queryClient.clear();
    },
    onError: (error: Error) => setAppError(error.message),
  });

  const recheckOcrMutation = useMutation({
    mutationFn: recheckOcr,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['health'] });
    },
    onError: (error: Error) => setAppError(error.message),
  });

  const readTextMutation = useMutation({
    mutationFn: ({ runId, stop }: { runId: string; stop: boolean }) => (stop ? stopReadingRunText(runId) : readRunText(runId)),
    onSuccess: (summary) => refreshRunQueries(summary.id, summary.recording_id),
    onError: (error: Error, { runId }) => {
      if (isOutOfDate(error)) {
        void queryClient.invalidateQueries({ queryKey: ['run', runId] });
        void queryClient.invalidateQueries({ queryKey: ['recording'] });
      }
      setAppError(refusalMessage(error));
    },
  });

  // A change to a step shows at once: the step is changed in the cached run before the server answers, and put back
  // if the server refuses it. What follows from it (the tasks list's counts, the accepted steps) is loaded once a
  // burst of changes is over, not after each one.
  const settlingRunsRef = useRef(new Map<string, string>());
  const settleTimerRef = useRef<number | undefined>(undefined);
  function refreshRunSoon(runId: string, recordingId: string) {
    settlingRunsRef.current.set(runId, recordingId);
    window.clearTimeout(settleTimerRef.current);
    settleTimerRef.current = window.setTimeout(() => {
      // a change still on its way schedules this again when it is done
      if (queryClient.isMutating({ mutationKey: CANDIDATE_UPDATE })) return;
      const due = [...settlingRunsRef.current];
      settlingRunsRef.current.clear();
      for (const [run, recording] of due) void refreshRunQueries(run, recording);
    }, SETTLE_MS);
  }
  useEffect(() => () => window.clearTimeout(settleTimerRef.current), []);

  /** The step as this browser has it, in whichever run it is cached. */
  function cachedCandidate(candidateId: string): CandidateFrame | null {
    for (const [, detail] of queryClient.getQueriesData<RunDetail>({ queryKey: ['run'] })) {
      const candidate = detail?.candidates?.find((item) => item.id === candidateId);
      if (candidate) return candidate;
    }
    return null;
  }

  const updateCandidateMutation = useMutation({
    mutationKey: CANDIDATE_UPDATE,
    mutationFn: ({ candidateId, payload }: { candidateId: string; payload: CandidateChanges }) =>
      updateCandidate(candidateId, payload),
    onMutate: async ({ candidateId, payload }) => {
      const before = cachedCandidate(candidateId);
      if (!before) return null;
      // a reload already on its way would bring the step back as it was
      await queryClient.cancelQueries({ queryKey: ['run', before.run_id] });
      queryClient.setQueryData<RunDetail>(['run', before.run_id], (detail) =>
        patchCandidate(detail, applyCandidateChanges(before, payload)),
      );
      return { before };
    },
    onSuccess: (candidate, { candidateId }) => {
      // The step as the server saved it, unless a later change to it is still on its way: that one shows already.
      const later = queryClient.isMutating({
        mutationKey: CANDIDATE_UPDATE,
        predicate: (mutation) => (mutation.state.variables as { candidateId?: string } | undefined)?.candidateId === candidateId,
      });
      if (later <= 1) queryClient.setQueryData<RunDetail>(['run', candidate.run_id], (detail) => patchCandidate(detail, candidate));
    },
    onSettled: (candidate, _error, _variables, context) => {
      const step = candidate ?? context?.before;
      if (step) refreshRunSoon(step.run_id, step.recording_id);
    },
    onError: (error: Error, { payload }, context) => {
      if (context?.before) {
        const { before } = context;
        queryClient.setQueryData<RunDetail>(['run', before.run_id], (detail) => patchCandidate(detail, before));
      }
      // Text saved elsewhere meanwhile is kept and shown here; this browser's text goes into the message,
      // and the run reloads at once so the other person's version is visible before trying again.
      const text = payload.title ?? payload.notes;
      if (isOutOfDate(error)) {
        const runId = context?.before?.run_id ?? selectedRunId;
        const recordingId = context?.before?.recording_id ?? selectedRecordingIdRef.current;
        if (runId && recordingId) void refreshRunQueries(runId, recordingId);
        else if (runId) void queryClient.invalidateQueries({ queryKey: ['run', runId] });
        if (runId) void queryClient.invalidateQueries({ queryKey: ['pathway', runId] });
        if (text) {
          setAppError(`${refusalMessage(error)} Your text: “${text}”`);
          return;
        }
      }
      setAppError(refusalMessage(error));
    },
  });

  const createManualCandidateMutation = useMutation({
    mutationFn: ({ runId, timestampMs }: { runId: string; timestampMs: number }) =>
      createManualCandidate(runId, timestampMs),
    onSuccess: async (candidate) => {
      setAnalysisActionMessage(`added manual step at ${candidate.timestamp_tc}.`);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['projects'] }),
        selectedProjectId ? queryClient.invalidateQueries({ queryKey: ['project', selectedProjectId] }) : Promise.resolve(),
        refreshRunQueries(candidate.run_id, candidate.recording_id),
      ]);
    },
    onError: (error: Error, { runId }) => {
      if (isOutOfDate(error)) {
        void queryClient.invalidateQueries({ queryKey: ['run', runId] });
        void queryClient.invalidateQueries({ queryKey: ['pathway', runId] });
        void queryClient.invalidateQueries({ queryKey: ['recording'] });
      }
      setAppError(refusalMessage(error));
    },
  });

  const createManualRunMutation = useMutation({
    mutationFn: (recordingId: string) => createManualRun(recordingId),
    onSuccess: async (run) => {
      rememberNewRun(run);
      setSelectedRunId(run.id);
      await refreshRunQueries(run.id, run.recording_id);
    },
    onError: (error: Error, recordingId) => {
      if (isOutOfDate(error)) {
        void refreshRecordingQueries(recordingId);
      }
      setAppError(refusalMessage(error));
    },
  });

  function rememberNewRun(run: RunSummary) {
    queryClient.setQueriesData<RecordingDetail>({ queryKey: ['recording', run.recording_id] }, (current) => {
      if (!current || current.runs.some(({ id }) => id === run.id)) return current;
      return { ...current, runs: [run, ...current.runs] };
    });
  }

  const exportRunMutation = useMutation({
    mutationFn: async ({
      downloadName,
      include,
      mode,
      runId,
    }: {
      downloadName?: string;
      include?: ReturnType<typeof exportIncludeForRequest>;
      mode: ExportMode;
      runId: string;
    }) => {
      const bundle = await exportRun(runId, mode, include);
      await downloadExportBundle(bundle, downloadName);
      return { runId, itemCount: bundle.item_count };
    },
    onSuccess: ({ runId }) => {
      const task = analysisTaskItemByRunId.get(runId);
      if (task) {
        void refreshRunQueries(runId, task.run.recording_id);
      }
    },
    onError: (error: Error, { runId }) => {
      if (isOutOfDate(error)) {
        void queryClient.invalidateQueries({ queryKey: ['run', runId] });
        void queryClient.invalidateQueries({ queryKey: ['recording'] });
      }
      setAppError(refusalMessage(error));
    },
  });

  async function waitForRunToLeaveActiveState(runId: string): Promise<RunDetail> {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const run = await getRun(runId);
      if (!activeRunStatuses.includes(run.summary.status)) {
        return run;
      }
      await sleep(1000);
    }
    throw new Error('Timed out while waiting for the task to stop.');
  }

  function focusVideoInTasks(recordingId: string | null) {
    if (!recordingId) {
      setVideoListFocus(null);
      return;
    }
    setVideoListFocus((current) => ({ recordingId, nonce: (current?.nonce ?? 0) + 1 }));
  }

  function clearAnalysisMessages() {
    setAppError('');
    setAnalysisActionMessage('');
  }

  function openProject(projectId: string, targetStage: ProjectEntryTarget) {
    setSelectedProjectId(projectId);
    setPendingAnalysisProjectId(targetStage === 'analysis' ? projectId : null);
    setSelectedRecordingId(null);
    setVideoListFocus(null);
    setSelectedRunId(null);
    setPendingTaskNavigation(null);
    setPreviewRecordingId(null);
    setWorkflowStage(targetStage);
    clearAnalysisMessages();
  }

  /** Bring a project back from its file, as a project of its own; once it is in, it opens, unless another project
   *  was opened meanwhile. */
  function handleImportProjectFile(file: File) {
    if (projectFileUpload?.status === 'uploading') return;
    const failed = (error: string) => setProjectFileUpload({ name: file.name, status: 'error', progress: null, error });
    if (!isProjectFile(file.name)) {
      failed('not a project file: choose a .stepthrough.zip.');
      return;
    }
    const problem = uploadProblem(sessionUser, file, 'project');
    if (problem) {
      failed(problem);
      return;
    }
    clearAnalysisMessages();
    const controller = new AbortController();
    projectFileController.current = controller;
    setProjectFileUpload({ name: file.name, status: 'uploading', progress: 0, error: null });
    // In a shared account the other browsers show this import on their list of projects, in steps of a tenth.
    const presenceKey = 'import-project';
    let shownTenth = 0;
    setPresence(presenceKey, { kind: 'importing_project', name: file.name, progress: 0 });
    importProjectFromFile(file, {
      signal: controller.signal,
      onProgress: (fraction) => {
        setProjectFileUpload((current) => (current?.status === 'uploading' ? { ...current, progress: fraction } : current));
        const tenth = Math.floor(fraction * 10);
        if (tenth !== shownTenth) {
          shownTenth = tenth;
          setPresence(presenceKey, { kind: 'importing_project', name: file.name, progress: tenth / 10 });
        }
      },
    })
      .then((project) => {
        setProjectFileUpload(null);
        void queryClient.invalidateQueries({ queryKey: ['projects'] });
        if (isVisitor(accountUser)) refreshSession();
        if (workflowStageRef.current === 'projects') openProject(project.id, project.recording_count > 0 ? 'analysis' : 'import');
      })
      .catch((error: unknown) => {
        if (isAbortError(error)) {
          setProjectFileUpload(null);
          return;
        }
        failed(error instanceof Error ? error.message.toLocaleLowerCase() : 'the project file could not be imported.');
      })
      .finally(() => {
        setPresence(presenceKey, null);
        if (projectFileController.current === controller) projectFileController.current = null;
      });
  }

  function handleCreateProject(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!projectName.trim()) {
      return;
    }
    clearAnalysisMessages();
    createProjectMutation.mutate(projectName.trim());
  }

  /** Select a video, with its latest run: the page stays where it is. */
  function handleSelectRecording(recordingId: string) {
    const latestRun = latestRunByRecordingId.get(recordingId) ?? null;
    setSelectedRecordingId(recordingId);
    focusVideoInTasks(recordingId);
    setSelectedRunId(latestRun?.id ?? null);
    setPendingTaskNavigation(latestRun ? { runId: latestRun.id, anchorId: null } : null);
  }

  function handlePreviewRecording(recordingId: string) {
    setPreviewRecordingId((current) => {
      const nextRecordingId = current === recordingId ? null : recordingId;
      if (nextRecordingId) {
        jumpToAnalysisAnchor('analysis-video-preview');
      }
      return nextRecordingId;
    });
  }

  function handleStartAnalysisRun() {
    if (!selectedRecordingId) {
      return;
    }
    clearAnalysisMessages();
    createRunMutation.mutate({
      recordingId: selectedRecordingId,
      settings: applyLocalOcrAvailability(runSettings),
    });
  }

  function rememberSavedRunSettings(saved: SavedRunSettings) {
    queryClient.setQueryData<SavedRunSettings[]>(SAVED_RUN_SETTINGS_KEY, (current = []) => [
      ...current.filter((item) => item.project_id !== saved.project_id),
      saved,
    ]);
  }

  function handleSaveProjectDefault() {
    if (!selectedProjectId) {
      return;
    }
    saveRunSettingsMutation.mutate({ projectId: selectedProjectId, settings: applyLocalOcrAvailability(runSettings) });
  }

  function handleSaveUniversalDefault() {
    saveRunSettingsMutation.mutate({ projectId: null, settings: applyLocalOcrAvailability(runSettings) });
  }

  function applyAnalysisSettings(nextSettings: RunSettings, feedback: string) {
    setRunSettings(sanitizeRunSettings(applyLocalOcrAvailability(nextSettings)));
    setSettingsFeedback(feedback);
  }

  function handleResetToProjectDefaults() {
    applyAnalysisSettings(effectiveProjectDefaultSettings, "reset the current settings to this project's defaults.");
  }

  function handleResetToUniversalDefaults() {
    applyAnalysisSettings(universalDefaultSettings, 'reset the current settings to the universal defaults.');
  }

  async function handleRestoreFactorySettings(): Promise<boolean> {
    const others = (savedRunSettings ?? []).filter((item) => item.project_id !== null && item.project_id !== selectedProjectId).length;
    const confirmed = await confirm({
      message: "restore stepthrough's factory settings?",
      detail: [
        `this forgets the settings you saved as universal defaults${selectedProjectId ? ' and for this project' : ''}.`,
        others ? `settings saved for ${others} other ${others === 1 ? 'project stay' : 'projects stay'}.` : '',
      ].filter(Boolean).join(' '),
      confirmLabel: 'restore',
    });
    if (!confirmed) {
      return false;
    }
    try {
      await restoreFactorySettingsMutation.mutateAsync({ projectId: selectedProjectId });
      return true;
    } catch {
      return false;
    }
  }

  function handleApplyImportedPreset(settings: RunSettings) {
    applyAnalysisSettings(settings, 'applied preset text to the active analysis parameters.');
  }

  async function handleCreateManualRunCandidate(runId: string, timestampMs: number) {
    clearAnalysisMessages();
    return createManualCandidateMutation.mutateAsync({ runId, timestampMs });
  }

  async function handleCreateManualRun(recordingId: string) {
    clearAnalysisMessages();
    setSelectedRecordingId(recordingId);
    return createManualRunMutation.mutateAsync(recordingId);
  }

  /** Ask before deleting a recording: it takes every run, screenshot and export made from it along. */
  function confirmRecordingDeletion(filename: string): Promise<boolean> {
    return confirm({
      message: `delete ${filename}?`,
      detail: 'every run, screenshot and export made from it goes too. this cannot be undone.',
      confirmLabel: 'delete',
      danger: true,
    });
  }

  async function confirmDeleteRecording(recordingId: string, filename: string): Promise<boolean> {
    if (!(await confirmRecordingDeletion(filename))) {
      return false;
    }
    clearAnalysisMessages();
    try {
      await deleteRecordingMutation.mutateAsync({ recordingId });
      return true;
    } catch {
      return false;
    }
  }

  async function confirmDeleteProject(projectId: string, projectName: string): Promise<boolean> {
    const target =
      (activeProject?.id === projectId ? activeProject : null) ??
      projectsQuery.data?.find((project) => project.id === projectId) ??
      null;
    const sharedProject = isShared || (target !== null && target.member_count > 1);
    const confirmed = await confirm({
      // In a shared account, or a project shared with others, everyone who can open it loses it too.
      ...(sharedProject
        ? {
            message: `are you sure you want to delete the project ${projectName}?`,
            detail:
              'only do so if this is your own project: it goes for everyone who can open it, with every recording, ' +
              'run, screenshot and export in it. this cannot be undone.',
          }
        : {
            message: `delete ${projectName}?`,
            detail: 'every recording, run, screenshot and export in it goes too. this cannot be undone.',
          }),
      confirmLabel: 'delete',
      danger: true,
    });
    if (!confirmed) {
      return false;
    }
    clearAnalysisMessages();
    try {
      await deleteProjectMutation.mutateAsync({ projectId });
      return true;
    } catch {
      return false;
    }
  }

  /** The whole project as one file, videos included (backend/app/project_file.py): the browser's own download.
   *  A file larger than this server takes back is said so first, as it could only be kept, not brought back here. */
  async function downloadProjectFile(projectId: string): Promise<boolean> {
    try {
      const size = await getProjectFileSize(projectId);
      if (
        size.bytes > size.limit_bytes &&
        !(await confirm({
          message: `this file is about ${formatSize(size.bytes)}, more than this server takes in (${formatSize(size.limit_bytes)}).`,
          detail: 'you can keep it, but bringing it back here needs a larger limit, or a video less.',
          confirmLabel: 'download anyway',
        }))
      ) {
        return false;
      }
    } catch {
      // without an answer about its size, the download itself still works
    }
    triggerDownload(projectFileUrl(projectId));
    return true;
  }

  async function handleRenameProject(projectId: string, name: string, previousName: string) {
    clearAnalysisMessages();
    await updateProjectMutation.mutateAsync({ name, previousName, projectId });
  }

  async function handleRenameRecording(recordingId: string, filename: string, previousFilename: string) {
    clearAnalysisMessages();
    await updateRecordingMutation.mutateAsync({ filename, previousFilename, recordingId });
  }

  async function handleRenameRun(runId: string, name: string, previousName: string) {
    clearAnalysisMessages();
    // a refusal (renamed in another browser meanwhile) is shown next to the name, where the rename was typed
    await updateRunMutation.mutateAsync({ name, previousName, runId });
  }

  async function handleDuplicateRun(runId: string) {
    clearAnalysisMessages();
    try {
      await duplicateRunMutation.mutateAsync(runId);
    } catch {
      // the mutation's onError has shown why
    }
  }

  async function handleRenameImportItem(localId: string, filename: string, previousFilename: string) {
    const queueItem = importQueue.find((item) => item.localId === localId);
    if (!queueItem) {
      return;
    }

    if (queueItem.recordingId) {
      await handleRenameRecording(queueItem.recordingId, filename, previousFilename);
      return;
    }

    setImportQueue((current) =>
      current.map((item) =>
        item.localId === localId
          ? {
              ...item,
              filename,
            }
          : item,
      ),
    );
  }

  function setProjectStage(stage: WorkflowStage) {
    if (stage === 'projects') {
      setPendingAnalysisProjectId(null);
      setWorkflowStage('projects');
      return;
    }
    if (!selectedProjectId) {
      return;
    }

    if (workflowStage === 'projects') {
      if (stage === 'analysis' && !selectedProjectCanJumpToAnalysis) {
        return;
      }
      openProject(selectedProjectId, stage);
      return;
    }

    if (stage === 'import') {
      setPendingAnalysisProjectId(null);
      setPendingTaskNavigation(null);
      setWorkflowStage('import');
      return;
    }

    void handleNavigateToAnalysis(true);
  }

  function jumpToAnalysisAnchor(anchorId: string) {
    if (typeof window === 'undefined') {
      return;
    }
    window.setTimeout(() => jumpToAnchor(anchorId), 0);
  }

  /** Open a run; without an anchor to go to, the page stays where it is. */
  function handleSelectTaskRun(
    recordingId: string,
    runId: string,
    anchorId: PendingTaskNavigation['anchorId'] = null,
  ) {
    setSelectedRecordingId(recordingId);
    setSelectedRunId(runId);
    setPendingTaskNavigation({ runId, anchorId });
  }

  /** Go to the step the review of the open run was left at. */
  function handleGoToLeftStep() {
    if (returnedTo && jumpToAnchor(`candidate-${returnedTo.candidateId}`)) {
      setReturnedTo({ ...returnedTo, reached: true });
    }
  }

  function handleImportFileSelection(files: FileList | File[]) {
    if (!selectedProjectId) {
      return;
    }
    const { ignoredCount, queueItems } = collectImportQueueItems(importQueue, files, selectedProjectId);
    if (!queueItems.length && ignoredCount === 0) {
      return;
    }
    if (queueItems.length > 0) {
      setImportQueue((current) => [...current, ...queueItems]);
    }
    if (ignoredCount > 0) {
      setImportSelectionFeedback(
        `${ignoredCount} duplicate ${ignoredCount === 1 ? 'video was' : 'videos were'} ignored.`,
      );
    } else {
      setImportSelectionFeedback('');
    }
  }

  function handleQuickImportDrop(files: FileList | File[]) {
    if (!selectedProjectId) {
      return;
    }

    const { ignoredCount, queueItems } = collectImportQueueItems(importQueue, files, selectedProjectId);
    if (!queueItems.length && ignoredCount === 0) {
      return;
    }

    clearAnalysisMessages();

    if (!queueItems.length) {
      setAnalysisActionMessage(
        `${ignoredCount} duplicate ${ignoredCount === 1 ? 'video was' : 'videos were'} ignored.`,
      );
      return;
    }

    setImportQueue((current) => [...current, ...queueItems]);
    setAnalysisActionMessage(
      `importing ${queueItems.length} ${queueItems.length === 1 ? 'video' : 'videos'}${
        ignoredCount > 0
          ? ` · ignored ${ignoredCount} duplicate ${ignoredCount === 1 ? 'file' : 'files'}`
          : ''
      }.`,
    );
  }

  /** Try a failed upload again: back in the queue. */
  function handleRetryImportItem(localId: string) {
    clearAnalysisMessages();
    setImportQueue((current) =>
      current.map((item) =>
        item.localId === localId && item.status === 'error' && item.file
          ? { ...item, status: 'queued', progress: null, error: null }
          : item,
      ),
    );
  }

  /**
   * The row's one action besides retry: cancel a video on its way (waiting or uploading), remove one that failed,
   * or delete an uploaded recording with everything made from it.
   */
  async function handleDeleteImportItem(localId: string) {
    const queueItem = importQueue.find((item) => item.localId === localId);
    if (!queueItem) {
      return;
    }
    if (queueItem.status === 'uploading') {
      // the row goes when the request has stopped (onError); a request that had already finished on the server
      // still becomes a recording, and shows up with the next reload of the project
      uploadControllers.current.get(localId)?.abort();
      return;
    }
    if (queueItem.recordingId) {
      if (!(await confirmRecordingDeletion(queueItem.filename))) {
        return;
      }
      deleteRecordingMutation.mutate({ localId, recordingId: queueItem.recordingId });
      return;
    }
    setImportQueue((current) => current.filter((item) => item.localId !== localId));
  }

  async function handleNavigateToAnalysis(promptWhenEmpty: boolean) {
    if (!selectedProjectId) {
      return;
    }
    const uploadedRows = getUploadedImportItems(importQueue).filter((item) => item.projectId === selectedProjectId);
    const inFlight = importsInFlight(importQueue, selectedProjectId);
    if (!uploadedRows.length && !inFlight.length) {
      if (!promptWhenEmpty) {
        return;
      }
      const confirmed = await confirm({
        message: 'continue without any uploaded videos?',
        detail: 'analysis is usually most useful after at least one uploaded video.',
      });
      if (!confirmed) {
        return;
      }
    }
    const failed = importQueue.filter((item) => item.projectId === selectedProjectId && item.status === 'error');
    if (
      failed.length &&
      !(await confirm({
        message: `${failed.length} ${failed.length === 1 ? 'video' : 'videos'} could not be uploaded.`,
        detail: 'continue without them? you can upload them again later.',
      }))
    ) {
      return;
    }

    const nextRecordingId =
      uploadedRows[uploadedRows.length - 1]?.recordingId ?? projectDetailQuery.data?.recordings[0]?.id ?? null;
    setPendingAnalysisProjectId(null);
    // Failed rows go; uploads still on their way carry on and join the videos column when they are in.
    setImportQueue((current) => current.filter((item) => item.status !== 'error' || item.projectId !== selectedProjectId));
    setSelectedRecordingId(nextRecordingId);
    focusVideoInTasks(nextRecordingId);
    setSelectedRunId(null);
    setPendingTaskNavigation(null);
    setWorkflowStage('analysis');
  }

  function handleChangeExportParts(next: ExportPartsSelection) {
    saveExportParts(next);
    setExportParts(next);
  }

  async function handleExportRun(runId: string, mode: ExportMode, downloadName?: string): Promise<number> {
    clearAnalysisMessages();
    const include = exportIncludeForRequest(exportParts);
    const { itemCount } = await exportRunMutation.mutateAsync({ downloadName, include, mode, runId });
    const base = mode === 'accepted' ? 'exported accepted steps' : 'exported all steps';
    setAnalysisActionMessage(`${formatExportMessage(base, exportParts)}.`);
    return itemCount;
  }

  /** A coding scheme's codebook: a run's own from its export menu, else the project's first. */
  async function handleDownloadCodebook(schemeId?: string | null): Promise<void> {
    if (!selectedProjectId) return;
    clearAnalysisMessages();
    try {
      await downloadCodebook(selectedProjectId, schemeId);
      setAnalysisActionMessage('downloaded the codebook.');
    } catch (error) {
      setAppError(error instanceof Error ? error.message : 'Could not download the codebook.');
    }
  }

  async function handleDownloadPathwayTables(runId: string, mode: ExportMode): Promise<void> {
    clearAnalysisMessages();
    try {
      await downloadPathwayTables(runId, mode);
      setAnalysisActionMessage('downloaded the pathway tables.');
    } catch (error) {
      setAppError(error instanceof Error ? error.message : 'Could not download the pathway tables.');
    }
  }

  async function handleBulkUpdateCandidates(
    runId: string,
    recordingId: string,
    candidateIds: string[],
    status: CandidateStatus,
  ): Promise<string[]> {
    const uniqueCandidateIds = Array.from(new Set(candidateIds));
    if (!uniqueCandidateIds.length) {
      return [];
    }

    clearAnalysisMessages();

    // Shown at once; a refusal is put right by the reload below.
    await queryClient.cancelQueries({ queryKey: ['run', runId] });
    queryClient.setQueryData<RunDetail>(['run', runId], (detail) => withCandidateStatuses(detail, uniqueCandidateIds, status));

    // One request for all of them: one change to the task, whoever else is working on it.
    let failure: unknown = null;
    try {
      await setCandidateStatuses(runId, uniqueCandidateIds, status);
    } catch (error) {
      failure = error;
    }
    const failedCandidateIds = failure ? uniqueCandidateIds : [];

    await refreshRunQueries(runId, recordingId);

    const successCount = uniqueCandidateIds.length - failedCandidateIds.length;
    if (successCount > 0) {
      const steps = `${successCount} ${successCount === 1 ? 'step' : 'steps'}`;
      setAnalysisActionMessage(
        status === 'accepted' ? `accepted ${steps}.` : status === 'rejected' ? `rejected ${steps}.` : `reset ${steps} to undecided.`,
      );
    }
    if (failedCandidateIds.length > 0) {
      // Deleted: the page may have said so by now, and in more detail.
      if (isGone(failure)) setAppError((current) => current || refusalMessage(failure as Error));
      else setAppError(
        failure instanceof ApiError && (failure.status === 409 || failure.status === 422)
          ? failure.message
          : `Could not update ${
              failedCandidateIds.length === 1 ? '1 selected candidate' : `${failedCandidateIds.length} selected candidates`
            }.`,
      );
    }

    return failedCandidateIds;
  }

  /** A change to each of several steps, in their order, and then one look at the result. */
  async function handleUpdateCandidates(runId: string, recordingId: string, changes: Array<[string, CandidateChanges]>): Promise<void> {
    clearAnalysisMessages();
    let done = 0;
    try {
      for (const [candidateId, payload] of changes) {
        await updateCandidate(candidateId, payload);
        done += 1;
      }
      setAnalysisActionMessage(`changed ${done} ${done === 1 ? 'step' : 'steps'}.`);
    } catch (error) {
      const reason = error instanceof Error ? refusalMessage(error) : 'Could not update the selected steps.';
      setAppError(done ? `${reason} ${done} of ${changes.length} steps were changed.` : reason);
    } finally {
      await refreshRunQueries(runId, recordingId);
    }
  }

  async function handleExportTaskRuns(runIds: string[]): Promise<{ exported: number; failed: number }> {
    const uniqueRunIds = Array.from(new Set(runIds));
    const tasks = uniqueRunIds
      .map((runId) => analysisTaskItemByRunId.get(runId))
      .filter((item): item is AnalysisTaskItem => Boolean(item));
    const completedTasks = tasks.filter((item) => item.run.status === 'completed');
    const skippedCount = tasks.length - completedTasks.length;

    clearAnalysisMessages();
    if (!completedTasks.length) {
      setAppError('Only completed tasks can be exported.');
      return { exported: 0, failed: 0 };
    }

    setBulkExportPending(true);
    const include = exportIncludeForRequest(exportParts);
    try {
      const results = await Promise.allSettled(
        completedTasks.map(async (item) => {
          const bundle = await exportRun(item.run.id, 'auto', include);
          await refreshRunQueries(item.run.id, item.run.recording_id);
          await downloadExportBundle(bundle);
          return item.run.id;
        }),
      );

      let successCount = 0;
      const failures: string[] = [];
      results.forEach((result, index) => {
        if (result.status === 'fulfilled') {
          successCount += 1;
          return;
        }
        failures.push(
          `${completedTasks[index].recording.filename}: ${
            result.reason instanceof Error ? result.reason.message : 'Export failed.'
          }`,
        );
      });

      if (successCount > 0) {
        const skipSuffix = skippedCount
          ? ` skipped ${skippedCount} non-completed ${skippedCount === 1 ? 'task' : 'tasks'}.`
          : '';
        const base = `exported ${successCount} ${successCount === 1 ? 'task' : 'tasks'}`;
        setAnalysisActionMessage(`${formatExportMessage(base, exportParts)}.${skipSuffix}`);
      }
      if (failures.length > 0) {
        setAppError(
          `Could not export ${failures.length === 1 ? 'a task' : `${failures.length} tasks`}: ${failures.join(' · ')}`,
        );
      }
      return { exported: successCount, failed: failures.length };
    } finally {
      setBulkExportPending(false);
    }
  }

  async function handleDeleteSelectedRuns(runIds: string[]): Promise<string[] | null> {
    const uniqueRunIds = Array.from(new Set(runIds));
    const tasks = uniqueRunIds
      .map((runId) => analysisTaskItemByRunId.get(runId))
      .filter((item): item is AnalysisTaskItem => Boolean(item));

    if (!tasks.length) {
      return [];
    }

    const activeTasks = tasks.filter((item) => activeRunStatuses.includes(item.run.status));
    const singleRunLabel = tasks.length === 1 ? formatRunTitle(tasks[0].run) : null;
    const confirmCopy = singleRunLabel
      ? activeTasks.length
        ? `delete ${singleRunLabel}? this active task will be ended first, then deleted.`
        : `delete ${singleRunLabel}?`
      : activeTasks.length
        ? `delete ${tasks.length} tasks? ${activeTasks.length} active ${
            activeTasks.length === 1 ? 'task will' : 'tasks will'
          } be ended first, then deleted.`
        : `delete ${tasks.length} tasks?`;
    if (!(await confirm({ message: confirmCopy, confirmLabel: 'delete', danger: true }))) {
      return null;
    }

    clearAnalysisMessages();
    setBulkDeletePending(true);

    const failedRunIds = new Set<string>();
    const failures: string[] = [];
    let deletedCount = 0;

    try {
      if (activeTasks.length > 0) {
        const abortResults = await Promise.allSettled(
          activeTasks.map(async (item) => {
            const run = await abortRun(item.run.id);
            await refreshRunQueries(run.id, run.recording_id);
            return run.id;
          }),
        );

        abortResults.forEach((result, index) => {
          if (result.status === 'fulfilled') {
            return;
          }
          failedRunIds.add(activeTasks[index].run.id);
          failures.push(
            `${activeTasks[index].recording.filename}: ${
              result.reason instanceof Error ? result.reason.message : 'Could not end the task before deleting it.'
            }`,
          );
        });

        const waitingTasks = activeTasks.filter((item) => !failedRunIds.has(item.run.id));
        const waitResults = await Promise.allSettled(
          waitingTasks.map(async (item) => {
            const run = await waitForRunToLeaveActiveState(item.run.id);
            await refreshRunQueries(run.summary.id, run.summary.recording_id);
            return run.summary.id;
          }),
        );

        waitResults.forEach((result, index) => {
          if (result.status === 'fulfilled') {
            return;
          }
          failedRunIds.add(waitingTasks[index].run.id);
          failures.push(
            `${waitingTasks[index].recording.filename}: ${
              result.reason instanceof Error ? result.reason.message : 'Timed out waiting for the task to stop.'
            }`,
          );
        });
      }

      const deletableTasks = tasks.filter((item) => !failedRunIds.has(item.run.id));
      const deleteResults = await Promise.allSettled(
        deletableTasks.map(async (item) => {
          await deleteRun(item.run.id).catch((error: unknown) => {
            // deleted by someone else meanwhile: gone is what was asked for
            if (!isGone(error)) throw error;
          });
          if (selectedRunId === item.run.id) {
            setSelectedRunId(null);
            setPendingTaskNavigation(null);
          }
          await refreshRecordingQueries(item.run.recording_id);
          queryClient.removeQueries({ queryKey: ['run', item.run.id] });
          return item.run.id;
        }),
      );

      deleteResults.forEach((result, index) => {
        if (result.status === 'fulfilled') {
          deletedCount += 1;
          return;
        }
        failedRunIds.add(deletableTasks[index].run.id);
        failures.push(
          `${deletableTasks[index].recording.filename}: ${
            result.reason instanceof Error ? result.reason.message : 'Delete failed.'
          }`,
        );
      });

      if (selectedProjectId) {
        await queryClient.invalidateQueries({ queryKey: ['project', selectedProjectId] });
      }
      if (failedRunIds.size > 0) {
        await queryClient.invalidateQueries({ queryKey: ['recording'] });
      }
      await queryClient.invalidateQueries({ queryKey: ['projects'] });

      if (deletedCount > 0) {
        setAnalysisActionMessage(`deleted ${deletedCount} ${deletedCount === 1 ? 'task' : 'tasks'}.`);
      }
      if (failures.length > 0) {
        setAppError(
          `Could not delete ${failures.length === 1 ? 'a task' : `${failures.length} tasks`}: ${failures.join(' · ')}`,
        );
      }

      return tasks.filter((item) => failedRunIds.has(item.run.id)).map((item) => item.run.id);
    } finally {
      setBulkDeletePending(false);
    }
  }

  async function handleLogOut() {
    setIsLoggingOut(true);
    try {
      await logOut();
    } catch {
      // Already logged out (or the backend is gone): the login page is still the right place.
    } finally {
      setIsLoggingOut(false);
    }
    setCornerPanel(null);
    onSessionChange({ mode: 'password', user: null });
  }

  function handleOpenGuide(guide: AppGuide) {
    setCornerPanel(null);
    setOpenGuide(guide);
    if (guide === 'pathways') track({ kind: 'tutorial_opened', from: 'about' });
  }

  function handleOpenUsers() {
    setCornerPanel(null);
    setShowUsers(true);
  }

  function openNewProjectDialog() {
    setCornerPanel(null);
    setNewProjectDialogOpen(true);
  }

  function openShareDialog(projectId: string) {
    setCornerPanel(null);
    setShareProjectId(projectId);
  }

  function openJoinCodeScreen(raw: string | null = null) {
    setCornerPanel(null);
    setManualJoin({ raw });
  }

  function handleLeftProject(projectId: string) {
    setShareProjectId(null);
    setShowUsers(false);
    if (selectedProjectId === projectId) {
      if (selectedRecordingId) {
        queryClient.removeQueries({ queryKey: ['recording', selectedRecordingId] });
      }
      if (previewRecordingId) {
        queryClient.removeQueries({ queryKey: ['recording', previewRecordingId] });
      }
      if (selectedRunId) {
        queryClient.removeQueries({ queryKey: ['run', selectedRunId] });
      }
      setSelectedProjectId(null);
      setPendingAnalysisProjectId(null);
      setSelectedRecordingId(null);
      setVideoListFocus(null);
      setSelectedRunId(null);
      setPendingTaskNavigation(null);
      setPreviewRecordingId(null);
    }
    setWorkflowStage('projects');
  }

  async function handleCreateNamedProject(name: string): Promise<Project> {
    clearAnalysisMessages();
    const project = await createProjectMutation.mutateAsync(name);
    setShowUsers(false);
    setNewProjectDialogOpen(false);
    return project;
  }

  function openImportProjectChooser() {
    setCornerPanel(null);
    menuProjectFileInputRef.current?.click();
  }

  function openImportVideosChooser() {
    setCornerPanel(null);
    importVideosFileInputRef.current?.click();
  }

  // The command bar's commands of every page (lib/commands.ts); the screens add their own while they are shown.
  const commandProjects = projectsQuery.data ?? [];
  const shareableProjects = commandProjects.filter(canOpenSharing);
  const deletableProjects = commandProjects.filter(canDeleteProject);
  const projectChoices = () => commandProjects.map((project) => ({
    value: project.name,
    note: `${project.recording_count} ${project.recording_count === 1 ? 'video' : 'videos'}`,
  }));
  const shareProjectChoices = () => shareableProjects.map((project) => ({
    value: project.name,
    note:
      describeSharing(project) ??
      `${project.recording_count} ${project.recording_count === 1 ? 'video' : 'videos'}`,
  }));
  const deleteProjectChoices = () => deletableProjects.map((project) => ({
    value: project.name,
    note: `${project.recording_count} ${project.recording_count === 1 ? 'video' : 'videos'}`,
  }));
  function namedProject(name: string): Project | { problem: string } {
    const [project, duplicate] = commandProjects.filter((entry) => entry.name === name);
    if (duplicate) return { problem: `more than one project is named ${name}. choose it from the projects list` };
    return project ?? { problem: `there is no project called ${name}` };
  }
  function resolveShareProject(name: string): Project | { problem: string } {
    const project = name ? namedProject(name) : selectedProjectSummary;
    if (!project) return { problem: 'give a project name' };
    if ('problem' in project) return project;
    if (!canOpenSharing(project)) return { problem: `${project.name} cannot be shared` };
    return project;
  }
  function resolveDeleteProject(name: string): Project | { problem: string } {
    const project = name ? namedProject(name) : selectedProjectSummary;
    if (!project) return { problem: 'give a project name' };
    if ('problem' in project) return project;
    if (!canDeleteProject(project)) return { problem: 'only an owner can delete this project' };
    return project;
  }
  function resolveRenameProject(arg: string): { project: Project; name: string } | { problem: string } {
    if (updateProjectMutation.isPending) return { problem: 'a project is being renamed' };
    const { which, name } = parseRename(arg, (candidate) => commandProjects.some((entry) => entry.name === candidate));
    const project = which ? namedProject(which) : selectedProjectSummary;
    if (!project) return { problem: 'open a project first, or type ‹project› to ‹name›' };
    if ('problem' in project) return project;
    const trimmed = name.trim();
    if (!trimmed) return { problem: 'give a new name' };
    return { project, name: trimmed };
  }
  const guideByChoice: Record<string, AppGuide> = {
    'how it works': 'demo',
    pathways: 'pathways',
    "what's new": 'whats-new',
  };

  useCommands({
    top: { run: () => window.scrollTo({ top: 0, behavior: scrollMotion() }) },
    end: { run: () => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: scrollMotion() }) },
    projects: {
      run: () => {
        setShowUsers(false);
        setProjectStage('projects');
      },
    },
    project: commandProjects.length ? {
      choices: projectChoices,
      run: (name) => {
        const project = namedProject(name);
        if ('problem' in project) return project;
        setShowUsers(false);
        openProject(project.id, project.recording_count ? 'analysis' : 'import');
        return `opened ${project.name}`;
      },
    } : undefined,
    newproject: {
      check: () => (createProjectMutation.isPending ? 'a project is being created' : null),
      describe: (name) => (name.trim() ? `create project ${name.trim()}` : 'open the new project dialog'),
      run: async (name) => {
        const trimmed = name.trim();
        if (!trimmed) {
          openNewProjectDialog();
          return undefined;
        }
        try {
          const project = await handleCreateNamedProject(trimmed);
          return `created ${project.name}`;
        } catch (error) {
          return { problem: error instanceof Error ? error.message.toLocaleLowerCase() : 'could not create the project' };
        }
      },
    },
    importproject: {
      check: () => (projectFileUpload?.status === 'uploading' ? 'a project file is being imported' : null),
      run: openImportProjectChooser,
    },
    importvideos: hasSelectedProject && workflowStage !== 'projects' && !showUsers
      ? {
          check: () => (healthWarning ? healthQuery.data?.message ?? 'video tools are not ready' : null),
          run: openImportVideosChooser,
        }
      : undefined,
    renameproject: commandProjects.length || selectedProjectSummary
      ? {
          current: () => selectedProjectSummary?.name ?? null,
          check: (arg) => {
            const found = resolveRenameProject(arg);
            return 'problem' in found ? found.problem : null;
          },
          describe: (arg) => {
            const found = resolveRenameProject(arg);
            if ('problem' in found) return null;
            return found.name === found.project.name
              ? `already named ${found.project.name}`
              : `rename ${found.project.name} to ${found.name}`;
          },
          run: async (arg) => {
            const found = resolveRenameProject(arg);
            if ('problem' in found) return found;
            if (found.name === found.project.name) return `already named ${found.project.name}`;
            try {
              await handleRenameProject(found.project.id, found.name, found.project.name);
              return `renamed ${found.project.name} to ${found.name}`;
            } catch (error) {
              return { problem: error instanceof Error ? error.message.toLocaleLowerCase() : 'could not rename the project' };
            }
          },
        }
      : undefined,
    import: hasSelectedProject
      ? {
          run: () => {
            setShowUsers(false);
            setProjectStage('import');
          },
        }
      : undefined,
    analysis: hasSelectedProject && (workflowStage !== 'projects' || selectedProjectCanJumpToAnalysis)
      ? {
          run: () => {
            setShowUsers(false);
            if (workflowStage === 'import') return handleNavigateToAnalysis(true);
            if (workflowStage === 'projects') setProjectStage('analysis');
          },
        }
      : undefined,
    exporttemplate: {
      run: async () => {
        try {
          await downloadCodebookTemplate();
          return 'downloaded the codebook template';
        } catch (error) {
          return {
            problem:
              error instanceof Error ? lowerOutsideQuotes(error.message) : 'could not download the template',
          };
        }
      },
    },
    exportproject: commandProjects.length || selectedProjectSummary ? {
      choices: projectChoices,
      current: () => selectedProjectSummary?.name ?? null,
      check: (name) => !name && !selectedProjectSummary ? 'give a project name' : null,
      describe: (name) => {
        const project = name ? namedProject(name) : selectedProjectSummary;
        return project && !('problem' in project) ? `export ${project.name}` : null;
      },
      run: async (name) => {
        const project = name ? namedProject(name) : selectedProjectSummary;
        if (!project) return { problem: 'give a project name' };
        if ('problem' in project) return project;
        const started = await downloadProjectFile(project.id);
        return started ? `downloading ${project.name}` : undefined;
      },
    } : undefined,
    shareproject:
      shareableProjects.length || (selectedProjectSummary && canOpenSharing(selectedProjectSummary))
        ? {
            choices: shareProjectChoices,
            current: () =>
              selectedProjectSummary && canOpenSharing(selectedProjectSummary) ? selectedProjectSummary.name : null,
            check: (name) => {
              const found = resolveShareProject(name);
              return 'problem' in found ? found.problem : null;
            },
            describe: (name) => {
              const found = resolveShareProject(name);
              return 'problem' in found ? null : `share ${found.name}`;
            },
            run: (name) => {
              const found = resolveShareProject(name);
              if ('problem' in found) return found;
              openShareDialog(found.id);
              return undefined;
            },
          }
        : undefined,
    joinproject: canJoinWithCode
      ? {
          check: (arg) => {
            const trimmed = arg.trim();
            if (!trimmed) return null;
            return parsePairingCode(trimmed) ? null : 'give an 8-character pairing code or link';
          },
          describe: (arg) => {
            const trimmed = arg.trim();
            if (!trimmed) return 'enter a pairing code';
            const code = parsePairingCode(trimmed);
            return code ? `join with code ${code}` : null;
          },
          run: (arg) => {
            const trimmed = arg.trim();
            if (!trimmed) {
              openJoinCodeScreen(null);
              return undefined;
            }
            const code = parsePairingCode(trimmed);
            if (!code) return { problem: 'give an 8-character pairing code or link' };
            openJoinCodeScreen(code);
            return undefined;
          },
        }
      : undefined,
    deleteproject:
      deletableProjects.length || (selectedProjectSummary && canDeleteProject(selectedProjectSummary))
        ? {
            choices: deleteProjectChoices,
            current: () =>
              selectedProjectSummary && canDeleteProject(selectedProjectSummary) ? selectedProjectSummary.name : null,
            check: (name) => {
              if (deleteProjectMutation.isPending) return 'a project is being deleted';
              const found = resolveDeleteProject(name);
              return 'problem' in found ? found.problem : null;
            },
            describe: (name) => {
              const found = resolveDeleteProject(name);
              return 'problem' in found ? null : `delete ${found.name}`;
            },
            run: async (name) => {
              if (deleteProjectMutation.isPending) return { problem: 'a project is being deleted' };
              const found = resolveDeleteProject(name);
              if ('problem' in found) return found;
              const deleted = await confirmDeleteProject(found.id, found.name);
              return deleted ? `deleted ${found.name}` : undefined;
            },
          }
        : undefined,
    settings: { run: () => setCornerPanel('settings') },
    account: accountUser ? { run: () => setCornerPanel('account') } : undefined,
    users: accountUser?.is_admin ? { run: handleOpenUsers } : undefined,
    logout: accountUser
      ? {
          check: () => (isLoggingOut ? 'logging out already' : null),
          run: handleLogOut,
        }
      : undefined,
    guide: {
      run: (value) => {
        const guide = guideByChoice[value.trim().toLowerCase()];
        if (!guide) return { problem: `there is no guide called ${value}` };
        handleOpenGuide(guide);
      },
    },
    theme: {
      choices: () => {
        const sysDark = systemPrefersDark();
        return [
          { value: 'dark', note: 'dark surfaces, preserving accent colours' },
          { value: 'light', note: 'light surfaces' },
          { value: 'system', note: `follow system (now ${sysDark ? 'dark' : 'light'})` },
          { value: 'auto', note: `follow system (now ${sysDark ? 'dark' : 'light'})`, suggest: false },
          { value: 'on', note: 'dark surfaces', suggest: false },
          { value: 'off', note: 'light surfaces', suggest: false },
        ];
      },
      current: () => appPrefs.theme,
      describe: (value) => {
        if (!value.trim()) {
          const currentResolved = resolveTheme(appPrefs.theme, systemPrefersDark());
          return `switch to ${currentResolved === 'dark' ? 'light' : 'dark'}`;
        }
        return null;
      },
      peek: (value) => {
        const parsed = parseThemeArg(value);
        if (!parsed || parsed === 'toggle') return null;
        const before = appPrefs.theme;
        applyThemeToDocument(parsed);
        return () => {
          applyThemeToDocument(before);
        };
      },
      run: (value) => {
        const parsed = parseThemeArg(value);
        const sysDark = systemPrefersDark();
        const next =
          parsed === 'toggle' || parsed === null
            ? resolveTheme(appPrefs.theme, sysDark) === 'dark'
              ? 'light'
              : 'dark'
            : parsed;
        updateAppPref('theme', next);
        return next === 'system' ? `theme: system (${sysDark ? 'dark' : 'light'})` : `theme: ${next}`;
      },
    },
    backdrop: {
      choices: () => {
        const current = getEntryBackdropState();
        return [
          { value: 'on', note: `show start backdrop (${current.scene})` },
          { value: 'off', note: 'hide start backdrop for this session' },
          { value: 'random', note: 'pick a different random scene' },
          ...BACKDROP_SCENES.map((scene) => ({ value: scene, note: BACKDROP_SCENE_NOTES[scene] })),
        ];
      },
      current: () => {
        const current = getEntryBackdropState();
        return current.enabled ? current.scene : 'off';
      },
      describe: (value) => {
        if (!value.trim()) {
          const current = getEntryBackdropState();
          return current.enabled ? 'turn off start backdrop' : `turn on start backdrop (${current.scene})`;
        }
        return null;
      },
      run: (value) => {
        const result = applyBackdropCommand(value);
        if (!result) return { problem: `${value} is not a valid backdrop option` };
        const onBackdropScreen = !showUsers && (workflowStage === 'projects' || workflowStage === 'import' || !hasSelectedProject);
        return onBackdropScreen ? result.message : `${result.message} (shown on start & import screens)`;
      },
    },
    about: { run: () => setCornerPanel('about') },
  });

  const menuRunCountByRecording = new Map<string, number>();
  for (const item of analysisTaskItems) {
    menuRunCountByRecording.set(item.recording.id, (menuRunCountByRecording.get(item.recording.id) ?? 0) + 1);
  }
  const menuSelectedRecordingId = selectedRecordingId ?? projectRecordings[0]?.id ?? null;
  const menuRecordingRuns = menuSelectedRecordingId
    ? analysisTaskItems.filter((item) => item.recording.id === menuSelectedRecordingId)
    : [];

  const menuActions: AppMenuActions = {
    openAbout: () => setCornerPanel('about'),
    openSettings: () => setCornerPanel('settings'),
    openGuide: handleOpenGuide,
    theme: appPrefs.theme,
    onSetTheme: (next) => updateAppPref('theme', next),
    projectsMenu: {
      projects: commandProjects.map((project) => ({
        id: project.id,
        name: project.name,
        recordingCount: project.recording_count,
        role: project.role,
        memberCount: project.member_count,
        canShare: project.can_share,
      })),
      activeProjectId: selectedProjectId,
      isCreating: createProjectMutation.isPending,
      isImporting: projectFileUpload?.status === 'uploading',
      isDeleting: deleteProjectMutation.isPending,
      onOpenProject: (projectId) => {
        const target = commandProjects.find((project) => project.id === projectId);
        if (!target) return;
        setShowUsers(false);
        openProject(target.id, target.recording_count > 0 ? 'analysis' : 'import');
      },
      onCreateProject: openNewProjectDialog,
      onImportProjectFile: openImportProjectChooser,
      onShareProject: openShareDialog,
      onExportProject: (projectId) => {
        void downloadProjectFile(projectId);
      },
      onDeleteProject: (projectId, projectName) => {
        void confirmDeleteProject(projectId, projectName);
      },
    },
    analysisMenu:
      hasSelectedProject && projectRecordings.length > 0
        ? {
            recordings: projectRecordings.map((recording, index) => ({
              id: recording.id,
              filename: recording.filename,
              durationTc: recording.duration_tc,
              runCount: analysisRecordingQueries[index]?.data ? (menuRunCountByRecording.get(recording.id) ?? 0) : undefined,
            })),
            runs: menuRecordingRuns.map((item, index) => {
              const fallbackNumber = menuRecordingRuns.length - index;
              const review = summarizeRunReview(item.run);
              const note =
                item.run.status === 'completed' && review
                  ? `${review.reviewed}/${review.total}`
                  : item.run.status.replace('_', ' ');
              return {
                id: item.run.id,
                label: formatRunTitle(item.run, fallbackNumber),
                note,
              };
            }),
            selectedRecordingId: menuSelectedRecordingId,
            selectedRunId,
            onSelectRecording: (recordingId) => {
              setShowUsers(false);
              handleSelectRecording(recordingId);
              if (workflowStage !== 'analysis') setProjectStage('analysis');
            },
            onSelectRun: (runId) => {
              const target = analysisTaskItemByRunId.get(runId);
              if (!target) return;
              setShowUsers(false);
              handleSelectTaskRun(target.recording.id, target.run.id, null);
              if (workflowStage !== 'analysis') setProjectStage('analysis');
            },
          }
        : undefined,
  };

  // The watermark, the settings and account panels, and the overlays: the same on every page.
  const chrome = (
    <>
      <input
        accept=".zip,application/zip"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (!file) return;
          setShowUsers(false);
          setProjectStage('projects');
          handleImportProjectFile(file);
        }}
        ref={menuProjectFileInputRef}
        type="file"
      />
      <input
        accept="video/*,.zip"
        disabled={Boolean(healthWarning)}
        hidden
        multiple
        onChange={(event) => {
          const files = event.target.files;
          if (files?.length) {
            if (workflowStage === 'analysis') handleQuickImportDrop(files);
            else handleImportFileSelection(files);
          }
          event.target.value = '';
        }}
        ref={importVideosFileInputRef}
        type="file"
      />
      <AppWatermark
        accountLabel={accountUser ? accountUser.display_name ?? accountUser.name : null}
        canShare={canJoinWithCode}
        onOpenGuide={setOpenGuide}
        onOpenPanel={setCornerPanel}
        openGuide={openGuide}
        openPanel={cornerPanel}
        withSettings
      />
      <AppSettings
        healthData={healthQuery.data}
        isAdmin={isAdmin}
        isRecheckingOcr={recheckOcrMutation.isPending}
        isResettingDatabase={resetDatabaseMutation.isPending}
        open={cornerPanel === 'settings'}
        prefs={appPrefs}
        onChangePref={updateAppPref}
        onClose={() => closeCornerPanel('settings')}
        onRecheckOcr={() => recheckOcrMutation.mutate()}
        onResetDatabase={() => resetDatabaseMutation.mutate()}
      />
      {accountUser && (
        <AccountPanel
          external={session?.external_accounts ?? null}
          isLoggingOut={isLoggingOut}
          onClose={() => closeCornerPanel('account')}
          onLogOut={() => void handleLogOut()}
          onOpenUsers={handleOpenUsers}
          onRenamed={handleOwnNameChanged}
          open={cornerPanel === 'account'}
          user={accountUser}
        />
      )}
      {appPrefs.showPerfMonitor && <PerformanceMonitor />}
      {workflowStage !== 'projects' && !showUsers && activeProject?.deletes_at ? (
        <VisitorNotice deletesAt={activeProject.deletes_at} onDownload={() => void downloadProjectFile(activeProject.id)} />
      ) : null}
      {viewportWarning}
      {confirmDialog}
      {shareProjectId ? (() => {
        const shareProject =
          (activeProject?.id === shareProjectId ? activeProject : null) ??
          commandProjects.find((project) => project.id === shareProjectId) ??
          null;
        return shareProject && accountUser ? (
          <ShareDialog
            onClose={() => setShareProjectId(null)}
            onLeftProject={handleLeftProject}
            onRenamed={handleOwnNameChanged}
            projectId={shareProject.id}
            projectName={shareProject.name}
            user={accountUser}
          />
        ) : null;
      })() : null}
      {newProjectDialogOpen ? (
        <NewProjectDialog
          isCreating={createProjectMutation.isPending}
          onClose={() => setNewProjectDialogOpen(false)}
          onCreate={async (name) => {
            try {
              await handleCreateNamedProject(name);
            } catch {
              // createProjectMutation.onError already records setAppError(error.message)
            }
          }}
        />
      ) : null}
      <CommandBar />
    </>
  );

  if (activeJoin) {
    const closeJoin = () => {
      if (activeJoin.fromHash) onClearInitialJoin?.();
      else setManualJoin(null);
    };
    return (
      <>
        <JoinProjectScreen
          blockedReason={isShared ? 'shared and visitor accounts cannot join shared projects.' : null}
          initialRawCode={activeJoin.raw}
          onCancel={closeJoin}
          onJoined={(project, savedDisplayName) => {
            closeJoin();
            void queryClient.invalidateQueries({ queryKey: ['projects'] });
            if (savedDisplayName) refreshSession();
            setShowUsers(false);
            openProject(project.id, project.recording_count > 0 ? 'analysis' : 'import');
          }}
          windowOpen={Boolean(cornerPanel || openGuide)}
        />
        <AppWatermark
          accountLabel={accountUser ? accountUser.display_name ?? accountUser.name : null}
          canShare={canJoinWithCode}
          onOpenGuide={setOpenGuide}
          onOpenPanel={setCornerPanel}
          openGuide={openGuide}
          openPanel={cornerPanel}
          withSettings={false}
        />
      </>
    );
  }

  if (showUsers && accountUser?.is_admin) {
    return (
      <AppMenuProvider actions={menuActions}>
        <UsersScreen
          currentUserId={accountUser.id}
          external={session?.external_accounts ?? null}
          onBack={() => setShowUsers(false)}
        />
        {chrome}
      </AppMenuProvider>
    );
  }

  if (workflowStage === 'projects' || !hasSelectedProject) {
    return (
      <AppMenuProvider actions={menuActions}>
        <EntryScreen
          accountNotice={deletionNotice(accountUser?.delete_after)}
          appError={appError}
          healthMessage={healthWarning ? healthQuery.data?.message ?? 'Video tools are not ready.' : null}
          isCreating={createProjectMutation.isPending}
          deletingProjectId={deleteProjectMutation.isPending ? deleteProjectMutation.variables?.projectId ?? null : null}
          ocrStatusMessage={ocrProblem}
          onCreate={handleCreateProject}
          onDeleteProject={confirmDeleteProject}
          onDownloadProject={downloadProjectFile}
          onShareProject={openShareDialog}
          onJoinWithCode={canJoinWithCode ? () => openJoinCodeScreen(null) : undefined}
          onImportProjectFile={handleImportProjectFile}
          onCancelProjectFileUpload={() => projectFileController.current?.abort()}
          onDismissProjectFileUpload={() => setProjectFileUpload(null)}
          projectFileUpload={projectFileUpload}
          onNavigateStage={setProjectStage}
          onOpenProject={openProject}
          onProjectNameChange={setProjectName}
          onProjectSearchChange={setProjectSearch}
          onProjectSortChange={setProjectSort}
          onRenameProject={handleRenameProject}
          projectSearch={projectSearch}
          projectSort={projectSort}
          projectName={projectName}
          projects={projectsQuery.data ?? []}
          projectsLoading={projectsQuery.isLoading}
          projectsStatusMessage={projectsStatusMessage}
          selectedProjectCanJumpToAnalysis={selectedProjectCanJumpToAnalysis}
          selectedProjectId={selectedProjectId}
        />
        {chrome}
      </AppMenuProvider>
    );
  }

  if (workflowStage === 'import') {
    return (
      <AppMenuProvider actions={menuActions}>
        <CodingProvider onError={setAppError} projectId={selectedProjectId} run={null}>
          <ImportScreen
            appError={appError}
            canComplete={canCompleteImport}
            healthMessage={healthWarning ? healthQuery.data?.message ?? 'Video tools are not ready.' : null}
            isDeleting={deleteRecordingMutation.isPending}
            isUploadBlocked={Boolean(healthWarning)}
            ocrStatusMessage={ocrProblem}
            onDeleteRow={handleDeleteImportItem}
            onDone={() => void handleNavigateToAnalysis(false)}
            onFilesSelected={handleImportFileSelection}
            onNavigateStage={setProjectStage}
            onRenameProject={handleRenameProject}
            onRenameRow={handleRenameImportItem}
            onRetryRow={handleRetryImportItem}
            project={activeProject}
            rows={projectImportRows}
            selectionFeedback={importSelectionFeedback}
          />
        </CodingProvider>
        {chrome}
      </AppMenuProvider>
    );
  }

  return (
    <AppMenuProvider actions={menuActions}>
      <CodingProvider onError={setAppError} projectId={selectedProjectId} run={selectedRun}>
        <AnalysisScreen
          analysisMetadata={analysisMetadata}
          abortRunPending={abortRunMutation.isPending}
          activeProject={activeProject}
          analysisActionMessage={analysisActionMessage}
          analysisTaskItems={analysisTaskItems}
          appError={appError}
          onDismissError={() => setAppError('')}
          canShare={canJoinWithCode}
          bulkDeletePending={bulkDeletePending}
          bulkExportPending={bulkExportPending}
          candidateSimilarityLinks={candidateSimilarityLinks}
          createManualCandidatePending={createManualCandidateMutation.isPending}
          createManualRunPending={createManualRunMutation.isPending}
          createRunPending={createRunMutation.isPending}
          duplicateRunPending={duplicateRunMutation.isPending}
          exportParts={exportParts}
          exportRunPending={exportRunMutation.isPending}
          healthMessage={healthWarning ? healthQuery.data?.message ?? 'Video tools are not ready.' : null}
          healthWarning={Boolean(healthWarning)}
          liveMessage={liveMessage}
          onAbortRun={(runId) => abortRunMutation.mutate(runId)}
          onApplyImportedPreset={handleApplyImportedPreset}
          onBulkUpdateCandidates={handleBulkUpdateCandidates}
          onCreateManualCandidate={handleCreateManualRunCandidate}
          onCreateManualRun={handleCreateManualRun}
          onDeleteRecording={confirmDeleteRecording}
          onDropFiles={handleQuickImportDrop}
          onCancelUpload={handleDeleteImportItem}
          uploads={projectImportsInFlight}
          onDeleteSelectedRuns={handleDeleteSelectedRuns}
          onChangeExportParts={handleChangeExportParts}
          onDownloadCodebook={handleDownloadCodebook}
          onDownloadPathwayTables={handleDownloadPathwayTables}
          onDuplicateRun={handleDuplicateRun}
          onExportRun={handleExportRun}
          onExportTaskRuns={handleExportTaskRuns}
          onNavigateStage={setProjectStage}
          onPreviewRecording={handlePreviewRecording}
          onOpenPreview={setPreviewRecordingId}
          onRenameProject={handleRenameProject}
          onRenameRecording={handleRenameRecording}
          onRenameRun={handleRenameRun}
          onResetToProjectDefaults={handleResetToProjectDefaults}
          onResetToUniversalDefaults={handleResetToUniversalDefaults}
          onRestoreFactorySettings={handleRestoreFactorySettings}
          onOpenAbout={() => setCornerPanel('about')}
          onCarryOverReview={handleCarryOverReview}
          carryOverPending={carryOverReviewMutation.isPending}
          onSaveProjectPreset={handleSaveProjectDefault}
          onSaveUniversalPreset={handleSaveUniversalDefault}
          onSelectRecording={handleSelectRecording}
          onSelectRun={handleSelectTaskRun}
          onGoToLeftStep={handleGoToLeftStep}
          onStartRun={handleStartAnalysisRun}
          onUpdateCandidate={(candidateId, payload) => updateCandidateMutation.mutate({ candidateId, payload })}
          returnedTo={returnedTo}
          onUpdateCandidates={handleUpdateCandidates}
          ocrAvailable={ocrAvailable}
          ocrProblem={ocrProblem}
          onReadText={(runId) => readTextMutation.mutate({ runId, stop: false })}
          onStopReadingText={(runId) => readTextMutation.mutate({ runId, stop: true })}
          textPending={readTextMutation.isPending}
          ocrStatusMessage={ocrStatusMessage}
          previewRecording={previewRecording}
          projectDefaultSettings={effectiveProjectDefaultSettings}
          recordings={projectRecordings}
          recordingsLoading={analysisRecordingsLoading}
          tasksLoading={analysisTasksLoading}
          runSettings={runSettings}
          selectedRecording={selectedRecording}
          selectedRecordingId={selectedRecordingId}
          videoListFocus={videoListFocus}
          selectedRunId={selectedRunId}
          selectedRecordingSummary={selectedRecordingSummary}
          selectedRun={selectedRun}
          selectedRunLoading={runDetailQuery.isLoading || runDetailQuery.isFetching}
          selectedRunStale={runDetailQuery.isPlaceholderData}
          setRunSettings={setRunSettings}
          settingsFeedback={settingsFeedback}
          showPresetText={presetText}
        />
      </CodingProvider>
      {chrome}
    </AppMenuProvider>
  );
}

export default App;

function NewProjectDialog({
  isCreating,
  onClose,
  onCreate,
}: {
  isCreating: boolean;
  onClose: () => void;
  onCreate: (name: string) => Promise<void>;
}) {
  const titleId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [name, setName] = useState('');

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    inputRef.current?.focus();
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (!isCreating) onClose();
      }
    }
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      previous?.focus?.();
    };
  }, [isCreating, onClose]);

  const trimmed = name.trim();

  return (
    <div
      className="confirm-overlay"
      onKeyDown={(event) => event.stopPropagation()}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget && !isCreating) onClose();
      }}
    >
      <form
        aria-labelledby={titleId}
        aria-modal="true"
        className="confirm-dialog"
        onSubmit={(event) => {
          event.preventDefault();
          if (!trimmed || isCreating) return;
          void onCreate(trimmed);
        }}
        role="dialog"
      >
        <p className="confirm-dialog-message" id={titleId}>
          new project
        </p>
        <input
          aria-label="project name"
          className="confirm-dialog-input"
          disabled={isCreating}
          onChange={(event) => setName(event.target.value)}
          placeholder="project name"
          ref={inputRef}
          type="text"
          value={name}
        />
        <div className="confirm-dialog-actions">
          <button
            className="analysis-task-link subtle"
            disabled={isCreating}
            onClick={onClose}
            type="button"
          >
            cancel
          </button>
          <button className="analysis-pill success" disabled={!trimmed || isCreating} type="submit">
            {isCreating ? 'creating…' : 'create'}
          </button>
        </div>
      </form>
    </div>
  );
}
