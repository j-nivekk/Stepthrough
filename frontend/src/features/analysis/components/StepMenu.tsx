import { useQuery } from '@tanstack/react-query';

import { getRunPathway } from '../../../api';
import { FloatingActionMenu } from '../../../components/ActionMenu';
import { pathwayQueryOptions } from '../../../lib/pathwayQuery';
import { returnTargets } from '../../../lib/pathwayReturns';
import { loadPathwayView } from '../../../lib/pathwayView';
import { returningStep, stepMenuHeading, stepMenuItems, type StepMenuContext } from '../../../lib/stepMenu';
import type { Pathway, RunDetail } from '../../../types';

/** The right-click menu of the steps views (lib/stepMenu.ts). Uses the shared pathway when available, or fetches it
 *  when needed to list screens a step can return to. */
export function StepMenu({
  context,
  pathway: sharedPathway,
  run,
  x,
  y,
  onClose,
}: {
  context: Omit<StepMenuContext, 'returns' | 'screenLabel' | 'candidateCode'>;
  pathway?: Pathway;
  run: RunDetail;
  x: number;
  y: number;
  onClose: () => void;
}) {
  const returning = returningStep(context);
  const options = pathwayQueryOptions(run, loadPathwayView().detail, getRunPathway);
  const fetched = useQuery({ ...options, enabled: options.enabled && !sharedPathway && Boolean(returning) }).data;
  const pathway = sharedPathway ?? fetched;
  const pathwayStep = pathway?.steps.find((step) => step.source_candidate_id === context.step.id);
  const pathwayScreen = pathwayStep ? pathway?.screens.find((screen) => screen.id === pathwayStep.screen_id) : undefined;
  const number = context.numberOf(context.step);
  const whole: StepMenuContext = {
    ...context,
    screenLabel: pathwayScreen ? `screen ${pathwayScreen.index}` : undefined,
    candidateCode:
      context.step.status === 'accepted' && number.candidateIndex !== undefined
        ? `candidate ${number.candidateIndex}`
        : undefined,
    returns: returning && pathway ? returnTargets(pathway, returning.id) : undefined,
  };
  return <FloatingActionMenu heading={stepMenuHeading(whole)} items={stepMenuItems(whole)} onClose={onClose} x={x} y={y} />;
}
