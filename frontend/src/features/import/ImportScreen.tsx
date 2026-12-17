import { useState } from 'react';
import { AppMenuBar } from '../../components/AppMenuBar';
import { EditableName } from '../../components/EditableName';
import { EntryBackdrop } from '../../components/EntryBackdrop';
import { MenuBarProject } from '../../components/MenuBarProject';
import { StageNavigator } from '../../components/StageNavigator';
import { UploadBar, uploadLabel } from '../../components/UploadBar';
import { formatProjectSummary } from '../../lib/formatters';
import type { ImportQueueItem } from '../../lib/importQueue';
import { uploadsElsewhere } from '../../lib/live';
import type { WorkflowStage } from '../../lib/workflow';
import { useLive } from '../live/LiveProvider';
import type { Project } from '../../types';

export interface ImportScreenProps {
  appError: string;
  canComplete: boolean;
  healthMessage: string | null;
  isDeleting: boolean;
  isUploadBlocked: boolean;
  ocrStatusMessage: string | null;
  onDeleteRow: (localId: string) => void;
  onDone: () => void;
  onFilesSelected: (files: FileList | File[]) => void;
  onNavigateStage: (stage: WorkflowStage) => void;
  onRenameProject: (projectId: string, name: string, previousName: string) => Promise<void>;
  onRenameRow: (localId: string, filename: string, previousFilename: string) => Promise<void>;
  onRetryRow: (localId: string) => void;
  project: Project | null;
  rows: ImportQueueItem[];
  selectionFeedback: string;
}

