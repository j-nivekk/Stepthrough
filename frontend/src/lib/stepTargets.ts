/**
 * Resolves unified step, screen, detour, and candidate targets (lib/commands.ts) against a run's candidates and
 * pathway, so commands work with whatever identifier the user sees in either view.
 */
import type { AcceptedStep, CandidateFrame, CandidateStatus, Pathway, PathwayScreen } from '../types';
import { parseStepTargets, type CommandPreview, type CommandPreviewItem, type StepTarget } from './commands';
import { formatPathwayTime } from './pathwayFigure';
import { screenshotUrl } from './screenshots';
import { candidateIndices, candidatePhrase, pathwayNumber, reviewNumbers, type ReviewNumber } from './stepNumbers';
import { screenName } from './pathwayReturns';

/** Semantic bulk targets for /accept, /reject and /reset ("visible" normalises to "shown"). */
export type StepScope = 'all' | 'shown' | 'pending' | 'accepted' | 'rejected' | 'selected';

export const pluralSteps = (count: number, adjective?: string): string =>
  `${count} ${adjective ? `${adjective} ` : ''}${count === 1 ? 'step' : 'steps'}`;

export function normalizeStepScope(arg: string): StepScope | null {
  const lower = arg.trim().toLowerCase();
  if (lower === 'visible') return 'shown';
  if (lower === 'all' || lower === 'shown' || lower === 'pending' || lower === 'accepted' || lower === 'rejected' || lower === 'selected') {
    return lower;
  }
  return null;
}

export function decisionMeta(status: CandidateStatus): { verb: string; doneWord: string; past: string } {
  const verb = status === 'accepted' ? 'accept' : status === 'rejected' ? 'reject' : 'reset';
  const doneWord = status === 'pending' ? 'undecided' : status;
  const past = status === 'accepted' ? 'accepted' : status === 'rejected' ? 'rejected' : 'reset';
  return { verb, doneWord, past };
}

/** Inline confirmation prompt for bulk scopes that overwrite existing decisions; null runs immediately. */
export function bulkDecisionConfirm(
  status: CandidateStatus,
  steps: CandidateFrame[],
  scope: StepScope | null,
): string | null {
  if (!scope || scope === 'pending' || scope === 'selected') return null;
  const changing = steps.filter((step) => step.status !== status);
  if (!changing.length) return null;
  const overwritingAccepted = status === 'accepted' ? 0 : changing.filter((step) => step.status === 'accepted').length;
  const overwritingRejected = status === 'rejected' ? 0 : changing.filter((step) => step.status === 'rejected').length;
  const undecidedCount = status === 'pending' ? 0 : changing.filter((step) => step.status === 'pending').length;

  if (status === 'accepted' && overwritingRejected > 0) {
    return undecidedCount > 0
      ? `accept ${pluralSteps(changing.length)}? overwrites ${pluralSteps(overwritingRejected, 'rejected')} and accepts ${undecidedCount} undecided`
      : `accept ${pluralSteps(overwritingRejected, 'rejected')}?`;
  }
  if (status === 'rejected' && overwritingAccepted > 0) {
    return undecidedCount > 0
      ? `reject ${pluralSteps(changing.length)}? overwrites ${pluralSteps(overwritingAccepted, 'accepted')} and rejects ${undecidedCount} undecided`
      : `reject ${pluralSteps(overwritingAccepted, 'accepted')}?`;
  }
  if (status === 'pending') {
    if (overwritingAccepted > 0 && overwritingRejected > 0) {
      return `reset ${pluralSteps(changing.length, 'decided')} (${overwritingAccepted} accepted, ${overwritingRejected} rejected) to undecided?`;
    }
    if (overwritingAccepted > 0) return `reset ${pluralSteps(overwritingAccepted, 'accepted')} to undecided?`;
    if (overwritingRejected > 0) return `reset ${pluralSteps(overwritingRejected, 'rejected')} to undecided?`;
  }
  return null;
}

export interface StepTargetContext {
  candidates: CandidateFrame[];
  acceptedSteps: AcceptedStep[];
  pathway?: Pathway | null;
  /** True when the user is looking at the pathway with optional detours left out (so pills show `path_step`). */
  preferPathStep?: boolean;
  /** Precomputed review numbers when the caller already has them. */
  numbers?: Map<string, ReviewNumber>;
}

export interface ResolvedStepTargets {
  steps: CandidateFrame[];
  /** Non-empty when screen targets (s#) were resolved. */
  screens: PathwayScreen[];
  /** True when every parsed target was a screen target (`s#` / `screen #`). */
  onlyScreens: boolean;
  /** The parsed target list that produced this result. */
  targets: StepTarget[];
}

function summarizeMissing(kind: StepTarget['kind'], missing: Array<number | string>): string {
  const shown = missing.slice(0, 3).join(', ') + (missing.length > 3 ? '…' : '');
  if (kind === 'screen') return `there is no Screen ${shown}`;
  if (kind === 'candidate') return `there is no candidate ${shown}`;
  return `there is no step ${shown}`;
}

