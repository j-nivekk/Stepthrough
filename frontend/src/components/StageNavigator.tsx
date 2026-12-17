import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { buildExportSubmenuItems } from '../lib/exportChoice';
import type { WorkflowStage } from '../lib/workflow';
import { workflowStages } from '../lib/workflow';
import { ActionMenu, type ActionItem } from './ActionMenu';
import { MENUBAR_HEIGHT, useAppMenu, type AnalysisMenuData } from './AppMenuBar';

export interface StageNavigatorProps {
  activeStage: WorkflowStage;
  analysisMenuExtras?: Partial<AnalysisMenuData>;
  className?: string;
  disabledReasons?: Partial<Record<WorkflowStage, string>>;
  disabledStages?: Partial<Record<WorkflowStage, boolean>>;
  onNavigate: (stage: WorkflowStage) => void;
  stageLabels?: Partial<Record<WorkflowStage, string>>;
}

type StageDropdown = 'projects' | 'analysis';

/** Holding projects or analysis goes to that page: after a moment (a click should not show it) a line draws itself
 *  under the word, and the page opens when it is as long as the word. */
const HOLD_STARTS_MS = 150;
const HOLD_DRAWS_MS = 450;
const HOLD_HINT: Record<StageDropdown, string> = {
  projects: 'click for the menu, hold for all projects',
  analysis: 'click for the menu, hold to open the analysis',
};

/** Letting go after the page has opened is not a click, also not on what the new page has in the same place. */
function ignoreClickOnRelease() {
  const ignore = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };
  const released = () => {
    window.removeEventListener('pointerup', released, true);
    window.removeEventListener('pointercancel', released, true);
    // the click, if there is one, comes right after
    window.setTimeout(() => window.removeEventListener('click', ignore, true), 80);
  };
  window.addEventListener('click', ignore, true);
  window.addEventListener('pointerup', released, true);
  window.addEventListener('pointercancel', released, true);
}

