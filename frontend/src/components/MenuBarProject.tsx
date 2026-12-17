import { useState } from 'react';
import { describeSharing } from '../lib/sharedMark';
import { canOpenSharing } from '../lib/sharing';
import type { Project } from '../types';
import { useAppMenu } from './AppMenuBar';
import { EditableName } from './EditableName';
import { SharedMark } from './SharedMark';

export interface MenuBarProjectProps {
  project: Project;
  onRenameProject: (projectId: string, name: string, previousName: string) => Promise<void>;
}

/** Active project name in the centre of AppMenuBar, with a quiet sharing sign beside it when shared. */
export function MenuBarProject({ project, onRenameProject }: MenuBarProjectProps) {
  const [isEditing, setIsEditing] = useState(false);
  const onShareProject = useAppMenu()?.projectsMenu?.onShareProject;
  const sharingLabel = describeSharing(project);
  const canOpen = Boolean(onShareProject && canOpenSharing(project));

  return (
    <div className="app-menubar-project">
      <EditableName
        buttonClassName="entry-rename-button"
        containerClassName="app-menubar-project-name"
        onEditingChange={setIsEditing}
        onSave={(nextValue, previousValue) => onRenameProject(project.id, nextValue, previousValue)}
        renameLabel={`rename project ${project.name}`}
        textClassName="app-menubar-project-text"
        value={project.name}
      />
      {sharingLabel && !isEditing ? (
        canOpen ? (
          <button
            aria-haspopup="dialog"
            aria-label={`${sharingLabel}, open sharing`}
            className="app-menubar-shared"
            onClick={() => onShareProject?.(project.id)}
            title={sharingLabel}
            type="button"
          >
            <SharedMark role={project.role} size="bar" />
          </button>
        ) : (
          <span
            aria-label={sharingLabel}
            className="app-menubar-shared is-static"
            role="img"
            title={sharingLabel}
          >
            <SharedMark role={project.role} size="bar" />
          </span>
        )
      ) : null}
    </div>
  );
}
