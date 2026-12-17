import { useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { FloatingActionMenu, type ActionItem } from '../../components/ActionMenu';
import { AppMenuBar } from '../../components/AppMenuBar';
import {
  keyboardMenuAnchor,
  shouldIgnoreContextMenu,
  triggerMenuAnchor,
  type ContextMenuState,
} from '../../components/ContextMenu';
import { EditableName } from '../../components/EditableName';
import { EntryBackdrop } from '../../components/EntryBackdrop';
import { PlaceholderRows } from '../../components/Placeholders';
import { SharedMark } from '../../components/SharedMark';
import { StageNavigator } from '../../components/StageNavigator';
import { UploadBar, uploadLabel } from '../../components/UploadBar';
import { formatLastChange, formatProjectContents } from '../../lib/formatters';
import { projectImportsElsewhere } from '../../lib/live';
import { describeSharing } from '../../lib/sharedMark';
import { canDeleteProject, canOpenSharing } from '../../lib/sharing';
import { deletionDate, deletionIsNear, deletionLine } from '../../lib/visitors';
import { useLive } from '../live/LiveProvider';
import type { Project } from '../../types';
import type { ProjectEntryTarget, WorkflowStage } from '../../lib/workflow';

/** A project file on its way in from this page, to become a project of its own (App keeps it). */
export interface ProjectFileUpload {
  name: string;
  status: 'uploading' | 'error';
  /** Share sent, 0 to 1. */
  progress: number | null;
  error: string | null;
}

export interface EntryScreenProps {
  /** About the logged-in account, such as its coming deletion. */
  accountNotice?: string | null;
  appError: string;
  deletingProjectId?: string | null;
  healthMessage: string | null;
  isCreating: boolean;
  onCreate: (event: React.FormEvent<HTMLFormElement>) => void;
  onDeleteProject: (projectId: string, projectName: string) => void;
  /** The whole project as one file, videos included, to keep it or bring it back later with import. */
  onDownloadProject: (projectId: string) => void;
  /** Open the share window for a project (only shown where `can_share` or `member_count > 1`). */
  onShareProject?: (projectId: string) => void;
  /** Open the pairing-code entry screen (only on servers with logins, for non-shared accounts). */
  onJoinWithCode?: () => void;
  /** Bring a project back from its file, as a project of its own. */
  onImportProjectFile: (file: File) => void;
  onCancelProjectFileUpload: () => void;
  onDismissProjectFileUpload: () => void;
  projectFileUpload: ProjectFileUpload | null;
  onNavigateStage: (stage: WorkflowStage) => void;
  onOpenProject: (projectId: string, targetStage: ProjectEntryTarget) => void;
  onProjectNameChange: (value: string) => void;
  onProjectSearchChange: (value: string) => void;
  onProjectSortChange: (sort: 'name' | 'recent') => void;
  onRenameProject: (projectId: string, name: string, previousName: string) => Promise<void>;
  projectName: string;
  projectSearch: string;
  projectSort: 'name' | 'recent';
  projects: Project[];
  projectsLoading: boolean;
  projectsStatusMessage: string | null;
  ocrStatusMessage: string | null;
  selectedProjectCanJumpToAnalysis: boolean;
  selectedProjectId: string | null;
}

/** Where a click on a project leads: its analysis once it has videos, the import page while it has none. */
function entryTarget(project: Project): ProjectEntryTarget {
  return project.recording_count > 0 ? 'analysis' : 'import';
}

export function EntryScreen({
  accountNotice,
  appError,
  deletingProjectId,
  healthMessage,
  isCreating,
  onCreate,
  onDeleteProject,
  onDownloadProject,
  onShareProject,
  onJoinWithCode,
  onImportProjectFile,
  onCancelProjectFileUpload,
  onDismissProjectFileUpload,
  projectFileUpload,
  onNavigateStage,
  onOpenProject,
  onProjectNameChange,
  onProjectSearchChange,
  onProjectSortChange,
  onRenameProject,
  projectName,
  projectSearch,
  projectSort,
  projects,
  projectsLoading,
  projectsStatusMessage,
  ocrStatusMessage,
  selectedProjectCanJumpToAnalysis,
  selectedProjectId,
}: EntryScreenProps) {
  // In a shared account: project files another browser is bringing in from its list of projects.
  const live = useLive();
  const importsElsewhere = projectImportsElsewhere(live.presence, live.clientId);
  // "or import a project": a dropzone for a project file, open while it is wanted or a file is on its way
  const [importOpen, setImportOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [renameRequest, setRenameRequest] = useState<{ id: string; nonce: number } | null>(null);

  const listRef = useRef<HTMLDivElement>(null);
  const [searchHeight, setSearchHeight] = useState<number>();
  const isEmpty = !projects.length && !projectsLoading && !projectsStatusMessage;
  const menuProject = menu ? projects.find((project) => project.id === menu.id) ?? null : null;

  function handleRowContextMenu(event: MouseEvent<HTMLDivElement>, projectId: string) {
    if (shouldIgnoreContextMenu(event.target)) return;
    event.preventDefault();
    setMenu({ id: projectId, x: event.clientX, y: event.clientY });
  }

  function handleRowKeyDown(event: KeyboardEvent<HTMLDivElement>, projectId: string) {
    if (shouldIgnoreContextMenu(event.target)) return;
    if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return;
    event.preventDefault();
    setMenu(keyboardMenuAnchor(event.currentTarget, '[data-project-menu-trigger]', projectId));
  }

  function handleMoreClick(event: MouseEvent<HTMLButtonElement>, projectId: string) {
    event.stopPropagation();
    if (menu?.id === projectId) {
      setMenu(null);
      return;
    }
    setMenu(triggerMenuAnchor(event.currentTarget, projectId));
  }

  function buildProjectMenuItems(project: Project): ActionItem[] {
    const isDeleting = deletingProjectId === project.id;
    const hasVideos = project.recording_count > 0;
    const items: ActionItem[] = [];
    if (hasVideos) {
      items.push({
        label: 'open analysis',
        run: () => onOpenProject(project.id, 'analysis'),
      });
    }
    items.push(
      {
        label: 'import videos',
        run: () => onOpenProject(project.id, 'import'),
      },
      {
        label: 'rename',
        divider: true,
        disabled: isDeleting,
        run: () => setRenameRequest((current) => ({ id: project.id, nonce: (current?.nonce ?? 0) + 1 })),
      },
    );
    if (hasVideos) {
      items.push({
        label: 'download project',
        disabled: isDeleting,
        run: () => onDownloadProject(project.id),
      });
    }
    if (onShareProject && canOpenSharing(project)) {
      items.push({
        label: 'share project…',
        disabled: isDeleting,
        run: () => onShareProject(project.id),
      });
    }
    if (canDeleteProject(project)) {
      items.push({
        label: isDeleting ? 'deleting…' : 'delete',
        danger: true,
        divider: true,
        disabled: isDeleting,
        run: () => onDeleteProject(project.id, project.name),
      });
    }
    return items;
  }
  const showImport = importOpen || Boolean(projectFileUpload);
  const uploading = projectFileUpload?.status === 'uploading';
  const visibleProjects = useMemo(() => {
    const searchValue = projectSearch.trim().toLowerCase();
    const filteredProjects = projects.filter((project) => project.name.toLowerCase().includes(searchValue));

    return filteredProjects.sort((left, right) => {
      if (projectSort === 'name') {
        return left.name.localeCompare(right.name);
      }
      const activityDelta =
        new Date(right.last_activity_at).getTime() - new Date(left.last_activity_at).getTime();
      if (activityDelta !== 0) {
        return activityDelta;
      }
      return left.name.localeCompare(right.name);
    });
  }, [projectSearch, projectSort, projects]);

  return (
    <div className="entry-screen has-menubar">
      <EntryBackdrop />
      <AppMenuBar
        left={
          <StageNavigator
            activeStage="projects"
            disabledReasons={{
              analysis: !selectedProjectId
                ? 'open a project first'
                : !selectedProjectCanJumpToAnalysis
                  ? 'import at least one video first'
                  : undefined,
              import: !selectedProjectId ? 'open a project first' : undefined,
            }}
            disabledStages={{
              analysis: !selectedProjectId || !selectedProjectCanJumpToAnalysis,
              import: !selectedProjectId,
            }}
            onNavigate={onNavigateStage}
          />
        }
      />
      <main className={`entry-stage${isEmpty ? ' is-empty' : ''}`}>
        {(accountNotice || healthMessage || ocrStatusMessage || appError) && (
          <div className="entry-notices">
            {accountNotice && <p className="entry-notice warning">{accountNotice}</p>}
            {healthMessage && <p className="entry-notice warning">{healthMessage}</p>}
            {ocrStatusMessage && <p className="entry-notice warning">{ocrStatusMessage}</p>}
            {appError && <p className="entry-notice error">{appError}</p>}
          </div>
        )}

        <section className="entry-project-browser">
          <div className="analysis-column-head">
            <p>projects</p>
            {!isEmpty && !projectsLoading && (
              <span className="entry-project-count">
                {projectSearch.trim() ? `${visibleProjects.length} of ${projects.length}` : projects.length}
              </span>
            )}
          </div>
          <div className="analysis-divider" />
          {!isEmpty && (
            <div className="entry-project-tools">
              <div className="coding-scheme-field coding-scheme-field-lg">
                <input
                  aria-label="search projects"
                  className="coding-scheme-field-input"
                  onChange={(event) => {
                    const value = event.target.value;
                    if (!projectSearch && value) setSearchHeight(listRef.current?.getBoundingClientRect().height);
                    onProjectSearchChange(value);
                  }}
                  placeholder="search projects"
                  value={projectSearch}
                />
              </div>
              <div aria-label="order projects" className="coding-scheme-mode-switch" role="group">
                <button
                  aria-pressed={projectSort === 'recent'}
                  className={`coding-scheme-mode-btn${projectSort === 'recent' ? ' active' : ''}`}
                  onClick={() => onProjectSortChange('recent')}
                  type="button"
                >
                  recent
                </button>
                <button
                  aria-pressed={projectSort === 'name'}
                  className={`coding-scheme-mode-btn${projectSort === 'name' ? ' active' : ''}`}
                  onClick={() => onProjectSortChange('name')}
                  type="button"
                >
                  a–z
                </button>
              </div>
            </div>
          )}
          <div
            className="entry-project-list"
            ref={listRef}
            style={{ minHeight: projectSearch && !isEmpty ? searchHeight : undefined }}
          >
            {visibleProjects.map((project) => {
              const isMenuOpen = menu?.id === project.id;
              const sharingLabel = describeSharing(project);
              return (
                <div
                  className={`coding-scheme-dimension entry-project-row ${project.id === selectedProjectId ? 'selected' : ''} ${
                    isMenuOpen ? 'menu-open' : ''
                  }`}
                  key={project.id}
                  onContextMenu={(event) => handleRowContextMenu(event, project.id)}
                  onKeyDown={(event) => handleRowKeyDown(event, project.id)}
                >
                  <EditableName
                    containerClassName="entry-project-name"
                    displayButtonClassName="entry-project-select-button coding-scheme-dim-name"
                    editClassName="coding-scheme-field coding-scheme-field-sm coding-scheme-rename-field"
                    editRequestToken={renameRequest?.id === project.id ? renameRequest.nonce : null}
                    inputClassName="coding-scheme-field-input coding-scheme-dim-name-input"
                    onDisplayClick={() => onOpenProject(project.id, entryTarget(project))}
                    onSave={(nextValue, previousValue) => onRenameProject(project.id, nextValue, previousValue)}
                    renameLabel={`rename project ${project.name}`}
                    saveButtonClassName="analysis-pill success coding-scheme-field-btn"
                    saveLabel="save"
                    showRenameButton={false}
                    textSuffix={
                      sharingLabel ? (
                        <span aria-label={sharingLabel} className="entry-project-shared" role="img" title={sharingLabel}>
                          <SharedMark role={project.role} size="list" />
                        </span>
                      ) : undefined
                    }
                    value={project.name}
                  />
                  <div className="entry-project-actions">
                    <button
                      aria-label={`import videos into ${project.name}`}
                      className="analysis-task-link"
                      onClick={() => onOpenProject(project.id, 'import')}
                      type="button"
                    >
                      import
                    </button>
                    <button
                      aria-expanded={isMenuOpen}
                      aria-haspopup="menu"
                      aria-label={`more actions for ${project.name}`}
                      className={`analysis-task-link analysis-task-more ${isMenuOpen ? 'is-open' : ''}`}
                      data-project-menu-trigger={project.id}
                      disabled={deletingProjectId === project.id}
                      onClick={(event) => handleMoreClick(event, project.id)}
                      title="more actions"
                      type="button"
                    >
                      ⋯
                    </button>
                  </div>
                  <button
                    className="entry-project-summary-button"
                    onClick={() => onOpenProject(project.id, entryTarget(project))}
                    type="button"
                  >
                    <span>{formatProjectContents(project)}</span>
                    <span>
                      {formatLastChange(project.modified_at ?? project.last_activity_at, project.modified_by_name)}
                    </span>
                  </button>
                  {project.deletes_at ? (
                    <small
                      className={`entry-project-deletion ${deletionIsNear(project.deletes_at) ? 'is-near' : ''}`}
                      title={deletionDate(project.deletes_at)}
                    >
                      {deletionLine(project.deletes_at)}
                    </small>
                  ) : null}
                </div>
              );
            })}
            {projectsLoading && !projects.length ? (
              <PlaceholderRows count={4} label="loading projects" />
            ) : null}
            {projectsStatusMessage && <p className="entry-empty-copy">{projectsStatusMessage}</p>}
            {isEmpty && <p className="entry-empty-copy">no existing projects yet.</p>}
            {Boolean(projects.length) && !visibleProjects.length && !projectsLoading && (
              <p className="entry-empty-copy">no projects match that search.</p>
            )}
          </div>
        </section>

        <section className="entry-start">
          {!isEmpty && (
            <>
              <div className="analysis-column-head">
                <p>start</p>
              </div>
              <div className="analysis-divider" />
            </>
          )}
          <form className="coding-scheme-field coding-scheme-field-lg" onSubmit={onCreate}>
            <input
              aria-label="create a project"
              className="coding-scheme-field-input"
              onChange={(event) => onProjectNameChange(event.target.value)}
              placeholder="create a project"
              value={projectName}
            />
            <button
              className="analysis-pill success coding-scheme-field-btn"
              disabled={!projectName.trim() || isCreating}
              type="submit"
            >
              {isCreating ? 'entering…' : 'enter'}
            </button>
          </form>
          <div className="entry-start-options">
            <button
              aria-expanded={showImport}
              className="analysis-task-link entry-helper-link"
              onClick={() => setImportOpen((open) => !open)}
              type="button"
            >
              or import a project…
            </button>
            {showImport ? (
              <label
                className={`import-dropzone entry-project-dropzone ${uploading ? 'disabled' : ''} ${dragging ? 'dragging' : ''}`}
                onDragEnter={(event) => {
                  event.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={(event) => {
                  event.preventDefault();
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
                }}
                onDragOver={(event) => {
                  event.preventDefault();
                  setDragging(true);
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  setDragging(false);
                  const [file] = Array.from(event.dataTransfer.files);
                  if (file && !uploading) onImportProjectFile(file);
                }}
              >
                <input
                  accept=".zip,application/zip"
                  aria-label="choose a project file"
                  disabled={uploading}
                  onChange={(event) => {
                    const [file] = Array.from(event.target.files ?? []);
                    if (file) onImportProjectFile(file);
                    event.target.value = '';
                  }}
                  type="file"
                />
                <span>drop a project file here,</span>
                <span>or click to choose it.</span>
                <span className="import-dropzone-note">.stepthrough.zip</span>
              </label>
            ) : null}
            {importsElsewhere.map((upload) => (
              <div className="entry-project-upload" key={upload.key}>
                <span className="import-row-title">{upload.name}</span>
                <span className="live-pill coding-scheme-live-pill">
                  importing in another browser{upload.progress !== null ? ` ${Math.round(upload.progress * 100)}%` : ''}
                </span>
              </div>
            ))}
            {projectFileUpload ? (
              <div className={`entry-project-upload ${projectFileUpload.status}`}>
                <span className="import-row-title" title={projectFileUpload.name}>
                  {projectFileUpload.name}
                </span>
                {uploading ? (
                  <>
                    <span className="coding-scheme-count">{uploadLabel(projectFileUpload.progress, 'unpacking…')}</span>
                    <button className="analysis-task-link danger" onClick={onCancelProjectFileUpload} type="button">
                      cancel
                    </button>
                    <UploadBar progress={projectFileUpload.progress} />
                  </>
                ) : (
                  <>
                    <button className="analysis-task-link" onClick={onDismissProjectFileUpload} type="button">
                      dismiss
                    </button>
                    <p className="import-row-note error">{projectFileUpload.error}</p>
                  </>
                )}
              </div>
            ) : null}
            {onJoinWithCode ? (
              <button className="analysis-task-link entry-helper-link" onClick={onJoinWithCode} type="button">
                or join with a code…
              </button>
            ) : null}
          </div>
        </section>
      </main>
      {menu && menuProject ? (
        <FloatingActionMenu
          alignRight={menu.alignRight}
          anchorTop={menu.anchorTop}
          compact
          items={buildProjectMenuItems(menuProject)}
          key={menu.id}
          onClose={() => setMenu(null)}
          triggerSelector={`[data-project-menu-trigger="${CSS.escape(menu.id)}"]`}
          x={menu.x}
          y={menu.y}
        />
      ) : null}
    </div>
  );
}
