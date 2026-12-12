import type { WorkflowStage } from '../lib/workflow';
import { workflowStages } from '../lib/workflow';

export interface StageNavigatorProps {
  activeStage: WorkflowStage;
  className?: string;
  disabledReasons?: Partial<Record<WorkflowStage, string>>;
  disabledStages?: Partial<Record<WorkflowStage, boolean>>;
  onNavigate: (stage: WorkflowStage) => void;
  stageLabels?: Partial<Record<WorkflowStage, string>>;
}

/** Permanently expanded projects / import / analysis navigation items for the top menu bar. */
export function StageNavigator({
  activeStage,
  className,
  disabledReasons,
  disabledStages,
  onNavigate,
  stageLabels,
}: StageNavigatorProps) {
  const getLabel = (stage: WorkflowStage) => stageLabels?.[stage] ?? stage;

  return (
    <nav aria-label="workflow stages" className={`app-menubar-nav${className ? ` ${className}` : ''}`}>
      {workflowStages.map((stage) => {
        const active = stage === activeStage;
        const disabled = active || Boolean(disabledStages?.[stage]);
        return (
          <button
            aria-current={active ? 'step' : undefined}
            className={`app-menubar-item${active ? ' is-active' : ''}`}
            disabled={disabled}
            key={stage}
            onClick={() => {
              if (!active) onNavigate(stage);
            }}
            title={!active && disabled ? disabledReasons?.[stage] : undefined}
            type="button"
          >
            {getLabel(stage)}
          </button>
        );
      })}
    </nav>
  );
}