/**
 * Resolve a typed target expression (`12`, `3-7`, `13a`, `s5`, `c14`, `s3, 12`) to the matching candidates of the run.
 * When `single` is true (e.g. `/open step` or `/stack`), requires exactly one parsed target (a single `s5` still resolves
 * cleanly to the screen's steps so `/open step s5` jumps to that screen).
 */
export function resolveStepTargets(
  arg: string,
  context: StepTargetContext,
  options?: { single?: boolean; allowScreenInSingle?: boolean },
): ResolvedStepTargets | { problem: string } {
  const parsed = parseStepTargets(arg);
  if (!parsed) {
    return {
      problem: options?.single
        ? 'give one step, screen (s#) or candidate (c#)'
        : 'step, screen or candidate numbers, as 12, 3-7, s5 or c14',
    };
  }
  if (options?.single && parsed.length !== 1) {
    return { problem: 'give one step, screen (s#) or candidate (c#)' };
  }
  if (options?.single && !options.allowScreenInSingle && parsed[0].kind === 'screen') {
    return { problem: 'give one step or candidate number, not a screen' };
  }

  const numbers = context.numbers ?? reviewNumbers(context.candidates, context.acceptedSteps);
  const candidateById = new Map(context.candidates.map((candidate) => [candidate.id, candidate]));
  const indices = candidateIndices(context.candidates);

  const byStep = new Map<number, CandidateFrame>();
  const byCandidate = new Map<number, CandidateFrame>();
  for (const candidate of context.candidates) {
    const cIndex = indices.get(candidate.id);
    if (cIndex !== undefined) byCandidate.set(cIndex, candidate);
    const number = numbers.get(candidate.id);
    if (number?.number === 'start') byStep.set(0, candidate);
    else if (number && !number.name.startsWith('candidate ')) byStep.set(Number(number.number), candidate);
  }

  const byPathStep = new Map<string, CandidateFrame>();
  const byScreenIndex = new Map<number, { screen: PathwayScreen; steps: CandidateFrame[] }>();
  if (context.pathway) {
    const stepById = new Map(context.pathway.steps.map((step) => [step.step_id, step]));
    for (const step of context.pathway.steps) {
      const candidate = candidateById.get(step.source_candidate_id);
      if (!candidate) continue;
      const key = pathwayNumber(step, true).toLowerCase();
      byPathStep.set(key, candidate);
      if (step.step_index === 0) byPathStep.set('0', candidate);
    }
    for (const screen of context.pathway.screens) {
      const screenSteps: CandidateFrame[] = [];
      const seenOnScreen = new Set<string>();
      for (const visit of screen.visits) {
        for (const stepId of visit.step_ids) {
          const pStep = stepById.get(stepId);
          if (!pStep) continue;
          const candidate = candidateById.get(pStep.source_candidate_id);
          if (candidate && !seenOnScreen.has(candidate.id)) {
            seenOnScreen.add(candidate.id);
            screenSteps.push(candidate);
          }
        }
      }
      byScreenIndex.set(screen.index, { screen, steps: screenSteps });
    }
  }

  const steps: CandidateFrame[] = [];
  const screens: PathwayScreen[] = [];
  const seenStepIds = new Set<string>();
  const seenScreenIds = new Set<string>();
  const missingByKind: Partial<Record<StepTarget['kind'], Array<number | string>>> = {};
  const recordMissing = (kind: StepTarget['kind'], value: number | string) => {
    (missingByKind[kind] ??= []).push(value);
  };

  for (const target of parsed) {
    if (target.kind === 'candidate') {
      const found = byCandidate.get(target.index);
      if (!found) {
        recordMissing('candidate', target.index);
      } else if (!seenStepIds.has(found.id)) {
        seenStepIds.add(found.id);
        steps.push(found);
      }
      continue;
    }
    if (target.kind === 'screen') {
      if (!context.pathway || !context.pathway.screens.length) {
        return { problem: 'there are no screens in the pathway yet' };
      }
      const found = byScreenIndex.get(target.index);
      if (!found || !found.steps.length) {
        recordMissing('screen', target.index);
      } else {
        if (!seenScreenIds.has(found.screen.id)) {
          seenScreenIds.add(found.screen.id);
          screens.push(found.screen);
        }
        for (const candidate of found.steps) {
          if (!seenStepIds.has(candidate.id)) {
            seenStepIds.add(candidate.id);
            steps.push(candidate);
          }
        }
      }
      continue;
    }
    if (target.kind === 'pathStep') {
      if (!context.pathway) {
        return { problem: `there is no step ${target.label}` };
      }
      const found = byPathStep.get(target.label.toLowerCase());
      if (!found) {
        recordMissing('pathStep', target.label);
      } else if (!seenStepIds.has(found.id)) {
        seenStepIds.add(found.id);
        steps.push(found);
      }
      continue;
    }
    // Plain step number: in pathway with detours left out, prefer the main-way pill label shown on screen.
    const found =
      context.preferPathStep && context.pathway
        ? byPathStep.get(target.number === 0 ? '0' : String(target.number))
        : byStep.get(target.number) ?? byCandidate.get(target.number);
    if (!found) {
      recordMissing('step', target.number === 0 ? 'start' : target.number);
    } else if (!seenStepIds.has(found.id)) {
      seenStepIds.add(found.id);
      steps.push(found);
    }
  }

  for (const kind of ['screen', 'candidate', 'pathStep', 'step'] as const) {
    const missing = missingByKind[kind];
    if (missing?.length) return { problem: summarizeMissing(kind, missing) };
  }

  return {
    steps,
    screens,
    onlyScreens: parsed.every((target) => target.kind === 'screen'),
    targets: parsed,
  };
}

