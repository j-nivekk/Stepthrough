import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react';

import { candidateNumber, type ReviewNumber } from '../lib/stepNumbers';
import type { CandidateFrame, PathwayScreen } from '../types';

type NumberOf = (candidate: CandidateFrame) => ReviewNumber;

interface StepPathwayInfo {
  screenOf: (candidate: CandidateFrame) => PathwayScreen | undefined;
  showInPathway?: (candidateId: string) => void;
}

const asFound: NumberOf = (candidate) => candidateNumber(candidate.detector_index);
const NO_PATHWAY: StepPathwayInfo = { screenOf: () => undefined };

const StepNumbersContext = createContext<NumberOf>(asFound);
const StepPathwayContext = createContext<StepPathwayInfo>(NO_PATHWAY);

/** Gives the step cards, rows and menus under it what to call each screenshot of the run (reviewNumbers), plus its
 *  pathway screen badge when available. */
export function StepNumbersProvider({
  numbers,
  screens,
  onShowInPathway,
  children,
}: {
  numbers: Map<string, ReviewNumber>;
  screens?: Map<string, PathwayScreen>;
  onShowInPathway?: (candidateId: string) => void;
  children: ReactNode;
}) {
  const numberOf = useCallback<NumberOf>((candidate) => numbers.get(candidate.id) ?? asFound(candidate), [numbers]);
  const pathwayInfo = useMemo<StepPathwayInfo>(
    () => ({
      screenOf: (candidate) => screens?.get(candidate.id),
      showInPathway: onShowInPathway,
    }),
    [screens, onShowInPathway],
  );
  return (
    <StepNumbersContext.Provider value={numberOf}>
      <StepPathwayContext.Provider value={pathwayInfo}>{children}</StepPathwayContext.Provider>
    </StepNumbersContext.Provider>
  );
}

export const useStepNumbers = (): NumberOf => useContext(StepNumbersContext);
export const useStepPathway = (): StepPathwayInfo => useContext(StepPathwayContext);