export function ImportScreen({
  appError,
  canComplete,
  healthMessage,
  isDeleting,
  isUploadBlocked,
  ocrStatusMessage,
  onDeleteRow,
  onDone,
  onFilesSelected,
  onNavigateStage,
  onRenameProject,
  onRenameRow,
  onRetryRow,
  project,
  rows,
  selectionFeedback,
}: ImportScreenProps) {
  // In a shared account: videos another browser is uploading into this project.
  const live = useLive();
  const elsewhere = uploadsElsewhere(live.presence, project?.id ?? null, live.clientId);
  const [isDropzoneActive, setIsDropzoneActive] = useState(false);
  const uploadedCount = rows.filter((row) => row.status === 'uploaded').length;
  const onTheWay = rows.filter((row) => row.status === 'queued' || row.status === 'uploading').length;
  const failedCount = rows.filter((row) => row.status === 'error').length;

  const uploadingCount = onTheWay + elsewhere.length;
  const counts = [
    uploadedCount && `${uploadedCount} imported`,
    uploadingCount && `${uploadingCount} uploading`,
    failedCount && `${failedCount} failed`,
  ]
    .filter(Boolean)
    .join(', ');

  return (
    <div className="entry-screen import-screen has-menubar">
      <EntryBackdrop />
      <AppMenuBar
        center={
          project ? (
            <MenuBarProject onRenameProject={onRenameProject} project={project} />
          ) : (
            <span className="app-menubar-project-text is-muted">loading project…</span>
          )
        }
        left={<StageNavigator activeStage="import" onNavigate={onNavigateStage} />}
      />
      <main className="import-stage">
        {(healthMessage || ocrStatusMessage || appError) && (
          <div className="entry-notices">
            {healthMessage && <p className="entry-notice warning">{healthMessage}</p>}
            {ocrStatusMessage && <p className="entry-notice warning">{ocrStatusMessage}</p>}
            {appError && <p className="entry-notice error">{appError}</p>}
          </div>
        )}

        <header className="import-header">
          <div className="import-heading">
            {project ? (
              <div className="import-project-name">
                <EditableName
                  containerClassName="coding-scheme-editable"
                  editClassName="coding-scheme-field coding-scheme-field-lg coding-scheme-rename-field"
                  inputClassName="coding-scheme-field-input import-project-title"
                  onSave={(nextValue, previousValue) => onRenameProject(project.id, nextValue, previousValue)}
                  renameLabel={`rename project ${project.name}`}
                  saveButtonClassName="analysis-pill success coding-scheme-field-btn"
                  saveLabel="save"
                  value={project.name}
                />
              </div>
            ) : (
              <span className="import-project-name">loading project…</span>
            )}
            <button className="analysis-pill success" disabled={!canComplete} onClick={onDone} type="button">
              done
            </button>
          </div>
          <div className="analysis-divider" />
          <div className="import-project-meta">
            <span>{project ? formatProjectSummary(project) : 'loading project details…'}</span>
            {!canComplete ? (
              <span>add a video first</span>
            ) : onTheWay > 0 ? (
              <span>uploads carry on in the background</span>
            ) : null}
          </div>
        </header>

        <label
          className={`import-dropzone ${isUploadBlocked ? 'disabled' : ''} ${isDropzoneActive ? 'dragging' : ''}`}
          onDragEnter={(event) => {
            event.preventDefault();
            setIsDropzoneActive(true);
          }}
          onDragLeave={(event) => {
            event.preventDefault();
            if (event.currentTarget.contains(event.relatedTarget as Node | null)) {
              return;
            }
            setIsDropzoneActive(false);
          }}
          onDragOver={(event) => {
            event.preventDefault();
            setIsDropzoneActive(true);
          }}
          onDrop={(event) => {
            event.preventDefault();
            setIsDropzoneActive(false);
            onFilesSelected(event.dataTransfer.files);
          }}
        >
          <input
            accept="video/*,.zip"
            disabled={isUploadBlocked}
            multiple
            onChange={(event) => {
              if (event.target.files) {
                onFilesSelected(event.target.files);
              }
              event.target.value = '';
            }}
            type="file"
          />
          <span>drop videos here, or click to choose them</span>
          <span className="import-dropzone-note">
            .mp4, .mov, .m4v, .webm, .mkv, or a project file (.stepthrough.zip) with its videos and runs
          </span>
        </label>
        {selectionFeedback ? <p className="import-feedback-copy">{selectionFeedback}</p> : null}

        {(rows.length > 0 || elsewhere.length > 0) && (
          <section className="coding-scheme-dimension">
            <div className="coding-scheme-dim-top">
              <span className="coding-scheme-dim-name">videos</span>
              <span className="coding-scheme-count">{counts}</span>
            </div>
            <div className="import-queue">
              {rows.map((row) => (
                <div className={`coding-scheme-tag-row import-row ${row.status}`} key={row.localId}>
                  <div className="import-row-copy">
                    <EditableName
                      containerClassName="coding-scheme-editable"
                      disabled={row.status === 'uploading'}
                      editClassName="coding-scheme-field coding-scheme-field-sm coding-scheme-rename-field"
                      inputClassName="coding-scheme-field-input coding-scheme-tag-name-input"
                      lockedExtension
                      onSave={(nextValue, previousValue) => onRenameRow(row.localId, nextValue, previousValue)}
                      renameLabel={`rename video ${row.filename}`}
                      saveButtonClassName="analysis-pill success coding-scheme-field-btn"
                      saveLabel="save"
                      textClassName="import-row-title"
                      value={row.filename}
                    />
                    {row.error && <p className="import-row-note error">{row.error}</p>}
                  </div>
                  <div className="import-row-actions">
                    <span className="import-row-status">
                      {row.status === 'uploaded' ? (
                        <span className="coding-scheme-count">uploaded</span>
                      ) : row.status === 'uploading' ? (
                        <>
                          <UploadBar progress={row.progress} />
                          <span className="coding-scheme-count">{uploadLabel(row.progress)}</span>
                        </>
                      ) : row.status === 'queued' ? (
                        <span className="coding-scheme-count">waiting</span>
                      ) : (
                        <button
                          className="analysis-task-link"
                          disabled={isUploadBlocked}
                          onClick={() => onRetryRow(row.localId)}
                          type="button"
                        >
                          retry
                        </button>
                      )}
                    </span>
                    <button
                      className="analysis-task-link danger"
                      disabled={row.status === 'uploaded' && isDeleting}
                      onClick={() => onDeleteRow(row.localId)}
                      title={
                        row.status === 'uploaded'
                          ? 'delete this video and everything made from it'
                          : row.status === 'error'
                            ? 'take this video off the list'
                            : 'stop this upload'
                      }
                      type="button"
                    >
                      {row.status === 'uploaded' ? 'delete' : row.status === 'error' ? 'remove' : 'cancel'}
                    </button>
                  </div>
                </div>
              ))}
              {elsewhere.map((upload) => (
                <div className="coding-scheme-tag-row import-row live-row" key={upload.key}>
                  <span className="import-row-title">{upload.name}</span>
                  <span className="live-pill coding-scheme-live-pill">
                    uploading in another browser{upload.progress !== null ? ` ${Math.round(upload.progress * 100)}%` : ''}
                  </span>
                </div>
              ))}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