/** Build a human-readable summary of a resolved target for command bar previews and feedback. */
export function describeResolvedTargets(
  resolved: ResolvedStepTargets,
  candidates: CandidateFrame[],
  numbers: Map<string, ReviewNumber>,
): string {
  const indices = candidateIndices(candidates);
  const cands = candidatePhrase(
    resolved.steps.map((step) => indices.get(step.id)).filter((value): value is number => value !== undefined),
  );
  if (resolved.onlyScreens && resolved.screens.length === 1) {
    const box = resolved.screens[0];
    const count = resolved.steps.length;
    const countPart = count === 1 ? (numbers.get(resolved.steps[0].id)?.name ?? '1 step') : `${count} steps`;
    return `${screenName(box)}: ${countPart}${cands ? ` (${cands})` : ''}`;
  }
  if (resolved.onlyScreens && resolved.screens.length > 1) {
    const names = resolved.screens.length <= 3
      ? `screens ${resolved.screens.map((screen) => screen.index).join(', ')}`
      : `${resolved.screens.length} screens`;
    return `${names} (${resolved.steps.length} ${resolved.steps.length === 1 ? 'step' : 'steps'})`;
  }
  if (resolved.steps.length === 1) {
    const step = resolved.steps[0];
    const num = numbers.get(step.id);
    const label = num?.name ?? `candidate ${step.detector_index}`;
    const cIndex = indices.get(step.id);
    const showCand = cIndex !== undefined && !label.startsWith('candidate ');
    return showCand ? `${label} (candidate ${cIndex})` : label;
  }
  return `${resolved.steps.length} steps${cands ? ` (${cands})` : ''}`;
}

/** Build a live screenshot thumbnail preview for the command bar from matched candidates. */
export function buildStepCommandPreview(
  steps: CandidateFrame[],
  context: {
    candidates: CandidateFrame[];
    acceptedSteps: AcceptedStep[];
    pathway?: Pathway | null;
    numbers?: Map<string, ReviewNumber>;
    heading?: string;
    maxItems?: number;
  },
): CommandPreview | null {
  if (!steps.length) return null;
  const maxItems = context.maxItems ?? 6;
  const numbers = context.numbers ?? reviewNumbers(context.candidates, context.acceptedSteps);
  const indices = candidateIndices(context.candidates);
  const screenByCandidate = new Map<string, PathwayScreen>();
  if (context.pathway) {
    const screens = new Map(context.pathway.screens.map((screen) => [screen.id, screen]));
    for (const pStep of context.pathway.steps) {
      const screen = screens.get(pStep.screen_id);
      if (screen) screenByCandidate.set(pStep.source_candidate_id, screen);
    }
  }
  const single = steps.length === 1;
  const items: CommandPreviewItem[] = steps.slice(0, maxItems).map((step) => {
    const num = numbers.get(step.id);
    const label = num?.name ?? `candidate ${step.detector_index}`;
    const screen = step.status === 'accepted' ? screenByCandidate.get(step.id) : undefined;
    const cIndex = indices.get(step.id);
    const time = formatPathwayTime(step.timestamp_ms);
    let meta: string;
    if (single) {
      const parts: string[] = [];
      if (screen) parts.push(`screen ${screen.index}`);
      if (cIndex !== undefined && step.status === 'accepted') parts.push(`candidate ${cIndex}`);
      parts.push(time);
      parts.push(step.status === 'pending' ? 'undecided' : step.status);
      meta = parts.join(', ');
    } else {
      const parts: string[] = [];
      if (screen) parts.push(`screen ${screen.index}`);
      parts.push(time);
      meta = parts.join(', ');
    }
    return {
      imageUrl: screenshotUrl(step.image_url, 140),
      label: single ? label : (num?.short ?? label),
      meta,
      title: step.title?.trim() || undefined,
      status: step.status,
    };
  });
  return {
    items,
    total: steps.length,
    heading: context.heading,
  };
}