/** Permanently expanded projects / import / analysis navigation items for the top menu bar. */
export function StageNavigator({
  activeStage,
  analysisMenuExtras,
  className,
  disabledReasons,
  disabledStages,
  onNavigate,
  stageLabels,
}: StageNavigatorProps) {
  const appMenu = useAppMenu();
  const projectsMenu = appMenu?.projectsMenu;
  const analysisMenu = appMenu?.analysisMenu
    ? analysisMenuExtras
      ? { ...appMenu.analysisMenu, ...analysisMenuExtras }
      : appMenu.analysisMenu
    : undefined;

  const projectsTriggerRef = useRef<HTMLButtonElement | null>(null);
  const analysisTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [openMenu, setOpenMenu] = useState<{ kind: StageDropdown; x: number; y: number } | null>(null);

  /** The word whose line is being drawn, or stands complete until the pointer is let go. */
  const [heldStage, setHeldStage] = useState<WorkflowStage | null>(null);
  const holdTimerRef = useRef<number | undefined>(undefined);
  const onNavigateRef = useRef(onNavigate);
  onNavigateRef.current = onNavigate;

  function startHold(event: ReactPointerEvent<HTMLButtonElement>, stage: WorkflowStage) {
    if (event.button !== 0 || event.ctrlKey) return;
    // A finger stays with the button it came down on; let go of that, so that sliding off stops it as with a mouse.
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    window.clearTimeout(holdTimerRef.current);
    holdTimerRef.current = window.setTimeout(() => {
      setHeldStage(stage);
      holdTimerRef.current = window.setTimeout(() => {
        ignoreClickOnRelease();
        setOpenMenu(null);
        onNavigateRef.current(stage);
      }, HOLD_DRAWS_MS);
    }, HOLD_STARTS_MS);
  }

  function endHold() {
    window.clearTimeout(holdTimerRef.current);
    setHeldStage(null);
  }

  useEffect(() => () => window.clearTimeout(holdTimerRef.current), []);
  useEffect(() => setHeldStage(null), [activeStage]);

  useEffect(() => {
    if (!openMenu) return;
    const triggerAttr = openMenu.kind === 'projects' ? '[data-menubar-projects]' : '[data-menubar-analysis]';
    const triggerRef = openMenu.kind === 'projects' ? projectsTriggerRef : analysisTriggerRef;
    const closeOutside = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('.pathway-menu') || target?.closest(triggerAttr)) return;
      setOpenMenu(null);
    };
    const closeOnResize = () => setOpenMenu(null);
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setOpenMenu(null);
      triggerRef.current?.focus();
    };
    window.addEventListener('pointerdown', closeOutside, true);
    window.addEventListener('resize', closeOnResize);
    document.addEventListener('keydown', closeOnEscape, true);
    return () => {
      window.removeEventListener('pointerdown', closeOutside, true);
      window.removeEventListener('resize', closeOnResize);
      document.removeEventListener('keydown', closeOnEscape, true);
    };
  }, [openMenu]);

  const getLabel = (stage: WorkflowStage) => stageLabels?.[stage] ?? stage;

  function toggleDropdown(kind: StageDropdown) {
    if (openMenu?.kind === kind) {
      setOpenMenu(null);
      return;
    }
    const trigger = kind === 'projects' ? projectsTriggerRef.current : analysisTriggerRef.current;
    const rect = trigger?.getBoundingClientRect();
    setOpenMenu({
      kind,
      x: rect ? Math.round(rect.left) : 120,
      y: rect ? Math.round(rect.bottom + 5) : MENUBAR_HEIGHT + 4,
    });
  }

  const projectsMenuItems: ActionItem[] = (() => {
    if (!projectsMenu) return [];
    const onProjectsPage = activeStage === 'projects';
    const activeProject =
      !onProjectsPage && projectsMenu.activeProjectId
        ? projectsMenu.projects.find((project) => project.id === projectsMenu.activeProjectId) ?? null
        : null;

    const projectSubItems: ActionItem[] = projectsMenu.projects.map((project) => {
      const isCurrent = !onProjectsPage && project.id === projectsMenu.activeProjectId;
      return {
        key: project.id,
        label: project.name,
        hint: isCurrent
          ? 'open'
          : `${project.recordingCount} ${project.recordingCount === 1 ? 'video' : 'videos'}`,
        disabled: isCurrent,
        run: () => projectsMenu.onOpenProject(project.id),
      };
    });

    const items: ActionItem[] = [
      {
        label: 'all projects',
        disabled: onProjectsPage,
        hint: onProjectsPage ? 'here' : undefined,
        run: () => onNavigate('projects'),
      },
      {
        label: 'new project…',
        divider: true,
        disabled: projectsMenu.isCreating,
        run: () => projectsMenu.onCreateProject(),
      },
      projectSubItems.length
        ? {
            label: 'open project',
            items: projectSubItems,
          }
        : {
            label: 'open project',
            disabled: true,
            hint: 'none',
          },
      {
        label: 'import project file…',
        disabled: projectsMenu.isImporting,
        hint: projectsMenu.isImporting ? 'importing…' : undefined,
        run: () => projectsMenu.onImportProjectFile(),
      },
    ];

    if (activeProject) {
      const canShareActive = Boolean(
        projectsMenu.onShareProject && (activeProject.canShare || activeProject.memberCount > 1),
      );
      const canDeleteActive = Boolean(projectsMenu.onDeleteProject && activeProject.role === 'owner');
      let divided = false;
      if (projectsMenu.onExportProject) {
        items.push({
          label: 'export project',
          divider: true,
          run: () => projectsMenu.onExportProject?.(activeProject.id),
        });
        divided = true;
      }
      if (canShareActive) {
        items.push({
          label: 'share project…',
          divider: !divided,
          run: () => projectsMenu.onShareProject?.(activeProject.id),
        });
        divided = true;
      }
      if (canDeleteActive) {
        items.push({
          label: 'delete project',
          danger: true,
          disabled: projectsMenu.isDeleting,
          divider: !divided,
          run: () => projectsMenu.onDeleteProject?.(activeProject.id, activeProject.name),
        });
      }
    }

    return items;
  })();

  const analysisMenuItems: ActionItem[] = (() => {
    if (!analysisMenu || !analysisMenu.recordings.length) return [];
    const onAnalysisPage = activeStage === 'analysis';
    const items: ActionItem[] = [];

    if (!onAnalysisPage) {
      items.push({
        label: 'open analysis',
        run: () => onNavigate('analysis'),
      });
    }

    const videoSubItems: ActionItem[] = analysisMenu.recordings.map((recording) => {
      const isSelected = recording.id === analysisMenu.selectedRecordingId;
      const fallbackHint =
        recording.runCount !== undefined
          ? `${recording.runCount} ${recording.runCount === 1 ? 'run' : 'runs'}`
          : recording.durationTc;
      return {
        key: recording.id,
        label: recording.filename,
        hint: isSelected && onAnalysisPage ? 'open' : fallbackHint,
        disabled: isSelected && onAnalysisPage,
        run: () => analysisMenu.onSelectRecording(recording.id),
      };
    });

    items.push({
      label: 'video',
      divider: !onAnalysisPage,
      items: videoSubItems,
    });

    const runSubItems: ActionItem[] = analysisMenu.runs.map((run) => {
      const isSelected = run.id === analysisMenu.selectedRunId;
      return {
        key: run.id,
        label: run.label,
        hint: isSelected && onAnalysisPage ? 'open' : run.note,
        disabled: isSelected && onAnalysisPage,
        run: () => analysisMenu.onSelectRun(run.id),
      };
    });

    if (onAnalysisPage || runSubItems.length > 0) {
      items.push(
        runSubItems.length
          ? {
              label: 'run',
              items: runSubItems,
            }
          : {
              label: 'run',
              disabled: true,
              hint: 'none',
            },
      );
    }

    if (onAnalysisPage && analysisMenu.canSwitchReviewMode && analysisMenu.onSetReviewMode) {
      const setMode = analysisMenu.onSetReviewMode;
      items.push(
        {
          label: 'steps',
          divider: true,
          disabled: analysisMenu.reviewMode === 'steps',
          hint: analysisMenu.reviewMode === 'steps' ? 'here' : undefined,
          run: () => setMode('steps'),
        },
        {
          label: 'pathway',
          disabled: analysisMenu.reviewMode === 'pathway',
          hint: analysisMenu.reviewMode === 'pathway' ? 'here' : undefined,
          run: () => setMode('pathway'),
        },
      );
    }

    if (onAnalysisPage && analysisMenu.canCompareRuns && analysisMenu.onCompareRuns) {
      items.push({
        label: 'compare runs',
        divider: !analysisMenu.canSwitchReviewMode,
        run: analysisMenu.onCompareRuns,
      });
    }

    if (onAnalysisPage && analysisMenu.canExportAll && analysisMenu.onExportRun) {
      const exportRun = analysisMenu.onExportRun;
      const exportSubItems = buildExportSubmenuItems({
        canExportAccepted: Boolean(analysisMenu.canExportAccepted),
        canExportAll: Boolean(analysisMenu.canExportAll),
        exportPending: Boolean(analysisMenu.exportPending),
        hasDimensions: Boolean(analysisMenu.hasDimensions),
        onExportRun: (mode) => exportRun(mode),
        onDownloadCodebook: () => analysisMenu.onDownloadCodebook?.(),
        onDownloadPathwayTables: () => analysisMenu.onDownloadPathwayTables?.(),
        onChooseExport: () => analysisMenu.onChooseExport?.(),
        canDownloadPathwayFigure: Boolean(analysisMenu.canDownloadPathway && analysisMenu.onDownloadPathway),
        onDownloadPathwayFigure: analysisMenu.onDownloadPathway,
      });
      items.push({
        label: 'export',
        divider: true,
        items: exportSubItems,
      });
    }

    return items;
  })();

  const activeDropdownItems =
    openMenu?.kind === 'projects'
      ? projectsMenuItems
      : openMenu?.kind === 'analysis'
        ? analysisMenuItems
        : [];

  return (
    <nav aria-label="workflow stages" className={`app-menubar-nav${className ? ` ${className}` : ''}`}>
      {workflowStages.map((stage) => {
        const active = stage === activeStage;
        const isProjectsDropdown = stage === 'projects' && Boolean(projectsMenu);
        const isAnalysisDropdown =
          stage === 'analysis' &&
          !disabledStages?.analysis &&
          Boolean(analysisMenu && analysisMenu.recordings.length > 0);
        const dropdownKind: StageDropdown | null = isProjectsDropdown
          ? 'projects'
          : isAnalysisDropdown
            ? 'analysis'
            : null;
        const isOpen = dropdownKind !== null && openMenu?.kind === dropdownKind;
        const canHold = dropdownKind !== null && !active;
        const disabled = dropdownKind ? false : active || Boolean(disabledStages?.[stage]);
        return (
          <button
            aria-current={active ? 'step' : undefined}
            aria-expanded={dropdownKind ? isOpen : undefined}
            aria-haspopup={dropdownKind ? 'menu' : undefined}
            className={`app-menubar-item${dropdownKind ? ' has-menu' : ''}${active ? ' is-active' : ''}${
              isOpen ? ' is-open' : ''
            }${canHold && heldStage === stage ? ' is-held' : ''}`}
            data-label={canHold ? getLabel(stage) : undefined}
            data-menubar-analysis={isAnalysisDropdown ? '' : undefined}
            data-menubar-projects={isProjectsDropdown ? '' : undefined}
            disabled={disabled}
            key={stage}
            onClick={() => {
              if (dropdownKind) {
                toggleDropdown(dropdownKind);
              } else if (!active) {
                onNavigate(stage);
              }
            }}
            // A long press asks for a context menu on a touch screen, and would end the hold.
            onContextMenu={canHold ? (event) => heldStage === stage && event.preventDefault() : undefined}
            onPointerCancel={canHold ? endHold : undefined}
            onPointerDown={canHold ? (event) => startHold(event, stage) : undefined}
            onPointerLeave={canHold ? endHold : undefined}
            onPointerUp={canHold ? endHold : undefined}
            ref={isProjectsDropdown ? projectsTriggerRef : isAnalysisDropdown ? analysisTriggerRef : undefined}
            style={canHold ? ({ '--hold-draws': `${HOLD_DRAWS_MS}ms` } as CSSProperties) : undefined}
            title={
              !active && disabled
                ? disabledReasons?.[stage]
                : canHold && dropdownKind && !isOpen
                  ? HOLD_HINT[dropdownKind]
                  : undefined
            }
            type="button"
          >
            {getLabel(stage)}
          </button>
        );
      })}
      {openMenu && activeDropdownItems.length ? (
        <ActionMenu
          bounds={{ left: 6, right: window.innerWidth - 6, top: MENUBAR_HEIGHT + 2, bottom: window.innerHeight - 6 }}
          items={activeDropdownItems}
          key={openMenu.kind}
          onClose={() => setOpenMenu(null)}
          x={openMenu.x}
          y={openMenu.y}
        />
      ) : null}
    </nav>
  );
}
