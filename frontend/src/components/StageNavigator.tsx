import { useEffect, useRef, useState } from 'react';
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
      if (projectsMenu.onExportProject) {
        items.push({
          label: 'export project',
          divider: true,
          run: () => projectsMenu.onExportProject?.(activeProject.id),
        });
      }
      if (projectsMenu.onDeleteProject) {
        items.push({
          label: 'delete project',
          danger: true,
          disabled: projectsMenu.isDeleting,
          divider: !projectsMenu.onExportProject,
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
      const exportSubItems: ActionItem[] = [
        {
          label: 'accepted steps (zip)',
          disabled: !analysisMenu.canExportAccepted || Boolean(analysisMenu.exportPending),
          hint: !analysisMenu.canExportAccepted ? 'none' : undefined,
          run: () => exportRun('accepted'),
        },
        {
          label: 'all steps (zip)',
          disabled: Boolean(analysisMenu.exportPending),
          run: () => exportRun('all'),
        },
      ];
      if (analysisMenu.canDownloadPathway && analysisMenu.onDownloadPathway) {
        const downloadPathway = analysisMenu.onDownloadPathway;
        exportSubItems.push(
          {
            label: 'pathway figure (png)',
            divider: true,
            run: () => downloadPathway('png'),
          },
          {
            label: 'pathway figure (svg)',
            run: () => downloadPathway('svg'),
          },
        );
      }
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
        const disabled = dropdownKind ? false : active || Boolean(disabledStages?.[stage]);
        return (
          <button
            aria-current={active ? 'step' : undefined}
            aria-expanded={dropdownKind ? isOpen : undefined}
            aria-haspopup={dropdownKind ? 'menu' : undefined}
            className={`app-menubar-item${dropdownKind ? ' has-menu' : ''}${active ? ' is-active' : ''}${
              isOpen ? ' is-open' : ''
            }`}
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
            ref={isProjectsDropdown ? projectsTriggerRef : isAnalysisDropdown ? analysisTriggerRef : undefined}
            title={!active && disabled ? disabledReasons?.[stage] : undefined}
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
